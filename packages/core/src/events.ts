import { z } from 'zod'

/**
 * 事件日志的模式。
 *
 * 每个项目有一个只追加的 JSONL 文件，一行一个事件。界面上的一切状态都由
 * 按顺序重放这些事件得到，所以这里是整个系统的事实来源。
 *
 * 版本号在不兼容的改动时加一；只新增事件类型不算不兼容。
 */
export const EVENT_VERSION = 1

/** 谁造成了这个事件。 */
export const actorSchema = z.enum(['user', 'agent', 'dispatcher', 'system'])
export type Actor = z.infer<typeof actorSchema>

const id = z.string().min(1)
const sha = z.string().min(1)
const count = z.number().int().nonnegative()

/** 线路副本在某一刻的存档：一个挂在 refs/aether/ 下的提交。 */
export const snapshotSchema = z.object({
  ref: z.string().min(1),
  commit: sha,
  tree: sha,
})
export type Snapshot = z.infer<typeof snapshotSchema>

/** 相对上一站，一个文件发生了什么。 */
export const fileChangeSchema = z.object({
  path: z.string().min(1),
  status: z.enum(['added', 'modified', 'deleted', 'renamed']),
  additions: count,
  deletions: count,
})
export type FileChange = z.infer<typeof fileChangeSchema>

/** 驱动能做到哪些事。界面按它决定哪些按钮可用。含义见 @aether/driver-api。 */
export const capabilitiesSchema = z.object({
  gate: z.boolean(),
  endTurn: z.boolean(),
  fork: z.boolean(),
  plan: z.boolean(),
  steer: z.boolean(),
})
export type Capabilities = z.infer<typeof capabilitiesSchema>

const envelope = {
  v: z.literal(EVENT_VERSION),
  /** 日志内从 0 起递增的序号，由写日志的一方分配。 */
  seq: count,
  /** 写入时刻，Unix 毫秒。 */
  at: count,
  by: actorSchema,
}

function ev<T extends string, S extends z.ZodRawShape>(type: T, shape: S) {
  return z.object({ ...envelope, type: z.literal(type), ...shape })
}

