import type { BudgetReview, BudgetScenario, KnowledgeHit, Metrics, Requisition, Step, SupplyPlan } from '../types'
import type { TrialService } from './selection'

export const stores = [
  { id: '', name: '全部店铺' },
  { id: 'us-store', name: '北美旗舰店' },
  { id: 'eu-store', name: '欧洲直营店' },
]

export interface Investigation {
  id: string
  metrics: Metrics
  sku: string
  steps: Pick<Step, 'label' | 'name' | 'status'>[]
  sources: Pick<KnowledgeHit, 'heading' | 'content' | 'title'>[]
  engine: string
}

export interface Decision {
  approved: boolean
  reason: string
  scenario?: BudgetScenario
  fingerprint?: string
}

export interface Receipt {
  id: string
  replayed: boolean
  before: number
  after: number
  external: number
}

export interface EventRow { action: string; actor: string; time: string; request?: string }

export interface Workbench {
  trials: TrialService
  reset?: () => void
  supply(store: string, budget: number): Promise<SupplyPlan>
  propose(store: string, plan: SupplyPlan): Promise<{ id: string; status: string }>
  approveSupply(id: string, reason: string): Promise<void>
  writeSupply(id: string): Promise<boolean>
  readSupply(id: string): Promise<Requisition | undefined>
  live: boolean
  load(store: string): Promise<Metrics>
  investigate(store: string): Promise<Investigation>
  decide(job: Investigation, approve: boolean, reason: string, inputs: BudgetReview): Promise<Decision>
  execute(job: Investigation): Promise<Receipt>
  history(job: Investigation): Promise<EventRow[]>
}

export function targetRow(job: Investigation) {
  const row = job.metrics.sku_breakdown.find(item => item.sku === job.sku)
  if (!row) throw new Error('建议与商品明细不一致，请重新调查')
  return row
}

export function forecast(job: Investigation, input: BudgetReview): BudgetScenario {
  const totals = targetRow(job).current
  const { start_date, end_date } = job.metrics.period
  const days = (Date.parse(end_date) - Date.parse(start_date)) / 86400000 + 1
  const contribution = totals.net_profit + totals.ad_spend
  const { adjustment_pct, lost_units } = input
  if (!Number.isInteger(adjustment_pct) || adjustment_pct < 1 || adjustment_pct > 15 ||
      !Number.isInteger(lost_units) || lost_units < 0 || lost_units > totals.units ||
      contribution <= 0 || totals.units <= 0 || totals.ad_spend <= 0) {
    throw new Error('当前销量或贡献利润不足，无法进行预算测算')
  }
  const baseline = Math.ceil(totals.ad_spend / days)
  const proposed = Math.ceil(baseline * (100 - adjustment_pct) / 100)
  const saving = (baseline - proposed) * days
  const loss = Math.ceil(contribution * lost_units / totals.units)
  return {
    ...input, days, baseline_daily_budget: baseline, proposed_daily_budget: proposed,
    saving, lost_contribution: loss, profit_delta: saving - loss,
    break_even_units: Math.min(totals.units, Math.floor(saving * totals.units / contribution)),
  }
}

export function money(cents: number, signed = false) {
  const precision = cents % 100 ? 2 : 0
  return (cents < 0 ? '−' : signed && cents > 0 ? '+' : '') + '$' +
    (Math.abs(cents) / 100).toLocaleString('en-US', { minimumFractionDigits: precision, maximumFractionDigits: precision })
}

export const change = (value: number | null) => value == null ? '无基数' : (value > 0 ? '+' : '') + value.toFixed(1) + '%'
export const clock = () => new Date().toLocaleTimeString('zh-CN', { hour12: false })
