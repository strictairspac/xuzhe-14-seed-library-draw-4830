export type InputValue = string | number
export type Field = { key: string; label: string; type: 'number' | 'text' | 'select'; unit?: string; min?: number; max?: number; step?: number; options?: string[] }
export type Item = { id: string; name: string; group: string; values: Record<string, InputValue>; note: string }
export type Scenario = { name: string; description: string; values: Record<string, InputValue> }
export type Tone = 'good' | 'warn' | 'neutral'
export type Finding = { id: string; title: string; detail: string; value: string; tone: Tone }
export type Metric = { label: string; value: string; detail: string }
export type Mark = { label: string; value: number; limit?: number; group?: string }
export type Plot = { title: string; unit: string; marks: Mark[]; variant: 'bars' | 'line' | 'range' | 'matrix' | 'stack' }
export type Parameters = Record<string, InputValue>

/** 逐户分配结果（结构化，供签发扣袋与交接核对） */
export type ApplicantAllocation = {
  itemId: string
  name: string
  crop: string
  member: string
  turn: number
  demand: number
  given: number
  sortGroup: number
  rotation: number
}

/** 单个品种的整单扣袋计划 */
export type CropPlan = {
  crop: string
  /** 清点到的整袋总数（种袋批次汇总） */
  supply: number
  /** 参数要求的每品种留种目标 */
  requestedReserve: number
  /** 实际预留底种 = min(supply, 目标) */
  reserve: number
  /** 清点不足目标底种 */
  reserveShortfall: boolean
  /** 可参与轮转分配的袋数 */
  available: number
  /** 本单实际发出（即签发时要扣的袋数） */
  issued: number
  applicants: ApplicantAllocation[]
}

export type AllocationPlan = {
  crops: CropPlan[]
  assigned: number
  reserved: number
  underserved: number
  requestedReserve: number
}

export type Result = { headline: string; summary: string; metrics: Metric[]; findings: Finding[]; plot: Plot; plan?: AllocationPlan }
export type Role = 'operator' | 'reviewer' | 'reader'

/** 发袋单（一次演算快照即一张待签发的发袋单） */
export type Snapshot = {
  id: string
  /** 发袋单编号，如 FD-001 */
  orderNo: string
  at: string
  scenario: string
  parameters: Parameters
  inputs: string[]
  /** 演算引用的记录 id（用于更正影响面判定） */
  sourceIds: string[]
  /** 演算时刻每条引用记录的指纹（id → 指纹），精确判定哪条被更正 */
  sourceFingerprints: Record<string, string>
  /** 演算时刻全部引用记录的聚合指纹 */
  fingerprint: string
  result: Result
}

/** 一张单在某品种上的扣袋行 */
export type DeductionLine = { crop: string; bags: number }

/** 签发凭证：与发袋单一一对应，是库存扣减的唯一记录 */
export type Handoff = {
  runId: string
  orderNo: string
  at: string
  note: string
  /** 签发幂等键；重试同一单沿用同一凭证 */
  idempotencyKey: string
  /** 本单按品种实际扣减的种袋 */
  deductions: DeductionLine[]
  /** 签发后各品种台账存量快照 */
  ledgerAfter: Record<string, number>
}

/** 库存台账一行（由清点记录 + 已签发扣减派生） */
export type StockRow = {
  crop: string
  counted: number
  deducted: number
  onHand: number
  /** 本工作区出现过的最高留种底线，用于页面提示 */
  reserveFloor: number
}

/** 发袋单在交接页的可操作状态 */
export type OrderStatus =
  | { kind: 'signed'; handoff: Handoff }
  | { kind: 'stale'; reason: string; changed: string[] }
  | { kind: 'blocked'; reason: string; lines: SignLine[] }
  | { kind: 'ready'; lines: SignLine[] }

/** 签发前的逐品种试算行 */
export type SignLine = {
  crop: string
  issue: number
  counted: number
  deductedBefore: number
  onHand: number
  floor: number
  after: number
  ok: boolean
}

export type State = {
  version: 2
  rev: number
  orderSeq: number
  items: Item[]
  runs: Snapshot[]
  handoffs: Handoff[]
  role: Role
}
