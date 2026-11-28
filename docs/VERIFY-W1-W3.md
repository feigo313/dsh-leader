> **已作废 / OBSOLETE (2026-11-28):** This is a historical verification record describing the removed concurrency slider / soft cap / dispatch gate / default-model takeover. Do not implement from it. 本文为历史验证记录，描述的是被删除的并发滑杆 / 软限额 / 派活门禁 / 默认模型接管实现，勿据此实现。

# VERIFY — W1（思考档位声明）/ W2（配置删键）/ W3（上限跟随）+ 插件并发限额

日期：2026-11-28。范围：宿主侧（`index.js`、`lib/*`、`protocol.*.md`、`README*.md`、`docs/*`、`test/*`）。
可行性结论见 [`docs/VERIFY-PROTOTYPE-FEASIBILITY.md`](VERIFY-PROTOTYPE-FEASIBILITY.md)（其 E1 / W1 / W2 对应本记录的 W1 / W2 / W3）；
本记录按该文档 `next_actions` 1–3 落地，并额外按 Boss 2026-11-28 的要求加了 `concurrencyLimit`。
**未** commit / push / publish / 重启；`client.js` 由另一 owner 并行修改，本记录不含客户端结论。

## 1. 宿主能力核实（结论先行）

| 问题 | 结论 | 证据 |
| --- | --- | --- |
| 宿主有没有「模型 → 可选思考档位」的声明？ | **有**，在 `llm` 服务里，不在 `modelCatalog` | `dsh-llm/lib/typert.host.js:468` `LlmResolvedModelInfo.reasoning?: LlmModelReasoningInfo`；`:444` `{ efforts: LlmReasoningEffortInfo[]; defaultEffort? }`；`:455-456` `{ id: ReasoningEffortId; name: string; description? }` |
| 插件够得着吗？ | **够得着**：`ctx.get('llm')`（cordis 服务名 `llm`），不需要新增 `inject` | `dsh-llm/src/index.ts:58-60` `declare module '@deepseek-ai/cordis' { llm: LlmRuntime }`；`:498` `listProviders()`；`:775` `async resolveModelInfo()` |
| `modelCatalog` 是什么？ | **API 层远程方法**，不是 cordis 服务 | `dsh-api-session-controller/lib/typert.host.js:2775` `@Remote('modelCatalog')`；`src/catalog.ts:20-46` 由 `ctx.llm` 现拼 `reasoning` |
| 宿主自己怎么读档位？ | 同一路径（可作为上游先例） | `dsh-tool-subagent/src/list-models.ts:58` `ctx.get('llm')`、`:92-97` `model.reasoning?.efforts` |
| 候选里的 `agent-default-model` / ACP 呢？ | 都不是档位声明源：`agent-default-model` 只保存当前选择（含 `reasoningEffort` 值），ACP 走同一份 `info.reasoning.efforts` 只是给 ACP 会话做校验 | `dsh-agent-default-model/lib/index.js:10,39-43`；`dsh-acp/lib/index.js:357` `info.reasoning.efforts.some(...)`、`:459` 渲染档位 |
| 「没有声明」长什么样？ | adapter **整个省略** `reasoning`（不是空数组） | `dsh-llm-pi-ai/src/adapter.ts:225` `if (!model.reasoning) return {}` |
| 宿主档位词表 | `off / minimal / low / medium / high / xhigh / max` | `@earendil-works/pi-ai/dist/models.js:679` `EXTENDED_THINKING_LEVELS` |
| 宿主上限设置是实时读吗？ | **是**，`describe()` 每次按 `entry.fiber.effectiveConfig` 重建；插件不该永久缓存 | `dsh-settings/src/index.ts:302-319`；`dsh-subagent/src/index.ts:197` `maxActiveSubagents ... .default(8).volatile()`；`manager.ts:165,718` 每次 reserve 都读 getter |
| 本机配置了哪些模型？ | `allowedModels: [dsh-opencode-go/deepseek-v4.1-flash]` | `~/.dsh/profiles/desktop/cordis.patch.yml:459-465`；provider 走 `dsh-llm-pi-ai`（同文件 :40-66） |

## 2. 实现（宿主侧）

