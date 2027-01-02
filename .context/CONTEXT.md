# dsh-leader 项目上下文

> 2027-01-03 发布状态：**0.7.6 已发 npm 与 GitHub Release，市场 PR 待合并**——GitHub API 发版提交 `ae29ee56`（tree `365ca80`，与本地提交 `a1d1a0b` 同 tree；GitHub 直连 443 超时，经 GitHub Git Data API 建立对象并更新 main）；annotated tag `v0.7.6`（tag 对象 `f27e4464` → commit `ae29ee56`）；npm 官方源 `latest = 0.7.6`（tarball 200，包内 version 0.7.6，`dist.shasum c2eea35c…`，SHA-256 `1213F20C…` 与本地包、GitHub Release 资产 digest 一致）；GitHub Release `v0.7.6` 带 `dsh-leader-0.7.6.tgz`（797,146 B；sha256 `1213f20cd4f650523af8ec27c0afd15f66eae6de87dec7da95f697f9930e83ad`）；市场 PR **#29195 OPEN/MERGEABLE**（fork 分支 `update-feigo313-dsh-leader-0.7.6`，commit `3ec41d0df8`，仅改 `data/plugins/feigo313__dsh-leader.yml`，blob `f75e86c0…` 与本地 `docs/market-entry.yml` 逐字节一致；基于 upstream/main `41584e96`）；`npm test` **486/486**（0.7.5 为 470，新增 16 条）。0.7.6：子智能体引导卡与 `/models` 区分官方默认模型设置与 preset 的 `tool-subagent` 静态 `agentOptions`；继承态返回 `defaultModel:null`、`defaultInherited:true`（含 profile-patch/env 回退；旧宿主无 `defaultRoute()` 回退保留）；只读检测 `staticAgentOptions` / `effectiveRoutePinned` 并在继承态中英告警，不再声称实际跟随父代理。另：本机 desktop profile `preset-standard` 的 `tool-subagent` 静态 `agentOptions`（hy4-flash/high）已按 Boss 批准移除（备份 `cordis.patch.yml.bak-before-unpin-subagent-20270103-003359` 与 edit-log），实测新子代理继承父代理 `workbuddy/deepseek-v4.1-flash/max`。
> 2027-01-01 历史状态：**0.7.5 已全量发布（市场 PR #28815 已 MERGED）**——功能提交 `ee69fc3` + 发版提交 `1013efa`、tag `v0.7.5`；npm 0.7.5；GitHub Release `v0.7.5`；`npm test` 470/470。
> 2026-12-30 历史状态：**0.7.4 已全量发布（市场 PR #28170 已 MERGED）**——发版提交 `a8d0cbf` + annotated tag `v0.7.4`；npm 0.7.4；GitHub Release `v0.7.4`；`npm test` 465/465。
> 2026-12-28 历史状态：0.7.3 已全量发布——`2c4871a` + tag `v0.7.3`；npm 0.7.3；Release v0.7.3；市场 PR #27468 已 MERGED；`npm test` 462/462。
> 2026-12-28 历史状态：0.7.2 已全量发布——`96ee9a7` + tag `v0.7.2`；npm 0.7.2；Release v0.7.2；市场 PR #27278 已 MERGED；`npm test` 461/461。
> 2026-12-27 历史状态：0.7.1 已全量发布——`438e5a3` + tag `v0.7.1`（tag 对象 `b72d6b5`）；npm 0.7.1；Release v0.7.1；市场 PR #27194（后被 #27278 取代并关闭）；`npm test` 444/444。
> 2026-12-27 晚快照（+08）：本机桌面宿主已是 **0.4.0-rc.1**（exe/asar mtime 12-27 00:14:34）；0.7.1 为 0.4 线兼容版：`engines.dsh` 新增 `>=0.4.0-rc.1 <0.5.0-0`，客户端引导卡优先公开 `pluginNavigation.openItem("subagent")`，README/CHANGELOG/market-entry 双语同步。复核：`npm test` 444/444；`compat-check` 对 rc.1 依赖树 PASS（18 OK + 1 NOTE 误报）；隔离 rc.1 宿主实跑 0.7.1 API 返回 200；实机插件已加载（路由 401、运行时文件更新、`themeNoticeVersion:"0.7.1"`）。证据见 `docs/HOST-COMPAT-0.4.0-RC1.md` §9。
> 历史快照：2026-12-25 · `main` @ 0.7.0 发布线（发版提交 `198aecc`；tag `v0.7.0`；npm 与 GitHub Release 均 0.7.0；市场 PR #25169 已合并）；本机桌面宿主当时为 0.3.0-rc.4。
> 来源：CHANGELOG 0.5.3–0.6.2、git/gh/npm 现场查询、宿主 asar 解包核对、npm 宿主依赖树实装、`$DSH_HOME/dsh-leader` 运行态、Boss 2026-12-16 全局规则（Watt Toolkit 网络自愈）、2026-12-17 宿主 rc.4 现场复核。
> 读法：`AGENTS.md` 是操作规则；本文件是接手前的现状与易错点；逐版历史看 `CHANGELOG.md`。不要把本文件当对外文案。

## 1. 它是什么

