import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import plugin from '../plugin/index.js'
import { syncProfile } from '../plugin/profile-sync.js'
import { startGateway } from '../test-support/gateway.mjs'

const origin = 'https://gateway.example.test'
const key = `gw_${'K'.repeat(43)}`
const applied = 'a'.repeat(64)
const updated = 'b'.repeat(64)

function mockClock(t) {
  const scheduled = new Map()
  t.mock.method(globalThis, 'setTimeout', (callback, delay) => {
    const timer = { unref() {} }
    scheduled.set(timer, { callback, delay })
    return timer
  })
  t.mock.method(globalThis, 'clearTimeout', (timer) => scheduled.delete(timer))
  return {
    async run(delay) {
      assert.equal(scheduled.size, 1)
      const [[timer, task]] = scheduled
      assert.equal(task.delay, delay)
      scheduled.delete(timer)
      await task.callback()
    },
    delays: () => [...scheduled.values()].map(({ delay }) => delay),
  }
}

function pluginContext({ baseURL = `${origin}/v1/`, value = { type: 'key', key }, connected = true } = {}) {
  const visit = []
  const connection = { id: 'saved-gateway-login' }
  const ctx = {
    provider: { list: async () => ({ data: [{ id: 'company', settings: { baseURL }, headers: { 'X-Company-Profile-Revision': applied } }] }) },
    integration: { connection: {
      active: async (host) => { visit.push(host); return connected ? connection : undefined },
      resolve: async (selected) => { assert.equal(selected, connection); return value },
    } },
  }
  return { ctx, visit }
}

async function configDirectory(t) {
  const directory = await mkdtemp(join(tmpdir(), 'gateway-plugin-'))
  const previous = process.env.OPENCODE_CONFIG_DIR
  process.env.OPENCODE_CONFIG_DIR = directory
  t.after(async () => {
    if (previous === undefined) delete process.env.OPENCODE_CONFIG_DIR
    else process.env.OPENCODE_CONFIG_DIR = previous
    await rm(directory, { recursive: true, force: true })
  })
  return directory
}

test('gateway-status reports only company models and provides an onboarding message for an empty catalog', async (t) => {
  const clock = mockClock(t)
  let command
  let models = [{ id: 'private', providerID: 'personal' }, { id: 'coder', providerID: 'company' }, { id: 'review', providerID: 'company' }]
  const messages = []
  const dispose = await plugin.setup({
    command: { transform: (edit) => edit({ add: (value) => { command = value } }) },
    model: { list: async () => ({ data: models }) },
    session: { synthetic: async (message) => messages.push(message) },
  })
  assert.equal(plugin.id, 'company.gateway')
  assert.equal(command.name, 'gateway-status')
  await command.execute({ sessionID: 'current' })
  models = models.slice(0, 1)
  await command.execute({ sessionID: 'current' })
  assert.deepEqual(messages.map(({ sessionID, resume }) => [sessionID, resume]), [['current', false], ['current', false]])
  assert.match(messages[0].text, /coder, review/)
  assert.doesNotMatch(messages[0].text, /private/)
  assert.match(messages[1].text, /opencode auth login/)
  dispose()
  assert.deepEqual(clock.delays(), [])
})

test('profile sync uses the stored installation key and signals only a new, valid revision', async (t) => {
  const directory = await configDirectory(t)
  const clock = mockClock(t)
  const filename = join(directory, 'opencode.json')
  const contents = '{"existing":true}\n'
  await writeFile(filename, contents)
  const past = new Date('2020-01-01T00:00:00Z')
  await utimes(filename, past, past)
  const { ctx, visit } = pluginContext()
  const results = [Response.json({ revision: applied }), Response.json({ revision: [updated] }), Response.json({ revision: updated })]
  const requests = t.mock.method(globalThis, 'fetch', (url, options) => {
    assert.equal(url, `${origin}/opencode/profile/revision`)
    assert.deepEqual(options.headers, { Authorization: `Bearer ${key}` })
    assert.equal(options.redirect, 'error')
    assert.equal(options.signal.aborted, false)
    return results.shift()
  })

  const stop = syncProfile(ctx)
  try {
    await clock.run(0)
    assert.equal((await stat(filename)).mtimeMs, past.getTime())
    await clock.run(3000)
    assert.equal((await stat(filename)).mtimeMs, past.getTime())
    await clock.run(3000)
    assert.ok((await stat(filename)).mtimeMs > past.getTime())
    assert.equal(await readFile(filename, 'utf8'), contents)
    assert.deepEqual(visit, [origin, origin, origin])
    assert.equal(requests.mock.callCount(), 3)
  } finally { stop() }
  assert.deepEqual(clock.delays(), [])
})

