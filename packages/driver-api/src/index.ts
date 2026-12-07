/**
 * 驱动接口：Aether 内核与某一种 Agent 之间唯一的契约。
 *
 * 驱动只做翻译，不做决定。停车、发车、红灯、给新指令、退站，都是内核用下面
 * 这几个原语拼出来的策略。写一个新驱动只需要实现本文件里的两个接口。
 */

export interface DriverCapabilities {
  /** 能在工具调用执行前拦下它，等内核决定放行还是拒绝。 */
  gate: boolean
  /**
   * 能在放行一次工具调用的同时，让这一轮在该调用之后结束，不需要 Agent 配合。
   * 有它，"每站一轮"由宿主强制；没有它，只能靠启动指令加闸门拒绝。
   */
  endTurn: boolean
  /** 能从某一轮的边界分叉出一个新会话。 */
  fork: boolean
  /** 会报告结构化的计划（todo）。没有它，线路上只有起点和终点。 */
  plan: boolean
  /** 能在一轮进行中途送入新指令，不必等这一轮结束。 */
  steer: boolean
}

export interface AgentDriver {
  /** 驱动的名字，例如 "dsh"、"acp:gemini"、"mock"。 */
  readonly id: string
  readonly capabilities: DriverCapabilities
  /** 在 cwd 里开一个新会话并开始第一轮。 */
  start(opts: StartOptions): Promise<RunHandle>
}

export interface StartOptions {
  /** 用户给的目的地。 */
  goal: string
  /** 会话的工作目录，也就是线路副本。 */
  cwd: string
  /** 内核附加的启动指令，例如"每完成一步就结束本轮"。 */
  preamble: string
}

/** 一个正在进行的会话，也就是一辆车。 */
export interface RunHandle {
  /** 会话里发生的事，按发生顺序。会话结束时迭代结束。 */
  readonly events: AsyncIterable<DriverEvent>
  /**
   * 送入一段文字并开始下一轮：发车、继续、新指令都走这里。
   * 只应在会话静止时调用；capabilities.steer 为真时也可以在一轮进行中调用，
   * 文字会在下一次模型请求时生效。
   */
  send(text: string): Promise<void>
  /**
   * 中止当前这一轮。返回时保证没有任何工具调用还在执行，被闸门按住的调用也不会再执行。
   * 会话静止时调用是空操作。
   */
  stop(): Promise<void>
  /**
   * 设置闸门：此后每个工具调用执行前都先问它。
   * 闸门可以迟迟不返回，这段时间调用被按住。
   * capabilities.gate 为假的驱动不会调用它。
   */
  setGate(gate: Gate | null): void
  /**
   * 从某一轮的边界分叉出一个新会话，新会话只记得那一刻之前的事。
   * pointId 来自 turn-ended 事件。原会话不受影响。capabilities.fork 为假时抛出。
   */
  forkAt(pointId: string): Promise<RunHandle>
  /** 结束会话并释放资源。 */
  dispose(): Promise<void>
}

export type Gate = (request: ToolRequest) => Promise<GateDecision>

export interface ToolRequest {
  callId: string
  name: string
  input: unknown
  /** 这次调用要写的文件，相对 cwd。驱动判断不出来时为空数组。 */
  paths: string[]
  /** 这次调用若是在更新计划，这里是放行后生效的完整新计划。 */
  plan?: PlanStep[]
}

export type GateDecision =
  /** endTurn 只对 capabilities.endTurn 为真的驱动有效：放行，并在这次调用之后结束本轮。 */
  | { decision: 'allow'; endTurn?: boolean }
  /** reason 会原样说给 Agent 听，例如"已到站，请结束本轮"。 */
  | { decision: 'deny'; reason: string }

export interface PlanStep {
  /** 在一个会话内稳定。Agent 的 todo 没有 id 时由驱动合成：先按标题，再按位置。 */
  id: string
  title: string
  status: 'pending' | 'in_progress' | 'completed'
}

export type DriverEvent =
  /** Agent 报告或修改了计划。steps 是完整的最新计划，不是增量。 */
  | { type: 'plan-updated'; steps: PlanStep[] }
  | { type: 'turn-started' }
  /** 一轮结束，会话静止。pointId 标识这个边界，可交给 forkAt。 */
  | { type: 'turn-ended'; pointId: string; outcome: 'completed' | 'stopped' }
  | { type: 'tool-call'; callId: string; name: string; input: unknown; paths: string[] }
  | { type: 'tool-result'; callId: string; ok: boolean; output: string }
  | { type: 'message'; role: 'agent' | 'user'; text: string }
  /** 会话自己停下了，在等人：Agent 反问，或宿主弹出了权限询问。 */
  | { type: 'waiting'; reason: 'question' | 'permission' | 'other'; detail: string }
  /** 会话出错，无法继续。之后 events 结束。 */
  | { type: 'failed'; message: string }
