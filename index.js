import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash } from 'node:crypto'

export const inject = ['http', 'im', 'tools']

export function apply(ctx) {
  const scope = new AsyncLocalStorage()
  ctx.effect(() => () => scope.disable())

  // A nested call must not inherit the outer call's permission to normalize.
  const skip = next => scope.getStore() ? scope.run(undefined, next) : next()

  ctx.on('tools/execute', (exec, next) => {
    const session = exec.agent?.session?.id
    if (exec.name !== 'im_send_file' || !session || !exec.callId) return skip(next)
    // Match RC1's operationId. Never resolve a tool argument or read a file here.
    const operationId = createHash('sha256').update(session + '\0' + exec.callId).digest('hex')
    return scope.run({ session, operationId }, next)
  })

  ctx.on('im/publish', async (event, next) => {
    const call = scope.getStore()
    if (!call?.operationId || event.options?.session !== call.session ||
        event.options.operationId !== call.operationId || !event.final ||
        !event.chatInfo?.bot?.startsWith('lark:')) return skip(next)

    // Use only the single local file emitted after DSH's chat and fs checks.
    const root = event.content
    const file = root?.children?.length === 1 && root.children[0]
    const src = file?.attrs?.src
    if (root?.type !== 'message' || !['file', 'img', 'audio', 'video'].includes(file?.type) ||
        typeof src !== 'string' || !src.startsWith('file:///')) return skip(next)

    const publication = { src }
    try {
      return await scope.run(publication, next)
    } finally {
      publication.src = undefined // expire even in detached async work
    }
  })

  // Cordis filters this hook by the IM http isolation label in cordis.patch.yml.
  ctx.on('http/fetch', (url, init, config, next) => {
    const publication = scope.getStore()
    if (publication?.src && publication.src === url.href && url.protocol === 'file:' &&
        typeof config.responseType === 'function' && config.signal && init.body == null) {
      publication.src = undefined
      if (init.method !== 'GET' && /^get$/i.test(init.method) && /^get$/i.test(config.method)) init.method = 'GET'
    }
    return next()
  }, { prepend: true })
}
