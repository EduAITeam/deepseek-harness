import { describe, expect, it, vi } from 'vitest'
import { EduAiOperatorRoute } from '../src/client/eduai-operator-routing.ts'
import { InputHub } from '../src/client/input/hub.ts'
import { captureEduAiOperatorRoute } from '../../ui-workspace/src/client/navigation.ts'

type TestableInputHub = {
  sink(session: { sessionId: string }, text: string, attachments: string[], mode: 'queue' | 'steer', signal: AbortSignal): Promise<{ kind: string }>
}

function setup(sessionId: string, fetch: typeof globalThis.fetch, capability = '#eduaiCapability=capability') {
  const replaceState = vi.fn()
  captureEduAiOperatorRoute(
    { pathname: '/', search: `?sessionId=${sessionId}&eduaiTaskId=42`, hash: capability } as Location,
    { state: null, replaceState } as unknown as History,
  )
  const route = EduAiOperatorRoute.fromLocation(fetch)!
  const nativeSend = vi.fn(async () => ({ kind: 'success' as const }))
  const hub = new InputHub({ get: () => ({ sendSession: nativeSend }) } as never, (() => 'Session unavailable') as never, route) as unknown as TestableInputHub
  return { route, hub, nativeSend, replaceState }
}

describe('EduAI native Harness conversation', () => {
  it('uses native attachments, queue and steer repeatedly without a task workflow or QA status', async () => {
    const fetch = vi.fn(async () => Response.json({ established: true }, { status: 201 }))
    const { hub, nativeSend, replaceState } = setup('hss_native', fetch)
    const session = { sessionId: 'hss_native' }
    const signal = new AbortController().signal
    expect(await hub.sink(session, 'Read this spreadsheet.', ['xlsx-draft'], 'queue', signal)).toEqual({ kind: 'success' })
    expect(await hub.sink(session, 'One more question after QA passed.', [], 'queue', signal)).toEqual({ kind: 'success' })
    expect(await hub.sink(session, 'Consider this while working.', ['image-draft'], 'steer', signal)).toEqual({ kind: 'success' })
    expect(nativeSend.mock.calls).toEqual([
      [session, 'Read this spreadsheet.', ['xlsx-draft'], 'queue', signal],
      [session, 'One more question after QA passed.', [], 'queue', signal],
      [session, 'Consider this while working.', ['image-draft'], 'steer', signal],
    ])
    expect(fetch).toHaveBeenCalledExactlyOnceWith('/api/eduai/operator-session', expect.objectContaining({
      headers: { 'X-EduAI-Operator-Capability': 'capability', 'content-type': 'application/json' },
      body: JSON.stringify({ taskId: 42 }),
    }))
    expect(replaceState).toHaveBeenCalledExactlyOnceWith(null, '', '/?sessionId=hss_native&eduaiTaskId=42')
  })

  it.each([401, 403, 503])('does not submit when bootstrap authorization returns %s', async (status) => {
    const { hub, nativeSend } = setup(`hss_denied_${status}`, vi.fn(async () => new Response(null, { status })))
    expect(await hub.sink({ sessionId: `hss_denied_${status}` }, 'Hello', [], 'queue', new AbortController().signal))
      .toEqual({ kind: 'error', text: 'Session unavailable' })
    expect(nativeSend).not.toHaveBeenCalled()
  })

  it('contains bootstrap network errors without sending a native prompt', async () => {
    const { hub, nativeSend } = setup('hss_network', vi.fn(async () => { throw new TypeError('fetch failed') }))
    expect((await hub.sink({ sessionId: 'hss_network' }, 'Hello', [], 'queue', new AbortController().signal)).kind).toBe('error')
    expect(nativeSend).not.toHaveBeenCalled()
  })

  it('resumes native history after reload without fetching the workflow transcript', async () => {
    const fetch = vi.fn()
    const { hub, nativeSend } = setup('hss_reload', fetch, '')
    await hub.sink({ sessionId: 'hss_reload' }, 'Continue.', [], 'queue', new AbortController().signal)
    expect(nativeSend).toHaveBeenCalledOnce()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('leaves unrelated native sessions on the native path', async () => {
    const fetch = vi.fn()
    const { hub, nativeSend } = setup('hss_owned', fetch)
    await hub.sink({ sessionId: 'hss_other' }, 'Continue.', [], 'queue', new AbortController().signal)
    expect(nativeSend).toHaveBeenCalledOnce()
    expect(fetch).not.toHaveBeenCalled()
  })
})
