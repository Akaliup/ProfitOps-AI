import Papa from 'papaparse'
import { readSheet } from 'read-excel-file/universal-single-thread'
import type { Candidate } from '../types'
import { sampleItems } from './selection'

export const formats = {
  catalog: '候选商品表',
  fastmoss: 'FastMoss',
  shopee: 'Shopee 商品',
  orders: 'Shopee 订单',
  trends: 'Google Trends',
}
export type Format = keyof typeof formats

const labels = {
  sku: ['SKU', '商品编码', '商家编码', 'Seller SKU', '商品货号', 'SKU Reference No.', '商品 SKU'],
  name: ['商品名称', '商品名', '产品名称', 'Product Name', 'name'],
  category: ['品类', '类目', 'category'],
  supplier: ['供应商', 'supplier'],
  price: ['售价', '销售单价', 'price'],
  cost: ['采购价', '采购单价', 'cost'],
  freight: ['单件物流', '物流费', 'freight'],
  ads: ['单件广告', '广告费', 'ads'],
  fee: ['佣金率%', '平台佣金率', 'fee_pct'],
  units: ['近30天销量', '近30日销量', '30天销量', '30d sales', 'units'],
  previous: ['前30天销量', '上期销量', 'previous'],
  trend: ['搜索热度序列', '趋势', 'trend'],
  rival_price: ['竞品中位价', '竞品价格中位数', 'rival_price', 'Median Price'],
  sellers: ['卖家数', '竞品卖家数', 'sellers', 'Seller Count'],
  lead_days: ['交期天数', '交期', 'lead_days'],
  moq: ['起订量', 'MOQ'],
  quality: ['抽检合格率%', '合格率', 'quality'],
  currency: ['币种', '货币', 'currency'],
  rate: ['兑美元汇率', 'USD汇率', 'usd_rate'],
  date: ['日期', '周', '星期', '周次', 'Day', 'Week', 'date', '订单日期', 'Order Creation Date'],
  order: ['订单号', 'Order ID', '订单编号'],
  quantity: ['数量', 'Quantity', '购买数量'],
  status: ['订单状态', 'Order Status', '状态'],
  index: ['搜索热度', '指数', 'interest', 'index'],
}
type Field = keyof typeof labels
const required: Record<Format, Field[]> = {
  catalog: ['sku', 'name', 'category', 'supplier', 'price', 'cost', 'freight', 'ads', 'fee', 'units', 'previous',
    'trend', 'rival_price', 'sellers', 'lead_days', 'moq', 'quality', 'currency'],
  fastmoss: ['sku', 'units', 'previous'],
  shopee: ['sku', 'rival_price', 'sellers', 'currency'],
  orders: ['order', 'sku', 'date', 'quantity', 'status'],
  trends: ['date', 'index'],
}
export function headings(format: Format) {
  const fields = [...required[format]]
  if (fields.includes('currency')) fields.push('rate')
  return fields.map(field => labels[field][0])
}

export function template(format: Format, active: Candidate): string {
  const examples = {
    catalog: sampleItems.map(item => [item.sku, item.name, item.category, item.supplier, item.price / 100,
      item.cost / 100, item.freight / 100, item.ads / 100, item.fee_bps / 100, item.units, item.previous,
      item.trend.join('|'), item.rival_price / 100, item.sellers, item.lead_days, item.moq, item.quality, 'USD', 1]),
    fastmoss: [[active.sku, 1350, 1150]],
    shopee: [[active.sku, 145, 28, 'BRL', 0.2]],
    orders: [
      ['BR-001', active.sku, '2026-09-04', 2, '已完成'],
      ['BR-002', active.sku, '2026-10-12', 3, 'Completed'],
      ['BR-003', active.sku, '2026-10-18', 1, '已取消'],
      ['BR-004', active.sku, '2026-10-30', 2, '已完成'],
    ],
    trends: [36, 44, 48, 51, 64, 58, 63, 72].map((value, position) =>
      [new Date(Date.UTC(2026, 8, 1 + position * 7)).toISOString().slice(0, 10), value]),
  }
  return '\ufeff' + Papa.unparse([headings(format), ...examples[format]], { escapeFormulae: true })
}

export function parseCsv(text: string) {
  const result = Papa.parse<string[]>(text.replace(/^\uFEFF/, ''), {
    skipEmptyLines: false, delimitersToGuess: [',', '\t', ';'],
  })
  const issue = result.errors.find(error => error.code !== 'UndetectableDelimiter')
  if (issue) throw new Error('CSV 引号或分隔符有误，请检查文件')
  return result.data
}

