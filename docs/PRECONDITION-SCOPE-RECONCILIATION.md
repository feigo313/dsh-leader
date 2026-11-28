# Precondition 写入清单对账 —— A 方案的复活条件

状态：**不实施，也不排期**。当前只做「声明层」检查：`[ROUTE]` 的 `写入范围` 与 `[SLICE-n]` 的 `scope` 由
`lib/route.js` 解析、`lib/slices.js` 做会话级冲突检测；它们只证明「声明存在且格式完整」，不证明声明属实
（`lib/route.js` 头注释原话：只验「声明存在、字段完整、形态合法」，不验「声明属实」）。本文件记录 A 方案（宿主写入清单/diff 对账）为何停在纸面，
以及什么条件下才允许复活。

## 事实源缺失（2026-11-28 核对 DSH 0.2.2-rc.5）

- `subagent/start` / `subagent/end` 载荷只有身份与结局：`runId / provider / parentSessionId / id / local`，
  end 再加 `stopReason`、`lastAssistantMessage`，**没有任何路径或写入集合**（`dsh-subagent/src/types.ts:95-124`）。
- cordis 服务 `subagents`（`SubagentRuntime`）的公开方法只有启动、消息、中断、树查询、provider 注册等，
  **没有 diff / write-manifest / 写入清单 API**（`dsh-subagent/src/index.ts:239-548`）。
- 宿主里带「写入范围」语义的概念只有团队任务板的 `writeScopes`：声明式、只做重叠告警，「会警告进行中工作的
  重叠，而不阻止认领或授权写入」（`dsh-agent-team/README.zh.md:134`），不是观测事实。
- 会话日志能反推「可能写了什么」，但那是推断：shell / `run_code` / 子代理嵌套调用无法可靠归属，且属于
  「被审计者交自己的账」。因此不做子代理自报对账，也不从结果文本解析路径。

## A 方案复活条件（全部满足才进入实施）

1. 宿主发布按子会话或 `runId` 归属的写入清单 / diff API：稳定服务名、稳定返回形状、明确嵌套子代理与外部
   provider 的归属规则。
2. 覆盖 shell、`run_code` 等间接写入；路径口径与工作区一致（相对/绝对、大小写、符号链接）。
3. 有一次真实回归证明清单与文件系统最终状态一致（不是只信文档或类型）。
4. 与 `tools/pre-execute` 的时序明确：调用前只有声明，调用后才有事实；两者不得混为同一道门。

## 复活后的实施顺序

- 默认 `off`：只保留解析与降级路径，不注入合同句、不拦截。
- `audit`：只记录 declared vs observed、缺失与越界，不 deny、不改参数；审计事件带 `runId`、session、差异样本。
- 显式开启后才在合同/派活提示注入一句对账要求；即便 `enforce`，也只能影响后续调用，已发生的写入无法撤回。
- 任何 API 缺失、超时或形状不符：回到 `off`，记 `degraded`，不猜、不伪造、不改用自报数据兜底。

## 非目标

- 不把子代理自报写域当事实，不从散文或最终回答里解析路径，不做事后改写或「追认」。
- 不为等待该 API 预留半成品开关；复活前 `writeScope` 只作为派活声明与冲突提示使用。
