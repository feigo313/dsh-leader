# dsh-leader 0.7.0 对 DSH 0.4.0-rc.1 的宿主兼容性审计

- 审计日期：2026-12-27（+08）
- 审计对象：插件 `dsh-leader@0.7.0`（`G:\dsh-leader`，工作树 `HEAD = b467f4d`）
- 目标宿主：npm `@deepseek-ai/dsh@0.4.0-rc.1`（审计时官方源 `next`）
- 审计性质：**只读**分析。未修改真实 `package.json`、真实 profile、真实 `DSH_HOME` 或已安装宿主；所有安装物与实验都落在 `.tmp/compat-audit/`。
- 时点说明：§1–§8 保留 15:19 只读审计的原貌（当时实机版本是 0.3.0-rc.5）；随后落地的 0.7.1 适配与晚间复核见 §9，现状以 §9 为准。

## 0. 结论摘要

| 宿主 | 版本来源 | 原声明 `engines.dsh` 是否放行 | 组装 / 加载 | 代码 / 接口层结论 | 建议 |
| --- | --- | --- | --- | --- | --- |
| 已安装桌面宿主（基线） | `D:\DeepSeek Harness\resources\app.asar` → `@deepseek-ai/dsh-desktop-runtime@0.3.0-rc.5`；exe FileVersion `0.3.0-rc.5` | 是（默认 semver 与 `includePrerelease` 都是 true） | 已完成安装取证；本轮未重测运行态 | 基线参照 | 无需动作 |
| 目标预发布宿主 0.4.0-rc.1 | npm 临时树 `rc1-tree` → `@deepseek-ai/dsh@0.4.0-rc.1`；CLI `--version` = `0.4.0-rc.1` | **是（仅因宿主用 `includePrerelease: true` 评估）**；纯默认 semver 为 **否** | 隔离 profile `--dump-config` **已组装**插件条目；隔离 web 宿主启动后插件 HTTP API 实测可用 | 静态核对未见破坏性接口变更；`compat-check` PASS（18 OK + 1 NOTE，NOTE 为误报） | **0.4.0-rc.1 无需改代码即可加载运行**；但 `engines.dsh` 上界 `<0.4.0` 是陈旧声明，**必须在 0.4.0 正式版（或下次发版）前放宽** |

一句话：**现在能装、能加载、服务端接口在 rc.1 上已实测跑通；不需要为 rc.1 打业务代码补丁。但 `engines.dsh` 写的是 `<0.4.0`，0.4.0 正式版会被硬拦，下次发版应把范围补到 0.4.x，再做完整冒烟。**

## 1. 取证基线

### 1.1 插件清单（原文 + 行号）

- `package.json` SHA256：`7C123E44431842329EA2ADE8A46B4BD015DCAD25E0E222E5E4AB38E81AE1A681`（审计前后一致，未被修改）。
- `name` / `version`：`dsh-leader@0.7.0`（`package.json:2-3`）
- `main`: `index.js`；`exports`: `.` → `./index.js`、`./client` → `./client.js`、`./package.json`（`package.json:6,14-18`）
- `dsh`（`package.json:35-46`）：
  - `dsh.bundle.patch = "./cordis.patch.yml"`
  - `dsh.client = { "platform": "web", "immediately": true, "inject": ["@deepseek-ai/dsh-client-ui-slots"] }`
- `engines.node = ">=22"`；`engines.dsh`（`package.json:49`）：
  ```
  >=0.2.2-rc.5 <0.3.0 || >=0.2.3-0 <0.2.4-0 || >=0.3.0-rc.1 <0.4.0
  ```
- `peerDependencies`：**不存在**。`dshReleases`：**不存在**（不是本工程使用的字段；本工程兼容性预检入口是 `scripts/compat-check.mjs`，`package.json:33`）。
- 入口导出：`index.js:50` `export const name = 'dsh-leader'`；`index.js:56` `export const inject = ['systemPrompt']`。可选服务 `agentTeams` / `agents` / `connection` / `webServer` / `commands` / `workspaceRegistry` 由 `ctx.inject([...], cb)` 与 `ctx.get(name, false)` 兜底。
- `cordis.patch.yml`：向 `dsh` profile 插入 `{ id: dsh-leader, name: dsh-leader, config: { enabled: false, order: 8000 } }`。

### 1.2 宿主安装物

| 宿主 | 证据 | 实测版本 |
| --- | --- | --- |
| 本机已装桌面宿主 | `D:\DeepSeek Harness\resources\app.asar`（245,020,499 B，mtime 2026-12-25 13:16:28）；从 asar 头解析 `dsh/package.json` | `@deepseek-ai/dsh-desktop-runtime 0.3.0-rc.5`；exe FileVersion `0.3.0-rc.5` |
| npm 注册表 dist-tags（2026-12-27 查询） | `https://registry.npmjs.org/@deepseek-ai/dsh` | `latest = 0.3.0-rc.5`，`next = 0.4.0-rc.1`，`alpha = 0.4.0-alpha.3` |
| 目标宿主 npm 临时树 | `npm install @deepseek-ai/dsh@0.4.0-rc.1 --ignore-scripts --no-audit --no-fund --registry=https://registry.npmjs.org`（`.tmp/compat-audit/rc1-tree`，666 包，其中 `@deepseek-ai/*` 391 个，全部 0.4.0-rc.1） | CLI `node node_modules/@deepseek-ai/dsh/lib/bin.js --version` → `0.4.0-rc.1` |
| 对照 npm 树（仅用于源码 diff） | 同上安装 `0.3.0-rc.5`（`.tmp/compat-audit/rc5-tree`，663 包） | 0.3.0-rc.5 |

