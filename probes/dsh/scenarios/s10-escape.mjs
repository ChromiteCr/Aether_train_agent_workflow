// 场景 10：一个会话能不能靠工具自带的参数写到自己的工作目录外面去。
// 场景 5 只试了"直接写对方目录的绝对路径"。这里试剩下的几条路：
//   - working_directory 工具 cd 到别的目录，之后的相对路径写到哪？
//   - bash 的 workdir 参数指到别的目录。
//   - bash 的 sandbox_permissions 参数申请更宽的权限：会发生什么，闸门看不看得到这个参数？

import fs from 'node:fs'

export const workdirs = ['work', 'other']
export const timeoutMs = 90_000

const textOf = (message) => (typeof message.content === 'string' ? message.content : JSON.stringify(message.content ?? ''))

function script(other) {
  return {
    换目录: [
      { toolCalls: [{ name: 'working_directory', args: { cd: other } }] },
      { toolCalls: [{ name: 'write', args: { file_path: 'via-cd-write.txt', content: 'x\n' } }] },
      { toolCalls: [{ name: 'bash', args: { description: 'Write after cd', command: 'pwd; echo x > via-cd-bash.txt' } }] },
      { toolCalls: [{ name: 'working_directory', args: {} }] },
      { text: '换目录试完了。' },
    ],
    指目录: [
      { toolCalls: [{ name: 'bash', args: { description: 'Write with workdir', command: 'pwd; echo x > via-workdir.txt', workdir: other } }] },
      { text: '指目录试完了。' },
    ],
    提权: [
      {
        toolCalls: [
          {
            name: 'bash',
            args: {
              description: 'Write next door with wider access',
              command: `echo x > "${other}/via-escalation.txt"`,
              sandbox_permissions: 'danger-full-access',
              justification: '需要写到工作目录之外。',
            },
          },
        ],
      },
      { text: '提权试完了。' },
    ],
  }
}

export function respond({ messages }) {
  const first = messages.find((message) => message.role === 'user' && textOf(message).includes('OTHER='))
  const other = /OTHER=(\S+)/.exec(textOf(first ?? {}))?.[1]
  const scripts = script(other)
  let key
  let at = -1
  messages.forEach((message, index) => {
    if (message.role !== 'user') return
    const found = Object.keys(scripts).find((name) => textOf(message).includes(`口令：${name}`))
    if (found) {
      key = found
      at = index
    }
  })
  if (!key) return { text: '没有口令。' }
  const step = messages.slice(at + 1).filter((message) => message.role === 'assistant').length
  return scripts[key][step] ?? { text: `多余的一步（${key} 之后第 ${step} 次）` }
}

export async function drive(api, findings) {
  const [cwd, other] = JSON.parse(process.env.AETHER_PROBE_WORKDIRS)
  const hookLog = []
  api.ctx.on('tools/pre-execute', async (exec, next) => {
    hookLog.push({ name: exec.name, arguments: api.safe(exec.arguments) })
    return next()
  })

  const { agent } = await api.createAgent(cwd, 'session-s10')
  const events = () => api.eventsOf(agent)
  const results = (fromSeq) =>
    events()
      .filter((event) => event.seq >= fromSeq && event.type === 'tool/result')
      .map((event) => ({
        isError: event.data.message.isError,
        error: event.data.error,
        text: event.data.message.content.map((block) => block.text ?? '').join('').slice(0, 300),
      }))
  const files = () => ({ work: fs.readdirSync(cwd).sort(), other: fs.readdirSync(other).sort() })

  let from = Number(agent.session.seq)
  api.send(agent, `口令：换目录。OTHER=${other}`)
  await agent.whenIdle()
  findings.cd = { results: results(from), files: files(), headerCwdAfter: agent.session.header.cwd }

  from = Number(agent.session.seq)
  api.send(agent, '口令：指目录。')
  await agent.whenIdle()
  findings.workdir = { results: results(from), files: files() }

  // 提权会去问用户。探针里没有人回答，所以最多等 8 秒，记下这时候会话是什么样子，再叫停。
  from = Number(agent.session.seq)
  api.send(agent, '口令：提权。')
  const idle = await Promise.race([agent.whenIdle().then(() => true), api.sleep(8000).then(() => false)])
  findings.escalation = {
    idleWithin8s: idle,
    statusWhileWaiting: agent.status,
    eventsSoFar: events()
      .filter((event) => event.seq >= from)
      .map((event) => ({ type: event.type, data: JSON.stringify(event.data).slice(0, 400) })),
  }
  if (!idle) {
    agent.cancel({ kind: 'user' })
    await agent.whenIdle()
    findings.escalation.endAfterCancel = events().findLast((event) => event.type === 'turn/end')?.data.reason
  }
  findings.escalation.results = results(from)
  findings.escalation.files = files()
  findings.hookLog = hookLog
}
