import { createRoot } from 'react-dom/client'
import type { BudgetScenario, Requisition, SupplyPlan } from '../types'
import { Showcase } from './Showcase'
import { createTrialService } from './trialReplay'
import { clock, forecast, type EventRow, type Investigation, type Receipt, type Workbench } from './model'

const cases: Record<string, Investigation & { plans: Record<number, SupplyPlan> }> = JSON.parse(document.getElementById('samples')!.textContent!)
const orders = new Map<string, { plan: SupplyPlan; status: string; draft?: Requisition }>()
let events: EventRow[] = []
let decision: BudgetScenario | undefined
let receipt: Receipt | undefined
let state: 'pending' | 'approved' | 'rejected' | 'executed' = 'pending'

function record(action: string, actor = '审批负责人') {
  events.push({ action, actor, time: clock() })
}

const demo: Workbench = {
  live: false,
  trials: createTrialService(),
  reset() { orders.clear() },
  async supply(store, budget) { return cases[store].plans[budget] },
  async propose(store, plan) {
    const id = plan.plan_hash
    if (!orders.has(id)) orders.set(id, { plan: cases[store].plans[plan.budget_cents], status: 'pending_approval' })
    return { id, status: orders.get(id)!.status }
  },
  async approveSupply(id) {
    const order = orders.get(id)!
    if (order.status !== 'pending_approval') throw new Error('请先核对提案状态')
    order.status = 'approved'
  },
  async writeSupply(id) {
    const order = orders.get(id)!
    if (order.draft) return true
    if (order.status !== 'approved') throw new Error('请先审批')
    order.status = 'executed'
    order.draft = {
      id: 'MR-local-' + id.slice(0, 12), state: 'draft', total_cents: order.plan.spent, simulation: true,
      lines: order.plan.rows.filter(row => row.allocated), currency: 'USD', plan_hash: id,
    }
    return false
  },
  async readSupply(id) { return orders.get(id)?.draft },
  async load(store) { return cases[store].metrics },
  async investigate(store) {
    events = []
    decision = undefined
    receipt = undefined
    state = 'pending'
    record('recommendation.pending_approval', '经营分析师')
    return cases[store]
  },
  async decide(job, approved, reason, input) {
    if (state !== 'pending') throw new Error('本轮复核已经结束')
    const scenario = approved ? forecast(job, input) : undefined
    if (scenario && scenario.profit_delta <= 0) {
      record('recommendation.budget_blocked')
      throw new Error('预计利润没有改善，请调整假设或驳回')
    }
    decision = scenario
    state = approved ? 'approved' : 'rejected'
    record(approved ? 'recommendation.approve' : 'recommendation.reject')
    return { approved, reason, scenario }
  },
  async execute(job) {
    if (receipt) {
      record('execution.replayed')
      return { ...receipt, replayed: true }
    }
    if (state !== 'approved' || !decision) throw new Error('需先完成审批')
    state = 'executed'
    record('execution.executed')
    receipt = {
      id: 'local-' + job.id + '-' + Date.now(), replayed: false, external: 0,
      before: decision.baseline_daily_budget, after: decision.proposed_daily_budget,
    }
    return receipt
  },
  async history() { return [...events] },
}

createRoot(document.getElementById('root')!).render(<Showcase bench={demo} />)
