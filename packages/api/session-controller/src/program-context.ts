/** Durable Host-owned context shared by program integrations and the native transcript. */
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { Session } from '@deepseek-ai/dsh-session'

/**
 * Append one immutable program record without running the Agent or impersonating an operator.
 * @param session - exact attached Session owned by the caller.
 * @param entryId - stable source-record identity, scoped to this Session.
 * @param text - recorded program instructions or pipeline result, without credentials.
 * @returns whether a new context message was appended.
 */
export function recordProgramContext(session: Session, entryId: string, text: string): boolean {
  if (entryId.trim() === '' || entryId.length > 256 || text.trim() === '') {
    throw new Error('program context requires an entry identity and text')
  }
  const plugin = `eduai/program/${entryId}`
  const existing = session.snapshotEvents().find(event => event.type === 'user/message'
    && event.data.source.kind === 'plugin' && event.data.source.plugin === plugin)
  if (existing?.type === 'user/message') {
    if (JSON.stringify(existing.data.content) !== JSON.stringify([{ type: 'text', text }])) {
      throw new Error('program context identity already contains different text')
    }
    return false
  }
  session.append('user/message', createUserMessage({
    source: { kind: 'plugin', plugin, form: 'recall' },
    content: [{ type: 'text', text }],
  }), { surfaceOp: 'append' })
  return true
}
