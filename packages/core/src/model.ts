import type { Actor, Capabilities, FileChange, Snapshot } from './events.ts'

/**
 * 线网在某一刻的状态，也就是把事件日志重放到某个序号后得到的东西。
 * 服务端和浏览器用同一个归并器算出它（归并器在 A1 实现）。
 */

export type LineId = string
export type TrainId = string
export type StationId = string

/**
 * 线网上的端点站：一个仓库状态。
 * 作为起点时它是"当前状态"，作为终点时它是"目标"。
 * 一条线路进站后，它的终点站可以成为后来线路的起点站。
 */
export interface Endpoint {
  id: StationId
  title: string
  /** 作为起点时，出发那一刻的存档。 */
  snapshot?: Snapshot
}

/**
 * planned：还没到。
 * arrived：到过，有存档，可以退回来。
 * passed：做完了但没在这里停（Agent 一口气完成了几步），没有存档，不能退回来。
 *         一辆车到达某站时，现行路径上排在它前面、还是 planned 的站都变成 passed。
 */
export type StopStatus = 'planned' | 'arrived' | 'passed'

/** 中间站：Agent 计划里的一个子目标。 */
export interface Stop {
  id: StationId
  lineId: LineId
  title: string
  status: StopStatus
  /** 以下几项到站后才有。到过的站不再变。 */
  arrivedAt?: number
  arrivedBy?: TrainId
  snapshot?: Snapshot
  pointId?: string
  summary?: string
  changes?: FileChange[]
  /** 调度模型核验通过后才有。 */
  verified?: { summary: string; at: number }
}

/** 退站后留下的废弃线：从某一站岔出去、不再有车跑的一段。 */
export interface AbandonedBranch {
  /** 岔出的位置：一个中间站，或者起点站。 */
  fromStationId: StationId
  /** 被换下的那辆车。 */
  trainId: TrainId
  /** 退站那一刻排在 fromStationId 之后的所有站，不论到没到过，按原来的顺序。 */
  stopIds: StationId[]
  /** 被放弃时末端的存档。 */
  discarded: Snapshot
}

/**
 * running：有车在跑或停在途中
 * arrived：车到了终点，还没排队进站
 * queued：在进站队列里
 * ready：已对齐目标分支，等进站口的红灯放行
 * conflicted：对齐时有冲突，正在让行并自行解决
 * entered：已进站（已合入）
 * abandoned：废弃
 */
export type LineStatus = 'running' | 'arrived' | 'queued' | 'ready' | 'conflicted' | 'entered' | 'abandoned'

export interface Line {
  id: LineId
  name: string
  goal: string
  originId: StationId
  terminusId: StationId
  targetBranch: string
  branch: string
  worktree: string
  /** 数字小的先进站。 */
  priority: number
  driver: { id: string; capabilities: Capabilities }
  status: LineStatus
  /** 现行路径上的中间站，按顺序。不含起点和终点。 */
  stopIds: StationId[]
  abandoned: AbandonedBranch[]
  /** 这条线路上现役的车。退站后换成新车。 */
  trainId: TrainId | null
  createdAt: number
}

/**
 * running：在区间里跑
 * dwelling：到站了，没有红灯，马上会自动继续
 * held：被叫停、停在红灯前，或是退站后刚换上来的新车，等发车
 * waiting：自己停下了（反问、权限询问、前方区间占用），等人或等条件
 * finished：到了终点。不是终态：进站对齐有冲突时它会再次离站
 * failed：出错或中断
 * retired：被退站换下
 *
 * held 和 waiting 都由 train.released 结束。
 */
export type TrainStatus = 'running' | 'dwelling' | 'held' | 'waiting' | 'finished' | 'failed' | 'retired'

export interface Train {
  id: TrainId
  lineId: LineId
  status: TrainStatus
  /** 最近到达或离开的站。 */
  stationId: StationId
  /** 为真时车在 stationId 之后的区间里，否则停在站上。 */
  inSection: boolean
  /** rollback：退站后换上来的新车，还没发过车。它没有对应的 train.held 事件。 */
  hold?: { cause: 'stop' | 'signal' | 'check' | 'rollback'; reason?: string; by: Actor }
  waiting?: { reason: 'question' | 'permission' | 'claim' | 'other'; detail: string }
  /** 已给出、还没随下一次发车送达的新指令。 */
  pendingInstructions: string[]
  /** 退站换上来的车，记下它接替的是哪辆。来自 train.rolledBack。 */
  forkedFrom?: TrainId
}

/** 一个站上同一种灯最多一盏，所以（线路、车站、种类）就是一盏灯的身份。 */
export interface Signal {
  lineId: LineId
  stationId: StationId
  kind: 'manual' | 'check' | 'entry'
  by: Actor
  reason?: string
}

/** 一个文件被哪条线路占着。 */
export interface Claim {
  path: string
  lineId: LineId
  trainId: TrainId
}

export interface DispatcherNote {
  seq: number
  at: number
  kind: 'verification' | 'collision' | 'order' | 'stall' | 'trespass'
  text: string
  lineId?: LineId
  trainId?: TrainId
  stationId?: StationId
}

export interface NetworkState {
  /** 已经归并到的最后一个事件序号；还没有事件时是 -1。 */
  seq: number
  endpoints: Record<StationId, Endpoint>
  lines: Record<LineId, Line>
  stops: Record<StationId, Stop>
  trains: Record<TrainId, Train>
  signals: Signal[]
  claims: Record<string, Claim>
  /** 进站队列，队首先进。 */
  mergeQueue: LineId[]
  notes: DispatcherNote[]
}
