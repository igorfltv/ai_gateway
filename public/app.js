import { icon } from './icons.js'
import { profileChanges } from './profile-changes.js'

const app = document.querySelector('#app')
const notice = document.querySelector('#notice')
const route = location.pathname
const titles = { '/onboarding': 'Подключение', '/employee': 'Мой кабинет', '/admin': 'Администрирование', '/activate': 'Подтверждение устройства', '/login': 'Вход' }
const text = (value = '') => String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char])
const json = (value) => JSON.stringify(value, null, 2)
const number = (value) => new Intl.NumberFormat('ru').format(value)
const date = (value) => new Intl.DateTimeFormat('ru', { dateStyle: 'medium', timeStyle: 'short' }).format(value * 1000)
let session
let profile
let employee
const setupParams = new URLSearchParams(location.search)
let platform = /Windows/i.test(navigator.userAgent) ? 'windows' : 'unix'
if (['windows', 'unix'].includes(setupParams.get('os'))) platform = setupParams.get('os')
let onboardingClient = setupParams.get('client') === 'terminal' ? 'terminal' : 'desktop'
let noticeTimer
let modelIndex = 0

async function api(path, { method = 'GET', body } = {}) {
  const response = await fetch(path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(session?.csrf ? { 'X-CSRF-Token': session.csrf } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const result = await response.json()
  if (!response.ok) throw Object.assign(new Error(result.error?.message ?? 'Не удалось выполнить действие.'), { status: response.status })
  return result
}

function announce(message, error = false) {
  clearTimeout(noticeTimer)
  notice.dataset.error = String(error)
  notice.textContent = message
  noticeTimer = setTimeout(() => { notice.textContent = '' }, 5500)
}

function confirmAction(invoker, { title, description, content = '', accept, cancel = 'Отмена', danger = false }) {
  const dialog = document.createElement('dialog')
  dialog.className = 'action-dialog'
  dialog.setAttribute('aria-labelledby', 'action-title')
  dialog.setAttribute('aria-describedby', 'action-description')
  dialog.innerHTML = `<header><h1 id="action-title">${text(title)}</h1><p id="action-description">${text(description)}</p></header>${content ? `<div class="dialog-content">${content}</div>` : ''}<form method="dialog"><button class="button secondary" value="cancel" autofocus>${text(cancel)}</button><button class="button ${danger ? 'destructive' : ''}" value="accept">${text(accept)}</button></form>`
  document.body.append(dialog)
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => {
      const approved = dialog.returnValue === 'accept'
      dialog.remove()
      resolve(approved)
    }, { once: true })
    invoker?.focus({ preventScroll: true })
    dialog.showModal()
  })
}
function displayValue(value) {
  if (typeof value === 'boolean') return value ? 'Включён' : 'Выключен'
  if (typeof value === 'number') return number(value)
  return typeof value === 'object' ? json(value) : value
}
function reviewMarkup(groups) {
  return groups.map((group) => `<section class="change-group"><h2>${text(group.title)}</h2><ul>${group.items.map((item) => `<li><div class="change-title"><strong>${text(item.title)}</strong>${item.kind ? `<span>${text(item.kind)}</span>` : ''}</div>
    ${item.fields.map((field) => {
      const old = text(displayValue(field.before))
      const updated = text(displayValue(field.after))
      if (field.multiline || typeof field.after === 'object') return `<details><summary>${text(field.label)}</summary>${field.before !== undefined ? `<h3>Опубликовано</h3><pre>${old}</pre>` : ''}<h3>После публикации</h3><pre>${updated}</pre></details>`
      return `<div class="change-value"><span>${text(field.label)}</span><div>${field.before !== undefined ? `<del><span class="sr-only">Было </span>${old}</del><span aria-hidden="true"> → </span>` : ''}<strong><span class="sr-only">Станет </span>${updated}</strong></div></div>`
    }).join('')}</li>`).join('')}</ul></section>`).join('')
}

