export interface Period { start_date: string; end_date: string }
export interface Identity { id: string; name: string; role: 'analyst' | 'approver'; token: string }
export interface LLMConfig { configured: boolean; provider: string; model: string; fallback_policy: string }
export interface Demo {
  demo_mode: boolean; simulation: boolean; currency: string; identities: Identity[];
  stores: { id: string; name: string; marketplace: string }[]; data_range: Period | null;
  llm?: LLMConfig;
  knowledge?: {
    documents: number; embedding_provider: string; embedding_model: string;
    seed_error?: { code: string; message: string } | null;
  };
}
export interface KnowledgeDocument {
  id: string; title: string; source: string; version: string; effective_date: string | null;
  active: boolean; chunk_count: number; created: boolean; reindexed?: boolean; created_at: string;
}
export interface KnowledgeDocumentInput {
  title: string; source: string; version: string; content: string; metadata?: Record<string, unknown>;
}
export interface KnowledgeHit {
  chunk_id: string; document_id: string; title: string; source: string; version: string;
  heading: string | null; content: string; score: number; rank: number;
  // 排序分与拒答置信度是两套量：score 只表示融合排名，confidence 用于 no_answer
  confidence?: number | null;
}
export interface KnowledgeCitation extends KnowledgeHit { cited: boolean }
export interface KnowledgeSearch {
  query: string; hits: KnowledgeHit[]; no_answer: boolean; embedding_model: string; retrieval_ms: number;
  retrieval_mode?: string; rankers?: string[];
}
export interface KnowledgeContext {
  query: string; hits: KnowledgeCitation[]; no_answer: boolean; embedding_model: string; retrieval_ms: number;
}
export interface ImportIssue { row: number; field: string | null; code: string; message: string }
export interface ImportCheck { code: string; ok: boolean; detail: string }
export interface ImportTotals {
  rows: number; sales: number; discounts: number; refunds: number; net_sales: number;
  cogs: number; ad_spend: number; fulfillment: number; platform_fees: number;
  other_costs: number; net_profit: number; inventory: number; inbound_inventory: number;
}
export interface ImportSummary {
  id: string | null; kind: 'orders' | 'operations' | 'ads' | 'inventory'; filename: string;
  status: 'ready' | 'blocked' | 'committed' | 'noop'; can_commit: boolean; replayed: boolean;
  content_sha256: string; total_rows: number; accepted_rows: number; skipped_rows: number;
  rejected_rows: number; duplicate_rows: number; totals: ImportTotals;
  issues: ImportIssue[]; issue_counts: Record<string, number>; checks: ImportCheck[];
  preview_rows?: Record<string, string>[];
  created_by: string | null; created_at: string | null;
}
export interface ImportAdapter { id: string; label: string; kind: 'orders' | 'ads' | 'inventory'; mapping: Record<string, string>; description: string }
export interface Totals {
  sales: number; discounts: number; refunds: number; cogs: number; ad_spend: number;
  fulfillment: number; platform_fees: number; other_costs: number;
  orders: number; units: number; net_sales: number; net_profit: number; margin_pct: number | null;
}
export interface Driver {
  metric: string; label: string; previous: number; current: number; contribution: number; source: string;
}
export interface Evidence extends Driver {
  id: string; period: Period; previous_period: Period; store_id: string | null; currency: string; formula: string;
}
export interface Metrics {
  period: Period; previous_period: Period; store_id: string | null; currency: string;
  current: Totals; previous: Totals; changes: Record<string, { absolute: number; pct: number | null }>;
  anomaly: boolean; bridge_verified: boolean; source: string; drivers: Driver[];
  trend: (Totals & { date: string })[];
  sku_breakdown: { product_id: string; sku: string; name: string; current: Totals; previous: Totals; profit_delta: number; ad_spend_delta: number; inventory: number; inbound_inventory: number }[];
  data_quality: { complete: boolean; expected_records: number; observed_records: number; missing_records: number; incomplete_records: number; missing_examples: string[]; issues: string[] };
  decomposition: {
    status: 'OK' | 'INSUFFICIENT_DATA'; unit: string; formula: string;
    current: { sales: number; units: number; asp: number | null };
    previous: { sales: number; units: number; asp: number | null };
    contributions: { volume: number | null; price: number | null; mix: number | null; residual: number | null };
    sales_change?: number | null;
    sku_movement?: { new_sales: number; discontinued_sales: number; rule: string };
  };
}
export interface Step {
  name: string; label: string; status: string; started_at: string; request_id: string;
  phase: string; duration_ms?: number; summary?: string;
}
export interface LLMUsage {
  prompt_tokens: number | null; completion_tokens: number | null;
  total_tokens: number | null; cached_tokens?: number | null;
}
export interface LLMRootCause { cause: string; reasoning: string; evidence_ids: string[] }
export interface LLMRecommendation {
  action: string; rationale: string; evidence_ids: string[];
  priority: 'high' | 'medium' | 'low';
}
export interface LLMExpectedImpact {
  direction: 'improve' | 'neutral' | 'uncertain'; horizon_days: number; explanation: string;
}
export interface LLMOutput {
  summary: string; root_causes: LLMRootCause[]; evidence_references: string[];
  knowledge_references?: string[];
  recommendations: LLMRecommendation[]; expected_impact: LLMExpectedImpact;
  risks: string[]; missing_information: string[]; confidence: number;
}
export interface LLMToolCallTrace {
  round: number; tool_call_id: string; name: string; arguments: Record<string, unknown>;
  ok: boolean; result_summary: string; error_code: string | null; latency_ms: number;
}
export interface LLMToolRound {
  round: number; finish_reason: string | null; tool_call_count: number;
  latency_ms: number; usage: LLMUsage | null;
}
export interface LLMRun {
  status: 'llm_success' | 'deterministic_fallback' | 'llm_failed' | 'not_requested';
  configured: boolean; provider: string; model: string; reason: string | null;
  attempts: number; latency_ms: number | null; usage: LLMUsage | null;
  output: LLMOutput | null; error: { code: string; message: string; retryable: boolean } | null;
  native_tools?: boolean; termination_reason?: string | null;
  rounds?: LLMToolRound[]; tool_calls?: LLMToolCallTrace[];
}
export interface Analysis {
  id: string; status: string; request: { period: Period; store_id: string | null };
  steps: Step[]; result: { metrics: Metrics; findings: { conclusion: string; evidence: Evidence[]; primary_driver: Driver | null }; engine: string; llm?: LLMRun | null; knowledge?: KnowledgeSearch | null; knowledge_error?: { code: string; message: string } | null } | null;
  error: { code: string; message: string } | null; recommendation_id: string | null;
  attempts: number; max_attempts: number; next_run_at: string | null;
  request_id: string; created_at: string; replayed?: boolean;
}
export interface Candidate {
  sku: string
  name: string
  category: string
  supplier: string
  price: number
  cost: number
  freight: number
  ads: number
  fee_bps: number
  units: number
  previous: number
  trend: number[]
  rival_price: number
  sellers: number
  lead_days: number
  moq: number
  quality: number
  sources: string[]
}
export type TrialBlock = 'margin' | 'budget' | 'quality' | 'delivery' | 'score'
export interface TrialPlan {
  policy: string
  candidate: Candidate
  commission: number
  contribution: number
  margin_bps: number
  break_even: number
  lot_cost: number
  scores: Record<'margin' | 'demand' | 'trend' | 'competition' | 'supply', number>
  score: number
  blocks: TrialBlock[]
  plan_hash: string
}
export interface TrialDraft {
  id: string
  simulation: true
  state: 'draft'
  plan_hash: string
  sku: string
  supplier: string
  quantity: number
  unit_cents: number
  total_cents: number
}
export interface SupplyRow {
  store_id: string; sku: string; name: string; supplier: string; unit_cents: number; units: number
  on_hand: number; reserved: number; available: number; inbound_quantity: number; timely_inbound: number
  lead_time_days: number; inbound_eta: string; daily_sales: string; effective_days: number
  moq: number; case_pack: number; at_risk: boolean; late: boolean; evidence_id: string
  reorder_quantity: number; allocated: number; subtotal: number
}
export interface SupplyPlan {
  plan_hash: string; budget_cents: number; spent: number; remaining: number; as_of: string
  rows: SupplyRow[]; currency: 'USD'; simulation: true
}
export interface Requisition {
  id: string; state: 'draft'; total_cents: number; currency: 'USD'
  lines: SupplyRow[]; plan_hash: string; simulation: true
}
export interface Execution {
  execution_id: string; recommendation_id: string; status: string; simulation: boolean; replayed?: boolean;
  result: { message: string; sku: string; before?: { daily_budget: number }; after?: { daily_budget: number }; external_calls: number; side_effect_count: number; requisition?: Requisition; trial?: TrialDraft } | null;
  error: { code: string; message: string } | null; request_id?: string;
}
export interface BudgetReview {
  adjustment_pct: number
  lost_units: number
}
export interface BudgetScenario extends BudgetReview {
  days: number
  baseline_daily_budget: number
  proposed_daily_budget: number
  saving: number
  lost_contribution: number
  profit_delta: number
  break_even_units: number
}
export interface ApprovalSnapshot {
  trial_hash?: string
  supply_hash?: string
  budget_review?: BudgetScenario
  original_action?: Record<string, unknown>
  version: number; snapshot_type: string; captured_at: string;
  scope: { period: Period; store_id: string | null };
  ledger_hash: string; action_hash: string;
  action: Record<string, unknown>;
  current_totals: { net_sales: number; net_profit: number; margin_pct: number | null };
  previous_totals: { net_sales: number; net_profit: number; margin_pct: number | null };
  data_quality: { complete: boolean; missing_records: number; incomplete_records: number };
  sku_breakdown: Array<Record<string, unknown>>;
}
export interface Recommendation {
  id: string; analysis_id: string; status: string; title: string;
  body: {
    problem: string; period: Period; previous_period: Period; store_id: string | null; currency: string; engine: string;
    llm?: LLMRun | null;
    knowledge?: KnowledgeContext | null;
    evidence: Evidence[]; primary_driver: Driver; recommendation: string;
    expected_impact: { kind: string; horizon_days: number; profit_improvement_min: number; profit_improvement_max: number; explanation: string };
    risks: string[]; missing_information: string[];     assumptions: string[]; source: string;
    approval?: ApprovalSnapshot | null;
    proposal?: {
      kind?: string;
      plan?: TrialPlan | SupplyPlan;
      as_of?: string;
      margin_check?: { ok: boolean; text: string; margin_pct?: number; floor_pct?: number };
      basis?: { units: number; sales: number; cogs: number; discounts: number; platform_fees: number; current_asp: number; current_margin_pct: number | null; formula: string };
      diffs?: { item: string; before: string; after: string }[];
      evidence_notes?: string[];
      lines?: { sku: string; store_id: string; reorder_quantity: number; risk: string; coverage_days?: string | null; evidence_id?: string }[];
      campaigns_note?: string;
    } | null;
  };
  action: {
    type: string; simulation: boolean; sku: string;
    baseline_daily_budget: number; proposed_daily_budget: number;
    margin_ok?: boolean; margin_pct?: number | null; margin_floor_pct?: number;
    replenish_quantity?: number; line_count?: number; proposed_price_cents?: number;
  };
  approved_by: string | null; approval_reason: string | null; created_at: string; execution: Execution | null;
}
export interface Audit {
  id: string; actor: string; action: string; object_type: string; object_id: string;
  request_id: string; outcome: string; details: Record<string, unknown>; created_at: string;
}
export interface Scope { days: number; storeId: string }
export type JobStatus =
  | 'queued' | 'running' | 'waiting_approval' | 'completed' | 'insufficient_data' | 'failed'
  | 'approved' | 'rejected' | 'executed' | 'execution_failed';

