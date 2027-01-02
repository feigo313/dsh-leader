# dsh-leader

[English](README.md) | [中文](README.zh.md)

给 DeepSeek Harness 的根会话主代理注入一份「Leader 合同」：主代理只做大管家（统筹 / 切片 / 派活 / 验收），实现类工作交给子代理；子代理与嵌套会话不注入，避免套娃。

注入之外还提供两条可观测通道（事件记账、调用级派活审计）和一套插件详情页设置面（四张卡：子代理引导、输入栏开关显示、门禁强度、子代理归档），外加本地 HTTP API 与运行期配置层。**出厂默认关闭**：`enabled` 默认 `false`，需在会话内点输入栏星芒按钮或执行 `/leader on` 才开启；关闭期间不注入合同，门禁不判定——会话改处于 self 模式（见「行为」的开关一条）。委派原则一句话：**ON＝本会话可以多 agent 并发；OFF＝只让主 leader 自己跑。** 零运行时依赖，只用 Node 内置模块；ESM，需要 Node.js 22 或更新。

变更记录见 [CHANGELOG.md](CHANGELOG.md)。

## 注入什么

注入的是一份约束主代理分工方式的合同，要点：

- **角色**：本会话主代理是 leader——理解目标、定计划、切片、派活、审计、整合、汇报；实现类工作默认交给子代理，只有切不开的部分才自己动手。
- **什么时候必须派**：要改 ≥2 个文件；需要 ≥3 次工具调用的调研、验证或排障；有可并行的独立分支；预计产出 >200 行代码或要大量读取；交付物 >1 个。
- **`[ROUTE]` 头**：每次派活的 prompt 第一行是 `[ROUTE]` 头。字段名中文或英文均可——`form`/`reason`/`write-scope`/`output`/`acceptance` 对应 `形态`/`理由`/`写入范围`/`产出`/`验收`——门禁先归一别名再按字面解析，值可自由书写；`model=` 与 `effort=` 可选。
- **切片**：并行只切互不相交的片。同一产物路径只允许一个 owner；公共文件（README、package.json、入口文件、锁文件）单点处理；每片自带验收。
- **验收分离**：写代码的不给自己签字。宿主没有 verifier 角色，验收就是一个普通平级 worker 子代理，要求它实际执行验收命令后返回 pass/fail（对交付物只读；三件套「结论/命令/输出」是合同约定，插件不验其真伪）；leader 也可亲自核对 diff、数字与回滚路径。
- **子智能体直联**：worker 之间可直接用 `send_message` 协调、质疑、补充信息或交接工作，用 `list_agents` 在运行期发现队友，leader 不逐轮中转；仅限同一 root 树内、本地进程内可续聊且实际持有这两个工具的子代理，`form=omp`／一次性／外部 provider 走 leader。写域（§4）与验收分离（§5、§7）不变：verifier↔author 复跑循环每个切片在首次验收后最多 2 轮，最终 `verdict=pass|fail｜command=…｜output=…` 三元组直达 leader，中间讨论不进入主上下文（§6）。
- **有活可派就别闲着，但绝不等子代理**：子代理回报后立刻整合，并重新审视剩余工作里还有没有能并行切的片；有合法切片可派却让容量空转算违约。当前确实没有可派切片时，leader 必须用一句话说明状态并结束本回合、交还控制权，不得调用 `wait_agent`（或反复 `list_agents`）干等——子代理结算时宿主会主动唤醒空闲主代理；主代理仍在运行时，结算通知以插话输入送达，阻塞等待只会拖住已排队的用户消息。
- **反绕过**：明确不许「先直接做完再总结」。

合同文本是外置的：`$DSH_HOME/dsh-leader/protocol.md`（用户覆盖）优先于包内 `protocol.default.md`（出厂兜底）。两份都按 mtime+size 热读，改完下一轮生效，不用重启。出厂文本默认英文（同义内容下英文 token 比中文约省 24%），中文版另存 `protocol.zh.md`；两份都可整份替换到覆盖路径。

## 通道（三条）

三条通道都受会话开关控制（见「行为」的开关一条）：会话关闭时，不注入合同、审计行与自动归档静默、门禁不运行——会话改处于 self 模式（见「行为」的开关一条）。有一件事在任何状态都运行：子代理生命周期记账（run 台账、`activeCount`、派活豁免窗口）无论开关与否照记，真实派活挣来的豁免不会因关闭期丢失。

| # | 通道 | 做什么 | 不做什么 |
| --- | --- | --- | --- |
| 1 | `systemPrompt.section` 注入 | 根会话 system prompt 出现合同；子代理 / 嵌套会话跳过 | 不碰工具权限、不 append 消息 |
| 2 | 事件观测 | 监听 `subagent/start`、`subagent/end` 记账（0 token）、`/leader status` 计数 | 不阻塞、不等待子代理、不自动替人决策 |
| 3 | `tools/pre-execute` 调用级审计 / 软拒（开启时） | 读 `exec.arguments.prompt` 的 `[ROUTE]` 头；`audit` 记账、`enforce` 对缺头或切片冲突 `deny` | **不摘工具、不改参数、不拦并发、不冒充物理限制** |

