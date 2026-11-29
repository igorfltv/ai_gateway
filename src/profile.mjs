import { readFileSync } from 'node:fs'
import Ajv2020 from 'ajv/dist/2020.js'
import { parse, printParseErrorCode } from 'jsonc-parser'

export const credential = '{env:COMPANY_GATEWAY_KEY}'
const revisionHeader = 'X-Company-Profile-Revision'
const schema = JSON.parse(readFileSync(new URL('./opencode.schema.json', import.meta.url)))
const modelSchema = JSON.parse(readFileSync(new URL('./model.schema.json', import.meta.url)))
const validate = new Ajv2020({ strict: false, allErrors: true, validateFormats: false })
  .addSchema(modelSchema, 'https://models.dev/model-schema.json').compile(schema)
export const modelDefaults = [{
  id: 'coder', name: 'GPT-4.1 Mini', upstream: 'openai/gpt-4.1-mini', context: 128000, output: 8192, tools: true, request: {},
}]
export const defaultJsonc = '{\n  // Настройки OpenCode для всех сотрудников\n  "compaction": { "auto": true, "buffer": "20%" },\n  "share": "disabled"\n}'
export const initialProfile = { revision: 1, models: modelDefaults, defaultModel: 'coder', plugins: [], jsonc: defaultJsonc }

export const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
export const idPattern = /^[a-z][a-z0-9-]{0,47}$/
const npmName = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/
const release = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*))?$/
export class InputError extends Error {
  constructor(message, status = 400) {
    super(message)
    this.status = status
  }
}
function readJsonc(text) {
  const errors = []
  const value = parse(text, errors, { allowTrailingComma: true })
  if (errors.length) {
    const error = errors[0]
    const line = text.slice(0, error.offset).split('\n').length
    throw new InputError(`JSONC, строка ${line}: ${printParseErrorCode(error.error)}`)
  }
  if (!isObject(value)) throw new InputError('Конфигурация должна быть объектом JSONC.')
  return value
}

function renderMcp(mcp, origin, connections) {
  if (!isObject(mcp) || (mcp.servers !== undefined && !isObject(mcp.servers))) throw new InputError('mcp и mcp.servers должны быть объектами.')
  if (Object.keys(mcp.servers ?? {}).some((id) => id !== 'company-tools')) {
    throw new InputError('Добавляйте корпоративные MCP в каталог gateway. Для общих настроек используйте mcp.servers.company-tools.')
  }
  const template = mcp.servers?.['company-tools']
  return { ...mcp, servers: Object.fromEntries(connections.map(({ id, label }) => [label, {
    ...template, type: 'remote', url: `${origin}/mcp`,
    oauth: false, headers: { Authorization: `Bearer ${credential}`, 'X-Company-MCP-Id': id },
    protocol: 'legacy', codemode: template?.codemode ?? false, disabled: false,
  }])) }
}

function packageName(target) {
  if (typeof target !== 'string' || target.startsWith('-')) return undefined
  const separator = target.lastIndexOf('@')
  return separator > 0 ? target.slice(0, separator) : target
}

function validatePlugins(plugins, bootstrap) {
  if (!Array.isArray(plugins) || plugins.length > 100) throw new InputError('Каталог должен содержать не больше 100 npm-плагинов.')
  const seen = new Set(['@company/opencode-gateway', packageName(bootstrap)])
  return plugins.map((entry) => {
    const name = typeof entry?.package === 'string' ? entry.package.trim() : ''
    const version = typeof entry?.version === 'string' ? entry.version.trim() : ''
    if (name.length > 214 || !npmName.test(name) || name.startsWith('opencode.') || ['node_modules', 'favicon.ico'].includes(name)) {
      throw new InputError('Укажите имя npm-пакета, например @company/opencode-review.')
    }
    if (seen.has(name)) throw new InputError(`Плагин ${name} уже указан или используется для синхронизации.`)
    const match = version.length <= 100 ? release.exec(version) : null
    if (!match || match[1]?.split('.').some((part) => /^0\d+$/.test(part))) {
      throw new InputError(`Укажите точную версию для ${name}, например 1.2.3.`)
    }
    seen.add(name)
    return { package: name, version }
  })
}

