import { useMemo, useRef, useState } from 'react'
import { ArrowRight, Check, CircleCheck, Download, Lightbulb, LoaderCircle, Printer, RotateCcw, ShieldAlert, ShieldCheck } from 'lucide-react'
import { TrialReport } from './TrialReport'
import type { Candidate, TrialPlan } from '../types'
import { download, ImportPanel } from './ImportPanel'
import { formats, type Format, type Preview } from './importCandidates'
import { Market, percent, Ranking } from './Market'
import { money, type Workbench } from './model'
import { blockText, rank, sampleItems, verdict, verifyDraft, verifyPlan, type TrialState } from './selection'

interface Props {
  bench: Workbench
  pending: (name: string) => void
  importing: boolean
  close: () => void
  origin: (name: string) => void
  transition: (fn: () => void) => void
}
type Price = Pick<Candidate, 'price' | 'cost'>
type Review = TrialState & { plan: TrialPlan; replayed?: boolean }
const dollars = (value: number) => (value / 100).toFixed(2)
const rate = (item: Candidate) => Math.floor((item.price - item.cost) * 10000 / item.price)
function parsePrice(text: string) {
  if (!/^\d{1,6}(\.\d{0,2})?$/.test(text)) return 0
  const [whole, cents = ''] = text.split('.')
  const value = +whole * 100 + Number(cents.padEnd(2, '0'))
  return value <= 10000000 ? value : 0
}

