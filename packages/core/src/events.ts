import { z } from 'zod'

/**
 * 事件日志的模式。
 *
 * 每个项目有一个只追加的 JSONL 文件，一行一个事件。界面上的一切状态都由
 * 按顺序重放这些事件得到，所以这里是整个系统的事实来源。
 *
 * 版本号在已有事件的含义或必填字段改变时加一。新增事件类型不加版本号，但旧的
 * 读取方不认识新类型，会把那一行报成错误；读日志的一方遇到错误行要停下来报告，
 * 不能跳过，否则重放出来的状态是错的。
 *
 * `by` 记的是"谁决定了这件事"，不是谁写的日志：Agent 决定它的计划、工具调用和
 * 说的话；调度模型决定核验结论；用户决定放行、清灯、退站、合入；其余由内核
 * 观察到并记为 system。各方能产生哪些事件见文件末尾的权限检查。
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
  /**
   * stationId 由内核分配，在整个日志里唯一；驱动报上来的计划步骤 id 只在一个会话内
   * 稳定，不能直接拿来用。
   * index 是插入后它在这条线路现行路径的中间站里的位置，0 是起点后的第一站。
   * 现行路径包含已到和已通过的站；新站只能插在它们之后。
   */
  ev('station.planned', { lineId: id, stationId: id, title: z.string().min(1), index: count }),
  /**
   * 改名或挪位置，只对还没到的站有效。index 的算法：先把这一站从现行路径里取出来，
   * 再插到这个位置。Agent 不按顺序完成时，内核先把完成的那一站挪到未到站的最前面，
   * 再记到站，所以已到的站永远排在未到的站之前。
   */
  ev('station.revised', {
    lineId: id,
    stationId: id,
    title: z.string().min(1).optional(),
    index: count.optional(),
  }),
  /**
   * 只对还没到的站有效。这一站上若有红灯，内核在这之前先用 signal.cleared 和
   * signal.set 把它们挪到下一个仍存在的站；归并器不替它挪，只丢掉还留在这一站上的灯。
   */
  ev('station.removed', { lineId: id, stationId: id }),
  /** 调度模型核验通过。没通过时不记这个事件，而是亮红灯并写明原因。 */
  ev('station.verified', { lineId: id, stationId: id, summary: z.string() }),

  // ── 列车 ──────────────────────────────────────────────────────────────
  /**
   * 列车离开一个站，进入区间。
   * 一条线路的第一辆车由它产生（fromStationId 是起点站）；退站后的新车由
   * train.rolledBack 产生，之后离站时 trainId 已经存在。
   * 到了终点的车也可以再次离站：进站对齐有冲突时线路上会追加一站。
   */
  ev('train.departed', { lineId: id, trainId: id, fromStationId: id }),
  /**
   * 列车在一个中间站停下，会话静止，副本已存档。
   * 现行路径上排在这一站之前、还没到过的站，从这一刻起算"已通过"：Agent 做完了
   * 它们但没有在那里停，所以那里没有存档，也不能退回去。
   */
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
  /**
   * 列车不再停着。train.held 和 train.waiting 都只由它结束：用户发车、回答了反问、
   * 批准了权限、前方区间让出来了，记的都是这一个事件。
   * 它只说"可以走了"；真正离站时另有 train.departed。
   */
  ev('train.released', { lineId: id, trainId: id }),
  /** 给列车的新指令。车停着时，它随下一次发车送达；车在跑且驱动支持中途送入时，立刻送达。 */
  ev('train.instructed', { lineId: id, trainId: id, text: z.string().min(1) }),
  /**
   * 列车自己停下了，在等人或等条件。由 train.released 结束。
   * question：一轮结束了，但没有到站，Agent 在反问或者说它做不下去。
   * permission：一次工具调用需要用户点头，闸门正按着它。
   * claim：要写的文件被别的线路占着，闸门正按着这次调用。
   */
  ev('train.waiting', {
    lineId: id,
    trainId: id,
    reason: z.enum(['question', 'permission', 'claim', 'other']),
    detail: z.string(),
  }),
  /**
   * 退站。trainId 这辆车就此退役；现行路径上排在 toStationId 之后的所有站（到过的、
   * 通过的、还没到的）连同这辆车一起移到一条废弃线上，不再变化。
   * newTrainId 是接替它的新车：由这个事件产生，停在 toStationId，状态是"等发车"，
   * 直到 train.released。新车的计划由它自己重新报，内核给那些站分配新的 stationId。
   * toStationId 可以是起点站。
   */
  ev('train.rolledBack', {
    lineId: id,
    trainId: id,
    toStationId: id,
    newTrainId: id,
    /** 被放弃的那一段末端的存档，废弃线靠它还能点开。 */
    discarded: snapshotSchema,
  }),
  /**
   * 到达终点站。Agent 做完最后一步时，内核先记最后一个中间站的 train.arrived，
   * 紧接着记这个事件，两者用同一份存档；没有中间站的线路只记这一个。
   * 它不是这辆车的最后一个事件：进站对齐有冲突时车会再次离站，之后再记一次。
   */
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
  /** 一个站上同一种灯最多一盏；不同种的灯可以同时亮着，要分别清除。 */
  ev('signal.cleared', { lineId: id, stationId: id, kind: z.enum(['manual', 'check', 'entry']) }),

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
    /** 工具自己报告的成败。命令行工具即使命令失败，这里也常常是 true，要看 exitCode。 */
    ok: z.boolean(),
    /** 命令的退出码，只有运行命令的工具才有，而且驱动要能拿得到。 */
    exitCode: z.number().int().optional(),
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
 * 放行、清除红灯、合入都不在其中。它亮的红灯只能是核验那一种。
 */
