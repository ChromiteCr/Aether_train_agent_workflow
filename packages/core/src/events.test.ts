import { describe, expect, it } from 'vitest'
import {
  AGENT_EVENT_TYPES,
  DISPATCHER_EVENT_TYPES,
  DISPATCHER_ONLY_EVENT_TYPES,
  EVENT_TYPES,
  EVENT_VERSION,
  parseEvent,
  parseEventLine,
  stampEvent,
  type AetherEvent,
  type EventType,
} from './events.ts'

const arrived = {
  v: EVENT_VERSION,
  seq: 12,
  at: 1_796_600_000_000,
  by: 'system',
  type: 'train.arrived',
  lineId: 'L1',
  trainId: 'T1',
  stationId: 'S3',
  snapshot: { ref: 'refs/aether/L1/T1/3', commit: 'c0ffee1', tree: 'beef002' },
  pointId: 'turn-3',
  summary: '接口已改完，测试通过',
  changes: [{ path: 'src/api.ts', status: 'modified', additions: 14, deletions: 3 }],
} as const

// 设计文档里列出的全部事件类型。事件模式增删类型时，这里和文档要一起改。
const DESIGNED_TYPES = [
  'line.created',
  'line.selected',
  'line.abandoned',
  'station.planned',
  'station.revised',
  'station.removed',
  'station.verified',
  'train.departed',
  'train.arrived',
  'train.held',
  'train.released',
  'train.instructed',
  'train.waiting',
  'train.rolledBack',
  'train.finished',
  'train.failed',
  'signal.set',
  'signal.cleared',
  'claim.acquired',
  'claim.blocked',
  'claim.released',
  'merge.queued',
  'merge.rebased',
  'merge.conflicted',
  'merge.entered',
  'dispatcher.note',
  'tool.call',
  'tool.result',
  'message',
]

const snapshot = { ref: 'refs/aether/L1/T1/3', commit: 'c0ffee1', tree: 'beef002' }
const capabilities = { gate: true, endTurn: true, fork: true, plan: true, steer: true }

// 每种事件一条合法的样例正文（不含版本、序号、时间）。
const SAMPLES: Record<EventType, Record<string, unknown>> = {
  'line.created': {
    by: 'user',
    lineId: 'L1',
    name: '一号线',
    goal: '给接口加上分页',
    origin: { stationId: 'O1', title: '当前状态', snapshot },
    terminus: { stationId: 'D1', title: '接口支持分页' },
    targetBranch: 'main',
    branch: 'aether/L1',
    worktree: '.aether/worktrees/L1',
    priority: 0,
    driver: { id: 'dsh', capabilities },
  },
  'line.selected': { by: 'user', lineId: 'L1' },
  'line.abandoned': { by: 'user', lineId: 'L1', reason: '选了另一条' },
  'station.planned': { by: 'agent', lineId: 'L1', stationId: 'S1', title: '改接口', index: 0 },
  'station.revised': { by: 'agent', lineId: 'L1', stationId: 'S1', title: '改接口和测试' },
  'station.removed': { by: 'agent', lineId: 'L1', stationId: 'S1' },
  'station.verified': { by: 'dispatcher', lineId: 'L1', stationId: 'S1', summary: '测试通过' },
  'train.departed': { by: 'system', lineId: 'L1', trainId: 'T1', fromStationId: 'O1' },
  'train.arrived': { by: 'system', lineId: 'L1', trainId: 'T1', stationId: 'S1', snapshot, changes: [] },
  'train.held': { by: 'user', lineId: 'L1', trainId: 'T1', cause: 'stop' },
  'train.released': { by: 'user', lineId: 'L1', trainId: 'T1' },
  'train.instructed': { by: 'user', lineId: 'L1', trainId: 'T1', text: '先别动数据库' },
  'train.waiting': { by: 'agent', lineId: 'L1', trainId: 'T1', reason: 'question', detail: '用哪种分页？' },
  'train.rolledBack': { by: 'user', lineId: 'L1', trainId: 'T1', toStationId: 'S1', newTrainId: 'T2', discarded: snapshot },
  'train.finished': { by: 'system', lineId: 'L1', trainId: 'T1', snapshot, changes: [] },
  'train.failed': { by: 'system', lineId: 'L1', trainId: 'T1', kind: 'error', message: '模型服务不可用' },
  'signal.set': { by: 'user', lineId: 'L1', stationId: 'S2', kind: 'manual' },
  'signal.cleared': { by: 'user', lineId: 'L1', stationId: 'S2', kind: 'manual' },
  'claim.acquired': { by: 'system', lineId: 'L1', trainId: 'T1', path: 'src/api.ts' },
  'claim.blocked': { by: 'system', lineId: 'L1', trainId: 'T1', path: 'src/api.ts', holderLineId: 'L2' },
  'claim.released': { by: 'system', lineId: 'L1', paths: ['src/api.ts'] },
  'merge.queued': { by: 'system', lineId: 'L1' },
  'merge.rebased': { by: 'system', lineId: 'L1', onto: 'c0ffee1', head: 'c0ffee2' },
  'merge.conflicted': { by: 'system', lineId: 'L1', onto: 'c0ffee1', files: ['src/api.ts'] },
  'merge.entered': { by: 'user', lineId: 'L1', targetBranch: 'main', commit: 'c0ffee2' },
  'dispatcher.note': { by: 'dispatcher', kind: 'collision', text: '一号线和二号线都要改 src/api.ts' },
  'tool.call': { by: 'agent', lineId: 'L1', trainId: 'T1', callId: 'c1', name: 'write', input: { file_path: 'a.txt' } },
  'tool.result': { by: 'agent', lineId: 'L1', trainId: 'T1', callId: 'c1', ok: true, preview: '', truncated: false },
  message: { by: 'agent', lineId: 'L1', trainId: 'T1', role: 'agent', text: '改完了。' },
}

