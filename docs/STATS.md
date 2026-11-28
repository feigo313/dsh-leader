# /state.stats 口径（0.3.0 / D1）

`GET /dsh-leader/api/state` 新增 `stats` 字段（只增不改）。全部为**进程内内存计数**：
进程重启归零；不回放 `audit.jsonl`、不新增落盘文件（`auditCounts` 仍是磁盘口径，两者别混算）。

## 字段

| 字段 | 类型 | 口径 |
|---|---|---|
| `dispatchCount` | number | 进入 [ROUTE] 判定链的派活调用次数（含被拒）；`routeGate` 与默认模型接管都关时不解析、不计数 |
| `deniesByGate` | object | 拒绝按门禁分账，固定五键、恒为整数（下表） |
| `activeCount` | number | 当前根会话名下活跃直接子代理数；无根会话身份时退回全局活跃数 |
| `subagentEnds` | number | 本进程内真实结束的子代理数（重复 end、无法归属的 end 不计） |
| `avgSubagentMs` | number\|null | `subagentEnds > 0` 时的平均时长（四舍五入毫秒）；无结束记录为 `null` |

`deniedCount` 仍是拒绝总数，口径不变；五键与 audit 事件一一对应：

| 键 | 对应 audit 事件 | 拒绝原因 |
|---|---|---|
| `route-gate` | `route-gate`（denied=true） | `[ROUTE]` 头缺失/非法且 `routeGate=enforce` |
| `slice-conflict` | `slice-conflict` | 切片写入范围冲突（`routeGate=enforce`） |
| `self-execution` | `self-execution`（gate=enforce） | 变更路径触线（`selfExecCheck`）或 run 窗口触线（`selfExecReadRun`） |
| `dispatch-cap` | `dispatch-cap`（denied=true） | 活跃子代理达 `maxActiveSubagents` |
| `model-check` | `dispatch`（denied=true） | `routeModelCheck` 声明/实际不符；`dispatchModelRequired` 模型声明不符 |

## deny 理由里的余量（D1）

`selfExecReadRun=enforce` 的 run 拒绝理由追加以下余量，判定逻辑不变：

- `当前窗口 X/Y 次已放行`：X=窗口内已放行次数（被拒不计数），Y=`selfExecRunThreshold`；
- `距释放约 N 分钟`：按窗口内最早一次放行时刻 + 窗口长度向上取整；取不到时刻就不写，不编造。

`dispatch-cap` 拒绝理由写明 `本会话活跃 active/limit`。

## 边界

- 不读 `audit.jsonl` 回放：启动零扫描、`/state` 只读内存，不产生额外 I/O。
- `stats` 是进程累计值；`/leader reset` 只清开关/切片登记/self-exec 计数与 run 余量镜像，不清分账。
- `stats.activeCount` 与顶层 `/state.activeCount` 同源，两者恒等。
- 子代理时长只统计本进程内真实结束（持久化台账里上次进程遗留的 run 不并入）。