说明：本机没有 0.4.0-rc.1 桌面安装器，所以隔离实测用官方 npm 包的 CLI 在临时 `DSH_HOME` 下完成，而不是 Electron 桌面壳。npm 安装 0.4.0-rc.1 时 npm 提示其自身 `engines.node = ^24.22.3 || >=26.13.1`，本机 Node 为 v24.15.0（EBADENGINE 警告，仅安装告警，审计期间 CLI 正常）。该警告属于宿主包自身的 Node 要求，不是本插件问题。

## 2. 项目自带兼容性预检结果

命令：

```powershell
node scripts/compat-check.mjs --dsh G:\dsh-leader\.tmp\compat-audit\rc1-tree
```

结果（完整输出：`.tmp/compat-audit/compat-check-rc1.txt`）：

```
compat-check: root=G:\dsh-leader\.tmp\compat-audit\rc1-tree packages=391
  OK       tools/pre-execute  (lib\index.js)
  OK       tools/post-execute  (lib\shared-C64KO75P.js)
  OK       subagent/start  (lib\index.js)
  OK       subagent/end  (lib\index.js)
  OK       session/disposed  (src\index.ts)
  OK       session/event  (src\index.ts)
  OK       systemPrompt.section (PromptSection)  (lib\index.js)
  OK       agentTeams.isEnabled  (lib\index.js)
  OK       workspaceRegistry.archiveSession  (lib\index.js)
  OK       commands.register  (lib\index.js)
  OK       webServer.register  (lib\index.js)
  OK       llm.listModels  (lib\index.js)
  OK       DSH_HOME  (lib\index.js)
  OK       slot plugins.detail.section  (lib\client.js)
  OK       slot conversation.input.left  (lib\client.js)
  OK       service subagentModelSelection  (lib\index.js)
  OK       subagent settlement wake (idle=queue / running=steer)  (src\manager.ts)
  OK       wait_agent inbox semantics  (lib\index.js)
  NOTE     subagentModelSelection API: modern API present, legacy present
compat-check: PASS
exit=0
```

分类：

- 18 项探针全部通过（已通过）。
- 1 条 NOTE「legacy present」是**误报**：探针的 `current()` 字符串在 `@deepseek-ai/dsh-tool-subagent` 中命中的是 `exec.agent.model.current()` / `parent.model.current()`（Agent 模型选择 API），不是 `subagentModelSelection` 服务。rc.1 的 `SubagentModelSelectionConfig` 源码只有 `allowedRoutes()` 与 `defaultRoute()`（`dsh-tool-subagent/src/model-selection-settings.ts:52,67`），没有 `current()`。本插件的 `lib/models-source.js` 先检测 `typeof service.current === 'function'`，rc.1 上为 false，会走 `allowedRoutes()`/`defaultRoute()` 分支；运行时 `/models` 返回 `source: "host-service"` 已验证该分支。
- 无「代码层风险」类 FAIL，无「未验证」类 FAIL。

## 3. semver 实测矩阵（node-semver 7.8.6，实测非心算）

用例脚本：`.tmp/compat-audit/semver-matrix.mjs`，输出：`.tmp/compat-audit/semver-matrix-output.txt`。范围原文取自 `G:/dsh-leader/package.json` 的 `engines.dsh`。

| 版本 | `semver.valid` | 默认（无选项） | `includePrerelease: true` |
| --- | --- | --- | --- |
| 0.3.0-rc.5 | true | true | true |
| 0.4.0-alpha.3 | true | false | true |
| **0.4.0-rc.1** | true | **false** | **true** |
| 0.4.0-rc.2（假设值） | true | false | true |
| 0.4.0（正式版） | true | **false** | **false** |
| 0.4.1-rc.1（假设值） | true | false | false |
| 0.5.0-rc.1（假设值） | true | false | false |

`peerDependencies` 不存在，因此没有 peer 范围需要代入。

### 3.1 宿主到底用哪种判定

- 宿主实现：`@deepseek-ai/dsh-app-boot/lib/index.js:1423-1424`
  ```js
  function satisfies(runtimeVersion, range) {
    return range.trim() !== "" && semver.satisfies(runtimeVersion, range, { includePrerelease: true });
  }
  ```
  `unmetRequirements`（同文件 1426-1445）：有 `engines.dsh` 时它单独决定，忽略 peers。0.3.0-rc.5 的 app-boot 实现完全相同（解包副本 `.tmp/compat-audit/rc5-app-boot-index.js:1423-1424`）。
- 直接调用 0.4.0-rc.1 的 `evaluatePluginCompatibility(pkg, {}, version)` 实测：
  - `0.4.0-rc.1` → `undefined`（**COMPATIBLE**）
  - `0.4.0-rc.2` → `undefined`（COMPATIBLE）
  - `0.4.0` → `{ requirements: { "engines.dsh": ">=0.2.2-rc.5 <0.3.0 || >=0.2.3-0 <0.2.4-0 || >=0.3.0-rc.1 <0.4.0" }, exempted: false }`（**被拒**）
  - `0.4.1-rc.1` → 同上（**被拒**）

结论：`<0.4.0` 在宿主 `includePrerelease: true` 语义下**放行整条 0.4.0 预发布线**（alpha/rc），这就是 0.4.0-rc.1 不拦 0.7.0 的原因；但 0.4.0 正式版与后续版本被排除。若用不开启 prerelease 的普通 semver 工具（或按声明字面理解），0.4.0-rc.1 属于范围外，因此这是**需要补齐的陈旧声明**，只是当前不构成加载阻断。按宿主自带 `dsh-doc/references/dsh-version.md` 的口径，应把实际验证过的运行版本写进范围下界。

## 4. 隔离宿主实测

所有实验在 `.tmp/compat-audit/home-rc1` 临时 `DSH_HOME` 下，profile 名 `compat`，不读写 `~/.dsh`。

### 4.1 组建 profile 与插件副本

```powershell
$env:DSH_HOME='G:\dsh-leader\.tmp\compat-audit\home-rc1'
node <rc1-tree>\node_modules\@deepseek-ai\dsh\lib\bin.js --profile compat --from-default-profile web --dump-config
```

