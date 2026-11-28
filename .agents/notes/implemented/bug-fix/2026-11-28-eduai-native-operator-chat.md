# Agent Note: Use native Harness turns for EduAI operator chat

Status: implemented

English | [中文](2026-11-28-eduai-native-operator-chat.zh.md)

## Problem

The EduAI composer substitutes workflow execution for conversational turns. It rejects attachments and gates replies on task rework status; its polling transcript duplicates native conversation responsibilities.

## Decision

The deep-link adapter exchanges operator access and delegates messages to the native Session input path. Native event history owns rendering, persistence, streaming, queueing and steering. The EduAI transcript overlay is removed. The admin panel opens the same native chat at every task status. Backend binding and model authorization remain Host-owned.

## Alternatives considered

**Extend the workflow composer.** Adding attachment transport and a second message queue retains two transcript authorities and couples ordinary questions to full_work execution. The native composer already owns these operations.

## Consequences

Native turns do not launch full_work, update task QA, or publish task deliverables. Existing workflow endpoints retain those responsibilities. Native workspace tools remain restricted by the Host policy, so accepting an uploaded file does not imply unrestricted filesystem or spreadsheet execution.