DeepSeek Harness 插件：只给**根会话**注入 Leader 合同，配套三条通道（合同注入、子代理生命周期记账、`[ROUTE]` 派活门禁/自我执行门禁）、子代理自动归档、插件详情页四张卡和本地 HTTP API。它不是编排器，也不是团队运行时；不做 worktree 隔离、并发控制、上下文压缩或磁盘清理。

出厂 `enabled:false`。自 0.5.9 起 **OFF 是绝对禁用**：任何关闭的会话（包括从未按过按钮的新会话）都进入 self 模式，注入一行自执行指令，并在默认 `enforce` 下对派活类工具做调用级软拒；输入栏星芒按钮就是委派总闸，只有 ON 才放行派活。`selfMode: silent` 可退回旧的完全静默，`advisory` 只注入不拦。

## 2. 发布状态（三端）

| 端 | 状态 |
| --- | --- |
| 仓库 | `package.json` 0.7.6；远端 main `ae29ee56`（GitHub API 发版提交，tree `365ca80` 与本地 `a1d1a0b` 相同）；annotated tag `v0.7.6`（tag 对象 `f27e4464` → commit `ae29ee56`） |
| GitHub Release | `dsh-leader 0.7.6 - subagent model inheritance reporting and preset override visibility`，2027-01-03，带 `dsh-leader-0.7.6.tgz`（797,146 B；SHA-256 `1213f20cd4f650523af8ec27c0afd15f66eae6de87dec7da95f697f9930e83ad`；资产 digest 与本地包一致） |
| npm | 官方源 `latest = 0.7.6`（2027-01-03 01:05 +08 可见，tarball 200；包内 version 0.7.6；`dist.shasum c2eea35cce82d19ebce019ff90110b1714af46d1`、SHA-256 `1213F20CD4F650523AF8EC27C0AFD15F66EAE6DE87DEC7DA95F697F9930E83AD` 与本地包一致；本机默认 registry 是 npmmirror，发布/查询要显式 `--registry=https://registry.npmjs.org`） |
| 市场条目 | PR **#29195 OPEN/MERGEABLE**（2027-01-03 创建，`update-feigo313-dsh-leader-0.7.6`，fork commit `3ec41d0df8`，仅改 `data/plugins/feigo313__dsh-leader.yml`，blob `f75e86c0…` 与本地 `docs/market-entry.yml` 一致；待合并即全渠道收口）；0.7.5 的 #28815 已 MERGED；历史 #28170、#27468、#27278、#25169 已 MERGED，#27194 已关闭 |
| 测试 | `npm test` = **486/486**；无 lint / typecheck / build |

发布链：改版本 → 双语 CHANGELOG/README + market-entry → 重钉 `package.json.readme` → commit → annotated tag → `npm publish` → push → GitHub Release → 市场 PR。每一步出站都要 Boss 明确授权。

> 2027-01-03：**0.7.6 发版**——Boss 确认「ok 完全修复了 我看到了 你可以发包了！」后发版：版本 0.7.6，双语 CHANGELOG、README/readme 与 market-entry 同步；`npm test` 486/486（新增 16 条）；GitHub API 发版提交 `ae29ee56` + annotated tag `v0.7.6`（对象 `f27e4464`）；npm 官方源 latest 0.7.6（tarball 200、哈希一致）；GitHub Release `v0.7.6`（资产 797,146 B、digest 一致）；市场 PR #29195。修复内容：继承态 `/models` 报告 defaultInherited/defaultModel null（含 profile-patch/env 回退）、只读检测 staticAgentOptions/effectiveRoutePinned、继承态静态固定中英文告警、模型行收回「官方默认模型设置：与父 Agent 相同」。本机 profile 的 preset-standard tool-subagent 静态 agentOptions 按 Boss 批准清理后，实测新子代理继承父代理 workbuddy/deepseek-v4.1-flash/max。

> 2027-01-01：**0.7.5 发版**——Boss 先批准「push新版代码」，本大小姐只推 main 被 Boss 纠正为全渠道更新；随后补齐：版本号 0.7.5、双语 CHANGELOG、market-entry 更新、发版提交 `1013efa` + annotated tag `v0.7.5`（对象 `bcd47b2`）、npm 官方源 latest 0.7.5（tarball 200、哈希一致）、GitHub Release `v0.7.5`（资产 791,611 B、digest 一致）、市场 PR #28815；`npm test` 470/470。0.7.5 内容：Leader 合同 §2b／二之二子智能体直联；归档设置卡常显双语通讯说明、归档开关与「子智能体窗口复用时间」合并一行、说明标题 13px/正文 12px、窗口数字实时联动与关闭态文案。

> 2026-12-30：**0.7.4 发版**——Boss 确认诉求（主/子模型都由官方页设置，可同可不同；本插件只管子代理思考等级）并授权发包。修复：`subagent_fork` 在官方保存默认子模型时于 `subagent/start` 切到该模型并应用本页档位（未保存则继承）；官方模型选择关闭时续聊的 `spawn` 也校正到官方默认模型与档位；官方模型选择开启时 spawn 显式路由/档位仍优先。实现见 `lib/subagent-effort.js`、`index.js`；测试 465/465；市场 PR #28170。

> 2026-12-28：**0.7.3 发版**——Boss 指定修 fork 工作流后，获「测试一下 是否是我要的 没问题直接发0.7.3」授权：思考等级控制扩展到本地官方 `subagent_fork`（`lib/subagent-effort.js` 将 fork 继承档位视为继承值，不碰模型/provider；新增运行期用例）、提交 `2c4871a` + tag `v0.7.3`、npm 官方源 0.7.3、GitHub Release v0.7.3、市场 PR #27468。`npm test` 462/462。