第 3 条只是**调用级软拒**：工具始终可见，参数原样传给下游；`deny` 只拒绝这一次调用，模型仍可再次发起。插件只能验证「声明存在且互不冲突」，不能验证「声明属实」（见「边界」一节）。

## 行为

- **注入**：只对根会话返回合同文本；`origin=subagent`、`delegationDepth>0`、有 `parentSession(Id)` 的会话一律返回空串。合同尾部还会带运行期动态行：团队可用性提示，以及 0.5.1 起的 Never idle 提醒——本会话活跃子代理为 0 且最近一次 `subagent/end` 在 10 分钟宽限窗内时追加一行（「All lanes have ended; re-examine the remaining work for dispatchable slices (§1b) before closing the turn.」）。它随 prompt 拼装自然落在子代理回报唤醒的那一轮，零 timer、零消息注入，状态不满足自动消失。
- **开关**：出厂默认关闭——`lib/config.js` 与 `cordis.patch.yml` 里 `enabled` 都是 `false`，新装不注入、不拦任何调用。在会话内点输入栏星芒按钮或执行 `/leader on` 开启，`/leader off` 关闭。有 session id 时开关是会话级；会话状态写失败现在显式报错、开关不生效——不再静默回落**运行期全局开关**。回落全局开关（不写 cordis 配置，重启恢复，状态里 `sessionScoped:false`）只发生在根本没有会话级通道时（拿不到 session id，或会话存储不可用）。任何关闭的会话（包括从未按过按钮的新会话）都处于 **self 模式**（`selfMode`，默认 `enforce`）：合同换成一行指令「Leader mode is OFF for this session: do the work yourself…」，`enforce` 下对委派类调用做调用级软拒，拒绝理由指回开关——三个 subagent 工具（`subagent` / `subagent_fork` / `subagent_omp`）、团队派活工具（`agent_teams_*` 派活族、`spawn_teammate`）、`ralph`、`send_message`（直调或代码载荷内）、`team_task_update` 与团队任务板写同族（`team_task_create` / `claim` / `complete` / `reopen` / `reassign` / `edit` / `delete` / `set_dependencies`），以及代码载荷里的字面派活调用；只读的任务板调用（`team_task_get` / `team_task_list`）不拦；`advisory` 只注入不拦，`silent` 恢复旧的完全静默。按钮就是委派总闸：**ON＝可以多 agent 并发；OFF＝只让主 leader 自己跑。** 关闭期间总闸收窄为两件事：不注入合同、上述委派调用软拒。子代理生命周期记账在任何状态照记——run 台账、`activeCount`、派活豁免窗口与 `runs.json` 落盘都继续，真实派活挣来的豁免能跨关闭期存活（此前 OFF 期的 start 连台账都不建，重新开启后豁免丢失）。关闭期保持静默的是：`subagent/*` 审计行、自动归档、启动清扫、会话关闭归档。派活与自我执行门禁不运行，仅保留上述 self 模式派活检查。显式命令（`/leader close`、`/leader close --idle`、`/leader reset`）不受此限。
- **官方团队开关提示**：从输入栏星芒按钮开启会话时，若官方「启用智能体团队协作」开关为关，星芒正上方弹出紧凑、随宿主主题自适应的可关闭气泡（开启过场里另有一行琥珀提醒），请用户打开官方开关以获取完整权限；官方开关打开后琥珀点自动消失。插件只读该开关（`isEnabled`），永不写入。
- **输入栏星芒开关与模式反馈（0.6.1）**：输入栏控件是一个星芒开关——关闭为单颗灰星，开启变为蓝色将星＋两枚副星。悬停与 aria 文案刻意保持短句：「主智能体模式 · 点击开启多智能体」/「多智能体模式：开 · 点击关闭」（英文 Lead-agent mode · click to turn on multi-agent / Multi-agent mode: on · click to turn off）；可见文案不再出现 `Leader ON` / `Leader OFF · self mode`（`data-dsh-leader-self-mode` 保留作诊断）。服务端确认切换后，会在输入栏上方播放自包含的全窗口过场：开启是 2.2 秒鎏金「群星列阵」（「多智能体模式」/「主智能体统筹 · 子智能体并行」），关闭是 1.5 秒月银「收星」（「主智能体模式」/「仅主智能体运行 · 不派发子智能体」）；随宿主语言中英切换、不挡输入（`pointer-events: none`）、失败或过期响应不播、`prefers-reduced-motion` 下退化为静态淡入淡出、组件卸载时清理。每次确认切换还会播放一段短促合成触发音（开启：单音节皇冠轻响，约 0.99 秒；关闭：单音节颂钵下行，约 0.90 秒）——纯 Web Audio 实时合成，不带音频文件、不加设置开关，不支持音频时静默降级。
- **派活门禁**：仅 `subagent` / `subagent_fork` / `subagent_omp` 三个工具的 `prompt` 参与解析。`routeGate=audit` 缺头只记账并放行；`enforce` 缺头返回 `deny`（reason 指回派活合同）；`off` 不做派活门禁本身——不要求头、不判切片冲突、不登记 scope——但存在合法 `[ROUTE]` 头时会继续为下面的模型 / effort 对账解析它（`routeModelCheck` 非 `off` 时）；两个开关独立生效（见「模型 / effort 对账」）。单条派活正文上限 20000 字符（`MAX_PROMPT_CHARS`）：超长会在解析 `[ROUTE]` 头之前被拒，原因码 `prompt-too-long`，错误文案写明实际字符数；请拆成多条派活——改 `[ROUTE]` 头不会让它通过。
- **模型 / effort 对账**：独立于 `routeGate`——`routeGate=off` 时照样生效（`enforce` 下不一致仍拒，审计行记 `dispatch` 事件、`gate:'off'`）。`routeModelCheck=off` 不核对；`audit` 把 `[ROUTE]` 声明的 `model=` / `effort=` 与实际派发参数（`provider` / `model` / `reasoning_effort`）的差异记进 `dispatch` 事件后放行；`enforce` 不一致返回 `deny`。未声明的字段不算错；`model` 接受 `provider/model` 与纯 `model`；`effort` 比较忽略大小写。
- **切片登记**：会话级 scope 表；同一产物路径只允许一个 owner（按声明判定）。公共文件（README / package.json / index.js / 锁文件）默认单 owner。`enforce` 下后到的冲突调用被整次拒绝，已派出的不撤销。
- **生命周期**：`subagent/end` 记 runId / 子会话 id / 父会话 id / stopReason / 耗时；`activeCount` 按父会话分别计数。默认**自动归档**：完成的子代理在 `reuseWindowMinutes` 后归档，窗口内仍可复用，窗口外清出名单（`archiveOnComplete=true`，计时器 `unref`，进程可退出）。自动归档调 `archiveSession(childId, {stopActivity:false})`，不让宿主背着用户停活动；`/leader close <agent>` 传 `stopActivity:true`（活跃 / 未知会话错误分开提示）。每个自动计时器捕获自己这一代的 run，只清同代记录：同一 child id 期间起了新 run 时，在途归档不动新记录与计时器（如实报 `superseded`）。另三个归档时机：`session/disposed`（会话关闭）归档该会话已跟踪的直接子代理；`teamArchiveOnRetire=true` 时团队退役立即归档。DSH 0.3.0 里 teammate 就是可继续的 subagent 条目，所以父根会话处于团队模式时，`subagent/end` 即归档该子会话（`team-retire` 审计行带 `source: 'subagent-end'`）；团队模式先读官方 `isEnabled`，读不到回退缓存的 `team/mode` 会话事件。旧宿主 / 第三方 agent-teams 插件的 `agent_teams_remove_member` 观察者保留：参数 / 结果 / `team/member` 映射解析到 session id 才归档，解析不到记 `degraded` 跳过。团队退役归档是尽力而为：失败只记 `degraded`，普通自动归档计时器留作重试（已归档后到点空转）。
- **fail-open**：任何异常只记录不抛；`apply` 自身失败也不会让宿主加载失败。

