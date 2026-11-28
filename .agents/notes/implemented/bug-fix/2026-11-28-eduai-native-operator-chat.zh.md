# Agent Note: EduAI 操作员聊天使用原生 Harness 对话轮次

Status: implemented

[English](2026-11-28-eduai-native-operator-chat.md) | 中文

## Problem

EduAI 输入框使用工作流执行代替普通对话轮次。它拒绝附件，并根据任务返工状态限制回复；轮询记录重复承担原生对话的职责。

## Decision

深链接适配器交换操作员访问权限后，将消息交给原生 Session 输入流程。原生事件历史负责渲染、持久化、流式输出、排队和插话。EduAI 记录覆盖层被移除。管理面板在所有任务状态下打开同一个原生聊天。Backend 绑定和模型授权仍由 Host 管理。

## Alternatives considered

**扩展工作流输入框。** 添加附件传输和第二套消息队列会保留两个对话记录来源，并使普通问题依赖 full_work 执行。原生输入框已负责这些操作。

## Consequences

原生对话轮次不启动 full_work、不更新任务 QA，也不发布任务交付物。现有工作流端点保留这些职责。原生工作区工具仍受 Host 策略限制，因此接受上传文件不代表拥有不受限制的文件系统或电子表格执行能力。
