import assert from 'node:assert/strict'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { registryFromEnv } from '../src/mcp.mjs'
import { startGateway } from '../test-support/gateway.mjs'

const upstreamURL = 'https://mcp.example.test/service'
const adapter = { id: 'work-items', name: 'Demo Issues', url: upstreamURL }

test('external MCP paginates tools, calls them with the employee token and closes upstream sessions', async (t) => {
  const calls = []
  const originalFetch = globalThis.fetch
  const tool = (name) => ({ name, inputSchema: { type: 'object' } })
  let nextSession = 0
  t.mock.method(globalThis, 'fetch', (url, init) => {
    if (String(url) !== upstreamURL) return originalFetch(url, init)
    assert.equal(init.redirect, 'error')
    const headers = new Headers(init.headers)
    const session = headers.get('mcp-session-id')
    const authorization = headers.get('authorization')
    const rpc = init.body ? JSON.parse(init.body) : undefined
    calls.push({ method: init.method, session, authorization, rpc })
    if (authorization !== 'Bearer personal-mcp-token') return new Response(null, { status: 401 })
    if (init.method === 'DELETE') return new Response(null, { status: 204 })
    if (init.method === 'GET') return new Response(null, { status: 405 })
    if (rpc.id === undefined) return new Response(null, { status: 202 })
    const reply = (result, headers) => Response.json({ jsonrpc: '2.0', id: rpc.id, result }, { headers })
    if (rpc.method === 'initialize') {
      return reply({ protocolVersion: rpc.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'Upstream', version: '1' } },
        { 'Mcp-Session-Id': `upstream-${++nextSession}` })
    }
    if (rpc.method === 'tools/list') {
      return rpc.params?.cursor === 'page-2'
        ? reply({ tools: [tool('list'), tool('same_name'), tool('invalid.name'), tool('x'.repeat(50))] })
        : reply({ tools: [tool('get-item'), tool('same-name')], nextCursor: 'page-2' })
    }
    assert.equal(rpc.method, 'tools/call')
    return reply({ content: [{ type: 'text', text: `Upstream item ${rpc.params.arguments.id}` }] })
  })

  const { base, login, pair, request } = await startGateway(t, { MCP_CATALOG: JSON.stringify([adapter]) })
  const employee = await login()
  const admin = await login('admin')
  const integration = '/api/integrations/' + adapter.id
  const settings = integration + '/tools'
  assert.equal((await request(settings, { session: employee })).status, 409)
  assert.equal((await request('/api/admin/integrations/' + adapter.id + '/tools', { session: admin })).status, 409)
  assert.equal((await request(integration, { method: 'PUT', session: employee, body: { token: 'contains space' } })).status, 400)
  assert.equal((await request(integration, { method: 'PUT', session: employee, body: { token: 'wrong' } })).status, 422)
  assert.equal((await request(integration, { method: 'PUT', session: employee, body: { token: 'personal-mcp-token' } })).status, 200)
  assert.deepEqual((await request(settings, { session: employee })).data.tools.map(({ name }) => name), ['get-item', 'list'])
  assert.equal((await request(settings, { method: 'PUT', session: employee, body: { changes: [{ name: 'gone', enabled: true }] } })).status, 409)
  assert.equal((await request(settings, { method: 'PUT', session: employee, body: { changes: Array(2).fill({ name: 'list', enabled: true }) } })).status, 400)

  const token = await pair(employee)
  const headers = { Authorization: `Bearer ${token}`, 'X-Company-MCP-Id': adapter.id }
  const config = (await request('/opencode/config', { token })).data
  assert.deepEqual(Object.keys(config.mcp.servers), ['Demo Issues (work-items)'])
  assert.match(config.mcp.servers['Demo Issues (work-items)'].headers.Authorization, /\{env:COMPANY_GATEWAY_KEY\}/)
  const client = new Client({ name: 'external-mcp-test', version: '1' })
  const transport = new StreamableHTTPClientTransport(new URL(base + '/mcp'), { requestInit: { headers } })
  try {
    await client.connect(transport)
    assert.equal(client.getServerVersion().name, adapter.name)
    assert.deepEqual((await client.listTools()).tools.map(({ name }) => name), ['work_items_get_item', 'work_items_list'])
    const result = await client.callTool({ name: 'work_items_get_item', arguments: { id: 'W-1' } })
    assert.deepEqual(result.content, [{ type: 'text', text: 'Upstream item W-1' }])
    const dispatched = calls.find(({ rpc }) => rpc?.method === 'tools/call')
    assert.equal(dispatched.authorization, 'Bearer personal-mcp-token')
    assert.deepEqual(dispatched.rpc.params, { name: 'get-item', arguments: { id: 'W-1' } })
    assert.ok(calls.some(({ rpc }) => rpc?.params?.cursor === 'page-2'))
    for (let id = 1; id <= nextSession; id++) {
      assert.ok(calls.some(({ method, session }) => method === 'DELETE' && session === `upstream-${id}`))
    }
    assert.ok((await request('/api/employee', { session: employee })).data.devices[0].first_tool)
    assert.equal((await request('/mcp', { token, headers: { Origin: 'https://different.example.test' } })).status, 403)

    assert.equal((await request('/api/admin/integrations/' + adapter.id, { method: 'PUT', session: admin, body: { enabled: false } })).status, 200)
    assert.deepEqual((await request('/opencode/config', { token })).data.mcp.servers, {})
    assert.equal((await request('/mcp', { token, headers: { ...headers, 'Mcp-Session-Id': transport.sessionId } })).status, 404)
  } finally {
    await client.close()
  }
})