const schemas = [
  // ── 线路 ──────────────────────────────────────────────────────────────
  ev('line.created', {
    lineId: id,
    name: z.string().min(1),
    /** 用户给的目的地，原话。 */
    goal: z.string().min(1),
    /** 起点站：出发时的仓库状态。几条线路可以共用同一个起点站。 */
    origin: z.object({ stationId: id, title: z.string(), snapshot: snapshotSchema }),
    /** 终点站：目标。stationId 相同的线路是同一目标的备选做法。 */
    terminus: z.object({ stationId: id, title: z.string() }),
    /** 最后要进站（合入）的用户分支。 */
    targetBranch: z.string().min(1),
    /** 这条线路自己的分支。 */
    branch: z.string().min(1),
    /** 线路副本的位置，相对项目根目录。 */
    worktree: z.string().min(1),
    /** 进站优先级，数字小的先进。 */
    priority: z.number().int(),
    driver: z.object({ id: z.string().min(1), capabilities: capabilitiesSchema }),
  }),
  /** 在同一目标的几条备选线路里选定这一条进站。 */
  ev('line.selected', { lineId: id }),
  ev('line.abandoned', { lineId: id, reason: z.string() }),

  // ── 车站（中间站，来自 Agent 的计划）────────────────────────────────────
  /** index 是插入后它在这条线路现行路径里的位置，0 是起点后的第一站。 */
  ev('station.planned', { lineId: id, stationId: id, title: z.string().min(1), index: count }),
  ev('station.revised', {
    lineId: id,
    stationId: id,
    title: z.string().min(1).optional(),
    index: count.optional(),
  }),
  ev('station.removed', { lineId: id, stationId: id }),
  /** 调度模型核验通过。没通过时不记这个事件，而是亮红灯并写明原因。 */
  ev('station.verified', { lineId: id, stationId: id, summary: z.string() }),

  // ── 列车 ──────────────────────────────────────────────────────────────
  /** 列车离开一个站。第一次出现的 trainId 就是一辆新车。 */
  ev('train.departed', {
    lineId: id,
    trainId: id,
    fromStationId: id,
    /** 退站后分叉出来的新车，记下它接替的是哪辆车。 */
    forkedFrom: id.optional(),
  }),
  ev('train.arrived', {
    lineId: id,
    trainId: id,
    stationId: id,
    snapshot: snapshotSchema,
    /** 驱动给这一轮边界起的标识，退站分叉时要用。 */
    pointId: z.string().min(1).optional(),
    summary: z.string().optional(),
    changes: z.array(fileChangeSchema),
  }),
  ev('train.held', {
    lineId: id,
    trainId: id,
    /** stop：区间内被叫停；signal：到站遇红灯；check：核验没通过。 */
    cause: z.enum(['stop', 'signal', 'check']),
    reason: z.string().optional(),
  }),
  ev('train.released', { lineId: id, trainId: id }),
  ev('train.instructed', { lineId: id, trainId: id, text: z.string().min(1) }),
  ev('train.waiting', {
    lineId: id,
    trainId: id,
    reason: z.enum(['question', 'permission', 'claim', 'other']),
    detail: z.string(),
  }),
  ev('train.rolledBack', {
    lineId: id,
    trainId: id,
    toStationId: id,
    newTrainId: id,
    /** 被放弃的那一段末端的存档，废弃线靠它还能点开。 */
    discarded: snapshotSchema,
  }),
  /** 到达终点站。 */
  ev('train.finished', {
    lineId: id,
    trainId: id,
    snapshot: snapshotSchema,
    pointId: z.string().min(1).optional(),
    summary: z.string().optional(),
    changes: z.array(fileChangeSchema),
  }),
  ev('train.failed', {
    lineId: id,
    trainId: id,
    /** interrupted：服务重启时发现这辆车没有终止事件。 */
    kind: z.enum(['error', 'interrupted']),
    message: z.string(),
  }),

  // ── 信号机 ────────────────────────────────────────────────────────────
  ev('signal.set', {
    lineId: id,
    stationId: id,
    /** manual：用户事先放的；check：核验没通过；entry：进站前默认的那一盏。 */
    kind: z.enum(['manual', 'check', 'entry']),
    reason: z.string().optional(),
  }),
  ev('signal.cleared', { lineId: id, stationId: id }),

  // ── 区间占用 ──────────────────────────────────────────────────────────
  ev('claim.acquired', { lineId: id, trainId: id, path: z.string().min(1) }),
  ev('claim.blocked', { lineId: id, trainId: id, path: z.string().min(1), holderLineId: id }),
  ev('claim.released', { lineId: id, paths: z.array(z.string().min(1)) }),

  // ── 进站 ──────────────────────────────────────────────────────────────
  ev('merge.queued', { lineId: id }),
  ev('merge.rebased', { lineId: id, onto: sha, head: sha }),
  ev('merge.conflicted', { lineId: id, onto: sha, files: z.array(z.string().min(1)) }),
  ev('merge.entered', { lineId: id, targetBranch: z.string().min(1), commit: sha }),

  // ── 调度模型 ──────────────────────────────────────────────────────────
  ev('dispatcher.note', {
    kind: z.enum(['verification', 'collision', 'order', 'stall', 'trespass']),
    text: z.string().min(1),
    lineId: id.optional(),
    trainId: id.optional(),
    stationId: id.optional(),
  }),

  // ── 区间里发生的事 ────────────────────────────────────────────────────
  ev('tool.call', {
    lineId: id,
    trainId: id,
    callId: id,
    name: z.string().min(1),
    input: z.json(),
    /** 这次调用要写的文件，驱动能判断出来时才有。 */
    paths: z.array(z.string().min(1)).optional(),
  }),
  ev('tool.result', {
    lineId: id,
    trainId: id,
    callId: id,
    ok: z.boolean(),
    /** 输出的开头一段；完整输出不进日志。 */
    preview: z.string(),
    truncated: z.boolean(),
  }),
  ev('message', {
    lineId: id,
    trainId: id,
    role: z.enum(['agent', 'user', 'system']),
    text: z.string(),
  }),
] as const

const eventSchema = z.discriminatedUnion('type', schemas)

export type AetherEvent = z.infer<typeof eventSchema>
export type EventType = AetherEvent['type']
export type EventOf<T extends EventType> = Extract<AetherEvent, { type: T }>

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never

/** 还没写进日志的事件：版本、序号和时间由写日志的一方补上。 */
export type EventInput = DistributiveOmit<AetherEvent, 'v' | 'seq' | 'at'>

export const EVENT_TYPES: readonly EventType[] = schemas.map((schema) => schema.shape.type.value)

/**
 * 调度模型能产生的事件。它的权限低于用户：只能停车、亮红灯、记核验、写标注。
 * 放行、清除红灯、合入都不在其中。
 */
export const DISPATCHER_EVENT_TYPES: ReadonlySet<EventType> = new Set([
  'train.held',
  'signal.set',
  'station.verified',
  'dispatcher.note',
])

export type ParseResult = { ok: true; event: AetherEvent } | { ok: false; error: string }

/** 校验一个从日志或网络读进来的值是不是合法事件。不抛出。 */
export function parseEvent(value: unknown): ParseResult {
  const parsed = eventSchema.safeParse(value)
  if (!parsed.success) return { ok: false, error: z.prettifyError(parsed.error) }
  const event = parsed.data
  if (event.by === 'dispatcher' && !DISPATCHER_EVENT_TYPES.has(event.type)) {
    return { ok: false, error: `dispatcher 无权产生 ${event.type} 事件` }
  }
  return { ok: true, event }
}

/** 校验日志里的一行。不抛出。 */
export function parseEventLine(line: string): ParseResult {
  let value: unknown
  try {
    value = JSON.parse(line)
  } catch (cause) {
    return { ok: false, error: `不是合法的 JSON：${cause instanceof Error ? cause.message : String(cause)}` }
  }
  return parseEvent(value)
}

/** 给事件正文盖上版本、序号和时间。 */
export function stampEvent(input: EventInput, seq: number, at: number): AetherEvent {
  return { ...input, v: EVENT_VERSION, seq, at } as AetherEvent
}
