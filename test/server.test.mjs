import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createGateway } from '../src/server.mjs'
import { startGateway } from '../test-support/gateway.mjs'

test('gateway startup rejects invalid origins, settings and production credentials', async () => {
  const demo = { DEMO_MODE: 'true', DB_PATH: ':memory:' }
  const production = { PUBLIC_ORIGIN: 'https://gateway.example.test', DB_PATH: ':memory:' }
  await assert.rejects(createGateway({ ...demo, PORT: '0' }), /Invalid numeric environment variable/)
  await assert.rejects(createGateway({ ...demo, PUBLIC_ORIGIN: 'https://gateway.example.test' }), /requires a loopback/)
  await assert.rejects(createGateway({ ...demo, PUBLIC_ORIGIN: 'http://localhost/extra' }), /PUBLIC_ORIGIN must be/)
  await assert.rejects(createGateway({ ...demo, OPENCODE_PLUGIN_SPEC: 'local-plugin' }), /Invalid OPENCODE_PLUGIN_SPEC/)
  await assert.rejects(createGateway({ ...demo, GATEWAY_ENCRYPTION_KEY: 'short' }), /must encode 32 bytes/)
  await assert.rejects(createGateway(production), /OIDC_ISSUER, OIDC_CLIENT_ID, OIDC_CLIENT_SECRET and OPENROUTER_API_KEY are required/)
  await assert.rejects(createGateway({
    ...production, OIDC_ISSUER: 'https://sso.example.test', OIDC_CLIENT_ID: 'gateway',
    OIDC_CLIENT_SECRET: 'test-secret', OPENROUTER_API_KEY: 'test-key',
  }), /GATEWAY_ENCRYPTION_KEY is required/)
})

test('HTTP responses include security headers and distinguish malformed, oversized and unknown requests', async (t) => {
  const { request } = await startGateway(t)
  const health = await request('/healthz')
  assert.equal(health.status, 200)
  assert.deepEqual(health.data, { ok: true })
  assert.equal(health.headers.get('cache-control'), 'no-store')
  assert.equal(health.headers.get('x-content-type-options'), 'nosniff')
  assert.match(health.headers.get('content-security-policy'), /frame-ancestors 'none'/)
  assert.equal(health.headers.get('x-powered-by'), null)
  assert.equal((await request('/')).headers.get('location'), '/onboarding')
  assert.equal((await request('/unknown')).status, 404)
  const bad = await request('/opencode/device/start', { method: 'POST', raw: '{' })
  assert.deepEqual([bad.status, bad.data], [400, { error: { message: 'Некорректный запрос.' } }])
  const oversized = await request('/opencode/device/start', { method: 'POST', body: { label: 'x'.repeat(4 * 1024 * 1024) } })
  assert.deepEqual([oversized.status, oversized.data], [413, { error: { message: 'Запрос слишком большой.' } }])
})
