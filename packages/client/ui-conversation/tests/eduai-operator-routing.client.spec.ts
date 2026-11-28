import { describe, expect, it, vi } from 'vitest'
import { EduAiOperatorRoute } from '../src/client/eduai-operator-routing.ts'
import { InputHub } from '../src/client/input/hub.ts'
import { captureEduAiOperatorRoute } from '../../ui-workspace/src/client/navigation.ts'

type TestableInputHub = {
  sink(
    session: { sessionId: string },
    text: string,
    attachments: unknown[],
    mode: 'queue' | 'steer',
    signal: AbortSignal,
  ): Promise<{ kind: string }>
}

type EduAiSessionId = Exclude<Parameters<typeof EduAiOperatorRoute.entries>[0], undefined>

function requestPath(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input
  if (input instanceof URL) return input.toString()
  return input.url
}

async function submitOperatorResponse(response: Response) {
  const fetch = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => requestPath(input) === '/api/eduai/operator-session'
    ? Response.json({ established: true }, { status: 201 }) : response)
  captureEduAiOperatorRoute(
    { pathname: '/', search: '?sessionId=hss_owned&eduaiTaskId=42', hash: '#eduaiCapability=capability' } as Location,
    { state: null, replaceState: vi.fn() } as unknown as History,
  )
  const outcome = await EduAiOperatorRoute.fromLocation(fetch)!.send('Submit once.', new AbortController().signal)
  return { fetch, outcome }
}

