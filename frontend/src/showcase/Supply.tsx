import { useEffect, useState } from 'react'
import { ArrowRight, FileCheck2, PackageSearch, RefreshCw, Truck } from 'lucide-react'
import type { Requisition, SupplyPlan } from '../types'
import { money, stores, type Workbench } from './model'

const budgets = [75000, 200000, 500000]

export function Supply({ bench, store, pending }: { bench: Workbench; store: string; pending: (label: string) => void }) {
  const [budget, setBudget] = useState(budgets[1])
  const [plan, setPlan] = useState<SupplyPlan>()
  const [proposal, setProposal] = useState<{ id: string; status: string }>()
  const [receipt, setReceipt] = useState<Requisition>()
  const [note, setNote] = useState('')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    bench.supply(store, budget).then(value => { if (active) setPlan(value) })
      .catch(failure => { if (active) setError(failure.message) })
    return () => { active = false }
  }, [store, budget, bench])

  if (!plan) return <div className="card loading">{error || '核对库存和在途时间中'}</div>

  function selectBudget(value: number) {
    if (value === budget) return
    setBudget(value)
    setProposal(undefined)
    setReceipt(undefined)
    setNote('')
    setReason('')
    setError('')
  }

  async function run(task: () => Promise<void>) {
    pending('正在核对采购计划')
    setBusy(true)
    setError('')
    setNote('')
    try { await task() }
    catch (failure) { setError(failure instanceof Error ? failure.message : '请重新读取提案') }
    finally { setBusy(false); pending('') }
  }

  async function readBack(id: string, expected: SupplyPlan, replayed = false) {
    const result = await bench.readSupply(id)
    const selected = expected.rows.filter(row => row.allocated)
    if (!result) {
      setNote('尚未查到回执，可用相同提案重试')
      return
    }
    if (!result.simulation || result.state !== 'draft' || result.plan_hash !== expected.plan_hash ||
        result.total_cents !== expected.spent || result.lines.length !== selected.length ||
        selected.some((row, index) => {
          const saved = result.lines[index]
          return saved.sku !== row.sku || saved.store_id !== row.store_id || saved.allocated !== row.allocated ||
            saved.subtotal !== row.subtotal || saved.supplier !== row.supplier
        })) throw new Error('回读明细与批准方案不一致，请人工核查')
    setReceipt(result)
    setNote(replayed ? '已复用同一张草稿，没有新增单据' : '已回读草稿，逐行核对通过')
    setProposal({ id, status: 'executed' })
  }

  const updating = plan.budget_cents !== budget
  const selected = plan.rows.filter(row => row.allocated)
  const urgent = plan.rows.filter(row => row.at_risk)
  const count = selected.reduce((total, row) => total + row.allocated, 0)
  const submit = () => run(async () => {
    const current = await bench.propose(store, plan)
    setProposal(current)
    if (current.status === 'executed') await readBack(current.id, plan, true)
    else if (current.status === 'rejected') setNote('该方案已驳回，请选择其他预算')
  })
  const approve = () => run(async () => {
    await bench.approveSupply(proposal!.id, reason.trim())
    setProposal({ ...proposal!, status: 'approved' })
  })
  const write = (disconnect: boolean) => run(async () => {
    const repeated = await bench.writeSupply(proposal!.id)
    if (disconnect) {
      setNote('模拟响应丢失。先按提案编号回读，避免盲目重发。')
      setProposal({ ...proposal!, status: 'unknown' })
      return
    }
    await readBack(proposal!.id, plan, repeated)
  })

  return <div className="workspace supply">
    <article className="card stock">
      <div className="row"><h2>14 天断货排查</h2><small>按可售天数排序</small></div>
      <p>最近 30 天销量 · {plan.as_of} 库存快照</p>
      <div className="stockRow header"><span>商品 / 店铺</span><span>可售天数</span><span>需求 / 分配</span><span>采购金额</span></div>
      {plan.rows.map(row => <details key={row.evidence_id}>
        <summary className="stockRow">
          <span>{row.name}<small>{stores.find(shop => shop.id === row.store_id)?.name}</small></span>
          <span className={row.at_risk ? 'bad' : 'good'}>{row.effective_days.toFixed(1)} 天</span>
          <span>{row.reorder_quantity} / <b>{row.allocated}</b></span><b>{money(row.subtotal)}</b>
        </summary>
        <div className="stockDetail">
          <h3>{row.sku} · {row.supplier}</h3>
          <p>30 天销售 {row.units} 件，日均 {Number(row.daily_sales).toFixed(2)} 件。库存 {row.on_hand} 件，扣除预留 {row.reserved} 件，可用 {row.available} 件。</p>
          <p>在途 {row.inbound_quantity} 件，预计 {row.inbound_eta} 到货。计入 {row.timely_inbound} 件，仅计算能在断货前且交期内到达的库存。</p>
          <p>报价 {money(row.unit_cents)} / 件，交期 {row.lead_time_days} 天。起订 {row.moq} 件，每箱 {row.case_pack} 件。{row.late && '常规交期来不及，需要协调加急。'}</p>
          <small>库存依据 · {row.evidence_id}</small>
        </div>
      </details>)}
      <small>点开商品核对交期、在途与报价。合成报价和预留量仅用于本次模拟。</small>
    </article>
    <article className="card assistant purchase">
      <div className="agentHead"><h2><i><PackageSearch size={19} /></i>限额补货</h2></div>
      <div className="story">
        <p>未来 14 天有 <b>{urgent.length}</b> 个店铺商品可能断货，其中 <b>{urgent.filter(row => row.late).length}</b> 个需要协调加急。</p>
        <h3>采购上限 · USD</h3>
        <div className="choices">{budgets.map(value => <button disabled={busy} key={value} aria-pressed={value === budget} onClick={() => selectBudget(value)}>{money(value)}</button>)}</div>
        <div className="result" key={plan.plan_hash} aria-live="polite">
          <div className="row">{selected.length} 项 · {count} 件<strong>{money(plan.spent)}</strong></div>
          <small>{updating ? '当前显示上次测算 · 上限 ' + money(plan.budget_cents) :
            '剩余 ' + money(plan.remaining) + ' · 未足额分配 ' + urgent.filter(row => row.allocated < row.reorder_quantity).length + ' 项'}</small>
        </div>
        <details><summary>分配依据与限制</summary><p>目标库存覆盖交期、5 天安全库存和 7 天复核期。扣除可用量与及时在途后，按起订量和整箱向上取整。优先给可售天数最少的商品分配整箱，余额不足起订量则跳过。该策略不保证利润最大化，未含税费和运费。</p></details>
        {!proposal && <button className="primary" disabled={busy || updating || !count} onClick={submit}>生成补货提案 <ArrowRight size={16} /></button>}
        {proposal?.status === 'pending_approval' && <>
          <label>审批负责人意见<textarea placeholder="核对数量与交期后填写" value={reason} onChange={event => setReason(event.target.value)} maxLength={500} /></label>
          <button className="textAction" onClick={() => setReason('已核对交期和限额，缺口另行协调加急')}>填入示例意见</button>
          <button className="primary" disabled={busy || reason.trim().length < 2} onClick={approve}>批准补货方案</button>
        </>}
        {proposal?.status === 'approved' && <>
          <button className="primary" disabled={busy} onClick={() => write(false)}><Truck size={17} />写入模拟采购草稿</button>
          <button className="secondary" disabled={busy} onClick={() => write(true)}>模拟写入后响应丢失</button>
        </>}
        {note && <p role="status">{note}</p>}
        {proposal && ['unknown', 'executed', 'approved'].includes(proposal.status) && !receipt &&
          <button disabled={busy} className="textAction" onClick={() => run(() => readBack(proposal.id, plan))}>按提案编号回读</button>}
        {receipt && <div className="result"><FileCheck2 size={19} /> 采购需求草稿 · {money(receipt.total_cents)}
          <small className="mono">{receipt.id}</small>
          {receipt.lines.map(row => <small key={row.evidence_id}>{row.supplier} · {row.sku} × {row.allocated}</small>)}</div>}
        {(receipt || proposal?.status === 'unknown') && <button className="secondary" disabled={busy} onClick={() => write(false)}><RefreshCw size={16} />重复提交并核对</button>}
        {proposal && <small className="mono">提案 · {proposal.id}</small>}
        {error && <p className="error" role="alert">{error}</p>}
        <small>{bench.live ? '本地演示库' : '浏览器模拟'} · 相同方案会复用已有提案 · 不向供应商下单</small>
      </div>
    </article>
  </div>
}