> 2026-12-28：**0.7.2 发版**——获 Boss「测试没有问题 可以发包了」授权后，版本号按 Boss 指定为 0.7.2（先误提 0.8.0 被 Boss 纠正并撤回）；提交 `96ee9a7`、tag `v0.7.2` 推送；npm 官方源发布并验 tarball；GitHub Release 上传资产并验哈希；市场从 `upstream/main` 建 `update-feigo313-dsh-leader-0.7.2` 提交并开 PR #27278，关闭旧 #27194。发版过程中官方 `defaultModel` 在 `enabled=false` 时被 `/models` 误当允许列表首项，已在 0.7.2 修复。

> 2026-12-27：**0.7.1 全端发布**——获 Boss 明确授权（「全部端都 push」）后：`git tag -a v0.7.1` 并推 tag；从 tag 建独立 worktree（`.release-tmp/wt-0.7.1`）复跑 444/444 并 `npm pack`；`npm publish` 官方源并轮询到 `latest=0.7.1`、tarball 200、下载 SHA-256 与本地一致；`gh release create v0.7.1` 上传 tgz 并实测下载一致；在 `G:\awesome-dsh-plugin` 从 `upstream/main` 建分支提交条目并提 PR #27194。**教训（2026-12-27）：发版/推送是全部端（main、tag、npm、GitHub Release、市场 PR）一起，不能只推 main 就报完成；Boss 说「push / 推送」在发版语境下指全部端。**

> 2026-12-16 晚：**0.6.2 已全量发布**——tag `v0.6.2`（commit `d86cb10`）已推、npm 官方源 latest 0.6.2、GitHub Release v0.6.2（带 `dsh-leader-0.6.2.tgz`）、市场 PR #23694 已提（旧 #23555/#23637 已关，只留最新）；内容为合同 §0/§1b 禁 wait_agent 干等 + 0.3.0 rc.2/rc.3 兼容补齐。

## 3. 0.5.3 → 0.5.9 的变化

- **0.7.0**：设置页重做为四主题星标选择器（坍缩 Collapse / 黑客 Hacker / 超频 Overclock / 君临 Sovereign，内部 id `king`）；每款主题＝极简单色 OFF 符号 → 彩色 ON 徽章，配独立全屏过场与原创多音合成触发音。选择主题只预览图标与声音并写 `starTheme`，不改变开关状态。每次插件版本变化后星标上方弹一次性更新提示气泡，按钮经宿主 `openBundle` 直达插件详情页并把主题选择区滚入视野，已读版本写入 `themeNoticeVersion`。`GET /state` 新增 `pluginVersion` / `themeNoticeVersion` / `starTheme` / `showInputToggle`。测试 441/441。
- **0.5.3**：HTTP 写路由先问宿主 `connection.requestRejection`，401/403 在任何本地检查前拒绝；服务/方法缺失或抛错时 fail-open 到原有保护（loopback、方法白名单、JSON content-type、跨站检查、64 KB）。`GET` 不经过该检查。
- **0.5.4**：显式关闭的会话进入 **self mode**（`silent` / `advisory` / `enforce`，默认 `enforce`）；新增 composer 提示卡、琥珀点、`data-dsh-leader-self-mode`，`/session` 与 `/state` 带 `selfMode`。
- **0.5.5**：README 与 self mode 对齐；删除未使用的 `normalizeSelfMode`；补测试。
- **0.5.6**：声明 `engines.dsh`，但范围写错：`>=0.2.2-rc.5 <0.3.0` 在 node-semver 下也会排除 `0.3.0-rc.1` 和所有 `0.2.3-alpha.x`。
- **0.5.7**：修正范围；合并 `compat/0.2.3-alpha`（`models-source` 回退 `allowedRoutes()`/`defaultRoute()`；`scripts/compat-check.mjs`；6 个迁移测试；`docs/COMPAT-0.2.3-ALPHA.md` 带 0.3.0-rc.1 附录）。
- **0.5.8**：legacy `spawn_teammate` 重新进入派活载荷与 self mode deny 口径；0.3.0 团队退员归档改走 `subagent/end`（团队模式下），团队模式优先读官方 `isEnabled`、回退 `team/mode` 事件缓存；旧的 `agent_teams_remove_member` 观察者保留给旧宿主/第三方。测试 370。
- **0.5.9**：OFF＝真关。`selfModeActive` 不再要求“显式关闭过”，任何 OFF 会话都生效；按钮 ON/OFF 成为绝对启用/禁用。输入栏图标保持原单机器人头（多头方案在 18px 下不可辨，Boss 拍板放弃）。测试 372。
- **0.6.0**：A/B 对抗审计确认的 22 条 bug 全部修复——写检测覆盖（解构/别名 fs 写、正则击穿遮罩、git 写子命令、Python r+/fs.writeSync/sed -i、进替换）、[ROUTE] 自由文本不再误拒、OFF 派活名单补 send_message 与任务板写族、审计轮转竞态、会话状态并发写/原型键、model-check 独立于 routeGate=off、生命周期记账移出总闸、runs.json 原子合并、配置护栏（1–10000 / 1–10080 / 0.1–1024）。文档双语写明委派原则：ON＝可多 agent 并发，OFF＝只让主 leader 自己跑。测试 422。已在活宿主 0.3.0-rc.1 冒烟（OFF 软拒/M6 拒/HTTP 401/422）。
- **0.6.1**：输入栏交互重做（方案 A 星芒开关）：OFF 单颗灰星 ⇄ ON 蓝色将星＋两枚副星（内联 SVG 属性兜底，18px 可辨）；悬停/aria 短句「主智能体模式 · 点击开启多智能体」/「多智能体模式：开 · 点击关闭」（EN `Lead-agent mode · click to turn on multi-agent` / `Multi-agent mode: on · click to turn off`），可见文案不再出现 `Leader ON` / `Leader OFF · self mode`（`data-dsh-leader-self-mode` 诊断属性保留）。服务端确认切换后播放自包含全窗口过场：ON 2.2s 鎏金「群星列阵」/ OFF 1.5s 月银「收星」；并播放短促 Web Audio 触发音（ON 单音节皇冠轻响 E5 约 0.99s / OFF 上一版单音节颂钵 A3 约 0.90s；均 ≤1s、无外部音频文件、无额外设置开关；只在成功后播，不支持音频静默降级）。团队协作提示改为星芒正上方居中的紧凑气泡，颜色全走宿主主题令牌（明亮模式白底深字/暗色模式深琥珀底；标题与圆点用 `state-warn` 令牌；caret 同底色居中指向按钮），官方团队未开时 ON 过场另附琥珀提醒条、琥珀点保留并在官方开关打开后消失；文案收紧为「团队协作未开启 / 开启官方『启用智能体团队协作』，获得完整权限。」。测试 427/427；本机宿主实测由 Boss 验收通过（含明亮模式气泡修正）。
- **0.6.2**：Leader 合同 §0/§1b 重写——派活后结束本回合交还控制权；有可派独立切片才继续派；明确禁止 `wait_agent` / 其它阻塞等待与重复 `list_agents` 轮询（宿主本来就会在子代理结算时唤醒空闲主代理、运行中则以 `steer` 送达通知，干等只会拖住排队消息）。兼容性收尾：rc.1→rc.2 的追加兼容说明此前缺失，本次一并补 rc.2 与 rc.3——两版 npm 依赖树（各 663 包 / 388 个 `@deepseek-ai` 包）静态 compat-check 均 PASS（18 项 OK + 1 NOTE），新增「子代理结算唤醒（空闲=queue / 运行中=steer）」与「wait_agent 收件箱语义」两条探针；rc.3 升级说明只涉及 Chat 预设与 Computer Use/旧 CUA 构建清理。安装桌面宿主仍显示 rc.2，0.6.1 已在其上实测；rc.3 仅静态验证。测试 428/428；本机 override 已同步并在下一轮热读生效。

