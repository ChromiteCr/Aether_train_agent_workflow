import { describe, expect, it } from 'vitest'
import {
  DISPATCHER_EVENT_TYPES,
  EVENT_TYPES,
  EVENT_VERSION,
  parseEvent,
  parseEventLine,
  stampEvent,
  type AetherEvent,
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

describe('事件模式', () => {
  it('覆盖设计文档列出的全部事件类型', () => {
    expect([...EVENT_TYPES].sort()).toEqual([...DESIGNED_TYPES].sort())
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
    expect(parseEvent({ ...base, type: 'signal.cleared', lineId: 'L1', stationId: 'S3' }).ok).toBe(false)
    expect(parseEvent({ ...base, type: 'train.released', lineId: 'L1', trainId: 'T1' }).ok).toBe(false)
  })

  it('同样的事件由用户发出则合法', () => {
    const result = parseEvent({ ...base, by: 'user', type: 'signal.cleared', lineId: 'L1', stationId: 'S3' })
    expect(result.ok).toBe(true)
  })
})

describe('stampEvent', () => {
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
