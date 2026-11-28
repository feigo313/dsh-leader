# 活跃子代理上限（dispatch-cap）

## 一句话
本会话（root parentSessionId）名下的活跃子代理达到**生效上限**时，插件在宿主报错前先给友好拒绝：
`enforce` 拒这一次新建，`audit` 只记账；复用走 `send_message`，或 `/leader close` 关闭空闲的再派。

**宿主设置才是硬容量**；插件限额只能把上限调低，不能超过宿主。

## 生效上限（D2 + W3 + 插件并发限额）

1. **宿主真值**：宿主 `maxActiveSubagents` 是 schemastery 的 **volatile 设置**（默认 `8`，官方设置页可调，
  上限 `Number.MAX_SAFE_INTEGER`；见 `dsh-subagent/src/index.ts:197`），不是写死的硬上限。
   每次门禁 / `/leader status` / `/state` 读都按 **5 秒 TTL** 重探宿主 settings——
   `ctx.get('settings').describe()` → `ns === 'subagent'` → `value.maxActiveSubagents`（正整数）。
   宿主 `describe()` 每次调用都按实时配置重建描述符（`dsh-settings/src/index.ts:302`），
   所以运行期改宿主设置最迟 5 秒后生效，**不需要重启插件**。
2. **读不到回退镜像**：宿主值缺失/非法 → 回退 `config.maxActiveSubagents`（默认 `8`，宿主默认值的镜像），
   `capSource=config`。若此前读到过宿主值、这次突然读不到，只记一条 `degraded`（`where=dispatch-cap-host`），
   恢复后自动重新采用宿主值并重置该标记。
3. **插件限额 clamp**：`concurrencyLimit`（默认 `null`＝跟随宿主）只能把上限调低——
   **生效值 = min(宿主上限, concurrencyLimit ?? 宿主上限)**，即插件限额不得高于宿主上限。
4. `/state` 暴露四个字段：`effectiveMaxActiveSubagents`（clamp 后的生效值）、
   `capSource`（宿主值来源 `host-settings` | `config`）、`hostMaxActiveSubagents`（宿主上限或回退镜像）、
   `hostCapSource`（同 `capSource`，语义更明确）、`concurrencyLimit`（插件限额，`null`＝跟随）。

| 情形 | 生效上限 | capSource | hostCapSource |
|---|---|---|---|
| 宿主 4，未设限额 | 4 | host-settings | host-settings |
| 宿主 8，`concurrencyLimit=3` | 3 | host-settings | host-settings |
| 宿主 4，`concurrencyLimit=32` | 4（clamp） | host-settings | host-settings |
| 宿主读不到，`concurrencyLimit=3` | 3 | config | config |

## 配置
改 `$DSH_HOME/dsh-leader/config.json`（热读）、`PATCH /dsh-leader/api/config`；
要把键删回 cordis/出厂默认用 `DELETE /dsh-leader/api/config`（body `{"keys":[…]}`，`dispatchModel`/`dispatchEffort` 的 `null` 是合法值，不是删键）。

| 键 | 默认 | 取值 | 说明 |
| --- | --- | --- | --- |
| `maxActiveSubagents` | `8` | 正整数 | 宿主读不到时的回退值（宿主默认 8 的镜像）；宿主可读时不生效 |
| `concurrencyLimit` | `null` | `1`–`4096` / `null` | 插件侧「同时开启的 agent 数」；只能把宿主上限调低，`null`＝跟随宿主 |
| `dispatchCapMode` | `enforce` | `audit` / `enforce` | `audit` 只记 `dispatch-cap` 后放行；`enforce` 拒该次新建 |

## 计数口径
- 只数本会话名下的活跃直接子代理：`activeCountForParent(sessionId)`，与 `/leader status` 同一口径。
- `subagent/start` +1，匹配的 `subagent/end` −1；重复 start、重复 end、身份不匹配的 end 都不计。
- **宿主依赖**：事件须带 `parentSessionId`；不带的 start 无法归属，不占任何会话槽位。
- 只拦 `subagent` / `subagent_fork` / `subagent_omp`；`send_message` 不在门禁内。
- `run_code` 载荷里字面调 `tools.subagent(...)` 走 self-exec 的 dispatch 分类，不经过这道门（已知盲区）。

## 审计与理由
- `audit.jsonl`：`event:"dispatch-cap"` → `gate`、`tool`、`session`、`ok`/`denied`、`active`、
  `limit`（生效值）、`capSource`、`configuredLimit`、`hostLimit`、`pluginLimit`、`totalActive`。
- enforce 理由：`活跃子代理已达上限 N（插件限额 P / 宿主上限 H；来源：宿主设置|配置文件；本会话活跃 a/N）`
  → `send_message` 复用或 `/leader close` 关空闲；宿主设置才是硬容量，插件限额不得高于它；
  `/leader reset` 不适用（只重置会话开关，不释放名额、也不改上限）。

## 已知边界
- 软拒，不是物理限制；竞态下宿主仍可能先报错。
- 插件重载后内存计数归零：重载前在跑的子代理要等下一次 `start` 才重新入账（`runs.json` 只用于归档）。
- Agent 面板里堆积的历史会话不算活跃；只按 `start` / `end` 事件记账。
- 子代理会话派活时数它自己的直接子代理，不是 root 的全量后代。
- 宿主设置读不到期间用回退镜像值；镜像高于宿主真实值时会晚一步拦（宿主自己仍会报错）。