## 4. 宿主兼容口径（最容易说错）

- 当前 `engines.dsh`（0.7.1 工作树；0.7.0 发布版仍是旧串且无 0.4 分支，上界 `<0.4.0`）：`>=0.2.2-rc.5 <0.3.0 || >=0.2.3-0 <0.2.4-0 || >=0.3.0-rc.1 <0.4.0-0 || >=0.4.0-rc.1 <0.5.0-0`。三个 prerelease 分支是承重的，不要简化回 `<0.3.0`；没有 `<0.4.0-0` 的收口，0.4 分支会与 0.3 分支在 0.4.0-rc 附近重叠（语义仍对，但写清楚更安全）。
- node-semver 陷阱：`0.2.3-alpha.4 < 0.2.3-alpha-0`，所以下界必须是数字 `>=0.2.3-0`，不能写 `>=0.2.3-alpha-0`。
- 宿主自 v0.2.1-alpha.3 之后的版本线**先执行 `engines.dsh`**，再退回 peer ranges；范围不符会直接拒绝安装，不是“待验证”。
- **本机宿主现状（2026-12-27 20:45 复核）**：`D:\DeepSeek Harness\DeepSeek Harness.exe` 的 FileVersion 与 app.asar mtime 均已是 **0.4.0-rc.1**（2026-12-27 00:14:34）。npm `@deepseek-ai/dsh` dist-tags：`latest=0.3.0-rc.5`、`next=0.4.0-rc.1`、`alpha=0.4.0-alpha.3`；0.4 线只发布了 alpha.1–3 与 rc.1（2026-12-26T16:31:22Z）。【旧快照 2026-12-17：桌面曾是 0.3.0-rc.4，npm latest rc.3/next rc.4】
- 0.3.0 的 breaking feed 只有一条：移除 `@deepseek-ai/dsh-client-ui-rewind`。本插件从未引用它。
- **静态兼容（2026-12-14）**：从 app.asar 解包出 392 个 `@deepseek-ai/*` 包后跑 `node scripts/compat-check.mjs --dsh <解包根>` → **PASS**，17 个探针全 OK；`subagentModelSelection` 为 modern API 有、legacy `current()` 无。
- **真实宿主装载**：2026-12-14 rc.1 上 API 前缀已注册（401 来自宿主 web 鉴权）；2026-12-16 rc.2 桌面上 0.6.1 前端实装由 Boss 实测通过（星芒开关、鎏金/月银过场、皇冠/颂钵音、明亮模式主题令牌气泡修正）。
- **0.6.2 兼容收尾（2026-12-16）**：rc.2 与 rc.3 两棵 npm 依赖树（各 663 包 / 388 个 `@deepseek-ai` 包）`node scripts/compat-check.mjs --dsh <tree>` 均 **PASS：18 OK + 1 NOTE**（`subagentModelSelection` modern 在、legacy 不在）；新增探针＝子代理结算唤醒（`parent.status === 'idle' ? 'queue' : 'steer'`）与 wait_agent 收件箱语义（`agent/inbox/inserted`）。rc.3 包的 upgrade-guide `v0.3.0-rc.2` 段 4 项（Chat 预设工具/工作目录上下文、Computer Use 默认开启、默认提供 computer-use 技能、旧 CUA 构建清理）不触及本插件面。两版 `wait_agent` 仍只看 `nextStep`、结算通知空闲→`queue`＋唤醒/运行中→`steer`，故合同禁止干等。rc.3 未在本机作为活桌面宿主运行，仅静态验证；详细证据见 `docs/COMPAT-0.2.3-ALPHA.md` 的 0.3.0-rc.2 / rc.3 Addendum。
- **rc.4 现场复核（2026-12-17 晚，结论：无需兼容补丁）**：① 从本机运行中的 `app.asar` 解出 **391 个 `@deepseek-ai/*` 包**（其中 381 个 0.3.0-rc.4）→ `compat-check --dsh <解包根>` **PASS：18 OK + 1 NOTE**；② 现装 npm `@deepseek-ai/dsh@0.3.0-rc.3` 整树（369 个 `@deepseek-ai` 包）同样 **PASS：18 OK + 1 NOTE**；③ rc.3 → rc.4 逐文件哈希对比：客户端面只有 CSS Module 哈希/commit 串变化，`dsh-tools`/`dsh-subagent`/`dsh-session`/`dsh-system-prompt`/`dsh-agent-team`/`dsh-workspace`/`dsh-commands`/`dsh-host-webserver`/`dsh-llm`/`dsh-tool-subagent*` 的 JS 代码完全一致（仅 `package.json` 版本号变）；`dsh-tool-bash` 只有 `description` 改可选与展示层调整（工具名/执行面未动），`upgrade-guide` 文件集与 rc.3 完全相同（仍只到 v0.3.0-rc.2，无 rc.3/rc.4 新指南）；④ 活宿主（rc.4）上插件已装载：当前会话 system prompt 有 `SELF_MODE_LINE` 注入，`GET /dsh-leader/api/state` 返回 401（路由已注册、被宿主 web 鉴权挡住），`audit.jsonl` 无新增 `degraded`，`runs.json` 在 22:22 仍有更新；⑤ `npm test` 428/428。本轮未重做客户端 UI 目检与真实子代理派活。
- **rc.1 现场复核与适配（2026-12-27，结论：rc.1 不改业务代码即可加载；0.7.1 做声明补齐 + 公开导航收敛）**：① 对 npm `@deepseek-ai/dsh@0.4.0-rc.1` 整树（391 个 `@deepseek-ai` 包）`compat-check` → **PASS 18 OK + 1 NOTE**（NOTE 为探针被 Agent 模型 `current()` 误触发；`subagentModelSelection` 实际只有 `allowedRoutes()`/`defaultRoute()`，插件走后者，隔离宿主 `/models` 返回 `source:"host-service"`）；② rc.5→rc.1 有 267 个包源码变化，已逐项核对本插件用到的接口（`systemPrompt.section`、`tools/pre-execute|post-execute`、`subagent/start|end`、`session/*`、`agentTeams.isEnabled`、`agents.get`、`workspaceRegistry.archiveSession`、`commands.register`、`webServer.register`、`llm.listModels`、`pluginNavigation`、两个 slots、CSS 变量），无破坏性变更；upgrade-guide 只到 alpha.3，未触及本插件面；③ 旧范围 `<0.4.0` 在宿主 `includePrerelease:true` 下放行 rc 线但拒 0.4.0 正式版，故 0.7.1 加 `>=0.4.0-rc.1 <0.5.0-0`；实测矩阵见 §9.3；④ 0.7.1 客户端引导卡优先 `pluginNavigation.openItem("subagent")`，内部 store 回退、`openList()` 兜底；`openBundle("dsh-leader")` 仍是更新提示首选（0.4 会切到设置页签）；⑤ 隔离 rc.1 宿主实跑 0.7.1：`/api/state` 200（`pluginVersion:"0.7.1"`, `selfMode:true`, `lines:1`）、`/api/models` 200、未知子路径 404、无 cookie 401；⑥ 实机 0.4.0-rc.1 已加载：desktop profile `dsh-leader=link:G:/dsh-leader`，`GET http://127.0.0.1:<当前端口>/dsh-leader/api/state` 无 cookie → 401（路由已注册），`runs.json`、`config.json`（`themeNoticeVersion:"0.7.1"`, `starTheme:"advent"`）有写入；20:46 重启瞬间 `audit.jsonl` 有 5 条 `http-api webServer 不可用` degraded，属已知重启/多上下文噪声；⑦ `npm test` 444/444。**未活测**：真实 0.4 桌面上的交互式 UI（星标点击/过场/音效/主题卡/两处跳转）、真实回合合同注入、门禁拦截与自动归档端到端；0.4.0 正式版及 rc.2+ 未发布未验证。
- **未活测面**：客户端 UI 实际渲染、合同注入后的真实回合、派活门禁拦截。对外只能说“装载、静态兼容、测试已验证”，不要说“0.3.0 全功能验证完成”。
- `connection.requestRejection` 在 0.2.2-rc.5 / 0.2.3-alpha.4 上不存在（0.2.2-rc.2 起移除）；0.3.0-rc.1 未单独核实。插件对缺失服务 fail-open，不要把它当成当前宿主必然生效的额外防线。

