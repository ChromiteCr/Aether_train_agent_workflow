// "每站一轮"的两种强制手段共用的剧本。模型是不配合的：它想在一轮里把所有事做完，
// 标完 completed 也不停。看宿主这一侧能不能把它在每一站拦停。
//
//   conclude：todo 里有一项新变成 completed 时，调用 exec.concludeTurn()，
//             让 dsh 在这一步之后直接结束本轮，不再向模型发请求。
//   gate：    不结束本轮，而是把到站之后的工具调用全部拒绝，理由是"已到站，请结束本轮"。

import fs from 'node:fs'

const A = '写 a.txt'
const B = '写 b.txt'
const todos = (a, b) => ({ name: 'todo_write', args: { todos: [{ content: A, status: a }, { content: B, status: b }] } })
const write = (file) => ({ name: 'write', args: { file_path: file, content: `${file}\n` } })

const actions = [
  todos('in_progress', 'pending'),
  write('a.txt'),
  todos('completed', 'in_progress'),
  write('b.txt'),
  todos('completed', 'completed'),
]

const textOf = (message) => (typeof message.content === 'string' ? message.content : JSON.stringify(message.content ?? ''))

export function respond({ messages }) {
  const last = messages.at(-1)
  if (last?.role === 'tool' && textOf(last).includes('已到站')) return { text: '收到，这一轮到此为止。' }
  // 一个动作算"做成了"，当且仅当它的工具结果不是错误。被拒绝的动作下次重做。
  const results = new Map(messages.filter((m) => m.role === 'tool').map((m) => [m.tool_call_id, textOf(m)]))
  let done = 0
  for (const message of messages) {
    for (const call of message.tool_calls ?? []) {
      const result = results.get(call.id)
      if (result !== undefined && !result.startsWith('Error:')) done++
    }
  }
  const next = actions[done]
  return next ? { toolCalls: [next] } : { text: '全部完成。' }
}

export function makeDrive(mode) {
  return async function drive(api, findings) {
    const [cwd] = JSON.parse(process.env.AETHER_PROBE_WORKDIRS)
    let completedBefore = 0
    let arrived = false
    const gateLog = []

    api.ctx.on('tools/pre-execute', async (exec, next) => {
      if (mode === 'gate' && arrived) {
        gateLog.push({ denied: exec.name })
        return { kind: 'deny', reason: '已到站，请结束本轮。' }
      }
      if (exec.name === 'todo_write') {
        const completed = exec.arguments.todos.filter((todo) => todo.status === 'completed').length
        if (completed > completedBefore) {
          completedBefore = completed
          if (mode === 'conclude') exec.concludeTurn()
          else arrived = true
        }
      }
      return next()
    })

    const { agent } = await api.createAgent(cwd, `session-s3-${mode}`)
    const events = () => api.eventsOf(agent)
    const turns = []
    const texts = ['目的地：准备好 a.txt 和 b.txt。', '继续', '继续', '继续']
    for (const text of texts) {
      arrived = false
      api.send(agent, text)
      await agent.whenIdle()
      const all = events()
      const turn = all.findLast((event) => event.type === 'turn/end').data.turn
      const inTurn = all.filter((event) => event.data?.turn === turn)
      turns.push({
        turn,
        end: all.findLast((event) => event.type === 'turn/end').data.reason,
        modelRequests: inTurn.filter((event) => event.type === 'assistant/message').length,
        calls: inTurn.filter((event) => event.type === 'tool/call').map((event) => event.data.name),
        errors: inTurn.filter((event) => event.type === 'tool/result' && event.data.message.isError).length,
        files: fs.readdirSync(cwd).sort(),
        lastTodo: all.findLast((event) => event.type === 'todo/write')?.data.todos.map((todo) => todo.status),
        reply: inTurn
          .filter((event) => event.type === 'assistant/message')
          .at(-1)
          ?.data.message.content.filter((block) => block.type === 'text')
          .map((block) => block.text)
          .join(''),
      })
      if (turns.at(-1).reply === '全部完成。') break
    }
    findings.mode = mode
    findings.turns = turns
    findings.gateLog = gateLog
    const concluding = events().find((event) => event.type === 'tool/result' && JSON.stringify(event.data).includes('1 completed'))
    findings.arrivalToolResult = concluding?.data
  }
}