export interface OpsSummary {
  tenant_id: string; generated_at: string;
  window: { hours: number; start: string; end: string; timezone: string };
  source: { kind: string; tables: string[]; note: string };
  jobs: {
    total: number; by_status: Record<JobStatus, number>; retry_count: number;
    retry_scheduled_events: number; dead_letter: number; dead_letter_events: number;
    error_codes: { code: string; count: number }[];
  };
  llm: {
    runs: number; model_calls: number; provider_requests: number; provider_retries: number;
    no_model_call_runs: number;
    by_status: Record<string, number>; native_tool_runs: number;
    termination_reasons: { reason: string; count: number }[];
  };
  tools: {
    calls: number; failed_calls: number; rounds: number;
    by_name: { name: string; calls: number; failed: number }[];
  };
  tokens: {
    runs_with_usage: number; runs_without_usage: number;
    prompt: number | null; completion: number | null; total: number | null; cached: number | null;
  };
  cost: {
    status: 'complete' | 'partial' | 'no_data'; currency: string; amount_usd: number | null;
    known_subtotal_usd: number | null;
    priced_runs: number; unpriced_runs: number;
    priced_calls: number; unpriced_calls: number;
    pricing_version: string | null;
    source: string; note: string;
  };
  approvals: { current_state: boolean; by_status: Record<string, number> };
  executions: { current_state: boolean; total: number; by_status: Record<string, number> };
  recent_failures: {
    id: string; status: string; request_id: string; attempts: number; max_attempts: number;
    dead_letter: boolean; error_code: string | null; error_message: string | null;
    updated_at: string; created_at: string;
  }[];
  pricing: { version: string; source: string };
  notes: string[];
}

