# 派活默认模型 / 思考等级接管（0.3）

口径：**默认跟随主模型**。`dispatchModel` / `dispatchEffort` 都为空时插件不指定模型，注入与升级前逐字一致；
两项任一非空才接管。插件只写「默认声明」并核对，不改调用参数（不改 provider/model/reasoning_effort）。

## 配置

| 键 | 取值 | 默认 | 作用 |
|---|---|---|---|
| dispatchModel | string / null | null | 默认模型（provider/model 或纯 model）；null = 跟随主模型 |
| dispatchEffort | off/minimal/low/medium/high/xhigh/max/none / null | null | 默认思考等级；null = 跟随主模型；目标模型声明了档位时必须在声明内 |
| dispatchModelRequired | off/audit/enforce | off | 声明或实际参数不符时：不查 / 记账 / 拒该次调用 |

优先级：`$DSH_HOME/dsh-leader/config.json`（PATCH /config 写入，热读）> cordis 配置 > 出厂默认。
非法值回落：空串 / 超长(>120) / 非字符串 → null；effort 不在枚举 → null；required 非法 → off。
要**删除**某个键（回到 cordis 配置/出厂默认）用 `DELETE /dsh-leader/api/config` 或 `POST /dsh-leader/api/config/reset`，
body `{"keys":["dispatchModel"]}`；`PATCH {"dispatchModel": null}` 的语义是「跟随主模型」，不是删键。

## 注入（system prompt）

接管开启时合同末尾追加 1 行（总 ≤6 行），语言跟合同走（含 CJK → 中文，否则英文）：

- 中文：`【派活默认模型】派活默认模型：X；思考等级：Y。每次 [ROUTE] 必须写 model=X effort=Y；不得自行改派其他模型。`
- 英文：`[dispatch default model] Dispatch default model: X; reasoning effort: Y. Every [ROUTE] must declare model=X effort=Y; do not switch to a different model on your own.`

只设一项时另一项写「跟随主模型（默认）」/「follow the main model (default)」，要求句只要求已设置项。
未接管时返回原文（逐字不变）；子代理 / 嵌套会话不注入。

## 对账（tools/pre-execute）

接管开启且 `dispatchModelRequired != off` 时做两层比对：

- 声明层：`[ROUTE]` 的 model/effort 缺失或与默认值不符 → mismatches；
- 实际层：本次 args 的 provider/model/reasoning_effort 缺失，或与默认值、声明不符。只覆盖签名带这些参数的
  `subagent`；`subagent_fork` / `subagent_omp` 没有该参数，只核对声明，不误拒；
- **思考档位声明（W1）**：目标模型在宿主 `llm.resolveModelInfo()` 里声明了 `reasoning.efforts` 时，
  `[ROUTE]` 的 effort 与本次 `reasoning_effort` 必须在声明内；越界记 `effortDeclaration{model,effort,allowed,defaultEffort,source}`，
  enforce 下连同 model 不符一起拒，理由里列可选档位。宿主读不到声明 = 不检查（declared:false），绝不猜。
  目标模型优先级：`[ROUTE]` model > `dispatchModel` > 实际参数 provider/model。
- off 不产生任何新字段；audit 记 `dispatchDefaults{model,effort,required,active,mismatches}` 后放行；
- enforce 拒这一次调用（reason 写明缺哪项、应为多少），不改参数、不摘工具。
  模型名互认：provider/model 全写与纯 model（大小写不敏感）；effort 大小写不敏感。

## GET /dsh-leader/api/models

来源（高 → 低，见 `lib/models-source.js`）：

1. 宿主服务 `ctx.get('subagentModelSelection')`（官方 Service；`current()` 抛错时回落到直读 config）；
2. `$DSH_HOME/profiles/<名>/cordis.patch.yml` 中 `id: subagent-model-selection-settings` 的 `config`
   （`enabled`、`allowedModels: [{ provider, model }]`）；多 profile 都写时按当前 profile → 名称序取第一份；
3. `DSH_LEADER_MODELS`（逗号分隔或 JSON 数组，本地兜底，不冒充官方状态）；
4. 都读不到 → `unavailable`，记一次 degraded，不伪造模型。

返回 `{ models: [{provider, model, id, efforts, declared, defaultEffort?}], source, enabled, selectionDisabled,
defaultModel, note?, degraded, effortSource, effortRefreshedAt }`；
`defaultModel` = 列表首项（官方设置没有默认项）。30s 缓存，过期后按 mtime+size 变了才重读。

`efforts` / `declared`：宿主 `ctx.get('llm')`（cordis 服务名 `llm`）的
`listProviders()` → `listModels(provider)` → `await resolveModelInfo(provider, model)`，
取 `reasoning.efforts[].id` 与 `reasoning.defaultEffort`。宿主只在确有档位能力时给 `reasoning`（pi-ai adapter 省略）；
没有声明就是 `efforts: []` + `declared: false`。`effortSource` 标来源：`host-llm`（读到宿主目录）/
`unavailable`（llm 服务缺失或读取失败）/ `pending`（还没读过）。档位目录 30s TTL，`GET /models` 会按 TTL 先刷一次。

PATCH `/config` 的 `dispatchEffort` 校验分两层：`lib/runtime-config.js` 的枚举/类型（格式），
以及「当前 dispatchModel 有声明则必须在声明内」；后者非法时返回 400，错误里带可选档位。

四种状态：允许（enabled=true 且有列表）/ 禁用（enabled=false → `selectionDisabled=true`，列表仅作参考）/
空（enabled=true 但列表为空 → 返回空列表并给 note）/ 读不到（unavailable）。

## 边界

- 只对根会话、且合同 enabled 时生效；`/leader off`、enabled=false、子代理与嵌套会话全部失效。
- `routeGate=off` 仍按所需档检查接管（独立开关）；`[ROUTE]` 整个缺失按「声明全缺」处理，不替人补头。
- 只做调用级软拒：不改写参数、不摘工具、不冒充物理限制；要改派其他模型请清空 dispatchModel/Effort 或 required 调回 off。
- `/state` 暴露 dispatchModel / dispatchEffort / dispatchModelRequired / effortSource；PATCH `/config` 对三个键做白名单校验，
  删键走 `DELETE /config`（或 `POST /config/reset`）。
