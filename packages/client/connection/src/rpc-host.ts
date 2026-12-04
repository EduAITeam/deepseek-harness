/** Host registry and HTTP adapter for generic Connection RPC channels. */

import { Context, Service } from '@deepseek-ai/cordis'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import {
  RpcId,
  type ClientRequest,
  type RpcId as RpcIdType,
} from './rpc.ts'
import { clientRequestSchema } from './rpc-schema.ts'
import { bridge } from './http-bridge.ts'
import { isTrustedApiRequest } from './api-request-trust.ts'
import { API_PATH } from './api-path.ts'
import { serveBrowserRequest } from './browser-carrier.ts'
import type { BrowserAuth } from './browser-auth.ts'
import type {
  ConnectionIndexRequest,
  ConnectionIndexResponse,
  ConnectionFetchRoute,
  ConnectionFetchHandler,
  HostConnectionFetch,
  ConnectionRpcEndpointMatcher,
  ConnectionRpcFailure,
  ConnectionRpcHandler,
  ConnectionRpcResult,
  ConnectionRequestRejection,
  ConnectionTrustRequest,
  HostConnectionHandle,
  HostConnectionRpc,
  ConnectionBrowserPolicy,
} from './rpc.ts'

const INVALID_REQUEST_RPC_ID = RpcId('invalid-request')
const CHANNEL_PATTERN = /^\/[A-Za-z0-9._~-]+$/
const ENDPOINT_SEGMENT_PATTERN = /^[A-Za-z0-9_$.-]+$/

interface ConnectionRpcInterceptor {
  readonly matches: ConnectionRpcEndpointMatcher
  readonly fetchHandler: ConnectionFetchHandler
}

interface RegisteredFetchRoute {
  readonly methods: ReadonlySet<string>
  readonly requestBody: ConnectionFetchRoute['requestBody']
  readonly fetch: ConnectionFetchRoute['fetch']
}

interface ConnectionServerResponse {
  readonly type: 'server-response'
  readonly rpcId: RpcIdType
  readonly result: ConnectionRpcResult<unknown>
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Host Connection transport and RPC registrations. */
    connection: HostConnectionHandle
  }
}

/** Host Connection service whose channel registrations belong to the caller fiber. */
export class HostConnectionService extends Service implements HostConnectionHandle {
  private readonly interceptors = new Map<string, ConnectionRpcInterceptor>()
  private readonly fetchRoutes = new Map<string, RegisteredFetchRoute>()
  private browserPolicy: ConnectionBrowserPolicy | undefined
  private browserPolicyRequired = false
  private readonly browserObservers = new Set<AbortController>()

  /** Install one application policy without weakening native authentication. */
  registerBrowserPolicy(policy: ConnectionBrowserPolicy): () => Promise<void> {
    return this.ctx.effect(() => {
      if (this.browserPolicy !== undefined) throw new Error('connection: browser policy already registered')
      this.browserPolicyRequired = true
      this.browserPolicy = policy
      return () => {
        this.browserPolicy = undefined
        for (const observer of this.browserObservers) observer.abort(new Error('browser policy removed'))
      }
    }, 'client-connection: browser policy')
  }

  private policy(): ConnectionBrowserPolicy | undefined {
    if (this.browserPolicyRequired && this.browserPolicy === undefined) throw new Error('browser authorization unavailable')
    return this.browserPolicy
  }

  async validateBrowserRequest(request: ConnectionTrustRequest, signal: AbortSignal): Promise<void> {
    if (this.nativeRequestRejection(request) !== undefined) throw new Error('browser authentication required')
    await this.policy()?.validate(this.browserAuth.credential(request), signal)
  }

  async authorizeBrowserRpc(request: ConnectionTrustRequest, endpoint: string, payload: unknown, signal: AbortSignal): Promise<void> {
    const policy = this.policy()
    if (policy === undefined) return // Trusted shell carriers have already authenticated their caller.
    if (this.nativeRequestRejection(request) !== undefined) throw new Error('browser authentication required')
    await policy.authorize(this.browserAuth.credential(request), endpoint, payload, signal)
  }

