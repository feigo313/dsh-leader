> **已作废 / OBSOLETE (2026-11-28):** This is a historical verification record describing the removed concurrency slider / soft cap / dispatch gate / default-model takeover. Do not implement from it. 本文为历史验证记录，描述的是被删除的并发滑杆 / 软限额 / 派活门禁 / 默认模型接管实现，勿据此实现。

# VERIFY — 原型可行性核实（只读）

2026-11-28 · 范围：宿主 app.asar（dsh/）+ G:\dsh-leader + 原型 HTML。未改宿主/插件，未 commit。

## errors

- E1｜W2「删五键回出厂」当前无法实现：runtime-config 只有 get/patch/reset（`lib/runtime-config.js:14-15`）；patch 把合法键 merge 进已有补丁层（`:337-355`，`:342` `writeLayer(mergeLayers(readLayer(), out))`），没有按键删除；reset 删整个补丁文件（`:357`）；HTTP 只有 `PATCH /config`（`lib/http-api.js:390-399,491`）。Standard 档五键恰好等于出厂值（`lib/config.js:8-35`），只能写回等值、不能删 → 覆盖层仍在、`overridden()` 仍 true（`:325`），日后改默认也不会继承。最小实现：新增 `unset(keys)`（读层→删键→空则删文件否则 writeLayer）+ `DELETE /config`（body {keys}，复用 readJson 与 KNOWN_KEYS 白名单），约 30-40 行 + 测试。**不能**用 `PATCH null`：dispatchModel/dispatchEffort 的 null 已是「跟随主模型」合法值（`lib/runtime-config.js:132-148`、`lib/config.js:24-25`），语义冲突。
- E2｜原型成本倍率 0.28×…2.55× 无数据源：宿主 ModelCatalogModel 只有 id/name/description/reasoning/badge（`dsh-api-session-controller/src/types.ts:111-117`、`src/catalog.ts:42-48`），插件 /models 来自官方 allow-list（`lib/models-source.js:4-12`），均无价格字段。直接渲染=编造，违反原型自注「nothing is hard-coded」（原型:200）。

## warnings

- W1｜per-model efforts 宿主可读、链路未接通：插件 /models 不携带档位；client.js 仍硬编码 `DISPATCH_EFFORTS`（`client.js:94`）。原型「按所选模型声明动态渲染、未声明隐藏等级行」（原型:200）需先扩 /models 再改客户端。
- W2｜上限跟随：插件启动+首次门禁各探一次后永久缓存（`index.js:545-568`），提示仍说改宿主设置要重启（`index.js:1887`）。但 `settings.describe()` 每次实时重算（`dsh-settings/lib/index.js:413-452`，`applies:"live"`:446），宿主自身每次新建/冷恢复都读实时上限（`dsh-subagent/lib/index.js:1843,2991`）→ 跟随可行。代价：describe 同步、无 I/O、随活跃插件条目线性（每项 schema.toJSON+JSON.stringify，:415-436）；dispatch 是低频门禁，每次读可接受；TTL 5s 更稳（避免设置页连续保存时反复序列化）。
- W3｜原型砍掉只读状态卡（现含合同来源/行数、selfExec、route gates、active、audit、version，`client.js:478-490`）。若照搬，插件详情页也会出现写控件，破坏现有「详情页只读」承诺（`client.js:552` embedded 时 dispatchCard=null；`client.js:79,504` 文案承诺只读）。
- W4｜交互/样式不能直接搬：client.js 明示「无 JSX/无 import/纯内联样式」（`client.js:8`），全局 CSS 只有按 data 属性限定的网格媒体查询（`client.js:590-604`）。原型依赖 `:hover`/`:focus-visible`/`:has(input:checked)`/`input:checked ~ .track`（原型:53-118），内联样式无法表达；需扩一个带前缀的 <style>（沿用 GRID_CSS 注入）或用 React state 驱动（hover/focus 仍会退化）。
- W5｜深色主题冲突：原型三处硬编码 `background:#fff`（原型:35,56,88,103），且 `:root` 变量名（--text/--panel/--border，原型:12-27）与 client.js 使用的宿主 token `--dsw-alias-*`+`fallback`（`client.js:150-160`）不是一套，落进宿主不会自动取值。
- W6｜整页外壳冲突：原型有 h1 + 880px wrap + PROTOTYPE 角标（原型:36,139,144），宿主设置页已有 section 外壳与标题；client.js 无 h1、width:100%（`client.js:203`）。
- W7｜自定义下拉 absolute+z-index:30（原型:56），宿主容器若有 overflow 裁剪会被切，未在真实设置页验证。
- W8｜原型中英逐处混排（原型:144-200），与现有 locale 单选策略（`client.js:34,82-89`）冲突，落地需拆两套词条。

