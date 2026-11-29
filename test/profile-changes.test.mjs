import assert from 'node:assert/strict'
import { test } from 'node:test'
import { profileChanges } from '../public/profile-changes.js'

const model = { id: 'coder', name: 'Coder', upstream: 'company/coder', context: 32768, output: 4096, tools: false, request: {} }
const other = { ...model, id: 'review' }
const published = { models: [model, other], defaultModel: 'coder', jsonc: '{}', plugins: [{ package: '@company/review', version: '1.0.0' }] }

test('review describes removals, additions and field changes in the payload sent for publication', () => {
  const next = {
    models: [{ ...other, context: 65536, tools: true }, { ...model, id: 'new' }], defaultModel: 'review',
    plugins: [{ package: '@company/review', version: '2.0.0' }], jsonc: '{\n// team settings\n}',
  }
  const [models, plugins, config] = profileChanges(published, next)
  assert.deepEqual(models.items.map((item) => item.title), ['Модель по умолчанию', 'coder', 'review', 'new'])
  assert.equal(models.items[1].kind, 'Удаление')
  assert.deepEqual(models.items[2].fields.map(({ before, after }) => [before, after]), [[32768, 65536], [false, true]])
  assert.equal(models.items[3].kind, 'Добавление')
  assert.deepEqual(plugins.items[0].fields, [{ label: 'Версия', before: '1.0.0', after: '2.0.0' }])
  assert.equal(config.items[0].fields[0].before, '{}')
  assert.equal(config.items[0].fields[0].after, next.jsonc)
})

test('review skips unchanged and legacy-empty catalogs and preserves ordering changes', () => {
  const { plugins, ...legacy } = published
  assert.deepEqual(profileChanges(legacy, { ...legacy, plugins: [] }), [])
  assert.deepEqual(profileChanges(published, structuredClone(published)), [])
  const [models] = profileChanges(published, { ...published, models: [other, model] })
  assert.deepEqual(models.items[0].fields, [{ label: 'Порядок записей', before: 'coder, review', after: 'review, coder' }])
})
