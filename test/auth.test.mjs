import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { test } from 'node:test'
import { startGateway } from '../test-support/gateway.mjs'

test('browser sessions restrict redirects, require CSRF and expire independently of device keys', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const { request, login, pair } = await startGateway(t)
  const loginRedirect = await request('/auth/login?next=https://example.test')
  assert.equal(loginRedirect.headers.get('location'), '/login?next=%2Femployee')
  assert.equal((await request('/auth/demo', { method: 'POST', headers: { Origin: 'https://example.test' } })).status, 403)
  const signIn = await request('/auth/demo', { method: 'POST', body: { next: '/activate' } })
  assert.equal(signIn.headers.get('location'), '/activate')
  assert.match(signIn.headers.get('set-cookie'), /Path=\/;.*HttpOnly; SameSite=Lax/)
  const session = await login()
  const token = await pair(session)
  assert.equal((await request('/auth/logout', { method: 'POST', session: { cookie: session.cookie } })).status, 403)
  assert.equal((await request('/api/employee', { session })).status, 200)
  const signOut = await request('/auth/logout', { method: 'POST', session })
  assert.equal(signOut.status, 200)
  assert.match(signOut.headers.get('set-cookie'), /^gateway_browser=;/)
  assert.equal((await request('/api/session', { session })).data.user, null)
  assert.equal((await request('/api/employee', { session })).status, 401)
  assert.equal((await request('/v1/models', { token })).status, 200)

  const anotherSession = await login()
  t.mock.timers.tick(28_800_000)
  assert.equal((await request('/api/session', { session: anotherSession })).data.user, null)
  assert.equal((await request('/v1/models', { token })).status, 200)
})

test('device approval is one-time, poll-limited and respects pairing and token expiration', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const { request, login, begin, approve, exchange } = await startGateway(t, { DEVICE_TTL_SECONDS: '15' })
  const employee = await login()
  const admin = await login('admin')
  const { data: device } = await begin('  ' + 'A'.repeat(90) + '  ')
  assert.equal(device.expires_in, 600)
  assert.equal(device.interval, 2)
  assert.match(device.user_code, /^[BCDFGHJKLMNPQRSTVWXYZ2-9]{8}$/)
  assert.equal((await exchange('invalid')).status, 400)
  assert.deepEqual((await exchange(device.device_code)).data, { error: 'authorization_pending' })
  assert.equal((await approve(employee, 'invalid')).status, 400)
  const formatted = `${device.user_code.slice(0, 4)}-${device.user_code.slice(4)}`.toLowerCase()
  assert.equal((await approve(employee, ` ${formatted} `)).status, 200)
  assert.equal((await approve(admin, device.user_code)).status, 404)
  const early = await exchange(device.device_code)
  assert.equal(early.status, 429)
  assert.deepEqual(early.data, { error: 'slow_down' })

  t.mock.timers.tick(2_000)
  const results = await Promise.all([exchange(device.device_code), exchange(device.device_code)])
  const granted = results.find(({ status }) => status === 200)
  assert.ok(granted)
  assert.deepEqual(results.filter(({ status }) => status !== 200).map(({ data }) => data), [{ error: 'expired_token' }])
  assert.match(granted.data.access_token, /^gw_[A-Za-z0-9_-]{43}$/)
  assert.equal(granted.data.expires_in, 15)
  const devices = (await request('/api/employee', { session: employee })).data.devices
  assert.equal(devices.length, 1)
  assert.equal(devices[0].label, 'A'.repeat(80))
  assert.deepEqual((await request('/api/employee', { session: admin })).data.devices, [])

  t.mock.timers.tick(15_000)
  const expired = await request('/v1/models', { token: granted.data.access_token })
  assert.equal(expired.status, 401)
  assert.equal(expired.headers.get('www-authenticate'), 'Bearer')
  assert.deepEqual((await request('/api/employee', { session: employee })).data.devices, [])
  const { data: abandoned } = await begin()
  t.mock.timers.tick(600_000)
  assert.equal((await approve(employee, abandoned.user_code)).status, 404)
  assert.deepEqual((await exchange(abandoned.device_code)).data, { error: 'expired_token' })
})