  async projectBrowserValue(request: ConnectionTrustRequest, endpoint: string, value: unknown, signal: AbortSignal): Promise<unknown> {
    const policy = this.policy()
    if (policy === undefined) return value
    if (this.nativeRequestRejection(request) !== undefined) throw new Error('browser authentication required')
    return policy.project(this.browserAuth.credential(request), endpoint, value, signal)
  }

  async watchBrowserRequest(request: ConnectionTrustRequest, signal: AbortSignal): Promise<void> {
    await this.validateBrowserRequest(request, signal)
    const policy = this.policy()
    if (policy === undefined) return
    const observer = new AbortController()
    this.browserObservers.add(observer)
    const lifetime = AbortSignal.any([signal, observer.signal])
    const aborted = Promise.withResolvers<never>()
    const onAbort = (): void => { aborted.reject(lifetime.reason) }
    lifetime.addEventListener('abort', onAbort, { once: true })
    let watched: Promise<void> | undefined
    try {
      lifetime.throwIfAborted()
      watched = Promise.resolve().then(() => policy.watch(this.browserAuth.credential(request), lifetime))
      await Promise.race([
        watched,
        aborted.promise,
      ])
    } finally {
      lifetime.removeEventListener('abort', onAbort)
      observer.abort()
      if (watched !== undefined) await watched.catch(() => undefined)
      this.browserObservers.delete(observer)
    }
  }

  /**
   * Provide the Host half over the active HTTP server.
   * @param ctx - owning Connection plugin context.
   * @param trustedHosts - deployment authorities accepted by the Host/Origin fence.
   * @param browserAuth - process token and persistent browser-session owner.
   * @param browserPolicyRequired - deny browser operations before policy registration.
   */
  constructor(
    ctx: Context,
    private readonly trustedHosts: readonly string[],
    private readonly browserAuth: BrowserAuth,
    browserPolicyRequired = false,
  ) {
    super(ctx, 'connection')
    this.browserPolicyRequired = browserPolicyRequired
  }

  /** Generic channel registry scoped to the Context reading this service. */
  get rpc(): HostConnectionRpc {
    const owner = this.ctx
    return {
      handle: (channel, handler) => this.register(owner, channel, handler),
      intercept: (channel, matches, handler) =>
        this.registerInterceptor(owner, channel, matches, handler),
    }
  }

  /** Exact Fetch-route registry scoped to the Context reading this service. */
  get fetch(): HostConnectionFetch {
    const owner = this.ctx
    return {
      register: route => this.registerFetchRoute(owner, route),
    }
  }

  /** Apply the configured Host/Origin fence, then browser authentication. */
  requestRejection(request: ConnectionTrustRequest): ConnectionRequestRejection {
    // A legacy synchronous carrier cannot enforce an asynchronous application
    // policy. Such carriers remain unavailable while that policy is required.
    return this.nativeRequestRejection(request) ?? (this.browserPolicyRequired ? 403 : undefined)
  }

  async browserRequestRejection(request: ConnectionTrustRequest, signal: AbortSignal): Promise<ConnectionRequestRejection> {
    const native = this.nativeRequestRejection(request)
    if (native !== undefined) return native
    try { await this.validateBrowserRequest(request, signal); return undefined }
    catch { return 403 }
  }

  private nativeRequestRejection(request: ConnectionTrustRequest): ConnectionRequestRejection {
    if (!isTrustedApiRequest(request, this.trustedHosts)) return 403
    return this.browserAuth.isAuthenticated(request) ? undefined : 401
  }

  /** Authenticate an index request through the process-token exchange or cookie. */
  authorizeIndex(request: ConnectionIndexRequest, response: ConnectionIndexResponse): boolean {
    return this.browserAuth.authorizeIndex(request, response)
  }

  /** Add this process's launch token to the clean application URL. */
  authenticatedUrl(baseUrl: string): string {
    return this.browserAuth.authenticatedUrl(baseUrl)
  }

  mintAuthenticatedUrl(baseUrl: string, credential?: string): string {
    return this.browserAuth.mintAuthenticatedUrl(baseUrl, credential)
  }

