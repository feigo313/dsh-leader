# 更新日志

[English](CHANGELOG.md) | [中文](CHANGELOG.zh.md)

dsh-leader 的对外变更记录。版本号以 <code>package.json</code> 为准。

## 0.7.6 - 2027-01-03

### 修复

- **子智能体引导卡与 `GET /dsh-leader/api/models` 现在区分「官方默认模型设置」与当前 agent preset 中 `tool-subagent` 的静态 `agentOptions` 覆盖。** 官方「子智能体」页设为「与父 Agent 相同」（未保存 `defaultModel`）时，`/models` 返回 `defaultModel: null`、`defaultInherited: true`，不再把允许列表首项（如 `hy4-flash`）当作官方默认模型；`profile-patch` 回退路径与 `DSH_LEADER_MODELS` 环境变量回退路径同样按继承处理，旧宿主没有 `defaultRoute()` 时保留回退到允许列表首项的兼容。引导卡模型行文案为「官方默认模型设置：与父 Agent 相同」；继承态只提供「不覆盖」（及已保存的覆盖档位），不再声称实际子代理一定跟随父代理。
- **只读检测当前 agent preset 的 `tool-subagent` 静态 `agentOptions`。** 插件通过 `configEditor` 读取 `provider` / `model` / `reasoningEffort`，不修改配置，并经 `/models` 以 `staticAgentOptions` 与 `effectiveRoutePinned` 暴露。官方默认为继承态且检测到静态配置时，卡片显示中英文告警：静态 `agentOptions` 优先于官方默认设置，实际 spawn 子代理仍被该静态配置固定，要在 agent preset 中移除静态 `agentOptions` 才会与父 Agent 相同；「不覆盖」仅表示插件不覆盖静态配置。`/models` 刷新签名纳入静态字段，页面重新获得焦点与 4 秒轮询都会刷新卡片；不新增按钮、配置键或配置写入。

### 测试

- `npm test` —— **486/486** 通过（原 470）：新增 16 条用例，覆盖继承态默认报告、`profile-patch` 与 `DSH_LEADER_MODELS` 环境变量回退、静态 `agentOptions` 读取及经 `/models` 透传、静态固定告警文案，以及焦点刷新等行为。

## 0.7.5 - 2027-01-01

### 新增

- **Leader 合同新增子智能体直联（§2b / 二之二）。** worker 之间可直接用官方 `send_message` 协调、质疑 findings、补充信息与交接工作，并用 `list_agents` 在运行期发现队友；不把名单写进派发 prompt，也不让 leader 逐轮中转。适用范围仅限同一 root 子智能体树内、实际持有这两个工具且可寻址的本地进程内可续聊子代理（spawn/fork）；`form=omp`、一次性与外部 provider 除非宿主现场确认其可寻址且持有这些工具，否则走 leader 协调。派活、整合与最终向 Boss 汇报仍归 leader。写权限不变：同一产物路径一个 owner，公共文件由 leader 串行协调（同一时刻单一 owner 写入），范围变更须先经 leader 批准，直联不授予也不转移写权限。验收分离不变：验收者可把带证据 findings 直发作者，作者修复后可请复跑，每个切片首次验收后复跑上限 2 轮；到上限、僵局或超时/停滞即升级给 leader。最终 `verdict=pass|fail｜command=…｜output=…` 三元组直接回到 leader，不得经作者转述或改动。leader 只接收已达成的一致结论、未解决冲突与需 leader 拍板的决策；worker 间讨论不经 leader 转发、不回灌主上下文，§0/§1b 的禁止阻塞等待仍适用。§2 与 §6 的 `send_message` 复用指引同步限定为「按 §2b 可寻址」。
- **子代理归档设置卡。** 常显中英双语说明介绍子智能体相互通讯及其边界（同一 root 树内、实际持有 `send_message` 与 `list_agents` 的本地可续聊 spawn/fork 子代理可直接互发消息；`form=omp`、一次性或外部子代理仍走 leader；能力由 DSH 官方提供，插件不新增通道或开关）。说明标题为 13px 半粗、正文 12px。归档开关、状态标签与改名后的「子智能体窗口复用时间」控件合并到同一行，只留一条分隔线；开启自动归档时说明实时跟随输入草稿的分钟数，关闭时切换为对应的关闭态说明，旧的独立关闭提示已移除。

### 测试

- `npm test` —— **470/470** 通过（原 465）：新增 §2b / 二之二 与 §2/§6 复用限定的双语合同断言、README 与 `package.json.readme` 同步检查、归档卡说明及标题/正文大小检查、合并行与单分隔线结构、窗口数字实时联动、关闭态说明检查。

## 0.7.4 - 2026-12-30

### 修复

- **`subagent_fork` 现在跟随官方保存的默认子代理模型，且所有本地官方子代理每次启动都按当前设置校正。** 0.7.3 只改了 fork 的思考等级，fork 仍继承主代理模型，续聊的子代理还会保留旧选择。现在插件在 `subagent/start` 读取官方 `subagentModelSelection.defaultRoute()`：fork 在首条提示词之前切到官方保存的默认模型并套用 `subagentReasoningEffort`（官方未保存默认模型时，fork 仍按官方语义继承父代理路由）。官方模型选择关闭时，续聊的本地 `spawn` 子代理也会校正到保存的官方默认模型与本页档位；官方模型选择开启时，spawn 每次显式传入的路由和 `reasoning_effort` 仍然优先，非本地 provider 不动。模型选择仍归官方子智能体页所有——插件只把官方已保存的选择落实到每个本地官方子代理，让 Leader 选哪种工具都不改变模型。

### 测试

- `npm test` —— **465/465** 通过（原 464）：新增 fork 跟随官方默认模型、续聊 spawn 校正、空档位切换路由、未声明档位回落、以及官方模型选择开启时显式优先的用例。

## 0.7.3 - 2026-12-28

### 修复

- **子智能体思考等级控制现在也覆盖 `subagent_fork`。** 0.7.2 只改本地 `spawn` 子代理，使用 `subagent_fork` 的工作流因此不受影响。现在插件在 `subagent/start` 时通过 Agent 公开的 `model.current()` / `model.select()` API，也把 `subagentReasoningEffort` 应用到本地官方 `fork` 子代理，同时保持其继承的 provider/model 不变。fork 继承来的档位视为继承值（不是调用方显式指定），因此目标模型声明了配置档位时可直接替换；`subagent` 每次显式传入的 `reasoning_effort` 仍然优先。模型路由仍由 DSH 官方子智能体页 / fork 继承语义决定。

### 测试

- `npm test` —— **462/462** 通过（原 461）：新增 fork 用例（继承档位被配置档位替换，provider/model 不变）。

## 0.7.2 - 2026-12-28

### 新增

- **设置页新增子智能体思考等级控件。** 首张卡在官方模型设置入口旁提供「子智能体思考等级」选择器。候选档位取自宿主为官方默认子代理模型（`defaultRoute()`）声明的 `reasoning.efforts`，外加「不覆盖」（默认，不写入任何东西，也不改变官方或模型默认行为）。选中档位写入新的运行期配置键 `subagentReasoningEffort` 并由 `GET /state` 暴露；`PATCH /config` 拒绝非法等级 id。子代理模型与允许列表仍由官方「子智能体」页管理。
- **通过宿主公开 API 应用于新启动的官方子代理。** 在 `subagent/start` 时、子代理首条提示词提交之前，插件用子代理 Agent 的 `model.current()` / `model.select()` 保持其 provider/model 不变，只把思考等级改为配置值——仅对本地 `spawn` 子代理生效，且仅当目标模型声明了该档位。每次调用显式传入的 `reasoning_effort` 优先；官方 `tool-subagent.agentOptions.reasoningEffort` 静态默认会被本设置覆盖；`subagent_fork`、非本地 provider 与未声明的档位不受影响。每次判定写一条 `subagent-effort` 审计事件。
- **模型变化时选项自动刷新。** 页面在重新获得焦点/可见时重读列表，打开期间每 4 秒轻量轮询一次；因此把官方默认子代理模型换成任意模型，都会同步更新显示的模型名与可用档位。若已保存的档位不在新模型的声明内，会标记为「当前模型未声明」并停止套用，不会自动改写已保存的值。

### 修复