生成的临时 profile：`home-rc1/profiles/compat/{package.json,cordis.patch.yml,cordis.yml,pnpm-workspace.yaml}`，初始 `bundles = ["@deepseek-ai/dsh-base","@deepseek-ai/dsh-web-app"]`。

从 `G:\dsh-leader` 复制 `package.json`、`index.js`、`client.js`、`cordis.patch.yml`、`protocol.default.md`、`protocol.zh.md`、`lib/`、`assets/`（24 个文件）到 `home-rc1/profiles/compat/node_modules/dsh-leader`；在临时 profile 的 `dependencies` 写入 `dsh-leader: file:./node_modules/dsh-leader`，`dsh.profile.bundles` 追加 `dsh-leader`。**临时副本的 `package.json` 未做任何修改，原声明原样。**

### 4.2 `--dump-config`（原声明，未放宽）

```powershell
node <rc1-tree>\node_modules\@deepseek-ai\dsh\lib\bin.js --profile compat --dump-config
```

- exit = 0；完整输出 `.tmp/compat-audit/dump-original-rc1.txt`（52,675 B）。
- 输出中无 `skipping profile bundle`、无 `incompatible`、无 `Plugin ... is incompatible` 字样。
- 输出含插件自己的区块（原文）：
  ```yaml
  # == dsh-leader
  - id: dsh-leader
    name: dsh-leader
    config:
      enabled: false
      order: 8000
  ```
- 判定：**原声明下插件条目已组装**。因此不需要做「临时放宽范围」的隔离对照（本轮没有放宽实验，也没有修改副本 `engines.dsh`）。

### 4.3 真实启动临时 web 宿主（隔离 DSH_HOME）

```powershell
$env:DSH_HOME='G:\dsh-leader\.tmp\compat-audit\home-rc1'
node <rc1-tree>\node_modules\@deepseek-ai\dsh\lib\bin.js --profile compat --no-open --host 127.0.0.1 --port 0
```

- 启动日志（`.tmp/compat-audit/boot-rc1-with-leader.log`）：
  ```
  dsh web: http://127.0.0.1:57781/?token=<已脱敏>
  ```
- 用该一次性 token 建立会话 cookie 后实测（均针对此临时宿主）：

  | 请求 | 结果 |
  | --- | --- |
  | `GET /?token=…` | 200，获得 1 个会话 cookie |
  | `GET /dsh-leader/api/state`（带 cookie） | **200** `application/json; charset=utf-8`；正文含 `enabled:false, source:"default", globalOverride:false, lines:1, selfMode:true, order:8000, sessionScoped:true, activeCount:0, routeGate:"audit", routeModelCheck:"audit", selfExecCheck:"enforce", selfExecReadRun:"enforce", selfExecRunThreshold:3 …` |
  | `GET /dsh-leader/api/models`（带 cookie） | **200** JSON：`{"models":[],"source":"host-service","enabled":false,"selectionDisabled":true,"defaultModel":null,"note":null,"degraded":false,"effortSource":"host-llm"}` |
  | `GET /dsh-leader/api/session`（无 sessionId） | 400（缺参预期） |
  | `GET /dsh-leader/api/does-not-exist` | 404 |
  | `GET /not-a-real-path` | 404 |
  | `GET /dsh-leader/api/state`（不带 cookie） | 401（宿主 web 鉴权） |

- 判定：插件服务端 `index.js` 在 0.4.0-rc.1 web profile 中**实际激活并挂载路由**——`/dsh-leader/api/state` 与 `/models` 返回插件自己的 JSON，且 `/models` 读到宿主 `subagentModelSelection` 服务（`source: "host-service"`）。启动日志无插件相关报错。
- 审计结束已终止该临时宿主进程（PID 28696）并确认端口 57781 已关闭。

## 5. 宿主变更面与静态核对

版本差：rc.5 → rc.1 的 `@deepseek-ai/*` 包 `src/` 逐文件哈希对比（`.tmp/compat-audit/diff-src.json`）共 267 个包有源码变化（1044 文件改动、189 新增、92 删除），所以不能凭「包都在」下结论；下表逐项对照本插件实际用到的接口。rc.1 的 `dsh/docs/upgrade-guide/README.md` 最新条目只到 `## v0.4.0-alpha.3`，**没有 `v0.4.0-rc.1` 或 rc.2/rc.3 段**（alpha.3 → rc.1 无新增升级指南条目）。alpha.1–alpha.3 的指南条目已逐条筛过：`cordis-associate-colon`（插件不用 associated key，`inject` 全是普通服务名）、`cordis-event-options`（插件 `ctx.on(event, listener)` 不传 boolean prepend）、`workspace-*`/`session-search-*`/`transcript-width-variables`/`team-menu-default`/`subagent-fork-step` 等均不触及本插件面。