export interface InventoryRow {
  store_id: string; sku: string; on_hand: number; reserved: number; available: number;
  daily_sales: string; coverage_days: string | null; lead_time_days: number;
  risk: string; reorder_quantity: number | null; timely_inbound: number;
  evidence_id: string; import_batch_id: string; status: string;
}
export interface WeeklyIntelligence {
  id: string; period: Period; metrics: Metrics; findings: { conclusion: string };
  stores: {store_id: string; name: string; current: Totals; profit_delta: number; risk_skus: number}[];
  inventory: {items: InventoryRow[]; coverage_note: string};
  pricing_suggestions: {store_id: string; sku: string; status: string; suggested_price: number | null; current_price: number | null; reason_code: string; evidence_id: string}[];
  campaign_diagnostics?: {store_id: string; campaign_id: string; campaign_name: string; ad_spend: number; attributed_sales: number; attributed_orders: number; clicks: number; impressions: number; evidence_id: string}[];
  sku_diagnostics: {store_id: string; sku: string; profit_delta: number; ad_spend_delta: number; refund_delta: number; ad_growth_alert: boolean}[];
  analysis: {status: string; reason?: string; claims: {explanation: string; evidence_ids: string[]}[]};
  evidence: {id: string; [key: string]: unknown}[];
  source_rows: {id: string; batch_id: string; row: number; kind: string}[];
  limitations: string[];
}