## 自我执行检测

同一个 `pre-execute` hook 还负责发现「主代理没派活、自己把实现做了」。一次调用只属于一个分类：先处理直接派活与只读调用；其余按 `mutation` > 字面载荷派活（v2.2）> `run` 排序。

- **作用范围与豁免**：只对根会话、合同已开启时生效。豁免只认真实派活：宿主 `subagent/start` 的 `parentSessionId` 匹配本会话时，子代理活跃期间豁免，最后一个 `subagent/end` 之后再给 10 分钟宽限。放行一次 `[ROUTE]` 派活调用不再授予豁免——空转派活不是免费绕过。
- **档位**：两条独立线——`selfExecCheck`（`off` / `audit` / `enforce`，默认 `enforce`）只管变更类调用；`selfExecReadRun`（`off` / `audit` / `enforce`，默认 `enforce`）只管 run 动作。
- **读免费**：只读工具（`read`、`read_files`、`grep`、`glob`、`ops_read_*`、`ops_stat`、`list_*`）不计数、不清零、不拦。
- **变更类记账**：写工具、带 `file_path` / `path` 或 `write` 参数的调用、shell 里的明显写盘命令（重定向、`tee`、`sed -i`、`dd of=`、git 写子命令、PowerShell 写 cmdlet），以及 `run_code` / `code` / `python` 里调用 fs 写盘 API 的代码（`fs.writeFile`、`writeFileSync`、`appendFile`、`rename`、`copyFile`、`unlink`、`mkdir`、`createWriteStream`、Python `open(..., 'w')`、`write_text`、`shutil.copy`、`os.remove`）。按「不同路径」在会话内累计，同一文件反复改只算 1 条；嵌套 `edits[]` 与补丁正文（`+++` 文件头、`*** Update File:`、`diff --git`）按每个文件计，Windows 路径折叠大小写。检测覆盖常见别名形态：解构或别名引入的 fs 写（`const { writeFileSync } = require('fs')`、`import { writeFile } from 'fs'`、对象/方法别名再绑定）与字面调用同计；正则字面量不再吞掉同行的真实写调用；`git commit` / `add` / `push` / `tag` 计为 shell 写；进程替换重定向（`> >(…)`）按未知路径折算；`sed -i` 收集全部文件参数；Python 读写打开模式（`r+` 等）接写盘同样计入。解析不出路径的变更类调用按「一次调用 = 一条未知路径」折算。
- **run 记账**：`shell` / `pwsh` / `ops_bash` / `terminal_send` / 既非 mutation 也非派活的 `run_code` 各计 1 次，落在 `selfExecRunWindowMinutes`（默认 10 分钟）滑动窗口里。没有命令白名单：`npm test` 与 `git status` 一样计数。被拒调用不计数，窗口过期自愈。
- **代码载荷派活（v2.2）**：`run_code` / `code` / `python` / `node` 载荷里实际调用派活工具——`tools.subagent(...)`、`tools.subagent_fork(...)`、`tools.subagent_omp(...)`、`tools.agent_teams_*` 派活族、`tools.spawn_teammate`（legacy 官方团队名）、`tools.team_task_create`、`tools.team_task_update`、`team_task_*` 写同族（`claim` / `complete` / `reopen` / `reassign` / `edit` / `delete` / `set_dependencies`）、`tools.send_message`、`tools.ralph`——时整次调用归类 `dispatch`：不计数、不拦、不占 run 窗口。载荷同时写盘仍按 `mutation` 计；只出现在字符串或注释里的名字不算。该分类不授予豁免——只有真实的 `subagent/start` 才授予。
- **触线**：第 2 条不同变更路径，或窗口内第 3 次 run 动作（`selfExecRunThreshold`，默认 3）。
- **结果**：`audit` 往 `audit.jsonl` 记一条 `self-execution` 事件后放行；`enforce` 拒绝这一次调用——被拒的调用不算已执行，工具仍可见、参数不改，重试仍会被拒。派活本身不受这条检测影响，不会把会话卡死。被拒后不要重试同一调用、等窗口过期或 reset 门禁：仍需工具就立即真实派活；若通过 `run_code` 派活，代码必须实际执行字面派活调用，不能只提到它。
- **关闭方式**：设置页的「门禁强度」卡会把 `selfExecCheck` 与 `selfExecReadRun` 连同两个派活门禁键一起改，没有单独的控件；只改其中一个键时，直接写运行期配置层 `$DSH_HOME/dsh-leader/config.json` 的 `{"selfExecCheck":"off"}` 或 `{"selfExecReadRun":"off"}`，删掉该键回到默认档；`/leader reset` 清空本会话计数与豁免状态。