| 核对项 | 结论 | 插件侧证据 | 宿主 rc.1 侧证据 |
| --- | --- | --- | --- |
| 包清单与入口 | 静态核对通过 | `package.json:2-18,35-50`；`cordis.patch.yml:1-6`；`index.js:50,56,~3080-3325` 导出 `name`/`inject`/`apply` 结构；dump 已组装 | `dsh-app-boot` 读 `engines.dsh`/peer；`dsh-client-modules` 读 `dsh.client`（`src/index.ts:831-843` 校验 `platform === 'web'`、`inject` 字符串数组）；bundle patch 格式由 app-boot 组装并在隔离 dump 中产出条目 |
| 客户端模块装载契约 | 静态核对通过 | `client.js:17-20` 使用 `window.__ModuleLoader__.load({ id: "dsh-leader", factory: (require) => {...} })`；只 `require("react")` | `dsh-client-modules/src/boot-graph.ts:68` 仍注入 `window.__ModuleLoader__`；`src/client/system.ts:249-282,372` 仍校验 `register({id,factory})` 并要求 `__ModuleLoader__.load`；`src/protocol.ts:207` 仍解析 `dsh.client.inject` |
| 客户端导出 / 注入服务 | 静态核对通过 | `client.js:3473-3580` 返回 `{ inject: ["slots","locale","pluginNavigation","layout"], apply(ctx) }` | `ctx.provide('pluginNavigation', …)`（`dsh-client-ui-plugin-manager/src/client/index.ts:220`）；`slots` 服务源码与 rc.5 逐字节一致；`layout` 服务保留 `selectPanel`（`dsh-client-ui-layout/src/client/service.ts:31,77`）；`locale.getSnapshot()/subscribe()` 保留（`dsh-client-locale/src/client/index.ts:228,239`） |
| slot `conversation.input.left` | 静态核对通过（仅静态） | `client.js:3569-3573` 注册 `{name:"conversation.input.left", id:"dsh-leader-toggle", order:10}`；组件 `client.js:2503-2505` 读取 slot 注入的 `props.sessionId` | `dsh-client-ui-conversation/src/client/contract/slots.ts:369-372` 仍为 `{kind:'list', scope:'session'}`；`src/client/skeleton/InputBar.tsx:542` 仍在 `input && sessionId` 时 `renderSlot('conversation.input.left', {})`；`dsh-cordis-client-runner/src/client/slot-catalog.ts:2006` 仍有该 slot |
| slot `plugins.detail.section` 与 subject | 静态核对通过（仅静态） | `client.js:3342-3356` `isLeaderSubject(props.subject)` 接受 `bundle(pkg.name=dsh-leader)` / `row(pkg.name 或 row.moduleName)` / `item(id)`；`client.js:3575-3579` 注册 `{name:"plugins.detail.section", id:"dsh-leader", order:40}` | `dsh-client-ui-plugin-manager/src/client/slot-contract.ts:49-57`（`PluginsSubject`、`PluginDetailProps{subject}`）与 `:365`（`'plugins.detail.section': {kind:'list', scope:'root', owner: PluginDetailProps}`）与 rc.5 语义一致；`dsh-cordis-client-runner/src/client/slot-catalog.ts:4792` 仍在 |
| 内部导航耦合（openSubagent/openSettings 的兜底与直达） | 静态核对通过（仅静态） | `client.js:3506-3564,3543`：优先 `ctx.pluginNavigation.openBundle("dsh-leader")`，其次读 `ctx.slots.entries("main")` 中 `options.key==="plugins"` 的 `store.create()`，调 `actions.setTab("installed")` / `actions.setView({kind:"item",id:"subagent"})` 或 `{kind:"package",name:"dsh-leader"}`，再 `layout.selectPanel("plugins")` | `dsh-client-ui-plugin-manager/src/client/index.ts:184-195` 仍以 `name:'main', key: PANEL_ID('plugins'), store` 注册；`entries()`/`StoredEntry.options/store` 形状不变（`dsh-client-ui-slots/src/client/index.ts:1336-1352,1413-1415`）；`navigation-store.ts:11-20,46-49` 仍有 `kind:'item'|'package'` 与 `setTab/setView`；`pluginNavigation` 提供 `openList/openItem/openBundle/openSection`（`index.ts:215-240`）；`dsh-client-ui-settings-subagent/src/client/index.ts:85-95` 仍以 `id:'subagent'` 注册 `plugins.item` |
| CSS 变量契约 | 静态核对部分通过（见右） | 收集 `client.js` 全部 `var(--…)`：19 个 `--dsw-*` 宿主令牌 + 4 个插件自有的过场局部变量（`--a/--d/--i/--dlb-dur`，由插件自身样式写入/带默认值，非宿主契约） | 18/19 个 `--dsw-*` 在 rc.1 主题包有定义（`dsh-client-ui-theme/src/client/index.ts` 的 `--dsw-alias-*` 令牌表，含只读探测用到的 `--dsw-alias-label-primary`）；**`--dsw-alias-bg-accent-subtle` 在 rc.1 与 rc.5 两棵树里都没有定义**（既有缺口，非 0.4 回归），插件 3 处引用均带 fallback（`client.js:219,3379,3425`） |
| 透明度探测 / DOM 锚点 | 静态核对通过；含一处**既有**软依赖 | `client.js:2445-2482` 建临时 span 读 `--dsw-alias-label-primary` 计算亮度；`MutationObserver` 观察 `html/body` 的 `class/style/data-theme/data-mode/data-color-scheme`；其余 `querySelector` 只查插件自己的 `[data-dsh-leader-*]` | `dsh-client-ui-layout/src/client/theme-presenter.ts` 在 rc.1 仍写 `body.style` 内联 token 覆盖与 `html[data-ds-theme-source]`（src 与 rc.5 仅注释差异）；`style` 变化仍被观察者覆盖；`data-ds-dark-theme` 不在观察列表是 rc.5 起就存在的弱路径 |
| `systemPrompt.section` | 静态核对通过 | `index.js:3123-3128` 传 `{name, order, interpolate:false, text}` | `dsh-system-prompt/src/index.ts:66-82` `PromptSection` 字段同形；`section(section: PromptSection): () => void` 在 `:581` 仍在；区分「静态」与「真实回合注入未测」 |
| `tools/pre-execute` / `tools/post-execute` | 静态核对通过 | `index.js:3272` `(exec, next)`；`index.js:3305` `(exec, result, next)`；读 `exec.name`、`exec.arguments`、`exec.agent` → session id 列表（`index.js:159-169`）与 `exec.agent.session.header`（`index.js:94-97`） | `dsh-tools/src/events.ts:18,41` 声明签名与返回值类型不变（rc.5 移到 `events.ts` 但内容一致）；`contracts.ts:252-296,321+` `ToolExecutionInput`/`ToolExecution` 仍保留 `name/arguments/agent?`；`dsh-agent/src/index.ts:544` `AgentRegistry.get(id)`、`runtime-types.ts:230` `readonly session` 在 |
| `subagent/start` / `subagent/end` | 静态核对通过 | `index.js:1483-1600` 读取 `info.id/parentSessionId/runId/provider/stopReason` | `dsh-subagent/src/types.ts` `SubagentRunInfo{runId,provider,parentSessionId,id,local}` 与 `SubagentRunEndInfo{stopReason,lastAssistantMessage?}` 字段未变；`manager.ts:1142,1334` 仍在该时机 emit；“空闲=queue / 运行中=steer”探针 OK |
| `session/disposed`、`session/event` | 静态核对通过 | `index.js:3296,3314`；`onSessionEvent` 只关心 `team/mode` 与 `team/member`（`index.js:1767-1800`） | `dsh-session/src/index.ts:61,75` 两个事件仍在；`retired-events.ts` 只含旧 `tool-workflow/*`，不涉及本插件；`team/mode`、`team/member` 在 rc.1 `dsh-agent-team/src` 仍存在（与 rc.5 同文件同引用） |
| `agentTeams.isEnabled` + `agents.get` | 静态核对通过 | `index.js:816-851,900-911` 只读 `service.isEnabled(agent)`，根 agent 来自 `ctx.get('agents').get(sessionId)` | `dsh-agent-team/src/index.ts` `isEnabled(caller: Agent): boolean` 仍在；`dsh-agent/src/index.ts:544` `get(id)` 仍在；rc.1 团队新功能（`defaultEnabled` 改为 volatile、新会话默认值）属宿主行为，不破坏只读调用 |
| `workspaceRegistry.archiveSession` | 静态核对通过 | `index.js:1198-1211` 调 `service.archiveSession(childId, { stopActivity })` | `dsh-workspace/src/index.ts:201-212` `ArchiveSessionOptions{stopActivity?:boolean}`；`:589` 同签名同语义（stopActivity=true 时先写归档再请求停活跃）；workspace 其他大改（环境/目录模型）未触及本插件 |
| `commands.register` | 静态核对通过 | `index.js:3245-3250` 注册 `{name:'leader', description, input:{hint}, handler}` | `dsh-commands/src` 与 rc.5 源码逐字节一致 |
| `webServer.register` | 静态核对通过 | `index.js:3233` 注册 `api.route = { kind:'prefix', path:'/dsh-leader/api', handler }`（`lib/http-api.js:758-759`） | `dsh-host-webserver/src/index.ts:109-145,515` `WebRoute` 形状不变；运行时 200/400/404 已证 |
| `llm`（effort-catalog） | 静态核对通过 | `lib/effort-catalog.js:146-199` 调 `listProviders()`、`await listModels(providerId)`、`await resolveModelInfo(providerId, modelId)`，读 `info.reasoning.efforts[].id` / `reasoning.defaultEffort` | `dsh-llm/src/index.ts:473,708,763` 三个方法均在；`src/types.ts:379,436,441,470` `LlmModelInfo.reasoning?.{efforts,defaultEffort}` 形状一致。真实数据在当前临时 profile 无 provider 模型，故仅静态+空列表返回 |
| `subagentModelSelection` 服务 | 静态核对通过 | `lib/models-source.js`：`current()` 不存在时走 `allowedRoutes()`/`defaultRoute()`；插件已处理 `allowedRoutes()` 返回 `undefined`（关闭）或抛错（启用但空列表） | `dsh-tool-subagent/src/model-selection-settings.ts:52,67` 只有 `allowedRoutes()`/`defaultRoute()`；rc.1 新增 `defaultModel` 配置字段，不影响既有读取。隔离宿主 `/models` 实测 `source:"host-service"` |
| `connection.requestRejection` | 不适用（历史可选） | `index.js:3213-3218` 带 guard，不存在即跳过 | 探针/行为与本插件 fail-open 设计一致；0.4.0-rc.1 未把它当防线 |

