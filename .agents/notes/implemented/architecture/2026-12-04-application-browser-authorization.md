# Agent Note: Application browser authorization

Status: implemented

English | [中文](2026-12-04-application-browser-authorization.zh.md)

## Problem

A persistent native browser cookie authenticates a browser to the Host. An embedding application's task assignment can change while HTTP responses or WebSockets remain open. Native authentication alone cannot express revocable task authority or filter a shared Host's session lists.

## Decision

Connection accepts one effect-owned application browser policy. A trusted single-use launch URL transfers an opaque application credential into the authority-bound native signed cookie. Host/Origin checks and native cookie verification remain mandatory. The application owns credential validation, invocation authorization, result projection, and idle revocation observation.

HTTP checks authority before dispatch and result delivery. Exact Fetch bodies recheck before reading and delivering chunks. The physical HTTP carrier observes authority throughout handler and response lifetime. Gateway authorizes decoded WebSocket requests, projects each frame, and observes idle sockets. Failed authority closes observation without cancelling independently admitted agent work. Policy disposal closes observers and leaves protected carriers fail closed. Unsupported synchronous browser carriers are denied. Shell-owned carriers retain their existing trust contract without an application policy.

The [browser token authentication decision](2026-08-24-browser-token-authentication.md) remains authoritative for native authentication. This decision supplements its complete-Host authority model only when an application policy is installed. It does not archive that decision.

Embedding deployments set Connection's `requireBrowserPolicy` configuration to true. The native API then denies browser authority before the application plugin registers its policy, including after process restart or failed plugin initialization. The standalone default remains false.

## Alternatives considered

Changing native session identity on reassignment loses the stable execution target. Rotating the native signing key revokes unrelated users. Checking only at launch leaves existing cookies and idle connections authorized. An application policy retains native identity and authentication while enforcing current authority at delivery.

## Consequences

Applications must constrain every exposed operation and result. An unavailable authority service denies access. Applications bound the idle observation interval; already delivered data cannot be recalled. The native policy API enforces authority without importing application database or assignment models.

## Verification

Connection and Gateway tests cover signed credential transfer, native authentication, denied dispatch, response projection, scope checks, idle socket termination, streaming HTTP revocation, observer disposal, and completion of independent work after observation closes. The owning source files retain per-file 100% coverage.