export interface WeeklyChatMessage {
  id: string; role: 'user' | 'assistant'; content: string;
  status: 'llm_success' | 'deterministic_fallback' | 'refused' | null;
  reason: string | null; claims: {explanation: string; evidence_ids: string[]}[];
  created_at: string;
}
export interface WeeklyChatHistory {
  thread: {id: string; report_id: string; created_at: string} | null;
  items: WeeklyChatMessage[];
}

export interface WorkspaceOverview {
  summary: Metrics
  stores: { id: string; name: string; marketplace: string; current: Totals; previous: Totals; profit_delta: number }[]
  stores_reconciled: boolean
  inventory: { as_of: string | null; missing: boolean; low: number; watch: number; healthy: number; over: number; names: string[]; note: string }
  campaigns: { count: number; weak: number; spend: number; attributed_sales: number; roas: number | null; threshold: number; note: string }
  anomalies: { code: string; title: string; text: string; target: PageId }[]
  currency: string
  source: string
  note: string
}
export type PageId = 'overview' | 'assistants' | 'investigate' | 'inventory' | 'ads' | 'knowledge' | 'approvals' | 'runs' | 'settings'
export interface CampaignRow {
  store_id: string; campaign_id: string; campaign_name: string;
  ad_spend: number; attributed_sales: number; attributed_orders: number;
  roas: number | null; previous_roas: number | null; previous_spend: number;
  below_threshold: boolean; evidence_id: string;
}
export interface CampaignReport {
  period: Period; items: CampaignRow[]; spend: number; attributed_sales: number;
  roas: number | null; weak: number; threshold: number; currency: string; note: string;
}
export interface AccessView {
  actor: { id: string; role: string; tenant_id: string }
  enforced_by: string
  columns: string[]
  rows: { role: string; label: string; implemented: boolean; current: boolean; cells: boolean[]; note?: string }[]
  integrations: { name: string; state: string; detail: string }[]
  simulation: boolean
  note: string
}
export interface EvalReport {
  engine: string; llm_calls: number; external_calls: number;
  passed: number; failed: number; total: number;
  cases: { id: string; scene: string; ok: boolean; detail: string }[]
  note: string
}
export interface EvalList { items: { id: string; created_at: string; outcome: string; actor: string; details: EvalReport }[]; note: string }
export interface InventoryReport { as_of: string; items: InventoryRow[]; missing_inventory: boolean; coverage_note: string }
