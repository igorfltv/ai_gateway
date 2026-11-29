import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { randomUUID } from 'node:crypto'
import { now } from './store.mjs'
import { InputError, isObject } from './profile.mjs'

function demoCompletion(res, body, model, record) {
  const lastUser = [...body.messages].reverse().find((message) => message.role === 'user')
  const text = typeof lastUser?.content === 'string' ? lastUser.content : JSON.stringify(lastUser?.content ?? '')
  const toolResult = body.messages.at(-1)?.role === 'tool'
  const tool = body.tools?.find((entry) => typeof entry.function?.name === 'string' && entry.function.name.includes('demo_issue'))
  const toolCall = tool && !toolResult && /DEMO-1|demo.issue/i.test(text)
  const message = toolCall
    ? { tool_calls: [{ index: 0, id: 'call_demo', type: 'function', function: { name: tool.function.name, arguments: '{"id":"DEMO-1"}' } }] }
    : { content: toolResult ? `Demo Issues вернул результат: ${String(body.messages.at(-1).content).slice(0, 1000)}` : 'OpenCode подключён к gateway в демонстрационном режиме.' }
  const finish = toolCall ? 'tool_calls' : 'stop'
  const metadata = { id: `chatcmpl-${randomUUID()}`, created: now(), model: model.id }
  const usage = { prompt_tokens: 30, completion_tokens: 24, total_tokens: 54 }
  if (!body.stream) {
    record()
    return res.json({ ...metadata, object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', ...message }, finish_reason: finish }], usage })
  }
  res.set({ 'Content-Type': 'text/event-stream', 'X-Accel-Buffering': 'no' })
  res.flushHeaders()
  const write = (delta, reason) => res.write(`data: ${JSON.stringify({
    ...metadata, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: reason }],
    ...(reason ? { usage } : {}),
  })}\n\n`)
  write({ role: 'assistant' }, null)
  if (toolCall) write(message, null)
  else {
    for (const part of message.content.match(/.{1,40}/gs)) {
      if (res.destroyed) return
      write({ content: part }, null)
    }
  }
  write({}, finish)
  record()
  res.end('data: [DONE]\n\n')
}

export function installInference(app, store, config, device) {
  const profile = () => store.read('profile')
  app.get('/v1/models', device, (_req, res) => {
    res.json({ object: 'list', data: profile().models.map((model) => ({ id: model.id, object: 'model', owned_by: 'company' })) })
  })
  app.post('/v1/chat/completions', device, async (req, res) => {
    const body = req.body
    const model = profile().models.find(({ id }) => id === body?.model)
    if (!model) throw new InputError('Модель недоступна. Обновите конфигурацию OpenCode.', 403)
    if (!Array.isArray(body.messages) || body.messages.some((message) => !isObject(message) || typeof message.role !== 'string')
      || (body.tools !== undefined && (!Array.isArray(body.tools) || body.tools.some((tool) => !isObject(tool))))) {
      throw new InputError('messages должен содержать объекты с ролью, а tools — объекты инструментов.')
    }
    const record = () => store.run('UPDATE devices SET first_model=COALESCE(first_model, ?) WHERE id=?', now(), req.device.id)
    const { models, route, plugins, provider, ...request } = body
    Object.assign(request, model.request)
    request.model = model.upstream
    const caps = [body.max_tokens, body.max_completion_tokens, model.request.max_tokens, model.request.max_completion_tokens]
      .filter((value) => Number.isSafeInteger(value) && value > 0)
    delete request.max_tokens
    request.max_completion_tokens = Math.min(model.output, ...caps)
    if (!model.tools) {
      delete request.tools
      delete request.tool_choice
      delete request.parallel_tool_calls
    }
    if (config.demo && !config.openRouterKey) return demoCompletion(res, request, model, record)
    const closed = new AbortController()
    const abort = () => closed.abort()
    res.once('close', abort)
    try {
      const upstream = await fetch(config.chatURL, {
        method: 'POST', redirect: 'error', signal: AbortSignal.any([closed.signal, AbortSignal.timeout(180000)]),
        headers: { Authorization: `Bearer ${config.openRouterKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(request),
      })
      res.status(upstream.status)
      res.set({ 'Content-Type': upstream.headers.get('content-type') ?? 'application/json', 'X-Accel-Buffering': 'no' })
      if (upstream.body) await pipeline(Readable.fromWeb(upstream.body), res)
      else res.end()
      if (upstream.ok) record()
    } catch {
      if (!res.headersSent && !res.destroyed) throw new InputError('OpenRouter не ответил. Повторите запрос.', 502)
      if (!res.destroyed) res.destroy()
    } finally { res.off('close', abort) }
  })
}
