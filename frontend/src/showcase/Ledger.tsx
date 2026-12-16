import { useState } from 'react'
import { ArrowUpRight, Backpack, Cable, ChevronRight, CupSoda, Scale } from 'lucide-react'
import type { Metrics } from '../types'
import { change, money } from './model'

const indicators = [
  { field: 'sales', label: '销售额' },
  { field: 'net_profit', label: '净利润' },
  { field: 'ad_spend', label: '广告支出' },
] as const

type Measure = typeof indicators[number]['field']

function cumulative(rows: Metrics['trend'], field: Measure) {
  let total = 0
  return [0, ...rows.map(row => total += row[field])]
}

export function Ledger({ report, evidence }: { report: Metrics; evidence: () => void }) {
  const [metric, setMetric] = useState<Measure>('net_profit')
  const [hover, setHover] = useState<number>()
  const length = report.trend.length / 2
  const current = cumulative(report.trend.slice(length), metric)
  const previous = cumulative(report.trend.slice(0, length), metric)
  const low = Math.min(...current, ...previous)
  const high = Math.max(...current, ...previous)
  const scale = Math.max(1, 10 ** Math.floor(Math.log10((high - low || 1) / 4)))
  const tick = Math.ceil((high - low || 1) / 4 / scale) * scale
  const min = Math.floor(low / tick) * tick
  const max = Math.max(min + tick, Math.ceil(high / tick) * tick)
  const levels = Array.from({ length: (max - min) / tick + 1 }, (_, index) => min + index * tick)
  const left = (index: number) => index * 600 / length
  const top = (value: number) => 10 + 182 * (max - value) / (max - min)
  const path = (values: number[]) => values.map((value, index) => (index ? 'L' : 'M') + left(index) + ',' + top(value)).join(' ')
  const label = indicators.find(item => item.field === metric)!.label
  return <article className="card ledger">
    <div className="measures">
      {indicators.map(({ field, label }) => <button key={field} className="measure" aria-pressed={metric === field}
        onClick={() => { setMetric(field); setHover(undefined) }}>
        <span>{label}</span>
        <strong>{money(report.current[field])}</strong>
        <small className={(field === 'ad_spend' ? -1 : 1) * report.changes[field].absolute >= 0 ? 'good' : 'bad'}>{field === 'net_profit'
          ? money(report.changes[field].absolute, true) : change(report.changes[field].pct)} <span>环比</span></small>
      </button>)}
    </div>
    <div className="plotHead"><h3>累计{label}</h3><span><i />本期<i />上期</span></div>
    <div className="plot">
      {levels.map(value => <span className="tick" key={value} style={{ top: top(value) / 2 + '%' }}>
        {Math.abs(value) >= 100000 ? value / 100000 + 'k' : value / 100}
      </span>)}
      <svg viewBox="0 0 600 200" preserveAspectRatio="none" role="img" aria-label={'累计' + label + '，本期' + money(current[length]) + '，上期' + money(previous[length])}>
        <defs><linearGradient id="fill" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0%" stopColor="#2461f5" stopOpacity={low < 0 ? 0.02 : 0.16} />
          <stop offset="100%" stopColor="#2461f5" stopOpacity={low < 0 ? 0.16 : 0.01} />
        </linearGradient></defs>
        {levels.map(value => <line key={value} x1="0" y1={top(value)} x2="600" y2={top(value)} stroke={value === 0 ? '#c7d0df' : '#e9edf4'} strokeDasharray={value ? '4 5' : '0'} />)}
        <g key={metric} className="lines">
          <path fill="url(#fill)" d={path(current) + ' L600,' + top(0) + ' L0,' + top(0) + ' Z'} />
          <path fill="none" stroke="#94a3bd" strokeWidth="2.2" strokeDasharray="6 5" d={path(previous)} />
          <path fill="none" className="draw" stroke="#215df5" strokeWidth="3.2" strokeLinejoin="round" pathLength="1" d={path(current)} />
          {hover && <line x1={left(hover)} x2={left(hover)} y1="5" y2="197" stroke="#8392b2" strokeDasharray="3 4" />}
        </g>
      </svg>
      {[previous, current].map((values, index) => <i className={'point p' + index} key={index}
        style={{ left: left(hover ?? length) / 6 + '%', top: top(values[hover ?? length]) / 2 + '%' }} />)}
      <input type="range" min={1} max={length} value={hover ?? length} aria-label="查看每天的累计金额"
        aria-valuetext={'第' + (hover ?? length) + '天，本期' + money(current[hover ?? length]) + '，上期' + money(previous[hover ?? length])}
        onChange={event => setHover(+event.target.value)} onFocus={() => setHover(length)}
        onPointerMove={event => {
          const bounds = event.currentTarget.getBoundingClientRect()
          setHover(Math.max(1, Math.min(length, Math.round((event.clientX - bounds.left) * length / bounds.width))))
        }} onPointerLeave={() => setHover(undefined)} onBlur={() => setHover(undefined)} />
      {hover && <div className="tip" style={{ left: Math.min(78, Math.max(22, hover / length * 100)) + '%' }}>
        第 {hover} 天 · {report.trend[length + hover - 1].date.slice(5)}<br />
        本期 {money(current[hover])}<br />上期 {money(previous[hover])}
      </div>}
    </div>
    <div className="axis">{[0, 6, 12, 18, 24, 30].map(day => <span key={day}>{day} 天</span>)}</div>
    <button className="reconcile" onClick={evidence}><Scale size={16} />查看利润变动明细 <span>{report.bridge_verified ? '收支已核平' : '待复核'}</span><ArrowUpRight size={16} /></button>
  </article>
}

export function Products({ report, select }: { report: Metrics; select: (sku: string) => void }) {
  return <article className="card products">
    <div className="row"><h2>商品表现</h2><small>按广告增支排序 · USD</small></div>
    <div className="sku header"><span>商品 / SKU</span><span>销售额</span><span>广告增支</span><span>利润变化</span><span /></div>
    {[...report.sku_breakdown].sort((first, second) => second.ad_spend_delta - first.ad_spend_delta).map(row => {
      const Product = row.product_id === 'bag' ? Backpack : row.product_id === 'bottle' ? CupSoda : Cable
      return <button className="sku" key={row.product_id} onClick={() => select(row.sku)}>
        <span className="product"><i><Product size={20} /></i><span>{row.name}<small>{row.sku}</small></span></span>
        <span>{money(row.current.sales)}</span><span>{money(row.ad_spend_delta, true)}</span>
        <span className={row.profit_delta < 0 ? 'bad' : 'good'}>{money(row.profit_delta, true)}</span>
        <ChevronRight size={16} />
      </button>
    })}
  </article>
}
