import { useState } from 'react'
import { ArrowRight, ChartSpline, PackageCheck, ScanSearch, ShieldCheck, Wrench } from 'lucide-react'

export const roles = {
  selection: {
    area: '新品选品', name: '选品分析师', icon: ScanSearch,
    job: '从候选报表中找到值得小批试销的商品，解释定价空间与供应风险。',
    steps: ['核对币种、商品编码与两期销量，补充竞品和搜索热度', '拆分单件成本，对贡献、需求、趋势、竞争、供应五项打分', '改变报价测试利润边界，提交达标商品给审批负责人'],
    tools: 'CSV / Excel 解析、选品评分、试采提案、决策报告',
    limit: '可以计算和提案，不能批准自己的提案或发起真实采购。',
    check: '将 GAN-65 的采购价从 $16.40 调到 $16.41，贡献率低于 15% 时应停止提案。',
  },
  profit: {
    area: '利润调查', name: '经营分析师', icon: ChartSpline,
    job: '找出销售增长时利润下滑的原因，提供能逐项对账的预算建议。',
    steps: ['按店铺比较相邻两期的八项收支', '追到广告增支最多的商品，核对账本和运营规则', '测算降预算可能损失的销量，导出复核记录'],
    tools: '利润变动明细、商品账本、运营知识检索、广告预算测算',
    limit: '可解释账面变化，不能断定因果。预计利润未改善时禁止批准。',
    check: '拉高预计少卖件数，批准应被拦截。降低损失再批准，重试应复用回执。',
  },
  supply: {
    area: '限额补货', name: '采购助理', icon: PackageCheck,
    job: '在预算限制下比较在售商品的缺货风险，准备可核验的补货草稿。',
    steps: ['核对库存、在途、交期和报价', '选择预算，检查缺货风险和分配结果', '提交提案，请审批负责人确认并按编号回读草稿'],
    tools: '库存明细、限额分配、补货提案、采购草稿回读',
    limit: '仅生成待审提案，审批后只写入模拟记录。响应丢失先回读。',
    check: '在全部店铺选择 $750 预算，应分配 $672。模拟响应丢失并重试，只能有一张草稿。',
  },
}
export type Area = keyof typeof roles
export const areas = Object.keys(roles) as Area[]

export function Roles({ current, enter }: { current: Area; enter: (area: Area) => void }) {
  const [selected, setSelected] = useState(current)
  const role = roles[selected]
  return <div className="jobGuide">
    <p>每个岗位对应一套业务流程。演示者可依次体验分析员提交与负责人复核。</p>
    <div className="choices">{areas.map(area =>
      <button key={area} aria-pressed={area === selected} onClick={() => setSelected(area)}>{roles[area].name}</button>)}</div>
    <div className="roleSheet" key={selected}>
      <p>{role.job}</p>
      <h3>工作步骤 · SOP</h3>
      <ol>{role.steps.map(step => <li key={step}>{step}</li>)}</ol>
      <h3><Wrench size={16} />可用工具</h3><p>{role.tools}</p>
      <h3><ShieldCheck size={16} />权限边界</h3><p>{role.limit}</p>
      <div className="result"><b>验收用例</b><p>{role.check}</p></div>
      <button className="primary" onClick={() => enter(selected)}>进入{role.area}<ArrowRight size={16} /></button>
    </div>
  </div>
}