## 6. 证据边界与未验证项

已获得证据的范围：

- **声明与门控**：原 `package.json` 在真实宿主评估器下的判定（COMPATIBLE）；semver 默认/预发布双列实测。
- **服务端装载**：隔离 `DSH_HOME` 下原声明被 0.4.0-rc.1 组装进 profile，且临时 web 宿主启动后插件 HTTP API 真实返回。
- **静态接口**：上表所列宿主源码级核对（npm rc.1 源码/产物）。

**未验证（不得表述为已验证）**：

- 0.4.0-rc.1 **桌面 Electron 壳**实装（本机无该安装器；隔离运行是 npm CLI + Node 24.15，与桌面运行时有差别）。
- 0.4.0-rc.1 上的**客户端 UI 界面**：星标按钮在输入栏的实际渲染与布局、`conversation.input.left` 插槽实时挂载、设置页四张卡与四主题卡渲染、`plugins.detail.section` 在 rc.1 重做后的插件页面中的视觉位置。
- 交互与行为：星标点击切换、全屏过场动画、四种触发音效、团队提示气泡、主题更新提示、`openSettings/openSubagent` 真实导航跳转、地区语言切换。
- 服务端数据链路：`PATCH/POST/DELETE /config`、`/protocol` 写保护、`/leader` 命令调用、配置落盘与回退、真实回合中 `systemPrompt.section` 合同注入、`tools/pre-execute/post-execute` 派活门禁与自我执行拦截的端到端调用、`subagent/start|end` 自动归档与 `workspaceRegistry.archiveSession` 的实际归档写入、`team/mode` 缓存随真实会话事件更新。
- 未来版本：0.4.0-rc.2、0.4.0 正式版、0.5.x 均未验证（0.4.0 会因 `<0.4.0` 被现行声明拒绝；不得把「rc.1 兼容」外推到正式版）。
- 宿主自带指南：`v0.4.0-alpha.3` 之后到 rc.1 没有公开指南条目；不能证明未被指南覆盖的隐式行为变化完全不存在，故需要真机冒烟。