export async function readRows(file: File): Promise<string[][]> {
  if (file.size > 2 * 1024 * 1024) throw new Error('文件超过 2 MB，请先筛选候选商品')
  if (/\.xlsx$/i.test(file.name)) {
    try {
      const rows = await readSheet(await file.arrayBuffer())
      return rows.map(row => row.map(cell => cell instanceof Date ? cell.toISOString().slice(0, 10) : String(cell ?? '')))
    } catch { throw new Error('无法读取 Excel，请使用未加密的 .xlsx 或 UTF-8 CSV') }
  }
  if (!/\.csv$/i.test(file.name)) throw new Error('仅支持 .xlsx 和 .csv 文件')
  return parseCsv(await file.text())
}

const normalize = (value: string) => value.trim().toLowerCase().replace(/\s/g, '')

function columns(header: string[], format: Format) {
  const names = header.map(normalize)
  const mapping = new Map<Field, number>()
  for (const field of [...required[format], 'rate' as const]) {
    const matches = names.flatMap((name, position) => labels[field].some(alias => normalize(alias) === name) ? [position] : [])
    if (matches.length > 1) throw new Error('重复映射列 · ' + labels[field][0])
    if (matches.length) mapping.set(field, matches[0])
  }
  if (format === 'trends' && mapping.has('date') && header.length === 2 && !mapping.has('index')) {
    mapping.set('index', 1 - mapping.get('date')!)
  }
  const missing = required[format].filter(field => !mapping.has(field))
  if (missing.length) throw new Error('缺少列 · ' + missing.map(field => labels[field][0]).join('、'))
  return mapping
}

function integer(value: string, label: string, min: number, max: number) {
  if (!/^\d+$/.test(value) || +value < min || +value > max) throw new Error(label + ' 应为 ' + min + ' 至 ' + max + ' 的整数')
  return +value
}

function decimal(value: string, label: string, digits = 2) {
  if (!new RegExp('^\\d{1,8}(\\.\\d{1,' + digits + '})?$').test(value)) throw new Error(label + ' 应为非负数，最多 ' + digits + ' 位小数')
  const [whole, fraction = ''] = value.split('.')
  return BigInt(whole + fraction.padEnd(digits, '0'))
}

function checkedTrend(values: number[]) {
  if (values.length < 4 || values.length > 52) throw new Error('需要 4 至 52 个按时间排列的搜索热度值')
  return values
}

function replaceSource(sources: string[], prefix: string, value: string) {
  return [...sources.filter(source => !source.startsWith(prefix + ' · ')), prefix + ' · ' + value]
}

export interface Preview {
  items: Candidate[]
  updates: Candidate[]
  mappings: string[]
  duplicates: number
  note?: string
}

function validDate(value: string) {
  const stamp = Date.parse(value)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(stamp) ||
      new Date(stamp).toISOString().slice(0, 10) !== value) throw new Error('日期格式应为 YYYY-MM-DD')
  return stamp
}