test('catalog entries and encrypted demo connections survive a restart with the stored key', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'gateway-restart-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const DB_PATH = join(directory, 'db', 'gateway.sqlite')
  let employee, admin, token
  await t.test('publish a catalog entry and connect demo MCP', async (child) => {
    const { login, pair, request } = await startGateway(child, { DB_PATH })
    employee = await login()
    admin = await login('admin')
    token = await pair(employee)
    const added = await request('/api/admin/integrations', { method: 'POST', session: admin, body: { ...adapter, name: 'Persisted Issues' } })
    assert.equal(added.status, 201)
    assert.equal((await request('/api/integrations/demo', { method: 'PUT', session: employee, body: { token: 'demo-token' } })).status, 200)
    assert.equal((await stat(DB_PATH + '.key')).size, 32)
    if (process.platform !== 'win32') assert.equal((await stat(DB_PATH + '.key')).mode & 0o777, 0o600)
  })
  await t.test('reuse the persisted destination and decrypt the token', async (child) => {
    const { base, request } = await startGateway(child, { DB_PATH, MCP_CATALOG: JSON.stringify([{ ...adapter, url: 'https://different.example.test/mcp' }]) })
    const { data } = await request('/api/admin/profile', { session: admin })
    assert.deepEqual(data.integrations.find(({ id }) => id === adapter.id), { ...adapter, name: 'Persisted Issues', description: '', enabled: true })
    assert.equal((await request('/api/integrations/demo/tools', { session: employee })).data.tools[0].name, 'issue')
    const { data: config } = await request('/opencode/config', { token })
    assert.equal(config.mcp.servers['Demo Issues'].url, base + '/mcp')
  })
})

test('MCP catalog configuration rejects invalid entries and duplicate IDs', () => {
  const parseCatalog = (items) => registryFromEnv({ MCP_CATALOG: JSON.stringify(items) }, true)
  assert.deepEqual([...parseCatalog([adapter]).keys()], ['demo', 'work-items'])
  assert.throws(() => parseCatalog({}), /MCP_CATALOG must be an array/)
  for (const entry of [
    null, { ...adapter, id: 'demo' }, { ...adapter, id: undefined }, { ...adapter, id: ['work-items'] },
    { ...adapter, name: '' }, { ...adapter, url: 'http://mcp.example.test/service' },
    { ...adapter, url: upstreamURL + '#fragment' }, { ...adapter, url: 'https://user:pass@mcp.example.test/service' },
  ]) {
    assert.throws(() => parseCatalog([entry]), /Invalid MCP_CATALOG entry/)
  }
  assert.throws(() => parseCatalog([adapter, adapter]), /Invalid MCP_CATALOG entry/)
})