## 设置页与 HTTP API

设置面只注册在宿主 `plugins.detail.section`（无独立 `settings.section` 页），标题「Leader 合同」，文案随 DSH 界面语言中英自适应，共四张卡（子代理引导、输入栏星标与主题、门禁强度、子代理归档）。

- **子代理引导卡（插件详情页首位）**：子代理递归深度、并行数、允许模型与子智能体默认模型都仍在 DSH 官方子智能体页设置；「官方模型设置」按钮在宿主导航可用时直达该页，否则回退 Plugins 面板，无导航服务时隐藏。卡片同时提供「子智能体思考等级」选择器：候选为宿主为官方默认子代理模型声明的 `efforts`，外加「不覆盖」（默认）。它会跟随任意默认模型切换——页面重新获得焦点/可见时立即重读，打开期间每 4 秒轻量轮询；已保存但新模型未声明的档位会标为「当前模型未声明」并停止套用。当官方默认子智能体模型为「与父 Agent 相同」（未保存默认路由）时，模型行文案为「官方默认模型设置：与父 Agent 相同」，卡片只提供「不覆盖」（及已保存的覆盖档位，仅在父代理模型声明它时生效），不会把允许列表首项当成官方默认模型。插件还经 `configEditor` 只读检测当前 agent preset 的 `tool-subagent` 静态 `agentOptions`（`provider`/`model`/`reasoningEffort`），不写入配置。继承态检测到静态 `agentOptions` 时显示中英文告警：它优先于官方默认设置，实际 spawn 子代理仍被该静态配置固定，要在 agent preset 中移除静态 `agentOptions` 才会与父 Agent 相同；绝不宣称会自动跟随父代理，本页「不覆盖」仅表示插件不覆盖静态配置。`/models` 刷新签名纳入静态字段，页面重新获得焦点与 4 秒轮询也会刷新该告警。档位保存在 `subagentReasoningEffort`，由插件在 `subagent/start` 时通过宿主 Agent 公开的 `model.current()` / `model.select()` API、在子代理首条提示词之前应用，作用于实际模型声明了该档位的本地官方 `spawn` 与 `subagent_fork` 子代理。只要官方页保存了默认子代理模型，`subagent_fork` 子代理就会在 `subagent/start`、首条提示词之前切到同一个官方模型，Leader 选 `subagent` 还是 `subagent_fork` 不再改变所用模型；官方未保存默认模型时，fork 仍按官方语义继承父代理路由。请求从不修改官方设置，插件也不自行挑选模型。官方模型选择关闭时，续聊/重启的本地 `spawn` 子代理也会校正到保存的官方默认模型与本页档位；官方模型选择开启时，`subagent` 每次显式传入的路由与 `reasoning_effort` 仍然优先。非本地 provider 不动。插件仍不自建并发滑杆、派活门禁或默认模型接管，并保留并行成本/配额提醒。
- **输入栏星标卡（主题与显示）**：控制星标是否渲染，并承载四款主题的选择：坍缩（Collapse）、黑客（Hacker）、超频（Overclock）、君临（Sovereign）。每款主题都是「OFF 极简单色符号 → ON 带颜色略复杂徽章」，配独立全屏开启/关闭过场与原创合成触发音（坍缩：空灵宇宙合唱垫、FM 玻璃铃声与低频引力 drone；黑客：赛博朋克故障 blip、失谐锯齿/方波 riff 与比特卡顿；超频：明亮霓虹脉冲方波琶音与过载和弦；君临：皇家长号）。点选只预览开启态图标与音效并写入 `starTheme`，不改变 ON/OFF 的模式语义。每次插件版本更新后，星标上方会出现一次性更新提示气泡；点按钮直达本插件详情页并把主题选择区滚入视野，点开或关闭后把已读版本写入 `themeNoticeVersion`。
- **门禁强度卡**：一个旋钮统管四个门禁键（`routeGate` / `routeModelCheck` / `selfExecCheck` / `selfExecReadRun`），分宽松 / 标准 / 严格三档。
- **子代理归档卡**：切换完成即归档并设置复用窗口（分钟）；卡内还常显子智能体相互通讯说明：同一 root 子智能体树内、实际持有 `send_message` 与 `list_agents` 的本地可续聊子代理（in-process spawn/fork）可直接互发消息、发现队友与交接工作；`form=omp`、一次性或外部子代理仍由主代理协调。该能力由 DSH 官方提供，插件不新增通讯通道或开关。

