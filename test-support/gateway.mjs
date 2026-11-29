import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { createGateway } from '../src/server.mjs'

export async function listen(server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return `http://127.0.0.1:${server.address().port}`
}

export function stop(server) {
  return new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve())
    server.closeAllConnections()
  })
}

export async function startGateway(t, env = {}) {
  const server = createServer()
  const base = await listen(server)
  let gateway
  t.after(async () => {
    await stop(server)
    gateway?.close()
  })
  gateway = await createGateway({ DEMO_MODE: 'true', DB_PATH: ':memory:', PUBLIC_ORIGIN: base, ...env })
  server.on('request', gateway.app)

  async function request(path, { method, body, raw, session, token, headers } = {}) {
    const response = await fetch(base + path, {
      method, redirect: 'manual', body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
      headers: {
        Origin: gateway.config.origin,
        ...(body !== undefined || raw !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(session ? { Cookie: session.cookie, ...(session.csrf ? { 'X-CSRF-Token': session.csrf } : {}) } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
    })
    const data = response.headers.get('content-type')?.includes('application/json') ? await response.json() : await response.text()
    return { status: response.status, headers: response.headers, data }
  }

  async function login(role = 'employee') {
    const response = await request('/auth/demo', { method: 'POST', body: { role } })
    assert.equal(response.status, 302)
    const cookie = response.headers.get('set-cookie').split(';')[0]
    const { data } = await request('/api/session', { session: { cookie } })
    assert.ok(data.csrf)
    return { cookie, csrf: data.csrf }
  }

  const begin = (label) => request('/opencode/device/start', { method: 'POST', body: { label } })
  const approve = (session, code) => request('/api/activate', { method: 'POST', session, body: { code } })
  const exchange = (deviceCode) => request('/opencode/device/token', { method: 'POST', body: { device_code: deviceCode } })
  async function pair(session, label) {
    const { data } = await begin(label)
    assert.equal((await approve(session, data.user_code)).status, 200)
    const token = await exchange(data.device_code)
    assert.equal(token.status, 200)
    return token.data.access_token
  }

  return { base, request, login, begin, approve, exchange, pair }
}
