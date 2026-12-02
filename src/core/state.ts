import { fields } from '../domain/records'
import { controls } from '../domain/controls'
import { readState, writeState, defaultState, fingerprintsFor, storageKey } from './storage'
import { createSnapshot } from './snapshots'
import { validateFields } from './validation'
import { withTransaction } from './lock'
import { transitionSign, nextOrderNo } from './ledger'
import type { Item, Parameters, Role, State } from './types'

type MutationOutcome = { next: State } | { error: string }

export function createWorkspace() {
  let current: State = readState() ?? defaultState()
  const observers = new Set<() => void>()
  /** 同一张单正在签发时，同页的重复点击/重试共用同一个事务，不产生第二个扣袋事务。 */
  const inflightSigns = new Map<string, Promise<string>>()

  function emit() {
    for (const refresh of observers) refresh()
  }

  function loadFromStorage(): State {
    const fresh = readState()
    if (fresh) {
      current = fresh
      emit()
    }
    return current
  }

  // 另一个标签页提交后，本页（分配台/交接页）即时对账刷新。
  if (typeof window !== 'undefined') {
    window.addEventListener('storage', event => {
      if (event.key !== null && event.key !== storageKey) return
      loadFromStorage()
    })
    // 后台标签页的 storage 事件可能合并延迟，回到前台时再对账一次。
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) loadFromStorage()
    })
  }

  /**
   * 所有写操作都经过同一把跨标签页锁：事务内始终从 localStorage 重读最新状态，
   * 再做校验与整状态写入，杜绝两个标签页基于同一份旧状态互相覆盖。
   */
  function commit(apply: (fresh: State) => MutationOutcome): Promise<string> {
    return withTransaction(() => {
      const fresh = readState() ?? current
      const outcome = apply(fresh)
      if ('error' in outcome) return outcome.error
      const writeError = writeState(outcome.next)
      if (writeError) return writeError
      current = outcome.next
      emit()
      return ''
    })
  }

  return {
    state: () => current,
    subscribe(refresh: () => void) {
      observers.add(refresh)
      return () => { observers.delete(refresh) }
    },
    role(role: Role) {
      return commit(fresh => ({ next: { ...fresh, role, rev: fresh.rev + 1 } }))
    },
    save(source: Item) {
      return commit(fresh => {
        if (fresh.role !== 'operator') return { error: '当前身份仅可查看原始记录。' }
        const item = { ...source, name: source.name.trim(), group: source.group.trim(), values: { ...source.values } }
        if (!item.name || !item.group) return { error: '请填写记录名称和分组。' }
        const error = validateFields(fields, item.values)
        if (error) return { error }
        let items: Item[]
        if (!item.id) items = [...fresh.items, { ...item, id: crypto.randomUUID() }]
        else items = fresh.items.map(existing => existing.id === item.id ? item : existing)
        return { next: { ...fresh, items, rev: fresh.rev + 1 } }
      })
    },
    remove(id: string) {
      return commit(fresh => {
        if (fresh.role !== 'operator') return { error: '当前身份仅可查看原始记录。' }
        return { next: { ...fresh, items: fresh.items.filter(item => item.id !== id), rev: fresh.rev + 1 } }
      })
    },
    run(parameters: Parameters, scenario: string, selected: string[]) {
      return commit(fresh => {
        if (fresh.role === 'reader') return { error: '访客仅可查看已有结论。' }
        const items = fresh.items.filter(item => selected.includes(item.id))
        if (!items.length) return { error: '请至少选择一条记录。' }
        const error = validateFields(controls, parameters)
        if (error) return { error }
        try {
          const sourceIds = items.map(item => item.id)
          const snapshot = createSnapshot(items, parameters, scenario, {
            orderNo: nextOrderNo(fresh.orderSeq),
            sourceIds,
            ...fingerprintsFor(fresh.items, sourceIds),
          })
          return {
            next: { ...fresh, runs: [snapshot, ...fresh.runs], orderSeq: fresh.orderSeq + 1, rev: fresh.rev + 1 },
          }
        } catch {
          return { error: '演算未完成，请检查当前输入和参数。' }
        }
      })
    },
    /** 只让受影响的待签单回到分配台：按原参数与原引用集合，用当前记录重算一张新单。 */
    recompute(runId: string) {
      return commit(fresh => {
        if (fresh.role === 'reader') return { error: '访客仅可查看已有结论。' }
        const source = fresh.runs.find(run => run.id === runId)
        if (!source) return { error: '原发袋单已经不存在。' }
        const sourceIds = source.sourceIds.length ? source.sourceIds : fresh.items.map(item => item.id)
        const items = fresh.items.filter(item => sourceIds.includes(item.id))
        if (!items.length) return { error: '原单引用的记录已全部删除，请回分配台重新选择记录演算。' }
        try {
          const snapshot = createSnapshot(items, source.parameters, source.scenario + ' · 更正重算', {
            orderNo: nextOrderNo(fresh.orderSeq),
            sourceIds: items.map(item => item.id),
            ...fingerprintsFor(fresh.items, items.map(item => item.id)),
          })
          return {
            next: { ...fresh, runs: [snapshot, ...fresh.runs], orderSeq: fresh.orderSeq + 1, rev: fresh.rev + 1 },
          }
        } catch {
          return { error: '重算未完成，请检查当前记录和参数。' }
        }
      })
    },
    /**
     * 签发发袋单：整单原子扣袋 + 跨标签页互斥 + runId 幂等。
     * 返回错误文案；空字符串表示签发成功（或命中已签发凭证的重试）。
     */
    sign(runId: string, note: string): Promise<string> {
      const inflight = inflightSigns.get(runId)
      if (inflight) return inflight
      const promise = withTransaction(() => {
        const fresh = readState() ?? current
        if (fresh.role !== 'reviewer') return '请切换到复核员后签发。'
        const outcome = transitionSign(fresh, runId, note, crypto.randomUUID(), new Date().toISOString())
        if (!outcome.ok) return outcome.error
        const writeError = writeState(outcome.state)
        if (writeError) return writeError
        current = outcome.state
        emit()
        return ''
      }).finally(() => {
        inflightSigns.delete(runId)
      })
      inflightSigns.set(runId, promise)
      return promise
    },
  }
}

export const workspace = createWorkspace()

/** 供跨标签页自动化核验与控制台调试使用的只读句柄。 */
declare global {
  interface Window {
    __seedWorkspace?: typeof workspace
  }
}

if (typeof window !== 'undefined') {
  window.__seedWorkspace = workspace
}
