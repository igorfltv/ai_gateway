import { mkdir, stat, utimes, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

const revisionHeader = 'x-company-profile-revision'
const installationKey = /^gw_[A-Za-z0-9_-]{43}$/
const loopback = new Set(['localhost', '127.0.0.1', '[::1]'])

async function gatewayConnection(ctx) {
  const { data: providers } = await ctx.provider.list()
  const provider = providers.find(({ id }) => id === 'company')
  const baseURL = provider?.settings?.baseURL
  const url = typeof baseURL === 'string' ? URL.parse(baseURL) : null
  if (!url || url.username || url.password || url.search || url.hash || !['/v1', '/v1/'].includes(url.pathname)) return
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback.has(url.hostname))) return
  const connection = await ctx.integration.connection.active(url.origin)
  if (!connection) return
  const value = await ctx.integration.connection.resolve(connection)
  if (value?.type !== 'key' || typeof value.key !== 'string' || !installationKey.test(value.key)) return
  const applied = Object.entries(provider.headers ?? {}).find(([name]) => name.toLowerCase() === revisionHeader)?.[1]
  return { origin: url.origin, key: value.key, applied }
}

async function signalConfigChange() {
  const directory = process.env.OPENCODE_CONFIG_DIR ||
    join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'opencode')
  // OpenCode watches both global config files and applies changes to all loaded locations.
  for (const filename of ['opencode.jsonc', 'opencode.json']) {
    const path = join(directory, filename)
    try {
      const file = await stat(path)
      if (!file.isFile()) continue
      await utimes(path, file.atime, new Date())
      return
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
  }
  await mkdir(directory, { recursive: true })
  try { await writeFile(join(directory, 'opencode.jsonc'), '{}\n', { flag: 'wx', mode: 0o600 }) }
  catch (error) { if (error.code !== 'EEXIST') throw error }
}

export function syncProfile(ctx) {
  const lifetime = new AbortController()
  let timer

  function schedule(delay) {
    if (lifetime.signal.aborted) return
    timer = setTimeout(refresh, delay)
    timer.unref?.()
  }
  async function refresh() {
    let delay = 3000
    try {
      const connection = await gatewayConnection(ctx)
      if (!connection) return
      const { origin, key, applied } = connection
      const response = await fetch(`${origin}/opencode/profile/revision`, {
        headers: { Authorization: `Bearer ${key}` },
        redirect: 'error',
        signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(5000)]),
      })
      if (!response.ok) {
        await response.body?.cancel()
        delay = 15000
        return
      }
      const { revision } = await response.json()
      if (!lifetime.signal.aborted && typeof revision === 'string' && /^[a-f0-9]{64}$/.test(revision) && revision !== applied) {
        await signalConfigChange()
      }
    } catch {
      // An unreachable gateway must not disrupt the current OpenCode session.
      delay = 15000
    } finally {
      schedule(delay)
    }
  }

  schedule(0)
  return () => {
    lifetime.abort()
    clearTimeout(timer)
  }
}
