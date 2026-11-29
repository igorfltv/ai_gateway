import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { startGateway } from '../test-support/gateway.mjs'

async function openBrowser(t) {
  const browser = await chromium.launch()
  const page = await browser.newPage()
  page.setDefaultTimeout(5000)
  const pageErrors = []
  page.on('pageerror', (error) => pageErrors.push(error))
  t.after(async () => {
    await browser.close()
    assert.deepEqual(pageErrors, [])
  })
  return page
}

test('an employee can select an installer, approve a device, attach MCP and revoke the device in the browser', { timeout: 30_000 }, async (t) => {
  const { base, begin, exchange, request } = await startGateway(t, { OPENCODE_PLUGIN_SPEC: '@company/opencode-gateway@^1' })
  const page = await openBrowser(t)
  await page.goto(base + '/onboarding?os=windows&client=terminal')
  assert.equal(await page.getByRole('link', { name: 'Скачать установщик' }).getAttribute('href'), '/downloads/install.ps1')
  assert.equal(await page.locator('#setup').textContent(), `.\\install.ps1 -Plugin '@company/opencode-gateway@^1' -GatewayUrl '${base}'`)
  await page.locator('label').filter({ has: page.getByRole('radio', { name: 'macOS / Linux' }) }).click()
  await page.locator('label').filter({ has: page.getByRole('radio', { name: 'OpenCode Desktop' }) }).click()
  assert.equal(await page.getByRole('link', { name: 'Скачать установщик' }).getAttribute('href'), '/downloads/install.sh')
  assert.equal(await page.locator('#setup').textContent(), `sh ./install.sh --desktop '@company/opencode-gateway@^1' '${base}'`)
  const [download] = await Promise.all([
    page.waitForEvent('download'), page.getByRole('link', { name: 'Скачать установщик' }).click(),
  ])
  assert.equal(download.suggestedFilename(), 'install.sh')
  assert.equal(await download.failure(), null)

  const { data: device } = await begin('Browser workstation')
  await page.goto(device.verification_uri_complete)
  await page.getByRole('button', { name: 'Войти как сотрудник' }).click()
  assert.equal(await page.getByLabel('Код устройства').inputValue(), device.user_code)
  assert.equal(new URL(page.url()).hash, '')
  await page.getByRole('button', { name: 'Подтвердить устройство' }).click()
  await page.getByRole('heading', { name: 'Устройство подтверждено' }).waitFor()
  const { data: { access_token: token } } = await exchange(device.device_code)
  assert.match(token, /^gw_/)
  await page.getByRole('main').getByRole('link', { name: 'Мой кабинет' }).click()
  await page.getByRole('rowheader', { name: /Browser workstation/ }).waitFor()

  await page.getByRole('link', { name: /^Интеграции/ }).click()
  await page.getByRole('button', { name: 'Подключить', exact: true }).click()
  await page.getByLabel('Токен доступа').fill('demo-token')
  await page.getByRole('button', { name: 'Сохранить токен' }).click()
  await page.getByText('Подключена', { exact: true }).waitFor()
  assert.deepEqual(Object.keys((await request('/opencode/config', { token })).data.mcp.servers), ['Demo Issues'])

  await page.getByRole('link', { name: /^Устройства/ }).click()
  await page.getByRole('button', { name: 'Отозвать доступ устройства Browser workstation' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Отозвать доступ' }).click()
  await page.getByRole('heading', { name: 'Подключите первое устройство' }).waitFor()
  assert.equal((await request('/opencode/config', { token })).status, 401)
})

test('admin review publishes a confirmed draft and preserves the next draft during a revision conflict', { timeout: 30_000 }, async (t) => {
  const { base, login, request } = await startGateway(t)
  const page = await openBrowser(t)
  await page.goto(base + '/admin')
  await page.getByRole('button', { name: 'Войти как администратор' }).click()
  await page.getByRole('link', { name: 'Конфигурация', exact: true }).click()
  const editor = page.getByRole('textbox', { name: 'Профиль OpenCode · JSONC' })
  const review = page.getByRole('button', { name: 'Проверить изменения' })
  const dialog = page.getByRole('dialog', { name: 'Проверка изменений' })
  const firstDraft = '{"compaction":{"buffer":"30%"}}'
  const session = await login('admin')
  const profile = async () => (await request('/api/admin/profile', { session })).data

  await editor.fill(firstDraft)
  await review.click()
  await dialog.getByText('Конфигурация', { exact: true }).last().click()
  await dialog.getByText(firstDraft, { exact: true }).waitFor()
  await dialog.getByRole('button', { name: 'Вернуться к правкам' }).click()
  await dialog.waitFor({ state: 'detached' })
  assert.equal(await editor.inputValue(), firstDraft)
  assert.equal((await profile()).revision, 1)

  await review.click()
  await dialog.getByRole('button', { name: 'Опубликовать v2' }).click()
  await page.getByText('Профиль v2 опубликован.', { exact: true }).waitFor()
  assert.equal((await profile()).effective.compaction.buffer, '30%')
  assert.equal(new URL(page.url()).hash, '#configuration')

  const staleDraft = '{"compaction":{"buffer":"40%"}}'
  await editor.fill(staleDraft)
  const concurrent = await request('/api/admin/profile', {
    method: 'PUT', session, body: { ...await profile(), jsonc: '{"compaction":{"buffer":"35%"}}' },
  })
  assert.equal(concurrent.status, 200)
  await review.click()
  await dialog.getByRole('button', { name: 'Опубликовать v3' }).click()
  await page.getByRole('alert').filter({ hasText: 'Другой администратор' }).waitFor()
  assert.equal(await editor.inputValue(), staleDraft)
  assert.equal((await profile()).effective.compaction.buffer, '35%')

  const [download] = await Promise.all([
    page.waitForEvent('download'), page.getByRole('link', { name: 'Скачать отправленный черновик' }).click(),
  ])
  assert.equal(download.suggestedFilename(), 'opencode-profile-draft-v2.json')
  const chunks = []
  for await (const chunk of await download.createReadStream()) chunks.push(chunk)
  assert.equal(JSON.parse(Buffer.concat(chunks).toString('utf8')).jsonc, staleDraft)
})
