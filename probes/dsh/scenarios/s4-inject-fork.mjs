// 场景 4：注入、中途转向、分叉。
//   - 会话静止时注入一段话：会不会把它叫醒？下一轮模型看不看得到？
//   - 一轮进行中途送入新指令（steer）：同一轮里的下一次请求看不看得到？
//   - 在第一轮的边界分叉：新会话的历史是不是恰好停在那一刻？
//   - 在一轮中间分叉：行不行？
//   - 分叉时换一个工作目录：行不行？

import fs from 'node:fs'
import { lastUserText } from '../fake-model.mjs'
import { respond as stationRespond } from './_station-turn.mjs'

export const workdirs = ['work', 'other']

const textOf = (message) => (typeof message.content === 'string' ? message.content : JSON.stringify(message.content ?? ''))

function realUserTurn(messages) {
  let lastUser = -1
  messages.forEach((message, index) => {
    if (message.role === 'user' && !textOf(message).includes('<system-reminder>') && !textOf(message).includes('【')) lastUser = index
  })
  return {
    text: lastUser < 0 ? '' : lastUserText(messages.slice(0, lastUser + 1)),
    step: messages.slice(lastUser + 1).filter((message) => message.role === 'assistant').length,
  }
}

export function respond(request) {
  const { messages } = request
  const { text, step } = realUserTurn(messages)
  const everything = JSON.stringify(messages)
  if (text.includes('换个做法')) {
    return [{ toolCalls: [{ name: 'write', args: { file_path: 'c.txt', content: 'c.txt\n' } }] }, { text: '分叉线完成。' }][step] ?? { text: '多余' }
  }
  if (text.includes('口令是多少')) return { text: everything.includes('口令是 42') ? '口令=42' : '口令=不知道' }
  if (text.includes('慢一点')) {
    if (step === 0) return { toolCalls: [{ name: 'bash', args: { description: 'Wait briefly', command: 'sleep 0.3' } }] }
    if (step === 1) {
      const file = everything.includes('【转向】') ? 'd.txt' : 'x.txt'
      return { toolCalls: [{ name: 'write', args: { file_path: file, content: `${file}\n` } }] }
    }
    return { text: '慢慢做完了。' }
  }
  return stationRespond(request)
}

export async function drive(api, findings) {
  const [cwd, other] = JSON.parse(process.env.AETHER_PROBE_WORKDIRS)
  let completedBefore = 0
  let steerOnBash = false

  api.ctx.on('tools/pre-execute', async (exec, next) => {
    if (exec.name === 'todo_write' && String(exec.agent?.id) === 'session-s4') {
      const completed = exec.arguments.todos.filter((todo) => todo.status === 'completed').length
      if (completed > completedBefore) {
        completedBefore = completed
        exec.concludeTurn()
      }
    }
    if (exec.name === 'bash' && steerOnBash) {
      steerOnBash = false
      api.steer(exec.agent, '【转向】改主意了：改成写 d.txt。')
    }
    return next()
  })

  const { agent } = await api.createAgent(cwd, 'session-s4')
  const events = () => api.eventsOf(agent)
  const lastReply = (who = agent) =>
    api
      .eventsOf(who)
      .findLast((event) => event.type === 'assistant/message' && event.data.message.content.some((block) => block.type === 'text'))
      ?.data.message.content.filter((block) => block.type === 'text')
      .map((block) => block.text)
      .join('')
  const turn = async (who, text) => {
    api.send(who, text)
    await who.whenIdle()
  }

  // 主线：两站，各一轮。
  await turn(agent, '目的地：准备好 a.txt 和 b.txt。')
  const boundary1 = events().findLast((event) => event.type === 'turn/end').seq
  await turn(agent, '继续')
  const midTurn2 = events().findLast((event) => event.type === 'tool/call' && event.data.name === 'write').seq
  findings.boundary1 = boundary1
  findings.filesAfterMain = fs.readdirSync(cwd).sort()

  // 注入：静止时注入，不该叫醒；下一轮应当看得到。
  const seqBeforeInject = agent.session.seq
  api.inject(agent, '【注入】口令是 42。')
  await api.sleep(300)
  findings.inject = {
    statusAfterInject: agent.status,
    eventsCausedByInject: events().filter((event) => event.seq >= seqBeforeInject).map((event) => event.type),
  }
  await turn(agent, '口令是多少？')
  findings.inject.reply = lastReply()

  // 转向：一轮进行中送入新指令。
  steerOnBash = true
  await turn(agent, '慢一点：先等一下再写个文件。')
  findings.steer = {
    reply: lastReply(),
    wroteD: fs.existsSync(`${cwd}/d.txt`),
    wroteX: fs.existsSync(`${cwd}/x.txt`),
    turnsUsed: events().filter((event) => event.type === 'turn/start').length,
  }

  // 分叉一：在第一轮的边界。
  const parentSeqBeforeFork = Number(agent.session.seq)
  const fork1 = await api.fork(agent, boundary1, cwd, 'session-s4-fork1')
  findings.fork1 = {
    header: api.safe(fork1.agent.session.header),
    inheritedEventCount: Number(fork1.agent.session.inheritedEventCount),
    seqAtBirth: Number(fork1.agent.session.seq),
    liveEventsSeenAtBirth: api.eventsOf(fork1.agent).map((event) => event.type),
  }
  await turn(fork1.agent, '换个做法：第二步改成写 c.txt。')
  findings.fork1.reply = lastReply(fork1.agent)
  findings.fork1.wroteC = fs.existsSync(`${cwd}/c.txt`)
  findings.fork1.parentSeqUnchanged = Number(agent.session.seq) === parentSeqBeforeFork

  // 分叉二：在第二轮中间（write b.txt 的调用已记录、结果还没有）。
  try {
    const fork2 = await api.fork(agent, midTurn2, cwd, 'session-s4-fork2')
    await turn(fork2.agent, '口令是多少？')
    findings.fork2 = { ok: true, reply: lastReply(fork2.agent) }
  } catch (error) {
    findings.fork2 = { ok: false, error: api.safe(error) }
  }

  // 分叉三：换一个工作目录。
  try {
    const fork3 = await api.fork(agent, boundary1, other, 'session-s4-fork3')
    await turn(fork3.agent, '换个做法：第二步改成写 c.txt。')
    findings.fork3 = {
      ok: true,
      headerCwd: fork3.agent.session.header.cwd,
      reply: lastReply(fork3.agent),
      otherFiles: fs.readdirSync(other).sort(),
    }
  } catch (error) {
    findings.fork3 = { ok: false, error: api.safe(error) }
  }

  findings.parentTurnsAtEnd = events().filter((event) => event.type === 'turn/end').length
  findings.finalFiles = fs.readdirSync(cwd).sort()
}