const navIcons = { '/employee': 'workspace', '/onboarding': 'guide', '/admin': 'sliders' }
function layout(content) {
  const links = ['/employee', '/onboarding', ...(session.user?.admin ? ['/admin'] : [])]
  const current = titles[route] ?? titles['/onboarding']
  const user = session.user
  const initials = user?.name.trim().split(/\s+/u).slice(0, 2).map((part) => part[0]).join('')
  document.title = `${current} · OpenCode Gateway`
  app.innerHTML = `<div class="shell"><header class="product-bar"><div class="product-bar-inner">
    <a class="brand" href="${user ? '/employee' : '/onboarding'}"><img src="/assets/gateway-mark.svg" width="34" height="34" alt=""><span>OpenCode <b>Gateway</b></span></a>
    <nav class="primary-nav" aria-label="Основные разделы">${links.map((href) => `<a href="${href}" ${href === route ? 'aria-current="page"' : ''}>${icon(navIcons[href])}${titles[href]}</a>`).join('')}</nav>
    <div class="account">${session.demo ? '<span class="environment">Демо</span>' : ''}${user ? `<span class="avatar" aria-hidden="true">${text(initials)}</span><span class="account-name">${text(user.name)}</span><button class="icon-button" type="button" data-action="logout" aria-label="Выйти" title="Выйти">${icon('logout')}</button>` : `<a class="header-login" href="/auth/login?next=${route === '/admin' ? '/admin' : '/employee'}">${icon('login')}Войти</a>`}</div>
    </div></header><main id="content" class="main-wrap" tabindex="-1">${content}</main></div>`
  app.removeAttribute('aria-busy')
}
const sectionTitle = (title, subtitle, action = '') => `<header class="page-heading"><div><h1>${title}</h1>${subtitle ? `<p>${subtitle}</p>` : ''}</div>${action}</header>`
const codeBlock = (id, command) => `<div class="command"><pre id="${id}">${text(command)}</pre><button type="button" class="copy" data-copy="${id}" aria-label="Копировать команду" title="Копировать команду">${icon('copy')}</button></div>`
const tag = (message, active = false) => `<span class="pill ${active ? 'active' : 'quiet'}">${text(message)}</span>`
function timelineStep(title, info, content = '') {
  return `<li class="step"><div class="step-body"><h3>${title}</h3><p>${info}</p>${content}</div></li>`
}
function setupOption(name, value, label, checked, glyph = '') {
  return `<label class="choice"><input type="radio" name="onboarding-${name}" id="onboarding-${value}" value="${value}" ${checked ? 'checked' : ''}><span>${glyph ? icon(glyph) : ''}${label}</span></label>`
}
function renderOnboarding() {
  const desktop = onboardingClient === 'desktop'
  const windows = platform === 'windows'
  const install = windows
    ? `.\\install.ps1${desktop ? ' -Desktop' : ''} -Plugin '${session.plugin}' -GatewayUrl '${session.origin}'`
    : `sh ./install.sh${desktop ? ' --desktop' : ''} '${session.plugin}' '${session.origin}'`
  const hostname = text(new URL(session.origin).hostname)
  const installer = windows ? 'install.ps1' : 'install.sh'
  const os = windows ? 'Windows' : 'macOS / Linux'
  const shell = windows ? 'PowerShell' : 'терминале'
  layout(sectionTitle('Подключение OpenCode', 'Установите клиент на рабочем компьютере и войдите через корпоративный шлюз.', '<a class="text-action" href="/activate">Ввести код устройства ' + icon('arrow') + '</a>') + `
    <div class="guide-layout" id="setup-guide"><section class="panel installer" aria-labelledby="guide-title">
      <div class="panel-heading"><h2 id="guide-title">Установка на компьютер</h2></div>
      <div class="choices"><fieldset><legend>Клиент</legend><div class="options client-options">
        ${setupOption('client', 'desktop', 'OpenCode Desktop', desktop, 'device')}${setupOption('client', 'terminal', 'Терминал', !desktop, 'terminal')}
      </div></fieldset><fieldset><legend>Операционная система</legend><div class="options">
        ${setupOption('platform', 'unix', 'macOS / Linux', !windows)}${setupOption('platform', 'windows', 'Windows', windows)}
      </div></fieldset></div>
      <details class="prerequisites"><summary>Что понадобится для установки</summary><ul><li>Node.js и npm на рабочем компьютере</li>${desktop ? '<li>Установленное приложение OpenCode Desktop</li>' : ''}${session.plugin ? '<li>Доступ к корпоративному npm-реестру Artifactory</li>' : ''}<li>Учётная запись для входа в шлюз</li></ul></details>
      <div class="install-action"><a class="button download" href="/downloads/${installer}" download>${icon('download')}Скачать установщик</a><span>${text(os)} <span aria-hidden="true">·</span> <code>${installer}</code></span></div>
      <div class="run-command"><h3>Запустите скрипт</h3><p>Откройте папку загрузки в ${shell} и выполните команду.</p>${codeBlock('setup', install)}</div>
    </section><aside class="guide-aside"><section class="panel next-steps"><div class="server-cover" aria-hidden="true"></div><div class="panel-heading"><h2>После установки</h2></div><ol class="step-list" role="list">
      ${timelineStep('Подтвердите устройство', desktop ? `В Desktop введите <code>/connect</code> и выберите <strong>${hostname}</strong>. Подтвердите вход в браузере.` : 'Установщик запустит вход. Подтвердите устройство на странице, которая откроется в браузере.')}
      ${timelineStep('Отправьте первый запрос', desktop ? 'Вернитесь в Desktop, выберите корпоративную модель и отправьте ей сообщение.' : 'Откройте папку проекта, запустите OpenCode и выберите модель командой <code>/models</code>.', desktop ? '' : codeBlock('start-opencode', 'opencode'))}
      </ol><div class="endpoint"><span>Корпоративный шлюз</span><code>${text(session.origin)}</code></div></section></aside></div>`)

}

