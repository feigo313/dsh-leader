# 派活默认模型 / 思考等级接管（0.3）

Leader 合同可以替根代理固定「派给子代理的默认模型与思考等级」的**声明**，并在派活时**核对**：
开了之后，合同末尾追加一段接管文本，要求每次 [ROUTE] 写对 model / effort，插件再对照实际派发参数。
插件改不了调用参数（不改 provider/model/reasoning_effort），所以口径是「默认声明 + 核对」，不是「强制设置模型」。

## 配置项

| 键 | 取值 | 默认 | 作用 |
|---|---|---|---|
| dispatchModel | string / null | null | 默认模型（provider/model 或纯 model） |
| dispatchEffort | low/medium/high/xhigh/none / null | null | 默认思考等级 |
| dispatchModelRequired | off/audit/enforce | off | [ROUTE] 缺声明/写错时：不查 / 记账 / 拒该次调用 |
| selfExecCheck | off/audit/enforce | enforce | 变更路径线（本版配套改动） |
| selfExecReadRun | off/audit/enforce | enforce | 连续读/跑线（本版配套改动） |

dispatchModel 与 dispatchEffort 都空 = 完全不接管，注入文本与 0.2.2 逐字一致（测试断言）。
任一非空 = 接管开启：合同末尾追加接管段（1 行标题 + 1 行要求，总 ≤6 行），写明默认值与「不得自行改派其他模型」。

## 数据流

1. 配置读取：`$DSH_HOME/dsh-leader/config.json`（UI PATCH 写入，热读）> cordis 配置 > 出厂默认。
   非法值回落：dispatchModel 空串 / 超长(>120) / 非字符串 → null；dispatchEffort 不在枚举 → null；
   dispatchModelRequired 非法 → off。
2. 注入：systemPrompt.section 的 text 回调 = protocolText() + 接管段；子代理 / 嵌套会话不注入。
3. 对账：tools/pre-execute 解析 [ROUTE] 后做两层比对：
   - 声明层（dispatchDeclarationIssues）：[ROUTE] 的 model/effort 缺失或与默认值不符；
   - 实际层（actualDispatchIssues）：本次 args 的 provider/model/reasoning_effort 缺失或与默认值、
     以及 [ROUTE] 声明不符。只对签名里带这些参数的工具核对（当前仅 subagent）；
     subagent_fork / subagent_omp 没有这些参数，只核对声明层。
   - off：不产生任何新字段（日志与升级前一致）；
   - audit：dispatch 事件带 dispatchDefaults{model,effort,required,active,mismatches}，放行；
   - enforce：拒绝这一次调用（不改参数、不摘工具），reason 写明缺哪项、应为多少。
4. HTTP：GET /dsh-leader/api/state 暴露 dispatchModel / dispatchEffort / dispatchModelRequired
   （以及 selfExecReadRun）；PATCH /config 接受这三个键并做白名单校验。

## GET /dsh-leader/api/models 的数据来源与降级

按优先级尝试，全部失败才降级：

1. `options.modelCatalog()`：宿主 / 测试注入（数组或 { models }），source=host-service；
2. 环境变量 `DSH_LEADER_MODELS`（逗号分隔或 JSON 数组），source=env；
3. `$DSH_HOME/settings.json` / dsh-settings.json 里的 models / modelList / modelAllowlist
   （含 agent.* 子对象），source=host-settings；同文件的 agent.model / defaultModel 作为默认模型；
4. 都读不到：{ models: [], source: "unavailable", defaultModel: null, degraded: true }，
   并往 audit.jsonl 记一条 degraded（where=models-source，同一进程只记一次，不刷屏）。

当前宿主没有稳定的「模型列表」服务，第 3 条只对写了 settings.json 的部署生效；
生产默认走 unavailable —— 这是如实降级，不是错误，也不影响接管本身。

## 误伤边界

- 只对根会话、且合同 enabled 时生效；/leader off 或 enabled=false 全部失效。
- routeGate=off 时仍检查 dispatchModelRequired（audit 记账、enforce 拒），因为接管是独立开关，
  不依赖 [ROUTE] 门禁；但 [ROUTE] 整个缺失时只按「声明全缺」处理，不会替人补头。
- 声明比对：model 接受 provider/model 全写与纯 model 互认（大小写不敏感）；effort 大小写不敏感。
- 只做调用级软拒：不改写 provider/model/reasoning_effort，不摘工具，不冒充物理限制；
  子代理内部再派活不受影响。
- 实际参数核对只覆盖 subagent（fork/omp 的工具签名没有 provider/model/reasoning_effort）：
  用 fork/omp 派活时，接管只能约束 [ROUTE] 声明，不能约束真实模型；要硬保证就用 subagent，
  或把 dispatchModel / dispatchEffort 清空、required 调回 off。
- 误伤场景：不想继承默认模型时，应清空 dispatchModel / dispatchEffort 或把 required 调回 off，
  而不是在 [ROUTE] 里写别的模型（enforce 会拒）。
- run_code 写盘识别（selfExec 配套）：只按代码正文正则识别常见写盘 API，每个命中调用最多折算 1 条路径；
  shell 内嵌脚本、构建产物、terminal_send 打字仍是静态盲区。

## 设置页（client.js，另一路实现）

设置页只有：总开关 + 子代理默认模型/思考等级 + 状态摘要，其余走配置（config.json / PATCH /config）。
状态摘要里需要展示 dispatchModel / dispatchEffort / dispatchModelRequired 的当前值与来源；
模型候选从 GET /dsh-leader/api/models 读取，source=unavailable 时显示只读说明，不要禁用输入。
selfExecCheck / selfExecReadRun、routeGate、routeModelCheck 等不进设置页，改配置或 PATCH /config。
