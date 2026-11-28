# dsh-leader

[English](README.md) | [中文](README.zh.md)

给 DeepSeek Harness 的根会话主代理注入一份「Leader 合同」：主代理只做大管家（统筹 / 切片 / 派活 / 验收），实现类工作交给子代理；子代理与嵌套会话不注入，避免套娃。

注入之外还提供两条可观测通道（事件记账、调用级派活审计）和一套设置面（只读状态卡 + 手动刷新、子代理默认值卡、本地 HTTP API + 运行期配置层）。零运行时依赖，只用 Node 内置模块；ESM，需要 Node.js 22 或更新。

变更记录见 [CHANGELOG.md](CHANGELOG.md)。

## 注入什么

注入的是一份约束主代理分工方式的合同，要点：

- **角色**：本会话主代理是 leader——理解目标、定计划、切片、派活、审计、整合、汇报；实现类工作默认交给子代理，只有切不开的部分才自己动手。
- **什么时候必须派**：要改 ≥2 个文件；需要 ≥3 次工具调用的调研、验证或排障；有可并行的独立分支；预计产出 >200 行代码或要大量读取；交付物 >1 个。
- **`[ROUTE]` 头**：每次派活的 prompt 第一行是 `[ROUTE] 形态=…｜理由=…｜写入范围=…｜验收=…`。四个字段名是固定的中文词（门禁按字面解析），值可自由书写；`model=` 与 `effort=` 可选。
- **切片**：并行只切互不相交的片。同一产物路径只允许一个 owner；公共文件（README、package.json、入口文件、锁文件）单点处理；每片自带验收。
- **验收分离**：写代码的不给自己签字。宿主没有 verifier 角色，验收就是一个普通平级 worker 子代理，仅用 prompt 约束它只读并返回 pass/fail＋证据；leader 也可亲自核对 diff、数字与回滚路径。
- **不许干等**：子代理回报后立刻整合，并重新看剩余工作还有没有能并行切的片；有容量还空转算违约。
- **反绕过**：明确不许「先直接做完再总结」。

合同文本是外置的：`$DSH_HOME/dsh-leader/protocol.md`（用户覆盖）优先于包内 `protocol.default.md`（出厂兜底）。两份都按 mtime+size 热读，改完下一轮生效，不用重启。出厂文本默认英文（同义内容下英文 token 比中文约省 24%），中文版另存 `protocol.zh.md`；两份都可整份替换到覆盖路径。

## 通道（三条）

| # | 通道 | 做什么 | 不做什么 |
| --- | --- | --- | --- |
| 1 | `systemPrompt.section` 注入 | 根会话 system prompt 出现合同；子代理 / 嵌套会话跳过 | 不碰工具权限、不 append 消息 |
| 2 | 事件观测 | 监听 `subagent/start`、`subagent/end` 记账（0 token）、静默告警计时、`/leader status` 计数 | 不阻塞、不等待子代理、不自动替人决策 |
| 3 | `tools/pre-execute` 调用级审计 / 软拒 | 读 `exec.arguments.prompt` 的 `[ROUTE]` 头；`audit` 记账、`enforce` 对缺头、切片冲突或达活跃上限的新建派活 `deny` | **不摘工具、不改参数、不冒充物理限制** |

第 3 条只是**调用级软拒**：工具始终可见，参数原样传给下游；`deny` 只拒绝这一次调用，模型仍可再次发起。插件只能验证「声明存在且互不冲突」，不能验证「声明属实」（见「边界」一节）。

## 行为

