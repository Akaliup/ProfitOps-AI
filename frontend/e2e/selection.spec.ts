import { expect, test } from '@playwright/test'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { strToU8, zipSync } from 'fflate'

const archive = resolve('../data/showcase/index.html')
function excelSales() {
  const strings = ['Seller SKU', '30d sales', 'previous', 'GAN-65']
  const schema = 'http://schemas.openxmlformats.org'
  const main = schema + '/spreadsheetml/2006/main'
  const rel = schema + '/officeDocument/2006/relationships'
  return Buffer.from(zipSync({
    '[Content_Types].xml': strToU8('<Types xmlns="' + schema + '/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>'),
    '_rels/.rels': strToU8('<Relationships xmlns="' + schema + '/package/2006/relationships"><Relationship Id="rId1" Type="' + rel + '/officeDocument" Target="xl/workbook.xml"/></Relationships>'),
    'xl/workbook.xml': strToU8('<workbook xmlns="' + main + '" xmlns:r="' + rel + '"><sheets><sheet name="Sales" sheetId="1" r:id="rId1"/></sheets></workbook>'),
    'xl/_rels/workbook.xml.rels': strToU8('<Relationships xmlns="' + schema + '/package/2006/relationships"><Relationship Id="rId1" Type="' + rel + '/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="' + rel + '/sharedStrings" Target="sharedStrings.xml"/></Relationships>'),
    'xl/sharedStrings.xml': strToU8('<sst xmlns="' + main + '" count="4" uniqueCount="4">' + strings.map(s => '<si><t>' + s + '</t></si>').join('') + '</sst>'),
    'xl/worksheets/sheet1.xml': strToU8('<worksheet xmlns="' + main + '"><dimension ref="A1:C2"/><sheetData>' +
      '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c></row>' +
      '<row r="2"><c r="A2" t="s"><v>3</v></c><c r="B2"><v>1920</v></c><c r="C2"><v>1220</v></c></row></sheetData></worksheet>'),
  }))
}

