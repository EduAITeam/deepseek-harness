# Agent Note: EduAI program context in native task conversations

Status: implemented

English | [中文](2026-12-01-eduai-program-context.zh.md)

## Problem

EduAI runs its task pipeline outside the native Agent loop. Opening that Session shows operator turns without the program instructions or QA results that explain the task.

## Decision

The Host-only Session Controller method `recordProgramContext` appends ordinary sourced user messages with `form: recall`, then flushes persistence. A stable per-Session record identity admits an identical retry and rejects conflicting text. The caller owns task authorization and credential filtering. There is no browser endpoint and no new event type.

Pre-turn program messages may exist before the first system prompt. At first dispatch the loop replaces that user-only surface with the system head, then recalls the displaced messages in order with source-event provenance. Original events remain durable; no synthetic model turns or tool results are created.

## Alternatives considered

**A separate transcript overlay** would duplicate native persistence, pagination and reload behavior, and would not give the model the same task history.

**A fabricated assistant turn** would misrepresent program records as model output. Sourced recalled context preserves their actual origin.

**An empty system message outside a step** would violate the Session invariant that system messages belong to an open model step. Ordinary surface replacement at dispatch preserves that invariant.

## Consequences

Native history and model requests share the same recorded inputs. Existing task Sessions can receive their persisted program records without rerunning the pipeline. Request-reconstruction and composed-loop tests cover first-prompt ordering, replay and idempotency. Live provider and deployed browser acceptance remain deployment checks; this API cannot recover instructions that the calling program never persisted.
