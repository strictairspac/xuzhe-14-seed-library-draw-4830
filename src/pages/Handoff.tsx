import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { exportHandoff } from '../core/exports'
import { meta, rowTime } from '../core/workspace'
import { evaluateOrder, orderStatusLabel, stockBoard } from '../core/ledger'
import type { OrderStatus, Snapshot, State } from '../core/types'
import { useWorkspace, workspace } from '../store'
import { Button, StatusPill } from '../library'
import ResultPanel from '../components/ResultPanel'
import SectionHead from '../components/SectionHead'
import StockBoard from '../components/StockBoard'

type Filter = 'all' | 'ready' | 'stale' | 'blocked' | 'signed'
const FILTERS: { key: Filter; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'ready', label: '还能发' },
  { key: 'stale', label: '需重算' },
  { key: 'blocked', label: '库存不足' },
  { key: 'signed', label: '已签发' },
]

function statusTone(status: OrderStatus): 'good' | 'warn' | 'neutral' {
  return orderStatusLabel(status).tone
}

function SignLinesTable({ run, state }: { run: Snapshot; state: State }) {
  const status = evaluateOrder(state, run)
  if (status.kind !== 'ready' && status.kind !== 'blocked') return null
  return <div className="table-scroll sign-lines">
    <table aria-label="本单逐品种扣袋试算">
      <thead><tr><th scope="col">品种</th><th scope="col">本单扣袋</th><th scope="col">当前现存</th>
        <th scope="col">整单扣后</th><th scope="col">底种线</th></tr></thead>
      <tbody>{status.lines.map(line => <tr key={line.crop} data-crop={line.crop}>
        <th scope="row">{line.crop}</th><td>{line.issue} 袋</td><td>{line.onHand} 袋</td>
        <td className={line.ok ? '' : 'stock-danger'}>{line.after} 袋</td><td>{line.floor} 袋</td>
      </tr>)}</tbody>
    </table>
    <p className="line-note">一张单要么按上表整单扣袋，要么一袋都不扣；扣后各品种不低于底种线才允许签发。</p>
  </div>
}