## 5. 默认值与开关

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `enabled` | `false` | 出厂关闭；OFF＝self 模式。会话级开关优先，无 sessionId 时回落运行期全局 override |
| `routeGate` | `audit` | 缺 `[ROUTE]` 头/切片冲突：audit 放行，enforce 拒绝 |
| `routeModelCheck` | `audit` | 声明 model/effort 与实际不符：audit 放行，enforce 拒绝 |
| `selfExecCheck` | `enforce` | 第二条不同路径的变更调用拒绝 |
| `selfExecReadRun` | `enforce` | 窗口内第 3 次 run 动作拒绝 |
| `selfExecRunThreshold` / `WindowMinutes` | `3` / `10` | run 窗口 |
| `selfMode` | `enforce` | 所有 OFF 会话：注入一行 + 调用层拒绝派活；`advisory` 只注入；`silent` 回到旧静默 |
| `archiveOnComplete` / `reuseWindowMinutes` | `true` / `15` | 自动归档，`stopActivity:false` |
| `teamArchiveOnRetire` | `false` | 团队退员归档：0.3.0 走 `subagent/end`，旧/第三方走 `agent_teams_remove_member`；尽力而为 |
| `teamNotice` | `auto` | 只读探测官方团队开关，关着/读不到时合同尾部加一行；插件从不写官方开关 |
| `auditLogMaxMB` | `5` | 当前 + 2 份归档 |
| `order` | `8000` | 注入顺序 |
| `showInputToggle` | `true` | 只控制输入栏星芒按钮是否渲染，不控制启停 |