- **注入**：只对根会话返回合同文本；`origin=subagent`、`delegationDepth>0`、有 `parentSession(Id)` 的会话一律返回空串。
- **开关**：默认跟随配置 `enabled`。取得 session id 且会话状态可写时，`/leader on|off` 只改本会话；拿不到 id 时退回**运行期全局开关**（不写 cordis 配置，重启恢复），状态里 `sessionScoped:false`。
- **派活门禁**：仅 `subagent` / `subagent_fork` / `subagent_omp` 三个工具的 `prompt` 参与解析。`routeGate=audit` 缺头只记账并放行；`enforce` 缺头返回 `deny`（reason 指回派活合同）；`off` 不解析。
- **派活上限**：活跃直接子代理按发起派活的父会话分别计数——与 `/leader status` 同一口径。`concurrencyLimit`（默认 `null`＝不设置）是插件侧的软限额：`null` 时插件不拦、也不复用已有子代理（每次派活都新拉一个 agent），走原版 dsh 的行为；设为 N 时，活跃直接子代理达到 N 即拦新派活。生效值 = `pluginLimit ?? hostLimit`：设了 `concurrencyLimit` 就以它为准，绝不被宿主上限压低或封顶。宿主 `subagent.maxActiveSubagents`（每次门禁按 5 秒 TTL 重读）与读不到时的回退镜像 `maxActiveSubagents`（默认 `8`）都只作参考读数、不参与封顶，`capSource` 标其来源。达到软限额时按 `dispatchCapMode` 处理：`enforce`（默认）拒这一次新建并给复用 / 关闭出路，`audit` 记一条 `dispatch-cap` 后放行。`send_message` 复用永不受限，这道门与 `routeGate` 无关。
- **模型 / effort 对账**：`routeModelCheck=off` 不核对；`audit` 把 `[ROUTE]` 声明的 `model=` / `effort=` 与实际派发参数（`provider` / `model` / `reasoning_effort`）的差异记进 `dispatch` 事件后放行；`enforce` 不一致返回 `deny`。未声明的字段不算错；`model` 接受 `provider/model` 与纯 `model`；`effort` 比较忽略大小写。
- **子代理默认模型 / 等级**：`dispatchModel` 或 `dispatchEffort` 任一非空时，合同末尾追加一行写明默认值，并要求每个 `[ROUTE]` 声明它；`dispatchModelRequired`（`off` / `audit` / `enforce`，默认 `off`）只决定缺失或矛盾的声明被忽略、记账还是拒绝。插件只核对声明——不改写参数、不摘工具。目标模型声明了思考档位时（宿主 `llm.resolveModelInfo()` → `reasoning.efforts`，在 `GET /models` 里体现为每个模型的 `efforts` / `declared`），声明或实际参数里的 effort 不在该集合内同样算不符：`routeModelCheck` 下记账，`enforce` 拒绝并在理由里列出可选档位；宿主读不到声明就按「未声明」处理，绝不猜。
- **切片登记**：会话级 scope 表；同一产物路径只允许一个 owner（按声明判定）。公共文件（README / package.json / index.js / 锁文件）默认单 owner。`enforce` 下后到的冲突调用被整次拒绝，已派出的不撤销。
- **生命周期**：`subagent/end` 记 runId / 子会话 id / 父会话 id / stopReason / 耗时；`activeCount` 按父会话分别计数。默认**自动归档**：完成的子代理在 `reuseWindowMinutes` 后归档，窗口内仍可复用，窗口外清出名单（`archiveOnComplete=true`，计时器 `unref`，进程可退出）。自动归档调 `archiveSession(childId, {stopActivity:false})`，不让宿主背着用户停活动；`/leader close <agent>` 传 `stopActivity:true`（活跃 / 未知会话错误分开提示）。每个自动计时器捕获自己这一代的 run，只清同代记录：同一 child id 期间起了新 run 时，在途归档不动新记录与计时器（如实报 `superseded`）。另两个归档时机：`session/disposed`（会话关闭）归档该会话已跟踪的直接子代理；`teamArchiveOnRetire=true` 时在 `agent_teams_remove_member` 成功后，用参数 / 结果 / `team/member` 映射解析 session id 归档，解析不到记 `degraded` 跳过。
- **静默告警计时器（watchdog）**：按 `watchdog.silentMinutes` 自维护 `unref` 计时器，不是 agent、不是「组看门狗」；有活跃子代理且长时间无活动时记审计并计数，绝不阻塞、不做判决。没有可确认的「安全注入提醒」API，因此只记账，不注入提醒。
- **fail-open**：任何异常只记录不抛；`apply` 自身失败也不会让宿主加载失败。