- **`GET /models` 读取官方默认子代理模型时不再受 `enabled` 与允许列表限制。** 此前当模型选择开关关闭、或默认路由不在 `allowedModels` 中时，响应会把允许列表首项当作 `defaultModel`（例如默认 GLM-5.3-Flash、选择开关关闭、允许列表仍是 hy4-flash → 模型与思考档位都错）。现在无论开关与否都读取 `defaultRoute()`，显式默认模型排在候选首位，且即使不在允许列表里也会保留。profile 兜底解析器也读取 `defaultModel`。

### 测试

- `npm test` —— **461/461** 通过（原 444）：新增用例覆盖档位归一/匹配、本页覆盖与显式/静态/fork/非本地/未声明档位的优先级、运行期 `subagent/start` 应用、静态默认读取、配置/HTTP 校验、选择器界面、模型切换刷新，以及默认模型来源回归。

## 0.7.1 - 2026-12-27

### 兼容性

- **DeepSeek Harness 0.4 线兼容（0.4.0-rc.1 已核验；0.4.x 已纳入声明范围）。** `engines.dsh` 新增显式 0.4 分支 `>=0.4.0-rc.1 <0.5.0-0`，与既有 0.3 分支 `>=0.3.0-rc.1 <0.4.0-0` 并列。按标准 node-semver，该 0.4 分支覆盖整条 `0.4.0-rc.*` 线、`0.4.0` 与后续 0.4.x，同时排除 `0.4.0-alpha.*` 与 `0.5.0` 线。旧的 `<0.4.0` 上界只靠宿主以 `includePrerelease: true` 评估才放行 RC 线，并且会拒绝 `0.4.0` 正式版。已在 `@deepseek-ai/dsh@0.4.0-rc.1`（391 个 `@deepseek-ai` 包）上核验：`compat-check` 18 项探针全过，仅 1 条 NOTE——探针被 Agent 模型选择的 `current()` 方法误触发（子代理模型选择服务实际暴露 `allowedRoutes()` / `defaultRoute()`，插件已读取后者）。插件在隔离 profile 中完成组装（`--dump-config`）；隔离 `DSH_HOME` 的 web 宿主启动后，实测 `/dsh-leader/api/state` 与 `/models` 由插件正常返回。插件也已在运行中的 0.4.0-rc.1 桌面宿主里加载：运行时文件持续写入，其 HTTP 路由在宿主 web 鉴权下返回 401（已注册）。
- **子智能体设置跳转改用 0.4 公开导航接口。** 引导卡优先调用 `pluginNavigation.openItem("subagent")`；没有该方法的旧宿主保留内部导航回退，最后退回 `openList()`。更新提示仍优先 `openBundle("dsh-leader")`，0.4 的 `openBundle` 会把详情页切到设置页签。切 0.7.1 时 `0.4.0-rc.1` 是唯一已发布的 0.4 预发布版；之后的 0.4 预发布版与正式版已落在声明范围内，出现后需补跑 `compat-check`。除 rc.1 外，本次发版不声称已在 0.4 桌面宿主上完成完整的交互界面与生命周期冒烟。

### 测试

- `npm test` — **444/444** 通过（原 441）：新增公开 `openItem` 优先、仅有 `openItem` 的宿主、`openItem` 抛错时回退三类用例。

## 0.7.0 - 2026-12-21

### 新增

- **设置页重做，加入四款主题选择。** 输入栏星标卡现在带有主题选择：坍缩（Collapse）、黑客（Hacker）、超频（Overclock）、君临（Sovereign）。四款主题统一遵循「OFF 极简单色符号 → ON 带颜色略复杂徽章」，并各自拥有全屏开启/关闭过场与程序合成触发音。点选主题会预览其开启态图标与音效，只写入 `starTheme`，绝不改变插件启停状态。
- **第四套新主题：君临（Sovereign，内部 id 为 `king`）。** OFF 是无字母的纯黑桃图形；ON 是红金配色的黑桃国王徽章，戴王冠与黑墨镜，留上翘卷须和盖住嘴部的浓密白胡须，手持黑桃权杖。过场为紫红金色宫廷舞台加王冠扫光；音效为 ON/OFF 两记皇家长号。
- **每次插件版本更新后的一次性更新提示。** 输入栏在新版本下首次加载时，星标上方会出现一枚紧凑气泡，告知本次新增的主题。按钮通过宿主导航服务（`openBundle`）直达 dsh-leader 插件详情页并把主题选择区滚入视野；点按钮或关闭后把当前版本写入 `themeNoticeVersion`，直到下一次版本变化才再次出现。
- **新增配置项。** `starTheme` 新增合法值 `king`（原有 `collapse`、`advent`、`overclock` 不变）；`themeNoticeVersion` 记录用户最近看过的插件版本。`GET /state` 现在返回 `pluginVersion`、`themeNoticeVersion`、`starTheme` 与 `showInputToggle`。

### 变更

- **四套主题全部换成原创多音 Web Audio 音效设计。** 坍缩改为宇宙空灵音色（星尘反向吸气、D 利底亚合唱垫、FM 玻璃钢片琴琶音与低频引力 drone）；黑客改为赛博朋克音色（故障数据 blip、失谐锯齿/方波 D 小调 riff、比特卡顿与暗色和弦，旧 ChessAngelAudio 引擎已移除）；超频改为明亮霓虹脉冲电子音（电流上扫、八连 E 大调方波琶音、FM 星光与过载和弦）；君临使用温暖皇家长号。
- **坍缩开启态图形提亮。** 原本暗沉的内核改为明亮的吸积能量漩涡：白热等离子体、金色径向爆发尖刺、金色与青白双螺旋吸积臂，中央保留紧凑的深色事件视界；矢量过场与内嵌 PNG 徽章已同步重绘。
- **黑客徽章对齐与命名。** 黑客 ON 徽章做了光学居中，适配 27px 输入栏槽位与 78px 设置页预览；第四套主题显示名为「君临 / Sovereign」（内部 id 仍为 `king`，已保存偏好兼容）。

### 测试

- `npm test` — **441/441** 全绿；覆盖主题图标、过场、音效节点起音、配置枚举、更新提示行为与插件导航跳转。

## 0.6.2 - 2026-12-16

### 变更

- **Leader 合同不再等子代理。** 双语版（`protocol.default.md`、`protocol.zh.md`）重写 §0 / §1b：派活之后用一句话说明状态并结束本回合、交还控制权；只要还有可立即派出的独立切片就继续派（有容量空转仍是违约），但绝不调用 `wait_agent`（或任何其它阻塞等待）去等子代理、等 agent 消息、等用户回复，也不得靠反复 `list_agents` / `wait_agent` 轮询子代理。宿主本来就会在子代理结算时主动唤醒空闲主代理（`queue`＋唤醒），主代理仍在运行时则以 `steer` 送达结算通知；阻塞等待什么也换不来，只会拖住已排队的用户消息。运行期 Never idle 提醒不变，仍在全部 lane 收工后的唤醒回合触发。

### 兼容性

- **DeepSeek Harness 0.3.0 rc.2 / rc.3 兼容收尾。** 此前没有 rc.1 → rc.2 的兼容追加说明，本次把 rc.2 与 rc.3 一起补齐。rc.3 升级说明（`v0.3.0-rc.2` 段）只涉及 Chat 预设工具集、Computer Use 默认开关/技能与旧 CUA 构建输出，不触及 dsh-leader 依赖面。在完整的 rc.3 npm 依赖树（388 个 `@deepseek-ai` 包）上跑静态 `compat-check`：全部探针通过（1 项 NOTE：`subagentModelSelection` 现代 API 在、legacy 不在），并新增两条探针：子代理结算唤醒（空闲→`queue`、运行中→`steer`）与 `wait_agent` 收件箱语义。本机随附的桌面运行时仍显示 0.3.0-rc.2；dsh-leader 0.6.1 已在其上实测（星芒开关、过场、触发音、明亮模式团队气泡）。详见 `docs/COMPAT-0.2.3-ALPHA.md`。

### 测试

- 全量 428 通过（原 427）：新增双语合同断言，要求「禁止等待」新措辞并禁止旧的「Dispatching is not the end of your turn」/「切不开时才等」条款。

## 0.6.1 - 2026-12-16

### 新增

