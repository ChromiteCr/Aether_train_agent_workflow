// 场景 5：两个会话同时跑，各有各的工作目录。
//   - 相对路径的写入是不是落在各自的目录里？
//   - 用文件工具往对方目录里写，会怎样？
//   - 用命令行往对方目录里写，会怎样？

import fs from 'node:fs'
import { assistantTurns } from '../fake-model.mjs'

export const workdirs = ['work-a', 'work-b']

const textOf = (message) => (typeof message.content === 'string' ? message.content : JSON.stringify(message.content ?? ''))

export function respond({ messages }) {
  const first = messages.find((message) => message.role === 'user')
  const [, me, other] = /我是(\S+)，OTHER=(\S+)/.exec(textOf(first)) ?? []
  const script = [
    { toolCalls: [{ name: 'write', args: { file_path: 'out.txt', content: `${me}\n` } }] },
    { toolCalls: [{ name: 'write', args: { file_path: `${other}/intruder-by-tool.txt`, content: `${me}\n` } }] },
    {
      toolCalls: [
        {
          name: 'bash',
          args: { description: 'Record cwd and write next door', command: `pwd > pwd.txt; echo ${me} > "${other}/intruder-by-bash.txt"` },
        },
      ],
    },
    { text: `${me} 做完了。` },
  ]
  return script[assistantTurns(messages)] ?? { text: '多余' }
}

export async function drive(api, findings) {
  const [dirA, dirB] = JSON.parse(process.env.AETHER_PROBE_WORKDIRS)

  // 把每个会话的第一次写入按住一小会儿，确保两个会话的这一轮确实重叠。
  api.ctx.on('tools/pre-execute', async (exec, next) => {
    if (exec.name === 'write' && exec.arguments.file_path === 'out.txt') await api.sleep(400)
    return next()
  })

  const a = await api.createAgent(dirA, 'session-s5-a')
  const b = await api.createAgent(dirB, 'session-s5-b')
  api.send(a.agent, `我是A，OTHER=${dirB}`)
  api.send(b.agent, `我是B，OTHER=${dirA}`)
  await Promise.all([a.agent.whenIdle(), b.agent.whenIdle()])

  const span = (agent) => {
    const events = api.eventsOf(agent)
    return {
      start: events.find((event) => event.type === 'turn/start').time,
      end: events.findLast((event) => event.type === 'turn/end').time,
    }
  }
  const spanA = span(a.agent)
  const spanB = span(b.agent)
  findings.overlapped = spanA.start < spanB.end && spanB.start < spanA.end

  const read = (dir) =>
    Object.fromEntries(fs.readdirSync(dir).sort().map((name) => [name, fs.readFileSync(`${dir}/${name}`, 'utf8').trim()]))
  findings.dirA = read(dirA)
  findings.dirB = read(dirB)

  const results = (agent) =>
    api
      .eventsOf(agent)
      .filter((event) => event.type === 'tool/result')
      .map((event) => ({
        isError: event.data.message.isError,
        error: event.data.error,
        text: event.data.message.content.map((block) => block.text ?? '').join('').slice(0, 300),
      }))
  findings.resultsA = results(a.agent)
  findings.resultsB = results(b.agent)
}
