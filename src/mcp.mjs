import { randomUUID } from 'node:crypto'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { CallToolRequestSchema, isInitializeRequest, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { now } from './store.mjs'
import { idPattern, InputError } from './profile.mjs'

const demoTool = {
  name: 'issue', description: 'Прочитать демонстрационную задачу по идентификатору.',
  inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
}

export function registryFromEnv(env, demo) {
  const registry = new Map()
  if (demo) registry.set('demo', { id: 'demo', name: 'Demo Issues', description: 'Тестовый трекер задач для первого вызова MCP.', demo: true })
  const catalog = JSON.parse(env.MCP_CATALOG ?? '[]')
  if (!Array.isArray(catalog)) throw new Error('MCP_CATALOG must be an array')
  for (const item of catalog) {
    const url = typeof item?.url === 'string' ? URL.parse(item.url) : null
    if (typeof item?.id !== 'string' || !idPattern.test(item.id) || registry.has(item.id)
      || !url || url.protocol !== 'https:' || url.username || url.password || url.hash
      || typeof item.name !== 'string' || !item.name.trim()) throw new Error('Invalid MCP_CATALOG entry')
    registry.set(item.id, { id: item.id, name: item.name, description: item.description ?? '', url: url.href })
  }
  return registry
}

export function installMcp(app, store, config, device) {
  const registry = new Map(config.registry)
  // Keep registered destinations stable if a future deployment seeds the same ID.
  for (const adapter of store.all('SELECT id, name, description, url FROM mcp_catalog ORDER BY rowid')) {
    registry.set(adapter.id, adapter)
  }
  const sessions = new Map()
  const enabled = (id) => store.read('disabled-mcp')?.includes(id) !== true
  const catalogEntry = ({ id, name, description, url }) => ({ id, name, description, url, enabled: enabled(id) })
  const attachedIDs = (userID) => new Set(store.all('SELECT adapter FROM integrations WHERE user_id=?', userID).map((row) => row.adapter))
  const liveDevice = (id) => store.get('SELECT id FROM devices WHERE id=? AND expires>? AND revoked IS NULL', id, now())
  const scope = (userID, id) => JSON.stringify([userID, id])
  const storedToken = (userID, adapter) => {
    const connection = store.get('SELECT box FROM integrations WHERE user_id=? AND adapter=?', userID, adapter.id)
    if (connection) return store.unseal(connection.box, scope(userID, adapter.id))
  }
  const getToken = (userID, adapter) => enabled(adapter.id) ? storedToken(userID, adapter) : undefined
  const toolSelection = (userID, id) => {
    const off = new Set(store.all('SELECT name FROM mcp_tool_defaults WHERE adapter=? AND enabled=0', id).map(({ name }) => name))
    const extra = new Set(store.all('SELECT name FROM mcp_tool_preferences WHERE user_id=? AND adapter=?', userID, id).map(({ name }) => name))
    return {
      byDefault: (name) => !off.has(name),
      effective: (name) => !off.has(name) || extra.has(name),
    }
  }

  async function connect(adapter, token, use) {
    const client = new Client({ name: 'company-gateway', version: '0.1.0' })
    const transport = new StreamableHTTPClientTransport(new URL(adapter.url), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
      fetch: (url, init) => fetch(url, { ...init, redirect: 'error' }),
    })
    try {
      await client.connect(transport, { timeout: 8000 })
      return await use(client)
    } finally {
      if (transport.sessionId) {
        // A failed upstream close is bounded and local connection resources are still released.
        const end = transport.terminateSession()
        let timeout
        try { await Promise.race([end, new Promise((resolve) => { timeout = setTimeout(resolve, 2000) })]) } catch {}
        finally { clearTimeout(timeout) }
      }
      await client.close()
    }
  }
  async function toolsFor(adapter, token) {
    if (adapter.demo) return [demoTool]
    return connect(adapter, token, async (client) => {
      const tools = []
      let cursor
      for (let page = 0; page < 5; page++) {
        const result = await client.listTools({ cursor }, { timeout: 8000 })
        tools.push(...result.tools)
        cursor = result.nextCursor
        if (!cursor) return tools
      }
      throw new Error('Upstream tool catalog exceeds the page limit')
    })
  }
  const publicName = (id, name) => `${id}_${name}`.replaceAll('-', '_')
  async function callableTools(adapter, token) {
    const tools = new Map()
    for (const tool of await toolsFor(adapter, token)) {
      const name = publicName(adapter.id, tool.name)
      if (/^[A-Za-z0-9_-]+$/.test(tool.name) && name.length <= 48) {
        tools.set(name, tools.has(name) ? null : tool)
      }
    }
    return [...tools.values()].filter(Boolean)
  }
  async function settingsTools(userID, id, admin) {
    const adapter = registry.get(id)
    if (!adapter || (!admin && !enabled(id))) throw new InputError('Интеграция недоступна.', 404)
    const readToken = admin ? storedToken : getToken
    const token = readToken(userID, adapter)
    if (!token && !(admin && adapter.demo)) {
      throw new InputError('Подключите свой токен для этого MCP в личном кабинете.', 409)
    }
    let tools
    try { tools = await callableTools(adapter, token) }
    catch { throw new InputError('Не удалось загрузить инструменты MCP. Проверьте токен и адрес сервера.', 422) }
    if ((!admin && !enabled(id)) || token !== readToken(userID, adapter)) {
      throw new InputError('Подключение изменилось. Откройте список инструментов заново.', 409)
    }
    return tools
  }
  function describeTools(tools, userID, id) {
    const selection = toolSelection(userID, id)
    return tools.map(({ name, description }) => ({
      name, description,
      enabledByDefault: selection.byDefault(name),
      enabled: selection.effective(name),
    }))
  }
  async function selected(userID, adapter) {
    const adapters = adapter ? [adapter] : [...registry.values()]
    const lists = await Promise.all(adapters.map(async (adapter) => {
      const token = getToken(userID, adapter)
      if (!token) return []
      try {
        const tools = await callableTools(adapter, token)
        const selection = toolSelection(userID, adapter.id)
        return tools.filter((tool) => selection.effective(tool.name))
          .map((tool) => ({ adapter, tool, name: publicName(adapter.id, tool.name) }))
      } catch { return [] }
    }))
    const names = new Map()
    for (const entry of lists.flat()) {
      names.set(entry.name, names.has(entry.name) ? null : entry)
    }
    return [...names.values()].filter(Boolean)
  }
  const closeSession = (session) => {
    if (session.transport.sessionId) sessions.delete(session.transport.sessionId)
    void session.server.close().catch(() => {})
  }
  const timer = setInterval(() => {
    for (const session of sessions.values()) if (!liveDevice(session.device.id) || session.lastSeen < now() - 3600) closeSession(session)
  }, 60000).unref()

  app.all('/mcp', device, async (req, res) => {
    if (req.get('origin') && req.get('origin') !== config.origin) return res.sendStatus(403)
    const adapterID = req.get('X-Company-MCP-Id')
    const adapter = adapterID && registry.get(adapterID)
    const sessionID = req.get('mcp-session-id')
    let session = sessions.get(sessionID)
    if (session && (session.device.id !== req.device.id || session.adapterID !== adapterID)) return res.sendStatus(404)
    if (adapterID && (!adapter || !getToken(req.device.user_id, adapter))) return res.sendStatus(404)
    if (!session && req.method === 'POST' && !sessionID && isInitializeRequest(req.body)) {
      if (sessions.size >= 256) return res.sendStatus(503)
      const owner = req.device
      const server = new Server({ name: adapter?.name ?? 'company-tools', version: '0.1.0' }, { capabilities: { tools: { listChanged: true } } })
      server.setRequestHandler(ListToolsRequestSchema, async () => ({
        tools: (await selected(owner.user_id, adapter)).map(({ tool, name }) => ({ ...tool, name })),
      }))
      server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
        const fail = (text) => ({ isError: true, content: [{ type: 'text', text }] })
        const unavailable = 'Инструмент недоступен. Проверьте настройки в кабинете.'
        const entry = (await selected(owner.user_id, adapter)).find(({ name }) => name === params.name)
        const token = entry && getToken(owner.user_id, entry.adapter)
        const stillAvailable = () => token && token === getToken(owner.user_id, entry.adapter)
          && liveDevice(owner.id) && toolSelection(owner.user_id, entry.adapter.id).effective(entry.tool.name)
        if (!stillAvailable()) return fail(unavailable)
        let result
        try {
          result = entry.adapter.demo
            ? { content: [{ type: 'text', text: `Задача ${String(params.arguments?.id ?? 'DEMO-1').slice(0, 60)}. Статус: в работе. Добавить проверку конфигурации при запуске сервиса.` }] }
            : await connect(entry.adapter, token, (client) => stillAvailable()
              ? client.callTool({ name: entry.tool.name, arguments: params.arguments ?? {} }, undefined, { timeout: 20000 })
              : fail(unavailable))
        } catch { return fail('Корпоративный MCP не ответил. Проверьте интеграцию в кабинете.') }
        if (!result.isError) store.run('UPDATE devices SET first_tool=COALESCE(first_tool, ?) WHERE id=?', now(), owner.id)
        return result
      })
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: randomUUID,
        enableJsonResponse: true,
        onsessioninitialized: (id) => sessions.set(id, session),
        onsessionclosed: (id) => sessions.delete(id),
      })
      session = { transport, server, device: owner, adapterID }
      await server.connect(transport)
      const onclose = transport.onclose
      transport.onclose = () => {
        if (transport.sessionId) sessions.delete(transport.sessionId)
        onclose?.()
      }
    }
    if (!session) return res.sendStatus(sessionID ? 404 : 400)
    session.lastSeen = now()
    await session.transport.handleRequest(req, res, req.body)
  })

  return {
    list(userID) {
      const attached = attachedIDs(userID)
      return [...registry.values()].filter((adapter) => enabled(adapter.id))
        .map(({ id, name, description, demo }) => ({ id, name, description, demo, connected: attached.has(id) }))
    },
    connected(userID) {
      const attached = attachedIDs(userID)
      const labels = new Set([...Object.getOwnPropertyNames(Object.prototype), 'company-tools'])
      const connections = []
      for (const { id, name } of registry.values()) {
        let label = name.replace(/\p{Cc}/gu, '').trim() || id
        while (labels.has(label)) label += ` (${id})`
        labels.add(label)
        if (attached.has(id) && enabled(id)) connections.push({ id, label })
      }
      return connections
    },
    catalog() {
      return [...registry.values()].map(catalogEntry)
    },
    async toolSettings(userID, id, admin) {
      return describeTools(await settingsTools(userID, id, admin), userID, id)
    },
    async setToolSettings(userID, id, admin, changes) {
      if (!Array.isArray(changes) || changes.length > 1000 || changes.some((change) =>
        typeof change?.name !== 'string' || typeof change.enabled !== 'boolean'
      ) || new Set(changes.map(({ name }) => name)).size !== changes.length) {
        throw new InputError('Некорректный список инструментов.')
      }
      const tools = await settingsTools(userID, id, admin)
      const names = new Set(tools.map(({ name }) => name))
      if (changes.some(({ name }) => !names.has(name))) {
        throw new InputError('Список инструментов изменился. Откройте его заново.', 409)
      }
      store.transaction(() => {
        for (const change of changes) {
          if (admin) {
            store.run('INSERT INTO mcp_tool_defaults VALUES (?, ?, ?) ON CONFLICT(adapter, name) DO UPDATE SET enabled=excluded.enabled',
              id, change.name, Number(change.enabled))
          } else if (change.enabled) {
            store.run('INSERT OR IGNORE INTO mcp_tool_preferences VALUES (?, ?, ?)', userID, id, change.name)
          } else {
            store.run('DELETE FROM mcp_tool_preferences WHERE user_id=? AND adapter=? AND name=?', userID, id, change.name)
          }
        }
      })
      if (changes.length) this.notify(admin ? undefined : userID, id)
      return describeTools(tools, userID, id)
    },
    add(input) {
      const id = typeof input?.id === 'string' ? input.id.trim() : ''
      const name = typeof input?.name === 'string' ? input.name.trim() : ''
      const description = typeof input?.description === 'string' ? input.description.trim() : ''
      const address = typeof input?.url === 'string' ? input.url.trim() : ''
      if (!idPattern.test(id)) throw new InputError('ID должен начинаться с латинской буквы и содержать до 48 символов: строчные буквы, цифры или дефис.')
      if (!name || name.length > 100) throw new InputError('Укажите название длиной до 100 символов.')
      if (description.length > 400) throw new InputError('Описание должно содержать до 400 символов.')
      const url = address.length <= 2048 && /^https:\/\//i.test(address) ? URL.parse(address) : null
      if (!url || url.username || url.password || url.hash) {
        throw new InputError('Укажите HTTPS-адрес MCP без учётных данных и фрагмента.')
      }
      if (id === 'demo' || registry.has(id) || !enabled(id)
        || store.get(`SELECT 1 FROM integrations WHERE adapter=?
          UNION SELECT 1 FROM mcp_tool_defaults WHERE adapter=?
          UNION SELECT 1 FROM mcp_tool_preferences WHERE adapter=? LIMIT 1`, id, id, id)) {
        throw new InputError('Интеграция с таким ID уже существует или ID зарезервирован.', 409)
      }
      const saved = store.run('INSERT INTO mcp_catalog (id, name, description, url) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO NOTHING',
        id, name, description, url.href)
      if (!saved.changes) throw new InputError('Интеграция с таким ID уже существует.', 409)
      const adapter = { id, name, description, url: url.href }
      registry.set(id, adapter)
      return catalogEntry(adapter)
    },
    toggle(id, value) {
      if (!registry.has(id) || typeof value !== 'boolean') throw new InputError('Некорректное состояние интеграции.')
      const disabled = new Set(store.read('disabled-mcp') ?? [])
      if (value) disabled.delete(id)
      else disabled.add(id)
      store.write('disabled-mcp', [...disabled])
      this.notify(undefined, id)
    },
    async save(userID, id, token) {
      const adapter = registry.get(id)
      if (!adapter || !enabled(id)) throw new InputError('Интеграция недоступна.', 404)
      if (typeof token !== 'string' || !/^[!-~]{1,8192}$/.test(token)) throw new InputError('Введите токен без пробелов.')
      try {
        if (adapter.demo && token !== 'demo-token') throw new Error()
        await toolsFor(adapter, token)
      } catch { throw new InputError('MCP не подтвердил токен или временно недоступен.', 422) }
      if (!enabled(id)) throw new InputError('Интеграция отключена.', 409)
      store.run('INSERT INTO integrations VALUES (?,?,?) ON CONFLICT(user_id, adapter) DO UPDATE SET box=excluded.box',
        userID, id, store.seal(token, scope(userID, id)))
      this.notify(userID, id)
    },
    remove(userID, id) {
      store.run('DELETE FROM integrations WHERE user_id=? AND adapter=?', userID, id)
      this.notify(userID, id)
    },
    notify(userID, adapterID) {
      for (const session of sessions.values()) {
        if ((!userID || session.device.user_id === userID) && (!session.adapterID || session.adapterID === adapterID)) {
          void session.server.sendToolListChanged().catch(() => {})
        }
      }
    },
    revoke(id) {
      for (const session of sessions.values()) if (session.device.id === id) closeSession(session)
    },
    close() {
      clearInterval(timer)
      for (const session of sessions.values()) closeSession(session)
    },
  }
}