- **输入栏星芒开关、全屏模式过场与合成触发音。** 输入栏控件改为星芒开关：关闭是一颗灰色单星，开启变成蓝色将星＋两枚副星（SVG 属性内联、过渡自包含）。悬停/aria 用短句直白表述：「主智能体模式 · 点击开启多智能体」/「多智能体模式：开 · 点击关闭」（英文 Lead-agent mode · click to turn on multi-agent / Multi-agent mode: on · click to turn off）；可见文案不再出现 `Leader ON` / `Leader OFF · self mode`，`data-dsh-leader-self-mode` 诊断属性保留。服务端确认切换后播放自包含的全窗口过场：开启是 2.2 秒鎏金「群星列阵」（「多智能体模式」/「主智能体统筹 · 子智能体并行」），关闭是 1.5 秒月银「收星」（「主智能体模式」/「仅主智能体运行 · 不派发子智能体」）。过场随宿主语言中英切换、不挡输入（`pointer-events: none`）、失败回滚或过期响应不播、`prefers-reduced-motion` 下退化为静态淡入淡出、组件卸载时清理。每次确认切换还播放一段短促 Web Audio 触发音（无外部音频文件、无额外设置开关）：开启是单音节皇冠轻响（甘美兰金属琴×钢片琴气质，E5，泛音堆叠，约 0.99 秒）；关闭是单音节颂钵下行（A3，约 0.90 秒）。不支持音频时静默降级。
- **团队协作提示重做。** 可关闭提示改为紧凑气泡，挂在星芒开关外层并水平居中于按钮、指针居中指向按钮，使用宿主主题令牌（明亮模式浅底深字、暗色模式深底亮字；标题与圆点用暖橙 `state-warn` 令牌），文案收紧为「团队协作未开启 / 开启官方『启用智能体团队协作』，获得完整权限。」官方团队未开且插件开启时，过场里另有一行琥珀提醒；官方开关打开后琥珀点自动消失。插件仍只读该开关（`isEnabled`），从不写入。

### 测试

- 全量 427 通过（原 422）：只有确认开启成功才挂过场、卸载时清理；失败回滚既不挂过场也不建音频节点；关闭走银星过场；两种触发音的振荡器/噪声数量；提示气泡改用宿主主题令牌、不再写死暗色。

## 0.6.0 - 2026-12-16

### 变更

- **两个派活门禁开关相互独立。** `routeModelCheck` 不再随 `routeGate=off` 连带关闭：派活门禁本身关闭期间，合法 `[ROUTE]` 头仍会解析并与实际派发参数对账，`enforce` 下不一致照拒（审计行：`dispatch` 事件带 `gate:'off'`、`denied:true`，计入 `deniesByGate['model-check']`）。`routeGate=off` 时无头派活照旧放行——没有声明就无从对账。此前 `off` 把两道门禁当一道一起短路。
- **OFF 总闸收窄，生命周期记账在任何状态照记。** 子代理记账——run 台账、`activeCount`、派活豁免窗口与 `runs.json` 落盘——不再受会话开关控制：真实派活挣来的豁免能跨关闭期存活（此前 OFF 期的 `subagent/start` 连台账都不建，重新开启后豁免丢失，下一个文件写可能被误拒）。总闸仍然管住的：合同注入、委派软拒、`subagent/*` 审计行与自动归档。
- **委派软拒名单补齐。** self 模式（`enforce`）现在同样拦 `send_message`（直调与 `run_code` 载荷内）、`team_task_update` 与团队任务板写同族（`team_task_create` / `claim` / `complete` / `reopen` / `reassign` / `edit` / `delete` / `set_dependencies`）；只读的 `team_task_get` / `team_task_list` 不拦。此前 OFF 会话可以从这些通道继续驱动存活子代理，而 `agent_teams_send_message` 反而被拦——自相矛盾消除。委派原则一句话：ON＝可以多 agent 并发；OFF＝只让主 leader 自己跑。
- **`/leader on|off` 写失败显式上报，不再静默回落。** 写失败（`EACCES` / `EPERM` / `EBUSY` 短重试后仍失败）返回明信号（含存储层 lastError），开关不生效——不再静默点亮运行期全局覆盖、波及其它会话。回落全局开关只发生在根本没有会话级通道时（拿不到 session id，或会话存储不可用）。
- **`/leader status` 文案与 `source` 口径修正。** self 模式行区分从未按过按钮的会话（「Self 模式：未启用（自执行模式生效）」）与显式关过的会话（「Self 模式：显式关闭（自执行模式生效）」）——此前两者都读成显式关闭。`source` 仅在门控键（`enabled`、`routeGate`、`routeModelCheck`、`selfMode`、`selfExecCheck`、`selfExecReadRun`、`dispatchCapMode`）被覆盖时报 `override`；只改 `auditLogMaxMB` 不再把它翻成 `override`。JSON 行形状不变。

### 修复

- **写检测盲区补齐（自我执行门禁）。** 解构或别名引入的 fs 写（`const { writeFileSync } = require('fs')`、`import { writeFile } from 'fs'`、`fs.promises` 别名、对象/方法别名再绑定）与字面调用同计；正则字面量不再吞掉同行的真实写调用（`v.replace(/"/g, '')` 接真实写盘可检出）；`git commit` / `add` / `push` / `tag` 计为 shell 写（`add` / `rm` / `mv` 抽取 pathspec，其余按一条未知路径折算）；Python 读写 `open` 模式（`r+` 等）、`fs.writeSync` 与 `fs.openSync` + 写关联计入变更类；进程替换重定向（`> >(tee …)`）按未知路径折算；`sed -i` / `perl -i` 收集全部文件参数。
- **`[ROUTE]` 值恢复自由文本。** 值含裸 `|` 不再解析失败：分隔符本体保留，不以已知字段名开头的段并回上一字段的值；字段后的 `key=value` 形残段并入该值，不再被静默当未知字段收下。值内空格前缀的字段形子串（` output=`、` form=`、` scope=`）不再按坏分隔符误拒；逗号/分号/顿号连接字段（`,reason=` / `；理由=` / `、形态=`）照旧拒绝。裸 `|` 下 `write-scope` 登记不丢（审计台账保留 `dispatch.scopes`）。
- **审计轮转不再因双写者竞态丢记录。** 轮转前重读归档目录并跳过（而非覆盖）其它写者的归档链，带接管窗口识别已死写者的链；受阻与失败轮转计入 `auditWriteFailures`（经 `GET /state` 可见）。单写者「current + 2 份归档」不变量恢复成立。
- **切片占位符只认整值。** `write-scope=todo` 仍是占位符，但 `todo/sub` 按真实 scope 登记且与 `todo` 的冲突可见；尾随括注（`todo（只读）`）匹配前照旧剥离。
- **会话状态并发写安全且如实上报。** 瞬时写错误（`EACCES` / `EPERM` / `EBUSY`）短退避重试（≤3 次）；非瞬时失败返回 `false` 并带存储层明信号，不再抛错。`set('__proto__', …)` 在 set 层拒绝并返回 `false`，`POST /session` 如实回 `ok:false` 而非谎报成功；手编状态文件里的 `__proto__` own 键落进无原型表，原型零污染。
- **UNC 路径与绝对根在 scope 归一后保留。** `\\srv\share\x` 不再等价于 `srv/share/x`；盘符根（`g:/`）与相对目录保持区分。
- **`DSH_LEADER_MODELS` 兜底剥离成对引号。** `"openai/gpt-5"` 不再把引号带进模型 id；YAML 主路径不变。
- **`runs.json` 跨实例合并。** 每次写前重读文件并并收从未见过的行，多挂载实例不再在重启时互吞对方的已跟踪 run；已归档 / 清理的 run 不会在下次写时复活；无 id/runId 的残行不回并。
- **`normalizeConfig` 护栏。** 三个阈值键收在 `selfExecRunThreshold` 1–10000、`selfExecRunWindowMinutes` 1–10080、`auditLogMaxMB` 0.1–1024：类型合法但越界的值（如 `10001`、`1e21`、`0.05`、`20000`）回落默认并产生可见告警（同消息去重，走 config 告警回调，与 degrade 同通道）；≤ 0 与其它类型非法的值维持 `normalizeConfig` 既有静默回落；`PATCH /config` 同区间拒绝。

### 测试