## 7. 最小修复建议与冒烟清单

### 7.1 最小修复

1. **0.4.0-rc.1 当前可用，不需要为它改代码。** 不建议仅为 rc.1 发兼容 patch；若 Boss 只是要在 rc.1 上试用，现有 0.7.0 在宿主评估下会被放行。
2. **发下一次补丁/正式兼容版本时改 `package.json:49` 的 `engines.dsh`**（本次审计未改动真实工程）：
   - 推荐追加一条 0.4 线，例如 `|| >=0.4.0-rc.1 <0.5.0`（整段变为 `>=0.2.2-rc.5 <0.3.0 || >=0.2.3-0 <0.2.4-0 || >=0.3.0-rc.1 <0.4.0 || >=0.4.0-rc.1 <0.5.0`）。
   - 若想避免 `<0.5.0` 在宿主 `includePrerelease` 下连带放行 0.5.0 预发布，可改用 `>=0.4.0-rc.1 <0.4.1-0`（该写法同样应先用宿主所用 node-semver 实测后再定；本机 rc.1 依赖树里 semver 为 7.8.6）。
   - 修改后必须重跑：默认可放行 0.4.0-rc.1/0.4.0、拒绝 0.4.1-rc.1 与 0.5.0-rc.1；`compat-check --dsh <rc1-tree>` 仍 PASS；`--dump-config` 仍产出 `# == dsh-leader` 条目；再在真实 0.4.0-rc.1 桌面宿主上做冒烟。
   - 按项目文档纪律，改默认值/门控才需要同步 README/市场/CHANGELOG；仅放宽 engines 也建议在下次发版时随双语 CHANGELOG 说明「支持宿主 0.4.0-rc.1」，发版仍需 Boss 明确授权。
3. **可选（低优先级，非阻塞）**：`pluginNavigation.openItem("subagent")` 在 rc.5 与 rc.1 的公开服务上均存在，而当前 `client.js` 的 openSubagent 走的是 `main` 槽内部 store 耦合（有 try/catch 退化到 openList）。rc.1 的 `main` 槽 `key:'plugins'` + `store.create()` + `actions.setTab/setView` 形状已核对仍在；可在以后顺手迁到公开 `openItem`/`openBundle`，减少对宿主内部 store 的依赖。此项不构成 rc.1 适配缺口。

### 7.2 真实 0.4.0-rc.1 桌面冒烟清单（尚未执行）

1. 在一次性测试 `DSH_HOME`/测试 profile（或 Boss 批准后的桌面环境）以 `link:` 方式装 0.7.0（或放宽 engines 后的版本），启动 0.4.0-rc.1 桌面宿主；启动日志无 `skipping profile bundle "dsh-leader"` 与 `incompatible`。
2. 打开插件详情页：页面出现插件自己的四张卡（guide / gate / archive / toggle），四主题卡可见可选，样式令牌正常（明/暗两套）。
3. 在会话输入栏确认星标按钮出现；点击 ON/OFF 观察切换、过场、音效、`data-dsh-leader-toggle-state` 变化；`PATCH /config` 后刷新页面状态保持，`DELETE`/reset 可回退。
4. 触发一次真实回合：确认根会话 system prompt 注入合同（`dsh-leader:protocol` section 生效），子代理/嵌套会话不注入。
5. 开启 Leader 后真实派发子代理（带/不带 `[ROUTE]` 头各一次）：验证 `tools/pre-execute` 审计/拒绝、`subagent/start|end` 记账、`/leader status` 数字；确认 `tools/post-execute` 与团队模式提醒路径无报错。
6. 验证自动归档：子代理结束后调用 `workspaceRegistry.archiveSession` 成功；`/leader reset` 与配置写路由在宿主鉴权下的 401/200 行为符合预期。
7. 观察浏览器控制台与宿主日志/`$DSH_HOME/dsh-leader/audit.jsonl` 无新增 `degraded` 或未捕获异常。

## 8. 证据文件清单（临时审计目录 `.tmp/compat-audit/`，未提交）

- `install-rc1.log`、`install-rc5.log`：npm 安装日志
- `compat-check-rc1.txt`：项目预检完整输出
- `semver-matrix.mjs`、`semver-matrix-output.txt`：semver 双列 + 宿主评估器输出
- `dump-original-rc1.txt`、`dump-default-rc1.txt`：隔离 profile 的 dump 输出
- `boot-rc1-with-leader.log`：隔离 web 宿主启动日志（含一次性 token，勿外传）
- `rc5-app-boot-index.js`：本机 0.3.0-rc.5 asar 中 app-boot 解包副本
- `diff-src.json`、`diff-summary.txt`、`diff-files.txt`、`diffs/`：rc.5→rc.1 源码对比底稿
- `css-vars-rc1.txt`、`check-css-vars.mjs`、`find-accent-token.mjs`、`find-team-events.mjs`：CSS 变量与事件存在性扫描
- `rc1-tree/`、`rc5-tree/`、`home-rc1/`：临时安装树与隔离 profile（测试后可删）

## 9. 0.7.1 适配落地与复核（2026-12-27 晚）

### 9.1 为什么仍要做适配

§1–§8 证明 **0.4.0-rc.1 不改业务代码就能加载并跑通服务端 API**；但有两件事值得随 0.7.1 一起做：