## 自我执行检测

同一个 `pre-execute` hook 还负责发现「主代理没派活、自己把实现做了」。一次调用只属于一个分类：先处理直接派活与只读调用；其余按 `mutation` > 字面载荷派活（v2.2）> `run` 排序。

- **作用范围与豁免**：只对根会话、合同已开启时生效。豁免只认真实派活：宿主 `subagent/start` 的 `parentSessionId` 匹配本会话时，子代理活跃期间豁免，最后一个 `subagent/end` 之后再给 10 分钟宽限。放行一次 `[ROUTE]` 派活调用不再授予豁免——空转派活不是免费绕过。
- **档位**：两条独立线——`selfExecCheck`（`off` / `audit` / `enforce`，默认 `enforce`）只管变更类调用；`selfExecReadRun`（`off` / `audit` / `enforce`，默认 `enforce`）只管 run 动作。
- **读免费**：只读工具（`read`、`read_files`、`grep`、`glob`、`ops_read_*`、`ops_stat`、`list_*`）不计数、不清零、不拦。
- **变更类记账**：写工具、带 `file_path` / `path` 或 `write` 参数的调用、shell 里的明显写盘命令（重定向、`tee`、`sed -i`、`dd of=`、git 写子命令、PowerShell 写 cmdlet），以及 `run_code` / `code` / `python` 里调用 fs 写盘 API 的代码（`fs.writeFile`、`writeFileSync`、`appendFile`、`rename`、`copyFile`、`unlink`、`mkdir`、`createWriteStream`、Python `open(..., 'w')`、`write_text`、`shutil.copy`、`os.remove`）。按「不同路径」在会话内累计，同一文件反复改只算 1 条；嵌套 `edits[]` 与补丁正文（`+++` 文件头、`*** Update File:`、`diff --git`）按每个文件计，Windows 路径折叠大小写；解析不出路径的变更类调用按「一次调用 = 一条未知路径」折算。
- **run 记账**：`shell` / `pwsh` / `ops_bash` / `terminal_send` / 既非 mutation 也非派活的 `run_code` 各计 1 次，落在 `selfExecRunWindowMinutes`（默认 10 分钟）滑动窗口里。没有命令白名单：`npm test` 与 `git status` 一样计数。被拒调用不计数，窗口过期自愈。
- **代码载荷派活（v2.2）**：`run_code` / `code` / `python` / `node` 载荷里实际调用派活工具——`tools.subagent(...)`、`tools.subagent_fork(...)`、`tools.subagent_omp(...)`、`tools.agent_teams_*` 派活族、`tools.team_task_create`、`tools.ralph`——时整次调用归类 `dispatch`：不计数、不拦、不占 run 窗口。载荷同时写盘仍按 `mutation` 计；只出现在字符串或注释里的名字不算。该分类不授予豁免——只有真实的 `subagent/start` 才授予。
- **触线**：第 2 条不同变更路径，或窗口内第 3 次 run 动作（`selfExecRunThreshold`，默认 3）。
- **结果**：`audit` 往 `audit.jsonl` 记一条 `self-execution` 事件后放行；`enforce` 拒绝这一次调用——被拒的调用不算已执行，工具仍可见、参数不改，重试仍会被拒。派活本身不受这条检测影响，不会把会话卡死。被拒后不要重试同一调用、等窗口过期或 reset 门禁：仍需工具就立即真实派活；若通过 `run_code` 派活，代码必须实际执行字面派活调用，不能只提到它。
- **关闭方式**：设置页不渲染这个开关（它不是日常选项）；直接写运行期配置层 `$DSH_HOME/dsh-leader/config.json` 的 `{"selfExecCheck":"off"}` 或 `{"selfExecReadRun":"off"}`，删掉该键回到默认档；`/leader reset` 清空本会话计数与豁免状态。