- 全量：422 通过 / 0 失败（修复前基线 384）。新增覆盖：`[ROUTE]` 解析（裸 `|`、字段形子串）、自我执行检测（fs 别名、正则字面量、git 写子命令、`sed -i`、进程替换、写模式 `open`）、审计轮转竞态、会话状态并发与原型键、切片占位符、配置护栏、leader 门禁（M9/M11/M22/M23）、委派拒名单与 runs 持久化。

## 0.5.9 (2026-12-14)

### 变更

- **OFF 现在是真关。** 任何关闭的会话（包括从未按过按钮的新会话）都处于 self 模式：提示里带一行自执行指令，且默认 `selfMode: enforce` 下对派活调用做调用级软拒。输入栏按钮就是委派总闸：只有 ON 才放行派活。`selfMode: silent` 保留旧的完全静默，`advisory` 只注入不拦。
### 测试

- 出厂 OFF 的会话现在断言 self 模式注入与派活拒绝；全局 ON 的会话断言不进 self 模式。

## 0.5.8 (2026-12-14)

### 修复

- **legacy `spawn_teammate` 重新进入派活名单。** 官方团队派活工具在 v0.2.1-rc.2 被 `subagent` / `subagent_fork` 取代，但旧宿主与第三方插件仍可能暴露它。`DISPATCH_PAYLOAD_TOOLS` 重新识别它：`run_code` 载荷里调用 `tools.spawn_teammate(...)` 会归类为 `dispatch`，self 模式（`enforce`）会拒绝它，`isTeamToolName` 与工具清单探测也会把它当团队工具。`agent_teams_*` 前缀识别保持不变。
- **团队退员归档在 DSH 0.3.0 上恢复生效。** 0.3.0 已没有 `agent_teams_remove_member`：teammate 就是可继续的 subagent 条目。`teamArchiveOnRetire=true` 时，父根会话处于团队模式的 `subagent/end` 现在会立即归档该子会话（`team-retire` 审计行带 `source: 'subagent-end'`，`stopActivity:false`），而不是什么都不做。团队模式先读官方 `isEnabled`，读不到回退缓存的 `team/mode` 会话事件（有上限的 Map，会话销毁即清）。旧宿主与第三方 agent-teams 插件的 `agent_teams_remove_member` 观察者保留。归档仍是尽力而为：失败只记 `degraded`，普通自动归档计时器留作重试（已归档后到点空转）。默认值仍是 `false`。

### 测试

- `spawn_teammate` 在载荷分类、self 模式 deny 名单、`isTeamToolName` 与工具清单探测上的覆盖。
- 0.3.0 团队退员集成用例：`team/mode` 开启 + subagent 结束恰好归档一次（与 `archiveOnComplete` 不双重归档）；`teamArchiveOnRetire=false` 与团队模式关着/未知都不归档；官方 `isEnabled` 路径无需 `team/mode` 事件即可归档；缓存的团队模式随会话销毁清理；归档失败只记 `degraded`，`subagent/end` 记账不受影响。

## 0.5.7 (2026-12-13)

### 变更

- **适配 DSH 0.3.0-rc.1。** `engines.dsh` 放宽为 `>=0.2.2-rc.5 <0.3.0 || >=0.2.3-0 <0.2.4-0 || >=0.3.0-rc.1 <0.4.0`。0.5.6 的范围恰好把目标宿主拒了：按 node-semver 规则，只写 `<0.3.0` 会连 `0.3.0-rc.1`（以及全部 `0.2.3-alpha.x`，与兼容报告自相矛盾）一起排除，而宿主在 peer 范围之前先按 `engines.dsh` 判兼容，范围外安装以 `incompatible-version` 拒绝。

### 新增

- 合并 `compat/0.2.3-alpha` 分支：宿主缺少 `current()` 时 `lib/models-source.js` 改读 `allowedRoutes()`/`defaultRoute()`；新增 `scripts/compat-check.mjs`（`npm run compat-check`）对 DSH 源码树逐项探测插件依赖的宿主接口；6 条迁移测试；`docs/COMPAT-0.2.3-ALPHA.md` 正式落 `main` 并补 0.3.0-rc.1 附录（0.5.6 文档通篇引用它却从未提交过）。

### 验证

- 0.3.0-rc.1 桌面宿主实测：插件加载，`GET /dsh-leader/api/state` 与 `GET /dsh-leader/api/models` 经宿主服务返回 200；0.3.0 线 breaking 仅 rewind 一条且本插件零引用；`npm test` 363/363。

## 0.5.6 (2026-12-13)

### 新增

- **宿主兼容性声明。** `package.json` 新增 `engines.dsh` 范围 `>=0.2.2-rc.5 <0.3.0`，认该字段的宿主可拒绝范围外安装。范围依据 `docs/COMPAT-0.2.3-ALPHA.md`：到 0.2.3-alpha.4 无硬 break（仅静态核验），0.3.0 及以上因未做冒烟而刻意排除。`README.md`、`README.zh.md` 与两版市场描述均补了简短兼容说明。

## 0.5.5 (2026-12-06)

### 修复

- **README 与 self 模式对齐。** 两处摘要不再笼统写「关闭后门禁都不跑」，显式关闭的例外（self 模式派活检查）已点名并链到「行为」的开关一条；`/leader status` 示例补上 `selfMode`，并说明显式关闭会话的 `lines` 为 `1`；HTTP 表的 `/session` 两个方法补上 `selfMode`。
- **删除死代码。** `normalizeSelfMode` 无人调用，且非法值回落 `silent` 与配置默认 `enforce` 相反；归一统一由 `pickSelfMode` 负责。

### 测试

- 琥珀点双向锁定：官方开关打开时消失，再关回去时重新出现。
- self 模式软拒不写审计行，已锁成回归测试。

## 0.5.4 (2026-12-05)

### 变更

- **关掉会话现在真的把派活权收回来。** 旧语义里 OFF 只代表「插件静默」：合同消失，但会话自身的派活惯性（以及宿主子代理工具）还在跑，于是机器人按钮显示 OFF、主代理却继续拉子代理。现在会话级**显式关闭**（按钮或带 session id 的 `/leader off`）会记录意图并把会话切到 **self 模式**：prompt 里只有一行——「Leader mode is OFF for this session: do the work yourself. Do not dispatch subagents, team tasks, or ralph; no [ROUTE] header is needed.」；默认 `selfMode: enforce` 下，派活调用（`subagent` / `subagent_fork` / `subagent_omp`、团队派活工具、`ralph`，以及 `run_code` 载荷里的字面派活调用）做调用级软拒，拒绝理由指回开关。这是软拒不是沙箱：工具仍可见、参数不改，`/leader on` 即恢复合同。从未显式关闭过的会话保持出厂静默（不注入、不拦）；`selfMode: 'advisory'` 只注入不拦，`selfMode: 'silent'` 恢复旧行为。

### 新增

- `selfMode` 配置键（`silent` / `advisory` / `enforce`，默认 `enforce`），PATCH 逐键校验。
- `GET` / `POST /dsh-leader/api/session` 与 `GET /dsh-leader/api/state` 增加 `selfMode`；输入栏提示显示「Leader OFF · self mode」，并带 `data-dsh-leader-self-mode` 属性。
- **输入栏提示卡。** 机器人按钮上方的官方协作提示改为以按钮为中心的紧凑箭头气泡：标题与说明分层、关闭钮在标题行、官方开关关着时机器人右上角常驻琥珀点。琥珀点在聚焦/可见性变化时以及每 5 秒重读 `/session`：开关打开即熄灭，再关回去会重新出现。

### 说明

- 从未显式关闭过的会话无变化：显式关闭才写会话状态，`/leader reset` 会清掉该记录。
- 迁移：想保留旧的「OFF＝插件完全静默」行为，请在 `$DSH_HOME/dsh-leader/config.json` 写 `selfMode: 'silent'`，或 PATCH `/config`。

## 0.5.3 (2026-12-04)

### 变更