宿主路由（仅 loopback；方法白名单；请求体 ≤64KB；失败统一 JSON 错误）。写方法（`POST` / `PATCH` / `PUT` / `DELETE`）必须带 `content-type: application/json`，否则 415（浏览器因此必发预检）；浏览器写请求带 `Sec-Fetch-Site` 且不是 `same-origin` / `none` 时 403，该头缺失时 `Origin` 必须与 `Host` 一致。两个头都没有的本机客户端（curl / node 脚本）放行；`GET` 只读，保持宽松。写路由现在还要经过宿主的 `connection.requestRejection` 准入检查：返回 `401` / `403` 时在现有校验之前拒绝；宿主服务或该方法不可用时 fail-open，退回上面的校验，`GET` 不参与该检查。无 body 的 `DELETE` 同样要带 JSON content-type：

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| GET | `/dsh-leader/api/state` | 当前生效状态与计数：`activeCount`、`effortSource`、`globalOverride`、`auditCounts.auditWriteFailures`，以及界面状态（`showInputToggle`、`starTheme`、`pluginVersion`、`themeNoticeVersion`、`subagentReasoningEffort`） |
| GET | `/dsh-leader/api/models` | 官方子代理模型目录（`models`、`source`、`enabled`、`selectionDisabled`、`defaultModel`、`defaultInherited`、`staticAgentOptions`、`effectiveRoutePinned`、`note`、`degraded`）。`defaultModel` 独立于 `enabled` 与允许列表，来自官方 `defaultRoute()`，并排在 `models` 首位，即使它不在允许列表里也保留。官方设置为「与父 Agent 相同」（未保存默认路由）时，`defaultModel` 为 `null`、`defaultInherited` 为 `true`；`profile-patch` 与 `DSH_LEADER_MODELS` env 回退路径在未保存 `defaultModel` 时同样按继承处理，旧宿主没有 `defaultRoute()` 时才保留回落到允许列表首项的兼容。`staticAgentOptions`（从当前 agent preset 的 `tool-subagent` 只读取得：`provider` / `model` / `reasoningEffort`）与 `effectiveRoutePinned` 暴露静态路由是否固定 spawn 子代理。每个模型另带 `efforts` / `declared`（宿主声明的思考档位；宿主没声明就是 `[]` + `false`），`effortSource` 标明来源（`host-llm` / `unavailable` / `pending`） |
| PATCH | `/dsh-leader/api/config` | 部分配置写入；返回 `{ok, config, errors}`，允许部分生效 |
| DELETE | `/dsh-leader/api/config` | 从运行期配置层删键：body `{"keys":[…]}`。只认白名单键；返回 `{ok, config, errors, removed}`。要把键回到 cordis/出厂默认请用它，而不是 `PATCH null` |
| POST | `/dsh-leader/api/config/reset` | 与 `DELETE /config` 同一实现 |
| GET | `/dsh-leader/api/protocol` | 当前合同文本与来源（override / default） |
| PUT | `/dsh-leader/api/protocol` | 写覆盖文件（写前 `.bak`） |
| DELETE | `/dsh-leader/api/protocol` | 删覆盖文件，恢复出厂 |
| GET | `/dsh-leader/api/session?sessionId=…` | 会话级开关状态，外加只读 `teamMode`（`true` / `false`；宿主服务或根 agent 读不到时为 `null`）与 `selfMode`（会话关闭且 self 模式生效时为 `true`） |
| POST | `/dsh-leader/api/session` | 写会话级开关；响应同样带只读 `teamMode` 与 `selfMode` |

