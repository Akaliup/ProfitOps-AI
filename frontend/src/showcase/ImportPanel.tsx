import { useState } from 'react'
import { ArrowRight, CheckCircle2, Download, FileSpreadsheet, Upload } from 'lucide-react'
import type { Candidate } from '../types'
import { Dialog } from './Details'
import { formats, headings, parseCsv, preview, readRows, template, type Format, type Preview } from './importCandidates'
import { money } from './model'

export function download(name: string, body: string, type: string) {
  const url = URL.createObjectURL(new Blob([body], { type }))
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}

const guidance: Record<Format, string> = {
  catalog: '替换整张候选表，清除当前调价。每行一种币种，汇率填 1 单位原币可兑换的美元数。佣金率 12% 填 12，热度用 | 分隔。',
  fastmoss: '按 SKU 更新近 30 天和前 30 天销量，覆盖已有的销量数据。请使用相邻且等长的销售周期。',
  shopee: '按 SKU 更新竞品中位价和卖家数。汇率由你提供，样例中 145 BRL × 0.2 折合 29 USD。',
  orders: '按订单号和 SKU 去重，以表内最新日期为截止日，只统计两个 30 天窗口内的已完成订单，覆盖对应 SKU 的销量。请提供完整 60 天数据。',
  trends: '按日期排序，更新所选商品的搜索热度。支持日期和单一关键词两列，需 4 至 52 期，热度为 0 至 100 的整数。',
}

interface Props {
  items: Candidate[]
  active: Candidate
  live: boolean
  close: () => void
  apply: (data: Preview, format: Format, example: boolean) => void
}

export function ImportPanel({ items, active, live, close, apply }: Props) {
  const [format, setFormat] = useState<Format>('catalog')
  const [data, setData] = useState<Preview>()
  const [issue, setIssue] = useState('')
  const [source, setSource] = useState('')
  const [example, setExample] = useState(false)
  const [reading, setReading] = useState(false)
  function clear() { setData(undefined); setIssue(''); setSource('') }
  async function read(file?: File) {
    clear()
    setReading(true)
    setExample(!file)
    setSource(file?.name ?? '内置合成样例')
    try {
      const rows = file ? await readRows(file) : parseCsv(template(format, active))
      setData(preview(rows, format, items, active.sku))
    } catch (error) {
      setIssue(error instanceof Error ? error.message : '解析失败，请使用模板重新导入')
    } finally { setReading(false) }
  }
  return <Dialog title="导入选品报表" close={close}>
    <div className="importBox">
      <p>使用导出表或下方样例试算，无需登录平台。仅支持模板及已知别名，未连接平台 API。</p>
      <div className="formatTabs" role="group" aria-label="报表类型">
        {(Object.keys(formats) as Format[]).map(key =>
          <button key={key} disabled={reading} aria-pressed={format === key} onClick={() => { clear(); setFormat(key) }}>{formats[key]}</button>)}
      </div>
      <div key={format} className="formatInfo">
        <p>{format === 'trends' && <b>{active.sku} · </b>}{guidance[format]}</p>
        <small>{headings(format).join(' / ')}</small>
      </div>
      <label className="fileWell">
        <FileSpreadsheet size={24} />
        <strong>{reading ? '正在读取' : source || '选择或拖入报表'}</strong>
        <small>UTF-8 CSV 或 XLSX 首张表 · 2 MB 内 · 最多 1,000 行</small>
        <input type="file" aria-label="选择报表文件" accept=".csv,.xlsx" disabled={reading}
          onChange={event => {
            const file = event.currentTarget.files?.[0]
            event.currentTarget.value = ''
            if (file) void read(file)
          }} />
      </label>
      <div className="fileTools">
        <button className="textAction" disabled={reading} onClick={() => void read()}><Upload size={15} />试用样例</button>
        <button className="textAction" onClick={() => download('profitops-' + format + '.csv', template(format, active), 'text/csv;charset=utf-8')}><Download size={15} />下载 CSV 模板</button>
      </div>
      {issue && <p className="error" role="alert">{issue}。本次未导入，请修正后重选文件。</p>}
      {data && <div className="importPreview">
        <strong><CheckCircle2 size={17} />{format === 'catalog' ? '将替换为' : '将更新'} {data.updates.length} 款商品 · 跳过 {data.duplicates} 条重复记录</strong>
        {data.note && <small>{data.note}</small>}
        <div className="updateList">{data.updates.map(item => <div key={item.sku}>
          <b>{item.sku}</b><span>{format === 'orders' || format === 'fastmoss' ? '销量 ' + item.previous + ' → ' + item.units :
            format === 'trends' ? '热度 ' + item.trend.join(' → ') :
            format === 'shopee' ? '竞品 ' + money(item.rival_price) + ' · ' + item.sellers + ' 家' :
            '售价 ' + money(item.price) + ' · 采购 ' + money(item.cost)}</span>
        </div>)}</div>
        <details><summary>字段映射 · {data.mappings.length} 列</summary>{data.mappings.map(value => <small key={value}>{value}</small>)}</details>
        <button className="primary" onClick={() => apply(data, format, example)}>确认导入 <ArrowRight size={16} /></button>
      </div>}
      <small>原始文件仅在浏览器内解析。{live ? '提交复核时仅发送所选商品的标准化数据到本机演示库。' : '刷新页面会清空导入数据。'}请勿上传个人信息或商业机密。</small>
    </div>
  </Dialog>
}
