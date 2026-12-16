import { useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { FileUp, UsersRound } from 'lucide-react'
import { ArrowRight, BookOpen, ChartNoAxesCombined, Check, ChevronDown, CircleCheck, Database, Fingerprint, Github, History, LoaderCircle, Play, RotateCcw, ScanSearch, ShieldCheck, SlidersHorizontal, Store, Workflow } from 'lucide-react'
import type { Metrics } from '../types'
import { Evidence, Dialog, History as Trace, Intro, sourceUrl } from './Details'
import { Ledger, Products } from './Ledger'
import { Supply } from './Supply'
import { SelectionDesk } from './SelectionDesk'
import { areas, Roles, roles, type Area } from './Roles'
import { forecast, money, stores, targetRow, type Decision, type Investigation, type Receipt, type Workbench } from './model'
import './showcase.css'
import './selection.css'

function transition(update: () => void) {
  if (document.startViewTransition && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    const animation = document.startViewTransition(() => flushSync(update))
    animation.ready.catch(error => {
      if (error.name !== 'AbortError') console.error(error)
    })
  } else update()
}

const guide = [
  { name: '核对利润变化', text: '拆解销售、广告和履约等 8 项收支', icon: ScanSearch },
  { name: '定位异常商品', text: '从店铺账本追到具体 SKU', icon: Database },
  { name: '测算预算方案', text: '调整预算，测试少卖几件会亏', icon: SlidersHorizontal },
  { name: '人工审批与回放', text: '检查执行回执，验证重复操作', icon: ShieldCheck },
]

export function Showcase({ bench }: { bench: Workbench }) {
  const [area, setArea] = useState<Area>(areas.find(key => location.hash === '#' + key) ?? 'selection')
  const supply = area === 'supply'
  const selection = area === 'selection'
  const [origin, setOrigin] = useState('巴西市场 · 3C 配件 · 合成数据')
  const [selectionVersion, setSelectionVersion] = useState(0)
  const [store, setStore] = useState('')
  const [report, setReport] = useState<Metrics>()
  const [job, setJob] = useState<Investigation>()
  const [decision, setDecision] = useState<Decision>()
  const [receipt, setReceipt] = useState<Receipt>()
  const [stage, setStage] = useState<'start' | 'findings' | 'simulate' | 'review' | 'end'>('start')
  const [input, setInput] = useState({ adjustment_pct: 15, lost_units: 10 })
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [popup, setPopup] = useState('')
  const [version, setVersion] = useState(0)
  const panel = useRef<HTMLElement>(null)
  const scenario = decision?.scenario ?? (job && forecast(job, input))
  const target = job && targetRow(job)
  const blocked = scenario && scenario.profit_delta <= 0
  const working = Boolean(busy)
  function switchCase(value: Area) {
    if (working) return
    transition(() => {
      setArea(value)
      setPopup('')
      if (location.protocol !== 'about:') {
        try { window.history.replaceState(null, '', '#' + value) } catch { /* Sandboxed previews can disallow URL edits. */ }
      }
      window.scrollTo(0, 0)
    })
  }
  useEffect(() => {
    let active = true
    bench.load(store).then(result => {
      if (active) setReport(result)
    }).catch(reason => { if (active) setError(reason.message) })
    return () => { active = false }
  }, [store, version, bench])
  useEffect(() => {
    if (stage !== 'start' && matchMedia('(max-width: 860px)').matches) {
      panel.current?.scrollIntoView({ block: 'start', behavior: 'instant' })
    }
  }, [stage])

  function reset(nextStore = store, all = false) {
    transition(() => {
      if (all) {
        bench.reset?.()
        bench.trials.reset?.()
        setSelectionVersion(value => value + 1)
        setOrigin('巴西市场 · 3C 配件 · 合成数据')
      }
      setStore(nextStore)
      setReport(undefined)
      setVersion(value => value + 1)
      setJob(undefined)
      setDecision(undefined)
      setReceipt(undefined)
      setStage('start')
      setInput({ adjustment_pct: 15, lost_units: 10 })
      setReason('')
      setError('')
      setPopup('')
      window.scrollTo(0, 0)
    })
  }

  async function run(label: string, task: () => Promise<() => void>) {
    setBusy(label)
    setError('')
    try {
      const commit = await task()
      transition(() => { commit(); setBusy('') })
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '请求失败，请重试')
      setBusy('')
    }
  }

  function investigate() {
    void run(bench.live ? '正在查询账本和运营规则' : '正在读取调查快照', async () => {
      const result = await bench.investigate(store)
      return () => {
        setJob(result)
        setReport(result.metrics)
        setInput({ adjustment_pct: 15, lost_units: Math.min(10, targetRow(result).current.units) })
        setStage('findings')
      }
    })
  }

  function decide(approve: boolean) {
    void run('正在复核情景与证据', async () => {
      const result = await bench.decide(job!, approve, reason.trim(), input)
      return () => { setDecision(result); setStage('end') }
    })
  }

  function execute() {
    void run('正在核对模拟回执', async () => {
      const result = await bench.execute(job!)
      return () => setReceipt(result)
    })
  }

  function go(next: typeof stage) {
    transition(() => { setStage(next); setError('') })
  }

  const show = (name: string) => transition(() => setPopup(name))
  const title = popup === 'roles' ? '岗位与技能' : popup === 'intro' ? '关于这个项目' : popup === 'trace' ? '调查轨迹与记录' :
    popup === 'reset' ? '重新开始体验？' : popup === 'bridge' ? '利润变动明细' : '商品收支明细'

  return <>
    <header className="mast"><div className="wrap row">
      <div className="brand"><i><ChartNoAxesCombined size={23} strokeWidth={2.5} /></i>ProfitOps <em>AI</em></div>
      <nav>
        {bench.live && <a href="./" className="full">完整工作台</a>}
        <button disabled={working} onClick={() => show('roles')}><UsersRound size={16} />岗位与技能</button>
        <button className="introButton" aria-label="项目说明" onClick={() => show('intro')}><BookOpen size={16} /><span>项目说明</span></button>
        <a href={sourceUrl} target="_blank" rel="noreferrer" aria-label="GitHub 源码"><Github size={17} /><span>源码</span></a>
        <button className="restart" aria-label="重新体验" disabled={working} onClick={() => show('reset')}><RotateCcw size={15} />重新体验</button>
      </nav>
    </div></header>
    <main className="wrap">
      <div className={'title' + (selection ? ' selectionTitle' : '')}>
        <div>
          <div className="eyebrow"><span className="dot" />{bench.live ? '本机 API' : '离线演示'}<i />{roles[area].name}</div>
          <h1>{selection ? '首批试采，哪款新品值得投？' : supply ? '预算有限，哪些商品要先补货？' : report && !report.anomaly ? '本期销售与利润表现' : '销售额涨了，利润为什么下滑？'}</h1>
          <p>{selection ? origin : (report ? report.period.start_date + ' 至 ' + report.period.end_date + ' · 对比前 30 天' : '读取经营账本中') + ' · 合成数据'} · USD</p>
        </div>
        {selection ? <button className="secondary importButton" disabled={working || !report} onClick={() => show('import')}><FileUp size={17} />导入报表</button> :
        <label className="store"><Store size={17} /><select value={store} aria-label="选择店铺" disabled={working || !!job} title={job ? '重新体验可切换店铺' : '选择店铺'} onChange={event => reset(event.target.value)}>
          {stores.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select><ChevronDown size={15} /></label>}
      </div>
      <div className="caseTabs" role="group" aria-label="选择经营案例">
        {areas.map(value => {
          const Icon = roles[value].icon
          return <button key={value} disabled={working} aria-pressed={area === value} onClick={() => switchCase(value)}><Icon size={16} />{roles[value].area}</button>
        })}
      </div>
      <div hidden={!selection || !report}>
        <SelectionDesk key={selectionVersion} bench={bench} pending={setBusy} importing={popup === 'import'}
          close={() => setPopup('')} origin={setOrigin} transition={transition} />
      </div>
      {report ? selection ? null : supply ? <Supply bench={bench} store={store} pending={setBusy} /> : <>
        <div className="workspace">
          <Ledger key={store} report={report} evidence={() => show('bridge')} />
          <article className="card assistant" ref={panel}>
            <div className="row agentHead"><h2><i><Workflow size={19} /></i>经营决策 Agent</h2>
              {job ? <button className="textAction" onClick={() => show('trace')}><History size={15} />查看轨迹</button> : <small>约 90 秒</small>}
            </div>
            {stage === 'start' && <>
              <div className="steps">{guide.map(({ name, text, icon: Icon }) => <div key={name}>
                <i><Icon size={18} /></i><div><strong>{name}</strong><small>{text}</small></div>
              </div>)}</div>
              <button className="primary" onClick={investigate} disabled={working}>
                {working ? <><LoaderCircle className="spin" size={18} />{busy}</> : <><Play size={16} fill="currentColor" />开始调查<ArrowRight size={17} /></>}
              </button>
              <small className="note">{bench.live ? '调用本机分析服务 · 仅模拟执行' : '无需登录 · 本地模拟 · 刷新可重置'}</small>
            </>}
            {stage === 'findings' && job && target && <>
              <div className="story">
                <small>01 / 调查结果 · {job.engine === 'llm_success' ? '模型解释已校验' : '规则分析'}</small>
                <h2>广告是最大的新增开支</h2>
                <p>销售额增加 <b>{money(report.changes.sales.absolute)}</b>，其中 <b>{money(report.changes.ad_spend.absolute)}</b> 被新增广告费抵消。再扣除采购、履约等成本变化，净利润减少 <b>{money(-report.changes.net_profit.absolute)}</b>。</p>
                <button className="fact" onClick={() => show(job.sku)}><span>{target.name}<small>广告增支最多 · {target.sku}</small></span><b>{money(target.ad_spend_delta, true)}</b><ArrowRight size={16} /></button>
                <p>广告账单能解释利润变化。缩减投放会损失多少销量，还需要做情景测算。</p>
              </div>
              <button className="primary" onClick={() => go('simulate')}>测算预算方案 <ArrowRight size={17} /></button>
            </>}
            {stage === 'simulate' && scenario && target && <>
              <div className="story sliders">
                <small>02 / 压力测试 · {target.name}</small>
                <label>广告日预算下调 <b>{input.adjustment_pct}%</b>
                  <input aria-label="广告日预算下调" type="range" min={1} max={15} value={input.adjustment_pct}
                    onChange={event => setInput({ ...input, adjustment_pct: +event.target.value })} />
                </label>
                <label>预计 30 天少卖 <b>{input.lost_units} 件</b>
                  <input aria-label="预计少卖件数" type="range" min={0} max={target.current.units} value={input.lost_units}
                    onChange={event => setInput({ ...input, lost_units: +event.target.value })} />
                </label>
                <div className={'result ' + (blocked ? 'warning' : '')} aria-live="polite">
                  <div className="row">预计利润变化 <strong>{money(scenario.profit_delta, true)}</strong></div>
                  <small>节省 {money(scenario.saving)} − 损失贡献 {money(scenario.lost_contribution)}</small>
                  <small>{blocked ? '利润未改善，无法批准' : '最多少卖 ' + scenario.break_even_units + ' 件可保持利润不降'}</small>
                </div>
                <details><summary>查看计算假设</summary><p>广告预算 SOP 限制单次下调不超过 15%。日预算按当期广告费日均值向上取整到美分，按降幅缩减后也向上取整。假设预算用尽，少卖损失按（净利润 + 广告费）÷ 销量 × 少卖件数向上取整到美分。假设商品结构、单位成本和售价不变。</p></details>
              </div>
              <div className="actions"><button className="secondary" onClick={() => go('findings')}>返回</button>
                <button className="primary" onClick={() => go('review')}>进入人工复核 <ArrowRight size={17} /></button></div>
            </>}
            {stage === 'review' && scenario && job && <div className="story review">
              <small>03 / 人工复核 · 审批负责人</small>
              <h2>{job.sku}</h2>
              <p>参考日预算　{money(scenario.baseline_daily_budget)} → <b>{money(scenario.proposed_daily_budget)}</b><br />
                少卖 {input.lost_units} 件时，利润变化 <b>{money(scenario.profit_delta, true)}</b></p>
              {blocked && <p className="bad">预计利润未改善。可尝试批准，验证{bench.live ? '后端' : '模拟规则'}拦截。</p>}
              <label>复核意见<textarea maxLength={500} placeholder="写下批准或驳回的理由，至少 2 个字" value={reason} onChange={event => setReason(event.target.value)} /></label>
              <button className="textAction" onClick={() => setReason(blocked ? '销量损失超过预算节省，建议保留投放' : '已核对广告账单和销量假设，仅限模拟')}>填入示例意见</button>
              <div className="actions"><button className="secondary" onClick={() => decide(false)} disabled={working || reason.trim().length < 2}>驳回</button>
                <button className="primary" onClick={() => decide(true)} disabled={working || reason.trim().length < 2}>批准方案 <Check size={17} /></button></div>
              <button className="textAction" disabled={working} onClick={() => go('simulate')}>返回调整方案</button>
            </div>}
            {stage === 'end' && decision && <div className="story finish">
              <CircleCheck size={34} />
              <h2>{receipt ? receipt.replayed ? '已复用原回执' : '模拟执行完成' : decision.approved ? '已批准，等待执行' : '已驳回，未执行'}</h2>
              <p>{decision.reason}</p>
              {decision.approved && scenario && <div className="result">
                <small>参考日预算 · USD</small>
                <strong>{money(receipt?.before ?? scenario.baseline_daily_budget)} → {money(receipt?.after ?? scenario.proposed_daily_budget)}</strong>
                {receipt && <><small>外部调用 {receipt.external} 次 · {receipt.replayed ? '未新增执行记录' : '仅写入模拟回执'}</small><small className="mono">{receipt.id}</small></>}
              </div>}
              {decision.approved && <button className="primary" disabled={working} onClick={execute}>{receipt ? '重复执行，核对回执' : '模拟执行'}<ArrowRight size={16} /></button>}
              <button className="secondary" onClick={() => show('trace')}><Fingerprint size={17} />查看及导出记录</button>
              <button className="textAction" disabled={working} onClick={() => reset()}>再试一次</button>
            </div>}
            {working && stage !== 'start' && <small role="status">{busy}</small>}
            {error && <p className="error" role="alert">{error}</p>}
          </article>
        </div>
        <Products report={report} select={show} />
      </> : error ? <div className="card loading"><p role="alert">{error}</p><button className="secondary" onClick={() => reset()}>重新连接</button></div>
        : <div className="card loading"><LoaderCircle className="spin" />正在加载合成账本</div>}
      <footer>ProfitOps AI · 梁钊 <span>{bench.live ? '本地工作台 · ' : '离线交互版 · '}投放与采购均为模拟</span></footer>
    </main>
    {popup && popup !== 'import' && <Dialog close={() => show('')} title={title}>
      {popup === 'roles' ? <Roles current={area} enter={switchCase} /> : popup === 'intro' ? <Intro live={bench.live} /> : popup === 'trace' && job ? <Trace bench={bench} job={job} decision={decision} receipt={receipt} /> :
        popup === 'reset' ? <><p>恢复合成样例，清空本页导入、调价和各场景的操作进度。{bench.live && '本机演示库已有提案、回执和审计记录仍会保留。'}</p>
          <button className="primary" onClick={() => reset('', true)}>确认重新体验</button></> :
          report && <Evidence report={report} sku={popup} />}
    </Dialog>}
  </>
}
