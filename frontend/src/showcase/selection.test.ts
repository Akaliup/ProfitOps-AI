import { describe, expect, it } from 'vitest'
import { parseCsv, preview, readRows, template, type Format } from './importCandidates'
import { rank, sampleItems, screen, verifyDraft, verifyPlan } from './selection'
import { createTrialService } from './trialReplay'

const first = sampleItems[0]
function rows(kind: Format) { return parseCsv(template(kind, first)) }
function parse(kind: Format, data: string[][] = rows(kind)) { return preview(data, kind, sampleItems, first.sku) }

describe('trial-v1 candidate scoring', () => {
  it('reconciles all five components, contribution, break-even selling price and trial cost', () => {
    expect(screen(first)).toMatchObject({
      commission: 360, contribution: 990, margin_bps: 3300, break_even: 1875, lot_cost: 55000,
      scores: { margin: 33, demand: 25, trend: 15, competition: 10, supply: 14 }, score: 97, blocks: [],
    })
    expect(screen({ ...first, price: 1875 }).contribution).toBe(0)
    expect(screen({ ...first, price: 1874 }).contribution).toBe(-1)
    expect(screen({ ...first, price: 3001 }).commission).toBe(361)
    expect(screen({ ...first, previous: 0, trend: [100, 90, 80, 79] }).scores).toMatchObject({ demand: 15, trend: 0 })
  })
  it('ranks eligible items first and blocks a single cent over the limit', () => {
    expect(rank(sampleItems)[0].candidate.sku).toBe('GAN-65')
    expect(screen({ ...first, cost: 1640 })).toMatchObject({ margin_bps: 1500, blocks: [] })
    const reranked = rank([{ ...first, cost: 1641 }, ...sampleItems.slice(1)])
    expect(reranked[0].candidate.sku).toBe('BUDS-S2')
    expect(reranked[2]).toMatchObject({ score: 78, margin_bps: 1496, blocks: ['margin'] })
    expect(screen({ ...first, moq: 182, quality: 89, lead_days: 31 }).blocks).toEqual(['budget', 'quality', 'delivery'])
  })
  it('rejects score and candidate drift during review', () => {
    const plan = screen(first)
    expect(() => verifyPlan(plan, { ...plan, score: 100, plan_hash: 'x' })).toThrow('不符')
    expect(() => verifyPlan(plan, { ...plan, candidate: { ...first, trend: [35, 50, 66, 83] }, plan_hash: 'x' })).toThrow('不符')
  })
})