- **HTTP 写路由接入宿主连接层准入。** `/dsh-leader/api/*` 下的写方法（`POST` / `PATCH` / `PUT` / `DELETE`）现在先经宿主的 `connection.requestRejection` 判定：返回 `401` / `403` 即在现有保护链与 handler 之前拒绝。该服务是可选的——宿主没有 `connection` 服务、没有 `requestRejection` 方法或调用抛错时，插件 fail-open，退回现有自我保护（loopback、方法白名单、JSON content-type、跨站检查、64KB 体限）；`GET` 保持开放，不调用宿主准入。README（中英双语）、市场条目与本更新日志口径一致。
- **回归测试。** 新增测试覆盖四种写方法在 403 / 401 下被拒、`undefined` 时走现有保护链、无服务 / 无方法 / 抛错时 fail-open，以及 `GET` 不受准入检查影响。

## 0.5.2 (2026-12-02)

### 变更

- **硬证据验收（合同 §5/§7，双语同步）。** 验收结论必须跑出来，不是说出来：验收子代理实际执行验收命令，回报三件套 `verdict=pass|fail｜command=实际跑的命令｜output=关键输出行或数字`；「看起来没问题」不算结论。§5 同步给出 carve-out——「只读」指不改交付物与源文件，运行验证命令（测试 / 构建 / lint）是允许且应当的，其临时产物（coverage、缓存、锁文件抖动）无需 write-scope 声明。非命令型工作（文案 / 设计 / 行文）在验收声明里写明后退回通读式人审。合同对插件能力保持诚实：三件套是约定，插件不验真伪。
- **证据分层（合同 §6，双语同步）。** 每次派活 prompt 都要求 worker：长产出与详细过程写进工作区文件，回报只带结论、关键数字与文件路径——结论在对话里，证据在磁盘上；自查按路径定点读取引用行，不做全文回灌。
- 迁移提示：包内合同按 mtime+size 热读，但 `$DSH_HOME/dsh-leader/protocol.md` 覆盖仍优先——保留覆盖文件的用户请手动合并 §5/§6/§7 的改动，或删除覆盖回到包内文本。

### 新增

- **`/leader status` 派活复盘行。** 「最近 N 次已结束派活平均 X 分钟、异常 M 次（未归档台账）」——本会话最近已结束派活的平均时长与异常数。口径按审计修正：剔除上一进程重灌的无时长 persisted 行与 session-disposed 收账行，与 `abnormalEnds` 口径一致；标签如实注明自动归档会在复用窗口后清台账。

### 修复

- 删除 0.5.1 批次引入的重复 `idleSnapshot` 定义（第二份静默覆盖第一份，行为无差异，但死副本已清除）。

## 0.5.1 (2026-12-02)

### 修复

- **切片登记随 owner 声明升级。** 同一 owner 先声明 `src/a` 再声明 `.` 时，旧逻辑会被「相交即不重复登记」吞掉，登记表里只剩旧的小范围——后续 owner 声明 `src/b` 查不到冲突直接放行（已实测复现）。合并改为「祖先折叠」：扩成 `.` 会替换掉 `src/a`，扩成 `src` 会折叠掉 `src/a/x` 与 `src/a/y`，重复声明已被覆盖的范围仍保持幂等。两个方向都有回归测试。
- **越界的 `..` 段不再被吞成仓库根。** 旧版 `normalizeScope` 会把 `../x.js` 折成 `x.js`、把裸 `..` 折成 `.`——越界声明静默变成全仓占用，拦住后续所有派活。现在词法越界的两点段归一为空（无效 scope），登记层按 `invalid-scope` 明确拒绝该条声明。
- `readBody` 拒收超限请求体后销毁连接：旧版未消费的剩余数据可能在 keep-alive 连接上污染下一个请求；400 响应仍先发出。

### 新增

- **Never idle 回合信号（接替已删除的 watchdog）。** 插件没有消息注入通道，timer 发现了空转也送不进对话；但 system prompt 的 `text` 回调每个模型步都会执行——包括子代理回报唤醒的那一轮。本会话活跃子代理为 0 且最近一次 `subagent/end` 在 10 分钟宽限窗内时，合同尾部追加一行：「All lanes have ended; re-examine the remaining work for dispatchable slices (§1b) before closing the turn.」零 timer、零注入服务，状态不满足自动消失。`/leader status` 的诊断行给出同一判定。
- **`GET /state?sessionId=…` 新增 `selfExec` 快照**（calls / distinctPaths / dispatched / run 窗口计数 / 豁免态），接的是早已实现的 `runtime.selfExecStats`；不带 sessionId 时该字段为 `null`，不给默认桶数据。

### 卫生

- 清掉仓库垃圾文件（`$null`、`verify-decs.err`、`verify-decv.err`），并把产生它们的模式写进 `.gitignore`。

## 0.5.0 (2026-11-30)

### 变更

- **合同出厂默认关闭。** `lib/config.js` 与 `cordis.patch.yml` 里 `enabled` 默认 `false`。在会话内开启之前，新装不注入合同、不跑派活门禁与自我执行门禁，自动路径同样静默：不记生命周期、不写 subagent/session 审计、不自动归档、不跑启动清扫、不归档被关闭会话的子代理。开启是会话级动作（输入栏机器人按钮，或 `/leader on`）；显式命令（`/leader close`、`/leader close --idle`、`/leader reset`）不受此限。README（中英双语）、市场条目与本更新日志均已按此默认值更新。
- **本地 HTTP 写接口更严格。** `/dsh-leader/api/*` 下的 `POST` / `PATCH` / `PUT` / `DELETE` 现在要求 `content-type: application/json`（其他类型返回 415，同时会强制浏览器预检）。携带 `Sec-Fetch-Site` 且既非 `same-origin` 也非 `none` 的浏览器写请求返回 403；没有该头时 `Origin` 必须与 `Host` 匹配。两个头都不带的请求（curl、本地脚本）照常放行，`GET` 保持开放；无 body 的 `DELETE` 同样需要 JSON content type。
- **团队退役开关改为事件时读取。** `teamArchiveOnRetire` 不再在 apply 期决定 `tools/post-execute` 与 `session/event` 监听器是否注册：两者恒注册，回调内按实时配置判定，因此在 `$DSH_HOME/dsh-leader/config.json` 里开或关后，下一次事件即生效，不再需要重启宿主。开关关闭时回调先返回、不做任何工作，默认仍是零副作用。

### 新增

- **派活正文有独立的长度上限。** 单条派活 `prompt` 上限 20000 字符（`MAX_PROMPT_CHARS`）；超长会在解析 `[ROUTE]` 头之前被拒，原因码 `prompt-too-long`，错误写明实际字符数，拒绝文案也不再声称缺 `[ROUTE]` 头。请把工作拆成多条派活——改头不会让它通过。
- 从输入栏机器人按钮开启会话时，若官方「启用智能体团队协作」开关为关，按钮上方显示可关闭提示：请打开官方开关以获取完整权限。
- `GET` 与 `POST /dsh-leader/api/session` 现在同时返回只读 `teamMode`（`true` / `false`；宿主服务或根 agent 读不到时为 `null`），供客户端决定是否显示上述提示。插件只调 `isEnabled`，不调 `setEnabled`。

### 修复

- **切片登记不再比 run 活得更久。** run 的 owner 登记在 `subagent/end`（含异常结束与被中断）时释放，会话销毁会清掉该会话的登记，孤儿登记由 TTL 回收，崩溃或从未结束的派活不再永久占住 scope。`/leader reset --scopes` 只清切片登记，不动开关与会话状态。

### 删除

- 官方团队开关的双向同步 / 镜像、记录该同步的审计事件，以及驱动它的轮询。插件对该开关现在严格只读：`teamNotice` 与 `teamMode` 字段都是读取。
- **watchdog silent timer（静默告警计时器）**：计时器、`watchdog.enabled` / `watchdog.silentMinutes` 配置键、`watchdogAlerts` / `watchdogAlarmed` / `lastActivityAt` 状态字段、`watchdog` 审计事件，以及所有文档引用一并删除。

## 0.4.4 (2026-11-29)

### 修复

- 在 npm 包的 `readme` 字段固定写入英文 `README.md` 全文。此前该字段缺失，npm 的 `PackageJson.prepare()` 探测经 `README.*` 通配先命中 `README.zh.md`，npmjs 页因此展示中文文档。现在 registry 元数据携带英文全文；tarball 中 `README.md` 与 `README.zh.md` 双语文件均保留。纯文档修复，无功能变更。

## 0.4.3 (2026-11-29)

### 修复

