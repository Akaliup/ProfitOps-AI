import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { BatteryCharging, Cable, ChevronDown, ChevronRight, Headphones, Package, PlugZap, Smartphone, TrendingUp } from 'lucide-react'
import { change, money } from './model'
import { factors, verdict, type Estimate } from './selection'

const icons: Record<string, typeof Package> = {
  'GAN-65': PlugZap, 'BUDS-S2': Headphones, 'HUB-7C': Cable, 'STAND-M': Smartphone, 'PWR-10K': BatteryCharging,
}
export const percent = (bps: number) => Number((bps / 100).toFixed(2)) + '%'
const qty = (value: number) => value.toLocaleString('en-US')
function line(values: number[]) {
  return values.map((value, i) => (i ? 'L' : 'M') + (i * 100 / (values.length - 1)) + ',' + (100 - value)).join(' ')
}

interface RankProps {
  plans: Estimate[]
  category: string
  filter: (category: string) => void
  choose: (sku: string) => void
  sku: string
  busy: boolean
  children: ReactNode
}

export function Ranking({ plans, category, filter, choose, sku, busy, children }: RankProps) {
  const filtered = plans.filter(plan => !category || category === plan.candidate.category)
  const categories = [...new Set(plans.map(plan => plan.candidate.category))].sort()
  const list = useRef<HTMLDivElement>(null)
  const previous = useRef(new Map<string, number>())
  useLayoutEffect(() => {
    const next = new Map<string, number>()
    for (const button of list.current!.querySelectorAll('button')) {
      const key = button.dataset.sku!
      const old = previous.current.get(key)
      const y = button.offsetTop
      next.set(key, y)
      if (old != null && y !== old && button.animate && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
        button.animate([{ transform: 'translateY(' + (old - y) + 'px)' }, { transform: 'translateY(0)' }],
          { duration: 280, easing: 'cubic-bezier(.2,.75,.25,1)' })
      }
    }
    previous.current = next
  }, [plans, category])
  return <article className="card ranking">
    <div className="row rankHead"><h2>候选商品 <small>{filtered.filter(plan => !plan.blocks.length).length} / {filtered.length} 达标</small></h2>
      <label className="categoryFilter"><select aria-label="筛选品类" disabled={busy} value={category} onChange={event => filter(event.target.value)}>
        <option value="">全部品类</option>
        {categories.map(name => <option key={name}>{name}</option>)}
      </select><ChevronDown size={14} /></label>
    </div>
    <div className="rankRow rankLabels" aria-hidden="true"><span>排名</span><span>商品 / SKU</span><span>热度</span><span>贡献率</span><span>评分</span><span>建议</span><span /></div>
    <div className="rankList" ref={list}>
      {filtered.map((plan, position) => {
        const item = plan.candidate
        const Icon = Object.hasOwn(icons, item.sku) ? icons[item.sku] : Package
        return <button key={item.sku} className="rankRow" disabled={busy} aria-pressed={item.sku === sku}
          data-sku={item.sku} onClick={() => choose(item.sku)}>
          <span className="place">{String(position + 1).padStart(2, '0')}</span>
          <span className="rankProduct"><i><Icon size={20} strokeWidth={1.8} /></i><span>{item.name}<small>{item.sku}</small></span></span>
          <svg className="spark" aria-hidden="true" viewBox="0 0 100 100" preserveAspectRatio="none">
            <path fill="none" d={line(item.trend)} stroke="currentColor" strokeWidth="1.8" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
          </svg>
          <span className={plan.margin_bps < 1500 ? 'bad' : ''}>{percent(plan.margin_bps)}</span>
          <strong>{plan.score}</strong>
          <span className={'verdict ' + (plan.blocks.length ? 'hold' : plan.score >= 80 ? 'top' : '')}>{verdict(plan)}</span><ChevronRight size={15} />
        </button>
      })}
    </div>
    {children}
  </article>
}

