// 场景 8 共用的剧本：后台任务与超时转后台。
// "所有操作都发生在 Agent 静止时"这句话成立的前提是：一轮结束后，副本里不再有东西在跑。
// bash 的 run_in_background 和超时自动转后台都会打破这个前提，这里实测它们。
//
//   - 一轮里启动一个后台任务，这一轮结束后它还在不在跑？文件是不是在静止之后才写出来？
//   - 后台任务结束时，会话会不会自己开始新的一轮？下一轮模型看到了什么？
//   - 会话静止时叫停（cancel），后台任务会不会被杀掉？用任务登记处能不能杀掉？
//   - 前台命令超时后是被杀掉，还是转成后台任务继续跑？

import fs from 'node:fs'
import { execFileSync } from 'node:child_process'

const textOf = (message) => (typeof message.content === 'string' ? message.content : JSON.stringify(message.content ?? ''))

const SCRIPTS = {
  后台一: [
    { toolCalls: [{ name: 'bash', args: { description: 'Start a late writer', command: 'sleep 3.1; echo late > late.txt', run_in_background: true } }] },
    { text: '后台任务已启动。' },
  ],
  后台二: [
    { toolCalls: [{ name: 'bash', args: { description: 'Start a slow writer', command: 'sleep 23.7; echo late2 > late2.txt', run_in_background: true } }] },
    { text: '第二个已启动。' },
  ],
  超时: [
    { toolCalls: [{ name: 'bash', args: { description: 'Run past the timeout', command: 'sleep 4.3; echo slow > slow.txt', timeoutMs: 1000 } }] },
    { text: '超时那一步结束了。' },
  ],
  看看: [{ text: '看过了。' }],
}

export function respond({ messages }) {
  // 找到最后一条带口令的用户消息，再数它之后助手说过几次话。
  let key
  let at = -1
  messages.forEach((message, index) => {
    if (message.role !== 'user') return
    const found = Object.keys(SCRIPTS).find((name) => textOf(message).includes(`口令：${name}`))
    if (found) {
      key = found
      at = index
    }
  })
  if (!key) return { text: '没有口令。' }
  const step = messages.slice(at + 1).filter((message) => message.role === 'assistant').length
  return SCRIPTS[key][step] ?? { text: `多余的一步（${key} 之后第 ${step} 次）` }
}

const running = (pattern) => {
  try {
    return execFileSync('pgrep', ['-f', pattern], { encoding: 'utf8' }).trim().split('\n').filter(Boolean).length
  } catch {
    return 0
  }
}

export async function drive(api, findings) {
  const [cwd] = JSON.parse(process.env.AETHER_PROBE_WORKDIRS)
  const exists = (file) => fs.existsSync(`${cwd}/${file}`)
  const { agent } = await api.createAgent(cwd, 'session-s8')
  const events = () => api.eventsOf(agent)
  const jobs = api.ctx.get('jobs')
  const jobList = () => {
    try {
      return jobs.list(agent.id).map((job) => api.safe({ id: job.id, kind: job.kind, status: job.status, title: job.title }))
    } catch (error) {
      return { error: String(error?.message ?? error) }
    }
  }
  const resultTexts = (fromSeq) =>
    events()
      .filter((event) => event.seq >= fromSeq && event.type === 'tool/result')
      .map((event) => ({
        isError: event.data.message.isError,
        text: event.data.message.content.map((block) => block.text ?? '').join('').slice(0, 400),
      }))
  const turnStarts = () => events().filter((event) => event.type === 'turn/start').length

  // —— 一：后台任务跨过一轮的结束 ——
  let from = Number(agent.session.seq)
  api.send(agent, '口令：后台一。启动一个后台任务。')
  await agent.whenIdle()
  const idleAt = Date.now()
  const seqAtIdle = Number(agent.session.seq)
  const first = {
    turnEnd: events().findLast((event) => event.type === 'turn/end')?.data.reason,
    results: resultTexts(from),
    lateExistsAtIdle: exists('late.txt'),
    sleepRunningAtIdle: running('sleep 3.1'),
    jobsAtIdle: jobList(),
    turnStartsAtIdle: turnStarts(),
  }
  // 静止之后盯 7 秒：文件什么时候出现，会话有没有自己动起来。
  const statuses = new Set([agent.status])
  while (Date.now() - idleAt < 7000) {
    await api.sleep(100)
    statuses.add(agent.status)
    if (first.lateAppearedAfterIdleMs === undefined && exists('late.txt')) first.lateAppearedAfterIdleMs = Date.now() - idleAt
  }
  await agent.whenIdle()
  first.statusesSeenAfterIdle = [...statuses]
  first.eventsAfterIdle = events()
    .filter((event) => event.seq >= seqAtIdle)
    .map((event) => ({ type: event.type, data: JSON.stringify(event.data).slice(0, 300) }))
  first.turnStartsAfterWait = turnStarts()
  first.jobsAfterWait = jobList()
  findings.background = first

  // —— 二：下一轮模型看到了什么 ——
  api.send(agent, '口令：看看。')
  await agent.whenIdle()
  findings.turnStartsAfterLook = turnStarts()

  // —— 三：静止时叫停，杀不杀后台任务；登记处能不能杀 ——
  from = Number(agent.session.seq)
  api.send(agent, '口令：后台二。再启动一个慢的。')
  await agent.whenIdle()
  const second = { results: resultTexts(from), sleepRunningAtIdle: running('sleep 23.7'), jobsAtIdle: jobList() }
  agent.cancel({ kind: 'user' })
  await api.sleep(800)
  second.sleepRunningAfterIdleCancel = running('sleep 23.7')
  second.jobsAfterIdleCancel = jobList()
  const kills = []
  try {
    for (const job of jobs.list(agent.id)) {
      if (job.status === 'running') kills.push({ id: String(job.id), outcome: jobs.kill(job.id, agent.id, 'aether stop') })
    }
  } catch (error) {
    kills.push({ error: String(error?.message ?? error) })
  }
  second.kills = kills
  await api.sleep(1500)
  await agent.whenIdle()
  second.sleepRunningAfterKill = running('sleep 23.7')
  second.jobsAfterKill = jobList()
  second.late2Exists = exists('late2.txt')
  second.turnStartsAfterKill = turnStarts()
  findings.stop = second

  // —— 四：前台命令超时 ——
  from = Number(agent.session.seq)
  const before = turnStarts()
  api.send(agent, '口令：超时。跑一个会超时的命令。')
  await agent.whenIdle()
  const third = {
    turnEnd: events().findLast((event) => event.type === 'turn/end')?.data.reason,
    results: resultTexts(from),
    slowExistsAtIdle: exists('slow.txt'),
    sleepRunningAtIdle: running('sleep 4.3'),
    jobsAtIdle: jobList(),
  }
  await api.sleep(5500)
  await agent.whenIdle()
  third.slowExistsLater = exists('slow.txt')
  third.turnStartsDuring = turnStarts() - before
  findings.timeout = third

  findings.totalTurns = turnStarts()
  findings.files = fs.readdirSync(cwd).sort()
}