for (const offline of [false, true]) {
  test(offline ? 'offline selection on mobile' : 'local selection with API review', async ({ page }, testInfo) => {
    test.skip(offline && !existsSync(archive), 'Build the standalone page with scripts/package_showcase.py first')
    test.setTimeout(75000)
    const errors: string[] = []
    const calls: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    page.on('request', request => {
      if (offline && /^https?:/.test(request.url())) errors.push(request.url())
      if (request.url().includes('/api/demo/selection')) calls.push(request.url().split('/').pop()!)
    })
    if (offline) await page.setViewportSize({ width: 390, height: 844 })
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const capture = async (name: string) => {
      await page.screenshot({ path: testInfo.outputPath(name + '.png'), fullPage: true, animations: 'disabled' })
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    }
    const cost = page.getByLabel('采购价', { exact: true })
    const rows = page.locator('button.rankRow')
    await page.goto(offline ? pathToFileURL(archive).href : '/showcase.html')
    await expect(button('新品选品')).toHaveAttribute('aria-pressed', 'true')
    await expect(rows.first()).toContainText('GAN-65')
    await expect(page.locator('.scoreBadge b')).toHaveText('97')
    await expect(page.locator('.economics')).toContainText('$9.90')
    await expect(page.locator('.insight')).toContainText('预计贡献 $495')
    await capture('selection')
    await button('试算 16.41 美元').click()
    await expect(button('未通过试采门槛')).toBeDisabled()
    await button('试算 16.40 美元').click()
    await expect(button('提交试采复核')).toBeEnabled()
    await button('恢复报价').click()
    await page.getByLabel('筛选品类').selectOption('充电设备')
    await expect(rows).toHaveCount(2)
    await rows.last().click()
    await expect(page.locator('.blockList')).toContainText('交期超过 30 天')
    await rows.first().click()
    await page.getByLabel('筛选品类').selectOption('')
    await cost.fill('0')
    await expect(page.getByRole('alert')).toContainText('请输入')
    await expect(button('提交试采复核')).toBeDisabled()
    await cost.fill('16.40')
    await expect(page.locator('.economics')).toContainText('15%')
    await expect(button('提交试采复核')).toBeEnabled()
    await cost.fill('16.41')
    await expect(page.locator('.blockList')).toContainText('单件贡献率低于 15%')
    await expect(rows.first()).toContainText('BUDS-S2')
    await expect(button('未通过试采门槛')).toBeDisabled()
    await capture('blocked')
    await button('利润调查').click()
    await button('新品选品').click()
    await expect(cost).toHaveValue('16.41')
    await button('恢复报价').click()
    await expect(cost).toHaveValue('11.00')
    expect(calls).toEqual([])
    await button('提交试采复核').click()
    await expect(button('批准试采')).toBeDisabled()
    expect(calls).toEqual(offline ? [] : ['evaluate', 'propose'])
    await button('填入示例意见').click()
    await button('批准试采').click()
    await button('生成模拟试采草稿').click()
    await expect(page.locator('.trialReview')).toContainText('草稿回读核对通过')
    const id = await page.locator('.trialReview .mono').innerText()
    expect(id).toMatch(/^TR-/)
    await button('重复提交并核对').click()
    await expect(page.locator('.trialReview')).toContainText('已复用原草稿')
    await expect(page.locator('.trialReview .mono')).toHaveText(id)
    await capture('receipt')
    await page.emulateMedia({ media: 'print' })
    const sheet = page.getByRole('region', { name: '新品试采决策单' })
    await expect(sheet).toBeVisible()
    await expect(page.locator('.selectionGrid')).toBeHidden()
    await expect(sheet).toContainText(id)
    await expect(sheet).toContainText('模拟草稿已回读核对')
    await expect(sheet.locator('tbody tr').last()).toContainText('14.96%')
    await expect(sheet).toContainText('预计贡献 $495')
    await page.pdf({ path: testInfo.outputPath('trial.pdf'), preferCSSPageSize: true, printBackground: true })
    await page.emulateMedia({ media: 'screen' })
    await expect(sheet).toHaveCount(0)
    const saved = page.waitForEvent('download')
    await button('导出决策报告').click()
    const report = JSON.parse(readFileSync(await (await saved).path(), 'utf8'))
    expect(report.review.draft).toMatchObject({ id, quantity: 50, total_cents: 55000, simulation: true })
    expect(report.review.reason).toContain('仅限模拟试采')
    expect(report.estimate.score).toBe(97)
    await button('返回报价试算').click()
    await cost.fill('11.30')
    await button('提交试采复核').click()
    await page.getByLabel('负责人复核意见').fill('等待供应商再次确认')
    await button('驳回试采').click()
    await expect(page.locator('.trialReview')).toContainText('已驳回')
    await expect(button('生成模拟试采草稿')).toHaveCount(0)
    await expect(page.locator('.printTrial')).toContainText('已驳回，未生成草稿')
    await expect(page.locator('.printTrial')).not.toContainText(id)
    await button('岗位与技能').click()
    await button('经营分析师').click()
    await expect(page.getByRole('dialog')).toContainText('广告预算测算')
    await button('采购助理').click()
    await button('进入限额补货').click()
    await expect(page.locator('.stockRow.header')).toBeVisible()
    expect(errors).toEqual([])
  })

  test(offline ? 'offline file imports on mobile' : 'local file imports stay in the browser', async ({ page }, testInfo) => {
    test.skip(offline && !existsSync(archive), 'Build the offline page first')
    const errors: string[] = []
    page.on('pageerror', e => errors.push(e.message))
    page.on('request', req => {
      if ((offline && /^https?:/.test(req.url())) || req.method() === 'POST') errors.push(req.url())
    })
    if (offline) await page.setViewportSize({ width: 390, height: 844 })
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    await page.goto(offline ? pathToFileURL(archive).href : '/showcase.html')
    await button('导入报表').click()
    const file = page.getByLabel('选择报表文件')
    await file.setInputFiles({ name: 'wrong.csv', mimeType: 'text/csv', buffer: Buffer.from('SKU,商品名称\nBAD,缺失价格\n') })
    await expect(page.getByRole('alert')).toContainText('缺少列')
    await expect(button('确认导入')).toHaveCount(0)
    await button('FastMoss').click()
    await file.setInputFiles({ name: 'sales.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: excelSales() })
    await expect(page.getByRole('dialog')).toContainText('1220 → 1920')
    await button('确认导入').click()
    await expect(page.locator('.marketStats')).toContainText('1,920 件')
    await button('导入报表').click()
    await button('Shopee 商品').click()
    await file.setInputFiles({ name: 'br.csv', mimeType: 'text/csv', buffer: Buffer.from('商品编码,Median Price,Seller Count,currency,usd_rate\nGAN-65,145,28,BRL,0.2\nGAN-65,145,28,BRL,0.2') })
    await expect(page.getByRole('dialog')).toContainText('跳过 1 条重复记录')
    await expect(page.getByRole('dialog')).toContainText('竞品 $29')
    await page.getByText('字段映射', { exact: false }).click()
    await page.screenshot({ path: testInfo.outputPath('import.png'), fullPage: true, animations: 'disabled' })
    expect(await page.getByRole('dialog').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
    await button('确认导入').click()
    await expect(page.locator('.marketStats')).toContainText('$29')
    for (const [format, expected] of [['Google Trends', '热度 36'], ['Shopee 订单', '销量 2 → 5'], ['候选商品表', '将替换为 5 款商品']]) {
      await button('导入报表').click()
      await button(format).click()
      await button('试用样例').click()
      await expect(page.getByRole('dialog')).toContainText(expected)
      await button('确认导入').click()
      await expect(page.getByRole('dialog')).toHaveCount(0)
    }
    await expect(page.locator('.scoreBadge b')).toHaveText('97')
    expect(errors).toEqual([])
  })
}
