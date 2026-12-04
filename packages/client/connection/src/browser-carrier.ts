/** Browser observation lifetime, independent of work admitted through the carrier. */
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { HostConnectionHandle } from './rpc.ts'

/**
 * Authenticate an HTTP carrier and stop observing when application authority expires.
 * @param connection - native authentication and application policy owner.
 * @param request - browser request with its original signed cookie.
 * @param response - response destroyed on revoked authority.
 * @param serve - request handler; cancellation must not cancel admitted background work.
 * @returns completion after the handler and authority watch have settled.
 */
export async function serveBrowserRequest(connection: HostConnectionHandle, request: IncomingMessage,
  response: ServerResponse, serve: () => Promise<void>): Promise<void> {
  const observation = new AbortController()
  const rejection = await connection.browserRequestRejection(request, observation.signal)
  if (rejection !== undefined) {
    response.writeHead(rejection)
    response.end(rejection === 401 ? 'unauthorized' : 'forbidden')
    return
  }
  const stop = (): void => { observation.abort() }
  request.once('aborted', stop)
  response.once('close', stop)
  const watched = connection.watchBrowserRequest(request, observation.signal).catch(() => {
    if (!observation.signal.aborted) {
      observation.abort()
      response.destroy()
    }
  })
  try { await serve() }
  catch (error) {
    if (!observation.signal.aborted) throw error
  }
  finally {
    stop()
    await watched
    request.off('aborted', stop)
    response.off('close', stop)
  }
}
