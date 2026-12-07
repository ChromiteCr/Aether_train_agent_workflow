/**
 * 驱动接口：Aether 内核与某一种 Agent 之间唯一的契约。
 *
 * 驱动只做翻译，不做决定。停车、发车、红灯、给新指令、退站，都是内核用下面
 * 这几个原语拼出来的策略。写一个新驱动只需要实现本文件里的两个接口。
 *
 * 驱动要守住两条保证，内核的一切策略都建立在它们上面：
 *
 * 1. 闸门：capabilities.gate 为真时，每一个会改动副本的工具调用在执行前都先问闸门，
 *    闸门没答复它就不执行。
 * 2. 静止：发出 turn-ended 的那一刻，副本里没有任何由这个会话启动的东西还在跑。
 *
 * 宿主里有会破坏这两条的能力时（后台任务、超时后转后台、子 Agent、自动续轮、
 * 申请更宽的沙箱权限），守住保证是驱动的责任：在宿主配置里关掉它，或者由驱动自己
 * 拒绝那些调用，或者等它们结束再发 turn-ended。驱动自己拒绝的调用不问闸门，但照常
 * 以 tool-call 和 tool-result 事件报告。
 */

export interface DriverCapabilities {
  /** 能在工具调用执行前拦下它，等内核决定放行还是拒绝。 */
  gate: boolean
  /**
   * 能在放行一次工具调用的同时，让这一轮在当前这一步结束时收尾，不需要 Agent 配合，
   * 也不多发一次模型请求。有它，"每站一轮"由宿主强制；没有它，只能靠启动指令加闸门拒绝。
   *
   * "这一步"是模型的一次回复连同它带出的全部工具调用。所以同一条回复里排在后面的调用
   * 仍然会来问闸门：内核用 endTurn 放行之后，在收到 turn-ended 之前应当拒绝其余的一切调用。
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
  /** 会话的工作目录，也就是线路副本。绝对路径。 */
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
   *
   * 一轮进行中送入文字会让这一轮继续下去，哪怕刚用 endTurn 放行过一次调用。
   * 这时闸门仍然有效，内核照旧拒绝，直到 turn-ended。
   */
  send(text: string): Promise<void>
  /**
   * 中止当前这一轮。返回时保证：没有任何工具调用还在执行，被闸门按住的调用不会再执行，
   * 这个会话启动的后台任务也都已结束。之后会有一个 outcome 为 stopped 的 turn-ended。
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
   * 从某一轮的边界分叉出一个新会话，新会话只记得那一刻之前的事。原会话不受影响。
   *
   * pointId 来自 turn-ended 事件，只在一条会话谱系内有意义：可以是这个句柄自己产生的，
   * 也可以是它从祖先那里继承来的（它是从某个祖先分叉出来的，那个祖先在分叉点之前
   * 产生的 pointId 对它同样有效）。所以退站之后可以丢掉被换下的句柄，以后再退站时
   * 在新句柄上调用即可。别的谱系的 pointId 无效。
   *
   * 句柄不跨进程：驱动所在的进程重启后，之前的 pointId 全部作废，退站改走
   * "开新会话并交代已完成的站"。capabilities.fork 为假时抛出。
   */
  forkAt(pointId: string): Promise<RunHandle>
  /** 结束会话并释放资源。不影响从它分叉出去的会话。 */
  dispose(): Promise<void>
}

export type Gate = (request: ToolRequest) => Promise<GateDecision>

export interface ToolRequest {
  callId: string
  name: string
  input: unknown
  /**
   * 这次调用要写的文件。在 cwd 之内的写成相对 cwd 的路径，之外的写成绝对路径；
   * 相对路径由驱动按会话当时的工作目录解析好。驱动判断不出来时为空数组：
   * 命令行造成的写入就判断不出来，内核只能在到站时从存档的差异里发现。
   */
  paths: string[]
  /** 这次调用若是在更新计划，这里是放行后生效的完整新计划。 */
  plan?: PlanStep[]
}

export type GateDecision =
  /**
   * endTurn 只对 capabilities.endTurn 为真的驱动有效：放行，并让这一轮在当前这一步
   * 结束时收尾。到站的时刻是随后的 turn-ended，不是这次放行。
   */
  | { decision: 'allow'; endTurn?: boolean }
  /** reason 会原样说给 Agent 听，例如"已到站，请结束本轮"。被拒绝不会结束这一轮。 */
  | { decision: 'deny'; reason: string }

export interface PlanStep {
  /**
   * 只在一个会话（一个 RunHandle）内稳定，分叉出的会话重新编号。
   * Agent 的 todo 没有 id 时由驱动合成：先按标题，再按位置。
   * 内核给车站另起自己的 id，不把它写进事件日志。
   */
  id: string
  title: string
  status: 'pending' | 'in_progress' | 'completed'
}

export type DriverEvent =
  /** Agent 报告或修改了计划。steps 是完整的最新计划，不是增量。 */
  | { type: 'plan-updated'; steps: PlanStep[] }
  /**
   * 新的一轮开始。通常由 send 引起，但不保证：有的宿主会自己开一轮。
   * 内核不能假设"我没发车，车就不会动"；车停着的时候，靠闸门拒绝一切调用来保证它不动。
   */
  | { type: 'turn-started' }
  /**
   * 一轮结束，会话静止（见文件开头的第二条保证）。pointId 标识这个边界，可交给 forkAt。
   *
   * completed：模型自己说完了，或者被 endTurn 收尾。
   * stopped：被 stop() 中止。这一轮里做了一半的事留在副本里。
   * error：这一轮失败了（例如模型服务出错），会话还在，可以再 send。message 是原因。
   * limit：模型的输出被长度上限截断，这一轮没做完。
   */
  | { type: 'turn-ended'; pointId: string; outcome: 'completed' | 'stopped' | 'error' | 'limit'; message?: string }
  | { type: 'tool-call'; callId: string; name: string; input: unknown; paths: string[] }
  /**
   * ok 是工具自己报告的成败。运行命令的工具即使命令失败也常常报成功，
   * 所以驱动拿得到退出码时放在 exitCode 里。
   */
  | { type: 'tool-result'; callId: string; ok: boolean; output: string; exitCode?: number }
  | { type: 'message'; role: 'agent' | 'user'; text: string }
  /**
   * 宿主有专门的"向用户提问"能力，Agent 用它问了一个问题，会话在等回答。用 send 回答。
   * 没有这种能力的宿主不发这个事件：Agent 反问时只是结束这一轮，由内核从
   * "一轮结束但没有到站"推断出来。
   *
   * 权限询问不走这里。会触发宿主权限询问的调用先经过闸门，由内核决定。
   */
  | { type: 'waiting'; reason: 'question' | 'other'; detail: string }
  /** 会话出错，无法继续。之后 events 结束。 */
  | { type: 'failed'; message: string }
