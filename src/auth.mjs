import { randomUUID } from 'node:crypto'
import * as oidc from 'openid-client'
import { digest, now, secret, userCode } from './store.mjs'
import { InputError } from './profile.mjs'

function cookie(req, name) {
  return req.get('cookie')?.match(new RegExp(`(?:^|; *)${name}=([A-Za-z0-9_-]+)(?:;|$)`))?.[1]
}

export async function installAuth(app, store, config) {
  const { origin, demo, env } = config
  const cookieOptions = { sameSite: 'lax', secure: origin.startsWith('https:'), httpOnly: true, path: '/' }
  const idp = demo ? undefined : await oidc.discovery(new URL(env.OIDC_ISSUER), env.OIDC_CLIENT_ID, env.OIDC_CLIENT_SECRET)
  const redirectURI = `${origin}/auth/callback`
  const admins = new Set((env.OIDC_ADMIN_SUBJECTS ?? '').split(',').map((v) => v.trim()).filter(Boolean))
  const nextPage = (value) => ['/activate', '/onboarding', '/admin', '/employee'].includes(value) ? value : '/employee'

  function signIn(res, user) {
    const token = secret()
    store.run('INSERT INTO browser VALUES (?, ?, ?, ?)', digest(token), JSON.stringify(user), secret(), now() + 28800)
    res.cookie('gateway_browser', token, { ...cookieOptions, maxAge: 28800000 })
  }
  app.use((req, _res, next) => {
    const token = cookie(req, 'gateway_browser')
    const session = token && store.get('SELECT user, csrf FROM browser WHERE hash=? AND expires>?', digest(token), now())
    if (session) req.browser = { user: JSON.parse(session.user), csrf: session.csrf, hash: digest(token) }
    next()
  })
  app.get('/auth/login', async (req, res) => {
    const next = nextPage(req.query.next)
    if (demo) return res.redirect(`/login?next=${encodeURIComponent(next)}`)
    const state = secret()
    const nonce = oidc.randomNonce()
    const verifier = oidc.randomPKCECodeVerifier()
    const challenge = await oidc.calculatePKCECodeChallenge(verifier)
    store.run('INSERT INTO oidc VALUES (?, ?, ?)', digest(state), JSON.stringify({ nonce, verifier, next }), now() + 600)
    res.cookie('gateway_oidc', state, { ...cookieOptions, maxAge: 600000 })
    res.redirect(oidc.buildAuthorizationUrl(idp, {
      redirect_uri: redirectURI, scope: 'openid profile email', state, nonce,
      code_challenge: challenge, code_challenge_method: 'S256',
    }).href)
  })
  app.get('/auth/callback', async (req, res) => {
    if (demo) throw new InputError('OIDC включается в корпоративном режиме.', 404)
    const state = cookie(req, 'gateway_oidc')
    if (!state || req.query.state !== state) throw new InputError('Срок входа истёк. Начните снова.', 401)
    const row = store.get('DELETE FROM oidc WHERE hash=? AND expires>? RETURNING data', digest(state), now())
    if (!row) throw new InputError('Срок входа истёк. Начните снова.', 401)
    res.clearCookie('gateway_oidc', cookieOptions)
    const { nonce, verifier, next } = JSON.parse(row.data)
    let claims
    try {
      const tokens = await oidc.authorizationCodeGrant(idp, new URL(redirectURI + new URL(req.originalUrl, origin).search), {
        pkceCodeVerifier: verifier, expectedState: state, expectedNonce: nonce, idTokenExpected: true,
      })
      claims = tokens.claims()
    } catch { throw new InputError('Корпоративный провайдер отклонил вход. Начните снова.', 401) }
    if (!claims?.sub) throw new InputError('Корпоративный провайдер не вернул идентификатор.', 401)
    const group = env.OIDC_ADMIN_GROUP
    const admin = admins.has(claims.sub) || Boolean(group && Array.isArray(claims.groups) && claims.groups.includes(group))
    signIn(res, { id: digest(`${env.OIDC_ISSUER}|${claims.sub}`), name: claims.name ?? claims.preferred_username ?? claims.sub, admin })
    res.redirect(next)
  })
  app.post('/auth/demo', (req, res) => {
    if (!demo) throw new InputError('Страница недоступна.', 404)
    if (req.get('origin') !== origin) throw new InputError('Откройте кабинет по настроенному адресу gateway.', 403)
    const admin = req.body?.role === 'admin'
    signIn(res, { id: admin ? 'demo-admin' : 'demo-employee', name: admin ? 'Администратор' : 'Алексей Смирнов', admin })
    res.redirect(nextPage(req.body?.next))
  })
  app.post('/auth/logout', browser, csrf, (req, res) => {
    store.run('DELETE FROM browser WHERE hash=?', req.browser.hash)
    res.clearCookie('gateway_browser', cookieOptions)
    res.json({ ok: true })
  })
  app.post('/opencode/device/start', (req, res) => {
    store.run('DELETE FROM pairing WHERE expires<=?', now())
    store.run('DELETE FROM browser WHERE expires<=?', now())
    store.run('DELETE FROM oidc WHERE expires<=?', now())
    if (store.get('SELECT count(*) AS total FROM pairing').total >= 1000) throw new InputError('Слишком много ожидающих заявок.', 429)
    const label = typeof req.body?.label === 'string' ? req.body.label.trim().slice(0, 80) : ''
    const code = userCode()
    const deviceCode = secret()
    store.run('INSERT INTO pairing (hash, code, label, expires) VALUES (?, ?, ?, ?)', digest(deviceCode), code, label || 'OpenCode', now() + 600)
    const verificationURI = `${origin}/activate`
    res.json({
      device_code: deviceCode, user_code: code, verification_uri: verificationURI,
      verification_uri_complete: `${verificationURI}#code=${code}`,
      expires_in: 600, interval: 2,
    })
  })
  app.post('/api/activate', browser, csrf, (req, res) => {
    const code = String(req.body?.code ?? '').trim().toUpperCase().replaceAll('-', '')
    if (!/^[A-Z2-9]{8}$/.test(code)) throw new InputError('Введите восьмизначный код из терминала.')
    const result = store.run('UPDATE pairing SET user_id=? WHERE code=? AND expires>? AND user_id IS NULL', req.browser.user.id, code, now())
    if (!result.changes) throw new InputError('Код истёк, уже подтверждён или введён с ошибкой.', 404)
    res.json({ ok: true })
  })
  app.post('/opencode/device/token', (req, res) => {
    const value = req.body?.device_code
    if (typeof value !== 'string' || value.length !== 43) throw new InputError('Недействительный код устройства.')
    const hash = digest(value)
    const outcome = store.transaction(() => {
      const pending = store.get('SELECT * FROM pairing WHERE hash=? AND expires>?', hash, now())
      if (!pending) return { status: 400, body: { error: 'expired_token' } }
      if (pending.last_poll > now() - 2) return { status: 429, body: { error: 'slow_down' } }
      store.run('UPDATE pairing SET last_poll=? WHERE hash=?', now(), hash)
      if (!pending.user_id) return { status: 400, body: { error: 'authorization_pending' } }
      const token = `gw_${secret()}`
      const expires = now() + config.deviceTTL
      store.run('INSERT INTO devices (id, hash, user_id, label, created, expires) VALUES (?,?,?,?,?,?)',
        randomUUID(), digest(token), pending.user_id, pending.label, now(), expires)
      store.run('DELETE FROM pairing WHERE hash=?', hash)
      return { status: 200, body: { access_token: token, token_type: 'Bearer', expires_in: config.deviceTTL } }
    })
    res.status(outcome.status).json(outcome.body)
  })
  return function device(req, res, next) {
    const token = req.get('authorization')?.match(/^Bearer (gw_[A-Za-z0-9_-]{43})$/i)?.[1]
    const row = token && store.get('SELECT * FROM devices WHERE hash=? AND expires>? AND revoked IS NULL', digest(token), now())
    if (!row) return res.set('WWW-Authenticate', 'Bearer').status(401).json({ error: { message: 'Подключите OpenCode через браузер.' } })
    req.device = row
    next()
  }
}

export function browser(req, _res, next) {
  if (!req.browser) throw new InputError('Войдите в кабинет.', 401)
  next()
}
export function csrf(req, _res, next) {
  if (req.get('x-csrf-token') !== req.browser?.csrf) throw new InputError('Обновите страницу и повторите действие.', 403)
  next()
}
export function admin(req, _res, next) {
  if (!req.browser.user.admin) throw new InputError('Доступно администратору.', 403)
  next()
}