- 从英文 `README.md` 的 `[ROUTE]` 段移除中文字段名（`形态` / `理由` / `写入范围` / `产出` / `验收`），使 npmjs 展示的 README 快照与英文合同 `protocol.default.md` 及 GitHub README 一致。纯文档修复，无功能变更。

## 0.4.2 (2026-11-28)

### 新增

- 设置页新增「输入栏开关显示」卡片与 `showInputToggle` 开关（PATCH `/dsh-leader/api/config`，默认 `true`）。它只控制注入到 `conversation.input.left` 的机器人按钮是否渲染，**不**控制插件启停；点击该按钮仍通过 `POST /api/session` 切换会话级插件启停。
- 输入栏机器人图标由 14×14 放大到 18×18，按钮由 26×26 放大到 28×28；`0 0 16 16` viewBox 不变，图标按比例放大。

## 0.4.1 (2026-11-28)

### 修复

- `[ROUTE]` / `[SLICE-n]` 字段名原先只认中文（`形态` / `理由` / `写入范围` / `产出` / `验收`），而英文合同 `protocol.default.md` 写的是 `form` / `reason` / `write-scope` / `output` / `acceptance`，照英文合同派活会被判「缺字段」。解析器现同时接受两种写法并归一到同一中文键（`owner` / `scope` / `model` / `effort` 中英一致，不动）；中英混用也能过门禁，必填校验不放宽，重复声明仍报错。补丁版本 0.4.1。

## 0.4.0 (2026-11-28)

### 新增

- 子代理设置引导卡（插件详情页首位）：一张只读卡说明子代理递归深度、并行数量与允许模型统一在 DSH 官方「子智能体」页配置，附加并行成本 / token 与套餐额度提醒；提供「打开插件页」按钮：宿主内部导航可用时一步直达官方子智能体页，否则回退打开 Plugins 面板。宿主没有导航服务时按钮自动隐藏，只保留文字指引。

### 变更

- 设置面重构：移除只读状态卡及角标刷新按钮、移除 `settings.section` 注册与导航图标，仅保留 `plugins.detail.section`；新增门禁强度卡（四门禁一键统管）与子代理归档卡。此条取代 0.3.0 中关于状态卡 / 刷新 / 详情页保持只读状态的描述。
- 删除插件侧并发滑杆（`concurrencyLimit`）、派活上限死门（`dispatchCapGate` / `dispatchCapMode`）、默认模型接管链（`dispatchModel` / `dispatchEffort` / `dispatchModelRequired`）以及孤儿键（`parallelFirst` / `sliceGroupSize` / `maxActiveSubagents`）；角色设定废止；切片编排正文保留。

### 保留

- `routeModelCheck` 对 `[ROUTE]` 声明的 model/effort 对账仍在（`off` / `audit` / `enforce`）。

## 0.3.0 (2026-11-28)

### Added

- `/state` 新增门禁与派活统计。`stats` 增加 `dispatchCount`（进入 `[ROUTE]` 判定链的派活调用次数，含 `route-gate` / `model-check` 被拒）、`deniesByGate`（固定四键：`route-gate`、`slice-conflict`、`self-execution`、`model-check`）、`subagentEnds` 与 `avgSubagentMs`（没有真实结束记录时为 `null`），与 `activeCount` 并列。全部为进程内内存计数：不回放 `audit.jsonl`，重启归零。
- 拒绝理由补窗口余量。`selfExecReadRun` 拒绝时写明当前窗口已放行 `X/Y` 次；取得到最早一次放行时刻时，再写距释放约几分钟，判定逻辑不变。
- 自执行分类器快照测试。`test/self-exec.snapshot.test.mjs` 对 48 条样本分类，并与 golden 文件比对；golden 只锁 `classification` / `pathsCount` / `reasonKind` 三个字段，路径文本故意不入快照，漂移时打印 diff 表。分类覆盖下限保证样本被删不会让快照静默缩小。
- `docs/DESIGN-ADAPTER.md`：列出 dsh-leader 与 DSH 宿主耦合的全部面（合同注入、派活工具名、分类表、两个工具钩子、子代理生命周期、团队事件与工具、归档服务、HTTP API），并写明升级改坏时该看什么症状。
- `docs/PRECONDITION-SCOPE-RECONCILIATION.md`：记录 A 方案（拿宿主写入清单 / diff 对账声明的写域）为何不实施——DSH `0.2.2-rc.5` 没有这类 API——以及复活所需的前置条件。
- `docs/STATS.md`：`/state.stats` 逐字段口径、四个拒绝键与进程内边界。

### Changed

- 自我执行门禁 v2.2。分类先处理直接派活与只读调用；其余按 `mutation` > v2.2 字面载荷派活 > `run` 排序。`run_code` / `code` / `python` / `node` 载荷里实际调用派活工具（`tools.subagent(...)`、`tools.agent_teams_*` 派活族、`tools.team_task_create`、`tools.ralph`）时整次调用归类 `dispatch`：不计数、不拦、不占 run 窗口。载荷同时写盘仍按 `mutation` 计；只出现在字符串或注释里的名字不算。这解决了「run 窗口满后反而无法派活」的死锁；该分类本身不授予豁免。
- 收到 `selfExecRun` 或 `selfExecMutation` 拒绝后，合同改为要求立即真实派活，而不是重试同一调用、等窗口过期或 reset 门禁；若通过 `run_code` 派活，代码必须实际执行字面派活调用，不能只是提到它。
- 设置页：只读状态卡加上角上的**刷新**按钮（再发一次只读 `GET /state`，失败静默、不轮询）；设置页第二张卡为指向官方子智能体页的引导卡，插件详情页保持只读状态（0.4.0 已取代，见上方「变更」）。
- 归档：自动计时器调用 `archiveSession` 时传 `stopActivity:false`，插件不再背着用户让宿主停活动；手动 `/leader close` 仍传 `stopActivity:true`。同一 child id 的并发归档复用同一次宿主调用。
- `/leader status` 与 `GET /state` 报的 `activeCount` 改为按父会话分别记账，每个会话只看到自己名下的活跃直接子代理（进程级总数只保留给审计台账）。
- `runs.json` 台账写入每个带 session id 的已跟踪 run；原先固定截断 50 行的逻辑已移除，启动时的空闲扫描能看到完整的已跟踪集合。

### Fixed

- 旧的在途自动归档不再能停掉或抹掉复用同一 child id 的新一轮 run：归档前按 child 拍代快照，只裁同一代的行，并在有新代时如实报 `superseded`，新 run 的记录与计时器保持不动。
- 审计追加失败不再被吞掉，改为独立计数；`GET /dsh-leader/api/state` 以 `auditCounts.auditWriteFailures` 暴露该计数。
- 运行期初始化改为 fail-open，不再无声消失。台账 `runs.json` 损坏时，初始化阶段可能在相关变量声明完成前抛错（TDZ）；加载期访问未就绪的 `ctx` 服务（如 `ctx.agent`）也会在初始化里抛错；两种情况原本都静默降级为空操作、不留原因。现在初始化全程兜底，插件改用降级运行期照常加载，并把错误与堆栈写入 `$DSH_HOME/dsh-leader/init-error.log`；该日志写失败也不阻断加载。

## 0.2.12 (2026-11-27)

### Changed

- 自我执行门禁 v2.1。分类互斥（`mutation > run > read`）：一次调用只落一条线。只读工具（`read` / `grep` / `glob` / `ops_read_*` / `list_*`）免费——不计数、不清零、不拦。
- run 动作（`shell` / `pwsh` / `ops_bash` / `terminal_send` / 未判 mutation 的 `run_code`）改按 10 分钟滑动窗口计数，第 `selfExecRunThreshold` 次（默认 3）触线即拒。没有命令白名单：`npm test` 与 `git status` 一样计数。
- 豁免只认真实派活：宿主 `subagent/start`（`parentSessionId` 匹配本会话）在子代理活跃期间豁免，最后一个 `subagent/end` 之后再给 10 分钟宽限。放行一次 `[ROUTE]` 派活调用不再授予豁免，空转派活不是免费绕过。
- 多文件补丁与 `edits[]` 收集每个路径（`apply_patch` 改 3 个文件计 3 条）；解析补丁文件头（`+++`、`*** Update File:`、`diff --git`），Windows 路径折叠大小写。
- 被拒调用不计数，窗口过期自愈；两条拒绝理由都补上 `/leader reset` 出口。