export function preview(rows: string[][], format: Format, items: Candidate[], selected: string): Preview {
  if (rows.length > 1000) throw new Error('单次最多读取 1000 行')
  const start = format === 'trends' ? rows.findIndex(row => labels.date.some(name => normalize(name) === normalize(row[0] ?? ''))) : 0
  const header = rows[start]
  if (!header?.length) throw new Error('找不到表头，请检查模板或日期列')
  const mapping = columns(header, format)
  const originals = new Map(items.map(item => [item.sku, item]))
  const changes = new Map<string, Candidate>()
  const seen = new Map<string, string>()
  const points = new Map<string, number>()
  const orders: { sku: string; date: number; count: number }[] = []
  let note: string | undefined
  let duplicates = 0
  for (let position = start + 1; position < rows.length; position++) {
    const cells = rows[position].map(cell => cell.trim())
    if (cells.every(cell => !cell)) continue
    const line = position + 1
    try {
      if (cells.length !== header.length) throw new Error('列数与表头不一致')
      const get = (field: Field) => {
        const value = cells[mapping.get(field)!]
        if (!value || value.length > (field === 'trend' ? 240 : 80) || /[\r\n]/.test(value)) throw new Error(labels[field][0] + ' 为空、过长或含换行')
        return value
      }
      const identity = format === 'orders' ? JSON.stringify([get('order'), get('sku')]) : get(format === 'trends' ? 'date' : 'sku')
      const raw = JSON.stringify(cells)
      if (seen.get(identity) === raw) { duplicates++; continue }
      if (seen.has(identity)) throw new Error(identity + ' 存在冲突记录，请保留一条')
      seen.set(identity, raw)
      if (format === 'trends') {
        validDate(identity)
        points.set(identity, integer(get('index'), '热度', 0, 100))
        continue
      }
      const sku = get('sku')
      if (!/^[a-z0-9][a-z0-9._-]{0,39}$/i.test(sku)) throw new Error('SKU 需为 1 至 40 位字母、数字或 . _ -，首位为字母或数字')
      const original = originals.get(sku)
      if (format !== 'catalog' && !original) throw new Error('候选表中不存在 ' + sku)
      const count = (field: Field, min = 0, max = 100000000) => integer(get(field), labels[field][0], min, max)
      if (format === 'orders') {
        const status = normalize(get('status'))
        const complete = ['completed', '已完成', '完成'].includes(status)
        if (!complete && !['已取消', '已退货', '已退款', 'cancelled', 'canceled', 'returned', 'refunded'].includes(status)) {
          throw new Error('请只保留已完成、已取消、已退货或已退款的订单')
        }
        const date = validDate(get('date').replace(/[ T]\d{2}:\d{2}(:\d{2})?$/, ''))
        const quantity = count('quantity', 1, 100000)
        orders.push({ sku, date, count: complete ? quantity : 0 })
        continue
      }
      if (format === 'fastmoss') {
        changes.set(sku, { ...original!, units: count('units'), previous: count('previous'),
          sources: replaceSource(original!.sources.filter(s => !s.startsWith(formats.orders + ' · ')), formats[format], '第 ' + line + ' 行 · 两期销量') })
        continue
      }
      const currency = get('currency').toUpperCase()
      if (!/^[A-Z]{3}$/.test(currency)) throw new Error('币种需使用三位字母代码')
      const rate = currency === 'USD' && !cells[mapping.get('rate')!] ? '1' : get('rate')
      const multiplier = decimal(rate, '兑美元汇率', 6)
      if (!multiplier || (currency === 'USD' && multiplier !== 1000000n)) throw new Error('汇率必须为正，USD 汇率为 1')
      const cents = (field: Field, min = 0) => {
        const value = Number((decimal(get(field), labels[field][0]) * multiplier + 500000n) / 1000000n)
        if (value < min || value > 10000000) throw new Error(labels[field][0] + ' 换算后金额超出范围')
        return value
      }
      const source = '第 ' + line + ' 行 · ' + currency + ' × ' + rate + ' USD'
      const competition = { rival_price: cents('rival_price', 1), sellers: count('sellers', 1, 1000000) }
      if (format === 'shopee') {
        changes.set(sku, { ...original!, ...competition, sources: replaceSource(original!.sources, formats[format], source) })
        continue
      }
      const fee = Number(decimal(get('fee').replace(/%$/, ''), '佣金率'))
      if (fee > 8000) throw new Error('佣金率不能超过 80%')
      const trend = checkedTrend(get('trend').split('|').map(value => integer(value.trim(), '热度', 0, 100)))
      changes.set(sku, {
        sku, name: get('name'), category: get('category'), supplier: get('supplier'),
        price: cents('price', 1), cost: cents('cost', 1), freight: cents('freight'), ads: cents('ads'), fee_bps: fee,
        units: count('units'), previous: count('previous'), trend, ...competition,
        lead_days: count('lead_days', 1, 365), moq: count('moq', 1, 100000),
        quality: integer(get('quality').replace(/%$/, ''), '合格率', 0, 100), sources: [formats.catalog + ' · ' + source],
      })
    } catch (error) {
      throw new Error('第 ' + line + ' 行 · ' + (error instanceof Error ? error.message : '内容异常'))
    }
  }
  if (format === 'orders' && orders.length) {
    const end = Math.max(...orders.map(row => row.date))
    const cutoff = new Date(end).toISOString().slice(0, 10)
    const totals = new Map<string, { units: number; previous: number }>()
    let ignored = 0
    for (const order of orders) {
      const age = (end - order.date) / 86400000
      if (age >= 60) { ignored++; continue }
      const tally = totals.get(order.sku) ?? { units: 0, previous: 0 }
      if (!order.count) ignored++
      tally[age < 30 ? 'units' : 'previous'] += order.count
      totals.set(order.sku, tally)
    }
    note = '截至 ' + cutoff + ' · 仅计两期已完成订单 · 排除 ' + ignored + ' 行'
    for (const [sku, tally] of totals) {
      const original = originals.get(sku)!
      changes.set(sku, { ...original, ...tally,
        sources: replaceSource(original.sources.filter(s => !s.startsWith(formats.fastmoss + ' · ')), formats.orders, '截至 ' + cutoff + ' · 已完成订单按 SKU 汇总') })
    }
  }
  if (format === 'trends') {
    const original = originals.get(selected)
    if (!original) throw new Error('请先选择商品')
    const dates = [...points.keys()].sort()
    changes.set(selected, { ...original, trend: checkedTrend(dates.map(date => points.get(date)!)),
      sources: replaceSource(original.sources, formats.trends, dates[0] + ' 至 ' + dates[dates.length - 1] + ' · ' + dates.length + ' 期') })
  }
  if (!changes.size || changes.size > 100) throw new Error('请提供 1 至 100 个有效 SKU')
  const updates = [...changes.values()]
  return {
    items: format === 'catalog' ? updates : items.map(item => changes.get(item.sku) ?? item),
    updates, duplicates, note,
    mappings: [...mapping].map(([field, index]) => header[index] + ' → ' + labels[field][0]),
  }
}