function toolsButton(item, mode) {
  const base = mode === 'admin' ? '/api/admin/integrations' : '/api/integrations'
  return `<button type="button" class="button secondary small" data-tools="${base}/${text(item.id)}/tools" data-tool-mode="${mode}"
    aria-controls="tools-${text(item.id)}" aria-expanded="false" aria-label="Инструменты ${text(item.name)}">Инструменты</button>`
}
function toolsPanel(item) {
  return `<div id="tools-${text(item.id)}" class="tools-panel" hidden></div>`
}
function toolSettingsForm(path, mode, tools) {
  if (!tools.length) return '<p>Сервер не вернул доступных инструментов.</p>'
  const adminMode = mode === 'admin'
  const title = adminMode ? 'Инструменты по умолчанию' : 'Доступные инструменты'
  const listID = `tool-list-${path.split('/').at(-2)}`
  return `<form action="${text(path)}" method="post" data-tool-settings="${mode}">
    <fieldset><legend>${title}</legend>
      <p>${adminMode ? 'Отмеченные инструменты видны всем, кто подключил MCP. Остальные сотрудник может включить для себя.' : 'Инструменты по умолчанию уже включены. Остальные можно включить для себя.'}</p>
      ${tools.length > 8 ? searchField(listID, 'Найти инструмент') : ''}<div id="${text(listID)}" data-filter-list>${tools.map((tool) => `<label class="tool-option" data-search-key="${searchKey(tool.name, tool.description)}">
        <input type="checkbox" name="tool" value="${text(tool.name)}"
          ${(adminMode ? tool.enabledByDefault : tool.enabled) ? 'checked' : ''}
          ${!adminMode && tool.enabledByDefault ? 'disabled' : ''}>
        <span><code>${text(tool.name)}</code>${tool.description ? `<small>${text(tool.description)}</small>` : ''}</span>
        ${!adminMode && tool.enabledByDefault ? tag('По умолчанию', true) : ''}
      </label>`).join('')}${noMatches}</div>
    </fieldset>
    <p class="error-text" role="alert" tabindex="-1"></p>
    ${adminMode || tools.some((tool) => !tool.enabledByDefault) ? '<button type="submit" class="button small">Сохранить настройки</button>' : ''}
  </form>`
}
function searchField(id, label) {
  return `<div class="search-field">${icon('search')}<input type="search" id="search-${id}" data-search="${id}" aria-label="${label}" placeholder="${label}"></div>`
}
const noMatches = '<p class="no-results" role="status" hidden>Совпадений нет. Попробуйте другой запрос.</p>'
const searchKey = (...values) => text(values.filter(Boolean).join(' ').toLocaleLowerCase('ru'))
function filterCatalog(input) {
  const container = document.getElementById(input.dataset.search)
  const query = input.value.trim().toLocaleLowerCase('ru')
  let count = 0
  for (const row of container.querySelectorAll('[data-search-key]')) {
    if (row.closest('[data-filter-list]') !== container) continue
    row.hidden = !row.dataset.searchKey.includes(query)
    if (!row.hidden) count++
  }
  container.querySelector(':scope > .no-results').hidden = !query || count > 0
}
function deviceRows(devices) {
  if (!devices.length) return `<div class="empty-state"><span class="icon-tile">${icon('device')}</span><div><strong>Пока нет подключённых устройств</strong><p>После первого входа в OpenCode устройство появится здесь.</p></div></div>`
  return `<div class="table-wrap" role="region" aria-labelledby="devices-title" tabindex="0"><table><thead><tr><th scope="col">Устройство</th><th scope="col">Доступ до</th><th scope="col"><span class="sr-only">Управление доступом</span></th></tr></thead>
    <tbody>${devices.map((item) => `<tr><th scope="row"><span>${text(item.label)}</span><small class="device-created">Подключено ${date(item.created)}</small></th><td><span class="cell-label" aria-hidden="true">Доступ до</span>${date(item.expires)}</td><td><button type="button" class="link-button danger" data-revoke="${text(item.id)}" aria-label="Отозвать доступ устройства ${text(item.label)}">Отозвать доступ</button></td></tr>`).join('')}</tbody></table></div>`
}
function employeeIntegration(item) {
  const id = text(item.id)
  return `<article class="integration" id="service-${id}" data-search-key="${searchKey(item.name, item.id, item.description)}">
    <div class="service-row"><span class="icon-tile">${icon('plug')}</span><div class="service-name"><h3 id="integration-${id}">${text(item.name)}</h3><p>${text(item.description)}</p></div>
      ${tag(item.connected ? 'Подключена' : 'Доступна', item.connected)}<div class="row actions">${item.connected ? toolsButton(item, 'employee') : ''}<button type="button" class="button secondary small" data-token-toggle="${id}" aria-controls="token-form-${id}" aria-expanded="false">${item.connected ? 'Управлять' : 'Подключить'}</button></div></div>
    <form id="token-form-${id}" action="/api/integrations/${id}" method="post" data-token="${id}" aria-labelledby="integration-${id}" class="token-form" hidden>
      <div class="field"><label for="token-${id}">${item.connected ? 'Новый токен' : 'Токен доступа'}</label><input type="password" id="token-${id}" name="token" required autocomplete="off" aria-describedby="hint-${id}"><small class="field-hint" id="hint-${id}">${item.demo ? 'Для демо используйте demo-token.' : 'Используйте личный токен этого сервиса.'}</small></div>
      <div class="row"><button class="button small" type="submit">${item.connected ? 'Заменить токен' : 'Сохранить токен'}</button>${item.connected ? `<button class="link-button danger" type="button" data-detach="${id}">Отключить интеграцию</button>` : ''}</div>
      <p class="error-text" role="alert" tabindex="-1"></p></form>${item.connected ? toolsPanel(item) : ''}</article>`
}
const employeeSections = { devices: 'Устройства', integrations: 'Интеграции', models: 'Модели' }
function employeeOverview() {
  const { devices, models, defaultModel } = employee
  if (!devices.length) return `<div class="first-device"><div><h2>Подключите первое устройство</h2><p>После входа в OpenCode вы сможете работать с корпоративными моделями и подключать инструменты компании.</p><a class="button bright" href="/onboarding">Подключить устройство ${icon('arrow')}</a></div></div>`
  const used = devices.some((item) => item.first_model)
  const model = models.find((item) => item.id === defaultModel)
  const expiring = devices.reduce((earliest, item) => item.expires < earliest.expires ? item : earliest)
  return `<section class="access-overview"><div class="access-lead"><span class="access-icon">${icon(used ? 'shield' : 'device')}</span><div><h2>${used ? 'Доступ к OpenCode активен' : 'Отправьте первый запрос'}</h2><p>${used ? 'Управляйте доступом устройств и подключёнными сервисами.' : 'Устройство подключено. Выберите корпоративную модель в OpenCode и отправьте ей сообщение.'}</p>${used ? '' : '<button class="link-button" type="button" data-action="check-access">Проверить первый запрос</button>'}</div></div>
    <dl class="access-facts"><div><dt>Модель по умолчанию</dt><dd><a href="#models" data-open-area="models">${text(model?.name ?? defaultModel)} ${icon('chevron')}</a></dd></div><div><dt>Доступ устройства до</dt><dd><a href="#devices" data-open-area="devices">${date(expiring.expires)} ${icon('chevron')}</a><small>${text(expiring.label)}</small></dd></div></dl></section>`
}
function employeeArea(fragment) {
  if (Object.hasOwn(employeeSections, fragment)) return fragment
  return employee.devices.length ? 'devices' : 'models'
}
function showEmployeeArea(fragment) {
  const active = employeeArea(fragment)
  for (const panel of document.querySelectorAll('[data-employee-area]')) panel.hidden = panel.dataset.employeeArea !== active
  for (const link of document.querySelectorAll('[data-employee-link]')) {
    if (link.dataset.employeeLink === active) link.setAttribute('aria-current', 'location')
    else link.removeAttribute('aria-current')
  }
}
function renderEmployee() {
  const { devices, integrations, models, defaultModel } = employee
  const counts = { devices: devices.length, integrations: integrations.length, models: models.length }
  layout(sectionTitle('Мой кабинет', '', `<a class="button secondary" id="add-device" href="/onboarding" ${devices.length ? '' : 'hidden'}>${icon('plus')}Подключить устройство</a>`) +
    `<div id="employee-overview">${employeeOverview()}</div><nav class="section-nav" aria-label="Ресурсы сотрудника">${Object.entries(employeeSections).map(([id, label]) => `<a href="#${id}" data-employee-link="${id}">${label}<span class="nav-count" id="count-${id}">${number(counts[id])}</span></a>`).join('')}</nav>
    <section data-employee-area="devices" class="panel group"><div class="panel-heading"><h2 id="devices-title" tabindex="-1">Ваши устройства</h2><p>Отозвать доступ можно отдельно для каждого устройства.</p></div><div id="device-list">${deviceRows(devices)}</div></section>
    <section data-employee-area="integrations" class="panel group" hidden><div class="panel-heading row"><div><h2>Интеграции MCP</h2><p>Подключите сервисы, чтобы использовать их инструменты в OpenCode.</p></div>${integrations.length > 5 ? searchField('integration-list', 'Найти интеграцию') : ''}</div>
      <div id="integration-list" data-filter-list>${integrations.length ? integrations.map(employeeIntegration).join('') : '<p class="empty">Сервисы появятся здесь, когда администратор добавит их в каталог.</p>'}${noMatches}</div></section>
    <section data-employee-area="models" class="panel group" hidden><div class="panel-heading row"><div><h2 id="models-title">Доступные модели</h2><p>В терминале список моделей открывает команда <code>/models</code>.</p></div>${models.length > 5 ? searchField('model-list', 'Найти модель') : ''}</div>
      <div id="model-list" data-filter-list><div class="table-wrap" role="region" aria-labelledby="models-title" tabindex="0"><table><thead><tr><th scope="col">Название</th><th scope="col">Идентификатор</th><th scope="col">Контекст, токены</th></tr></thead><tbody>
      ${models.map((item) => `<tr data-search-key="${searchKey(item.name, item.id)}"><th scope="row">${text(item.name)}${item.id === defaultModel ? '<small class="default-label">По умолчанию</small>' : ''}</th><td><span class="cell-label" aria-hidden="true">Идентификатор</span><code>company/${text(item.id)}</code></td><td class="numeric"><span class="cell-label" aria-hidden="true">Контекст, токены</span>${number(item.context)}</td></tr>`).join('')}</tbody></table></div>${noMatches}</div></section>`)
  showEmployeeArea(location.hash.slice(1))
}
function updateDevices() {
  document.querySelector('#add-device').hidden = !employee.devices.length
  document.querySelector('#employee-overview').innerHTML = employeeOverview()
  document.querySelector('#device-list').innerHTML = deviceRows(employee.devices)
  document.querySelector('#count-devices').textContent = number(employee.devices.length)
}
async function refreshEmployeeItem(id, device = false) {
  employee = await api('/api/employee')
  if (device) {
    updateDevices()
    document.querySelector('#devices-title').focus()
    return
  }
  const existing = document.getElementById(`service-${id}`)
  const updated = employee.integrations.find((item) => item.id === id)
  if (!updated) return renderEmployee()
  existing.outerHTML = employeeIntegration(updated)
  document.querySelector('#count-integrations').textContent = number(employee.integrations.length)
  document.getElementById(`service-${id}`).querySelector('[data-token-toggle]').focus()
}

