import type { Snapshot, Handoff, State } from './types'
import { stockBoard } from './ledger'
import { meta } from './workspace'

export function exportHandoff(run: Snapshot, handoff?: Handoff, state?: State) {
  const payload = {
    workspace: meta.title,
    exportedAt: new Date().toISOString(),
    orderNo: run.orderNo,
    run,
    handoff: handoff ?? null,
    stock: state ? stockBoard(state) : undefined,
  }
  const text = JSON.stringify(payload, null, 2)
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json;charset=utf-8' }))
  const anchor = Object.assign(document.createElement('a'), {
    href: url,
    download: meta.slug + '-' + run.id.slice(0, 8) + '.json',
  })
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