test('profile sync backs off on upstream failures and creates a config signal when needed', async (t) => {
  const directory = await configDirectory(t)
  const clock = mockClock(t)
  await mkdir(join(directory, 'opencode.json'))
  const responses = [new Response('temporarily unavailable', { status: 503 }), new Error('network error'), Response.json({ revision: updated })]
  t.mock.method(globalThis, 'fetch', () => {
    const result = responses.shift()
    if (result instanceof Error) throw result
    return result
  })
  const stop = syncProfile(pluginContext().ctx)
  try {
    await clock.run(0)
    await clock.run(15000)
    await clock.run(15000)
    assert.equal(await readFile(join(directory, 'opencode.jsonc'), 'utf8'), '{}\n')
    assert.deepEqual(clock.delays(), [3000])
  } finally { stop() }
})

test('profile sync skips unsuitable URLs and credentials and cancels an in-flight check on disposal', async (t) => {
  const clock = mockClock(t)
  let networkSignal
  const fetchStub = t.mock.method(globalThis, 'fetch', () => Response.json({ revision: applied }))
  for (const options of [
    { baseURL: 'garbage' }, { baseURL: 'http://gateway.example.test/v1' }, { baseURL: `${origin}/not-v1` },
    { connected: false }, { value: { type: 'oauth', key } }, { value: { type: 'key', key: [key] } },
  ]) {
    const cleanup = syncProfile(pluginContext(options).ctx)
    try { await clock.run(0) } finally { cleanup() }
  }
  assert.equal(fetchStub.mock.callCount(), 0)

  fetchStub.mock.mockImplementation((_url, { signal }) => {
    networkSignal = signal
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
  })
  const cleanup = syncProfile(pluginContext({ baseURL: 'http://127.0.0.1:8080/v1' }).ctx)
  const refresh = clock.run(0)
  try {
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(networkSignal.aborted, false)
  } finally { cleanup() }
  await refresh
  assert.equal(networkSignal.aborted, true)
  assert.deepEqual(clock.delays(), [])
})

test('the manifest login command exchanges browser approval for a device key on stdout', { timeout: 10_000 }, async (t) => {
  const { base, request, login, approve } = await startGateway(t)
  const session = await login()
  const { data: manifest } = await request('/.well-known/opencode')
  assert.equal(manifest.auth.env, 'COMPANY_GATEWAY_KEY')
  assert.deepEqual(manifest.remote_config, {
    url: base + '/opencode/config', headers: { Authorization: 'Bearer {env:COMPANY_GATEWAY_KEY}' },
  })
  const [node, ...args] = manifest.auth.command
  assert.equal(node, 'node')
  const controller = new AbortController()
  t.after(() => controller.abort())
  const child = execFile(process.execPath, args, { env: { ...process.env, GATEWAY_NO_BROWSER: '1' }, signal: controller.signal })
  const exited = once(child, 'close')
  let stderr = '', stdout = ''
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk) => { stderr += chunk })
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk) => { stdout += chunk })
  for await (const _chunk of child.stderr.iterator({ destroyOnReturn: false })) {
    const code = /код ([A-Z2-9]{8})\./.exec(stderr)?.[1]
    if (code) {
      assert.equal((await approve(session, code)).status, 200)
      break
    }
  }
  assert.deepEqual(await exited, [0, null], stderr)
  assert.ok(stderr.includes(base + '/activate'))
  assert.match(stdout, /^gw_[A-Za-z0-9_-]{43}\n$/)
  assert.equal((await request('/opencode/config', { token: stdout.trim() })).status, 200)
})
