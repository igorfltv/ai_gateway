import assert from 'node:assert/strict'
import { test } from 'node:test'
import { credential, initialProfile, renderProfile, validateProfile } from '../src/profile.mjs'

const origin = 'https://gateway.example.test'
const revision = 'a'.repeat(64)

test('rendered profiles retain custom settings and replace managed fields, including case-insensitive revision headers', () => {
  const input = {
    ...structuredClone(initialProfile),
    plugins: [{ package: ' @company/review ', version: ' 1.2.3-rc.1 ' }],
    jsonc: `{
      // organization defaults and custom model limits
      "providers": { "company": {
        "settings": { "baseURL": "https://ignored.example.test/v1", "apiKey": "ignored" },
        "headers": { "x-company-profile-revision": "old", "X-COMPANY-PROFILE-REVISION": "older", "X-Extra": "kept" },
        "models": { "coder": { "limit": { "input": 999999 } } }
      } },
      "mcp": { "servers": { "company-tools": { "codemode": true } } },
      "plugins": ["@company/local@1.0.0"],
      "compaction": { "buffer": "31%" },
    }`,
  }
  input.models[0].name = '  Coder  '
  const validated = validateProfile(input, origin)
  const effective = renderProfile(validated, origin, [{ id: 'work', label: 'Work Tracker' }], revision)
  assert.deepEqual(validated.plugins, [{ package: '@company/review', version: '1.2.3-rc.1' }])
  assert.deepEqual(effective.plugins, ['@company/local@1.0.0', '@company/review@1.2.3-rc.1'])
  assert.equal(effective.compaction.buffer, '31%')
  assert.equal(effective.model, 'company/coder')
  assert.deepEqual(effective.providers.company.settings, { baseURL: origin + '/v1', apiKey: credential })
  assert.deepEqual(effective.providers.company.headers, { 'X-Extra': 'kept', 'X-Company-Profile-Revision': revision })
  const model = effective.providers.company.models.coder
  assert.equal(model.name, 'company/Coder')
  assert.equal(model.limit.input, model.limit.context)
  assert.deepEqual(effective.mcp.servers['Work Tracker'], {
    type: 'remote', url: `${origin}/mcp`, oauth: false, headers: { Authorization: `Bearer ${credential}`, 'X-Company-MCP-Id': 'work' },
    protocol: 'legacy', codemode: true, disabled: false,
  })
})

test('profile validation rejects bad catalogs, invalid OpenCode configuration and duplicate plugins', async (t) => {
  const model = initialProfile.models[0]
  const cases = [
    ['empty catalog', { models: [] }, /1 до 50/],
    ['duplicate model ID', { models: [model, model] }, /Проверьте ID/],
    ['output above context', { models: [{ ...model, output: model.context + 1 }] }, /лимиты/],
    ['reserved request fields', { models: [{ ...model, request: { messages: [] } }] }, /параметры/],
    ['unknown default model', { defaultModel: 'other' }, /модель по умолчанию/],
    ['malformed JSONC', { jsonc: '{\n"share": ,\n}' }, /JSONC, строка 2/],
    ['top-level array', { jsonc: '[]' }, /объектом JSONC/],
    ['invalid schema property', { jsonc: '{"unrecognized":false}' }, /Конфигурация OpenCode.*unrecognized/],
    ['non-array policies', { jsonc: '{"policies":{}}' }, /policies/],
    ['invalid provider overrides', { jsonc: '{"providers":{"company":{"models":[]}}}' }, /providers.company/],
    ['unknown model override', { jsonc: '{"providers":{"company":{"models":{"unknown":{}}}}}' }, /Неизвестная модель/],
    ['unmanaged MCP entry', { jsonc: '{"mcp":{"servers":{"external":{}}}}' }, /каталог gateway/],
    ['invalid MCP settings', { jsonc: '{"mcp":{"servers":[]}}' }, /mcp и mcp.servers/],
    ['bootstrap package', { plugins: [{ package: '@company/bootstrap', version: '1.0.0' }] }, /используется для синхронизации/],
    ['invalid exact version', { plugins: [{ package: 'review', version: '1.0.0-01' }] }, /точную версию/],
    ['plugin also in JSONC', { jsonc: '{"plugin":["@company/review@latest"]}', plugins: [{ package: '@company/review', version: '1.0.0' }] }, /уже указан в JSONC/],
  ]
  for (const [name, changes, message] of cases) {
    await t.test(name, () => assert.throws(() => validateProfile({ ...initialProfile, ...changes }, origin, '@company/bootstrap@^1'), { status: 400, message }))
  }
})
