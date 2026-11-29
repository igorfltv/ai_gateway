import { spawn } from 'node:child_process'
import { hostname } from 'node:os'
import { setTimeout } from 'node:timers/promises'

const origin = process.argv[1]
async function post(path, body) {
  const response = await fetch(origin + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(15000),
  })
  return response.json()
}

try {
  const device = await post('/opencode/device/start', { label: hostname() })
  if (!device.device_code) throw new Error('Gateway could not start sign-in.')
  const url = new URL(device.verification_uri)
  if (url.origin !== new URL(origin).origin) throw new Error('Unexpected sign-in address.')
  const complete = device.verification_uri_complete ? new URL(device.verification_uri_complete) : url
  if (complete.origin !== url.origin || complete.pathname !== url.pathname) throw new Error('Unexpected sign-in address.')
  console.error(`Откройте ${url.href} и введите код ${device.user_code}.`)
  const commands = { darwin: ['open', complete.href], win32: ['rundll32.exe', 'url.dll,FileProtocolHandler', complete.href], linux: ['xdg-open', complete.href] }
  const [command, ...args] = commands[process.platform] ?? []
  if (command && process.env.GATEWAY_NO_BROWSER !== '1') {
    const manual = () => console.error('Если браузер не открылся, откройте ссылку из терминала вручную.')
    const child = spawn(command, args, { stdio: 'ignore', detached: true })
    child.once('error', manual)
    child.once('exit', (code) => { if (code !== 0) manual() })
    child.unref()
  }
  const deadline = Date.now() + device.expires_in * 1000
  let interval = device.interval
  let authenticated = false
  while (Date.now() < deadline) {
    await setTimeout(interval * 1000)
    const result = await post('/opencode/device/token', { device_code: device.device_code })
    if (result.access_token) {
      process.stdout.write(result.access_token + '\n')
      authenticated = true
      break
    }
    if (result.error === 'slow_down') interval += 5
    else if (result.error !== 'authorization_pending') throw new Error('Срок действия кода истёк. Запустите вход повторно.')
  }
  if (!authenticated) throw new Error('Срок действия кода истёк. Запустите вход повторно.')
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
