import { createRoot } from 'react-dom/client'
import { api, request } from '../api'
import type { Audit, Demo, Recommendation, SupplyPlan, TrialPlan } from '../types'
import { Showcase } from './Showcase'
import { forecast, type Workbench } from './model'

let demo: Demo
function token(role: 'approver' | 'analyst') {
  const user = demo.identities.find(item => item.role === role)
  if (!demo.demo_mode || !user) throw new Error('请在本机演示环境启动此页面')
  return user.token
}
const scope = (storeId: string) => ({ days: 30, storeId })

function trialState(row: Recommendation) {
  return { id: row.id, status: row.status, reason: row.approval_reason ?? undefined, draft: row.execution?.result?.trial }
}

const bench: Workbench = {
  live: true,
  trials: {
    evaluate(item) {
      return request<TrialPlan>('/api/demo/selection/evaluate', token('analyst'), {
        method: 'POST', body: JSON.stringify(item),
      })
    },
    async propose(plan) {
      const row = await request<Recommendation>('/api/demo/selection/propose', token('analyst'), {
        method: 'POST', body: JSON.stringify({ candidate: plan.candidate, plan_hash: plan.plan_hash }),
      })
      return trialState(row)
    },
    async decide(id, approve, reason) {
      return trialState(await api.decision(token('approver'), id, approve ? 'approve' : 'reject', reason))
    },
    async execute(id) {
      const result = await api.execute(token('approver'), id)
      if (!result.simulation || result.result?.external_calls !== 0) throw new Error('试采回执异常，请人工核实')
      const row = await request<Recommendation>('/api/recommendations/' + id, token('analyst'))
      return { draft: row.execution?.result?.trial, replayed: !!result.replayed }
    },
  },
  async supply(store, budget) {
    return request<SupplyPlan>('/api/demo/supply/preview', token('analyst'), {
      method: 'POST', body: JSON.stringify({ store_id: store || null, budget_cents: budget }),
    })
  },
  async propose(store, plan) {
    return request<Recommendation>('/api/demo/supply/propose', token('analyst'), {
      method: 'POST', body: JSON.stringify({ store_id: store || null, budget_cents: plan.budget_cents, plan_hash: plan.plan_hash }),
    })
  },
  async approveSupply(id, reason) { await api.decision(token('approver'), id, 'approve', reason) },
  async writeSupply(id) { return !!(await api.execute(token('approver'), id)).replayed },
  async readSupply(id) {
    const saved = await request<Recommendation>('/api/recommendations/' + id, token('analyst'))
    return saved.execution?.result?.requisition
  },
  async load(store) {
    demo = await api.demo()
    return api.summary(token('analyst'), demo, scope(store))
  },
  async investigate(store) {
    const analyst = token('analyst')
    let job = await api.start(analyst, demo, scope(store))
    const deadline = Date.now() + 120000
    while (['running', 'queued'].includes(job.status)) {
      if (Date.now() > deadline) throw new Error('调查超时，可在完整工作台查看任务进度')
      await new Promise(resolve => setTimeout(resolve, 450))
      job = await api.analysis(analyst, job.id)
    }
    if (!job.recommendation_id || !job.result || job.status !== 'waiting_approval') {
      throw new Error(job.error?.message || job.result?.findings?.conclusion || '本期未产生待审建议')
    }
    const row = await request<Recommendation>('/api/recommendations/' + job.recommendation_id, analyst)
    if (row.action.type !== 'adjust_ad_budget') throw new Error('本期主要影响项不是广告，请到完整工作台复核')
    const result = {
      id: row.id, metrics: job.result.metrics, sku: row.action.sku, steps: job.steps,
      sources: job.result.knowledge?.hits.slice(0, 3) ?? [], engine: job.result.llm?.status ?? 'not_requested',
    }
    forecast(result, { adjustment_pct: 15, lost_units: 0 })
    return result
  },
  async decide(job, approved, reason, input) {
    const row = await request<Recommendation>('/api/recommendations/' + job.id + (approved ? '/approve' : '/reject'), token('approver'), {
      method: 'POST', body: JSON.stringify(approved ? { reason, budget_review: input } : { reason }),
    })
    const snapshot = row.body.approval
    return { approved, reason, scenario: snapshot?.budget_review, fingerprint: snapshot?.ledger_hash }
  },
  async execute(job) {
    const receipt = await api.execute(token('approver'), job.id)
    if (!receipt.simulation || !receipt.result?.before || !receipt.result.after) throw new Error('未收到有效模拟回执')
    return {
      id: receipt.execution_id, replayed: !!receipt.replayed, external: receipt.result.external_calls,
      before: receipt.result.before.daily_budget, after: receipt.result.after.daily_budget,
    }
  },
  async history(job) {
    const result = await request<{ items: Audit[] }>('/api/audit-logs?object_id=' + job.id, token('analyst'))
    return result.items.reverse().map(row => ({
      action: row.action, actor: row.actor, request: row.request_id,
      time: new Date(row.created_at).toLocaleTimeString('zh-CN', { hour12: false }),
    }))
  },
}

createRoot(document.getElementById('root')!).render(<Showcase bench={bench} />)