1. **声明陈旧会挡住 0.4.0 正式版。** 旧 `engines.dsh` 上界是 `<0.4.0`，仅靠宿主 `includePrerelease: true` 才放行 rc 线；0.4.0 正式版会被拒绝。按 §3 的矩阵补显式 0.4 分支即可，不是业务层破坏。
2. **客户端跳转收敛到公开接口。** 0.4.0-rc.1 的 `pluginNavigation` 已提供 `openItem(id)` / `openBundle(name)`；引导卡去官方子智能体设置页原先走插件页 `main` 槽内部 store（脆弱的内部耦合）。改为优先 `openItem("subagent")`（0.4 实现：`openList()` 后 `setView({kind:'item', id})`；官方子代理设置仍注册为 `plugins.item` id `subagent`），内部导航仅作旧宿主回退。

### 9.2 改动清单（发版提交 `438e5a3`，基于 `b467f4d`；已随 0.7.1 发布）

| 文件 | 改动 |
| --- | --- |
| `package.json` | 版本 `0.7.0` → `0.7.1`；`engines.dsh` 改为 `>=0.2.2-rc.5 <0.3.0 \|\| >=0.2.3-0 <0.2.4-0 \|\| >=0.3.0-rc.1 <0.4.0-0 \|\| >=0.4.0-rc.1 <0.5.0-0`；`readme` 字段按新 `README.md` 重钉（逐字一致）。 |
| `client.js` | 引导卡 `openSubagent`：优先 `pluginNavigation.openItem("subagent")` → 内部 store 回退 → `openList()`。更新提示 `openSettings`：优先 `openBundle("dsh-leader")` → 同一内部回退 → `openList()`。内部回退抽成 `navigateInternally(view)`，每次点击重新读 `ctx.pluginNavigation`；`openSettings` 不再依赖 `openList` 预检（只剩 `openItem` 的宿主也能显示引导按钮）。 |
| `test/client-render.test.mjs` | 新增 3 个用例：`openItem` 优先且不触碰内部 store；仅有 `openItem` 的宿主也显示并直达；`openItem` 抛错时依次回退内部导航、`openList()`。 |
| `README.md` / `README.zh.md` | Host compatibility 段：新范围、0.4.0-rc.1 实测结果、公开导航说明。 |
| `CHANGELOG.md` / `CHANGELOG.zh.md` | 新增 0.7.1 段（双语一一对应）。 |
| `docs/market-entry.yml` | `description.en` / `description.zh` 的宿主兼容句同步为 0.4.0-rc.1 + 新范围（其余文案不动）。 |

不改 `index.js` 或 `lib/` 服务端逻辑：复核未发现 0.4.0-rc.1 破坏性接口变化。

### 9.3 晚间复核（2026-12-27 20:45–21:00 +08，fresh）

- **npm 现状（核验时点 21:00 前；发布后见 §9.5）**：`@deepseek-ai/dsh` dist-tags `latest=0.3.0-rc.5`、`next=0.4.0-rc.1`、`alpha=0.4.0-alpha.3`；0.4 线只发布了 `0.4.0-alpha.1..3` 与 `0.4.0-rc.1`（rc.1 发布于 2026-12-26T16:31:22Z）。核验时 `dsh-leader` 的 npm `latest` 还是 `0.7.0`。
- **语义范围实测**（`rc1-tree` 内 semver 7.8.6；脚本 `.tmp/compat-audit/engines-probe-0.7.1.mjs`，0 mismatches）：默认 / `includePrerelease` 两列——`0.4.0-alpha.3` false/false；`0.3.0-rc.5` true/true；`0.4.0-rc.1..rc.6`（后几个仅假设版本）true/true；`0.4.0`、`0.4.1`、`0.4.9` true/true；`0.4.1-rc.1` 默认 false、宿主 true；`0.5.0-0`、`0.5.0-rc.1`、`0.5.0` false/false。宿主 `evaluatePluginCompatibility`：`0.4.0-rc.1` / `rc.5`(假设) / `0.4.0` / `0.4.9` → COMPATIBLE；`0.4.0-alpha.3`、`0.5.0-rc.1` → REJECTED。说明：rc.2 之后的版本号只证明范围语义，不代表已发布或已核验。
- **测试**：`node --test test/*.test.mjs` → **444/444 pass，0 fail**。
- **静态预检**：`node scripts/compat-check.mjs --dsh .tmp/compat-audit/rc1-tree`（`@deepseek-ai/dsh 0.4.0-rc.1`，391 个 `@deepseek-ai` 包）→ **PASS：18 OK + 1 NOTE**（NOTE 仍是对 Agent 模型 `current()` 的误报，见 §2）。
- **隔离宿主实跑 0.7.1**：`home-rc1/profiles/compat/node_modules/dsh-leader` 的 `package.json` / `client.js` / `index.js` SHA256 与工作树一致；以 `DSH_HOME=.tmp/compat-audit/home-rc1` 启动 `rc1-tree` 的 CLI（`--profile compat --no-open --port 0`）→ `/?token=...` 200（1 个 cookie）；`GET /dsh-leader/api/state` **200** JSON（`pluginVersion:"0.7.1"`, `enabled:false`, `selfMode:true`, `lines:1`, `order:8000`, `routeGate:"audit"`, `routeModelCheck:"audit"`, `selfExecCheck:"enforce"`, `archiveOnComplete:true`）；`GET /dsh-leader/api/models` **200**（`source:"host-service"`, `enabled:false`, `selectionDisabled:true`, `effortSource:"host-llm"`）；未知插件子路径 404；无 cookie 的 state 401（宿主 web 鉴权）。临时宿主进程（本脚本自起，非桌面宿主）已终止并确认不再存活。日志 `.tmp/compat-audit/boot-0.7.1-fresh.out.log` 含一次性 token，勿外传。
- **真实桌面宿主（0.4.0-rc.1）装载证据**：`D:\DeepSeek Harness\DeepSeek Harness.exe` FileVersion = `0.4.0-rc.1`（mtime 2026-12-27 00:14:34）；`~/.dsh/profiles/desktop/package.json` 的 `dependencies["dsh-leader"] = "link:G:/dsh-leader"`，`dsh.profile.bundles` 含 `dsh-leader`；当前会话所在宿主 `GET /dsh-leader/api/state`（无 cookie）→ **401**（插件路由已注册、被宿主鉴权挡住）；`~/.dsh/dsh-leader/config.json` 中 `themeNoticeVersion:"0.7.1"`、`starTheme:"advent"`（更新 `2026-12-27T10:55:52Z`），说明 0.7.1 客户端半在真实桌面宿主里至少已挂载到能回写已读版本；`runs.json` 20:31 仍有新记录（含 `mnemon-run-v1-*` 子代理运行条目）。`audit.jsonl` 在 20:46 宿主重启瞬间新增 5 条 `degraded`（`http-api: webServer 服务不可用，宿主 HTTP API 已跳过`），属 §已知的多上下文挂载/重启竞态噪声；重启稳定后路由 401、运行时继续写入，未见其他新错误。
- **清理**：本报告与复核只写工作树和 `.tmp/compat-audit/`；未改动已安装宿主或已恢复的真实 `~/.dsh` 配置（仅读取与请求本机回环端口）。

