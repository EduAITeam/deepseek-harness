import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime, { createUserMessage } from '@deepseek-ai/dsh-llm'
import SessionStore, { Session, SessionId } from '@deepseek-ai/dsh-session'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { recordProgramContext } from '../src/program-context.ts'

const id = SessionId('eduai-task-10')

describe('Host program context in the native Session', () => {
  it('records program instructions before any operator turn and retains them on replay', () => {
    const session = Session.create(id)
    expect(recordProgramContext(session, 'task-instructions', 'EduAI task #10: Print Hello, World!')).toBe(true)
    expect(recordProgramContext(session, 'result-run-1', 'QA: 100. Generated Program.cs.')).toBe(true)
    const restored = Session.create(id, session.snapshotEvents())
    expect(recordProgramContext(restored, 'task-instructions', 'EduAI task #10: Print Hello, World!')).toBe(false)
    expect(restored.snapshotEvents().filter(event => event.type === 'user/message')).toHaveLength(2)
    expect(restored.deriveMessages().filter(message => message.role !== 'system').map(message => ({ role: message.role, source: message.source, content: message.content }))).toMatchInlineSnapshot(`
      [
        {
          "content": [
            {
              "text": "EduAI task #10: Print Hello, World!",
              "type": "text",
            },
          ],
          "role": "user",
          "source": {
            "form": "recall",
            "kind": "plugin",
            "plugin": "eduai/program/task-instructions",
          },
        },
        {
          "content": [
            {
              "text": "QA: 100. Generated Program.cs.",
              "type": "text",
            },
          ],
          "role": "user",
          "source": {
            "form": "recall",
            "kind": "plugin",
            "plugin": "eduai/program/result-run-1",
          },
        },
      ]
    `)
  })
  it('rejects source identity reuse without rewriting history or creating a turn', () => {
    const session = Session.create(id)
    recordProgramContext(session, 'task-instructions', 'Original task')
    expect(() => recordProgramContext(session, 'task-instructions', 'Different task')).toThrow('different text')
    expect(session.snapshotEvents().map(event => event.type)).toEqual(['user/message'])
  })
  it('keeps task sessions separate and rejects malformed program records', () => {
    const first = Session.create(id)
    const second = Session.create(SessionId('eduai-task-11'))
    recordProgramContext(first, 'task-instructions', 'Task 10')
    recordProgramContext(second, 'task-instructions', 'Task 11')
    expect(second.deriveMessages().find(message => message.role === 'user')?.content).toEqual([{ type: 'text', text: 'Task 11' }])
    for (const [entry, text] of [['', 'text'], ['x'.repeat(257), 'text'], ['entry', ' ']]) {
      expect(() => recordProgramContext(first, entry!, text!)).toThrow('requires an entry identity and text')
    }
  })
})


describe('program context in an ordinary native Agent loop', () => {
  it('sends recorded inputs and QA results to the model before the latest operator message', async () => {
    const ctx = new Context()
    try {
      await ctx.plugin(LlmRuntime)
      await ctx.plugin(SessionStore)
      await ctx.plugin(SessionProjectionRegistry)
      await ctx.plugin(SystemPrompt, { personaPrefix: "You are EduAI's assistant for task #10." })
      await ctx.plugin(ToolRuntime)
      await ctx.plugin(AgentRegistry)
      await ctx.plugin(AgentLoop, { agents: [] })
      const adapter = new MockAdapter([textResponse('QA 100; Program.cs was generated.')])
      ctx.llm.registerAdapter(['mock'], adapter)
      const agent = await ctx.agentLoop.create(SessionId('eduai-task-loop'), { provider: 'mock', model: 'mock' })
      recordProgramContext(agent.session, 'task-instructions', 'Print Hello, World!')
      recordProgramContext(agent.session, 'result-run-1', 'QA: 100. Generated Program.cs.')
      const idle = new Promise<void>((resolve) => {
        const off = ctx.on('agent/status', ({ agent: subject, status }) => {
          if (subject === agent && status === 'idle') { off(); resolve() }
        })
      })
      agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'What did you do?' }] }))
      await idle
      expect(adapter.requests).toHaveLength(1)
      const request = adapter.requests[0]!
      expect(request.messages.map(message => message.role)).toEqual(['system', 'user', 'user', 'user'])
      expect(JSON.stringify(request.messages)).toContain('QA: 100. Generated Program.cs.')
      expect(request.messages.at(-1)?.content).toEqual([{ type: 'text', text: 'What did you do?' }])
      const restored = Session.create(agent.session.id, agent.session.snapshotEvents())
      expect(JSON.stringify(restored.deriveMessages())).toContain('QA 100; Program.cs was generated.')
      expect(recordProgramContext(restored, 'result-run-1', 'QA: 100. Generated Program.cs.')).toBe(false)
    } finally {
      await ctx.fiber.dispose()
    }
  })
})