一句话：**两道 audit（派活头、模型对账）+ 两道 enforce（自我执行、连跑）**，外加 OFF 会话的 self 模式软拒。说成“四道全 audit/enforce”都是错的。

## 6. 本机运行态与已知漂移

- 桌面 profile `~/.dsh/profiles/desktop/package.json`：`dsh-leader = link:G:/dsh-leader`，`dsh.profile.bundles` 含 `dsh-leader`。宿主 asar/exe 实为 0.3.0-rc.4（2026-12-17 20:11 更新、22:10 复核；npm latest 仍是 rc.3，desktop 走 develop feed 已到 rc.4）。2026-12-16 已在本机宿主实装 0.6.1，Boss 验收通过（实机测过按钮、鎏金/月银过场、皇冠/颂钵音效、团队气泡及明亮模式令牌修正）；0.6.2 的合同变更已热同步到 override（下一轮生效）。2026-12-17 在 rc.4 上复核 0.6.2 装载与注入正常，无需补丁。
- 0.6.1 交互预览稿 `docs/overlay-burst-preview.html`、`docs/icon-concepts-preview.html` 等为设计留档（未跟踪），不在 npm 包与发布提交内。
- `$DSH_HOME/dsh-leader/protocol.md`：**2026-12-16 17:53 已同步为 0.6.2 新版英文合同 + 用户追加的 4b Waves and per-wave acceptance 段（11,122 B）**；旧版备份在 `protocol.md.bak-pre-0.6.2-20261216`。override 压过包内 `protocol.default.md`，**每次改包内合同后必须手工同步 override**，否则实际生效的是旧文本；热读（下一轮生效）。
- `$DSH_HOME/dsh-leader/config.json`：仍有已退役键 `parallelFirst` / `concurrencyLimit` / `dispatchModel` / `dispatchEffort`。`normalizeConfig` 保留未知键、不报错；这些不是运行时 truth。
- `$DSH_HOME/dsh-leader/audit.jsonl`：2026-12-14 约 1.6 MB / 6,812 行；历史累计 `degraded` 约 1,990（含 2026-12-14 的 4 条 `webServer 服务不可用`，属多上下文挂载噪声，HTTP 前缀仍已注册），待一次性 triage。
- `compat/0.2.3-alpha` 已合并；worktree `G:/dsh-leader-compat-worktree`（`ad53c60`）可清理。
- 未跟踪文件不是产品文件：`audit.json`、`.release-tmp/`、`.context/`、`docs/HANDOFF-2026-12-02.md`（0.5.2 时点，已过期）、`docs/COMPETITORS-REDO.md` / `docs/PRODUCT-INTRODUCTION.md`（基线 0.4.4）、`docs/share-card-*.html`、`docs/download-trend.html`、`docs/dsh-structured-download-trend.html`、`docs/.impl-0.5.3-notes.md`、`docs/AUDIT-0.5.7-DSH-0.3.0-RC1.md`、`docs/icon-preview*.svg|html`。不要 `git add -A`。
- `AGENTS.md` 在工作区有一处未提交修改（新增「项目现状」段，指向本文件）；不属于任何一次发布提交，是否提交由 Boss 定。
- 本机 GitHub 通道：Watt Toolkit 反向代理走 `127.0.0.1:443` 自带 CA；MSYS `curl` 不信任（需 `-k`）。实测 `git`（push / ls-remote）与 `gh api` 正常；但 `curl.exe` 直连 github.com 仍报 schannel `CRYPT_E_NO_REVOCATION_CHECK`，不能拿它当“网络是否通”的判据，用 `git ls-remote origin refs/heads/main` 或 `gh api` 判断。
- **Watt Toolkit 网络自愈（Boss 2026-12-16 定，全局规则）**：push / fetch 遇网络或 TLS 失败时，不询问 Boss、不干等——自行用 DSH 官方电脑操作能力（CUA）打开并启动 Watt Toolkit 代理（开始菜单应用名 `Watt Toolkit`，进程 `Steam++` / `Steam++.Accelerator`），然后重试。已写入 `~/.agents/rules.md` 的 Hard rules 与全局记忆（importance=critical，receipt committed）。
- **0.6.2 发版运维经验**：① `npm publish` 回执 “being processed” 后 packument（`/dsh-leader` 的 dist-tags）可能先变 latest，但 tarball CDN 会滞后数分钟返回 404（0.6.2：packument 18:26 可见，tarball 18:30:58 才 200；0.6.1 约 2 分钟）——以 tarball 200 且包内 version/新合同内容核对通过为发布完成；② `git push origin main` 与 `git push origin v0.6.2` 曾因 Watt 前的 schannel/TLS 抖动失败（main 后重试成功）；远端 annotated tag 可用 `gh api repos/<owner>/<repo>/git/tags`（POST 创建 tag 对象）＋`git/refs`（POST ref）兜底创建——0.6.2 即如此建：tag 对象 `e10cd19` → commit `d86cb10`（本地 `git tag -a v0.6.2` 先已建好）。
- 全局 pre-push 钩子要求 30 分钟内的 consent token（`~/.zcode/push-consent`）；Boss 明确授权 push 后再写，别自行推断授权。
- **2026-12-16 push 竞态事故（已闭环）**：lead 补推 CONTEXT 时与 Boss 并行提交相撞，把 Boss 10:45 提交、10:52 即 revert 的动画 feature（`f93a226`）带上公开远端；已 `force-with-lease` 清回 `6baa032`，feature 对保存在本地分支 `backup/morph-pair-34bdabb`（未推送）。隐私扫描＝零新增泄漏（`f93a226` 纯产品内容；npm 随包文件无用户名/路径/密钥，`cordis.patch.yml` 亲验）。教训已入热记忆：push 前同调用列 `@{u}..HEAD` 外发清单并确认无并行写者。GitHub 对已消失提交可能保留悬挂引用，因内容无隐私而接受。

