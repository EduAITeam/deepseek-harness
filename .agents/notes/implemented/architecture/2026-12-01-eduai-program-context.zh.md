# Agent Note: EduAI 原生任务对话中的程序上下文

Status: implemented

[English](2026-12-01-eduai-program-context.md) | 中文

## Problem

EduAI 在原生 Agent 循环之外运行任务流水线。打开该 Session 时，只能看到操作员轮次，缺少用于说明任务的程序指令和 QA 结果。

## Decision

仅供 Host 使用的 Session Controller 方法 `recordProgramContext` 追加带来源且 `form: recall` 的普通 user 消息，然后刷新持久化。每个 Session 中稳定的记录标识允许相同内容重试，并拒绝冲突文本。调用方负责任务授权与凭证过滤。没有浏览器端点，也不新增事件类型。

轮次前的程序消息可能先于首个系统提示存在。首次请求时，循环以系统头替换仅含 user 消息的 surface，再按顺序回忆被替换的消息并引用来源事件。原始事件继续持久保存，不伪造模型轮次或工具结果。

## Alternatives considered

**独立记录覆盖层**会重复原生持久化、分页与重新加载逻辑，而且无法向模型提供相同的任务历史。

**伪造 Assistant 轮次**会把程序记录误表示为模型输出。带来源的回忆上下文保留记录的真实出处。

**在步骤外追加空系统消息**会违反系统消息必须属于已开启模型步骤的 Session 不变量。在请求时使用普通 surface replacement 可以保留该不变量。

## Consequences

原生历史与模型请求共享同一份记录输入。已有任务 Session 可以接收已持久化的程序记录，无需重新运行流水线。请求重建与组合循环测试覆盖首个提示顺序、重放和幂等性。真实提供方与部署后浏览器验收仍需在部署时验证；该 API 无法恢复调用程序从未持久化的指令。
