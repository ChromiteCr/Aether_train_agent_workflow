// 场景 9：从分叉出来的会话再分叉。退站之后还能不能再退站，取决于它。
//   - 分叉会话的完整日志从哪里读？探针听到的只有它自己新产生的事件。
//   - 在它继承来的边界（祖先的某一轮末尾）再分叉：行不行，历史对不对？
//   - 在它自己产生的边界再分叉：行不行，历史对不对？
//   - 只拿它自己新产生的事件去分叉：会怎样？
//   - 把最初的会话释放掉之后，上面这些还行不行？
//   - 分叉是不是真的不影响源会话？（比较分叉前后的事件序号，不是凭印象）

import { respond as stationRespond } from './_station-turn.mjs'

const textOf = (message) => (typeof message.content === 'string' ? message.content : JSON.stringify(message.content ?? ''))

export function respond(request) {
  const { messages } = request
  let lastUser = -1
  messages.forEach((message, index) => {
    if (message.role === 'user' && !textOf(message).includes('<system-reminder>')) lastUser = index
  })
  const text = lastUser < 0 ? '' : textOf(messages[lastUser])
  const step = messages.slice(lastUser + 1).filter((message) => message.role === 'assistant').length
  if (text.includes('你记得什么')) {
    // 把历史里出现过的写入原样报出来，这就是这个会话"记得"的事。
    const written = []
    for (const message of messages) {
      for (const call of message.tool_calls ?? []) {
        if (call.function.name === 'write') written.push(JSON.parse(call.function.arguments).file_path)
      }
    }
    return { text: `记得：${written.join(',') || '什么都没有'}` }
  }
  if (text.includes('换个做法')) {
    const file = /写 (\S+\.txt)/.exec(text)?.[1] ?? 'c.txt'
    return [{ toolCalls: [{ name: 'write', args: { file_path: file, content: `${file}\n` } }] }, { text: '分叉线完成。' }][step] ?? { text: '多余' }
  }
  return stationRespond(request)
}

export async function drive(api, findings) {
  const [cwd] = JSON.parse(process.env.AETHER_PROBE_WORKDIRS)
  let completedBefore = 0

  api.ctx.on('tools/pre-execute', async (exec, next) => {
    if (exec.name === 'todo_write' && String(exec.agent?.id) === 'session-s9') {
      const completed = exec.arguments.todos.filter((todo) => todo.status === 'completed').length
      if (completed > completedBefore) {
        completedBefore = completed
        exec.concludeTurn()
      }
    }
    return next()
  })

  const lastReply = (who) =>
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
  const lastTurnEnd = (list) => list.findLast((event) => event.type === 'turn/end').seq
  const describe = (session) => ({
    header: api.safe(session.header),
    inheritedEventCount: Number(session.inheritedEventCount),
    seq: Number(session.seq),
  })

  // 主线：两站，各一轮。
  const main = await api.createAgent(cwd, 'session-s9')
  await turn(main.agent, '目的地：准备好 a.txt 和 b.txt。')
  const boundary1 = lastTurnEnd(api.eventsOf(main.agent))
  await turn(main.agent, '继续')
  findings.boundary1 = boundary1
  findings.mainSeqBeforeFork = Number(main.agent.session.seq)

  // 第一次分叉：从主线第一轮的边界。它自己再走一轮。
  const fork1 = await api.fork(main.agent, boundary1, cwd, 'session-s9-fork1')
  await turn(fork1.agent, '换个做法：第二步改成写 c.txt。')
  findings.mainSeqAfterFork = Number(main.agent.session.seq)
  findings.mainUntouchedByFork = findings.mainSeqAfterFork === findings.mainSeqBeforeFork

  const live = api.eventsOf(fork1.agent)
  const full = fork1.agent.session.snapshotEvents()
  const ownBoundary = lastTurnEnd(live)
  findings.fork1 = {
    ...describe(fork1.agent.session),
    liveEventCount: live.length,
    firstLiveSeq: live[0]?.seq,
    fullEventCount: full.length,
    fullSeqsContiguousFromZero: full.every((event, index) => event.seq === index),
    ownBoundary,
    reply: lastReply(fork1.agent),
  }

  // 把最初的会话释放掉：退站之后，被接替的那辆车本来就不该再占着资源。
  try {
    await main.dispose()
    findings.mainDisposed = true
  } catch (error) {
    findings.mainDisposed = { error: api.safe(error) }
  }

  const attempt = async (label, boundary, events) => {
    try {
      const seqBefore = Number(fork1.agent.session.seq)
      const child = await api.fork(fork1.agent, boundary, cwd, `session-s9-${label}`, events)
      await turn(child.agent, '你记得什么？')
      findings[label] = {
        ok: true,
        ...describe(child.agent.session),
        reply: lastReply(child.agent),
        sourceUntouched: Number(fork1.agent.session.seq) === seqBefore,
      }
      return child
    } catch (error) {
      findings[label] = { ok: false, error: api.safe(error), message: String(error?.message ?? error).slice(0, 300) }
    }
  }

  // 继承来的边界：应当只记得 a.txt。
  await attempt('inherited', boundary1, full)
  // 自己产生的边界：应当记得 a.txt 和 c.txt。
  const own = await attempt('own', ownBoundary, full)
  // 只拿自己新产生的事件去分叉：看 dsh 怎么反应。
  await attempt('liveOnly', ownBoundary, live)

  // 第三层：从"分叉的分叉"再走一轮、再分叉一次。
  if (own) {
    await turn(own.agent, '换个做法：第三步改成写 e.txt。')
    const ownFull = own.agent.session.snapshotEvents()
    try {
      const third = await api.fork(own.agent, lastTurnEnd(ownFull), cwd, 'session-s9-third', ownFull)
      await turn(third.agent, '你记得什么？')
      findings.third = { ok: true, ...describe(third.agent.session), reply: lastReply(third.agent) }
    } catch (error) {
      findings.third = { ok: false, message: String(error?.message ?? error).slice(0, 300) }
    }
  }
}
