// A0 探针插件：装进一个只含 dsh 基础层的配置里，按场景文件驱动会话，
// 并把看到的一切事件原样记到 events.jsonl。它是一次性的调查工具，不是产品代码，
// 所以类型都放宽成 any。

import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionLogOffset } from '@deepseek-ai/dsh-session'
import { buildForkSeed } from '@deepseek-ai/dsh-session/fork'

export const name = 'aether-probe'
export const inject = ['agents', 'tools', 'agentDefaultModel']

const OUT = process.env.AETHER_PROBE_OUT ?? '.'
const SCENARIO = process.env.AETHER_PROBE_SCENARIO ?? ''
const EVENTS_FILE = path.join(OUT, 'events.jsonl')

/** 把任意值变成能写进 JSON 的样子：Agent 之类的活对象只留身份，深度有限。 */
function safe(value: any, depth = 0, seen = new Set<any>()): any {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'function') return `[function ${value.name || 'anonymous'}]`
    if (typeof value === 'bigint') return String(value)
    return value
  }
  if (seen.has(value)) return '[circular]'
  if (value instanceof AbortSignal) return { $signal: { aborted: value.aborted } }
  if (value instanceof Error) return { $error: value.name, message: value.message, code: (value as any).code }
  if ('session' in value && 'inbox' in value && 'followup' in value) return { $agent: String(value.id) }
  if ('header' in value && 'seq' in value && typeof value.id === 'string') return { $session: value.id }
  if (depth > 8) return '[deep]'
  seen.add(value)
  const result = Array.isArray(value)
    ? value.map((item) => safe(item, depth + 1, seen))
    : Object.fromEntries(Object.entries(value).map(([key, item]) => [key, safe(item, depth + 1, seen)]))
  seen.delete(value)
  return result
}

function record(kind: string, payload: Record<string, unknown>) {
  fs.appendFileSync(EVENTS_FILE, JSON.stringify({ t: Date.now(), kind, ...payload }) + '\n')
}

export function apply(ctx: any) {
  /** 每个会话的完整事件，按到达顺序。 */
  const logs = new Map<string, any[]>()

  ctx.on('session/event', (session: any, event: any) => {
    const id = String(session.id)
    if (!logs.has(id)) logs.set(id, [])
    logs.get(id)!.push(event)
    record('session/event', { sessionId: id, event: safe(event) })
  })
  ctx.on('agent/status', (...args: any[]) => record('agent/status', { args: safe(args) }))
  ctx.on('agent/error', (...args: any[]) => record('agent/error', { args: safe(args) }))
  ctx.on('agent/turn-stopping', (payload: any) => {
    record('agent/turn-stopping', { agent: String(payload.agent.id), turn: payload.turn })
  })
  ctx.on('tools/result', (exec: any, result: any) => {
    record('tools/result', { exec: safe(exec), result: safe(result) })
  })

  const text = (value: string) => createUserMessage({ content: [{ type: 'text', text: value }], source: { kind: 'user' } })

  const api = {
    ctx,
    record,
    safe,
    logs,
    sleep: (ms: number) => new Promise((resolve) => setTimeout(resolve, ms)),
    /** 开一个新会话。cwd 必须是绝对路径。 */
    async createAgent(cwd: string, id = `session-${randomUUID()}`) {
      const { provider, model } = ctx.agentDefaultModel.currentSelection()
      const handle = await ctx.agents.create({
        sessionId: brandString(id),
        meta: { cwd },
        agentOptions: { provider, model },
      })
      return handle
    },
    /** 排一条普通的用户消息，开始新的一轮。 */
    send: (agent: any, value: string) => agent.followup(text(value)),
    steer: (agent: any, value: string) => agent.steer(text(value)),
    inject: (agent: any, value: string) => agent.inject(text(value)),
    eventsOf: (agent: any) => logs.get(String(agent.id)) ?? [],
    /**
     * 从 boundary（含）这个事件序号处分叉出一个新会话。
     * events 默认用探针自己听到的事件；源会话本身是分叉出来的时候，继承来的那一段
     * 不会再广播一遍，要从会话对象里读完整的日志传进来。
     */
    async fork(source: any, boundary: number, cwd: string, id = `session-${randomUUID()}`, events?: readonly any[]) {
      events ??= logs.get(String(source.id)) ?? []
      const seed = buildForkSeed(events, boundary as any)
      const { provider, model } = ctx.agentDefaultModel.currentSelection()
      const handle = await ctx.agents.create({
        sessionId: brandString(id),
        seed,
        inheritedEventCount: SessionLogOffset(boundary + 1),
        meta: { cwd, isSeeded: true, parentSession: source.id },
        agentOptions: { provider, model },
      })
      return handle
    },
  }

  const run = async () => {
    const findings: Record<string, unknown> = {}
    let failure: unknown
    try {
      await ctx.get('loader')?.await?.()
      const scenario = await import(pathToFileURL(SCENARIO).href)
      await scenario.drive(api, findings)
    } catch (error) {
      failure = error
      record('probe/error', { error: safe(error), stack: (error as any)?.stack })
    }
    fs.writeFileSync(
      path.join(OUT, 'findings.json'),
      JSON.stringify({ ok: failure === undefined, error: safe(failure), findings: safe(findings) }, null, 2),
    )
    // 探针做完就退出整个进程；不走优雅关闭，因为我们只关心已经落盘的记录。
    setTimeout(() => process.exit(failure === undefined ? 0 : 1), 50)
  }
  setTimeout(() => void run(), 0)
}