describe('file adapters', () => {
  it('round-trips quoted names and integer cents through the UTF-8 template', () => {
    const data = rows('catalog')
    expect(parse('catalog', data).items.map(screen).map(plan => plan.score)).toEqual(sampleItems.map(screen).map(plan => plan.score))
    data[1][1] = '充电器, 旅行版'
    data[1][11] = Array(52).fill('100').join('|')
    expect(parse('catalog', data).items[0].trend).toHaveLength(52)
    expect(parseCsv('商品名,SKU\n"中文, 产品",A-1')[1]).toEqual(['中文, 产品', 'A-1'])
  })
  it('maps aliases, skips identical rows and aborts conflicts with a line number', () => {
    const data = parseCsv('30d sales, Seller SKU, 上期销量\n1220,GAN-65,1100\n1220,GAN-65,1100')
    const result = parse('fastmoss', data)
    expect(result).toMatchObject({ duplicates: 1, updates: [{ units: 1220, previous: 1100 }] })
    expect(result.mappings).toContain('30d sales → 近30天销量')
    expect(result.updates[0].sources.at(-1)).toContain('第 2 行')
    expect(() => parse('fastmoss', [...data, ['55', 'GAN-65', '1100']])).toThrow(/第 4 行.*冲突/)
    expect(first.units).toBe(1800)
    expect(() => parse('fastmoss', [data[0], ['2', 'MISSING', '1']])).toThrow('不存在')
    expect(() => parse('fastmoss', [['SKU', 'Seller SKU', 'units', 'previous']])).toThrow('重复映射')
    expect(() => parse('fastmoss', [['SKU']])).toThrow('缺少列')
  })
  it('converts supplied decimal FX rates exactly and rejects missing or inconsistent rates', () => {
    const header = rows('shopee')[0]
    expect(parse('shopee').updates[0]).toMatchObject({ rival_price: 2900, sellers: 28 })
    const result = parse('shopee', [header, ['GAN-65', '1.01', '28', 'BRL', '0.5']])
    expect(result.updates[0].rival_price).toBe(51)
    expect(result.updates[0].sources.at(-1)).toContain('BRL × 0.5')
    expect(() => parse('shopee', [header, ['GAN-65', '30', '10', 'USD', '0.8']])).toThrow('USD 汇率')
    expect(() => parse('shopee', [header, ['GAN-65', '30', '10', 'BRL', '']])).toThrow('兑美元汇率')
    expect(() => parse('shopee', [header, ['GAN-65', '30', '10', 'BRL', '0.1234567']])).toThrow('最多 6 位')
  })
  it('uses inclusive 30-day windows, omits cancelled lines, and never exports raw order IDs', () => {
    const example = parse('orders')
    expect(example.updates[0]).toMatchObject({ units: 5, previous: 2 })
    expect(JSON.stringify(example)).not.toContain('BR-001')
    const data = [['Order ID', 'SKU Reference No.', 'Order Creation Date', 'Quantity', 'Order Status'],
      ['1', 'GAN-65', '2026-10-30 09:15', '4', 'Completed'],
      ['2', 'GAN-65', '2026-10-01', '3', '已完成'],
      ['3', 'GAN-65', '2026-09-30', '6', 'Completed'],
      ['4', 'GAN-65', '2026-09-01', '5', '已完成'],
      ['5', 'GAN-65', '2026-08-31', '8', '已完成'],
      ['6', 'GAN-65', '2026-10-01', '1', 'Cancelled']]
    const result = parse('orders', [...data, data[1]])
    expect(result).toMatchObject({ duplicates: 1, updates: [{ units: 7, previous: 11 }] })
    expect(result.note).toContain('排除 2 行')
    expect(() => parse('orders', [...data, ['7', 'GAN-65', '2026-10-01', '1', '待发货']])).toThrow('只保留')
    expect(() => parse('orders', [...data, ['1', 'GAN-65', '2026-10-30', '3', '完成']])).toThrow('冲突')
  })
  it('sorts dated single-keyword interest and rejects bad dates, missing periods and non-numeric values', () => {
    const data = parseCsv('类别: 所有类别\n\nWeek,phone case: (Brazil)\n2026-01-22,42\n2026-01-01,21\n2026-01-08,48\n2026-01-15,63')
    expect(parse('trends', data).updates[0].trend).toEqual([21, 48, 63, 42])
    expect(() => parse('trends', data.slice(0, -1))).toThrow('4 至 52')
    expect(() => parse('trends', [...data, ['2026-02-30', '81']])).toThrow('日期格式')
    expect(() => parse('trends', [...data, ['2026-02-03', '<1']])).toThrow('热度')
  })
  it('checks file size and format before decoding', async () => {
    await expect(readRows(new File([''], 'catalog.xls'))).rejects.toThrow('仅支持')
    await expect(readRows(new File([new Uint8Array(2097153)], 'catalog.csv'))).rejects.toThrow('2 MB')
    expect(() => parse('catalog', Array(1001).fill([]))).toThrow('1000 行')
  })
})

describe('offline review and replay', () => {
  it('requires approval and reuses the same verified receipt', async () => {
    const service = createTrialService()
    const plan = await service.evaluate(first)
    const pending = await service.propose(plan)
    await expect(service.execute(pending.id)).rejects.toThrow('先完成审批')
    await expect(service.decide(pending.id, true, ' ')).rejects.toThrow('审批状态')
    await service.decide(pending.id, true, '已核验')
    const one = await service.execute(pending.id)
    const two = await service.execute(pending.id)
    expect(two).toEqual({ ...one, replayed: true })
    expect(verifyDraft(plan, two.draft).total_cents).toBe(55000)
    expect(() => verifyDraft(plan, { ...two.draft!, quantity: 51 })).toThrow('不符')
    expect((await service.propose(plan)).draft).toEqual(one.draft)
    service.reset?.()
    await expect(service.execute(pending.id)).rejects.toThrow()
  })
  it('blocks altered proposals and never executes a rejection', async () => {
    const service = createTrialService()
    const plan = await service.evaluate(first)
    await expect(service.propose({ ...plan, candidate: { ...first, cost: 1490 } })).rejects.toThrow()
    const pending = await service.propose(plan)
    await service.decide(pending.id, false, '需议价')
    await expect(service.execute(pending.id)).rejects.toThrow()
    await expect(service.propose(await service.evaluate({ ...first, cost: 1641 }))).rejects.toThrow()
  })
})