export const DISPATCHER_EVENT_TYPES: ReadonlySet<EventType> = new Set([
  'train.held',
  'signal.set',
  'station.verified',
  'dispatcher.note',
])

/** 只有调度模型能产生的事件：别人不能替它下核验结论，也不能冒它的名写标注。 */
export const DISPATCHER_ONLY_EVENT_TYPES: ReadonlySet<EventType> = new Set(['station.verified', 'dispatcher.note'])

/** Agent 能产生的事件：它的计划、它的工具调用、它说的话、它的反问。 */
export const AGENT_EVENT_TYPES: ReadonlySet<EventType> = new Set([
  'station.planned',
  'station.revised',
  'station.removed',
  'tool.call',
  'tool.result',
  'message',
  'train.waiting',
])

/**
 * 这个事件由这一方产生是否越权。越权时返回原因，否则返回 undefined。
 * 读日志（parseEvent）和写日志（stampEvent）用的是同一份检查。
 */
export function authorityError(event: { by: Actor; type: EventType; kind?: unknown }): string | undefined {
  const denied = `${event.by} 无权产生 ${event.type} 事件`
  if (event.by !== 'dispatcher' && DISPATCHER_ONLY_EVENT_TYPES.has(event.type)) return denied
  if (event.by === 'agent' && !AGENT_EVENT_TYPES.has(event.type)) return denied
  if (event.by === 'dispatcher') {
    if (!DISPATCHER_EVENT_TYPES.has(event.type)) return denied
    if (event.type === 'signal.set' && event.kind !== 'check') return `dispatcher 只能亮核验的红灯，不能亮 ${String(event.kind)}`
  }
  return undefined
}

export type ParseResult = { ok: true; event: AetherEvent } | { ok: false; error: string }

/** 校验一个从日志或网络读进来的值是不是合法事件。不抛出。 */
export function parseEvent(value: unknown): ParseResult {
  const parsed = eventSchema.safeParse(value)
  if (!parsed.success) return { ok: false, error: z.prettifyError(parsed.error) }
  const event = parsed.data
  const denied = authorityError(event)
  if (denied) return { ok: false, error: denied }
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

/** 给事件正文盖上版本、序号和时间。越权的事件在这里就抛出，进不了日志。 */
export function stampEvent(input: EventInput, seq: number, at: number): AetherEvent {
  const denied = authorityError(input)
  if (denied) throw new Error(denied)
  return { ...input, v: EVENT_VERSION, seq, at } as AetherEvent
}