export function SelectionDesk({ bench, pending, importing, close, origin, transition }: Props) {
  const [items, setItems] = useState(sampleItems)
  const [sku, setSku] = useState(sampleItems[0].sku)
  const [category, setCategory] = useState('')
  const [edits, setEdits] = useState(new Map<string, Price>())
  const [typing, setTyping] = useState<{ field: keyof Price; text: string }>()
  const [review, setReview] = useState<Review>()
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState('')
  const [issue, setIssue] = useState('')
  const [notice, setNotice] = useState('')
  const panel = useRef<HTMLElement>(null)
  const plans = useMemo(() => rank(items.map(original => {
    const edit = edits.get(original.sku)
    if (!edit) return original
    const from = '手动调价 · 原售价 ' + money(original.price) + ' · 原采购价 ' + money(original.cost)
    return { ...original, ...edit, sources: [...original.sources, from] }
  })), [items, edits])
  const plan = plans.find(row => row.candidate.sku === sku)!
  const item = plan.candidate
  const initial = items.find(row => row.sku === sku)!
  const invalid = typing && !parsePrice(typing.text)
  const blocked = !!plan.blocks.length
  const cap = item.price - plan.commission - item.freight - item.ads - Math.ceil(item.price * 15 / 100)
  const testCost = plan.blocks.includes('margin') ? cap : cap + 1
  const difference = item.price - item.rival_price
  const pricePosition = difference ? '比竞品中位价' + (difference < 0 ? '低 ' : '高 ') + money(Math.abs(difference)) : '与竞品中位价持平'
  const suggestion = blocked ? plan.blocks.map(key => blockText[key]).join('，') +
    (plan.blocks.includes('margin') && cap > 0 ? '。先将采购价谈至 ' + money(cap) + ' 或更低' : '。建议复核供应条件和市场数据') :
    '售价' + pricePosition + '。若首批 ' + qtyLabel(item.moq) + ' 件按此价售罄，预计贡献 ' + money(plan.contribution * item.moq)
  const draft = review?.draft
  const selectedRank = plans.filter(row => !category || row.candidate.category === category).indexOf(plan) + 1

  function clearReview() {
    setReview(undefined)
    setReason('')
    setIssue('')
    setTyping(undefined)
  }
  function choose(next: string) {
    if (next !== sku) { clearReview(); setSku(next) }
    if (matchMedia('(max-width: 860px)').matches) panel.current?.scrollIntoView({ block: 'start' })
  }
  function filter(name: string) {
    setCategory(name)
    if (name && item.category !== name) {
      clearReview()
      setSku(plans.find(row => row.candidate.category === name)!.candidate.sku)
    }
  }
  function apply(data: Preview, format: Format, example: boolean) {
    transition(() => {
      clearReview()
      if (format === 'catalog') setEdits(new Map())
      setCategory('')
      setItems(data.items.map(row => {
        if (!example || !data.updates.includes(row)) return row
        return { ...row, sources: row.sources.map(value => value.startsWith(formats[format] + ' · ') ? value + ' · 合成样例' : value) }
      }))
      setSku(format === 'catalog' ? rank(data.items)[0].candidate.sku : data.updates[0].sku)
      const source = formats[format] + (example ? '样例' : '报表')
      setNotice('已导入' + source + ' · 更新 ' + data.updates.length + ' 款商品')
      origin(source + '试算')
      close()
    })
  }
  function adjust(field: keyof Price, text: string, slider = false) {
    clearReview()
    if (!slider) setTyping({ field, text })
    const value = parsePrice(text)
    if (!value) return
    const updated = { price: item.price, cost: item.cost, [field]: value }
    const next = new Map(edits)
    if (updated.price === initial.price && updated.cost === initial.cost) next.delete(sku)
    else next.set(sku, updated)
    setEdits(next)
  }
  function restore() {
    clearReview()
    const next = new Map(edits)
    next.delete(sku)
    setEdits(next)
  }
  function priceField(field: keyof Price, label: string) {
    return <label>{label}<span className="usdInput">$<input aria-label={label} inputMode="decimal" autoComplete="off"
      aria-invalid={!!invalid && typing?.field === field} value={typing?.field === field ? typing.text : dollars(item[field])}
      onFocus={event => event.target.select()} onBlur={() => { if (!invalid) setTyping(undefined) }}
      onChange={event => adjust(field, event.target.value)} disabled={!!busy} /></span></label>
  }

  async function run(label: string, task: () => Promise<Review>) {
    if (busy) return
    setBusy(label)
    pending(label)
    setIssue('')
    try {
      const result = await task()
      transition(() => { setReview(result); setBusy(''); pending('') })
    } catch (error) {
      setIssue(error instanceof Error ? error.message : '请检查本机分析服务后重试')
      setBusy('')
      pending('')
    }
  }
  function submit() {
    if (invalid || blocked) return
    void run('正在复核报价与评分', async () => {
      const checked = await bench.trials.evaluate(item)
      verifyPlan(plan, checked)
      const saved = await bench.trials.propose(checked)
      if (saved.status === 'executed') verifyDraft(checked, saved.draft)
      return { ...saved, plan: checked, replayed: saved.status === 'executed' }
    })
  }
  function decide(approve: boolean) {
    void run('正在保存复核意见', async () => {
      const saved = await bench.trials.decide(review!.id, approve, reason.trim())
      return { ...saved, plan: review!.plan }
    })
  }
  function execute() {
    void run('正在按提案编号回读', async () => {
      const result = await bench.trials.execute(review!.id)
      return { ...review!, ...result, status: 'executed', draft: verifyDraft(review!.plan, result.draft) }
    })
  }
  function exportReport() {
    const record = {
      simulation: true, mode: bench.live ? 'local-api' : 'browser-replay', exported_at: new Date().toISOString(),
      currency: 'USD', money_unit: 'cent', policy: plan.policy, original: initial, purchase_gross_bps: rate(item),
      estimate: plan, verdict: verdict(plan), issues: plan.blocks.map(key => blockText[key]),
      suggestion, category_filter: category || null, displayed_rank: selectedRank,
      ranking: plans.map(row => ({ sku: row.candidate.sku, category: row.candidate.category, score: row.score, blocks: row.blocks })),
      review: review ?? null,
    }
    download('profitops-' + sku + '.json', JSON.stringify(record, null, 2), 'application/json')
  }

  return <>
    {notice && <div className="importNotice" role="status"><CircleCheck size={16} />{notice}
      <button className="textAction" onClick={() => setNotice('')}>收起</button></div>}
    <div className="selectionGrid">
      <Ranking plans={plans} sku={sku} category={category} filter={filter} choose={choose} busy={!!busy}>
        <div className="insight">
          <Lightbulb size={18} />
          <div><b>{sku} · {verdict(plan)}</b><p>{suggestion}</p></div>
          {!review && cap > 0 && <button className="textAction" disabled={!!busy} title="试算贡献率临界点"
            onClick={() => { adjust('cost', dollars(testCost), true); choose(sku) }}>
            试算 {dollars(testCost)} 美元<ArrowRight size={14} />
          </button>}
        </div>
      </Ranking>
      <article className="card quoteCard" ref={panel} aria-label="试采测算">
        <div className="row quoteHead">
          <div><small>{review ? '试采复核' : '报价试算'} · {sku}</small><h2>{item.name}</h2></div>
          <div className="scoreBadge" aria-label={'综合评分 ' + plan.score + ' 分'}><b>{plan.score}</b><small>第 {selectedRank} 名</small></div>
        </div>
        {!review ? <>
          <div className="priceRow">{priceField('price', '预计售价')}{priceField('cost', '采购价')}</div>
          <input type="range" aria-label="滑动调整采购价" min={1} max={Math.min(10000000, Math.max(item.price, initial.cost * 2, item.cost))}
            step={1} value={item.cost} disabled={!!busy} onChange={event => adjust('cost', dollars(+event.target.value), true)} />
          <div className="row priceHint"><small>{cap > 0 ? '保住 15% 贡献率，采购价需 ≤ ' + money(cap) : '当前售价不足以覆盖目标贡献率'}</small>
            <button className="textAction" disabled={!!busy || (!edits.has(sku) && !invalid)} onClick={restore}><RotateCcw size={13} />恢复报价</button>
          </div>
          {invalid && <div role="alert" className="error">请输入 0.01 至 100,000 的金额，最多两位小数。下方沿用上次有效报价。</div>}
          <div className={'economics' + (blocked ? ' limited' : '')} aria-live="polite">
            <div><small>单件贡献</small><b>{money(plan.contribution)}</b></div>
            <div><small>贡献率</small><b>{percent(plan.margin_bps)}</b></div>
            <div><small>保本售价</small><b>{money(plan.break_even)}</b></div>
          </div>
          <details className="costs">
            <summary>成本拆解与毛利率 <span>{percent(rate(item))}</span></summary>
            <p>采购毛利率按（售价 − 采购价）÷ 售价计算。再扣物流 {money(item.freight)}、广告 {money(item.ads)} 和平台佣金 {money(plan.commission)}（{percent(item.fee_bps)}），得到单件贡献。税费、退货、汇损与固定成本未计入。</p>
            {edits.has(sku) && <small>原售价 {money(initial.price)} · 原采购价 {money(initial.cost)}</small>}
          </details>
        </> : <div className="approvalFacts">
          <small>{bench.live ? '本机 LangGraph 复核' : '浏览器规则复核'} · {review.plan.policy}</small>
          <p>售价 {money(item.price)}，采购价 {money(item.cost)}，单件贡献 {money(plan.contribution)}，贡献率 {percent(plan.margin_bps)}</p>
          <details><summary>提案编号与数据来源</summary><small className="mono">{review.id}</small>
            <small className="mono">{review.plan.plan_hash}</small>{item.sources.map(source => <small key={source}>{source}</small>)}</details>
        </div>}
        <div className="row batch">
          <div><b>{item.supplier}</b><small>交期 {item.lead_days} 天 · 抽检 {item.quality}%</small></div>
          <div><strong>{money(plan.lot_cost)}</strong><small>首批 {qtyLabel(item.moq)} 件</small></div>
        </div>
        {!review ? <>
          {blocked && <div className="blockList" role="status"><ShieldAlert size={16} />{plan.blocks.map(key => blockText[key]).join('，')}</div>}
          <button className="primary" onClick={submit} disabled={!!busy || !!invalid || blocked}>
            <ShieldCheck size={17} />{blocked ? '未通过试采门槛' : '提交试采复核'}<ArrowRight size={16} />
          </button>
        </> : <div className="trialReview">
          {review.status === 'pending_approval' ? <>
            <label>负责人复核意见<textarea value={reason} maxLength={500} onChange={event => setReason(event.target.value)} placeholder="写下批准或驳回的依据，至少 2 个字" /></label>
            <button className="textAction" onClick={() => setReason('已核对单件贡献、交期与首批货款，仅限模拟试采')}>填入示例意见</button>
            <div className="actions">
              <button className="secondary" disabled={!!busy || reason.trim().length < 2} onClick={() => decide(false)}>驳回试采</button>
              <button className="primary" disabled={!!busy || reason.trim().length < 2} onClick={() => decide(true)}>批准试采 <Check size={16} /></button>
            </div>
          </> : <>
            <div className="result" role="status">
              <b>{draft ? review.replayed ? '已复用原草稿' : '草稿回读核对通过' : review.status === 'approved' ? '已批准，等待模拟写入' : '已驳回，未生成草稿'}</b>
              <small>{review.reason}</small>
              {draft && <><small className="mono">{draft.id}</small><small>{draft.sku} · {draft.quantity} 件 · {money(draft.total_cents)} · 外部调用 0 次</small></>}
            </div>
            {(review.status === 'approved' || draft) && <button className="primary" disabled={!!busy} onClick={execute}>
              {draft ? '重复提交并核对' : '生成模拟试采草稿'}<ArrowRight size={16} /></button>}
          </>}
          <button className="textAction" disabled={!!busy} onClick={() => transition(clearReview)}>返回报价试算</button>
        </div>}
        {busy && <small role="status"><LoaderCircle className="spin" size={14} /> {busy}</small>}
        {issue && <div role="alert" className="error">{issue}</div>}
        <div className="row quoteFoot"><small>{bench.live ? '本机复核' : '浏览器模拟'} · 不下单</small>
          <button className="textAction" disabled={!!invalid || !!busy} onClick={() => window.print()}><Printer size={14} />打印 / 存为 PDF</button>
          <button className="textAction" aria-label="导出决策报告" disabled={!!invalid || !!busy} onClick={exportReport}><Download size={14} />导出 JSON</button>
        </div>
      </article>
      <Market key={sku} plan={plan} plans={plans} />
    </div>
    {!invalid && !busy && <TrialReport plan={plan} cap={cap} rank={selectedRank} category={category} review={review} live={bench.live} />}
    {importing && <ImportPanel items={items} active={initial} live={bench.live} close={() => transition(close)} apply={apply} />}
  </>
}

const qtyLabel = (quantity: number) => quantity.toLocaleString('en-US')