function modelCard(item, index) {
  return `<details class="model-card" data-model data-search-key="${searchKey(item.name, item.id, item.upstream)}" ${item.id ? '' : 'open'}><summary><span class="icon-tile">${icon('layers')}</span><span class="model-title"><strong>${text(item.name || 'Новая модель')}</strong><code>${text(item.upstream)}</code></span><span class="default-label" ${item.id === profile.defaultModel ? '' : 'hidden'}>По умолчанию</span>${icon('down')}</summary>
    <fieldset class="model-editor"><legend class="sr-only">Параметры модели ${index + 1}</legend>
    <div class="model-fields">
      <label>Псевдоним<input name="id" required pattern="[a-z][a-z0-9\\-]{0,47}" value="${text(item.id)}" spellcheck="false"></label>
      <label>Название<input name="name" required maxlength="100" value="${text(item.name)}"></label>
      <label class="wide">OpenRouter model ID<input name="upstream" required value="${text(item.upstream)}" spellcheck="false"></label>
      <label>Окно контекста<input type="number" name="context" min="256" required value="${item.context}"></label>
      <label>Лимит ответа<input type="number" name="output" min="1" required value="${item.output}"></label>
      <label class="check"><input type="checkbox" name="tools" ${item.tools ? 'checked' : ''}> Вызов инструментов</label>
      <label class="check"><input type="radio" name="defaultModel" ${item.id === profile.defaultModel ? 'checked' : ''}> По умолчанию</label>
    </div>
    <details><summary>Параметры запроса к OpenRouter</summary><label class="field">JSON объекта запроса<textarea name="request" rows="5" spellcheck="false">${text(json(item.request))}</textarea></label></details>
    <button type="button" class="link-button danger" data-remove-model>Удалить модель</button>
  </fieldset></details>`
}
function pluginRow(item) {
  return `<div class="plugin-catalog-row" data-managed-plugin data-search-key="${searchKey(item.package, item.version)}">
    <label class="field">npm-пакет<input name="plugin-package" value="${text(item.package)}" maxlength="214" placeholder="@company/opencode-review" autocapitalize="none" spellcheck="false" required></label>
    <label class="field">Версия<input name="plugin-version" value="${text(item.version)}" maxlength="100" placeholder="1.2.3" autocapitalize="none" spellcheck="false" required></label>
    <button type="button" class="button danger small" data-remove-plugin>Убрать плагин</button>
  </div>`
}
function mcpCatalog(items) {
  return items.length ? items.map((item) => `<article class="catalog-service" data-search-key="${searchKey(item.name, item.id, item.url)}"><div class="list-row"><span class="icon-tile">${icon('plug')}</span>
    <div><b>${text(item.name)}</b>${item.description ? `<p>${text(item.description)}</p>` : ''}${item.url ? `<p><code>${text(item.url)}</code></p>` : ''}</div>
    ${tag(item.enabled ? 'Включён' : 'Отключён', item.enabled)}
    ${toolsButton(item, 'admin')}
    <button type="button" class="button secondary small" data-adapter="${text(item.id)}" data-enabled="${!item.enabled}">${item.enabled ? 'Отключить' : 'Включить'}</button>
  </div>${toolsPanel(item)}</article>`).join('') : '<div class="empty">В каталоге пока нет MCP-серверов.</div>'
}
const adminSections = { models: 'Модели', plugins: 'Плагины', configuration: 'Конфигурация', mcp: 'Каталог MCP' }
function showAdminSection(name) {
  const section = Object.hasOwn(adminSections, name) ? name : 'models'
  document.querySelector('.profile-banner').hidden = section === 'mcp'
  for (const panel of document.querySelectorAll('[data-admin-section]')) panel.hidden = panel.dataset.adminSection !== section
  for (const link of document.querySelectorAll('[data-admin-link]')) {
    if (link.dataset.adminLink === section) link.setAttribute('aria-current', 'location')
    else link.removeAttribute('aria-current')
  }
}
function renderAdmin() {
  modelIndex = profile.models.length
  layout(sectionTitle('Администрирование', 'Настройки OpenCode для сотрудников компании.') +
    `<nav class="section-nav" aria-label="Настройки шлюза">${Object.entries(adminSections).map(([id, label]) => `<a href="#${id}" data-admin-link="${id}">${label}</a>`).join('')}</nav>
    <div class="profile-banner"><span class="banner-icon">${icon('sliders')}</span><div class="banner-title"><h2>Корпоративный профиль</h2><p>Версия <b id="profile-revision">v${profile.revision}</b> <span>·</span> Провайдер <b>${text(session.inference)}</b></p></div>
      <div class="publish-actions"><span id="draft-state" role="status">Опубликован</span><button class="button" form="profile-form" type="submit" disabled>Проверить изменения ${icon('arrow')}</button></div></div>
    <form id="profile-form" action="/api/admin/profile" method="post" aria-label="Корпоративный профиль" novalidate>
      <p id="profile-error" class="error-text form-error" role="alert" tabindex="-1"></p>
      <div id="conflict-actions" class="row" hidden><a id="download-draft" class="button secondary small">Скачать отправленный черновик</a><a class="text-action" href="/admin" target="_blank" rel="noopener">Открыть актуальный профиль в новой вкладке ${icon('arrow')}</a></div>
      <section class="panel" data-admin-section="models"><div class="panel-heading row"><div><h2>Каталог моделей</h2><p>Маршруты OpenRouter и лимиты, доступные сотрудникам.</p></div><button type="button" class="button secondary small" data-action="model">${icon('plus')}Добавить модель</button></div>
        <div class="catalog-toolbar">${searchField('model-cards', 'Поиск по названию или ID')}</div>
        <div id="model-cards" data-filter-list>${profile.models.map(modelCard).join('')}${noMatches}</div></section>
      <section class="panel" data-admin-section="plugins" hidden><div class="panel-heading row"><div><h2>Плагины по умолчанию</h2><p>OpenCode установит указанные версии после публикации профиля.</p></div><button type="button" class="button secondary small" data-action="add-plugin">${icon('plus')}Добавить плагин</button></div>
        ${session.plugin ? `<p class="inset">Плагин синхронизации установлен отдельно <code>${text(session.plugin)}</code>.</p>` : ''}
        <div class="catalog-toolbar" id="plugin-search" ${profile.plugins.length > 5 ? '' : 'hidden'}>${searchField('managed-plugins', 'Найти плагин')}</div><div id="managed-plugins" data-filter-list>${profile.plugins.map(pluginRow).join('')}${noMatches}</div><p id="plugins-empty" class="empty" ${profile.plugins.length ? 'hidden' : ''}>В профиле пока нет дополнительных плагинов.</p></section>
      <section class="panel" data-admin-section="configuration" hidden><div class="panel-heading"><h2>Конфигурация OpenCode</h2><p id="profile-hint">Общие параметры OpenCode для сотрудников. Маршруты моделей и адреса MCP формирует шлюз.</p></div><div class="profile-editor">
        <label class="field" for="configuration">Профиль OpenCode · JSONC</label><textarea id="configuration" name="jsonc" rows="11" required spellcheck="false" aria-describedby="profile-hint profile-error">${text(profile.jsonc)}</textarea>
        <details><summary>Опубликованная конфигурация</summary><pre class="preview-code">${text(json(profile.effective))}</pre></details></div></section>
    </form>
    <section class="panel" data-admin-section="mcp" hidden><p id="mcp-draft" class="mcp-draft" hidden>В корпоративном профиле есть неопубликованные изменения. <a href="#models">Вернуться к профилю</a></p><div class="panel-heading row"><div><h2>Каталог MCP</h2><p>Включение и отключение сервиса сразу меняет его доступность для всех сотрудников.</p></div>
      <button type="button" class="button secondary small" data-action="mcp-form" aria-controls="mcp-form" aria-expanded="false">${icon('plus')}Добавить MCP</button></div>
    <form id="mcp-form" class="mcp-form" action="/api/admin/integrations" method="post" aria-labelledby="mcp-form-heading" hidden>
      <h3 id="mcp-form-heading">Новый MCP-сервер</h3>
      <div class="field"><label for="mcp-name">Название *</label><input id="mcp-name" name="name" maxlength="100" required></div>
      <div class="field"><label for="mcp-id">ID *</label><input id="mcp-id" name="id" maxlength="48" required pattern="[a-z][a-z0-9\\-]{0,47}" aria-describedby="mcp-id-hint" autocapitalize="none" spellcheck="false">
        <small id="mcp-id-hint" class="field-hint">Строчные латинские буквы, цифры и дефисы. Начните с буквы.</small></div>
      <div class="field"><label for="mcp-url">HTTPS-адрес *</label><input id="mcp-url" name="url" type="url" maxlength="2048" required aria-describedby="mcp-url-hint" autocapitalize="none" spellcheck="false">
        <small id="mcp-url-hint" class="field-hint">Адрес Streamable HTTP, например https://mcp.example.com/mcp.</small></div>
      <div class="field"><label for="mcp-description">Описание</label><textarea id="mcp-description" name="description" rows="2" maxlength="400"></textarea></div>
      <p class="error-text" role="alert" tabindex="-1"></p>
      <button type="submit" class="button">Сохранить MCP</button>
    </form>
    <div class="catalog-toolbar">${searchField('mcp-catalog', 'Найти MCP-сервер')}</div><div id="mcp-catalog" data-filter-list>${mcpCatalog(profile.integrations)}${noMatches}</div>
    </section>`)
  showAdminSection(location.hash.slice(1))
  publishedForm = profileSnapshot()
  updateDraftState()
}
function clearConflict() {
  const actions = document.querySelector('#conflict-actions')
  if (actions.hidden) return
  const link = actions.querySelector('#download-draft')
  URL.revokeObjectURL(link.href)
  link.removeAttribute('href')
  actions.hidden = true
}
function offerConflictRecovery(draft) {
  const link = document.querySelector('#download-draft')
  link.href = URL.createObjectURL(new Blob([json(draft)], { type: 'application/json' }))
  link.download = `opencode-profile-draft-v${draft.revision}.json`
  document.querySelector('#conflict-actions').hidden = false
}
function applyPublishedProfile() {
  document.querySelector('#profile-revision').textContent = `v${profile.revision}`
  // Keep the editor, search results and independent MCP forms in place after publishing.
  document.querySelectorAll('[data-model]').forEach((field, index) => {
    const model = profile.models[index]
    for (const name of ['id', 'name', 'upstream', 'context', 'output']) field.querySelector(`[name="${name}"]`).value = model[name]
    field.querySelector('[name="request"]').value = json(model.request)
    syncModelSummary(field)
  })
  document.querySelectorAll('[data-managed-plugin]').forEach((row, index) => {
    const item = profile.plugins[index]
    row.querySelector('[name="plugin-package"]').value = item.package
    row.querySelector('[name="plugin-version"]').value = item.version
  })
  document.querySelector('#configuration').value = profile.jsonc
  document.querySelector('.preview-code').textContent = json(profile.effective)
  publishedForm = profileSnapshot()
  updateDraftState()
}
function setMcpFormVisible(visible) {
  const form = document.querySelector('#mcp-form')
  const toggle = document.querySelector('[data-action="mcp-form"]')
  form.hidden = !visible
  toggle.setAttribute('aria-expanded', String(visible))
  toggle.innerHTML = visible ? 'Закрыть форму' : `${icon('plus')}Добавить MCP`
  if (visible) form.elements.namedItem('name').focus()
  else toggle.focus()
}
function renderLogin(next) {
  const href = `/auth/login?next=${encodeURIComponent(next)}`
  layout(`<section class="panel focused"><span class="focus-icon icon-tile">${icon('shield')}</span><div class="panel-heading"><h1>Вход в OpenCode Gateway</h1><p>Подключите корпоративный аккаунт, чтобы управлять устройствами и MCP.</p></div>
    ${session.demo ? `<form action="/auth/demo" method="post" aria-label="Вход в демо"><input type="hidden" name="next" value="${text(next)}">
    <div class="role-buttons"><button class="button" name="role" value="employee">Войти как сотрудник</button><button class="button secondary" name="role" value="admin">Войти как администратор</button></div></form>`
    : `<a class="button" href="${text(href)}">Продолжить через SSO</a>`}
    </section>`)
}
const activationCodeKey = 'gateway-device-code'
const deviceCodePattern = /^[A-Z2-9]{8}$/
function activationCode() {
  const code = new URLSearchParams(location.hash.slice(1)).get('code')
  if (code !== null) {
    history.replaceState(history.state, '', location.pathname + location.search)
    if (!deviceCodePattern.test(code)) return ''
    try { sessionStorage.setItem(activationCodeKey, JSON.stringify({ code, expires: Date.now() + 600000 })) } catch {}
    return code
  }
  try {
    const saved = JSON.parse(sessionStorage.getItem(activationCodeKey))
    if (saved?.expires > Date.now() && deviceCodePattern.test(saved.code)) return saved.code
    sessionStorage.removeItem(activationCodeKey)
  } catch {}
  return ''
}
function renderActivation(code) {
  const instructions = code
    ? 'Подтвердите подключение устройства, если вы сами запустили вход в OpenCode.'
    : 'Введите код из терминала. Если вы подключаетесь в Desktop, откройте страницу из нового запроса в /connect.'
  layout(`<section class="panel focused"><span class="focus-icon icon-tile">${icon('device')}</span><div class="panel-heading"><h1 id="activation">Подключить OpenCode</h1><p>${instructions}</p></div>
  <form id="activate-form" action="/api/activate" method="post" aria-labelledby="activation"><div class="field">
    <label for="device-code">Код устройства</label><input class="device-code" id="device-code" name="code" value="${text(code)}" autocomplete="one-time-code" autocapitalize="characters" autocorrect="off" spellcheck="false" maxlength="9" required aria-describedby="activate-error"></div>
    <p class="error-text" id="activate-error" role="alert"></p><button type="submit" class="button">Подтвердить устройство</button>
  </form></section>`)
}
async function loadRoute() {
  const code = route === '/activate' ? activationCode() : ''
  session = await api('/api/session')
  const next = new URLSearchParams(location.search).get('next') ?? '/employee'
  if (route === '/login') return renderLogin(['/employee', '/admin', '/activate', '/onboarding'].includes(next) ? next : '/employee')
  if (route === '/onboarding') return renderOnboarding()
  if (!session.user) return route === '/activate' ? location.replace('/auth/login?next=/activate') : renderLogin(route)
  if (route === '/activate') return renderActivation(code)
  if (route === '/admin') {
    if (!session.user.admin) return layout(sectionTitle('Нет доступа', 'Этот раздел доступен администраторам.') + '<a class="button" href="/employee">В мой кабинет</a>')
    profile = await api('/api/admin/profile')
    return renderAdmin()
  }
  employee = await api('/api/employee')
  renderEmployee()
}
let publishedForm
function profileSnapshot() {
  return JSON.stringify([...new FormData(document.querySelector('#profile-form'))])
}
function warnOnExit(event) {
  event.preventDefault()
  event.returnValue = ''
}
function updateDraftState() {
  const dirty = profileSnapshot() !== publishedForm
  const status = document.querySelector('#draft-state')
  const label = dirty ? 'Есть изменения' : 'Опубликован'
  if (status.textContent !== label) status.textContent = label
  status.classList.toggle('dirty', dirty)
  const review = document.querySelector('[form="profile-form"]')
  review.hidden = !dirty
  review.disabled = !dirty
  document.querySelector('#mcp-draft').hidden = !dirty
  if (dirty) window.addEventListener('beforeunload', warnOnExit)
  else window.removeEventListener('beforeunload', warnOnExit)
}
function syncModelSummary(field) {
  const read = (name) => field.querySelector(`[name="${name}"]`).value
  field.querySelector('.model-title strong').textContent = read('name') || 'Новая модель'
  field.querySelector('.model-title code').textContent = read('upstream')
  field.dataset.searchKey = [read('name'), read('upstream'), read('id')].join(' ').toLocaleLowerCase('ru')
  field.querySelector('.default-label').hidden = !field.querySelector('[name="defaultModel"]').checked
}
function revealField(control) {
  const section = control.closest('[data-admin-section]').dataset.adminSection
  history.replaceState(history.state, '', `#${section}`)
  showAdminSection(section)
  const row = control.closest('[data-model], [data-managed-plugin]')
  if (row?.hidden) {
    const filter = document.querySelector(`[data-search="${row.parentElement.id}"]`)
    filter.value = ''
    filterCatalog(filter)
  }
  for (let node = control.parentElement; node; node = node.parentElement) {
    if (node.tagName === 'DETAILS') node.open = true
  }
  control.focus()
}
window.addEventListener('hashchange', () => {
  if (route === '/admin' && profile) showAdminSection(location.hash.slice(1))
  if (route === '/employee' && employee) showEmployeeArea(location.hash.slice(1))
})
document.addEventListener('change', (event) => {
  const { id, name, value } = event.target
  if (name === 'onboarding-client') onboardingClient = value
  else if (name === 'onboarding-platform') platform = value
  else return
  const url = new URL(location.href)
  url.searchParams.set('client', onboardingClient)
  url.searchParams.set('os', platform)
  history.replaceState(history.state, '', url)
  const requirementsOpen = document.querySelector('.prerequisites').open
  renderOnboarding()
  document.querySelector('.prerequisites').open = requirementsOpen
  document.getElementById(id).focus({ preventScroll: true })
})
document.addEventListener('click', async (event) => {
  const jump = event.target.closest('[data-open-area]')
  if (jump && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
    showEmployeeArea(jump.dataset.openArea)
    const heading = document.querySelector(`[data-employee-area="${jump.dataset.openArea}"] h2`)
    heading.tabIndex = -1
    heading.focus()
  }
  const button = event.target.closest('button')
  if (!button || button.type === 'submit') return
  const args = button.dataset
  try {
    if (args.action === 'check-access') {
      button.disabled = true
      const latest = await api('/api/employee')
      employee.devices = latest.devices
      updateDevices()
      const next = document.querySelector('[data-action="check-access"], #employee-overview a')
      next?.focus({ preventScroll: true })
      if (!latest.devices.length) return announce('У аккаунта больше нет подключённых устройств.')
      return announce(latest.devices.some((item) => item.first_model) ? 'Первый запрос зарегистрирован.' : 'Шлюз пока ожидает первый запрос с подключённого устройства.')
    }
    if (args.copy) {
      const command = document.getElementById(args.copy)
      try { await navigator.clipboard.writeText(command.textContent) }
      catch {
        const range = document.createRange()
        range.selectNodeContents(command)
        const selection = window.getSelection()
        selection.removeAllRanges()
        selection.addRange(range)
        return announce('Команда выделена. Скопируйте её сочетанием Ctrl+C или ⌘C.')
      }
      return announce('Команда скопирована.')
    }
    if (args.action === 'logout') {
      const dirty = document.querySelector('#draft-state.dirty')
      if (dirty && !confirm('Выйти и потерять неопубликованные изменения профиля?')) return
      await api('/auth/logout', { method: 'POST' })
      window.removeEventListener('beforeunload', warnOnExit)
      return location.assign('/onboarding')
    }
    if (args.tokenToggle) {
      const form = document.getElementById(button.getAttribute('aria-controls'))
      form.hidden = !form.hidden
      button.setAttribute('aria-expanded', String(!form.hidden))
      if (!form.hidden) form.elements.token.focus()
      return
    }
    if (args.action === 'model') {
      const filter = document.querySelector('#search-model-cards')
      filter.value = ''
      filterCatalog(filter)
      document.querySelector('#model-cards .no-results').insertAdjacentHTML('beforebegin', modelCard({ id: '', name: '', upstream: '', context: 128000, output: 8192, tools: true, request: {} }, modelIndex++))
      document.querySelector('#model-cards .no-results').previousElementSibling.querySelector('input').focus()
      updateDraftState()
      return
    }
    if (args.action === 'add-plugin') {
      const rows = document.querySelector('#managed-plugins')
      const filter = document.querySelector('#search-managed-plugins')
      filter.value = ''
      filterCatalog(filter)
      rows.querySelector('.no-results').insertAdjacentHTML('beforebegin', pluginRow({ package: '', version: '' }))
      document.querySelector('#plugin-search').hidden = rows.querySelectorAll('[data-managed-plugin]').length < 6
      document.querySelector('#plugins-empty').hidden = true
      rows.querySelector('.no-results').previousElementSibling.querySelector('input').focus()
      updateDraftState()
      return
    }
    if ('removePlugin' in args) {
      button.closest('[data-managed-plugin]').remove()
      const count = document.querySelectorAll('[data-managed-plugin]').length
      document.querySelector('#plugins-empty').hidden = count > 0
      document.querySelector('#plugin-search').hidden = count < 6
      const search = document.querySelector('#search-managed-plugins')
      if (count < 6) search.value = ''
      filterCatalog(search)
      document.querySelector('[data-action="add-plugin"]').focus()
      updateDraftState()
      return
    }
    if (args.action === 'mcp-form') return setMcpFormVisible(button.getAttribute('aria-expanded') === 'false')
    if (args.tools) {
      const panel = document.getElementById(button.getAttribute('aria-controls'))
      const open = panel.hidden
      panel.hidden = !open
      button.setAttribute('aria-expanded', String(open))
      if (!open) return
      panel.textContent = 'Загрузка инструментов…'
      button.disabled = true
      try {
        const { tools } = await api(args.tools)
        panel.innerHTML = toolSettingsForm(args.tools, args.toolMode, tools)
      } catch (error) {
        const cabinet = args.toolMode === 'admin' && error.status === 409 ? ' <a class="link-button" href="/employee">Мой кабинет</a>' : ''
        panel.innerHTML = `<p class="error-text" role="alert">${text(error.message)}${cabinet}</p>`
      }
      return
    }
    if ('removeModel' in args) {
      if (document.querySelectorAll('[data-model]').length === 1) return announce('Оставьте хотя бы одну модель.', true)
      button.closest('[data-model]').remove()
      const remaining = document.querySelectorAll('[data-model]')
      if (!document.querySelector('[name="defaultModel"]:checked')) {
        remaining[0].querySelector('[name="defaultModel"]').checked = true
        syncModelSummary(remaining[0])
      }
      filterCatalog(document.querySelector('#search-model-cards'))
      updateDraftState()
      document.querySelector('[data-action="model"]').focus()
      return
    }
    if (args.revoke || args.detach) {
      const label = args.revoke ? employee.devices.find((device) => device.id === args.revoke)?.label : employee.integrations.find((item) => item.id === args.detach)?.name
      const approved = await confirmAction(button, args.revoke
        ? { title: `Отозвать доступ устройства «${label}»?`, description: 'OpenCode на этом устройстве перестанет принимать запросы через шлюз. Чтобы восстановить доступ, потребуется повторный вход.', accept: 'Отозвать доступ', danger: true }
        : { title: `Отключить «${label}»?`, description: 'Для повторного подключения этой интеграции понадобится ваш токен доступа.', accept: 'Отключить интеграцию', danger: true })
      if (!approved) return
      button.disabled = true
      const path = args.revoke ? `/api/devices/${args.revoke}` : `/api/integrations/${args.detach}`
      await api(path, { method: 'DELETE' })
      await refreshEmployeeItem(args.revoke || args.detach, Boolean(args.revoke))
      return announce(args.revoke ? 'Сессия завершена.' : 'Интеграция отключена.')
    }
    if (args.adapter) {
      const service = profile.integrations.find((item) => item.id === args.adapter)
      if (args.enabled === 'false' && !await confirmAction(button, { title: `Отключить «${service.name}» для всех?`, description: 'Сервис исчезнет из кабинетов сотрудников. Его инструменты перестанут работать в OpenCode до повторного включения.', accept: 'Отключить для всех', danger: true })) return
      button.disabled = true
      await api(`/api/admin/integrations/${args.adapter}`, { method: 'PUT', body: { enabled: args.enabled === 'true' } })
      const item = profile.integrations.find((adapter) => adapter.id === args.adapter)
      item.enabled = args.enabled === 'true'
      const row = button.closest('.list-row')
      row.querySelector('.pill').outerHTML = tag(item.enabled ? 'Включён' : 'Отключён', item.enabled)
      button.textContent = item.enabled ? 'Отключить' : 'Включить'
      button.dataset.enabled = String(!item.enabled)
      announce('Каталог MCP обновлён.')
    }
  } catch (error) { announce(error.message, true) }
  finally { button.disabled = false }
})
document.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && event.target.matches('[data-search]')) event.preventDefault()
})
document.addEventListener('input', (event) => {
  const control = event.target
  if (control.matches('[data-search]')) return filterCatalog(control)
  if (control.closest('#profile-form')) {
    clearConflict()
    const model = control.closest('[data-model]')
    const plugin = control.closest('[data-managed-plugin]')
    if (plugin) plugin.dataset.searchKey = [...plugin.querySelectorAll('input')].map((input) => input.value).join(' ').toLocaleLowerCase('ru')
    if (control.name === 'defaultModel') document.querySelectorAll('[data-model]').forEach(syncModelSummary)
    else if (model) syncModelSummary(model)
    control.setCustomValidity('')
    document.querySelector('#profile-error').textContent = ''
    updateDraftState()
  }
  const form = control.closest('#mcp-form, [data-tool-settings], [data-token]')
  if (form) form.querySelector('.error-text').textContent = ''
})
document.addEventListener('submit', async (event) => {
  const form = event.target
  if (!form.matches('#activate-form, #profile-form, #mcp-form, [data-token], [data-tool-settings]')) return
  event.preventDefault()
  const formID = form.getAttribute('id')
  if (formID === 'profile-form') {
    clearConflict()
    const invalid = form.querySelector('input:invalid, textarea:invalid')
    if (invalid) {
      revealField(invalid)
      invalid.reportValidity()
      return
    }
  }
  const button = event.submitter
  if (button && formID !== 'profile-form') button.disabled = true
  const formData = new FormData(form)
  const errorNode = form.querySelector('.error-text')
  if (errorNode) errorNode.textContent = ''
  form.querySelector('[aria-invalid]')?.removeAttribute('aria-invalid')
  try {
    if (formID === 'activate-form') {
      await api('/api/activate', { method: 'POST', body: { code: formData.get('code') } })
      try { sessionStorage.removeItem(activationCodeKey) } catch {}
      form.outerHTML = '<div class="activation-done"><h2 tabindex="-1">Устройство подтверждено</h2><p>Вернитесь в OpenCode и дождитесь завершения входа.</p><a class="button secondary" href="/employee">Мой кабинет</a></div>'
      document.querySelector('.activation-done h2').focus()
      return
    }
    if (form.dataset.token) {
      await api(form.action, { method: 'PUT', body: { token: formData.get('token') } })
      await refreshEmployeeItem(form.dataset.token)
      return announce('Токен интеграции сохранён.')
    }
    if (formID === 'mcp-form') {
      const adapter = await api(form.action, { method: 'POST', body: Object.fromEntries(formData) })
      const isNew = !profile.integrations.some(({ id }) => id === adapter.id)
      if (isNew) profile.integrations.push(adapter)
      const catalog = document.querySelector('#mcp-catalog')
      catalog.querySelector('.empty')?.remove()
      if (isNew) catalog.querySelector('.no-results').insertAdjacentHTML('beforebegin', mcpCatalog([adapter]))
      const filter = document.querySelector('#search-mcp-catalog')
      filter.value = ''
      filterCatalog(filter)
      form.reset()
      setMcpFormVisible(false)
      return announce('MCP добавлен в каталог.')
    }
    if (form.dataset.toolSettings) {
      const changes = [...form.querySelectorAll('input[name="tool"]:enabled')]
        .filter((box) => box.checked !== box.defaultChecked)
        .map((box) => ({ name: box.value, enabled: box.checked }))
      if (changes.length) {
        const { tools } = await api(form.action, { method: 'PUT', body: { changes } })
        const panel = form.parentElement
        panel.innerHTML = toolSettingsForm(form.action, form.dataset.toolSettings, tools)
        panel.querySelector('button[type="submit"]')?.focus()
      }
      return announce('Настройки инструментов сохранены.')
    }
    let defaultModel
    const models = [...form.querySelectorAll('[data-model]')].map((field) => {
      const input = (name) => field.querySelector(`[name="${name}"]`)
      const id = input('id').value.trim()
      if (input('defaultModel').checked) defaultModel = id
      let request
      try { request = JSON.parse(input('request').value) }
      catch {
        const control = input('request')
        const message = `Проверьте JSON параметров модели ${id}.`
        control.setCustomValidity(message)
        throw Object.assign(new Error(message), { control })
      }
      return { id, name: input('name').value.trim(), upstream: input('upstream').value.trim(), context: input('context').valueAsNumber,
        output: input('output').valueAsNumber, tools: input('tools').checked, request }
    })
    const plugins = [...form.querySelectorAll('[data-managed-plugin]')].map((row) => ({
      package: row.querySelector('[name="plugin-package"]').value.trim(),
      version: row.querySelector('[name="plugin-version"]').value.trim(),
    }))
    const draft = { models, defaultModel, plugins, jsonc: formData.get('jsonc'), revision: profile.revision }
    for (const [selector, label] of [['[data-model] [name="id"]', 'ID модели'], ['[name="plugin-package"]', 'Имя пакета']]) {
      const seen = new Set()
      for (const control of form.querySelectorAll(selector)) {
        const value = control.value.trim()
        if (seen.has(value)) throw Object.assign(new Error(`${label} «${value}» повторяется. Укажите уникальное значение.`), { control })
        seen.add(value)
      }
    }
    const changes = profileChanges(profile, draft)
    if (!changes.length) {
      applyPublishedProfile()
      return announce('Профиль совпадает с опубликованной версией.')
    }
    const accepted = await confirmAction(button, { title: 'Проверка изменений', description: `После публикации эти настройки войдут в корпоративный профиль v${profile.revision + 1}.`, content: reviewMarkup(changes), cancel: 'Вернуться к правкам', accept: `Опубликовать v${profile.revision + 1}` })
    if (!accepted) return
    if (button) button.disabled = true
    form.inert = true
    try {
      profile = await api(form.action, { method: 'PUT', body: draft })
    } catch (error) {
      if (error.status === 409) {
        offerConflictRecovery(draft)
        throw new Error('Другой администратор уже опубликовал новую версию. Ваши правки остались в форме. Скачайте копию черновика и сравните его с актуальным профилем.')
      }
      throw error
    }
    form.inert = false
    applyPublishedProfile()
    document.querySelector('[data-admin-link][aria-current]').focus()
    announce(`Профиль v${profile.revision} опубликован.`)
  } catch (error) {
    form.inert = false
    if (errorNode) {
      errorNode.textContent = error.message
      if (formID === 'activate-form') {
        form.elements.code.setAttribute('aria-invalid', 'true')
        form.elements.code.focus()
      } else if (error.control) revealField(error.control)
      else errorNode.focus()
    } else announce(error.message, true)
  } finally {
    if (formID === 'profile-form') updateDraftState()
    else if (button) button.disabled = false
  }
})
loadRoute().catch((error) => {
  app.removeAttribute('aria-busy')
  app.innerHTML = `<main id="content" class="panel focused"><h1>Не удалось открыть страницу</h1><p class="error-text" role="alert">${text(error.message)}</p><a class="button secondary" href="${text(location.pathname + location.search)}">Повторить</a></main>`
})
