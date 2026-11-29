import { randomBytes } from 'node:crypto'
import { readFileSync, writeFileSync, chmodSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import express from 'express'
import { admin, browser, csrf, installAuth } from './auth.mjs'
import { installInference } from './inference.mjs'
import { installMcp, registryFromEnv } from './mcp.mjs'
import { credential, initialProfile, InputError, renderProfile, validateProfile } from './profile.mjs'
import { digest, now, openStore } from './store.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const login = readFileSync(new URL('../plugin/login.mjs', import.meta.url), 'utf8')
const portNumber = (value, fallback) => {
  const result = Number(value ?? fallback)
  if (!Number.isSafeInteger(result) || result < 1) throw new Error('Invalid numeric environment variable')
  return result
}
function encryptionKey(env, file, demo) {
  if (env.GATEWAY_ENCRYPTION_KEY) {
    const key = Buffer.from(env.GATEWAY_ENCRYPTION_KEY, 'base64')
    if (key.length !== 32) throw new Error('GATEWAY_ENCRYPTION_KEY must encode 32 bytes')
    return key
  }
  if (!demo) throw new Error('GATEWAY_ENCRYPTION_KEY is required')
  if (file === ':memory:') return randomBytes(32)
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  const filename = `${file}.key`
  try { writeFileSync(filename, randomBytes(32), { mode: 0o600, flag: 'wx' }) }
  catch (error) { if (error.code !== 'EEXIST') throw error }
  chmodSync(filename, 0o600)
  const key = readFileSync(filename)
  if (key.length !== 32) throw new Error('Stored encryption key is invalid. Restore the original key.')
  return key
}

export async function createGateway(env = process.env) {
  const demo = env.DEMO_MODE === 'true'
  const port = portNumber(env.PORT, 8080)
  const url = new URL(env.PUBLIC_ORIGIN ?? `http://127.0.0.1:${port}`)
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (demo && !loopback) throw new Error('Demo mode requires a loopback PUBLIC_ORIGIN')
  if ((url.protocol !== 'https:' && !(demo && url.protocol === 'http:' && loopback))
    || url.href !== url.origin + '/') throw new Error('PUBLIC_ORIGIN must be an HTTPS origin or a loopback demo origin')
  if (!demo && (!env.OIDC_ISSUER || !env.OIDC_CLIENT_ID || !env.OIDC_CLIENT_SECRET || !env.OPENROUTER_API_KEY)) {
    throw new Error('OIDC_ISSUER, OIDC_CLIENT_ID, OIDC_CLIENT_SECRET and OPENROUTER_API_KEY are required')
  }
  const plugin = env.OPENCODE_PLUGIN_SPEC ?? ''
  if (plugin && !/^@[a-z0-9-]+\/[a-z0-9._-]+@(?:\^[0-9]+(?:\.[0-9]+){0,2}|latest)$/.test(plugin)) throw new Error('Invalid OPENCODE_PLUGIN_SPEC')
  const config = {
    demo, env, port, origin: url.origin, plugin,
    openRouterKey: env.OPENROUTER_API_KEY,
    chatURL: env.OPENROUTER_CHAT_URL ?? 'https://openrouter.ai/api/v1/chat/completions',
    deviceTTL: portNumber(env.DEVICE_TTL_SECONDS, 2592000),
    registry: registryFromEnv(env, demo),
  }
  const app = express()
  app.disable('x-powered-by')
  app.use((_req, res, next) => {
    res.set({
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin',
      'Content-Security-Policy': "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    })
    next()
  })
  app.use(express.json({ limit: '4mb' }))
  app.use(express.urlencoded({ extended: false, limit: '8kb' }))
  app.get('/healthz', (_req, res) => res.json({ ok: true }))
  const dbFile = env.DB_PATH ?? './data/gateway.sqlite'
  const store = openStore(dbFile, encryptionKey(env, dbFile, demo))
  if (!store.read('profile')) store.write('profile', { ...validateProfile(initialProfile, config.origin), revision: 1 })
  const device = await installAuth(app, store, config)
  const mcp = installMcp(app, store, config, device)
  installInference(app, store, config, device)

  app.get('/.well-known/opencode', (_req, res) => {
    res.json({
      auth: { command: ['node', '--input-type=module', '-e', login, config.origin], env: 'COMPANY_GATEWAY_KEY' },
      remote_config: { url: `${config.origin}/opencode/config`, headers: { Authorization: `Bearer ${credential}` } },
    })
  })
  function clientProfile(userID) {
    const profile = store.read('profile')
    const connections = mcp.connected(userID)
    const revision = digest(JSON.stringify([profile.revision, connections]))
    return { profile, connections, revision }
  }
  app.get('/opencode/config', device, (req, res) => {
    const { profile, connections, revision } = clientProfile(req.device.user_id)
    res.json(renderProfile(profile, config.origin, connections, revision))
  })
  app.get('/opencode/profile/revision', device, (req, res) => {
    res.json({ revision: clientProfile(req.device.user_id).revision })
  })
  app.get('/api/session', (req, res) => {
    res.json({
      user: req.browser ? { name: req.browser.user.name, admin: req.browser.user.admin } : null,
      csrf: req.browser?.csrf, demo, origin: config.origin, plugin, inference: config.openRouterKey ? 'OpenRouter' : 'Демо',
    })
  })
  app.get('/api/employee', browser, (req, res) => {
    const userID = req.browser.user.id
    const devices = store.all(`SELECT id,label,created,expires,first_model,first_tool
      FROM devices WHERE user_id=? AND revoked IS NULL AND expires>? ORDER BY created DESC`, userID, now())
    const profile = store.read('profile')
    res.json({ devices, integrations: mcp.list(userID), models: profile.models.map(({ id, name, context }) => ({ id, name, context })), defaultModel: profile.defaultModel })
  })
  app.delete('/api/devices/:id', browser, csrf, (req, res) => {
    const { id } = req.params
    const result = store.run('UPDATE devices SET revoked=? WHERE id=? AND user_id=? AND revoked IS NULL', now(), id, req.browser.user.id)
    if (!result.changes) throw new InputError('Устройство не найдено.', 404)
    mcp.revoke(id)
    res.json({ ok: true })
  })
  app.put('/api/integrations/:id', browser, csrf, async (req, res) => {
    await mcp.save(req.browser.user.id, req.params.id, req.body?.token)
    res.json({ ok: true })
  })
  app.delete('/api/integrations/:id', browser, csrf, (req, res) => {
    mcp.remove(req.browser.user.id, req.params.id)
    res.json({ ok: true })
  })
  app.get('/api/integrations/:id/tools', browser, async (req, res) => {
    res.json({ tools: await mcp.toolSettings(req.browser.user.id, req.params.id, false) })
  })
  app.put('/api/integrations/:id/tools', browser, csrf, async (req, res) => {
    res.json({ tools: await mcp.setToolSettings(req.browser.user.id, req.params.id, false, req.body?.changes) })
  })
  app.get('/api/admin/profile', browser, admin, (_req, res) => {
    const profile = store.read('profile')
    res.json({ ...profile, plugins: profile.plugins ?? [], effective: renderProfile(profile, config.origin), integrations: mcp.catalog() })
  })
  app.put('/api/admin/profile', browser, admin, csrf, (req, res) => {
    const profile = store.transaction(() => {
      const previous = store.read('profile')
      if (req.body?.revision !== previous.revision) throw new InputError('Другой администратор обновил профиль. Перезагрузите страницу.', 409)
      const input = { ...req.body, plugins: req.body.plugins === undefined ? previous.plugins ?? [] : req.body.plugins }
      const next = validateProfile(input, config.origin, config.plugin)
      const updated = { ...next, revision: previous.revision + 1 }
      store.write('profile', updated)
      return updated
    })
    res.json({ ...profile, effective: renderProfile(profile, config.origin), integrations: mcp.catalog() })
  })
  app.post('/api/admin/integrations', browser, admin, csrf, (req, res) => {
    res.status(201).json(mcp.add(req.body))
  })
  app.get('/api/admin/integrations/:id/tools', browser, admin, async (req, res) => {
    res.json({ tools: await mcp.toolSettings(req.browser.user.id, req.params.id, true) })
  })
  app.put('/api/admin/integrations/:id/tools', browser, admin, csrf, async (req, res) => {
    res.json({ tools: await mcp.setToolSettings(req.browser.user.id, req.params.id, true, req.body?.changes) })
  })
  app.put('/api/admin/integrations/:id', browser, admin, csrf, (req, res) => {
    mcp.toggle(req.params.id, req.body?.enabled)
    res.json({ ok: true })
  })
  for (const filename of ['install.sh', 'install.ps1']) {
    app.get(`/downloads/${filename}`, (_req, res) => res.download(resolve(root, filename)))
  }
  app.use('/assets', express.static(resolve(root, 'public'), { index: false }))
  app.get('/', (_req, res) => res.redirect('/onboarding'))
  app.get(['/employee', '/admin', '/onboarding', '/activate', '/login'], (_req, res) => res.sendFile(resolve(root, 'public/index.html')))
  app.use((_req, res) => res.status(404).json({ error: { message: 'Маршрут не найден.' } }))
  app.use((error, _req, res, next) => {
    if (res.headersSent) return next(error)
    const status = error instanceof InputError ? error.status : error.status === 400 || error.status === 413 ? error.status : 500
    if (status === 500) console.error('Gateway request failed:', error.name)
    res.status(status).json({ error: { message: error instanceof InputError ? error.message : status === 413 ? 'Запрос слишком большой.' : status === 400 ? 'Некорректный запрос.' : 'Gateway не смог обработать запрос.' } })
  })
  return { app, config, close: () => { mcp.close(); store.close() } }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const gateway = await createGateway()
  const server = gateway.app.listen(gateway.config.port, process.env.BIND_HOST ?? '127.0.0.1', () => {
    console.log(`OpenCode Gateway: ${gateway.config.origin}`)
  })
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => {
    const force = setTimeout(() => process.exit(0), 8000).unref()
    server.close(() => { clearTimeout(force); gateway.close() })
  })
}