`teamMode` 是官方「启用智能体团队协作」开关的只读探测：插件只调 `isEnabled`，不调 `setEnabled`，因此永不写官方开关。

## 宿主兼容性

`dsh-leader` 在 `engines.dsh` 声明 DeepSeek Harness 宿主范围：`>=0.2.2-rc.5 <0.3.0 || >=0.2.3-0 <0.2.4-0 || >=0.3.0-rc.1 <0.4.0-0 || >=0.4.0-rc.1 <0.5.0-0`。其中预发布分支是承重的：按 node-semver 规则，只写 `<0.3.0` 会连 `0.3.0-rc.1` 一起拒掉；单独的 0.4 分支覆盖整条 `0.4.0-rc.*` 线、`0.4.0` 与后续 0.4.x，同时不接受 `0.4.0-alpha.*` 或 `0.5.0` 线。宿主在 peer 范围之前按包含预发布的方式评估 `engines.dsh`，范围外安装以 `incompatible-version` 拒绝。

**DeepSeek Harness 0.4 线（0.7.1）。** 对 `@deepseek-ai/dsh@0.4.0-rc.1` 的 npm 完整依赖树（391 个 `@deepseek-ai` 包）运行 `compat-check`，全部探针通过：18 OK + 1 NOTE。该 NOTE 是探针被 Agent 模型选择的 `current()` 方法误触发；子代理模型选择服务实际暴露 `allowedRoutes()` / `defaultRoute()`，插件已读取后者。插件在隔离 profile 中完成 `--dump-config` 组装；隔离 `DSH_HOME` 的 web 宿主启动后，实测 `/dsh-leader/api/state` 与 `/models` 由插件正常返回。插件也已在运行中的 0.4.0-rc.1 桌面宿主里加载：运行时文件持续写入，其 HTTP 路由在宿主 web 鉴权下返回 401（已注册）。客户端跳转官方子智能体设置页优先走公开的 `pluginNavigation.openItem("subagent")`，旧宿主内部导航保留为回退。0.7.1 切版时 `0.4.0-rc.1` 是唯一已发布的 0.4 预发布版；之后的 0.4 预发布版与正式版已落在声明范围内，出现后需补跑 `compat-check`。除 rc.1 外，在 0.4 桌面宿主上完成完整交互界面与生命周期冒烟仍待进行。

**更早的基线。** 插件依赖稳定宿主契约（`systemPrompt.section`、`tools/pre-execute`、`subagent/start|end`、`session/disposed`、`commands`、`webServer`、`llm`、`$DSH_HOME`，以及子代理结算唤醒：空闲＝`queue`、运行中＝`steer`）。对 0.2.3-alpha.4 静态核验无硬 break（`docs/COMPAT-0.2.3-ALPHA.md`）。0.3.0 唯一 breaking 是移除从未被引用的 `@deepseek-ai/dsh-client-ui-rewind`，0.3.0-rc.2 → rc.3 升级说明未触及本插件面。在 0.3.0-rc.3 的 npm 依赖树（388 个 `@deepseek-ai` 包）上，`compat-check` 全部探针 OK（1 条 NOTE：`subagentModelSelection` legacy 不在）。实机：0.6.1 在 0.3.0-rc.2 上实测（星芒开关、过场、触发音、明亮模式团队气泡）；带合同的派活门禁未在 0.3.0 宿主上活测。

插件自身仍要求 Node.js 22 或更新；宿主可能要求更新的 Node（0.2.3-alpha.4 要求 `^24.22.3 || >=26.13.1`）。

## 安装

`dsh-leader` 是 DeepSeek Harness 的插件包：自带 bundle patch（`cordis.patch.yml`）与 Web 客户端，零运行时依赖、无需构建，要求 Node.js 22 或更新。

从插件市场安装：搜 `dsh-leader` 装上即可，DSH 会补上依赖与 bundle 条目；包内 patch 以 `enabled: false`、`order: 8000` 启动插件：插件已加载，但在会话开启前保持空闲。

本地检出（改代码时）：改两处 profile 的 `package.json`——`dependencies` 里加 `"dsh-leader": "link:<检出目录>"`，`dsh.profile.bundles` 里加 `"dsh-leader"`；再用该 profile 的包管理器装好依赖，重载 DSH。

装好后在根会话执行 `/leader status`，或打开设置页的「Leader 合同」，两处都应有响应。插件出厂关闭：先开启（输入栏星芒按钮，或 `/leader on`）再期待合同出现；关闭期间处于 self 模式，默认 enforce 下派活会被软拒。

