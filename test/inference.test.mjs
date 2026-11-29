import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { listen, startGateway, stop } from '../test-support/gateway.mjs'

const message = { role: 'user', content: 'Покажи DEMO-1' }
const tool = { type: 'function', function: { name: 'demo_issue' } }

test('demo inference returns JSON and SSE for chat and tool calls and records only valid requests', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const { login, pair, request } = await startGateway(t)
  const session = await login()
  const token = await pair(session)
  const chat = (body) => request('/v1/chat/completions', { method: 'POST', body: { model: 'coder', ...body }, token })
  for (const body of [{ messages: {} }, { messages: [null] }, { messages: [message], tools: {} }, { messages: [message], tools: [null] }]) {
    assert.equal((await chat(body)).status, 400)
  }
  assert.equal((await request('/api/employee', { session })).data.devices[0].first_model, null)

  const plain = await chat({ messages: [message] })
  assert.equal(plain.status, 200)
  assert.equal(plain.data.object, 'chat.completion')
  assert.deepEqual(plain.data.choices[0], {
    index: 0, message: { role: 'assistant', content: 'OpenCode подключён к gateway в демонстрационном режиме.' }, finish_reason: 'stop',
  })
  const firstModel = (await request('/api/employee', { session })).data.devices[0].first_model
  assert.ok(firstModel)
  t.mock.timers.tick(1_000)
  const proposed = await chat({ messages: [message], tools: [tool] })
  assert.equal(proposed.data.choices[0].finish_reason, 'tool_calls')
  assert.equal(proposed.data.choices[0].message.tool_calls[0].function.name, 'demo_issue')

  const parseStream = (data) => data.trim().split('\n\n').map((event) => event.slice('data: '.length)).map((data) => data === '[DONE]' ? data : JSON.parse(data))
  const stream = await chat({ messages: [message], tools: [tool], stream: true })
  assert.equal(stream.status, 200)
  assert.match(stream.headers.get('content-type'), /^text\/event-stream/)
  const [opened, called, closed, done] = parseStream(stream.data)
  assert.deepEqual(opened.choices[0].delta, { role: 'assistant' })
  assert.equal(called.choices[0].delta.tool_calls[0].function.arguments, '{"id":"DEMO-1"}')
  assert.equal(closed.choices[0].finish_reason, 'tool_calls')
  assert.equal(done, '[DONE]')

  const summary = await chat({ messages: [message, { role: 'tool', content: 'Задача открыта' }], tools: [tool], stream: true })
  const events = parseStream(summary.data)
  assert.equal(events.at(-2).choices[0].finish_reason, 'stop')
  assert.equal(events.slice(1, -2).map(({ choices }) => choices[0].delta.content).join(''), 'Demo Issues вернул результат: Задача открыта')
  assert.equal((await request('/api/employee', { session })).data.devices[0].first_model, firstModel)
})

test('inference applies published limits and tool restrictions and forwards upstream HTTP errors', async (t) => {
  const forwarded = []
  const upstream = createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    forwarded.push({ method: req.method, path: req.url, auth: req.headers.authorization, body: JSON.parse(raw) })
    res.writeHead(429, { 'Content-Type': 'application/json' })
    res.end('{"error":{"message":"Rate limited"}}')
  })
  const upstreamURL = await listen(upstream)
  t.after(() => stop(upstream))
  const { login, pair, request } = await startGateway(t, { OPENROUTER_API_KEY: 'upstream-only', OPENROUTER_CHAT_URL: upstreamURL + '/chat' })
  const session = await login('admin')
  const token = await pair(session)
  const { data: profile } = await request('/api/admin/profile', { session })
  profile.models[0] = { ...profile.models[0], tools: false, output: 1024, request: { max_tokens: 512, temperature: 0.2 } }
  assert.equal((await request('/api/admin/profile', { method: 'PUT', session, body: profile })).status, 200)
  const result = await request('/v1/chat/completions', {
    method: 'POST', token, body: {
      model: 'coder', messages: [message], tools: [tool], tool_choice: 'auto', parallel_tool_calls: true,
      max_tokens: 400, max_completion_tokens: 900, temperature: 1, models: ['other'], route: 'fallback', plugins: [], provider: {},
    },
  })
  assert.equal(result.status, 429)
  assert.equal(result.headers.get('x-accel-buffering'), 'no')
  assert.deepEqual(result.data, { error: { message: 'Rate limited' } })
  assert.deepEqual(forwarded, [{
    method: 'POST', path: '/chat', auth: 'Bearer upstream-only', body: {
      model: profile.models[0].upstream, messages: [message], max_completion_tokens: 400, temperature: 0.2,
    },
  }])
  assert.equal((await request('/api/employee', { session })).data.devices[0].first_model, null)

  // An HTTP redirect is an upstream failure and does not trigger a second request.
  const redirect = createServer((_req, res) => res.writeHead(302, { Location: upstreamURL + '/redirected' }).end())
  const redirectURL = await listen(redirect)
  t.after(() => stop(redirect))
  const other = await startGateway(t, { OPENROUTER_API_KEY: 'upstream-only', OPENROUTER_CHAT_URL: redirectURL })
  const otherToken = await other.pair(await other.login())
  const failed = await other.request('/v1/chat/completions', { method: 'POST', token: otherToken, body: { model: 'coder', messages: [message] } })
  assert.equal(failed.status, 502)
  assert.match(failed.data.error.message, /OpenRouter/)
  assert.equal(forwarded.length, 1)
})
