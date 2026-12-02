import type {
  DeductionLine,
  Handoff,
  Item,
  OrderStatus,
  SignLine,
  Snapshot,
  State,
  StockRow,
} from './types'

/**
 * 发袋台账与签发事务（纯函数层）。
 *
 * 不变量：
 *  - 库存只在签发时按发袋单整单扣减；一张单要么全部品种扣袋成功，要么一袋不扣。
 *  - 每张发袋单至多对应一条签发凭证（runId 唯一），重试不重复扣袋。
 *  - 签发前逐品种校验扣后存量不低于该单演算时预留的底种线。
 *  - 待签单引用的清点/申领记录一旦变化即判定需重算；已签发单永远按原快照交接。
 */

const RECORD_FIELDS = ['kind', 'crop', 'packs', 'member', 'turn'] as const

/** 稳定指纹：只覆盖影响分配与交接的记录字段（含 id 与名称）。 */
export function fingerprintItems(items: Item[]): string {
  const canonical = items
    .map(item => [
      item.id,
      item.name.trim(),
      item.group.trim(),
      item.note ?? '',
      ...RECORD_FIELDS.map(key => String(item.values[key] ?? '')),
    ].join('\u001f'))
    .sort()
    .join('\u001e')
  return 'fp1:' + cyrb53(canonical)
}