const stamped = (type: EventType, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  v: EVENT_VERSION,
  seq: 1,
  at: 1,
  type,
  ...SAMPLES[type],
  ...extra,
})

describe('事件模式', () => {
  it('覆盖设计文档列出的全部事件类型', () => {
    expect([...EVENT_TYPES].sort()).toEqual([...DESIGNED_TYPES].sort())
  })

  it.each(DESIGNED_TYPES as EventType[])('接受一条合法的 %s 事件，并原样返回', (type) => {
    const result = parseEvent(stamped(type))
    expect(result).toEqual({ ok: true, event: stamped(type) })
  })

  it('清除红灯必须说明清的是哪一盏', () => {
    const { kind: _omitted, ...rest } = stamped('signal.cleared')
    const result = parseEvent(rest)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toContain('kind')
  })

  it('发车事件不再记接替关系：新车由退站事件产生', () => {
    const result = parseEvent(stamped('train.departed', { forkedFrom: 'T0' }))
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.event).not.toHaveProperty('forkedFrom')
  })

  it('工具结果可以带命令的退出码', () => {
    const result = parseEvent(stamped('tool.result', { ok: false, exitCode: 1 }))
    expect(result.ok).toBe(true)
    if (result.ok && result.event.type === 'tool.result') expect(result.event.exitCode).toBe(1)
    expect(parseEvent(stamped('tool.result', { exitCode: 1.5 })).ok).toBe(false)
  })

  it('接受一条合法的到站事件', () => {
    const result = parseEvent(arrived)
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.event).toEqual(arrived)
  })

  it('写成一行 JSON 再读回来，内容不变', () => {
    const result = parseEventLine(JSON.stringify(arrived))
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.event).toEqual(arrived)
  })

  it('拒绝未知的事件类型', () => {
    const result = parseEvent({ ...arrived, type: 'train.teleported' })
    expect(result.ok).toBe(false)
  })

  it('拒绝缺字段的事件，并指出是哪个字段', () => {
    const { stationId: _omitted, ...rest } = arrived
    const result = parseEvent(rest)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toContain('stationId')
  })

  it('拒绝版本不符的事件', () => {
    const result = parseEvent({ ...arrived, v: EVENT_VERSION + 1 })
    expect(result.ok).toBe(false)
  })

  it('一行不是合法 JSON 时返回错误而不是抛出', () => {
    const result = parseEventLine('{"v":1,"seq":')
    expect(result.ok).toBe(false)
  })
})

