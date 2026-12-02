import type { StockRow } from '../core/types'

/** 发袋交接页的种袋台账：清点数 − 已签发扣袋 = 当前现存，底种线一目了然。 */
export default function StockBoard({ rows, title = '种袋库存与底种' }: { rows: StockRow[]; title?: string }) {
  return <section className="panel stock-board" data-testid="stock-board">
    <div className="actions stock-head">
      <h2>{title}</h2>
      <span className="stock-legend">库存只在签发发袋单时扣减；待签演算不动库存。</span>
    </div>
    {rows.length === 0 ? <p className="stock-empty">还没有清点记录。请先在「种袋和申请」录入种袋批次。</p> :
      <div className="table-scroll">
        <table aria-label="各品种种袋库存与底种">
          <thead><tr>
            <th scope="col">品种</th><th scope="col">09:00 清点</th><th scope="col">已签发扣袋</th>
            <th scope="col">当前现存</th><th scope="col">底种线</th><th scope="col">底种状态</th>
          </tr></thead>
          <tbody>{rows.map(row => {
            const safe = row.onHand >= row.reserveFloor
            return <tr key={row.crop} data-crop={row.crop} data-on-hand={row.onHand}>
              <th scope="row">{row.crop}</th>
              <td>{row.counted} 袋</td>
              <td>{row.deducted} 袋</td>
              <td><strong className={safe ? '' : 'stock-danger'}>{row.onHand}</strong> 袋</td>
              <td>{row.reserveFloor} 袋</td>
              <td>{row.reserveFloor === 0 ? <span className="pill neutral">未设底种线</span>
                : safe ? <span className="pill good">底种留足</span> : <span className="pill warn">低于底种</span>}</td>
            </tr>
          })}</tbody>
        </table>
      </div>}
  </section>
}