export function Market({ plan, plans }: { plan: Estimate; plans: Estimate[] }) {
  const item = plan.candidate
  const peers = plans.filter(other => other.candidate.category === item.category)
  const [index, setIndex] = useState<number>()
  const last = item.trend.length - 1
  const point = Math.min(index ?? last, last)
  const delta = item.trend[last] - item.trend[0]
  const path = line(item.trend)
  const growth = item.previous ? change((item.units - item.previous) * 100 / item.previous) : '上期无销量'
  return <div className="marketGrid">
    <article className="card trendCard">
      <div className="row"><h2>市场与竞品</h2><small>{item.category} · 同类排名 {peers.indexOf(plan) + 1} / {peers.length}</small></div>
      <div className="marketStats">
        <div><small>近 30 天销量</small><b>{qty(item.units)} 件</b><small>上期 {qty(item.previous)} · {growth}</small></div>
        <div><small>竞品中位价</small><b>{money(item.rival_price)}</b><small>本品价差 {money(item.price - item.rival_price, true)}</small></div>
        <div><small>在售卖家</small><b>{qty(item.sellers)} 家</b><small>{item.sellers <= 20 ? '竞争较少' : item.sellers <= 50 ? '竞争适中' : '竞争较多'}</small></div>
      </div>
      <div className="row trendTitle"><b><TrendingUp size={16} />搜索热度</b><small>第 {point + 1} 期 · <b>{item.trend[point]}</b>　首尾变化 {delta > 0 ? '+' : ''}{delta}</small></div>
      <div className="trendPlot">
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" role="img" aria-label={'搜索热度序列 ' + item.trend.join('、')}>
          <defs><linearGradient id="trendArea" x1="0" y1="0" x2="0" y2="1">
            <stop stopColor="currentColor" stopOpacity=".2" /><stop offset="1" stopColor="currentColor" stopOpacity=".015" />
          </linearGradient></defs>
          <path d={path + ' L100,100 L0,100 Z'} fill="url(#trendArea)" />
          <path d={path} fill="none" stroke="currentColor" strokeWidth="2.5" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
        </svg>
        {item.trend.map((value, i) => <i key={i} className={i === point ? 'hot' : ''} style={{ left: i * 100 / last + '%', top: 100 - value + '%' }} />)}
        <input aria-label="查看各期热度" type="range" min={0} max={last} value={point} aria-valuetext={'第 ' + (point + 1) + ' 期，热度 ' + item.trend[point]}
          onChange={e => setIndex(+e.target.value)} onPointerMove={e => {
            const box = e.currentTarget.getBoundingClientRect()
            setIndex(Math.max(0, Math.min(last, Math.round((e.clientX - box.left) * last / box.width))))
          }} onPointerLeave={() => setIndex(undefined)} />
      </div>
      <div className="row"><small>第 1 期</small><small>搜索指数 0–100</small><small>第 {last + 1} 期</small></div>
    </article>
    <article className="card factors">
      <div className="row"><h2>评分依据</h2><small>{item.sku} · {plan.score} / 100</small></div>
      {factors.map(([field, name, max, description]) => <details key={field}>
        <summary><span>{name}</span><i><span style={{ width: plan.scores[field] * 100 / max + '%' }} /></i>
          <span><b>{plan.scores[field]}</b> / {max}</span><ChevronDown size={14} /></summary>
        <small>{description}</small>
      </details>)}
      <details><summary>数据来源与选品规则 <ChevronDown size={14} /></summary>
        {item.sources.map(source => <small key={source}>{source}</small>)}
        <small>先排达标商品，再按得分、单件贡献降序排列。规则 trial-v1 要求总分至少 60，贡献率至少 15%，首批货款不超过 $2,000，抽检至少 90%，交期不超过 30 天。分数用于对比，不代表成功概率。</small>
      </details>
    </article>
  </div>
}