  /**
   * Compose one shared-channel Fetch handler from exact routes and its interceptor.
   * @param channel - shared channel mounted by Connection.
   * @returns Fetch handler that selects one owner or returns 404.
   */
  createSharedFetchHandler(
    channel: '/api',
  ): ConnectionFetchHandler {
    return {
      requestBodyMode: ({ method, url }) => {
        const route = this.fetchRoutes.get(url.pathname)
        return route?.methods.has(method) === true ? route.requestBody : 'buffered'
      },
      fetch: async (request) => {
        const pathname = new URL(request.url).pathname
        const route = this.fetchRoutes.get(pathname)
        if (route?.methods.has(request.method) === true) {
          try {
            await this.authorizeBrowserRpc(request, `$fetch:${pathname}`, request, request.signal)
          } catch { return new Response('forbidden', { status: 403 }) }
          const response = await route.fetch(request)
          try { if (this.browserPolicyRequired) await this.validateBrowserRequest(request, request.signal) }
          catch { return new Response('forbidden', { status: 403 }) }
          if (this.browserPolicyRequired && response.body !== null) {
            const reader = response.body.getReader()
            const validate = (): Promise<void> => this.validateBrowserRequest(request, request.signal)
            return new Response(new ReadableStream<Uint8Array>({
              async pull(controller) {
                try {
                  await validate()
                  const chunk = await reader.read()
                  await validate()
                  if (chunk.done) controller.close()
                  else controller.enqueue(chunk.value)
                } catch (error) {
                  controller.error(error)
                  await reader.cancel(error).catch(() => undefined)
                }
              },
              cancel: reason => reader.cancel(reason),
            }, { highWaterMark: 0 }), response)
          }
          return response
        }
        const endpoint = endpointFromPath(channel, pathname)
        const interceptor = this.interceptors.get(channel)
        if (endpoint === undefined || interceptor === undefined || !interceptor.matches(endpoint)) {
          return Promise.resolve(new Response('not found', { status: 404 }))
        }
        return interceptor.fetchHandler.fetch(request)
      },
    }
  }

  private registerFetchRoute(
    owner: Context,
    route: ConnectionFetchRoute,
  ): () => Promise<void> {
    assertFetchRoute(route)
    const registered: RegisteredFetchRoute = {
      methods: new Set(route.methods),
      requestBody: route.requestBody,
      fetch: route.fetch,
    }
    return owner.effect(() => {
      if (this.fetchRoutes.has(route.path)) {
        throw new Error(`connection: exact Fetch route ${JSON.stringify(route.path)} is already registered`)
      }
      this.fetchRoutes.set(route.path, registered)
      return () => { this.fetchRoutes.delete(route.path) }
    }, `client-connection: ${route.path} Fetch route`)
  }

  private register(
    owner: Context,
    channel: string,
    handler: ConnectionRpcHandler,
  ): () => Promise<void> {
    assertChannel(channel)
    const fetchHandler = rpcFetchHandler(channel, handler, this)
    const route: WebRoute = {
      kind: 'prefix',
      path: channel,
      handler: async (req, res) => {
        await serveBrowserRequest(this, req, res, () => bridge(req, res, fetchHandler))
      },
    }
    return owner.effect(
      () => owner.webServer.register(route),
      `client-connection: ${channel} rpc channel`,
    )
  }

  private registerInterceptor(
    owner: Context,
    channel: string,
    matches: ConnectionRpcEndpointMatcher,
    handler: ConnectionRpcHandler,
  ): () => Promise<void> {
    if (channel !== API_PATH) {
      throw new Error(`connection: invalid shared RPC channel ${JSON.stringify(channel)}`)
    }
    const interceptor: ConnectionRpcInterceptor = {
      matches,
      fetchHandler: rpcFetchHandler(channel, handler, this),
    }
    return owner.effect(() => {
      if (this.interceptors.has(channel)) {
        throw new Error(`connection: shared RPC channel ${JSON.stringify(channel)} already has an interceptor`)
      }
      this.interceptors.set(channel, interceptor)
      return () => {
        this.interceptors.delete(channel)
      }
    }, `client-connection: ${channel} rpc interceptor`)
  }
}