## 配置（cordis.patch.yml）

| 配置 | 默认 | 说明 |
| --- | --- | --- |
| `enabled` | `false` | 合同总开关（会话级覆盖见上）。出厂默认关闭，开启是会话级动作 |
| `order` | `8000` | section 顺序 |
| `routeGate` | `audit` | `off` / `audit` / `enforce`：只校验 prompt 头存在与切片冲突 |
| `routeModelCheck` | `audit` | `off` / `audit` / `enforce`：核对 `[ROUTE]` 的 `model=` / `effort=` 声明与实际派发参数；独立于 `routeGate`（`routeGate=off` 期间照样生效） |
| `selfExecCheck` | `enforce` | `off` / `audit` / `enforce`：主代理派活前自己的变更类调用（第 2 个不同路径在 enforce 下直接拒） |
| `selfExecReadRun` | `enforce` | `off` / `audit` / `enforce`：滑动窗口内的 run 动作（第 `selfExecRunThreshold` 次被拒）；只读工具免费 |
| `selfExecRunThreshold` | `3` | 正整数，护栏区间 1–10000（越界回落默认；何时告警见下方护栏说明）：窗口内第几次 run 动作触线 |
| `selfExecRunWindowMinutes` | `10` | 正数，护栏区间 1–10080（越界回落默认；何时告警见下方护栏说明）：run 滑动窗口的分钟数 |
| `archiveOnComplete` | `true` | 完成后按复用窗口自动归档，传 `stopActivity:false`（可逆） |
| `reuseWindowMinutes` | `15` | 仅 `archiveOnComplete=true` 时生效 |
| `showInputToggle` | `true` | 是否渲染输入栏星芒按钮（仅 UI 可见性，不控制插件启停）。点击该按钮是开启会话的主入口：它通过 `POST /api/session` 切换会话级编排，插件出厂关闭 |
| `starTheme` | `collapse` | 输入栏星标主题：`collapse`（坍缩）/ `advent`（黑客）/ `overclock`（超频）/ `king`（君临）。只换外观、过场与音效，不改变 ON/OFF 语义；`advent` 与 `king` 为兼容已保存偏好保留的内部 id |
| `themeNoticeVersion` | `''` | 用户最近看过的更新提示版本；与当前 `pluginVersion` 不同时显示一次更新提示，点开或关闭后写回当前版本 |
| `subagentReasoningEffort` | `''` | 本地官方 `spawn` 与 `subagent_fork` 子代理的默认思考等级：`''`（不覆盖，跟随官方/模型默认）或目标模型在宿主声明过的 effort id。经宿主 Agent 模型 API 在每次启动时应用，包括复用/续聊的子代理：官方保存了默认子代理模型时，fork 切到该模型并用本页档位替换继承/旧档位（不覆盖则回落模型默认）；官方未保存默认模型时，fork 继续继承。官方模型选择关闭时，续聊的 spawn 也校正到保存的官方默认模型与档位；官方模型选择开启时，spawn 每次显式传入的路由/`reasoning_effort` 与非本地 provider 不受影响 |
| `selfMode` | `enforce` | 关闭的会话进入什么模式：`silent`（旧的完全静默）、`advisory`（只注入 self 指令，不拦）、`enforce`（注入 + 对派活工具做调用级软拒） |
| `teamArchiveOnRetire` | `false` | 团队退役后归档：0.3.0 上是团队模式根会话（`isEnabled` 或缓存的 `team/mode` 事件）下结束的子代理，另保留旧 `agent_teams_remove_member` 观察者；id 解析不到则跳过 |
| `teamNotice` | `auto` | `auto` / `off`：对官方团队开关的只读探测。宿主开关关闭或读不到时，`auto` 在合同后追加一行提醒；`off` 不探测、不追加。插件永不写官方开关 |
| `auditLogMaxMB` | `5` | `audit.jsonl` 轮转上限（当前 + 2 份归档；护栏区间 0.1–1024 MB，越界回落默认；何时告警见下方护栏说明） |

非法值由 `normalizeConfig` 回落默认；护栏收住极端值——`selfExecRunThreshold` 收在 1–10000、`selfExecRunWindowMinutes` 收在 1–10080、`auditLogMaxMB` 收在 0.1–1024。两条回落路径不同：`normalizeConfig` 直接判非法的值——类型不对、非有限数、`selfExecRunThreshold` 的非整数、以及一切 ≤ 0——静默回落，无告警；类型合法但越出这些护栏区间的值（如 `10001`、`1e21`、`0.05`、`20000`）回落默认并产生可见告警（同消息去重）。未知键保留不报错。

**运行期配置层**：`$DSH_HOME/dsh-leader/config.json` 优先于 cordis 配置，再优先于出厂默认；按 mtime+size 热读，原子写（tmp+rename）。删掉该文件即回到 cordis 配置。

优先级细节：`/leader on|off` 在拿不到 session id 时会写**运行期全局覆盖**，它会压住 config.json；此后通过 `PATCH /config` 改布尔 `enabled` 会清除该覆盖并立即生效（`GET /state` 的 `globalOverride` 可诊断）。

