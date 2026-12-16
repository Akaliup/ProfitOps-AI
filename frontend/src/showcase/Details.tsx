import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowUpRight, Download, X } from 'lucide-react'
import type { Metrics } from '../types'
import { money, type Decision, type EventRow, type Investigation, type Receipt, type Workbench } from './model'

export const sourceUrl = 'https://github.com/Akaliup/ProfitOps-AI'

export function Dialog({ title, children, close }: { title: string; children: ReactNode; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const element = ref.current!
    element.showModal()
    return () => element.close()
  }, [])
  return <dialog ref={ref} aria-label={title} onCancel={event => { event.preventDefault(); close() }}
    onClick={event => { if (event.target === ref.current) close() }}>
    <section><div className="row"><h2>{title}</h2><button aria-label="关闭" onClick={close}><X size={20} /></button></div>
      {children}
    </section>
  </dialog>
}

export function Intro({ live }: { live: boolean }) {
  return <>
    <p>围绕跨境电商的三项决策，体验选品分析师、经营分析师和采购助理如何提案，再由负责人复核。</p>
    <h3>怎么体验</h3>
    <p>在「新品选品」把充电器的采购价调到 16.41 美元，观察排名和拦截原因。恢复报价，提交复核并批准，生成模拟试采草稿。也可在「导入报表」中试用样例或导入脱敏文件。</p>
    <p>切换「利润调查」，点击「开始调查」，核对广告增支和对应商品。调高预计少卖件数，观察节省的广告费能否覆盖销量损失。</p>
    <p>切换「限额补货」，点开单品查看报价与到货日期。选定预算、审批后，试试「模拟写入后响应丢失」，再按编号回读并重复提交，检查是否出现第二张草稿。</p>
    <h3>技术实现</h3>
    <p>FastAPI 接收任务，LangGraph 调度账本计算、证据校验和运营规则检索。审批时服务端重算金额，执行前校验账本与动作摘要。数据库唯一约束和条件更新限制重复执行。</p>
    <h3>演示边界</h3>
    <p>{live ? '本机连接后端，审批和回执保存在演示库。演示身份由后端分配。' :
      '本页使用隔离演示库生成的 LangGraph 调查快照，测算和审批在浏览器中模拟。刷新即清空，不调用模型或后端。'}
      内置数据均为合成样例，选品支持本地文件试算。未连接平台实时 API，不涉及真实投放、采购或商家收益。公开仓库可查看基础实现。</p>
    <a className="textAction" href={sourceUrl} target="_blank" rel="noreferrer">查看 GitHub 仓库 <ArrowUpRight size={16} /></a>
  </>
}

export function Evidence({ report, sku }: { report: Metrics; sku?: string }) {
  const product = report.sku_breakdown.find(item => item.sku === sku)
  const { current, previous } = product ?? report
  return <>
    <p>{product ? product.name + ' · ' + product.sku : '当前店铺范围'} · 本期与上期各 30 天，单位 USD</p>
    <div className="bridge"><b>贡献项</b><b>上期</b><b>本期</b><b>对利润影响</b></div>
    {report.drivers.map(driver => {
      const field = driver.metric as keyof typeof current
      const now = current[field]!
      const prior = previous[field]!
      const delta = (now - prior) * (field === 'sales' ? 1 : -1)
      return <details key={field}><summary className="bridge">
        <span>{driver.label}</span><span>{money(prior)}</span><span>{money(now)}</span>
        <b className={delta >= 0 ? 'good' : 'bad'}>{money(delta, true)}</b>
      </summary><small>ev-{field} · {driver.source} · {field === 'sales' ? '本期减上期' : '上期减本期'}{product && ' · 按 SKU 筛选'}</small></details>
    })}
    <div className="bridge"><b>净利润</b><b>{money(previous.net_profit)}</b><b>{money(current.net_profit)}</b><b>{money(current.net_profit - previous.net_profit, true)}</b></div>
    <p>点开任意一项可以查看来源和公式。各项影响之和等于净利润变化，金额按整数美分计算。费用增减能解释账面变化，无法单独证明投放的因果效果。</p>
  </>
}

const actions: Record<string, string> = {
  'recommendation.proposed': '生成建议', 'recommendation.pending_approval': '等待人工审批',
  'recommendation.approve': '批准方案', 'recommendation.reject': '驳回方案',
  'recommendation.budget_blocked': '压力测试未通过', 'execution.started': '开始模拟',
  'execution.executed': '写入模拟回执', 'execution.replayed': '复用已有回执', 'execution.stale': '账本已变化，停止执行',
}

export function History({ bench, job, decision, receipt }: { bench: Workbench; job: Investigation; decision?: Decision; receipt?: Receipt }) {
  const [events, setEvents] = useState<EventRow[]>()
  const [error, setError] = useState('')
  useEffect(() => {
    bench.history(job).then(setEvents).catch(reason => setError(String(reason)))
  }, [bench, job])
  function download() {
    const record = { simulation: true, mode: bench.live ? 'local-api' : 'browser-replay',
      recommendation: job.id, store: job.metrics.store_id, period: job.metrics.period, sku: job.sku,
      drivers: job.metrics.drivers, steps: job.steps, engine: job.engine, decision, receipt, events }
    const url = URL.createObjectURL(new Blob([JSON.stringify(record, null, 2)], { type: 'application/json' }))
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = 'profitops-' + job.id + '.json'
    anchor.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  return <>
    <p>{bench.live ? '本机调查任务' : '离线调查快照'} · {job.engine === 'llm_success' ? '模型解释已校验' : '确定性规则 · 未使用模型结果'}</p>
    <h3>LangGraph 调查路径</h3>
    <ol>{job.steps.map((step, index) => <li key={index}>
      {step.name === 'llm_root_cause_analysis' && job.engine !== 'llm_success' ? '模型不可用，使用规则结果' : step.label}
      <small>{step.name} · {step.status}</small>
    </li>)}</ol>
    <h3>运营知识检索</h3>
    {!job.sources.length && <p>本次未找到可引用的规则</p>}
    {job.sources.map((hit, index) => <details key={index}><summary>{hit.title} · {hit.heading}</summary><p>{hit.content}</p></details>)}
    <h3>{bench.live ? '服务端审计' : '本次浏览器操作'}</h3>
    <p className="mono">{job.id}</p>
    {error && <p role="alert">{error}</p>}
    {events?.map((row, index) => <p key={index}>{row.time} · {actions[row.action] ?? row.action} · {row.actor}
      {row.request && <small className="mono">{row.request}</small>}</p>)}
    {decision && <p>复核意见 · {decision.reason}</p>}
    {decision?.fingerprint && <p className="mono">账本 SHA-256 · {decision.fingerprint}</p>}
    {receipt && <p className="mono">回执 · {receipt.id}</p>}
    <button className="secondary" disabled={!events} onClick={download}><Download size={16} />导出本轮记录</button>
  </>
}
