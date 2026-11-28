import type { SessionId } from '@deepseek-ai/dsh-session/types'

const EDUAI_OPERATOR_ROUTE_KEY = Symbol.for('eduai.operator-route')

interface CapturedEduAiOperatorRoute {
  taskId: number
  sessionId: SessionId
  capability: string | undefined
}

/** Exchanges deep-link access; messages and history belong to the native Session. */
export class EduAiOperatorRoute {
  private static ownedSessionId: SessionId | undefined
  private initialization: Promise<boolean> | undefined

  private constructor(
    private readonly taskId: number,
    private readonly sessionId: SessionId,
    private bootstrapCapability: string | undefined,
    private readonly sendFetch: typeof fetch,
  ) {}

  /**
   * Consume the route captured before navigation removes the bootstrap secret.
   * @param sendFetch - Same-origin transport, bound to its browser receiver.
   * @returns the captured task route, or undefined for an ordinary Session.
   */
  static fromLocation(sendFetch: typeof fetch = globalThis.fetch.bind(globalThis)): EduAiOperatorRoute | undefined {
    const captured = Reflect.get(globalThis, EDUAI_OPERATOR_ROUTE_KEY) as CapturedEduAiOperatorRoute | undefined
    if (captured === undefined) return undefined
    Reflect.deleteProperty(globalThis, EDUAI_OPERATOR_ROUTE_KEY)
    EduAiOperatorRoute.ownedSessionId = captured.sessionId
    return new EduAiOperatorRoute(captured.taskId, captured.sessionId, captured.capability, sendFetch)
  }

  /**
   * Exchange the bootstrap once; Backend revalidates native model requests on every step.
   * @returns whether bootstrap access succeeded or this is a host-authorized reload.
   */
  initialize(): Promise<boolean> {
    this.initialization ??= this.establishSession()
    return this.initialization
  }

  /**
   * Match a submission to this task's captured Session.
   * @param sessionId - Addressed Session.
   * @returns whether the bootstrap belongs to it.
   */
  appliesTo(sessionId: SessionId): boolean { return sessionId === this.sessionId }

  /**
   * Identify Sessions whose model selection belongs to EduAI.
   * @param sessionId - Visible Session.
   * @returns whether EduAI owns model selection.
   */
  static ownsSession(sessionId: SessionId | undefined): boolean {
    if (sessionId === undefined) return false
    const captured = Reflect.get(globalThis, EDUAI_OPERATOR_ROUTE_KEY) as CapturedEduAiOperatorRoute | undefined
    return sessionId === EduAiOperatorRoute.ownedSessionId || sessionId === captured?.sessionId
  }

  private async establishSession(): Promise<boolean> {
    // Reloads use the existing host session. Native provider dispatch still
    // requires a current persisted Backend binding, including operator access.
    if (this.bootstrapCapability === undefined) return true
    try {
      const response = await this.sendFetch('/api/eduai/operator-session', {
        method: 'POST', headers: { 'X-EduAI-Operator-Capability': this.bootstrapCapability, 'content-type': 'application/json' },
        body: JSON.stringify({ taskId: this.taskId }),
      })
      if (!response.ok) return false
      this.bootstrapCapability = undefined
      return true
    } catch {
      return false
    }
  }
}