### 9.4 结论与仍待验证

- **对 0.4.0-rc.1：核心服务端不需要适配，已实测可用；0.7.1 的适配是「声明补齐 + 客户端改用公开导航」的小版本，不是救火修补。** 经 Boss 明确授权「全部端都 push」后已全端发布，记录见 §9.5。
- **仍未验证（不得表述为已验证）**：真实 0.4.0-rc.1 桌面上的交互式 UI 目检与点击（星标开关切换、四主题过场与音效、团队气泡、设置页四卡、`openItem("subagent")` / `openBundle` 实际跳转）、根会话真实回合的合同注入、`tools/pre-execute|post-execute` 派活/自执行门禁端到端、`subagent/start|end` 自动归档实写、`/leader` 命令、写路由 200/401/422 行为；0.4.0 正式版及 rc.2 之后版本尚未发布，未活测。7.2 的桌面冒烟清单仍然适用。
- **历史残留**：`.tmp/compat-audit/`、`.release-tmp/wt-0.7.1`（发版用 detached worktree）、`.release-tmp/dsh-leader-0.7.1.tgz` 与 `.release-tmp/verify-npm-071` 等可在收尾后清理；`docs/HOST-COMPAT-0.4.0-RC1.md` 已随 0.7.1 提交入库。工作树里原有的截图改动与其他未跟踪旧稿仍不属于本次发布。

### 9.5 0.7.1 全端发布记录（2026-12-27 21:00–21:07 +08）

Boss 最终明确授权「我要的是全部的端都push」，按完整发版链补齐并逐端验真：

| 端 | 结果 | 证据 |
| --- | --- | --- |
| 主仓 main | 已推 | 发版提交 `438e5a3`（10 个文件：适配代码/测试、双语 README/CHANGELOG、`docs/market-entry.yml`、`package.json`、`docs/HOST-COMPAT-0.4.0-RC1.md`、`.context/CONTEXT.md`）；后续文档状态更新为独立 docs 提交 |
| Git tag | 已推 | annotated tag `v0.7.1`（tag 对象 `b72d6b5a…` → commit `438e5a3…`），`git ls-remote origin 'refs/tags/v0.7.1*'` 两行均核对 |
| npm | 已发布并验真 | 从 tag `v0.7.1` 建独立 detached worktree `.release-tmp/wt-0.7.1`，复跑 `npm test` 444/444；`npm pack` 得 `dsh-leader-0.7.1.tgz`（772,244 B，29 个文件，`shasum d15cc5c9f920d1c45b5ba9a07c3309dc2a7c3556`，SHA-256 `3487C4AC367E3F590EBC5B92D39D38553BEBE70E3D57DB9D49F0A87F3D0C5FCC`）；`npm publish --registry=https://registry.npmjs.org` 成功（回执「being processed」）；轮询到官方源 `latest=0.7.1`、packument 含 0.7.1、tarball 200；下载 registry tarball 的 SHA-256 与本地包完全一致，包内 `package.json` version=0.7.1、`engines.dsh` 含 `>=0.4.0-rc.1 <0.5.0-0`；packument 未记 `gitHead`（与 0.7.0 时相同） |
| GitHub Release | 已创建并验真 | `gh release create v0.7.1 … --verify-tag`；标题 `dsh-leader 0.7.1 - DeepSeek Harness 0.4.0-rc.1 compatibility`，非 draft/非 prerelease，2026-12-27T13:04:15Z 发布；附件 `dsh-leader-0.7.1.tgz` 772,244 B，API 报告 digest sha256 `3487c4ac…`；`gh release download v0.7.1` 实际下载并算 SHA-256 与本地一致 |
| 插件市场 PR | 已提交，待上游合并 | `awesome-dsh-plugin/awesome-dsh-plugin` PR **#27194**：分支 `feigo313:update-feigo313-dsh-leader-0.7.1`（fork commit `926e2050a`，基于 upstream/main `24352479c`），仅改 `data/plugins/feigo313__dsh-leader.yml`（+2/-2）；文件 blob `ba9f3ee9f1dd138c5755648eb08560df3d2e7331` 与 dsh-leader `438e5a3:docs/market-entry.yml` 完全一致；PR 非 draft，CI `check`（PR check）创建时排队中；上游合并前条目仍是 0.7.0 旧文案。`G:\awesome-dsh-plugin` 的无关未跟踪文件 `=0.2.2-rc.1` 未触碰 |

结论：截至 2026-12-27 21:07 +08，**仓库 main、tag、npm、GitHub Release 四端已完成并验真；市场条目 PR #27194 已提，等上游合并即三端（仓库/npm/市场）全部闭环。** 未做且仍需另行的：真实 0.4.0-rc.1 桌面交互式 UI 与真实回合端到端冒烟（§7.2 清单）；0.4.0 正式版与 rc.2+ 未发布未验证。
