import type { Candidate, TrialBlock, TrialDraft, TrialPlan } from '../types'

export const sampleItems: Candidate[] = [
  {
    sku: 'GAN-65', name: '65W 氮化镓充电器', category: '充电设备', supplier: '南湾电子',
    price: 3000, cost: 1100, freight: 300, ads: 250, fee_bps: 1200, units: 1800, previous: 1200,
    trend: [35, 44, 52, 60, 58, 72, 69, 83], rival_price: 3200, sellers: 18, lead_days: 9,
    moq: 50, quality: 98, sources: ['合成样例 · GAN-65'],
  },
  {
    sku: 'BUDS-S2', name: '降噪蓝牙耳机', category: '音频设备', supplier: '松涛声学',
    price: 3900, cost: 1480, freight: 350, ads: 320, fee_bps: 1400, units: 1560, previous: 1180,
    trend: [41, 39, 55, 48, 70, 67, 79, 74], rival_price: 3790, sellers: 38, lead_days: 12,
    moq: 60, quality: 97, sources: ['合成样例 · BUDS-S2'],
  },
  {
    sku: 'HUB-7C', name: '七合一扩展坞', category: '电脑配件', supplier: '新港电子',
    price: 3690, cost: 1620, freight: 320, ads: 240, fee_bps: 1200, units: 960, previous: 810,
    trend: [30, 42, 38, 50, 44, 52, 61, 64], rival_price: 3800, sellers: 27, lead_days: 14,
    moq: 40, quality: 96, sources: ['合成样例 · HUB-7C'],
  },
  {
    sku: 'STAND-M', name: '磁吸手机支架', category: '手机配件', supplier: '泊岸科技',
    price: 1590, cost: 680, freight: 225, ads: 165, fee_bps: 1200, units: 1290, previous: 1200,
    trend: [48, 56, 44, 58, 52, 59, 53, 62], rival_price: 1500, sellers: 47, lead_days: 8,
    moq: 100, quality: 97, sources: ['合成样例 · STAND-M'],
  },
  {
    sku: 'PWR-10K', name: '轻薄移动电源', category: '充电设备', supplier: '南湾电子',
    price: 2800, cost: 1560, freight: 480, ads: 260, fee_bps: 1300, units: 1950, previous: 1650,
    trend: [74, 61, 58, 70, 49, 56, 44, 41], rival_price: 2490, sellers: 71, lead_days: 32,
    moq: 150, quality: 94, sources: ['合成样例 · PWR-10K'],
  },
]

export const blockText: Record<TrialBlock, string> = {
  margin: '单件贡献率低于 15%', budget: '首批采购超过 $2,000',
  quality: '抽检合格率低于 90%', delivery: '交期超过 30 天', score: '综合得分低于 60',
}

export const factors = [
  ['margin', '单件贡献', 35, '每满 1% 贡献率得 1 分，最高 35 分'],
  ['demand', '市场需求', 25, '近 30 天每 100 件得 1 分，最多 15 分。环比每增长 5% 再加 1 分，最多 10 分。上期为零不加增长分'],
  ['trend', '搜索趋势', 15, '基础 5 分，末期与首期热度差除以 4 向下取整后加到基础分，限 0 至 15 分'],
  ['competition', '竞争环境', 10, '售价不高于竞品中位价得 6 分，溢价不超过 10% 得 3 分。卖家数不超过 20 或 50 家再加 4 或 2 分'],
  ['supply', '供应稳定性', 15, '抽检合格率超过 89% 的部分每个百分点 1 分，最多 10 分。交期不超过 10 或 20 天再加 5 或 2 分'],
] as const

export type Estimate = Omit<TrialPlan, 'plan_hash'>

export function screen(item: Candidate): Estimate {
  const commission = Math.ceil(item.price * item.fee_bps / 10000)
  const fixed = item.cost + item.freight + item.ads
  const contribution = item.price - commission - fixed
  const margin = Math.floor(contribution * 10000 / item.price)
  const lot = item.cost * item.moq
  const growth = item.previous ? Math.floor((item.units - item.previous) * 20 / item.previous) : 0
  const delta = item.trend[item.trend.length - 1] - item.trend[0]
  const price = item.price <= item.rival_price ? 6 : item.price * 10 <= item.rival_price * 11 ? 3 : 0
  const scores = {
    margin: Math.max(0, Math.min(35, Math.floor(margin / 100))),
    demand: Math.min(15, Math.floor(item.units / 100)) + Math.max(0, Math.min(10, growth)),
    trend: Math.max(0, Math.min(15, 5 + Math.floor(delta / 4))),
    competition: price + (item.sellers <= 20 ? 4 : item.sellers <= 50 ? 2 : 0),
    supply: Math.max(0, Math.min(10, item.quality - 89)) + (item.lead_days <= 10 ? 5 : item.lead_days <= 20 ? 2 : 0),
  }
  const score = Object.values(scores).reduce((sum, value) => sum + value, 0)
  const blocks: TrialBlock[] = []
  if (margin < 1500) blocks.push('margin')
  if (lot > 200000) blocks.push('budget')
  if (item.quality < 90) blocks.push('quality')
  if (item.lead_days > 30) blocks.push('delivery')
  if (score < 60) blocks.push('score')
  return {
    policy: 'trial-v1', candidate: item, commission, contribution, margin_bps: margin, lot_cost: lot,
    break_even: Math.ceil(fixed * 10000 / (10000 - item.fee_bps)), scores, score, blocks,
  }
}

export function rank(items: Candidate[]) {
  return items.map(screen).sort((first, second) =>
    Number(!!first.blocks.length) - Number(!!second.blocks.length) || second.score - first.score ||
    second.contribution - first.contribution || first.candidate.sku.localeCompare(second.candidate.sku))
}

export function verdict(plan: Estimate) {
  return plan.blocks.length ? '暂缓试采' : plan.score >= 80 ? '优先试销' : '小批试销'
}

export function verifyPlan(estimate: Estimate, plan: TrialPlan) {
  const keys = ['policy', 'score', 'contribution', 'margin_bps', 'break_even', 'lot_cost', 'commission'] as const
  if (keys.some(key => estimate[key] !== plan[key]) || factors.some(([key]) => estimate.scores[key] !== plan.scores[key]) ||
      estimate.blocks.join() !== plan.blocks.join() || (Object.keys(estimate.candidate) as (keyof Candidate)[]).some(key =>
        JSON.stringify(estimate.candidate[key]) !== JSON.stringify(plan.candidate[key]))) {
    throw new Error('复核结果与页面试算不符，请刷新数据后重试')
  }
}

export function verifyDraft(plan: TrialPlan, draft?: TrialDraft): TrialDraft {
  const item = plan.candidate
  if (!draft?.simulation || draft.state !== 'draft' || draft.plan_hash !== plan.plan_hash ||
      draft.sku !== item.sku || draft.supplier !== item.supplier || draft.quantity !== item.moq ||
      draft.total_cents !== plan.lot_cost || draft.unit_cents !== item.cost) {
    throw new Error('回读草稿与批准条款不符，请检查提案记录')
  }
  return draft
}

export interface TrialState {
  id: string
  status: string
  reason?: string
  draft?: TrialDraft
}

export interface TrialService {
  evaluate(item: Candidate): Promise<TrialPlan>
  propose(plan: TrialPlan): Promise<TrialState>
  decide(id: string, approve: boolean, reason: string): Promise<TrialState>
  execute(id: string): Promise<{ draft?: TrialDraft; replayed: boolean }>
  reset?(): void
}