### Added

- 新增配置 `selfExecRunThreshold`（默认 3）与 `selfExecRunWindowMinutes`（默认 10），进运行期配置白名单与 `GET /dsh-leader/api/state`。

## 0.2.11 (2026-11-27)

### Changed

- 整个状态区收进一张卡片：1px 主题边框、10px 圆角、16px 内边距、主题卡片背景；标题、说明与徽标放在卡内顶部，卡片与页面其他块之间留 16px。
- 标题区与下方四组之间加 1px 细分隔线（上下各 12px 间距）；组内每行之间也画 1px 细分隔线，最后一行不画，行高保持 28–30px。
- 卡片改用固定竖向节奏、不再被拉伸：「生效中」徽标与标题同行（间距 8px、垂直居中），说明在其下 4px，再接分割线与四组；每个块固定 `flex: 0 0 auto`，宿主 `align-items: stretch` 也不会把卡内撑出空白。
- 状态组改为四列网格（四等分列宽、16px 间距），宽度低于 760px 降为两列、低于 420px 降为一列。版本号并入「运行」组，正好四组对齐，不再出现第五组单独掉到第二行；组与组之间不画竖线。
- 每行统计的标签与数值保持同一行：标签在左、数值右对齐；长值省略号截断而不换行，完整文本保留在 `title` 属性。

## 0.2.10 (2026-11-27)

### Changed

- 插件详情页不再以空块开场：`Leader 合同` 卡片上方的细线、上外边距与上内边距已删除，卡片紧接插件「当前版本」行；页头与状态卡之间的独立分隔线也一并移除。
- 状态组改为横排：状态清单改用 `grid`，列宽 `repeat(auto-fit, minmax(220px, 1fr))`，整行铺满容器，窄容器自动折回单列，不再左侧单列、右侧留白。

## 0.2.9 (2026-11-27)

### Changed

- 设置页状态卡不再渲染**归档**组：`archiveOnComplete` 与 `reuseWindowMinutes` 不再展示；`GET /dsh-leader/api/state` 仍返回这两项，自动归档行为不变。

## 0.2.8 (2026-11-27)

### Changed

- 设置页改为**只读状态卡**：只报告合同注入、自我执行门禁、派活门禁、归档与运行计数，不含按钮、下拉或输入框。总开关、子代理默认模型/等级、合同预览全部移除——子代理模型选择归官方「允许 Agent 为子智能体选择模型」，插件不再重复造入口。

### Fixed

- `GET /dsh-leader/api/state` 补上 `archiveOnComplete`。

## 0.2.7 (2026-11-27)

### Fixed

- 子代理默认值控件可用：思考等级固定提供 `low` / `medium` / `high` / `xhigh` / `none` 与「不接管」空项；模型控件在 `GET /models` 不可用时退化为文本输入（`provider/model`，留空＝不接管），不再渲染只有一项的下拉。

## 0.2.6 (2026-11-27)

### Added

- 合同新增「有活没派完，不许干等」：子代理一回报就整合，并立刻重新审视剩余工作里能并行切的片；有容量还空转按违约处理，不算耐心。

### Fixed

- 设置卡改为铺满容器：内嵌卡片不再固定 760px 右侧留大片空白；行占满宽度、控件列最小 240px、块间距统一 17px。

## 0.2.5 (2026-11-27)

### Fixed

- Windows 原生写命令计入变更：PowerShell 别名 `del` / `erase` / `copy` / `move` / `ren` / `md` / `rd`、它们的 `-Path` / `-Destination` / `-NewName` 形式，以及 `cmd /c` 内建命令（含 `type >` / `echo >`）不再绕过闸门；只读命令（`Get-Content`、`dir`、`type`）仍豁免。
- 字符串拼接的成员名先折叠再匹配：`fs['write' + 'File']`、`fs['wr'+'ite'+'FileSync']` 能识别；含变量的拼接仍按一条未知路径计，不猜方法名。
- 归档幂等：同一条子代理最多归档一次；自动归档、`/leader close --idle`、启动扫描与手动 `close` 共用一份已归档集合，挂起的定时器会被撤销，成功归档后从台账移除。

## 0.2.4 (2026-11-27)

### Added

- 团队开关探测：确认本会话官方「启用智能体团队协作」关闭时，注入合同末尾追加一行英文，要求改用并行子代理，并每「会话×工具」记一次 `team-unavailable` 审计；开关开启时注入文本逐字不变。
- 空闲归档：完成的子代理在 `reuseWindowMinutes`（默认 15 分钟）后自动归档；启动时扫描并归档上次进程遗留的记录，`/leader close --idle`（或不带参数的 `close`）批量归档所有超过窗口的空闲子代理，用户不需要记名字。

### Changed

- `selfExecReadRun` 默认改为 `enforce`：leader 连续第 3 次自己读/跑会被拒，除非已派出子代理；`selfExecCheck`（变更类）保持 `enforce`。
- `archiveOnComplete` 默认改为 `true`。
- 子代理默认模型/思考等级改为「声明 + 核对」：插件改不了派发参数，因此要求 `[ROUTE]` 写清声明，并在实际 `provider` / `model` / `reasoning_effort` 不符时拒绝。
- `run_code` 写盘识别覆盖方括号取值、`fs.promises.*` 与 shell 包装器（`bash -c`、`pwsh -Command`、`node -e`、`python -c`、`sudo`、`git -C`）；注释、字符串、`write: '' / 0` 不再误判。

### Fixed

- 设置页：整块移除合同文本（合同只走文件层）；修正开关开着却显示「已关闭」的状态反转；修掉内嵌插件页里 260px flex-basis 造成的大片空白。

## 0.2.3 (2026-11-27)

### Added

- **子代理默认模型 / 思考等级接管**：<code>dispatchModel</code> / <code>dispatchEffort</code> / <code>dispatchModelRequired</code>；接管开启后合同末尾追加一行要求每次 <code>[ROUTE]</code> 写 <code>model=</code> / <code>effort=</code>，缺失或写错在 audit 记账、enforce 软拒（独立于 <code>routeGate</code>）。新增 <code>GET /dsh-leader/api/models</code>（读不到时降级 <code>unavailable</code> 并只记一次 degraded）。
- **<code>run_code</code> 写盘识别**：<code>run_code</code> / <code>code</code> / <code>python</code> 载荷里命中 fs 写 API 即计入变更类调用，堵住「代码里写文件」这条绕过路。

### Changed

- **默认档变更**：<code>selfExecCheck</code> 默认 <code>audit</code> → <code>enforce</code>（只统计变更类调用，第 2 个不同路径直接拒）；新增 <code>selfExecReadRun</code> 默认 <code>audit</code> 接管连续读/跑。
- **设置页瘦身**：只保留状态摘要、总开关、子代理默认模型/思考等级、合同文本四块；路由门禁、模型核对、自执行档位、并行优先、复用窗口、切片组、watchdog、容量全部从界面撤掉，只留配置与 API。
- **合同默认英文**：<code>protocol.default.md</code> 改英文（同义内容 token 更省），中文版另存 <code>protocol.zh.md</code>。
- 空合同预览不再渲染 200px 空文本框：无数据 / 空文本 / 有文本三态分别处理。

## 0.2.2 (2026-11-27)

### Fixed

- README（英文 / 中文）：自我执行检测的关闭方式改为「设置页下拉 + config.json」；<code>/leader status</code> 示例的 <code>lines</code> 由过期值 29 改为实际 73；设置页文案随宿主语言中英自适应一句补上。

## 0.2.1 (2026-11-27)

### Added

- **主代理自我执行检测（<code>selfExecCheck</code>）**：同一 <code>tools/pre-execute</code> 钩子增加根会话自执行检测，<code>off</code> / <code>audit</code>（默认）/ <code>enforce</code>。只对根会话、合同开启且本会话尚未派过子代理时生效：变更类调用按不同路径累计到 2 条、连续「读本地文件 / 跑命令」到 3 次即触线；<code>audit</code> 只记 <code>self-execution</code> 事件（带 <code>session</code> 与工具序列），<code>enforce</code> 只拒绝触线的那一次调用（不改参数、不摘工具，派活永不被拦）。配置走 <code>DEFAULT_CONFIG</code> / <code>normalizeConfig</code> / 运行期配置白名单，<code>GET /dsh-leader/api/state</code> 暴露 <code>selfExecCheck</code>。
- **审计事件从 10 类增至 11 类**：新增 <code>self-execution</code>（<code>kind</code> 为 <code>mutation</code> / <code>read-run</code>）；其余 10 类不变：<code>dispatch</code> / <code>route-gate</code> / <code>slice-conflict</code> / <code>subagent-start</code> / <code>subagent-end</code> / <code>session-disposed</code> / <code>team-retire</code> / <code>archive</code> / <code>watchdog</code> / <code>degraded</code>。