## 7. 待办与风险

2. **`degraded` 累计约 1,990**：值得一次性分类（团队退员无法解析 session id、webServer 未就绪、归档失败等），不要当成“插件坏了”。
3. **0.3.0 适配的未活测面**：客户端 UI 渲染、合同注入后的真实回合、派活门禁端到端。两处软缺口已在 0.5.8/0.5.9 修掉，但“修掉缺口”不等于“全功能验证”。
4. **本机 override / config 漂移**：见 §6；合同或默认值变更时要同步。
5. **未跟踪文档处置**：过期交接、0.4.4 基线竞品/产品介绍、分享卡 HTML；决定“刷新提交 / 归档 / 删除”，不要原样提交。
6. **`compat-check` 的默认根**：`scripts/compat-check.mjs` 默认探 `G:\dsh-harness`，该 checkout 可能不是当前宿主版本；用 `--dsh <path>` 指向真实 DSH 树，或 `DSH_COMPAT_ROOT`。
7. **npm 上的 DSH 版本线**：`latest/next/alpha` 会变，现场查，不要引用旧快照；0.3.0 正式版发布后要重新核对 breaking feed 与 live smoke。
8. **0.6.0 发版 todo**：已完成（2026-12-16 三端发版：`054e8f2` 修复 + `b51156e` bump + tag `v0.6.0` + npm latest 0.6.0 + GitHub Release + 市场 PR #23555；发版前完成活宿主冒烟 5/5）。
9. **0.6.1 发版 todo**：已完成（2026-12-16：commit `3ca4680` + annotated tag `v0.6.1` 已推 origin；npm 官方源 latest 0.6.1（`gitHead = 3ca4680`）；GitHub Release v0.6.1 带 `dsh-leader-0.6.1.tgz`；市场 PR #23637 OPEN/MERGEABLE 等合并；测试 427/427；本机宿主实测 Boss 验收通过）。下一次发版起点＝新的 CHANGELOG 段。
10. **0.6.2 发版 todo**：已完成（2026-12-16 晚全量发布：commit `d86cb10` + annotated tag `v0.6.2`（git 直连 TLS 抖动，远端 tag 经 gh API 创建，tag 对象 `e10cd19`）；npm 官方源 latest 0.6.2（`gitHead = d86cb10`，tarball 200 已核）；GitHub Release v0.6.2 带 `dsh-leader-0.6.2.tgz`；市场 PR #23694 已提（旧 #23555/#23637 已 CLOSED）；测试 428/428；rc.2 & rc.3 静态 compat-check PASS；本机 override 已同步）。dsh-harness 旧 checkout 不需动；宿主 `wait_agent` 对 `nextTurn` 的盲区可另行提 DSH 上游 issue（未提）。
11. **市场 PR**：#25169（0.7.0）已 MERGED（2026-12-21），#23694（0.6.2）已 MERGED；当前没有待处理的市场 PR。
12. **宿主兼容决策（2026-12-17，Boss 定）**：rc.4 复核无破坏性兼容问题，**暂不发 patch / 不发版**；等下次遇到问题或升级时一起发，**下次发版直接兼容到宿主 0.3.0-rc.5**。发版前先按 rc.5 现场核对实际版本与 compat-check。
13. **0.7.0 发版 todo**：已完成（2026-12-25 收尾：tag `v0.7.0` → `198aecc`；npm 官方源 latest 0.7.0 且 tarball 200/包内容已核；GitHub Release `v0.7.0` 带 `dsh-leader-0.7.0.tgz`；市场 PR #25169 已合并；`npm test` 441/441）。本机工作区 `screenshots.json` 与 `screenshots/` 尚有未提交改动（市场截图后续调整），不属于发版内容，未动。
14. **0.4.0-rc.1 适配（0.7.1）已全端发布，市场 PR #27194 待合并**：发版提交 `438e5a3` 已推 `origin/main`；annotated tag `v0.7.1`（对象 `b72d6b5`）已推；npm 官方源 `latest=0.7.1`（tarball 200，shasum `d15cc5c9…`、SHA-256 `3487c4ac…` 与本地/Release 下载一致）；GitHub Release `v0.7.1` 带 `dsh-leader-0.7.1.tgz`（772,244 B，下载一致）；市场 PR **#27194** 已创建（`awesome-dsh-plugin/awesome-dsh-plugin`，分支 `update-feigo313-dsh-leader-0.7.1`， commit `926e2050a`，仅改 `data/plugins/feigo313__dsh-leader.yml`，blob 与本地 `docs/market-entry.yml`@`438e5a3` 一致），CI 排队中，等上游合并即三端收口。复核：`npm test` 444/444、`compat-check` PASS（18 OK + 1 NOTE 误报）、隔离 rc.1 web 宿主 `/api/state` 与 `/api/models` 200（`pluginVersion:"0.7.1"`）。**未活测**：真实 0.4.0-rc.1 桌面交互式 UI（星标点击/过场音效/主题卡/两处跳转）、真实回合合同注入、派活门禁与自动归档端到端；0.4.0 正式版与 rc.2+ 未发布未验证。工作树原有截图改动与未跟踪旧稿不属于本次发布。
15. **旧待办 1（0.6.x 市场 PR 状态）为历史记录**：最终以 §2 为准——0.7.0 的 #25169 与 0.6.2 的 #23694 已合并，当前无待处理市场 PR。