## 设置页与 HTTP API

设置页注册在宿主 `settings.section`，标题「Leader 合同」，文案随 DSH 界面语言中英自适应，页面分两张卡。

- **状态卡（只读）**：报告插件接管了什么——合同注入（来源 / 行数）、自我执行门禁（变更调用、窗口内 run 调用）、派活门禁（路由门禁、模型/等级核对）、运行计数（活跃子代理、审计事件，宿主提供版本号时显示版本）。卡上唯一的控件是右上角**刷新**按钮：再发一次只读 `GET /state`，不轮询；手动刷新失败时保留上一次的数字与文案。
- **子代理模型卡（只在设置页；插件详情页保持只读状态）**：两个默认值，都留空＝「跟随主模型」。模型选项来自官方「允许 Agent 为子智能体选择模型」设置，经 `GET /models` 读取；允许列表为空、开关关闭或读不到时隐藏模型行，只留一行指向官方设置的说明，不渲染死控件。思考等级跟选中模型声明的档位走（`GET /models` 的 `efforts` / `declared`）；静态回退词表是 `off` / `minimal` / `low` / `medium` / `high` / `xhigh` / `max` / `none`，不在模型声明内的档位会被拒并给出可选列表。每次选择只写一个键——`dispatchModel` 或 `dispatchEffort`——走 `PATCH /config`；要把键删回 cordis/出厂默认用 `DELETE /config`（body `{"keys":[…]}`）。

宿主路由（仅 loopback；方法白名单；请求体 ≤64KB；失败统一 JSON 错误）：

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| GET | `/dsh-leader/api/state` | 当前生效状态与计数（含派活上限 `effectiveMaxActiveSubagents` / `capSource` / `hostMaxActiveSubagents` / `hostCapSource` / `concurrencyLimit`、`effortSource`、`globalOverride` 与 `auditCounts.auditWriteFailures`） |
| GET | `/dsh-leader/api/models` | 官方子代理允许列表（`models`、`source`、`enabled`、`selectionDisabled`、`defaultModel`、`note`、`degraded`）。每个模型另带 `efforts` / `declared`（宿主声明的思考档位；宿主没声明就是 `[]` + `false`），`effortSource` 标明来源（`host-llm` / `unavailable` / `pending`） |
| PATCH | `/dsh-leader/api/config` | 部分配置写入；返回 `{ok, config, errors}`，允许部分生效。目标模型声明了档位时，`dispatchEffort` 必须在声明内（错误里带 `allowedEfforts`） |
| DELETE | `/dsh-leader/api/config` | 从运行期配置层删键：body `{"keys":["dispatchEffort"]}`。只认白名单键；返回 `{ok, config, errors, removed}`。要把键回到 cordis/出厂默认请用它，而不是 `PATCH null` |
| POST | `/dsh-leader/api/config/reset` | 与 `DELETE /config` 同一实现（模型卡预设按钮用的兼容入口） |
| GET | `/dsh-leader/api/protocol` | 当前合同文本与来源（override / default） |
| PUT | `/dsh-leader/api/protocol` | 写覆盖文件（写前 `.bak`） |
| DELETE | `/dsh-leader/api/protocol` | 删覆盖文件，恢复出厂 |
| GET | `/dsh-leader/api/session?sessionId=…` | 会话级开关状态 |
| POST | `/dsh-leader/api/session` | 写会话级开关 |

## 安装

`dsh-leader` 是 DeepSeek Harness 的插件包：自带 bundle patch（`cordis.patch.yml`）与 Web 客户端，零运行时依赖、无需构建，要求 Node.js 22 或更新。

从插件市场安装：搜 `dsh-leader` 装上即可，DSH 会补上依赖与 bundle 条目；包内 patch 以 `enabled: true`、`order: 8000` 启动插件。

