# CLIENT-DIAG — client.js 加载诊断与设置页修复

> **OBSOLETE (2026-11-30)：** 本文记录 2026-11-27 的 `settings.section` 加载诊断，该注册已在 0.4.0 移除；设置面现只注册 `plugins.detail.section`，共四张卡。诊断方法与证据仍可参考，页面形态结论已不适用。

日期 2026-11-27。范围：G:/dsh-leader。宿主 PID 41588（00:04:22 启动，Web GUI :59945）。

## 1. 结论

- **client.js 已被宿主加载并执行**：页面里 factory → apply → settings.section inject → register → label 全部跑通（live probe，见 2.3）。不存在「没加载」。
- **settings.section 没有隐藏可见条件**：导航行 = ctx.slots.entries('settings.section') 全量投影，按 order 排序，无 category/flag/allowlist 过滤（见 §3）。原 order=40 使其排在可滚动导航末尾，属于「找不到」，不是「不显示」。
- **修复**：order 40→5、加自定义导航图标；同一卡片注册到 plugins.detail.section（插件页详情，见 §4）；补 selfExecCheck 下拉；全部文案 zh/en 跟随 DSH 语言（见 §5）。只改 client.js。
- **selfExecCheck 现在 PATCH 会 400**，原因不在 client：运行中的宿主进程加载的是旧版 host 半侧（进程 00:04:22 启动；lib/* 工作区改动 mtime 00:19–00:27 且未提交；HEAD d1099a3 无 selfExecCheck）。host 代码不热重载，重启宿主后生效（见 §6）。

## 2. 证据链

### 2.1 宿主 client 表：已 compose，bundle 可服务
- 插件以 link 安装：~/.dsh/profiles/desktop/package.json 里 "dsh-leader": "link:G:/dsh-leader"，且在 dsh.profile.bundles；宿主 API GET /dsh-leader/api/state → 200（enabled=true, lines=67, order=8000）。
- 按宿主算法 sha1("plugin-artifact" + mtimeMs/ctimeMs/size) 取 12 hex 算 rev（dsh-client-modules/src/index.ts:228-231），当时 client.js rev=6a5b5cb04f7c；GET http://127.0.0.1:59945/plugins/??dsh-leader/client.js&rev=6a5b5cb04f7c → 200, 27350B，内容=本地 client.js+sourceMappingURL（本地 27283B）。该路由 200 证明行在 client 表且已 compose（响应表只在 compose() 里由 table 生成，src/index.ts:821-877）。
- 注意：/plugins/<id>/client.js?rev= 是 chunk 路由；combo 路由是 /plugins/??<id>/client.js&rev=（src/index.ts:271-295）。

### 2.2 页面确实拉取过（重启后的页面）
- Electron userData %APPDATA%/@deepseek-ai/dsh-desktop/Code Cache/js 里有 _key dsh-app://app/plugins/??dsh-leader/client.js&rev=6a5b5cb04f7c；另有 00:04:36 的 application combo key，条目串含 dsh-leader/client.js（与 dsh-window-size、genui 等同批）。
- 即 __DSH_BOOT__ 图里有 dsh-leader，页面按 combo/单资源 URL 取过该 bundle。

### 2.3 运行页里的真实执行顺序（临时探针，已删除）
临时在 factory/apply/inject/register/label 写 localStorage["dsh-leader:probe2"]，Chromium LevelDB 落盘值（00:38:12）：
factory:1795711092057|apply:1795711092058|inject:1795711092058|registered:1795711092058|label:1795711092058|
→ 模块物化、apply、slot 注入、注册、nav label 解析全部成功。探针已从 client.js 删除（grep probe = 0）。
重写后的新版再测（probe3）：apply:1795711525491|label:1795711525491|，HMR 在文件写入后 1s 内生效。

## 3. settings.section 可见条件（源码）

- slot 声明：@deepseek-ai/dsh-client-ui-settings/src/client/contract/slots.ts:57 —— 'settings.section': { kind: 'list'; scope: 'root'; owner: SettingsSectionOwnerProps }；owner props 只有 close（:134-137）；options 只用 id/order/label（:46-56）。无 category/flag。
- 运行时声明：dsh-client-ui-settings-general/src/client/index.ts:232-247 —— 在 ctx.slots.inject('sidebar.settings', ...) 内 register，children 含 settings.section 与 settings.section.icon；唯一门是 ctx.remoteAccess.whenAccess('settings/describe', ...)（:208）。该门失败时整个 Settings 壳（含齿轮入口）都不存在；Boss 有 Settings，故此门已过。
- 导航投影：同文件 :161-186 —— rows = ctx.slots.entries('settings.section').map(e => ({ id: e.options.id, order: e.options.order, label: resolveSlotLabel(e.options.label) })).sort((a,b)=>a.order-b.order)。无过滤。
- 渲染：settings-general/src/client/SettingsRoot.tsx:79-99 对 rows 全量渲染导航按钮（label 在 :96）；内容区 :108-110 用 { only: active } 渲染当前项。
- 结论：注册成功即出现在设置左侧导航；order 决定位置。唯一「看不到」的现实原因是位置（原 40，排在 general/account/plugins/window-size 之后、可滚动列表底部）或去插件页找。已改 order=5 + 自定义图标（settings.section.icon，用法见 ui-settings/README.zh.md:47）。

## 4. 插件详情页（plugins.detail.section）可行

- 契约：@deepseek-ai/dsh-client-ui-plugin-manager/src/client/slot-contract.ts:179-185 —— plugins.detail.section 是 root list slot，owner props { subject }；subject 三态 bundle/row/item（:61-71）；条目对不适用的 subject 自行返回 null（:68-70）。
- 渲染点：PluginManagerPage.tsx:667（bundle 页）、:712（row 页）、:838（official item 页），renderSlot('plugins.detail.section', { subject }) 不带 only → 每个条目在每个详情页都会被调用，自行 gate。
- 不强制 configForms：plugins.bundle.config / plugins.row.config 是 keyed slot、按 bundle 或 <pkg>#<row> 键控、面向表单（:154-167）；plugins.detail.section 是自由卡片位（draws its own section chrome）。
- 已实现：register plugins.detail.section（id/order），组件判 subject.pkg.name==='dsh-leader' / row.moduleName==='dsh-leader' / item.id==='dsh-leader'，否则 null；命中时内嵌完整设置卡（不重复写控件）。

## 5. 客户端读宿主语言（locale）接口事实

- 服务名 locale：declare module '@deepseek-ai/cordis' { interface Context { locale: LocaleRuntime } }（dsh-client-locale/src/client/index.ts:84-87）。插件侧 inject: ['locale']。
- 快照：ctx.locale.getSnapshot() → LocaleSnapshot { active, locales, revision }（类型 :74-82，方法 :224-231）。active 即 DSH 主页「设置→常规→语言」选中的语言（写 Host locale.preference，README.zh.md:12/34）。
- 订阅：ctx.locale.subscribe(fn)（:233-241，locale 切换或字典注册都通知，返回退订）；事件 ctx.locale.on('locale/change', snapshot)（:88-98）。
- 翻译：ctx.locale.bind(ns) → t(key)（:459-462）；ctx.locale.register(ns, { zh, en, ... }) 要求 zh+en 齐全（README:40）；resolveText(LocalizedText) 用于插件元数据（:215）。
- 内置语言：zh/en/ja/es/fr/de/ru/pt（README:12）。本插件策略：active 以 zh 开头→中文，否则英文；subscribe 驱动重渲染，nav label thunk 每次读当前 active。

## 6. selfExecCheck 的 PATCH 实测（重要）

对运行中的宿主实测：
  PATCH /dsh-leader/api/config  {"selfExecCheck":"audit"}
  HTTP 400  {"ok":false, ... "errors":["未知配置项「selfExecCheck」"]}
  GET /dsh-leader/api/state → 无 selfExecCheck 键（routeGate/routeModelCheck 均在）
原因：宿主 PID 41588 启动于 00:04:22，而工作区 lib/config.js(00:19:38)、lib/runtime-config.js(00:19:38)、lib/http-api.js(00:22:22) 是之后改的，且 git status 显示 M lib/*、?? lib/self-exec.js 未提交；git show HEAD:lib/config.js 无 selfExecCheck。host 半侧不热重载，故运行态仍是旧代码。
同一路由对运行中宿主已知字段是通的，证明 PATCH 通路/字段名没问题：PATCH {"routeGate":"audit"} → HTTP 200 {"ok":true, "config":{...,"routeGate":"audit"}, "errors":[]}。
当前工作区代码本身支持 selfExecCheck：lib/runtime-config.js:99 case 'selfExecCheck'；lib/http-api.js:254 输出该字段；node --test test/self-exec.test.mjs 16/16 通过（含 GET /state 暴露 selfExecCheck）。宿主重启后 PATCH 即通；在那之前 client 把该下拉置灰并提示「宿主未加载，重启后生效」，不装作可写。

## 7. 改动与验证

- 只改 client.js（package.json 未动）：settings.section order 5 + settings.section.icon；plugins.detail.section 卡片；selfExecCheck 下拉（off/audit/enforce，PATCH /config，字段名与 lib/config.js 的 selfExecCheck 一致）；状态行新增「自身执行核对」；所有 UI 文案收进同文件 MESSAGES（zh/en），ctx.locale 自适应；新增「插件详情」按钮（ctx.get('pluginNavigation').openBundle('dsh-leader')，服务缺失时静默）。
- node --check client.js：SYNTAX_OK（约 42KB）；harness（fake React/Loader）验证 3 个 slot 注入、注册 id/order、3 个 select（含「自身执行核对」）、非目标 subject 返回 null；npm test 159/159 绿。
- 探针：两个临时 probe 区段已全部删除（grep probe|TEMP-DIAG = 0）。

## 8. 需要 Boss 做什么

1. 重启宿主/应用（加载当前 lib/* 的 selfExecCheck；client 侧 HMR 已验证会自动生效，但 host 代码不会）。
2. 重启后：设置左侧导航第 2 位「Leader 合同 / Leader Contract」（或 插件 → dsh-leader 详情页内嵌卡片）。
3. 若仍找不到，看设置导航是否需滚动；本页已不再依赖「滚到底」。

## 9. 仍不确定

- Boss 原始症状未直接观测（无 DevTools/CDP；Electron remote-debug 端口 9222 是废弃残留，连不上）。但 2.3 证明修复前注册链已成功，故「没出现」更可能是位置/入口问题，而非加载失败。
- 运行中宿主不接受 selfExecCheck 的确切原因是「进程早于未提交改动」；按约束不重启，未实测重启后 PATCH 成功。
- settings.section.icon 在运行页的实际绘制未截图验证（组件已注册；slot 契约见 ui-settings/README）。
