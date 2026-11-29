const modelFields = {
  name: 'Название', upstream: 'Маршрут OpenRouter', context: 'Окно контекста',
  output: 'Лимит ответа', tools: 'Вызов инструментов', request: 'Параметры запроса',
}

function catalogChanges(before, after, key, fields) {
  const prior = new Map(before.map((item) => [item[key], item]))
  const next = new Map(after.map((item) => [item[key], item]))
  const changes = []
  for (const item of before) {
    if (!next.has(item[key])) changes.push({ kind: 'Удаление', title: item[key], fields: [] })
  }
  for (const item of after) {
    const old = prior.get(item[key])
    const differences = []
    for (const [prop, label] of Object.entries(fields)) {
      if (!old || JSON.stringify(old[prop]) !== JSON.stringify(item[prop])) {
        differences.push({ label, before: old?.[prop], after: item[prop] })
      }
    }
    if (!old || differences.length) changes.push({ kind: old ? 'Изменение' : 'Добавление', title: item[key], fields: differences })
  }
  const previousOrder = before.map((item) => item[key]).filter((id) => next.has(id))
  const nextOrder = after.map((item) => item[key]).filter((id) => prior.has(id))
  if (JSON.stringify(previousOrder) !== JSON.stringify(nextOrder)) changes.push({ title: 'Изменён порядок', fields: [{ label: 'Порядок записей', before: previousOrder.join(', '), after: nextOrder.join(', ') }] })
  return changes
}

export function profileChanges(previous, draft) {
  const models = catalogChanges(previous.models, draft.models, 'id', modelFields)
  if (previous.defaultModel !== draft.defaultModel) models.unshift({ title: 'Модель по умолчанию', fields: [{ label: 'Идентификатор', before: previous.defaultModel, after: draft.defaultModel }] })
  const plugins = catalogChanges(previous.plugins ?? [], draft.plugins, 'package', { version: 'Версия' })
  const config = previous.jsonc === draft.jsonc ? [] : [{ title: 'Профиль OpenCode · JSONC', fields: [{ label: 'Конфигурация', before: previous.jsonc, after: draft.jsonc, multiline: true }] }]
  return [{ title: 'Модели', items: models }, { title: 'Плагины', items: plugins }, { title: 'Конфигурация', items: config }].filter((group) => group.items.length)
}