- **设置页改进**：<code>settings.section</code> 排序前移到第 2 位并加图标；同一张卡片同时注册到插件详情页（<code>plugins.detail.section</code>）；新增 <code>selfExecCheck</code> 下拉（宿主未加载该字段时置灰并提示重启后生效）；界面文案随 DSH 语言设置中英自适应（<code>ctx.locale</code>）。
- **README 双语**：<code>README.md</code> 英文主版，<code>README.zh.md</code> 中文版，顶部互切；两者都不含版本号。

### Changed

- <code>protocol.default.md</code> 增补「主代理自我执行检测」一节，原第十一节顺延为第十二节。

## 0.2.0


> 对外正式版，不挂 beta 标签，<code>package.json</code> 已置为 <code>0.2.0</code>。
> Added 按发布时的能力面整理（含 0.1.0 起就有的根会话注入），beta 线内的问题修正归入 Fixed。

### Added

- **根会话合同注入**：根会话 system prompt 注入可编辑的 Leader 合同；<code>origin=subagent</code>、<code>delegationDepth&gt;0</code>、有 <code>parentSession(Id)</code> 的会话一律不注入。合同文本外置：<code>$DSH_HOME/dsh-leader/protocol.md</code> 优先，包内 <code>protocol.default.md</code> 兜底，按 mtime+size 热读。
- **[ROUTE] / [SLICE-n] 派活头**：<code>tools/pre-execute</code> 解析 <code>subagent</code> / <code>subagent_fork</code> / <code>subagent_omp</code> 的 prompt；<code>routeGate</code> 支持 <code>off</code> / <code>audit</code> / <code>enforce</code>，<code>enforce</code> 对缺头或坏格式返回调用级 <code>deny</code>。
- **模型 / 推理等级对账**：解析出 <code>[ROUTE]</code> 的 <code>model=</code> / <code>effort=</code> 后，与实际派发参数（<code>provider</code> / <code>model</code> / <code>reasoning_effort</code>）逐项比对；<code>routeModelCheck</code> 支持 <code>off</code> / <code>audit</code> / <code>enforce</code>，默认 <code>audit</code>。<code>off</code> 不核对；<code>audit</code> 只把 <code>declared</code> / <code>actual</code> / <code>mismatches</code> 记进 <code>dispatch</code> 事件；<code>enforce</code> 不一致时返回调用级 <code>deny</code>，只拒这一次调用，不改参数、不摘工具。未声明字段不算错；<code>model</code> 接受 <code>provider/model</code> 与纯 <code>model</code>，<code>effort</code> 比较忽略大小写与首尾空白。
- **切片冲突检测**：会话级 scope 表，同一产物路径只允许一个 owner，公共文件（README / package.json / index.js / 锁文件）默认单 owner；<code>enforce</code> 下冲突整次拒绝，<code>audit</code> 下只记 <code>conflictCount</code>；容量按 <code>sliceGroupSize</code> / <code>maxActiveSubagents</code> 只读展示（不建组、不分波）。
- **生命周期与归档**：<code>subagent/start</code> / <code>subagent/end</code> 记账（runId、子会话 id、父会话 id、stopReason、耗时）；<code>/leader close &lt;agent&gt;</code> 调 <code>workspaceRegistry.archiveSession</code>；<code>archiveOnComplete=true</code> 时按 <code>reuseWindowMinutes</code> 计时归档；<code>session/disposed</code> 归档已跟踪的直接子代理；<code>teamArchiveOnRetire=true</code> 时在 <code>agent_teams_remove_member</code> 成功后归档，解析不到 session id 记 <code>degraded</code> 跳过。
- **审计**：<code>$DSH_HOME/dsh-leader/audit.jsonl</code>，append-only JSONL，10 类事件（<code>dispatch</code> / <code>route-gate</code> / <code>slice-conflict</code> / <code>subagent-start</code> / <code>subagent-end</code> / <code>session-disposed</code> / <code>team-retire</code> / <code>archive</code> / <code>watchdog</code> / <code>degraded</code>），按 <code>auditLogMaxMB</code> 轮转（当前 + 2 份归档）；审计自身失败只计数，不抛。
- **<code>/leader</code> 命令**：<code>status</code> / <code>show</code> / <code>on</code> / <code>off</code> / <code>close &lt;agent&gt;</code> / <code>reset</code>；<code>status</code> 末行输出固定 7 字段机器可读 JSON。
- **设置页与 HTTP API**：宿主 <code>settings.section</code>（「Leader 合同」）提供状态卡、总开关、routeGate、并行优先、复用窗口 / 容量展示 / 静默告警阈值、合同文本预览与编辑、恢复出厂、模型/推理等级核对下拉（<code>off</code> / <code>audit</code> / <code>enforce</code>）、子代理模型只读说明；loopback 路由 <code>GET /dsh-leader/api/state</code>、<code>PATCH /config</code>、<code>GET|PUT|DELETE /protocol</code>、<code>GET|POST /session</code>（方法白名单、请求体 ≤64KB、统一 JSON 错误）。
- **运行期配置层**：<code>$DSH_HOME/dsh-leader/config.json</code> 优先于 cordis 配置、再优先于出厂默认；mtime+size 热读，tmp+rename 原子写；删掉该文件即回到 cordis 配置。
- **图标**：新增 <code>assets/icon.svg</code> / <code>icon-mono.svg</code> / <code>icon-32.png</code> / <code>icon-64.png</code> / <code>icon-180.png</code>（180px 市场卡片图，由 <code>icon.svg</code> 矢量渲染），<code>package.json</code> 的 <code>icon</code> 指向 <code>assets/icon.svg</code>。

### Changed

- 派活头口径：<code>[ROUTE]</code> 新增可选字段 <code>model=</code> / <code>effort=</code>（合同第三节同步）；四项必填字段不变，不写这两个字段不影响原有解析。
- 开关口径：默认跟随配置 <code>enabled</code>；<code>/leader on|off</code> 能取到 session id 且会话状态可写时只改本会话，否则写运行期全局覆盖并在状态里如实报 <code>sessionScoped:false</code>。
- 门禁口径：只校验「声明存在且互不冲突」，不校验「声明属实」；<code>deny</code> 只拒绝本次调用，不摘工具、不改参数、不冒充沙箱。
- 归档口径：默认不自动归档；<code>/leader close</code>、<code>archiveOnComplete</code> 计时、<code>session/disposed</code> 与团队退役归档都是尽力而为，<code>degraded</code> 可审计。
- 版本口径：对外版本收敛到 <code>0.2.0</code> 正式版，README / SPEC 不再按 beta 分段描述；<code>package.json</code> 已置为 <code>0.2.0</code>。

### Fixed

- <code>/leader</code> 返回值改用宿主 <code>CommandResult</code>（<code>{kind:'success'|'error', text}</code>），修正按任务书写 <code>{kind:'text'}</code> 会在宿主注册边界抛 <code>TypeError</code> 的问题。
- 团队退役归档的 <code>tools/post-execute</code> 监听只包旁路逻辑，<code>next()</code> 原样返回，下游监听器异常不再被吞成 accept；解析不到 session id 记 <code>degraded</code>，不猜。
- <code>enforce</code> 切片登记改为先只读预检、全有或全无，冲突整次 <code>deny</code>，不再半登记。
- 归档错误分开提示：活跃会话（<code>WorkspaceActiveSessionError</code>）、未知会话（<code>WorkspaceUnknownSessionError</code>）与其他失败各写文案，不再笼统报错。

## 0.1.0

- 首个版本：根会话 <code>systemPrompt.section</code> 合同注入，子代理与嵌套会话跳过；合同文本外置、出厂兜底、<code>enabled</code> / <code>order</code> 可配、fail-open。
