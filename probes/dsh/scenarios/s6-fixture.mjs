// 场景 6：录一份完整的单线路会话，给 A1 的回放用。
// 四站四轮，每一站都由 exec.concludeTurn() 收尾。途中有：改计划（多出一站）、
// 一次并行的两个工具调用、一次改文件（带 diff）、两次命令行调用。
// 模型是剧本，事件是 dsh 真实产生的。

import fs from 'node:fs'
import path from 'node:path'
import { assistantTurns } from '../fake-model.mjs'

const A = '写 hello.txt'
const B = '写 world.txt 并修改 hello.txt'
const C = '核对两个文件'
const D = '写一份说明'

const todos = (...statuses) => ({
  name: 'todo_write',
  args: { todos: [A, B, C, D].slice(0, statuses.length).map((content, index) => ({ content, status: statuses[index] })) },
})

const script = [
  { text: '我先把步骤列出来。', toolCalls: [todos('in_progress', 'pending', 'pending')] },
  { text: '先写第一个文件。', toolCalls: [{ name: 'write', args: { file_path: 'hello.txt', content: 'hello\n' } }] },
  { text: 'hello.txt 写好了，内容是一行 hello。', toolCalls: [todos('completed', 'in_progress', 'pending')] },
  // —— 继续 ——
  {
    text: '接着写 world.txt，同时把 hello.txt 的问候语补全。',
    toolCalls: [
      { name: 'write', args: { file_path: 'world.txt', content: 'world\n' } },
      { name: 'edit', args: { file_path: 'hello.txt', old_string: 'hello', new_string: 'hello, aether' } },
    ],
  },
  {
    text: 'world.txt 写好，hello.txt 已改成 hello, aether。另外我觉得还需要一份说明，计划里加了一步。',
    toolCalls: [todos('completed', 'completed', 'in_progress', 'pending')],
  },
  // —— 继续 ——
  { text: '核对一下两个文件的内容。', toolCalls: [{ name: 'bash', args: { description: 'Show both files', command: 'cat hello.txt world.txt' } }] },
  { text: '两个文件内容无误：hello, aether 和 world。', toolCalls: [todos('completed', 'completed', 'completed', 'in_progress')] },
  // —— 继续 ——
  { text: '最后写说明。', toolCalls: [{ name: 'bash', args: { description: 'Write the note', command: 'printf "两个文件已就绪\\n" > NOTE.md' } }] },
  { text: '说明写在 NOTE.md 里。全部完成。', toolCalls: [todos('completed', 'completed', 'completed', 'completed')] },
]

export function respond({ messages }) {
  return script[assistantTurns(messages)] ?? { text: '（剧本已经演完）' }
}

export async function drive(api, findings) {
  const [cwd] = JSON.parse(process.env.AETHER_PROBE_WORKDIRS)
  let completedBefore = 0
  api.ctx.on('tools/pre-execute', async (exec, next) => {
    if (exec.name === 'todo_write') {
      const completed = exec.arguments.todos.filter((todo) => todo.status === 'completed').length
      if (completed > completedBefore) {
        completedBefore = completed
        exec.concludeTurn()
      }
    }
    return next()
  })

  const { agent } = await api.createAgent(cwd, 'session-fixture')
  const texts = ['目的地：准备好 hello.txt 和 world.txt 两个文件。', '继续', '继续', '继续']
  const turns = []
  for (const text of texts) {
    api.send(agent, text)
    await agent.whenIdle()
    const end = api.eventsOf(agent).findLast((event) => event.type === 'turn/end')
    turns.push({ endSeq: end.seq, reason: end.data.reason.kind, files: fs.readdirSync(cwd).sort() })
  }
  findings.turns = turns

  // 导出：只留会话事件，并把本机路径换成 /workspace，素材里不带任何本机信息。
  const lines = api.eventsOf(agent).map((event) => JSON.stringify(event).replaceAll(cwd, '/workspace'))
  const leaked = lines.filter((line) => line.includes(path.parse(cwd).root + 'Users') || line.includes(process.env.HOME ?? '\u0000'))
  findings.exported = { events: lines.length, linesStillCarryingLocalPaths: leaked.length }
  fs.writeFileSync(path.join(process.env.AETHER_PROBE_OUT, 'session.jsonl'), lines.join('\n') + '\n')
}
