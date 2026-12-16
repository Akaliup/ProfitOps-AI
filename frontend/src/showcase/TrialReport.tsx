import { ChartNoAxesCombined } from 'lucide-react'
import { money } from './model'
import { percent } from './Market'
import { blockText, factors, screen, verdict, type Estimate, type TrialState } from './selection'
import './trialReport.css'

interface Props {
  plan: Estimate
  cap: number
  rank: number
  category: string
  review?: TrialState
  live: boolean
}

const statuses: Record<string, string> = {
  pending_approval: '等待负责人复核',
  approved: '已批准，待生成模拟草稿',
  rejected: '已驳回，未生成草稿',
  executed: '模拟草稿已回读核对',
  execution_failed: '模拟执行失败，请核对记录',
}

export function TrialReport({ plan, cap, rank, category, review, live }: Props) {
  const item = plan.candidate
  const rows: [string, Estimate][] = [['当前报价', plan]]
  if (cap > 0) {
    rows.push(['贡献率达标上限', screen({ ...item, cost: cap })],
      ['超过上限 1 美分', screen({ ...item, cost: cap + 1 })])
  }
  const status = review ? (statuses[review.status] ?? '请核对复核状态') :
    plan.blocks.length ? '未通过试采门槛' : '本次试算尚未提交'
  return <section className="printTrial" aria-label="新品试采决策单">
    <header className="row">
      <b><ChartNoAxesCombined size={20} /> ProfitOps AI</b>
      <span>新品试采决策单　/　USD　/　{live ? '本机演示' : '离线模拟'}</span>
    </header>
    <div className="row reportTitle">
      <div><small>{item.category}　/　{item.sku}</small><h1>{item.name}</h1></div>
      <div><b>{verdict(plan)}</b><small>{category || '全部品类'} · 第 {rank} 名</small></div>
    </div>
    <div className="reportMetrics">
      <div>综合评分<strong>{plan.score} / 100</strong></div>
      <div>单件贡献<strong>{money(plan.contribution)}</strong></div>
      <div>贡献率<strong>{percent(plan.margin_bps)}</strong></div>
      <div>首批货款 · {item.moq} 件<strong>{money(plan.lot_cost)}</strong></div>
    </div>
    <h2>单件成本与采购上限</h2>
    <p>售价 {money(item.price)}，扣除采购 {money(item.cost)}、物流 {money(item.freight)}、广告 {money(item.ads)} 和佣金 {money(plan.commission)}，
      保本售价为 {money(plan.break_even)}。首批按当前售价全部售罄，预计贡献 {money(plan.contribution * item.moq)}。</p>
    <table>
      <thead><tr><th>测算情景</th><th>采购价</th><th>单件贡献</th><th>贡献率</th><th>试采判断</th></tr></thead>
      <tbody>{rows.map(([label, row]) => <tr key={label}>
        <td>{label}</td><td>{money(row.candidate.cost)}</td><td>{money(row.contribution)}</td>
        <td>{percent(row.margin_bps)}</td><td className={row.blocks.length ? 'bad' : ''}>{verdict(row)}</td>
      </tr>)}</tbody>
    </table>
    {cap <= 0 && <p>按当前售价与费用，即使采购价降至 1 美分，贡献率也不足 15%。</p>}
    {!!plan.blocks.length && <p className="bad">{plan.blocks.map(key => blockText[key]).join('，')}</p>}
    <h2>评分依据</h2>
    <div className="reportEvidence">
      <div>{factors.map(([field, name, max]) => <div className="reportFactor" key={field}>
        {name}<span><i style={{ width: plan.scores[field] * 100 / max + '%' }} /></span>
        <b>{plan.scores[field]} / {max}</b>
      </div>)}</div>
      <div>
        <p>近 30 天销量 {item.units.toLocaleString('en-US')} 件，上期 {item.previous.toLocaleString('en-US')} 件。搜索热度从 {item.trend[0]} 变为 {item.trend.at(-1)}。</p>
        <p>竞品中位价 {money(item.rival_price)}，在售卖家 {item.sellers} 家。</p>
        <p>{item.supplier} · 起订 {item.moq} 件，交期 {item.lead_days} 天，抽检合格率 {item.quality}%。</p>
      </div>
    </div>
    <div className="reportReview">
      <h2>人工复核　<span>{status}</span></h2>
      {review?.reason && <p>{review.reason}</p>}
      {review && <small>提案　{review.id}</small>}
      {review?.draft && <small>草稿　{review.draft.id}　·　{review.draft.quantity} 件　·　{money(review.draft.total_cents)}</small>}
    </div>
    <small>数据来源　{item.sources.join('　/　')}</small>
    <small>规则 {plan.policy}　评分至少 60，贡献率至少 15%，货款不超过 $2,000，抽检至少 90%，交期不超过 30 天。</small>
    <small>梁钊 · 个人项目演示　未向供应商下单。预计贡献未扣税费、退货、汇损与固定成本，销量与收益均无保证。</small>
  </section>
}