本地检出（改代码时）：改两处 profile 的 `package.json`——`dependencies` 里加 `"dsh-leader": "link:<检出目录>"`，`dsh.profile.bundles` 里加 `"dsh-leader"`；再用该 profile 的包管理器装好依赖，重载 DSH。

装好后在根会话执行 `/leader status`，或打开设置页的「Leader 合同」，两处都应有响应。

## 配置（cordis.patch.yml）

| 配置 | 默认 | 说明 |
| --- | --- | --- |
| `enabled` | `true` | 合同总开关（会话级覆盖见上） |
| `order` | `8000` | section 顺序 |
| `routeGate` | `audit` | `off` / `audit` / `enforce`：只校验 prompt 头存在与切片冲突 |
| `routeModelCheck` | `audit` | `off` / `audit` / `enforce`：核对 `[ROUTE]` 的 `model=` / `effort=` 声明与实际派发参数 |
| `dispatchModel` | `null` | 默认子代理模型（`provider/model` 或纯 model）；`null` = 跟随主模型 |
| `dispatchEffort` | `null` | 默认思考等级：`off` / `minimal` / `low` / `medium` / `high` / `xhigh` / `max` / `none`；`null` = 跟随主模型。目标模型声明了自己的档位时，取值必须在声明内 |
| `dispatchModelRequired` | `off` | `off` / `audit` / `enforce`：`[ROUTE]` 缺失或与默认值矛盾时怎么办；只核对声明，不改写参数 |
| `selfExecCheck` | `enforce` | `off` / `audit` / `enforce`：主代理派活前自己的变更类调用（第 2 个不同路径在 enforce 下直接拒） |
| `selfExecReadRun` | `enforce` | `off` / `audit` / `enforce`：滑动窗口内的 run 动作（第 `selfExecRunThreshold` 次被拒）；只读工具免费 |
| `selfExecRunThreshold` | `3` | 正整数：窗口内第几次 run 动作触线 |
| `selfExecRunWindowMinutes` | `10` | 正数：run 滑动窗口的分钟数 |
| `parallelFirst` | `false` | 已归一与暴露；合同文本未按此插值，当前实现无行为接线 |
| `sliceGroupSize` | `5` | 容量展示用的分组宽度（纯算式，不建物理组） |
| `maxActiveSubagents` | `8` | 宿主 `subagent.maxActiveSubagents` 读不到时的回退上限（镜像宿主默认值）；达上限时由 `dispatchCapMode` 决定是否先于宿主拒绝新建 |
| `concurrencyLimit` | `null` | 插件侧「同时开启的 agent 数」软限额，`1`–`4096`，`null` = 不设置（默认，保持选中态）。不设上限＝插件不拦截，但也不会复用已有子代理；每次派活都新拉一个 agent，任务一多就容易无限堆积、造成卡顿。建议设一个上限，让闲置 agent 被复用。生效值 = `pluginLimit ?? hostLimit`：设了就以它为准，绝不被宿主上限压低或封顶；宿主上限只作参考读数 |
| `dispatchCapMode` | `enforce` | `audit` / `enforce`：`audit` 记 `dispatch-cap` 后放行；`enforce` 拒这一次新建 |
| `routeHeaderRequired` | `true` | 合同要求每次派活带 `[ROUTE]`；门禁始终解析，此键不改变判定 |
| `archiveOnComplete` | `true` | 完成后按复用窗口自动归档，传 `stopActivity:false`（可逆） |
| `reuseWindowMinutes` | `15` | 仅 `archiveOnComplete=true` 时生效 |
| `teamArchiveOnRetire` | `false` | 团队退役后归档（监听 `agent_teams_remove_member`；id 解析不到则跳过） |
| `watchdog.enabled` | `true` | 事件监听（0 token） |
| `watchdog.silentMinutes` | `10` | 静默阈值 |
| `auditLogMaxMB` | `5` | `audit.jsonl` 轮转上限（当前 + 2 份归档） |

非法值由 `normalizeConfig` 回落默认；未知键保留不报错。