## evidence

- 模型档位字段确实存在于宿主：`dsh-llm/lib/typert.host.js:456` LlmReasoningEffortInfo{id,name,description?}；`:444` LlmModelReasoningInfo{efforts[],defaultEffort?}；`:243` resolveModelInfo(provider,model,signal?)。
- 读取路径：宿主 cordis 服务 `ctx.llm`（`dsh-llm/README.md:59`；`dsh-api-session-controller/src/catalog.ts:24-40` 用 listProviders/listModels/resolveModelInfo 组装目录）。`modelCatalog` 不是 cordis 服务，是 session-controller 的浏览器 remote（`dsh-api-session-controller/lib/index.js:3544` Remote("modelCatalog")、`:4048` 方法）；`agentDefaultModel` 只给当前选择（catalog.ts:22）；`settings` 给实时表单；`subagents` 服务存在（`dsh-subagent/lib/index.js:2976`）但不暴露上限读取，读上限走 settings.describe。
- 读取形状：`await ctx.llm.resolveModelInfo(provider, model)` → `{ reasoning?: { efforts: [{id,name,description?}], defaultEffort? } }`；浏览器投影同形（`catalog.ts:30-41`）。插件 host 半只需 `ctx.get('llm')`（当前 inject 仅 systemPrompt，`index.js:56`），无需新依赖。
- Standard=出厂：routeGate audit、routeModelCheck audit、selfExecCheck enforce、selfExecReadRun enforce、dispatchCapMode enforce（`lib/config.js:8-35`），与原型五键映射（原型:203-230）一致。
- 删除缺失与合并点：`lib/runtime-config.js:342`、`:357`、`:325`；`lib/http-api.js:491`。
- 上限缓存：`index.js:95-120`（readHostSubagentCap）、`:545-568`（最多探两次）、`:2557`（dispatchCapInfo）。
- 原型三卡：:150 Subagent Model、:203 Governance Strength、:232 Archive；倍率示意 :173-184；每模型档位说明 :200。
- 现有卡：状态卡 4 组（`client.js:478-490`）+ 子代理模型卡（`client.js:552-568`）；插件详情=同页嵌制且隐藏写卡（`client.js:552`）。

## blocked_transitions

- Standard 档「删五键回出厂」：blocked（无删除语义）→ 先做 unset + DELETE。
- 原型的成本倍率行、每模型档位行：blocked（倍率无源；档位待 /models 扩展）。
- 原型 CSS/交互原样落地：blocked（内联样式纪律、深色主题、:has/hover）。
- 可落地：Loose/Strict 档（一次 PATCH 五键，`lib/runtime-config.js:337` 支持多键）、Archive 卡（archiveOnComplete/reuseWindowMinutes 均已在 config）、下拉分组/搜索、开关与分段控件（React state 驱动内联样式）。

## next_actions

1. W2 前置：实现 unset(keys) + DELETE /config，补 runtime-config/http-api 测试，断言删后 overridden()=false 且 config 回到 DEFAULT。
2. 扩 GET /models：host 侧对每个 allow-list 模型调 `ctx.get('llm').resolveModelInfo` 带出 efforts/defaultEffort；client 用声明集合替换/兜底 `DISPATCH_EFFORTS`，无声明时隐藏等级行。
3. 去掉上限永久缓存：改每次门禁读或 TTL 5s；同步改 `index.js:1887` 文案（不再说重启生效）。
4. 产品决策：状态卡保留（只读遥测）还是并入治理卡；插件详情页保持只读（embedded 时隐藏所有写控件）。
5. 样式：新增 `[data-dsh-leader-*]` 限定的样式表（沿用 GRID_CSS 注入），token 映射 `--dsw-alias-*`；删 #fff/h1/880px wrap；真机验证下拉不被裁剪。
6. 原型成本倍率删除或明确标注「示意」，不进入实现。
