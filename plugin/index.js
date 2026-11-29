import { syncProfile } from './profile-sync.js'

export default {
  id: 'company.gateway',
  async setup(ctx) {
    await ctx.command.transform((editor) => {
      editor.add({
        name: 'gateway-status',
        description: 'Проверить, загружены ли корпоративные модели',
        async execute({ sessionID }) {
          const { data } = await ctx.model.list()
          const models = data.filter((model) => model.providerID === 'company').map((model) => model.id)
          await ctx.session.synthetic({
            sessionID,
            resume: false,
            text: models.length
              ? `Модели Company Gateway: ${models.join(', ')}. Профиль обновляется автоматически.`
              : 'Корпоративные модели не найдены. Выполните opencode auth login с адресом gateway.',
          })
        },
      })
    })
    return syncProfile(ctx)
  },
}
