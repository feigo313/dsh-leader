# 活跃子代理上限（dispatch-cap）

## 一句话
本会话（root parentSessionId）名下的活跃子代理达到生效上限时，插件在宿主报错前先给友好拒绝：
`enforce` 拒这一次新建，`audit` 只记账；复用走 `send_message`，或 `/leader close` 关闭空闲的再派。

## 生效上限（D2）
1. 优先读宿主 settings：`ctx.get('settings').describe()` → `ns === 'subagent'` → `value.maxActiveSubagents`（正整数）。
   启动探一次；读不到/非法就在首次门禁、`/leader status` 或 `/state` 时再探一次。
2. 仍读不到 → 回退 `config.maxActiveSubagents`（默认 `8`，与宿主出厂上限同值）。
- `/state` 暴露：`capSource`（`host-settings` | `config`）、`effectiveMaxActiveSubagents`（生效值）、`maxActiveSubagents`（配置值）。
- 宿主值优先于配置；运行期改宿主设置需重启插件。读不到时不装懂：回退配置值，理由里标「配置文件」。

## 配置
改 `$DSH_HOME/dsh-leader/config.json`（热读）或 `PATCH /dsh-leader/api/config`：

| 键 | 默认 | 取值 | 说明 |
| --- | --- | --- | --- |
| `maxActiveSubagents` | `8` | 正整数 | 宿主读不到时的回退值；宿主可读时不生效 |
| `dispatchCapMode` | `enforce` | `audit` / `enforce` | `audit` 只记 `dispatch-cap` 后放行；`enforce` 拒该次新建 |

## 计数口径
- 只数本会话名下的活跃直接子代理：`activeCountForParent(sessionId)`，与 `/leader status` 同一口径。
- `subagent/start` +1，匹配的 `subagent/end` −1；重复 start、重复 end、身份不匹配的 end 都不计。
- **宿主依赖**：事件须带 `parentSessionId`；不带的 start 无法归属，不占任何会话槽位。
- 只拦 `subagent` / `subagent_fork` / `subagent_omp`；`send_message` 不在门禁内。
- `run_code` 载荷里字面调 `tools.subagent(...)` 走 self-exec 的 dispatch 分类，不经过这道门（已知盲区）。

## 审计与理由
- `audit.jsonl`：`event:"dispatch-cap"` → `gate`、`tool`、`session`、`ok`/`denied`、`active`、`limit`、`capSource`、`configuredLimit`、`totalActive`。
- enforce 理由：活跃子代理已达上限 N（宿主设置/配置文件；本会话活跃 a/N）→ send_message 复用或 /leader close 关空闲；宿主来源提示改宿主设置，配置来源给 config.json / PATCH；`/leader reset` 不适用（只重置会话开关）。

## 已知边界
- 软拒，不是物理限制；竞态下宿主仍可能先报错。
- 插件重载后内存计数归零：重载前在跑的子代理要等下一次 `start` 才重新入账（`runs.json` 只用于归档）。
- Agent 面板里堆积的历史会话不算活跃；只按 `start` / `end` 事件记账。
- 子代理会话派活时数它自己的直接子代理，不是 root 的全量后代。