/** cyrb53 —— 稳定、无依赖的 53 位字符串哈希（十六进制）。 */
function cyrb53(input: string, seed = 0): string {
  let h1 = 0xdeadbeef ^ seed
  let h2 = 0x41c6ce57 ^ seed
  for (let i = 0; i < input.length; i += 1) {
    const ch = input.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 2654435761)
    h2 = Math.imul(h2 ^ ch, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  const value = 4294967296 * (2097151 & h2) + (h1 >>> 0)
  return value.toString(16).padStart(14, '0')
}

/** 09:00 清点：各品种种袋批次的整袋汇总。 */
export function countedStock(items: Item[]): Record<string, number> {
  const stock: Record<string, number> = {}
  for (const item of items) {
    if (item.values.kind !== '种袋批次') continue
    const crop = String(item.values.crop ?? '').trim()
    if (!crop) continue
    stock[crop] = (stock[crop] ?? 0) + (Math.floor(Number(item.values.packs)) || 0)
  }
  return stock
}

/** 已签发凭证累计扣减（按品种）。 */
export function deductedStock(handoffs: Handoff[]): Record<string, number> {
  const stock: Record<string, number> = {}
  for (const handoff of handoffs) {
    for (const line of handoff.deductions) {
      stock[line.crop] = (stock[line.crop] ?? 0) + line.bags
    }
  }
  return stock
}

/** 交接页库存看板：清点 − 已扣 = 现存。 */
export function stockBoard(state: State): StockRow[] {
  const counted = countedStock(state.items)
  const deducted = deductedStock(state.handoffs)
  const floors: Record<string, number> = {}
  for (const run of state.runs) {
    for (const crop of run.result.plan?.crops ?? []) {
      floors[crop.crop] = Math.max(floors[crop.crop] ?? 0, crop.reserve)
    }
  }
  const crops = new Set([...Object.keys(counted), ...Object.keys(deducted), ...Object.keys(floors)])
  return [...crops].sort((a, b) => a.localeCompare(b, 'zh-CN')).map(crop => {
    const c = counted[crop] ?? 0
    const d = deducted[crop] ?? 0
    return { crop, counted: c, deducted: d, onHand: c - d, reserveFloor: floors[crop] ?? 0 }
  })
}

/** 从发袋单快照取各品种本单扣袋行（新快照用结构化 plan，旧快照回退到图形标记）。 */
export function deductionsOfRun(run: Snapshot): DeductionLine[] {
  const planCrops = run.result.plan?.crops
  if (planCrops && planCrops.length) {
    return planCrops
      .filter(crop => crop.issued > 0)
      .map(crop => ({ crop: crop.crop, bags: crop.issued }))
      .sort((a, b) => a.crop.localeCompare(b.crop, 'zh-CN'))
  }
  return run.result.plot.marks
    .filter(mark => typeof mark.value === 'number' && mark.value > 0)
    .map(mark => ({ crop: mark.label, bags: mark.value }))
    .sort((a, b) => a.crop.localeCompare(b.crop, 'zh-CN'))
}

/** 单张待签单的逐品种签发试算（不修改状态）。 */
export function buildSignLines(state: State, run: Snapshot): SignLine[] {
  const counted = countedStock(state.items)
  const deducted = deductedStock(state.handoffs)
  const planCrops = new Map((run.result.plan?.crops ?? []).map(crop => [crop.crop, crop]))
  return deductionsOfRun(run).map(line => {
    const before = deducted[line.crop] ?? 0
    const onHand = (counted[line.crop] ?? 0) - before
    const floor = planCrops.get(line.crop)?.reserve ?? parseReserveFromMark(run, line.crop)
    const after = onHand - line.bags
    return {
      crop: line.crop,
      issue: line.bags,
      counted: counted[line.crop] ?? 0,
      deductedBefore: before,
      onHand,
      floor,
      after,
      ok: after >= floor && after >= 0,
    }
  })
}

function parseReserveFromMark(run: Snapshot, crop: string): number {
  const mark = run.result.plot.marks.find(entry => entry.label === crop)
  const matched = /留种\s*(\d+)\s*袋/.exec(mark?.group ?? '')
  return matched ? Number(matched[1]) : 0
}

/** 判定待签单是否因引用记录被更正而过期；返回受影响记录名称。 */
export function staleInfo(run: Snapshot, items: Item[]): { stale: boolean; reason: string; changed: string[] } {
  // 旧版快照没有来源指纹：不擅自判过期，保持可签发（其凭证仍按原单导出）。
  if (!run.fingerprint || run.sourceIds.length === 0) return { stale: false, reason: '', changed: [] }
  const byId = new Map(items.map(item => [item.id, item]))
  const changed: string[] = []
  for (const id of run.sourceIds) {
    const item = byId.get(id)
    if (!item) {
      const legacy = run.inputs.find(name => name.endsWith(' · ' + id))
      changed.push(legacy ? legacy.slice(0, legacy.lastIndexOf(' · ')) : id)
      continue
    }
    const saved = run.sourceFingerprints?.[id]
    if (!saved || fingerprintItems([item]) !== saved) changed.push(item.name)
  }
  if (changed.length === 0) return { stale: false, reason: '', changed: [] }
  const unique = [...new Set(changed)]
  const detail = `（${unique.slice(0, 4).join('、')}${unique.length > 4 ? ' 等' : ''}）`
  return {
    stale: true,
    reason: `本单依据的清点或申领记录已更正${detail}，需按当前记录重新演算后再签发；已签发的单不受影响。`,
    changed: unique,
  }
}

/** 汇总一张发袋单在交接页的状态。 */
export function evaluateOrder(state: State, run: Snapshot): OrderStatus {
  const handoff = state.handoffs.find(entry => entry.runId === run.id)
  if (handoff) return { kind: 'signed', handoff }
  const stale = staleInfo(run, state.items)
  if (stale.stale) return { kind: 'stale', reason: stale.reason, changed: stale.changed }
  const lines = buildSignLines(state, run)
  const failed = lines.find(line => !line.ok)
  if (failed) {
    return {
      kind: 'blocked',
      lines,
      reason: `「${failed.crop}」底种不足：本单需扣 ${failed.issue} 袋，当前库存 ${failed.onHand} 袋，整单扣完后仅剩 ${failed.after} 袋，低于应留底种 ${failed.floor} 袋。本单未扣任何袋，请重新演算或等待其他单交接。`,
    }
  }
  return { kind: 'ready', lines }
}

export function orderStatusLabel(status: OrderStatus): { text: string; tone: 'good' | 'warn' | 'neutral' } {
  switch (status.kind) {
    case 'signed': return { text: '已签发', tone: 'good' }
    case 'ready': return { text: '还能发', tone: 'good' }
    case 'stale': return { text: '需重算', tone: 'warn' }
    case 'blocked': return { text: '库存不足', tone: 'warn' }
  }
}

export type SignTransition =
  | { ok: true; state: State; handoff: Handoff; idempotent: boolean }
  | { ok: false; error: string }

/**
 * 纯事务转移：在给定最新状态上执行签发。
 * 调用方必须已持有跨标签页锁并从存储重读最新状态，保证并发提交串行化。
 */
export function transitionSign(
  state: State,
  runId: string,
  note: string,
  idempotencyKey: string,
  now: string,
): SignTransition {
  const run = state.runs.find(entry => entry.id === runId)
  if (!run) return { ok: false, error: '这份发袋单已经不存在，请重新演算。' }
  const existing = state.handoffs.find(entry => entry.runId === runId)
  if (existing) {
    // 中断后重试：同一单已签发，直接回传原凭证，绝不二次扣袋。
    return { ok: true, state, handoff: existing, idempotent: true }
  }
  if (!note.trim()) return { ok: false, error: '请填写交接说明后再签发。' }

  const stale = staleInfo(run, state.items)
  if (stale.stale) return { ok: false, error: stale.reason }

  const lines = buildSignLines(state, run)
  if (lines.some(line => !line.ok)) return { ok: false, error: blockedReason(lines) }

  const deductions: DeductionLine[] = lines.filter(line => line.issue > 0).map(line => ({ crop: line.crop, bags: line.issue }))
  const ledgerAfter: Record<string, number> = {}
  for (const line of lines) ledgerAfter[line.crop] = line.after

  const handoff: Handoff = {
    runId: run.id,
    orderNo: run.orderNo,
    at: now,
    note: note.trim(),
    idempotencyKey,
    deductions,
    ledgerAfter,
  }
  const next: State = { ...state, handoffs: [handoff, ...state.handoffs], rev: state.rev + 1 }
  return { ok: true, state: next, handoff, idempotent: false }
}

function blockedReason(lines: SignLine[]): string {
  const failed = lines.find(line => !line.ok)
  if (!failed) return '当前库存不足以整单扣袋。'
  return `「${failed.crop}」底种不足：本单需扣 ${failed.issue} 袋，当前库存 ${failed.onHand} 袋，整单扣完后仅剩 ${failed.after} 袋，低于应留底种 ${failed.floor} 袋。整单未扣任何袋。`
}

/** 生成发袋单编号：FD-001 起，按工作区递增序号。 */
export function nextOrderNo(seq: number): string {
  return 'FD-' + String(seq + 1).padStart(3, '0')
}

/** 跨标签页并发测试/调试句柄使用的库存摘要。 */
export function ledgerSummary(state: State) {
  return {
    board: stockBoard(state),
    handoffCount: state.handoffs.length,
    deducted: deductedStock(state.handoffs),
  }
}