### W1 档位声明
- 新模块 `lib/effort-catalog.js`：`listProviders → listModels → await resolveModelInfo`，把
  `reasoning.efforts[].id` / `defaultEffort` 收进 30s TTL 缓存；`lookup(provider, model)` 同步查，
  返回 `{ efforts, declared, defaultEffort, source }`，`source ∈ host-llm | unavailable | pending`。
  只写 model 时可反查，同名多 provider 不猜（`declared:false`）。单个模型解析失败按未声明、其余不受影响。
- `lib/models-source.js` 增加 `effortsFor` 注入点：每个模型多 `efforts: string[]` / `declared: boolean`
  （`defaultEffort` 仅在确有且落在列表内时给）。`GET /models` 顶层带 `effortSource` / `effortRefreshedAt`。
- `PATCH /config`：`dispatchEffort` 先过 `runtime-config` 的格式枚举，再过「目标模型声明」——
  目标模型 = 本次 `dispatchModel`（若有）否则当前值；越界返回 400，错误文案带「可选档位」，响应体另带
  `allowedEfforts: string[]`。
- `pre-execute`（`routeModelCheck` 非 off）：新增 `checkEffortDeclaration`——
  `[ROUTE]` effort > 实际 `reasoning_effort`，目标模型声明了档位就必须在声明内；
  audit 记 `effortDeclaration{model,effort,allowed,defaultEffort,source}`，enforce 拒绝且在理由里列可选档位。
  读不到声明 → 不检查、不猜（`declared:false`），并在后台踢一次刷新。
- 首次门禁前 `await ensureEffortCatalog()`（最多 1s），避免 enforce 因「还没读完」误拒。

### W2 配置删键
- `lib/runtime-config.js` 新增 `unset(keys)`：`KNOWN_KEYS` 白名单、全量校验通过才写、原子写（tmp+rename）、
  层删空则连文件一起删（`fileRemoved`）、成功后通知订阅者。
- `lib/http-api.js`：`DELETE /config`（body `{"keys":[…]}`）与 `POST /config/reset`（同实现，
  客户端兼容入口）→ 200 `{ok, config, errors, removed}`；未知键/缺 `keys`/空数组 → 400，且一个都不删。
- **未**采用 `patchNull`：`dispatchModel` / `dispatchEffort` 的 `null` 是「跟随主模型」的合法值
  （客户端与既有测试都依赖），删键必须走 unset。

### W3 上限跟随
- 去掉「启动 + 首次」两次探测与永久缓存：`probeHostCap()` 按 `HOST_CAP_TTL_MS = 5000` 重探，
  每次 `dispatchCapGate` / `/state` / `/leader status` 读都会命中或触发重探。
- 读不到 → 回退 `config.maxActiveSubagents`（默认 8，宿主默认值镜像），`capSource=config`；
  **只在「曾经读到过、现在读不到」时记一次** `degraded`（`where=dispatch-cap-host`），恢复后重置标记。
  从未读到过不算降级（可选服务缺失不是能力丢失，也避免启动噪声）。
- 拒绝理由不再写「重启插件生效」，改为指向宿主「设置 → 子代理 → 最大活跃子代理数」并说明 5 秒内跟随。

### 并发限额（Boss 2026-11-28）
- 新配置 `concurrencyLimit`（默认 `null`＝跟随宿主，取值 1–4096；`normalizeConfig` 与
  `runtime-config` 双重校验）。
- 生效值 `min(hostLimit, concurrencyLimit ?? hostLimit)`：`dispatchCapGate` / 容量计算 / `/leader status` 全用它；
  插件限额不能超过宿主容量。
- `/state` 新增 `concurrencyLimit`、`hostMaxActiveSubagents`、`hostCapSource`；
  `effectiveMaxActiveSubagents` 改为 clamp 后的生效值，`capSource` 仍标宿主值来源。
- 拒绝理由：`活跃子代理已达上限 N（插件限额 P / 宿主上限 H；来源：宿主设置|配置文件；本会话活跃 a/N）`。
- `audit.jsonl` 的 `dispatch-cap` 行补 `hostLimit` / `pluginLimit`。

## 3. 接口样例（loopback）

