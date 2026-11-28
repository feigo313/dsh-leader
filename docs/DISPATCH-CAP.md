# 活跃子代理上限（dispatch-cap）

## 一句话
本会话（root parentSessionId）名下的活跃子代理达到 `maxActiveSubagents`（默认 `8`，**镜像宿主硬上限**）时，
插件在宿主报错之前先给一次友好拒绝：`enforce` 拒这一次新建，`audit` 只记账；复用走 `send_message`，
或 `/leader close` 关掉空闲的再派。

## 为什么是 8
- 宿主自己的「同主 Agent 活跃子代理」上限就是 8，插件镜像同一个值：不额外收紧，也不假装能放宽。
- 这道门的价值是**先于宿主给可执行提示**（复用 / 关闭 / 扩容），不是把上限拍小；合同里团队 3–5 人是推荐规模，不是硬上限。

## 配置
改 `$DSH_HOME/dsh-leader/config.json`（热读）或 `PATCH /dsh-leader/api/config`：

| 键 | 默认 | 取值 | 说明 |
| --- | --- | --- | --- |
| `maxActiveSubagents` | `8` | 正整数 | 镜像宿主硬上限；调小等于自己加严，调大不会让宿主多放行 |
| `dispatchCapMode` | `enforce` | `audit` / `enforce` | `audit` 只记 `dispatch-cap` 事件后放行；`enforce` 拒该次新建 |

## 计数口径
- 只数本会话名下的活跃直接子代理：`activeCountForParent(sessionId)`，与 `/leader status` 的「活跃子代理」同一口径。
- `subagent/start` +1，匹配的 `subagent/end` −1；重复 start、重复 end、身份不匹配的 end 都不计（生命周期修复口径）。
- **宿主依赖**：事件必须带 `parentSessionId`；不带的 start 无法归属，不占任何会话的槽位（自执行豁免判定依赖同一字段）。
- 只拦三个派活工具 `subagent` / `subagent_fork` / `subagent_omp`；`send_message` 不在门禁内，复用永远不受限。
- `run_code` 载荷里字面调用 `tools.subagent(...)` 走 self-exec 的 dispatch 分类，不经过这道门（已知盲区）。
- 与 `routeGate` 无关：`routeGate=off` 也照拦；只有合同关闭（`enabled=false` 或本会话 `/leader off`）时不做任何判定。
- 状态可诊断：`GET /dsh-leader/api/state` 暴露 `maxActiveSubagents` 与 `dispatchCapMode`，并给出当前根会话的 `activeCount`；审计事件 `dispatch-cap` 带 `gate`、`tool`、`session`、`ok` / `denied`、`active`、`limit`、`totalActive`。

## 拒绝理由（enforce）
> 活跃子代理已达上限 N（本会话活跃 N）：不再新建。请 send_message 复用已有子代理，或 /leader close 关闭空闲的再派；确需扩容改 $DSH_HOME/dsh-leader/config.json 的 maxActiveSubagents（或 PATCH /dsh-leader/api/config）。/leader reset 不适用此门：它只重置会话开关，不释放名额、也不改上限。

## 审计
`audit.jsonl` 里 `event:"dispatch-cap"`：`gate`（audit/enforce）、`tool`、`session`、`ok`/`denied`、`active`、`limit`、`totalActive`。

## 已知边界
- 软拒，不是物理限制；与宿主上限同值，竞态下宿主仍可能先报错。
- 插件重载后内存计数归零：重载前已在跑的子代理要等下一次 `start` 才重新入账（`runs.json` 台账按已结束处理，只用于归档，不重建计数）。
- Agent 面板里堆积的历史会话不算活跃：本口径只按 `start` / `end` 事件记账，已结束却未归档的不占名额。
- 子代理会话派活时数的是它自己的直接子代理，不是 root 的全量后代。