describe('调度模型的权限边界', () => {
  const base = { v: EVENT_VERSION, seq: 1, at: 1, by: 'dispatcher' } as const

  it('可以停车、亮红灯、记核验、写标注', () => {
    expect([...DISPATCHER_EVENT_TYPES].sort()).toEqual(
      ['dispatcher.note', 'signal.set', 'station.verified', 'train.held'].sort(),
    )
    const red = parseEvent({
      ...base,
      type: 'signal.set',
      lineId: 'L1',
      stationId: 'S3',
      kind: 'check',
      reason: '测试没有跑过',
    })
    expect(red.ok).toBe(true)
  })

  it('不能合入', () => {
    const result = parseEvent({
      ...base,
      type: 'merge.entered',
      lineId: 'L1',
      targetBranch: 'main',
      commit: 'c0ffee1',
    })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toContain('dispatcher')
  })

  it('不能清除红灯，也不能发车', () => {
    expect(parseEvent({ ...base, type: 'signal.cleared', lineId: 'L1', stationId: 'S3', kind: 'check' }).ok).toBe(false)
    expect(parseEvent({ ...base, type: 'train.released', lineId: 'L1', trainId: 'T1' }).ok).toBe(false)
  })

  it('同样的事件由用户发出则合法', () => {
    const result = parseEvent({ ...base, by: 'user', type: 'signal.cleared', lineId: 'L1', stationId: 'S3', kind: 'check' })
    expect(result.ok).toBe(true)
  })
})

describe('谁能产生哪些事件', () => {
  const rejected = (type: EventType, by: string, extra: Record<string, unknown> = {}) => {
    const result = parseEvent(stamped(type, { by, ...extra }))
    return result.ok ? undefined : result.error
  }

  it('调度模型只能亮核验的红灯，不能替用户放灯', () => {
    expect(rejected('signal.set', 'dispatcher', { kind: 'check' })).toBeUndefined()
    expect(rejected('signal.set', 'dispatcher', { kind: 'manual' })).toContain('dispatcher')
    expect(rejected('signal.set', 'dispatcher', { kind: 'entry' })).toContain('dispatcher')
  })

  it('核验和标注只能出自调度模型', () => {
    expect([...DISPATCHER_ONLY_EVENT_TYPES].sort()).toEqual(['dispatcher.note', 'station.verified'])
    for (const by of ['user', 'agent', 'system']) {
      expect(rejected('station.verified', by)).toContain(by)
      expect(rejected('dispatcher.note', by)).toContain(by)
    }
  })

  it('Agent 只能报计划、报工具调用、说话和反问', () => {
    expect([...AGENT_EVENT_TYPES].sort()).toEqual(
      ['message', 'station.planned', 'station.removed', 'station.revised', 'tool.call', 'tool.result', 'train.waiting'].sort(),
    )
    for (const type of AGENT_EVENT_TYPES) expect(rejected(type, 'agent')).toBeUndefined()
  })

  it('Agent 不能放行、清灯、合入，也不能给自己记核验', () => {
    for (const type of ['train.released', 'signal.cleared', 'merge.entered', 'station.verified', 'line.selected'] as const) {
      expect(rejected(type, 'agent')).toContain('agent')
    }
  })

  it('用户和系统可以产生其余的全部事件', () => {
    for (const type of EVENT_TYPES) {
      if (DISPATCHER_ONLY_EVENT_TYPES.has(type)) continue
      expect(rejected(type, 'user')).toBeUndefined()
      expect(rejected(type, 'system')).toBeUndefined()
    }
  })
})

describe('stampEvent', () => {
  it('越权的事件盖不了章', () => {
    expect(() =>
      stampEvent({ by: 'dispatcher', type: 'merge.entered', lineId: 'L1', targetBranch: 'main', commit: 'c0ffee1' }, 1, 1),
    ).toThrow('dispatcher')
    expect(() => stampEvent({ by: 'agent', type: 'train.released', lineId: 'L1', trainId: 'T1' }, 1, 1)).toThrow('agent')
    expect(() =>
      stampEvent({ by: 'dispatcher', type: 'signal.set', lineId: 'L1', stationId: 'S1', kind: 'manual' }, 1, 1),
    ).toThrow('dispatcher')
  })


  it('给事件正文盖上版本、序号和时间', () => {
    const event: AetherEvent = stampEvent(
      { by: 'user', type: 'train.released', lineId: 'L1', trainId: 'T1' },
      7,
      1_796_600_000_123,
    )
    expect(event).toEqual({
      v: EVENT_VERSION,
      seq: 7,
      at: 1_796_600_000_123,
      by: 'user',
      type: 'train.released',
      lineId: 'L1',
      trainId: 'T1',
    })
    expect(parseEvent(event).ok).toBe(true)
  })
})