```bash
# 1. 模型目录：每个模型带宿主编译出来的档位声明
curl -s http://127.0.0.1:56079/dsh-leader/api/models | jq '.effortSource, .models'
# → "host-llm"
# → [{ "provider":"dsh-opencode-go", "model":"deepseek-v4.1-flash", "id":"dsh-opencode-go/deepseek-v4.1-flash",
#      "efforts":["low","high","max"], "declared":true }]
#   本机所配模型的档位可静态核实：pi-ai 目录里 deepseek-v4.1-flash 的
#   thinkingLevelMap = {off:null, minimal:null, low:"low", medium:null, high:"high", xhigh:null, max:"max"}，
#   按 getSupportedThinkingLevels() 的规则 → ["low","high","max"]（off/minimal/xhigh 被 null 排除）。
#   defaultEffort 只在 adapter 报默认档位时才出现；读不到一律 efforts: [] + declared: false。

# 2. 声明外的档位被拒，并给可选档位
curl -s -X PATCH http://127.0.0.1:56079/dsh-leader/api/config \
  -H 'content-type: application/json' \
  -d '{"dispatchModel":"dsh-opencode-go/deepseek-v4.1-flash","dispatchEffort":"medium"}'
# → 400 {"ok":false,"config":{...},"errors":["dispatchEffort: 目标模型 dsh-opencode-go/deepseek-v4.1-flash 只声明了 low / high / max，不接受「medium」；可选档位：low / high / max"],
#        "allowedEfforts":["low","high","max"]}

# 3. 声明内照常写入
curl -s -X PATCH http://127.0.0.1:56079/dsh-leader/api/config \
  -H 'content-type: application/json' \
  -d '{"dispatchEffort":"high"}' | jq '.ok, .config.dispatchEffort'

# 4. 删键回 cordis/出厂默认（两种等价入口）
curl -s -X DELETE http://127.0.0.1:56079/dsh-leader/api/config \
  -H 'content-type: application/json' -d '{"keys":["dispatchModel","dispatchEffort"]}' | jq '.ok, .removed'
curl -s -X POST http://127.0.0.1:56079/dsh-leader/api/config/reset \
  -H 'content-type: application/json' -d '{"keys":["dispatchModel","dispatchEffort"]}' | jq '.ok, .removed'
# → {"ok":true,"removed":["dispatchModel","dispatchEffort"],"config":{...dispatchModel:null,dispatchEffort:null...}}
# 未知键 → 400，整次不删：
curl -s -X DELETE http://127.0.0.1:56079/dsh-leader/api/config \
  -H 'content-type: application/json' -d '{"keys":["bogusKey"]}' | jq '.ok, .errors'

# 5. 插件并发限额 + 上限来源
curl -s -X PATCH http://127.0.0.1:56079/dsh-leader/api/config \
  -H 'content-type: application/json' -d '{"concurrencyLimit":3}' | jq '.ok'
curl -s http://127.0.0.1:56079/dsh-leader/api/state | jq \
  '{concurrencyLimit,hostMaxActiveSubagents,hostCapSource,effectiveMaxActiveSubagents,capSource,effortSource}'
# 宿主上限 8、限额 3 → {"concurrencyLimit":3,"hostMaxActiveSubagents":8,"hostCapSource":"host-settings",
#                        "effectiveMaxActiveSubagents":3,"capSource":"host-settings","effortSource":"host-llm"}
# 限额 32、宿主 8 → concurrencyLimit 32 但 effectiveMaxActiveSubagents 8（clamp）
```

## 4. 测试数字

`npm test`（`node --test test/*.test.mjs`）2026-11-28 本机：**332 tests / 332 pass / 0 fail**。

新增与改动：

| 文件 | 用例数 | 覆盖 |
| --- | --- | --- |
| `test/effort-declaration.test.mjs`（新） | 14 | 档位目录（声明/未声明/同名歧义/服务缺失/单模型失败）、models-source 注入、`GET /models` 的 `efforts/declared/effortSource`、PATCH 声明内/外与 `allowedEfforts`、pre-execute enforce 拒绝 + audit 记账 + 未声明不拦 + `routeModelCheck=off` 跳过、`/state.effortSource` |
| `test/dispatch-cap.test.mjs` | 19（+8） | W3 5s TTL 跟随、读不到回退镜像且只记一次 degraded、从未读到不算降级、concurrencyLimit 的 min/clamp/宿主变化后 clamp、默认值与非法值、理由含「插件限额 P / 宿主上限 H」 |
| `test/runtime-config.test.mjs` | 22（+5） | `unset` 单键/多键/删空层连文件删/键不存在幂等/未知键与非数组整次不写/订阅通知 |
| `test/http-api.test.mjs` | 32（+4） | `DELETE /config` 与 `POST /config/reset` 删键 + `/state` 同步、未知键/缺 keys/空数组 400、`concurrencyLimit` 1..4096 校验与 clamp 后的 `/state` 字段 |
| `test/config.test.mjs` | 13 | 新增 `concurrencyLimit` 默认值与合法值 |
| `test/dispatch-defaults.test.mjs` | 21 | `/models` 模型形状新增 `efforts` / `declared` |