describe('EduAI operator browser route', () => {
  it('accepts asynchronous work once and restores its final authorized downloads', async () => {
    vi.useFakeTimers()
    try {
      let complete = false
      let posts = 0
      const fetch = vi.fn(async (input: RequestInfo | URL) => {
        const path = requestPath(input)
        if (path === '/api/eduai/operator-session') return Response.json({ established: true })
        if (path === '/api/eduai/operator-message') {
          posts++
          return Response.json({ run: { runId: 'async-run', status: 'queued' } }, { status: 202 })
        }
        if (path.includes('operator-artifacts')) return Response.json(complete ? [{ id: 17, originalFileName: 'task_42.zip', version: 2 }] : [])
        return Response.json({ task_id: '42', harness_session_id: 'hss_async', entries: [{
          turn_id: 'turn-async', run_id: 'async-run', message: 'Make a project', status: complete ? 'completed' : 'running', summary: complete ? 'Ready' : null,
        }] })
      })
      captureEduAiOperatorRoute(
        { pathname: '/', search: '?sessionId=hss_async&eduaiTaskId=42', hash: '#eduaiCapability=capability' } as Location,
        { state: null, replaceState: vi.fn() } as unknown as History,
      )
      const route = EduAiOperatorRoute.fromLocation(fetch)!
      await route.send('Make a project', new AbortController().signal)
      expect(EduAiOperatorRoute.isProcessing('hss_async' as EduAiSessionId)).toBe(true)
      await vi.advanceTimersByTimeAsync(1500)
      complete = true
      await vi.advanceTimersByTimeAsync(1500)
      expect(posts).toBe(1)
      expect(EduAiOperatorRoute.isProcessing('hss_async' as EduAiSessionId)).toBe(false)
      expect(EduAiOperatorRoute.entries('hss_async' as EduAiSessionId)).toHaveLength(3)
      expect(EduAiOperatorRoute.entries('hss_async' as EduAiSessionId).at(-1)?.downloads?.[0]?.url).toBe('/api/eduai/operator-artifacts?taskId=42&fileId=17')
    } finally { vi.useRealTimers() }
  })
  it('refreshes a restored running turn and replaces its pending result', async () => {
    vi.useFakeTimers()
    try {
      let completed = false
      const fetch = vi.fn(async () => Response.json({
        task_id: '42', harness_session_id: 'hss_recovery', entries: [{
          turn_id: 'turn-recovery', run_id: 'run-recovery', message: 'Recover work',
          status: completed ? 'completed' : 'running', summary: completed ? 'Recovered result' : null,
        }],
      }))
      captureEduAiOperatorRoute(
        { pathname: '/', search: '?sessionId=hss_recovery&eduaiTaskId=42', hash: '' } as Location,
        { state: null, replaceState: vi.fn() } as unknown as History,
      )
      await EduAiOperatorRoute.fromLocation(fetch)!.initialize()
      expect(EduAiOperatorRoute.isProcessing('hss_recovery' as EduAiSessionId)).toBe(true)
      completed = true
      await vi.advanceTimersByTimeAsync(1500)
      expect(EduAiOperatorRoute.entries('hss_recovery' as EduAiSessionId)).toHaveLength(2)
      expect(EduAiOperatorRoute.entries('hss_recovery' as EduAiSessionId)[1]?.text).toContain('Recovered result')
      expect(EduAiOperatorRoute.isProcessing('hss_recovery' as EduAiSessionId)).toBe(false)
    } finally { vi.useRealTimers() }
  })
  it('hydrates persisted operator turns before the first textbox submission without duplicates', async () => {
    const fetch = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      const path = requestPath(input)
      if (path === '/api/eduai/operator-session') return Response.json({ established: true }, { status: 201 })
      if (path === '/api/eduai/operator-transcript?taskId=42') return Response.json({
        task_id: '42', harness_session_id: 'hss_hydrated', entries: [
          { turn_id: 'hst_1', run_id: 'hrn_1', message: 'Print spider.', created_at: '2026-09-15T13:00:00Z', status: 'needs_human_review', summary: 'Printed spider.', error: null },
          { turn_id: 'hst_2', run_id: 'hrn_2', message: 'Print pig.', created_at: '2026-09-15T13:01:00Z', status: 'completed', summary: 'Printed pig.', error: null },
        ],
      })
      return Response.json({ run: { status: 'completed', result: { summary: 'Printed fox.' } } }, { status: 202 })
    })
    captureEduAiOperatorRoute(
      { pathname: '/', search: '?sessionId=hss_hydrated&eduaiTaskId=42', hash: '#eduaiCapability=capability' } as Location,
      { state: null, replaceState: vi.fn() } as unknown as History,
    )
    const route = EduAiOperatorRoute.fromLocation(fetch)!
    await route.initialize()

    expect(EduAiOperatorRoute.entries('hss_hydrated' as EduAiSessionId).map(entry => entry.text)).toEqual([
      'Print spider.', 'EduAI\nPrinted spider.\nStatus: needs_human_review',
      'Print pig.', 'EduAI\nPrinted pig.\nStatus: completed',
    ])
    await route.send('Print fox.', new AbortController().signal)
    expect(EduAiOperatorRoute.entries('hss_hydrated' as EduAiSessionId)).toHaveLength(6)
    expect(fetch).toHaveBeenCalledWith('/api/eduai/operator-transcript?taskId=42', expect.anything())
  })

  it('coalesces duplicate textbox dispatches into one operator-message POST', async () => {
    let resolveResponse!: (response: Response) => void
    const fetch = vi.fn((input: RequestInfo | URL, _init?: RequestInit) => requestPath(input) === '/api/eduai/operator-session'
      ? Promise.resolve(Response.json({ established: true }, { status: 201 }))
      : new Promise<Response>((resolve) => { resolveResponse = resolve }))
    captureEduAiOperatorRoute(
      { pathname: '/', search: '?sessionId=hss_owned&eduaiTaskId=42', hash: '#eduaiCapability=capability' } as Location,
      { state: null, replaceState: vi.fn() } as unknown as History,
    )
    const route = EduAiOperatorRoute.fromLocation(fetch)!

    const first = route.send('Submit once.', new AbortController().signal)
    const duplicate = route.send('Submit once.', new AbortController().signal)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(fetch).toHaveBeenCalledWith('/api/eduai/operator-session', expect.anything())
    expect(fetch).toHaveBeenCalledWith('/api/eduai/operator-message', expect.anything())

    resolveResponse(Response.json({
      run: { status: 'needs_human_review', result: { summary: 'Ready for review.' }, error: null },
    }, { status: 202 }))

    await expect(Promise.all([first, duplicate])).resolves.toEqual([
      { kind: 'success', text: 'EduAI\nReady for review.\nStatus: needs_human_review' },
      { kind: 'success', text: 'EduAI\nReady for review.\nStatus: needs_human_review' },
    ])
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('maps task_not_resumable conflicts to the NeedsRework guidance', async () => {
    const { fetch, outcome } = await submitOperatorResponse(Response.json({ error: 'task_not_resumable' }, { status: 409 }))

    expect(outcome).toEqual({ kind: 'error', text: 'This task is not ready for operator correction. It must be moved to NeedsRework first.' })
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('maps task_session_conflict to reopen-task guidance', async () => {
    const { outcome } = await submitOperatorResponse(Response.json({ error: 'task_session_conflict' }, { status: 409 }))

    expect(outcome).toEqual({ kind: 'error', text: 'This Harness session no longer matches the task. Reopen the task from EduAI.' })
  })

  it('maps task_state_conflict to retry guidance', async () => {
    const { outcome } = await submitOperatorResponse(Response.json({ error: 'task_state_conflict' }, { status: 409 }))

    expect(outcome).toEqual({ kind: 'error', text: 'The task state changed while the correction was being submitted. Reopen the task and try again.' })
  })

  it('maps unknown conflicts to generic conflict guidance', async () => {
    const { outcome } = await submitOperatorResponse(Response.json({ error: 'other_conflict' }, { status: 409 }))

    expect(outcome).toEqual({ kind: 'error', text: 'EduAI could not resume this task because its current state conflicts with the request.' })
  })

  it('maps malformed conflict responses to generic conflict guidance', async () => {
    const { outcome } = await submitOperatorResponse(new Response('not json', { status: 409 }))

    expect(outcome).toEqual({ kind: 'error', text: 'EduAI could not resume this task because its current state conflicts with the request.' })
  })

  it('blocks a distinct operator message while the accepted run is active', async () => {
    let resolveMessage!: (response: Response) => void
    const fetch = vi.fn((input: RequestInfo | URL, _init?: RequestInit) => requestPath(input) === '/api/eduai/operator-session'
      ? Promise.resolve(Response.json({ established: true }, { status: 201 }))
      : new Promise<Response>((resolve) => { resolveMessage = resolve }))
    captureEduAiOperatorRoute(
      { pathname: '/', search: '?sessionId=hss_owned&eduaiTaskId=42', hash: '#eduaiCapability=capability' } as Location,
      { state: null, replaceState: vi.fn() } as unknown as History,
    )
    const route = EduAiOperatorRoute.fromLocation(fetch)!
    const first = route.send('First request.', new AbortController().signal)
    await new Promise(resolve => setTimeout(resolve, 0))

    await expect(route.send('Second request.', new AbortController().signal))
      .resolves.toEqual({ kind: 'error', text: 'EduAI is still processing the previous request.' })
    expect(fetch).toHaveBeenCalledTimes(2)

    resolveMessage(Response.json({ run: { status: 'needs_human_review', result: { summary: 'Ready.' } } }, { status: 202 }))
    await expect(first).resolves.toMatchObject({ kind: 'success' })
  })

  it('shows a local operator transcript and processing state before the terminal result', async () => {
    let resolveMessage!: (response: Response) => void
    const fetch = vi.fn((input: RequestInfo | URL, _init?: RequestInit) => requestPath(input) === '/api/eduai/operator-session'
      ? Promise.resolve(Response.json({ established: true }, { status: 201 }))
      : new Promise<Response>((resolve) => { resolveMessage = resolve }))
    captureEduAiOperatorRoute(
      { pathname: '/', search: '?sessionId=hss_owned&eduaiTaskId=42', hash: '#eduaiCapability=capability' } as Location,
      { state: null, replaceState: vi.fn() } as unknown as History,
    )
    const route = EduAiOperatorRoute.fromLocation(fetch)!
    const emptyTranscript = EduAiOperatorRoute.entries('hss_owned' as EduAiSessionId)
    expect(emptyTranscript).toBe(EduAiOperatorRoute.entries('hss_owned' as EduAiSessionId))
    expect(emptyTranscript).toBe(EduAiOperatorRoute.entries(undefined))

    const pending = route.send('Create the console app.', new AbortController().signal)
    expect(EduAiOperatorRoute.entries('hss_owned' as EduAiSessionId)).not.toBe(emptyTranscript)
    expect(EduAiOperatorRoute.entries('hss_owned' as EduAiSessionId)).toEqual([
      { role: 'operator', text: 'Create the console app.' },
      { role: 'eduai', text: 'Processing…', pending: true },
    ])

    await new Promise(resolve => setTimeout(resolve, 0))
    resolveMessage(Response.json({ run: { status: 'completed', result: { summary: 'Done.' } } }, { status: 202 }))
    await expect(pending).resolves.toEqual({ kind: 'success', text: 'EduAI\nDone.\nStatus: completed' })
    expect(EduAiOperatorRoute.entries('hss_owned' as EduAiSessionId)).toEqual([
      { role: 'operator', text: 'Create the console app.' },
      { role: 'eduai', text: 'EduAI\nDone.\nStatus: completed' },
    ])
  })

  it('releases the composer processing state before publishing a terminal EduAI entry', async () => {
    let resolveMessage!: (response: Response) => void
    const fetch = vi.fn((input: RequestInfo | URL, _init?: RequestInit) => requestPath(input) === '/api/eduai/operator-session'
      ? Promise.resolve(Response.json({ established: true }, { status: 201 }))
      : new Promise<Response>((resolve) => { resolveMessage = resolve }))
    captureEduAiOperatorRoute(
      { pathname: '/', search: '?sessionId=hss_owned&eduaiTaskId=42', hash: '#eduaiCapability=capability' } as Location,
      { state: null, replaceState: vi.fn() } as unknown as History,
    )
    const route = EduAiOperatorRoute.fromLocation(fetch)!
    const terminalProcessingStates: boolean[] = []
    const unsubscribe = EduAiOperatorRoute.subscribe('hss_owned' as EduAiSessionId, () => {
      const entries = EduAiOperatorRoute.entries('hss_owned' as EduAiSessionId)
      if (entries.at(-1)?.role === 'eduai' && entries.at(-1)?.pending !== true) {
        terminalProcessingStates.push(EduAiOperatorRoute.isProcessing('hss_owned' as EduAiSessionId))
      }
    })

    const pending = route.send('Apply the correction.', new AbortController().signal)
    await new Promise(resolve => setTimeout(resolve, 0))
    resolveMessage(Response.json({ run: { status: 'needs_human_review', result: { summary: 'Ready.' } } }, { status: 202 }))

    await expect(pending).resolves.toMatchObject({ kind: 'success' })
    unsubscribe()
    expect(terminalProcessingStates).toEqual([false])
    expect(route.isProcessing()).toBe(false)
  })

  it('routes the actual InputHub submit when navigation captures the deep link after hub construction', async () => {
    const originalFetch = globalThis.fetch
    const fetch = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => requestPath(input) === '/api/eduai/operator-session'
      ? Response.json({ established: true }, { status: 201 }) : Response.json({ run: {
        runId: 'hrn_5', taskId: '42', sessionId: 'hss_owned',
        status: 'needs_human_review', result: { summary: 'Late capture was delivered.' }, error: null,
      } }, { status: 202 }))
    globalThis.fetch = fetch
    try {
      const nativeSend = vi.fn()
      const hub = new InputHub({ get: () => ({ sendSession: nativeSend }) } as never, (() => '') as never)

      captureEduAiOperatorRoute(
        { pathname: '/', search: '?sessionId=hss_owned&eduaiTaskId=42', hash: '#eduaiCapability=capability' } as Location,
        { state: null, replaceState: vi.fn() } as unknown as History,
      )
      const result = await (hub as unknown as TestableInputHub).sink(
        { sessionId: 'hss_owned' }, 'Submit through the textbox.', [], 'queue', new AbortController().signal,
      )

      expect(result).toEqual({ kind: 'success' })
      expect(fetch).toHaveBeenCalledTimes(2)
      expect(nativeSend).not.toHaveBeenCalled()
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('captures an EduAI deep link before URL cleanup and routes the later InputHub through EduAI', async () => {
    const fetch = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => requestPath(input) === '/api/eduai/operator-session'
      ? Response.json({ established: true }, { status: 201 })
      : Response.json({ run: { status: 'needs_human_review', result: { summary: 'Corrected rubric is ready.' }, error: null } }, { status: 202 }))
    const replaceState = vi.fn()
    captureEduAiOperatorRoute(
      { pathname: '/', search: '?sessionId=hss_owned&eduaiTaskId=42', hash: '#eduaiCapability=capability' } as Location,
      { state: null, replaceState } as unknown as History,
    )
    const route = EduAiOperatorRoute.fromLocation(fetch)!
    const nativeSend = vi.fn()
    const hub = new InputHub({ get: () => ({ sendSession: nativeSend }) } as never, (() => '') as never, route)
    const result = await (hub as unknown as TestableInputHub).sink(
      { sessionId: 'hss_owned' },
      'Apply the corrected rubric.',
      [],
      'queue',
      new AbortController().signal,
    )

    expect(result).toEqual({ kind: 'success' })
    expect(replaceState).toHaveBeenCalledExactlyOnceWith(null, '', '/?sessionId=hss_owned&eduaiTaskId=42')
    expect(fetch).toHaveBeenCalledTimes(2)
    const [bootstrapPath, bootstrapOptions] = fetch.mock.calls[0] as unknown as [string, RequestInit]
    expect(bootstrapPath).toBe('/api/eduai/operator-session')
    expect(new Headers(bootstrapOptions.headers).get('X-EduAI-Operator-Capability')).toBe('capability')
    const [path, options] = fetch.mock.calls[1] as unknown as [string, RequestInit]
    expect(path).toBe('/api/eduai/operator-message')
    const headers = new Headers(options.headers)
    expect(headers.has('X-EduAI-Operator-Capability')).toBe(false)
    expect(headers.has('authorization')).toBe(false)
    expect(JSON.parse(options.body as string)).toEqual({ taskId: 42, message: 'Apply the corrected rubric.', requestId: expect.any(String) })
    expect(nativeSend).not.toHaveBeenCalled()
  })

  it('does not fall back to native prompting when a marked EduAI URL lacks a capability', async () => {
    captureEduAiOperatorRoute(
      { pathname: '/', search: '?sessionId=hss_owned&eduaiTaskId=42', hash: '' } as Location,
      { state: null, replaceState: vi.fn() } as unknown as History,
    )
    const route = EduAiOperatorRoute.fromLocation(vi.fn())!
    const nativeSend = vi.fn()
    const hub = new InputHub({ get: () => ({ sendSession: nativeSend }) } as never, (() => '') as never, route)
    const result = await (hub as unknown as TestableInputHub).sink(
      { sessionId: 'hss_owned' },
      'Fix it.',
      [],
      'queue',
      new AbortController().signal,
    )
    expect(result.kind).toBe('error')
    expect(nativeSend).not.toHaveBeenCalled()
  })

  it('fails closed without native prompting when the EduAI request rejects', async () => {
    captureEduAiOperatorRoute(
      { pathname: '/', search: '?sessionId=hss_owned&eduaiTaskId=42', hash: '#eduaiCapability=capability' } as Location,
      { state: null, replaceState: vi.fn() } as unknown as History,
    )
    const fetch = vi.fn(async () => { throw new TypeError('network failure') })
    const route = EduAiOperatorRoute.fromLocation(fetch)!
    const nativeSend = vi.fn()
    const hub = new InputHub({ get: () => ({ sendSession: nativeSend }) } as never, (() => '') as never, route)

    const result = await (hub as unknown as TestableInputHub).sink(
      { sessionId: 'hss_owned' }, 'Fix it.', [], 'queue', new AbortController().signal,
    )

    expect(result.kind).toBe('error')
    expect(fetch).toHaveBeenCalledOnce()
    expect(nativeSend).not.toHaveBeenCalled()
  })

  it('treats a terminal workflow failure as an EduAI failure without native prompting', async () => {
    captureEduAiOperatorRoute(
      { pathname: '/', search: '?sessionId=hss_owned&eduaiTaskId=42', hash: '#eduaiCapability=capability' } as Location,
      { state: null, replaceState: vi.fn() } as unknown as History,
    )
    const route = EduAiOperatorRoute.fromLocation(vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => requestPath(input) === '/api/eduai/operator-session'
      ? Response.json({ established: true }, { status: 201 })
      : Response.json({ run: { status: 'failed', result: null, error: 'executor_failed' } }, { status: 422 })))!
    const nativeSend = vi.fn()
    const hub = new InputHub({ get: () => ({ sendSession: nativeSend }) } as never, (() => '') as never, route)

    const result = await (hub as unknown as TestableInputHub).sink(
      { sessionId: 'hss_owned' }, 'Fix it.', [], 'queue', new AbortController().signal,
    )

    expect(result).toEqual({ kind: 'error', text: 'EduAI operator message was not accepted.' })
    expect(nativeSend).not.toHaveBeenCalled()
  })

  it('calls the browser fetch with the browser global as its receiver', async () => {
    const originalFetch = globalThis.fetch
    const received = vi.fn()
    globalThis.fetch = function (this: unknown, input: RequestInfo | URL, _init?: RequestInit): Promise<Response> {
      received(this)
      if (this !== globalThis) throw new TypeError('invalid fetch receiver')
      return Promise.resolve(requestPath(input) === '/api/eduai/operator-session' ? Response.json({ established: true }, { status: 201 }) : Response.json({
        run: { status: 'completed', result: { summary: 'Done.' }, error: null },
      }, { status: 202 }))
    }
    try {
      captureEduAiOperatorRoute(
        { pathname: '/', search: '?sessionId=hss_owned&eduaiTaskId=42', hash: '#eduaiCapability=capability' } as Location,
        { state: null, replaceState: vi.fn() } as unknown as History,
      )
      const outcome = await EduAiOperatorRoute.fromLocation()!.send('Apply the corrected rubric.', new AbortController().signal)

      expect(outcome).toEqual({ kind: 'success', text: 'EduAI\nDone.\nStatus: completed' })
      expect(received).toHaveBeenCalledWith(globalThis)
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('keeps normal Harness sessions on the native prompt path', async () => {
    const nativeSend = vi.fn(async () => ({ kind: 'success' as const }))
    const hub = new InputHub({ get: () => ({ sendSession: nativeSend }) } as never, (() => '') as never)

    const result = await (hub as unknown as TestableInputHub).sink(
      { sessionId: 'hss_normal' },
      'Continue normally.',
      [],
      'queue',
      new AbortController().signal,
    )

    expect(result).toEqual({ kind: 'success' })
    expect(nativeSend).toHaveBeenCalledOnce()
  })
})
