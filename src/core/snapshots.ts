import { evaluate } from '../domain/analysis'
import type { Item, Parameters, Snapshot } from './types'

export type SnapshotMeta = {
  orderNo: string
  sourceIds: string[]
  sourceFingerprints: Record<string, string>
  fingerprint: string
}

export function createSnapshot(items: Item[], values: Parameters, scenario: string, meta: SnapshotMeta): Snapshot {
  const inputs = items.map(item => item.name + ' · ' + item.id)
  const parameters = { ...values }
  return {
    id: crypto.randomUUID(),
    orderNo: meta.orderNo,
    at: new Date().toISOString(),
    scenario,
    parameters,
    inputs,
    sourceIds: meta.sourceIds,
    sourceFingerprints: meta.sourceFingerprints,
    fingerprint: meta.fingerprint,
    result: evaluate(items, parameters),
  }
}
