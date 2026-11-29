import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { test } from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { createGateway } from '../src/server.mjs'
import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js'

async function start(server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return `http://127.0.0.1:${server.address().port}`
}

test('publishes OpenCode profiles, proxies allowed models and isolates revocable MCP connections', async (t) => {
  const received = []
  const upstream = createServer(async (req, res) => {
    let data = ''
    for await (const chunk of req) data += chunk
    received.push({ body: JSON.parse(data), authorization: req.headers.authorization })
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.write('data: {"object":"chat.completion.chunk"}\n\n')
    res.end('data: [DONE]\n\n')
  })
  const upstreamOrigin = await start(upstream)
  t.after(() => upstream.close())

  const gateway = await createGateway({
    DEMO_MODE: 'true', DB_PATH: ':memory:', PUBLIC_ORIGIN: 'http://127.0.0.1:8080',
    OPENROUTER_API_KEY: 'test-upstream-only', OPENROUTER_CHAT_URL: upstreamOrigin + '/v1/chat/completions',
  })
  const server = createServer(gateway.app)
  const base = await start(server)
  t.after(async () => {
    gateway.close()
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
  })
  async function request(path, { auth, session, body, method, stream } = {}) {
    const response = await fetch(base + path, {
      method, headers: { Origin: gateway.config.origin, 'Content-Type': 'application/json',
        ...(auth ? { Authorization: 'Bearer ' + auth } : {}),
        ...(session ? { Cookie: session.cookie, 'X-CSRF-Token': session.csrf } : {}) },
      redirect: 'manual', body: body === undefined ? undefined : JSON.stringify(body),
    })
    const data = await response.text()
    return { status: response.status, data: !stream && data && response.headers.get('content-type')?.includes('json') ? JSON.parse(data) : data, headers: response.headers }
  }
  async function login(role) {
    const { headers, status } = await request('/auth/demo', { method: 'POST', body: { role } })
    assert.equal(status, 302)
    const cookie = headers.get('set-cookie').split(';')[0]
    const { data } = await request('/api/session', { session: { cookie } })
    return { cookie, csrf: data.csrf }
  }
  async function device(session) {
    const { data } = await request('/opencode/device/start', { method: 'POST', body: { label: 'Test workstation' } })
    const verification = new URL(data.verification_uri_complete)
    assert.equal(verification.origin + verification.pathname, data.verification_uri)
    assert.equal(verification.search, '')
    assert.equal(new URLSearchParams(verification.hash.slice(1)).get('code'), data.user_code)
    assert.equal((await request('/api/activate', { method: 'POST', body: { code: data.user_code } })).status, 401)
    assert.equal((await request('/api/activate', { method: 'POST', session, body: { code: data.user_code } })).status, 200)
    const { data: token, status } = await request('/opencode/device/token', { method: 'POST', body: { device_code: data.device_code } })
    assert.equal(status, 200)
    assert.equal((await request('/opencode/device/token', { method: 'POST', body: { device_code: data.device_code } })).status, 400)
    return token.access_token
  }

  const employee = await login('employee')
  const admin = await login('admin')
  assert.equal((await request('/api/admin/profile', { session: employee })).status, 403)
  assert.equal((await request('/opencode/config')).status, 401)
  assert.equal((await request('/opencode/profile/revision')).status, 401)

  const integration = {
    id: 'company-issues', name: 'Company Issues', description: 'Issue tracker',
    url: 'https://mcp.example.com/tools',
  }
  const addIntegration = (body, session = admin) =>
    request('/api/admin/integrations', { method: 'POST', body, session })
  assert.equal((await addIntegration(integration, employee)).status, 403)
  assert.equal((await addIntegration(integration, { ...admin, csrf: 'invalid' })).status, 403)
  assert.equal((await addIntegration({ ...integration, url: 'http://mcp.example.com/tools' })).status, 400)
  const added = await addIntegration(integration)
  assert.equal(added.status, 201)
  assert.deepEqual(added.data, { ...integration, enabled: true })
  assert.equal((await addIntegration({ ...integration, name: 'Duplicate' })).status, 409)
  const visible = async () => (await request('/api/employee', { session: employee })).data.integrations
    .find(({ id }) => id === integration.id)
  assert.deepEqual(await visible(), { id: integration.id, name: integration.name, description: integration.description, connected: false })
  assert.equal((await request('/api/admin/integrations/' + integration.id, {
    method: 'PUT', session: admin, body: { enabled: false },
  })).status, 200)
  assert.equal(await visible(), undefined)

  const { data: profile } = await request('/api/admin/profile', { session: admin })
  profile.models[0].context = 24000
  profile.models[0].output = 1024
  profile.models[0].request = { temperature: 0.2 }
  profile.models.push({
    id: 'fast', name: 'Fast', upstream: 'openai/gpt-4.1-mini',
    context: 32000, output: 2048, tools: false, request: {},
  })
  profile.defaultModel = 'fast'
  profile.plugins = [{ package: '@company/opencode-review', version: '1.2.3' }]
  profile.jsonc = '{ // JSONC\n"compaction": {"buffer": "25%"}, }'
  const publishProfile = (body) => request('/api/admin/profile', { method: 'PUT', session: admin, body })
  assert.equal((await publishProfile({ ...profile, plugins: [{ package: '@company/opencode-review', version: '^1.2.3' }] })).status, 400)
  assert.equal((await publishProfile({ ...profile, plugins: [...profile.plugins, ...profile.plugins] })).status, 400)
  assert.equal((await publishProfile({ ...profile, plugins: [{ package: '@company/opencode-gateway', version: '1.1.0' }] })).status, 400)
  assert.equal((await publishProfile({ ...profile, jsonc: '{"plugins":["@company/opencode-review@latest"]}' })).status, 400)
  assert.equal((await request('/api/admin/profile', { method: 'PUT', session: admin, body: profile })).status, 200)
  assert.equal((await request('/api/admin/profile', { method: 'PUT', session: admin, body: profile })).status, 409)

  const auth = await device(employee)
  const otherAuth = await device(admin)
  const { data: config } = await request('/opencode/config', { auth })
  assert.equal(config.model, 'company/fast')
  assert.deepEqual(config.plugins, ['@company/opencode-review@1.2.3'])
  assert.deepEqual(config.mcp.servers, {})
  assert.deepEqual(Object.keys(config.providers.company.models), ['coder', 'fast'])
  assert.equal(config.providers.company.models.coder.name, 'company/GPT-4.1 Mini')
  assert.deepEqual(config.policies, [
    { action: 'provider.use', resource: '*', effect: 'deny' },
    { action: 'provider.use', resource: 'company', effect: 'allow' },
  ])
  const { data: catalog } = await request('/v1/models', { auth })
  assert.deepEqual(catalog.data.map(({ id }) => id), ['coder', 'fast'])
  assert.equal(config.providers.company.models.coder.limit.context, 24000)
  assert.equal(config.compaction.buffer, '25%')
  assert.equal(config.providers.company.settings.apiKey, '{env:COMPANY_GATEWAY_KEY}')
  assert.equal(JSON.stringify(config).includes('test-upstream-only'), false)
  const revisionHeader = 'X-Company-Profile-Revision'
  const revisionFromConfig = config.providers.company.headers[revisionHeader]
  const revisionPath = '/opencode/profile/revision'
  assert.match(revisionFromConfig, /^[a-f0-9]{64}$/)
  assert.deepEqual((await request(revisionPath, { auth })).data, { revision: revisionFromConfig })

  assert.equal((await request('/v1/chat/completions', { auth, method: 'POST', body: { model: 'external', messages: [] } })).status, 403)
  const completion = await request('/v1/chat/completions', { auth, method: 'POST', stream: true,
    body: { model: 'coder', messages: [{role: 'user', content: 'hello'}], stream: true, models: ['fallback'], max_tokens: 4096, temperature: 1 } })
  assert.equal(completion.status, 200)
  assert.match(completion.data, /\[DONE\]/)
  assert.deepEqual(received, [{ authorization: 'Bearer test-upstream-only', body: {
    model: 'openai/gpt-4.1-mini', messages: [{role:'user', content:'hello'}], stream: true, temperature: 0.2, max_completion_tokens: 1024,
  } }])

  const connectMcp = async (token, integrationID) => {
    const client = new Client({ name: 'gateway-test', version: '1' })
    const transport = new StreamableHTTPClientTransport(new URL(base + '/mcp'), {
      requestInit: { headers: { Authorization: 'Bearer ' + token, ...(integrationID ? { 'X-Company-MCP-Id': integrationID } : {}) } },
    })
    await client.connect(transport)
    t.after(() => client.close())
    return { client, transport }
  }
  const subscription = new Promise((resolve) => {
    const listen = (req) => {
      if (req.method === 'GET' && req.url === '/mcp' && req.headers.authorization === 'Bearer ' + auth) {
        server.off('request', listen)
        resolve()
      }
    }
    server.on('request', listen)
  })
  const { client, transport } = await connectMcp(auth)
  const changed = new Promise((resolve) => client.setNotificationHandler(ToolListChangedNotificationSchema, resolve))
  await subscription
  const { client: other } = await connectMcp(otherAuth)
  assert.deepEqual((await client.listTools()).tools, [])
  assert.equal((await request('/api/integrations/demo', { session: employee, method: 'PUT', body: { token: 'wrong' } })).status, 422)
  assert.equal((await request('/api/integrations/demo', { session: employee, method: 'PUT', body: { token: 'demo-token' } })).status, 200)
  let notificationTimeout
  try {
    await Promise.race([changed, new Promise((_, reject) => {
      notificationTimeout = setTimeout(() => reject(new Error('MCP tool list notification was not delivered')), 2000)
    })])
  } finally { clearTimeout(notificationTimeout) }
  assert.deepEqual((await client.listTools()).tools.map(({ name }) => name), ['demo_issue'])
  assert.deepEqual((await other.listTools()).tools, [])
  const { data: attached } = await request('/opencode/config', { auth })
  assert.deepEqual(Object.keys(attached.mcp.servers), ['Demo Issues'])
  assert.equal(attached.mcp.servers['Demo Issues'].headers['X-Company-MCP-Id'], 'demo')
  assert.deepEqual((await request('/opencode/config', { auth: otherAuth })).data.mcp.servers, {})
  const { data: sync } = await request(revisionPath, { auth })
  assert.equal(sync.revision, attached.providers.company.headers[revisionHeader])
  assert.notEqual(sync.revision, revisionFromConfig)
  assert.deepEqual((await request(revisionPath, { auth: otherAuth })).data, { revision: revisionFromConfig })
  const { client: scoped, transport: scopedTransport } = await connectMcp(auth, 'demo')
  assert.equal(scoped.getServerVersion().name, 'Demo Issues')
  assert.deepEqual((await scoped.listTools()).tools.map(({ name }) => name), ['demo_issue'])
  const incorrectScope = await fetch(base + '/mcp', {
    headers: { Authorization: 'Bearer ' + auth, 'Mcp-Session-Id': scopedTransport.sessionId },
  })
  assert.equal(incorrectScope.status, 404)
  assert.equal((await request('/api/integrations/demo', { session: admin, method: 'PUT', body: { token: 'demo-token' } })).status, 200)
  const defaultsPath = '/api/admin/integrations/demo/tools'
  const preferencesPath = '/api/integrations/demo/tools'
  const setTool = (path, session, enabled) => request(path, {
    method: 'PUT', session, body: { changes: [{ name: 'issue', enabled }] },
  })
  assert.equal((await setTool(defaultsPath, employee, false)).status, 403)
  assert.equal((await setTool(defaultsPath, admin, false)).status, 200)
  assert.deepEqual((await scoped.listTools()).tools, [])
  assert.deepEqual((await other.listTools()).tools, [])
  assert.equal((await scoped.callTool({ name: 'demo_issue', arguments: { id: 'DEMO-1' } })).isError, true)
  const settings = (await request(preferencesPath, { session: employee })).data.tools[0]
  assert.deepEqual([settings.name, settings.enabledByDefault, settings.enabled], ['issue', false, false])
  assert.equal((await setTool(preferencesPath, employee, true)).status, 200)
  assert.deepEqual((await scoped.listTools()).tools.map(({ name }) => name), ['demo_issue'])
  assert.deepEqual((await other.listTools()).tools, [])
  assert.equal((await setTool(defaultsPath, admin, true)).status, 200)
  const kept = (await setTool(preferencesPath, employee, false)).data.tools[0]
  assert.deepEqual([kept.enabledByDefault, kept.enabled], [true, true])
  assert.deepEqual((await other.listTools()).tools.map(({ name }) => name), ['demo_issue'])
  const call = await client.callTool({ name: 'demo_issue', arguments: { id: 'DEMO-1' } })
  assert.equal(call.isError, undefined)
  assert.match(call.content[0].text, /DEMO-1/)
  assert.equal((await request('/api/integrations/demo', { session: employee, method: 'DELETE' })).status, 200)
  assert.deepEqual((await request('/opencode/config', { auth })).data.mcp.servers, {})
  assert.deepEqual((await request(revisionPath, { auth })).data, { revision: revisionFromConfig })
  assert.equal((await client.callTool({ name: 'demo_issue', arguments: { id: 'DEMO-1' } })).isError, true)

  const crossSession = await fetch(base + '/mcp', { headers: { Authorization: 'Bearer ' + otherAuth, 'Mcp-Session-Id': transport.sessionId } })
  assert.equal(crossSession.status, 404)
  const { data: dashboard } = await request('/api/employee', { session: employee })
  const installed = dashboard.devices[0]
  assert.ok(installed.first_tool)
  assert.ok(installed.first_model)
  assert.equal((await request('/api/devices/' + installed.id, { session: admin, method: 'DELETE' })).status, 404)
  assert.equal((await request('/api/devices/' + installed.id, { session: employee, method: 'DELETE' })).status, 200)
  assert.equal((await request('/opencode/config', { auth })).status, 401)
  assert.equal((await request('/opencode/config', { auth: otherAuth })).status, 200)

  const { data: published } = await request('/api/admin/profile', { session: admin })
  const { plugins: savedPlugins, ...oldClientUpdate } = published
  assert.deepEqual(savedPlugins, profile.plugins)
  const compatible = await publishProfile(oldClientUpdate)
  assert.equal(compatible.status, 200)
  assert.deepEqual(compatible.data.plugins, savedPlugins)
  const updated = await publishProfile({ ...compatible.data, plugins: [{ package: '@company/opencode-review', version: '2.0.0-rc.1' }] })
  assert.equal(updated.status, 200)
  assert.deepEqual((await request('/opencode/config', { auth: otherAuth })).data.plugins, ['@company/opencode-review@2.0.0-rc.1'])
  const removed = await publishProfile({ ...updated.data, plugins: [] })
  assert.equal(removed.status, 200)
  assert.deepEqual((await request('/opencode/config', { auth: otherAuth })).data.plugins ?? [], [])
})
