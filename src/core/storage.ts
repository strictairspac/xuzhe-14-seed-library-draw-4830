import { seedRecords } from '../domain/records'
import { fingerprintItems } from './ledger'
import type { Handoff, Role, Snapshot, State } from './types'

export const storageKey = 'xuzhe-14-seed-library-draw:workspace:v1'
/** 历史键名即 v1；新结构仍写同一键，读取时迁移，保证刷新与旧标签页数据延续。 */
const LEGACY_KEYS = ['xuzhe-14-seed-library-draw:workspace:v1']

function isRole(value: unknown): value is Role {
  return value === 'operator' || value === 'reviewer' || value === 'reader'
}

function migrateRun(raw: Record<string, unknown>): Snapshot | undefined {
  if (typeof raw.id !== 'string' || !raw.result || typeof raw.result !== 'object') return undefined
  const result = raw.result as Snapshot['result']
  const sourceIds = Array.isArray(raw.sourceIds) ? (raw.sourceIds as unknown[]).filter((id): id is string => typeof id === 'string') : []
  const sourceFingerprints = (raw.sourceFingerprints ?? {}) as Record<string, string>
  return {
    id: raw.id,
    orderNo: typeof raw.orderNo === 'string' ? raw.orderNo : '',
    at: typeof raw.at === 'string' ? raw.at : new Date().toISOString(),
    scenario: typeof raw.scenario === 'string' ? raw.scenario : '历史演算',
    parameters: (raw.parameters as Snapshot['parameters']) ?? {},
    inputs: Array.isArray(raw.inputs) ? (raw.inputs as string[]) : [],
    sourceIds,
    sourceFingerprints,
    fingerprint: typeof raw.fingerprint === 'string' ? raw.fingerprint : '',
    result,
  }
}

function migrateHandoff(raw: Record<string, unknown>): Handoff | undefined {
  if (typeof raw.runId !== 'string') return undefined
  const deductions = Array.isArray(raw.deductions)
    ? (raw.deductions as unknown[]).map(line => {
        const row = line as Record<string, unknown>
        return { crop: String(row.crop ?? ''), bags: Number(row.bags) || 0 }
      }).filter(line => line.crop && line.bags > 0)
    : []
  return {
    runId: raw.runId,
    orderNo: typeof raw.orderNo === 'string' ? raw.orderNo : '',
    at: typeof raw.at === 'string' ? raw.at : new Date().toISOString(),
    note: typeof raw.note === 'string' ? raw.note : '',
    idempotencyKey: typeof raw.idempotencyKey === 'string' ? raw.idempotencyKey : raw.runId,
    deductions,
    ledgerAfter: (raw.ledgerAfter as Record<string, number>) ?? {},
  }
}

export function defaultState(): State {
  const items = structuredClone(seedRecords)
  return { version: 2, rev: 0, orderSeq: 0, items, runs: [], handoffs: [], role: 'operator' }
}

export function readState(): State | undefined {
  try {
    const rawText = localStorage.getItem(storageKey) ?? LEGACY_KEYS.map(key => localStorage.getItem(key)).find(Boolean) ?? null
    if (!rawText) return undefined
    const data = JSON.parse(rawText) as Partial<State> & Record<string, unknown>
    if (!Array.isArray(data.items) || !Array.isArray(data.runs) || !Array.isArray(data.handoffs)) return undefined
    if (!isRole(data.role)) return undefined
    const runs = (data.runs as unknown[]).map(row => migrateRun(row as Record<string, unknown>)).filter((run): run is Snapshot => Boolean(run))
    const handoffs = (data.handoffs as unknown[]).map(row => migrateHandoff(row as Record<string, unknown>)).filter((h): h is Handoff => Boolean(h))
    // 旧版演算没有发袋单编号：按时间先后补编 FD-001…，新单序号接续。
    const chronological = [...runs].sort((a, b) => a.at.localeCompare(b.at))
    let maxSeq = 0
    chronological.forEach((run, index) => {
      const matched = /FD-(\d+)/.exec(run.orderNo)
      if (matched) maxSeq = Math.max(maxSeq, Number(matched[1]))
      if (!run.orderNo) run.orderNo = 'FD-' + String(index + 1).padStart(3, '0')
    })
    const orderSeq = typeof data.orderSeq === 'number' ? Math.max(data.orderSeq, maxSeq) : Math.max(runs.length, maxSeq)
    return {
      version: 2,
      rev: typeof data.rev === 'number' ? data.rev : 0,
      orderSeq,
      items: data.items as State['items'],
      runs,
      handoffs,
      role: data.role,
    }
  } catch {
    return undefined
  }
}

export function writeState(state: State): string {
  try {
    localStorage.setItem(storageKey, JSON.stringify(state))
    return ''
  } catch {
    return '浏览器无法保存本次更改，请释放存储空间后重试，或先导出交接凭证。'
  }
}

/** 为一次演算生成来源指纹包。 */
export function fingerprintsFor(items: State['items'], sourceIds: string[]) {
  const selected = items.filter(item => sourceIds.includes(item.id))
  const sourceFingerprints: Record<string, string> = {}
  for (const item of selected) sourceFingerprints[item.id] = fingerprintItems([item])
  return { sourceFingerprints, fingerprint: fingerprintItems(selected) }
}
