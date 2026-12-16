import { screen, type TrialService, type TrialState } from './selection'
import type { TrialPlan } from '../types'

export function createTrialService(): TrialService {
  const proposals = new Map<string, TrialState & { plan: TrialPlan }>()
  const references = new Map<string, string>()
  return {
    reset() { proposals.clear(); references.clear() },
    async evaluate(item) {
      const estimate = screen(item)
      const key = JSON.stringify(estimate)
      if (!references.has(key)) references.set(key, 'local-' + (references.size + 1))
      return { ...estimate, plan_hash: references.get(key)! }
    },
    async propose(plan) {
      const reviewed = await this.evaluate(plan.candidate)
      if (reviewed.blocks.length || reviewed.plan_hash !== plan.plan_hash) throw new Error('试采条件未通过')
      const id = 'sample-' + plan.plan_hash
      if (!proposals.has(id)) proposals.set(id, { id, status: 'pending_approval', plan: reviewed })
      return proposals.get(id)!
    },
    async decide(id, approve, reason) {
      const current = proposals.get(id)
      if (current?.status !== 'pending_approval' || reason.trim().length < 2) throw new Error('请核对审批状态和意见')
      const next = { ...current, status: approve ? 'approved' : 'rejected', reason }
      proposals.set(id, next)
      return next
    },
    async execute(id) {
      const current = proposals.get(id)
      if (current?.draft) return { draft: current.draft, replayed: true }
      if (current?.status !== 'approved') throw new Error('请先完成审批')
      const { candidate, lot_cost, plan_hash } = current.plan
      const draft = {
        id: 'TR-' + id, state: 'draft' as const, simulation: true as const, plan_hash,
        sku: candidate.sku, supplier: candidate.supplier, quantity: candidate.moq,
        unit_cents: candidate.cost, total_cents: lot_cost,
      }
      proposals.set(id, { ...current, status: 'executed', draft })
      return { draft, replayed: false }
    },
  }
}
