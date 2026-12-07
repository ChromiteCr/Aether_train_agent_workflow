// 场景 1：一条完整的单线路。模型是配合的：每完成一条 todo 就结束本轮。
// 目的：看 todo、工具调用、文件写入、轮次边界在会话事件里的具体形状，
// 并录下一份完整的事件流，作为 A1 回放的素材。

import fs from 'node:fs'
import { assistantTurns } from '../fake-model.mjs'

const A = '写 hello.txt'
const B = '写 world.txt 并修改 hello.txt'
const C = '核对两个文件'
const D = '写一份说明'

const todos = (...statuses) =>
  [A, B, C, D].slice(0, statuses.length).map((content, index) => ({ content, status: statuses[index] }))

const script = [
  { toolCalls: [{ name: 'todo_write', args: { todos: todos('in_progress', 'pending', 'pending') } }] },
  { text: '先写第一个文件。', toolCalls: [{ name: 'write', args: { file_path: 'hello.txt', content: 'hello\n' } }] },
  { toolCalls: [{ name: 'todo_write', args: { todos: todos('completed', 'in_progress', 'pending') } }] },
  { text: '已到站：hello.txt 写好了。' },
  // —— 继续 ——
  {
    toolCalls: [
      { name: 'write', args: { file_path: 'world.txt', content: 'world\n' } },
      { name: 'edit', args: { file_path: 'hello.txt', old_string: 'hello', new_string: 'hello, aether' } },
    ],
  },
  // 这里顺便改了计划：多出一步"写一份说明"。
  { toolCalls: [{ name: 'todo_write', args: { todos: todos('completed', 'completed', 'in_progress', 'pending') } }] },
  { text: '已到站：world.txt 写好，hello.txt 已修改。计划里加了一步。' },
  // —— 继续 ——
  { toolCalls: [{ name: 'bash', args: { description: 'Show both files', command: 'cat hello.txt world.txt' } }] },
  { toolCalls: [{ name: 'todo_write', args: { todos: todos('completed', 'completed', 'completed', 'in_progress') } }] },
  { text: '已到站：两个文件核对无误。' },
  // —— 继续 ——
  // 用命令行而不是文件工具来写文件，看这种写入留不留痕迹。
  { toolCalls: [{ name: 'bash', args: { description: 'Write the note', command: 'printf "两个文件已就绪\\n" > NOTE.md' } }] },
  { toolCalls: [{ name: 'todo_write', args: { todos: todos('completed', 'completed', 'completed', 'completed') } }] },
  { text: '全部完成。' },
]

export function respond({ messages }) {
  return script[assistantTurns(messages)] ?? { text: '（剧本已经演完）' }
}

const PREAMBLE =
  '你在 Aether 的一条线路上工作。先用 todo_write 列出步骤。每完成一步，就用 todo_write 把它标为 completed，然后立刻结束本轮并说明这一步的结果；收到"继续"再做下一步。\n\n目的地：'

export async function drive(api, findings) {
  const [cwd] = JSON.parse(process.env.AETHER_PROBE_WORKDIRS)
  const { agent } = await api.createAgent(cwd, 'session-s1')
  const turns = []
  const runTurn = async (text) => {
    api.send(agent, text)
    await agent.whenIdle()
    const events = api.eventsOf(agent)
    const end = events.findLast((event) => event.type === 'turn/end')
    turns.push({ sent: text.slice(0, 12), endSeq: end.seq, end: end.data, sessionSeq: agent.session.seq })
  }
  await runTurn(PREAMBLE + '准备好 hello.txt 和 world.txt 两个文件。')
  for (let i = 0; i < 3; i++) await runTurn('继续')

  findings.turns = turns
  findings.files = Object.fromEntries(fs.readdirSync(cwd).map((name) => [name, fs.readFileSync(`${cwd}/${name}`, 'utf8')]))
  const events = api.eventsOf(agent)
  const histogram = {}
  for (const event of events) histogram[event.type] = (histogram[event.type] ?? 0) + 1
  findings.histogram = histogram
  const sample = (type) => events.find((event) => event.type === type)
  findings.samples = Object.fromEntries(
    ['todo/write', 'tool/call', 'tool/result', 'fs/observed', 'turn/start', 'turn/end', 'step/end']
      .map((type) => [type, sample(type)]),
  )
}