## 5. 偏差与取舍（如实记录）

1. **服务名**：任务书候选里的 `modelCatalog` 不是 cordis 服务（是 session API 的 `@Remote` 方法），`agent-default-model` 只管默认选择，档位声明只在 `llm`。因此实现走 `ctx.get('llm')`，没有新增 `inject`。
2. **档位词表扩容**：宿主 pi-ai 的 id 是 `off/minimal/low/medium/high/xhigh/max`，插件旧枚举是 `low/medium/high/xhigh/none`。若只做「声明内」校验，`off` 这类合法档位会被格式校验先挡掉，所以 `DISPATCH_EFFORTS` 扩到 8 个（保留 `none` 兼容旧配置）。客户端下拉的静态回退词表若仍是 5 个，需要客户端 owner 同步（当前 `client.js` 已优先读 `models[].efforts`）。
   **本机实例**：`deepseek-v4.1-flash` 只声明 `low/high/max`（thinkingLevelMap 把 off/minimal/medium/xhigh 置 null），所以对它而言旧枚举里的 `medium`/`none` 都会被「声明内」校验拒掉——这是宿主真值，不是插件收紧。
3. **未声明 = 缺 `reasoning` 字段**：宿主对没有 reasoning 元数据的模型是整个省略，不是空数组；两者都归为 `declared:false`。
4. **异步读 + 同步判定**：`resolveModelInfo` 是 Promise，而门禁判定在同步路径上。做法是 30s TTL 缓存 + 首次门禁最多等 1s + `GET /models` 最多等 1.5s；仍读不到就按未声明处理（不拒绝、不编造）。单独模型解析失败只影响该模型。
   启动预热是 **silent** 的（llm 还没挂载时不写 `degraded`），第一次真正需要（门禁 / `GET /models`）会立刻重读并如实记一次，避免每次启动都刷噪声。
5. **W2 不做 `patchNull`**：`dispatchModel`/`dispatchEffort` 的 `null` 是「跟随主模型」合法值，把它当删键会改既有语义。删键统一走 `unset`，并保留 `POST /config/reset` 作为客户端兼容入口（两者复用同一函数）。删空层时直接删文件，使 `overridden()` 如实回到 false。
6. **W3 的 degraded 只在「丢失」时记**：宿主从未可读（例如没装 settings 服务）不算降级——否则每次启动都写一条 `degraded`，`/state.auditCounts` 会被噪声污染。任务书的「degraded 一次」按「每段丢失一次」实现（恢复后重新计数）。
7. **`dispatchCapInfo()` 形状保持不变**（`{limit, source, configured}`），因为既有测试与 UI 依赖它；`/state` 与拒绝理由改用新增的 `dispatchCapDetail()`（含 `hostLimit` / `pluginLimit` / `clamped`）。
8. **插件限额的定位**：`concurrencyLimit` 只做 clamp，不参与「扩容」；UI 滑块上界必须取 `/state.hostMaxActiveSubagents`，不写死 32。宿主上限读不到时该字段是回退镜像 8。
9. **读不到声明期间**：`routeModelCheck=enforce` 下不会因为宿主读不到而拒绝——这是刻意选择（宁可不拦，也不猜）；代价是宿主服务异常时这条校验静默失效，`/state.effortSource` 与 `GET /models` 的 `effortSource=unavailable` 是诊断入口。

## 6. 复现

```bash
npm test                    # 332/332
node --test test/effort-declaration.test.mjs
node --test test/dispatch-cap.test.mjs
node --test test/runtime-config.test.mjs
node --test test/http-api.test.mjs
```