function rpcFetchHandler(
  channel: string,
  handler: ConnectionRpcHandler,
  connection: HostConnectionHandle,
): ConnectionFetchHandler {
  return {
    requestBodyMode: () => 'buffered',
    async fetch(request: Request): Promise<Response> {
      const endpoint = endpointFromPath(channel, new URL(request.url).pathname)
      if (request.method !== 'POST' || endpoint === undefined) {
        return new Response('not found', { status: 404 })
      }

      const mediaType = request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase()
      if (mediaType !== 'application/json') {
        return new Response('content type must be application/json', { status: 415 })
      }

      let body: unknown
      try {
        body = await request.json()
      } catch {
        return new Response('body is not JSON', { status: 400 })
      }

      const envelope = clientRequestSchema.safeParse(body)
      if (!envelope.success) {
        return invalidEnvelopeResponse(body, envelope.error.issues)
      }
      const message: ClientRequest = envelope.data
      if (message.method !== endpoint) {
        return errorResponse(message.rpcId, {
          code: 'gateway/bad-request',
          message: `method ${JSON.stringify(message.method)} does not match endpoint ${JSON.stringify(endpoint)}`,
          details: { issues: [] },
        })
      }

      try {
        try {
          await connection.authorizeBrowserRpc(request, endpoint, message.payload, request.signal)
        } catch { return new Response('forbidden', { status: 403 }) }
        const result = await handler(endpoint, message.payload, request.signal)
        if (result.ok) {
          try {
            return fullResponse(message.rpcId, {
              ok: true,
              value: await connection.projectBrowserValue(request, endpoint, result.value, request.signal),
            })
          } catch { return new Response('forbidden', { status: 403 }) }
        }
        return fullResponse(message.rpcId, result)
      } catch (error) {
        return new Response(`handler failure: ${String(error)}`, { status: 500 })
      }
    },
  }
}

function invalidEnvelopeResponse(body: unknown, issues: readonly object[]): Response {
  const rawId = (body as { rpcId?: unknown } | null)?.rpcId
  const rpcId = typeof rawId === 'string' ? RpcId(rawId) : INVALID_REQUEST_RPC_ID
  return errorResponse(rpcId, {
    code: 'gateway/bad-request',
    message: 'invalid client-request message',
    details: { issues },
  })
}

function endpointFromPath(channel: string, pathname: string): string | undefined {
  if (!pathname.startsWith(`${channel}/`)) return undefined
  const endpoint = pathname.slice(channel.length + 1)
  const segments = endpoint.split('/')
  if (segments.some(segment =>
    segment === '' || segment === '.' || segment === '..' || !ENDPOINT_SEGMENT_PATTERN.test(segment))) {
    return undefined
  }
  return endpoint
}

function errorResponse(rpcId: RpcIdType, error: ConnectionRpcFailure): Response {
  return fullResponse(rpcId, { ok: false, error })
}

function fullResponse(rpcId: RpcIdType, result: ConnectionRpcResult<unknown>): Response {
  const body: ConnectionServerResponse = { type: 'server-response', rpcId, result }
  return Response.json(body)
}

function assertChannel(channel: string): void {
  if (!CHANNEL_PATTERN.test(channel) || channel === '/api') {
    throw new Error(`connection: invalid or reserved RPC channel ${JSON.stringify(channel)}`)
  }
}

function assertFetchRoute(route: ConnectionFetchRoute): void {
  if (endpointFromPath(API_PATH, route.path) === undefined) {
    throw new Error(`connection: invalid exact Fetch route ${JSON.stringify(route.path)}`)
  }
  if (route.methods.length === 0) {
    throw new Error(`connection: exact Fetch route ${JSON.stringify(route.path)} declares no methods`)
  }
  const methods = new Set(route.methods)
  if (methods.size !== route.methods.length) {
    throw new Error(`connection: exact Fetch route ${JSON.stringify(route.path)} repeats a method`)
  }
}