test('corporate OIDC validates state, PKCE and nonce before granting access by group or subject', async (t) => {
  const issuer = 'https://sso.example.test'
  const origin = 'https://gateway.example.test'
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const subjects = new Map()
  const fetchOriginal = globalThis.fetch
  t.mock.method(globalThis, 'fetch', (url, options) => {
    if (!String(url).startsWith(issuer + '/')) return fetchOriginal(url, options)
    if (String(url) === issuer + '/.well-known/openid-configuration') {
      return Response.json({ issuer, authorization_endpoint: issuer + '/authorize', token_endpoint: issuer + '/token' })
    }
    assert.equal(String(url), issuer + '/token')
    assert.equal(options.method, 'POST')
    const params = new URLSearchParams(options.body)
    assert.equal(params.get('grant_type'), 'authorization_code')
    assert.equal(params.get('redirect_uri'), origin + '/auth/callback')
    const { challenge, nonce, claims } = subjects.get(params.get('code'))
    assert.equal(createHash('sha256').update(params.get('code_verifier')).digest('base64url'), challenge)
    const timestamp = Math.floor(Date.now() / 1000)
    const idToken = [{ alg: 'RS256' }, { iss: issuer, aud: 'gateway', nonce, iat: timestamp, exp: timestamp + 300, ...claims }]
      .map((part) => Buffer.from(JSON.stringify(part)).toString('base64url')).join('.')
    const signature = sign('sha256', Buffer.from(idToken), privateKey).toString('base64url')
    return Response.json({ token_type: 'Bearer', access_token: 'test-idp-token', id_token: `${idToken}.${signature}` })
  })
  const { request } = await startGateway(t, {
    DEMO_MODE: 'false', PUBLIC_ORIGIN: origin, OIDC_ISSUER: issuer, OIDC_CLIENT_ID: 'gateway', OIDC_CLIENT_SECRET: 'test-secret',
    OIDC_ADMIN_GROUP: 'gateway-admins', OIDC_ADMIN_SUBJECTS: ' configured-admin ',
    OPENROUTER_API_KEY: 'test-key', GATEWAY_ENCRYPTION_KEY: Buffer.alloc(32, 42).toString('base64'),
  })

  assert.equal((await request('/auth/demo', { method: 'POST' })).status, 404)
  assert.equal((await request('/auth/callback?state=unknown')).status, 401)
  async function authorize(code, claims, next = '/admin') {
    const login = await request('/auth/login?next=' + encodeURIComponent(next))
    assert.equal(login.status, 302)
    const authorizeURL = new URL(login.headers.get('location'))
    const params = authorizeURL.searchParams
    assert.equal(authorizeURL.origin + authorizeURL.pathname, issuer + '/authorize')
    assert.equal(params.get('redirect_uri'), origin + '/auth/callback')
    assert.equal(params.get('code_challenge_method'), 'S256')
    const rawCookie = login.headers.get('set-cookie')
    assert.match(rawCookie, /HttpOnly; Secure; SameSite=Lax/)
    const session = { cookie: rawCookie.split(';')[0] }
    const state = params.get('state')
    assert.equal((await request(`/auth/callback?state=mismatch&code=${code}`, { session })).status, 401)
    subjects.set(code, { challenge: params.get('code_challenge'), nonce: params.get('nonce'), claims })
    const callback = `/auth/callback?state=${state}&code=${code}`
    const result = await request(callback, { session })
    assert.equal((await request(callback, { session })).status, 401)
    return result
  }

  for (const [sub, claims, name, admin] of [
    ['employee', { preferred_username: 'Employee', groups: ['dev'] }, 'Employee', false],
    ['group-admin', { name: 'Group admin', groups: ['dev', 'gateway-admins'] }, 'Group admin', true],
    ['configured-admin', { groups: 'gateway-admins' }, 'configured-admin', true],
  ]) {
    const callback = await authorize(sub, { sub, ...claims })
    assert.equal(callback.status, 302)
    assert.equal(callback.headers.get('location'), '/admin')
    const browserCookie = callback.headers.getSetCookie().find((cookie) => cookie.startsWith('gateway_browser='))
    assert.match(browserCookie, /HttpOnly; Secure; SameSite=Lax/)
    const session = { cookie: browserCookie.split(';')[0] }
    assert.deepEqual((await request('/api/session', { session })).data.user, { name, admin })
    assert.equal((await request('/api/admin/profile', { session })).status, admin ? 200 : 403)
  }
  const invalid = await authorize('bad-nonce', { sub: 'employee', nonce: 'different' })
  assert.equal(invalid.status, 401)
  assert.equal(invalid.headers.getSetCookie().some((cookie) => cookie.startsWith('gateway_browser=')), false)
})
