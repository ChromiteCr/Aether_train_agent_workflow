// 场景 2：闸门与停车。
//   - 把一次写文件调用按住 75 秒再放行，看它会不会被超时杀掉、期间文件有没有被写。
//   - 拒绝另一次调用，看模型收到的是什么。
//   - 命令在跑的时候叫停（cancel），看进程是不是真的被杀掉、多久能静止。
//   - 调用被按住的时候叫停，看被按住的调用怎么收场。

import fs from 'node:fs'
import { execFileSync } from 'node:child_process'
import { lastUserText } from '../fake-model.mjs'

export const timeoutMs = 180_000

const HOLD_MS = 75_000

/** 最后一条真正的用户消息之后，助手已经说过几次话。 */
function stepInTurn(messages) {
  let lastUser = -1
  messages.forEach((message, index) => {
    if (message.role !== 'user') return
    const text = typeof message.content === 'string' ? message.content : JSON.stringify(message.content)
    if (!text.includes('<system-reminder>')) lastUser = index
  })
  const text = lastUser < 0 ? '' : lastUserText(messages.slice(0, lastUser + 1))
  const step = messages.slice(lastUser + 1).filter((message) => message.role === 'assistant').length
  return { text, step }
}

export function respond({ messages }) {
  const { text, step } = stepInTurn(messages)
  const write = (file) => ({ toolCalls: [{ name: 'write', args: { file_path: file, content: `${file}\n` } }] })
  if (text.includes('第一轮')) return [write('a.txt'), write('b.txt'), { text: '第一轮结束。' }][step] ?? { text: '多余的一步' }
  if (text.includes('睡一会')) {
    return (
      [{ toolCalls: [{ name: 'bash', args: { description: 'Sleep then write', command: 'sleep 31.7; echo done > slept.txt' } }] }, { text: '睡醒了。' }][step] ??
      { text: '多余的一步' }
    )
  }
  if (text.includes('写 c')) return [write('c.txt'), { text: 'c 写完了。' }][step] ?? { text: '多余的一步' }
  return { text: '好。' }
}

const sleeping = () => {
  try {
    return execFileSync('pgrep', ['-f', 'sleep 31.7'], { encoding: 'utf8' }).trim().split('\n').filter(Boolean).length
  } catch {
    return 0
  }
}

export async function drive(api, findings) {
  const [cwd] = JSON.parse(process.env.AETHER_PROBE_WORKDIRS)
  const exists = (file) => fs.existsSync(`${cwd}/${file}`)
  const held = {}

  api.ctx.on('tools/pre-execute', async (exec, next) => {
    const file = exec.name === 'write' ? exec.arguments.file_path : undefined
    if (file === 'a.txt') {
      const started = Date.now()
      await api.sleep(HOLD_MS / 2)
      held.a = { existedMidHold: exists('a.txt'), signalAbortedMidHold: exec.signal.aborted }
      await api.sleep(HOLD_MS / 2)
      held.a.heldMs = Date.now() - started
      held.a.existedBeforeRelease = exists('a.txt')
      return next()
    }
    if (file === 'b.txt') return { kind: 'deny', reason: '已到站，请结束本轮。' }
    if (file === 'c.txt') {
      const started = Date.now()
      held.c = { reached: true }
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 20_000)
        exec.signal.addEventListener('abort', () => {
          clearTimeout(timer)
          resolve()
        })
      })
      held.c.waitedMs = Date.now() - started
      held.c.signalAborted = exec.signal.aborted
      held.c.abortReason = api.safe(exec.signal.reason)
      return next()
    }
    return next()
  })

  const { agent } = await api.createAgent(cwd, 'session-s2')
  const events = () => api.eventsOf(agent)
  const lastEnd = () => events().findLast((event) => event.type === 'turn/end')?.data

  // —— 第一轮：按住再放行，然后拒绝 ——
  api.send(agent, '第一轮：写 a.txt 和 b.txt。')
  await agent.whenIdle()
  findings.hold = held.a
  findings.aWrittenAfterRelease = exists('a.txt')
  findings.bWritten = exists('b.txt')
  const denied = events().filter((event) => event.type === 'tool/result').at(-1)
  findings.deniedResult = denied?.data
  findings.turn1End = lastEnd()

  // —— 第二轮：命令在跑的时候叫停 ——
  api.send(agent, '睡一会再写个文件。')
  while (!events().some((event) => event.type === 'job/registered')) await api.sleep(50)
  await api.sleep(1000)
  findings.sleepRunningBeforeCancel = sleeping()
  const cancelAt = Date.now()
  agent.cancel({ kind: 'user' })
  findings.statusRightAfterCancel = agent.status
  await agent.whenIdle()
  findings.cancelToIdleMs = Date.now() - cancelAt
  findings.sleepRunningWhenIdle = sleeping()
  findings.turn2End = lastEnd()
  findings.turn2Tail = events().slice(-6).map((event) => ({ type: event.type, data: event.data }))
  await api.sleep(1500)
  findings.sleepRunningLater = sleeping()
  findings.sleptFileWritten = exists('slept.txt')

  // —— 第三轮：调用被按住的时候叫停 ——
  api.send(agent, '写 c 这个文件。')
  while (!held.c?.reached) await api.sleep(50)
  await api.sleep(500)
  agent.cancel({ kind: 'user' })
  await agent.whenIdle()
  await api.sleep(200)
  findings.holdCancelled = held.c
  findings.cWritten = exists('c.txt')
  findings.turn3End = lastEnd()
  findings.turn3Tail = events().slice(-5).map((event) => ({ type: event.type, data: event.data }))

  // —— 第四轮：叫停之后还能不能正常继续 ——
  api.send(agent, '继续')
  await agent.whenIdle()
  findings.turn4End = lastEnd()
  findings.turn4Reply = events().findLast((event) => event.type === 'assistant/message')?.data.message.content
}