## 命令

    /leader [status|show|on|off|close <agent>|close --idle|reset [--scopes]]

- `status`：人读摘要 + 末行机器可读 JSON：

        {"enabled":false,"source":"default","lines":0,"selfMode":false,"order":8000,"isRoot":true,"sessionScoped":true,"activeCount":0}

  `source` 为 `override`（任一门控键被覆盖：会话级覆盖或运行期全局覆盖）或 `default`（配置值）；门控键为 `enabled`、`routeGate`、`routeModelCheck`、`selfMode`、`selfExecCheck`、`selfExecReadRun`、`dispatchCapMode` 七个——只改 `auditLogMaxMB` 这类非门控键不会把 `source` 翻成 `override`。插件关闭时不注入合同文本，而处于 self 模式：`selfMode` 为 `true`、`lines` 为 `1`（一行 self 指令，现按来源分档：从未按过按钮的会话读「Self 模式：未启用（自执行模式生效）」，显式关过的读「Self 模式：显式关闭（自执行模式生效）」）；`selfMode: silent` 时例外，仍为 `false` / `0`。
- `show`：打印当前生效的合同文本。
- `on` / `off`：会话级优先；会话状态写失败时显式报错、开关不生效（不静默回落运行期全局开关，见「行为」的开关一条）；只在没有会话级通道时才退化写全局开关。
- `close <agent>`：接受子代理 session id 或 `runId`，调 `workspaceRegistry.archiveSession`（`stopActivity:true`）。归档是界面管理，不回收磁盘，可 `unarchive` 恢复。
- `reset`：清本会话覆盖与切片登记；无 session id 时回到配置默认。`reset --scopes` 只清切片登记（开关与会话状态保持不动）。

命令通过 `ctx.inject(['commands'])` 可选注册；服务缺失时不注册、不报错。返回值遵循宿主 `CommandResult`（`{kind:'success'|'error', text}`）；`{kind:'text'}` 不是 dsh-commands 的契约，未知 kind 会在宿主边界抛 `TypeError`。

## 文本来源

1. `$DSH_HOME/dsh-leader/protocol.md`（用户覆盖，推荐改这份）
2. 包内 `protocol.default.md`（出厂兜底）

两份都按 mtime+size 缓存，改完下一轮生效，不用重启。

## 审计与状态文件

- `$DSH_HOME/dsh-leader/audit.jsonl`：append-only JSONL，按 `auditLogMaxMB` 轮转（当前 + 2 份归档）。轮转前重读归档目录并跳过（而非覆盖）其它写者的归档链，多写者不再互相丢记录；受阻或失败的轮转计入 `auditWriteFailures`。事件：`dispatch`、`route-gate`、`slice-conflict`、`subagent-start`、`subagent-end`、`subagent-effort`、`session-disposed`、`team-retire`、`team-unavailable`、`archive`、`degraded`、`self-execution`。追加失败独立计数，经 `GET /state` 的 `auditCounts.auditWriteFailures` 暴露。
- `$DSH_HOME/dsh-leader/session-state.json`：会话级开关（原子写；瞬时错误 `EACCES` / `EPERM` / `EBUSY` 短重试；与 `Object.prototype` 冲突的键在写入层拒绝）。
- `$DSH_HOME/dsh-leader/runs.json`：已跟踪子代理台账，供启动时空闲扫描使用；每个带 session id 的已跟踪 run 都会写入（不再固定截断行数）。写入原子并与文件既有内容合并，多实例不再互相清掉对方的台账；已归档 / 清理的 run 不会被下次写回并复活。

## 边界

- 不摘工具、不改参数、不冒充物理限制；`deny` 不是沙箱。
- 只按声明判冲突，不读磁盘、不验声明属实。
- 团队退役归档是尽力而为：0.3.0 上只在父根会话确知处于团队模式时归档结束的子代理；旧路径仍是参数 / 结果 / `team/member` 映射能解析出 session id 才归档；解析不到只记 `degraded`，不猜。
- 模型菜单行（`conversation.input.model.options`）未做：会话级开关走 `/leader on|off` 或 `POST /dsh-leader/api/session`。子代理递归深度、并行数、模型与允许列表由 DSH 官方子智能体页设置，插件既不复制允许列表，也不接管默认模型；它唯一拥有的子代理启动设置是上面的默认思考等级，且绝不覆盖每次显式传入的档位。

## 不做什么

- **不做 worktree 隔离**：不替子代理建分支或工作树，也不做合并评审；要隔离请用宿主或其他插件。
- **不做团队运行时**：不自建成员名册、任务 DAG、邮箱与调度器；团队结构交给宿主的 AgentTeams（或专门的团队运行时插件）。宿主只有平级 subagent：没有 verifier 角色，也没有物理组。
- **不做上下文压缩 / 磁盘清理**：归档只影响界面与唤醒门禁，不回收磁盘；压缩交给上下文插件，本插件不写第二套。

## 开发

    npm test

测试跑在 Node 内置的 test runner 上（`node --test test/*.test.mjs`），没有构建步骤。