export default function Handoff() {
  const state = useWorkspace()
  const { runs, role, handoffs } = state
  const [selected, setSelected] = useState('')
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState<'' | 'sign' | 'recompute'>('')
  const [filter, setFilter] = useState<Filter>('all')

  const evaluations = useMemo(
    () => runs.map(run => ({ run, status: evaluateOrder(state, run) })),
    [runs, state.handoffs, state.items],
  )
  const counts = useMemo(() => {
    const result: Record<Filter, number> = { all: runs.length, ready: 0, stale: 0, blocked: 0, signed: 0 }
    for (const item of evaluations) result[item.status.kind] += 1
    return result
  }, [evaluations, runs.length])

  const visible = evaluations.filter(item => filter === 'all' || item.status.kind === filter)
  const current = evaluations.find(item => item.run.id === selected)?.run ?? runs[0]
  const currentStatus = current ? evaluateOrder(state, current) : undefined
  const signed = current ? handoffs.find(handoff => handoff.runId === current.id) : undefined
  const board = useMemo(() => stockBoard(state), [state])

  function selectRun(id: string) {
    setSelected(id)
    setNote('')
    setError('')
  }

  async function handleSign() {
    if (!current || busy) return
    setBusy('sign')
    setError('')
    const message = await workspace.sign(current.id, note)
    setBusy('')
    if (message) setError(message)
  }

  async function handleRecompute() {
    if (!current || busy) return
    setBusy('recompute')
    setError('')
    const message = await workspace.recompute(current.id)
    setBusy('')
    if (message) {
      setError(message)
      return
    }
    const newest = workspace.state().runs[0]
    if (newest) {
      setSelected(newest.id)
      setFilter('all')
      setNote('')
    }
  }

  return <main>
    <SectionHead title={meta.modules[3]} hint="签发才扣库存：逐单查看能否整单发出，更正只让受影响的待签单重算。" />
    <StockBoard rows={board} />

    {runs.length === 0 ? <section className="panel empty">
      还没有发袋单。<Link className="app-link" to="/workbench">前往{meta.modules[2]}</Link> 运行演算，生成第一张发袋单。
    </section> : <div className="work-grid handoff-grid">
      <div className="result-stack">
        <section className="panel">
          <div className="actions order-toolbar">
            <h2>发袋单队列</h2>
            <p className="order-summary" data-testid="order-summary">
              共 {counts.all} 张：<strong className="ok-text">{counts.ready} 张还能发</strong>
              {counts.stale > 0 && <>，<strong className="warn-text">{counts.stale} 张需重算</strong></>}
              {counts.blocked > 0 && <>，<strong className="warn-text">{counts.blocked} 张库存不足</strong></>}
              ，{counts.signed} 张已签发
            </p>
          </div>
          <div className="filter-chips" role="group" aria-label="按发袋单状态筛选">
            {FILTERS.map(item => <button key={item.key} type="button" className="filter-chip" aria-pressed={filter === item.key}
              data-testid="order-filter" data-filter={item.key} onClick={() => setFilter(item.key)}>
              {item.label}<span className="chip-count">{counts[item.key]}</span>
            </button>)}
          </div>
          <div className="run-list order-list" data-testid="order-list">
            {visible.length === 0 && <p className="stock-empty">该状态下没有发袋单。</p>}
            {visible.map(({ run, status }) => {
              const label = orderStatusLabel(status)
              return <button key={run.id} type="button" className="run-choice order-choice"
                data-testid="order-card" data-order-id={run.id} data-order-no={run.orderNo} data-status={status.kind}
                aria-pressed={current?.id === run.id} onClick={() => selectRun(run.id)}>
                <span className="order-top">
                  <strong>{run.orderNo} · {run.scenario}</strong>
                  <StatusPill tone={label.tone}>{label.text}</StatusPill>
                </span>
                <small>{rowTime(run.at)} · {run.inputs.length} 条输入 · {run.result.headline}</small>
                {(status.kind === 'stale' || status.kind === 'blocked') && <small className="order-reason">{status.reason}</small>}
                {status.kind === 'signed' && status.handoff && <small className="order-reason signed-line">已扣袋：{status.handoff.deductions.map(line => `${line.crop} ${line.bags}`).join('、')} 袋</small>}
              </button>
            })}
          </div>
        </section>

        {current && currentStatus && <section className="panel" data-testid="order-detail">
          <div className="actions">
            <h2>交接凭证 · {current.orderNo}</h2>
            <StatusPill tone={statusTone(currentStatus)}>{orderStatusLabel(currentStatus).text}</StatusPill>
          </div>

          {signed ? <>
            <div className="signed-note" data-testid="signed-voucher">
              <strong>交接说明：</strong>{signed.note}<br />
              <small>{rowTime(signed.at)} · 幂等凭证 {signed.idempotencyKey.slice(0, 8)}</small>
            </div>
            <div className="table-scroll sign-lines" data-testid="deduction-table">
              <table aria-label="已签发扣袋明细">
                <thead><tr><th scope="col">品种</th><th scope="col">本次扣袋</th><th scope="col">签发后存量</th></tr></thead>
                <tbody>{signed.deductions.map(line => <tr key={line.crop}>
                  <th scope="row">{line.crop}</th><td>{line.bags} 袋</td><td>{signed.ledgerAfter[line.crop] ?? '—'} 袋</td>
                </tr>)}</tbody>
              </table>
              <p className="line-note">已签发单按原演算快照交接；之后的清点或申领更正不会改动本单。</p>
            </div>
            <div className="actions action-row">
              <Button onClick={() => exportHandoff(current, signed, state)} disabled={role === 'reader'}>导出签发凭证</Button>
              <Link className="app-link" to="/records">查看种袋与申请</Link>
            </div>
          </> : <>
            <SignLinesTable run={current} state={state} />

            {currentStatus.kind === 'stale' && <div className="notice warn" role="status">
              <strong>这张单需要重算。</strong><p>{currentStatus.reason}</p>
              <div className="actions">
                <Button primary onClick={handleRecompute} disabled={busy !== '' || role === 'reader'}>
                  {busy === 'recompute' ? '正在按当前记录重算…' : '按当前记录重新演算'}
                </Button>
                <Link className="app-link" to="/workbench">去分配台手动演算</Link>
              </div>
            </div>}

            {currentStatus.kind === 'blocked' && <div className="notice warn" role="alert">
              <strong>这张单暂时不能整单发出。</strong><p>{currentStatus.reason}</p>
              <div className="actions">
                <Button primary onClick={handleRecompute} disabled={busy !== '' || role === 'reader'}>
                  {busy === 'recompute' ? '正在重新演算…' : '按当前库存重新演算'}
                </Button>
              </div>
            </div>}

            {currentStatus.kind === 'ready' && <>
              <label className="field"><span>交接说明</span>
                <textarea aria-label="交接说明" rows={3} disabled={role !== 'reviewer' || busy === 'sign'}
                  value={note} onChange={event => setNote(event.target.value)}
                  placeholder="例如：11:00 发袋桌交接，6 户逐户签包，底种已留足。" />
              </label>
              <div className="actions action-row">
                <Button primary data-testid="sign-order" onClick={handleSign}
                  disabled={role !== 'reviewer' || busy !== ''}>
                  {busy === 'sign' ? '签发中…' : '签发发袋单 · 保存发袋清单'}
                </Button>
                <Button onClick={() => exportHandoff(current, undefined, state)} disabled={role === 'reader'}>导出演算单</Button>
              </div>
              {role !== 'reviewer' && <p className="role-hint">请在右上角切换到「复核员」后签发；录入员可演算与导出。</p>}
              <p className="line-note">同一发袋单中断后重试不会重复扣袋：签发以发袋单为唯一凭证，整单一次事务完成。</p>
            </>}

            {error && <p className="feedback" role="alert" data-testid="sign-error">{error}</p>}
          </>}
        </section>}
      </div>
      <ResultPanel result={current.result} />
    </div>}
  </main>
}
