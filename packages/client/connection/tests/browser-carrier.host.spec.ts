import { EventEmitter } from 'node:events'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { describe, expect, it, vi } from 'vitest'
import { serveBrowserRequest } from '../src/browser-carrier.ts'
import type { HostConnectionHandle } from '../src/rpc.ts'

describe('browser HTTP observation lifecycle', () => {
  it('contains authority failures arriving after carrier teardown', async () => {
    const request = new EventEmitter() as IncomingMessage
    const destroy = vi.fn()
    const response = Object.assign(new EventEmitter(), { destroy }) as unknown as ServerResponse
    const waiting = Promise.withResolvers<undefined>()
    const entered = Promise.withResolvers<undefined>()
    const connection = {
      async browserRequestRejection() { return undefined },
      watchBrowserRequest() { entered.resolve(undefined); return waiting.promise },
    } as unknown as HostConnectionHandle
    const served = serveBrowserRequest(connection, request, response, async () => {})
    await entered.promise
    response.emit('close')
    waiting.reject(new Error('late authority failure'))
    await served
    expect(destroy).not.toHaveBeenCalled()
    expect(request.listenerCount('aborted')).toBe(0)
    expect(response.listenerCount('close')).toBe(0)
  })

  it('preserves handler failures while the browser is still observing', async () => {
    const request = new EventEmitter() as IncomingMessage
    const response = new EventEmitter() as ServerResponse
    const connection = {
      async browserRequestRejection() { return undefined },
      async watchBrowserRequest() {},
    } as unknown as HostConnectionHandle
    await expect(serveBrowserRequest(connection, request, response, async () => {
      throw new Error('handler failure')
    })).rejects.toThrow('handler failure')
    expect(request.listenerCount('aborted')).toBe(0)
    expect(response.listenerCount('close')).toBe(0)
  })
})
