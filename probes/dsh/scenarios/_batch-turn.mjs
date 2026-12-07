// 场景 7 共用的剧本：模型在同一条回复里发出两个工具调用，
// 第一个把一项 todo 标成 completed（到站），第二个接着写下一站的文件。
// 要弄清楚的是：对第一个调用 concludeTurn() 之后，同一条回复里的第二个调用还会不会执行。
//
//   conclude：只调用 concludeTurn()，别的都放行。
//   deny：    调用 concludeTurn() 之后，把直到这一轮结束前的所有调用都拒绝。
//   steer：   在 deny 的基础上，到站的同一步里再送入一条中途指令，看这一轮还会不会结束。

import fs from 'node:fs'

const A = '写 a.txt'
const B = '写 b.txt'
const todos = (a, b) => ({ name: 'todo_write', args: { todos: [{ content: A, status: a }, { content: B, status: b }] } })
const write = (file) => ({ name: 'write', args: { file_path: file, content: `${file}\n` } })

const textOf = (message) => (typeof message.content === 'string' ? message.content : JSON.stringify(message.content ?? ''))

function keyOf(call) {
  const args = JSON.parse(call.function.arguments)
  return call.function.name === 'write' ? `write:${args.file_path}` : `todo:${args.todos.map((todo) => todo.status).join(',')}`
}

export function respond({ messages }) {
  const last = messages.at(-1)
  if (last?.role === 'tool' && textOf(last).includes('已到站')) return { text: '收到，这一轮到此为止。' }
  // 一个动作算"做成了"，当且仅当它的工具结果不是错误。
  const results = new Map(messages.filter((m) => m.role === 'tool').map((m) => [m.tool_call_id, textOf(m)]))
  const ok = new Set()
  for (const message of messages) {
    for (const call of message.tool_calls ?? []) {
      const result = results.get(call.id)
      if (result !== undefined && !result.startsWith('Error:')) ok.add(keyOf(call))
    }
  }
  if (!ok.has('todo:in_progress,pending')) return { toolCalls: [todos('in_progress', 'pending')] }
  if (!ok.has('write:a.txt')) return { toolCalls: [write('a.txt')] }
  // 关键的一步：到站和下一站的第一笔写入在同一条回复里。
  if (!ok.has('todo:completed,in_progress')) return { toolCalls: [todos('completed', 'in_progress'), write('b.txt')] }
  if (!ok.has('write:b.txt')) return { toolCalls: [write('b.txt')] }
  if (!ok.has('todo:completed,completed')) return { toolCalls: [todos('completed', 'completed')] }
  return { text: '全部完成。' }
}

export function makeDrive(mode) {
  return async function drive(api, findings) {
    const [cwd] = JSON.parse(process.env.AETHER_PROBE_WORKDIRS)
    const started = Date.now()
    let completedBefore = 0
    let concluding = false
    let steered = false
    const hookLog = []

    api.ctx.on('tools/pre-execute', async (exec, next) => {
      const entry = { at: Date.now() - started, name: exec.name, concludingOnEntry: concluding }
      hookLog.push(entry)
      if (mode !== 'conclude' && concluding) {
        entry.decision = 'deny'
        return { kind: 'deny', reason: '已到站，请结束本轮。' }
      }
      if (exec.name === 'todo_write') {
        const completed = exec.arguments.todos.filter((todo) => todo.status === 'completed').length
        if (completed > completedBefore) {
          completedBefore = completed
          exec.concludeTurn()
          concluding = true
          entry.concluded = true
          if (mode === 'steer' && !steered) {
            steered = true
            api.steer(exec.agent, '【转向】顺便把 b.txt 的内容写成大写。')
            entry.steered = true
          }
        }
      }
      entry.decision = 'allow'
      const result = await next()
      entry.finishedAt = Date.now() - started
      return result
    })

    const { agent } = await api.createAgent(cwd, `session-s7-${mode}`)
    const events = () => api.eventsOf(agent)
    const turns = []
    for (const text of ['目的地：准备好 a.txt 和 b.txt。', '继续', '继续', '继续']) {
      concluding = false
      api.send(agent, text)
      await agent.whenIdle()
      const all = events()
      const end = all.findLast((event) => event.type === 'turn/end')
      const inTurn = all.filter((event) => event.data?.turn === end.data.turn)
      const reply = inTurn
        .filter((event) => event.type === 'assistant/message')
        .at(-1)
        ?.data.message.content.filter((block) => block.type === 'text')
        .map((block) => block.text)
        .join('')
      turns.push({
        turn: end.data.turn,
        end: end.data.reason,
        modelRequests: inTurn.filter((event) => event.type === 'assistant/message').length,
        // 同一步里的两个调用是先后执行还是同时执行，看这个顺序就知道。
        sequence: inTurn
          .filter((event) => event.type === 'tool/call' || event.type === 'tool/result')
          .map((event) =>
            event.type === 'tool/call'
              ? `call ${event.data.name} step=${event.data.step}`
              : `result isError=${event.data.message.isError} step=${event.data.step}`,
          ),
        files: fs.readdirSync(cwd).sort(),
        reply,
      })
      if (reply === '全部完成。') break
    }
    findings.mode = mode
    findings.turns = turns
    findings.hookLog = hookLog
    findings.totalModelRequests = events().filter((event) => event.type === 'assistant/message').length
  }
}