**运行期配置层**：`$DSH_HOME/dsh-leader/config.json` 优先于 cordis 配置，再优先于出厂默认；按 mtime+size 热读，原子写（tmp+rename）。子代理模型卡通过 `PATCH /config` 改这一层，删掉该文件即回到 cordis 配置。

优先级细节：`/leader on|off` 在拿不到 session id 时会写**运行期全局覆盖**，它会压住 config.json；此后通过 `PATCH /config` 改布尔 `enabled` 会清除该覆盖并立即生效（`GET /state` 的 `globalOverride` 可诊断）。

## 命令

    /leader [status|show|on|off|close <agent>|reset]

- `status`：人读摘要 + 末行机器可读 JSON：

        {"enabled":true,"source":"default","lines":83,"order":8000,"isRoot":true,"sessionScoped":true,"activeCount":0}

  `source` 为 `override`（会话级覆盖或运行期全局覆盖）或 `default`（配置值）。
- `show`：打印当前生效的合同文本。
- `on` / `off`：会话级优先，退化时写运行期全局开关。
- `close <agent>`：接受子代理 session id 或 `runId`，调 `workspaceRegistry.archiveSession`（`stopActivity:true`）。归档是界面管理，不回收磁盘，可 `unarchive` 恢复。
- `reset`：清本会话覆盖与切片登记；无 session id 时回到配置默认。

命令通过 `ctx.inject(['commands'])` 可选注册；服务缺失时不注册、不报错。返回值遵循宿主 `CommandResult`（`{kind:'success'|'error', text}`）；`{kind:'text'}` 不是 dsh-commands 的契约，未知 kind 会在宿主边界抛 `TypeError`。

## 文本来源

1. `$DSH_HOME/dsh-leader/protocol.md`（用户覆盖，推荐改这份）
2. 包内 `protocol.default.md`（出厂兜底）

两份都按 mtime+size 缓存，改完下一轮生效，不用重启。

## 审计与状态文件

- `$DSH_HOME/dsh-leader/audit.jsonl`：append-only JSONL，按 `auditLogMaxMB` 轮转（当前 + 2 份归档）。事件：`dispatch`、`route-gate`、`slice-conflict`、`dispatch-cap`、`subagent-start`、`subagent-end`、`session-disposed`、`team-retire`、`archive`、`watchdog`、`degraded`、`self-execution`。追加失败独立计数，经 `GET /state` 的 `auditCounts.auditWriteFailures` 暴露。
- `$DSH_HOME/dsh-leader/session-state.json`：会话级开关（原子写）。
- `$DSH_HOME/dsh-leader/runs.json`：已跟踪子代理台账，供启动时空闲扫描使用；每个带 session id 的已跟踪 run 都会写入（不再固定截断行数）。

## 边界

- 不摘工具、不改参数、不冒充物理限制；`deny` 不是沙箱。
- 只按声明判冲突，不读磁盘、不验声明属实。
- 团队退役归档是尽力而为：参数 / 结果 / `team/member` 映射能解析出 session id 才归档，解析不到只记 `degraded`，不猜。
- 模型菜单行（`conversation.input.model.options`）未做：会话级开关走 `/leader on|off` 或 `POST /dsh-leader/api/session`。子代理允许列表不复制——从官方设置读取，插件只存自己的两个默认值。

## 不做什么

- **不做 worktree 隔离**：不替子代理建分支或工作树，也不做合并评审；要隔离请用宿主或其他插件。
- **不做团队运行时**：不自建成员名册、任务 DAG、邮箱与调度器；团队结构交给宿主的 AgentTeams（或专门的团队运行时插件）。宿主只有平级 subagent：没有 verifier 角色，也没有物理组。
- **不做上下文压缩 / 磁盘清理**：归档只影响界面与唤醒门禁，不回收磁盘；压缩交给上下文插件，本插件不写第二套。

## 开发

    npm test

测试跑在 Node 内置的 test runner 上（`node --test test/*.test.mjs`），没有构建步骤。