export function renderProfile(profile, origin, connections = [], revision) {
  const raw = readJsonc(profile.jsonc)
  const policies = raw.policies ?? []
  if (!Array.isArray(policies)) throw new InputError('policies должен быть массивом.')
  const overrides = raw.providers?.company ?? {}
  if (!isObject(overrides) || (overrides.models !== undefined && !isObject(overrides.models))) {
    throw new InputError('providers.company и providers.company.models должны быть объектами.')
  }
  for (const key of Object.keys(overrides.models ?? {})) {
    if (!profile.models.some((model) => key === model.id)) throw new InputError(`Неизвестная модель в providers.company.models: ${key}`)
  }
  const models = Object.fromEntries(profile.models.map((model) => {
    const custom = overrides.models?.[model.id] ?? {}
    if (!isObject(custom)) throw new InputError(`Настройки модели ${model.id} должны быть объектом.`)
    return [model.id, {
      ...custom, name: `company/${model.name}`, modelID: model.id, package: '@opencode/ai/providers/openai-compatible',
      disabled: false,
      limit: { ...custom.limit, context: model.context, input: Math.min(custom.limit?.input ?? model.context, model.context), output: model.output },
      capabilities: { ...custom.capabilities, tools: model.tools },
    }]
  }))
  const managed = profile.plugins ?? []
  const configured = raw.plugins ?? []
  if (!Array.isArray(configured)) throw new InputError('Поле plugins в JSONC должно быть массивом.')
  const legacy = Array.isArray(raw.plugin) ? raw.plugin : []
  const rawPackages = new Set([...configured, ...legacy].map((entry) => packageName(typeof entry === 'string' ? entry : entry?.package)))
  const managedTargets = managed.map(({ package: name, version }) => {
    if (rawPackages.has(name)) throw new InputError(`Плагин ${name} уже указан в JSONC. Оставьте его в одном списке.`)
    return `${name}@${version}`
  })
  const headers = revision ? Object.fromEntries(Object.entries(overrides.headers ?? {})
    .filter(([name]) => name.toLowerCase() !== revisionHeader.toLowerCase())) : undefined
  return {
    ...raw,
    $schema: 'https://opencode.ai/config.json',
    ...(managedTargets.length ? { plugins: [...configured, ...managedTargets] } : {}),
    model: `company/${profile.defaultModel}`,
    policies: [
      ...policies,
      { action: 'provider.use', resource: '*', effect: 'deny' },
      { action: 'provider.use', resource: 'company', effect: 'allow' },
    ],
    providers: { ...raw.providers, company: {
      ...overrides, name: 'Company Gateway', package: '@opencode/ai/providers/openai-compatible',
      settings: { ...overrides.settings, baseURL: `${origin}/v1`, apiKey: credential },
      ...(headers ? { headers: { ...headers, [revisionHeader]: revision } } : {}),
      models,
    } },
    mcp: renderMcp(raw.mcp ?? {}, origin, connections),
  }
}

export function validateProfile(input, origin, bootstrap) {
  if (!Array.isArray(input?.models) || !input.models.length || input.models.length > 50) throw new InputError('Каталог должен содержать от 1 до 50 моделей.')
  const ids = new Set()
  const models = input.models.map((model) => {
    const { id, name, upstream, context, output, tools, request = {} } = model ?? {}
    if (typeof id !== 'string' || !idPattern.test(id) || ids.has(id) || typeof name !== 'string' || !name.trim() || name.length > 100
      || typeof upstream !== 'string' || !/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.:-]+$/.test(upstream)
      || !Number.isSafeInteger(context) || context < 256 || !Number.isSafeInteger(output) || output < 1 || output > context
      || typeof tools !== 'boolean' || !isObject(request) || Object.keys(request).some((key) => ['model', 'models', 'route', 'messages', 'stream', 'tools', 'tool_choice', 'plugins'].includes(key))) {
      throw new InputError(`Проверьте ID, OpenRouter slug, лимиты и параметры модели ${id || 'без ID'}.`)
    }
    ids.add(id)
    return { id, name: name.trim(), upstream, context, output, tools, request }
  })
  if (!ids.has(input.defaultModel)) throw new InputError('Выберите модель по умолчанию из каталога.')
  if (typeof input.jsonc !== 'string' || input.jsonc.length > 200000) throw new InputError('Размер JSONC должен быть меньше 200 КБ.')
  const plugins = validatePlugins(input.plugins === undefined ? [] : input.plugins, bootstrap)
  const profile = { models, defaultModel: input.defaultModel, plugins, jsonc: input.jsonc }
  if (!validate(renderProfile(profile, origin, [{ id: 'company-tools', label: 'company-tools' }]))) {
    const error = validate.errors[0]
    const field = error.params.additionalProperty ?? error.params.missingProperty ?? ''
    throw new InputError(`Конфигурация OpenCode: ${error.instancePath || '/'} ${error.message} ${field}`.trim())
  }
  return profile
}