## 8. 验证与纪律

- 提交前：`npm test`（441/441）。兼容回归：`npm run compat-check`（或 `node scripts/compat-check.mjs --dsh <path>`）。
- 文档：英文主版本 + 中文对照，同一次提交；改 README 必须同一提交重钉 `package.json.readme`；默认值/门控改动同步 README 双语、`docs/market-entry.yml`、CHANGELOG 双语。
- 授权：不 push、不打 tag、不 `npm publish`、不提市场 PR，除非 Boss 明确授权；全局 pre-push 钩子会拒绝没有 consent token 的推送。
- 提交：只 add 自己的文件；禁止 `git add -A`；未跟踪清单见 §6。
- 对外口径：**0.7.0 已全量发布**——仓库 commit `198aecc` / tag `v0.7.0`、npm latest 0.7.0（tarball 200，shasum 与 tag 包一致）、GitHub Release v0.7.0（带 `dsh-leader-0.7.0.tgz`）；内容＝四主题星标选择器（坍缩 / 黑客 / 超频 / 君临）、设置页重做、版本更新一次性提示；测试 441/441。市场条目 0.7.0 已随 PR #25169 合并。

## 9. 代码地图（模块级）

- `index.js`：插件入口与运行时装配（配置、协议、三通道、归档、`/leader` 命令、`webServer`、切片登记与 run 台账、团队模式缓存）。
- `client.js`：Web 客户端半；只挂 `plugins.detail.section` 四张卡 + 输入栏星芒按钮 / 全屏过场 / 双触发音 / 团队提示。按钮图标：OFF 单颗灰星、ON 蓝色将星＋两枚副星（内联 SVG 属性）；过场与音效只在服务端确认切换后触发，自包含且无额外设置开关。
- `lib/`：`audit`、`config`、`effort-catalog`、`http-api`、`idle-notice`、`models-source`、`route`、`runtime-config`、`self-exec`、`self-mode`、`session-state`、`slices`、`team-availability`。
- `test/`：20+ 个测试文件；纯函数、集成、HTTP、客户端渲染、快照、不变量（含 `no-official-write.test.mjs`）。
- `scripts/compat-check.mjs`：对 DSH 源树探测所有依赖接口，输出 MISSING/OK。
- `docs/COMPAT-0.2.3-ALPHA.md`：0.2.3-alpha.4 兼容报告 + 0.3.0-rc.1 附录；`docs/AUDIT-0.5.7-DSH-0.3.0-RC1.md`：0.5.7 对 0.3.0-rc.1 的审计；`docs/HANDOFF-2026-12-02.md` 是 0.5.2 时点交接，架构细节可参考，版本/状态以本文件为准。
