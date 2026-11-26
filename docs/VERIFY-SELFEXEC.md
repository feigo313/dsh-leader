# 独立验收：主代理自我执行检测（selfExecCheck）与双语 README / 发布物料

- 验收人：verify-selfexec（子代理，只读；本文件是唯一写入）
- 基线：`G:\dsh-leader` 工作区未提交改动（HEAD `d1099a3`），2026-11-27
- 快照与并发：判定基于 00:28–00:40 的树；期间 `client.js` 于 00:38:11 被其他 agent 改动（新增 TEMP-DIAG 探针，见 F9），本报告已按改动后复核，其余文件未变。
- 结论：**NEEDS_FIX** — 判定核心可用，159/159 测试通过；发布物料、关闭指引与路径归一化须先修，否则 enforce 有可复现误伤。
- 独立证据（自跑，不引用他人数字）：`npm test` → tests 159 / pass 159 / fail 0 / skipped 0（exit 0，测试不 import client.js）；`node --check` 对 index.js、lib/self-exec.js、lib/config.js、lib/http-api.js、lib/runtime-config.js、client.js、test/*.mjs 全部 OK；自建 `$DSH_HOME` 跑端到端 hook，`audit.jsonl` 实落 2 条事件（mutation/read-run）。

## 逐项核对

| 项 | 判定 | 证据与说明 |
| --- | --- | --- |
| a 根会话限定 / 子代理误判 | 通过 | `isRootSessionContext` index.js:62-70；宿主 `ToolExecution.agent` 见 dsh-harness packages/core/tools/src/contracts.ts:187-188；子会话 header 在宿主源码/夹具中含 `origin:"subagent"`、`parentSession`、`delegationDepth`（同口径见 session-controller/src/agent.ts:99）；测试 test/self-exec.test.mjs:299-319。取不到 session id 时不判（index.js:999）。 |
| b 已派活整会话豁免 | 通过（风险已披露） | 设计 §7 明写「先派一个空转任务即可绕过」，§8 残余风险第 1 条；README:49 与 protocol 十一 均声明。派活放行即标记（index.js:1118/1191/1235），下游 hook 最终拒绝也算，设计 §8 已披露。 |
| c enforce 拦派活 / 死锁；被拒不落账 | 通过 | 派活工具在 selfExecGate 之前分流（index.js:1108-1112）；拒绝在 `selfExec.commit` 之前返回（1011-1047 vs 1050）；测试断言 next 未被调用、同路径重写仍放行、重试仍拒（test/self-exec.test.mjs:167-171、186-189、200-205）。 |
| d 只读 file_path 误算 / 同文件去重 | 部分通过 | 只读豁免 lib/self-exec.js:55-63、294-296，测试 :73-74；同文件多次只算 1 条（commit 的 Set，:450-472；测试 :149-157）。**但路径等价不归一**：`./src/a.js` 与 `src/a.js`、相对与绝对、Windows 大小写会被算 2 条（实测 classifyMutation 原样保留 `./`；normalizeMutationPath 只做反斜杠换正斜杠、去尾 `/`，:115-122）。 |
| e 阈值 3 是否误伤 | 不通过（仅 enforce） | 根会话连读 3 个文件即被拒（测试 :192-221 复现）；正常「读 3 个文件再定计划」会被拦，与合同十二「先给计划再派活」互相别扭；两个不同日志重定向也触 mutation（测试 :321-335）。audit 默认档只记账，风险限于主动开 enforce。 |
| f 事件字段 / 台账可读 | 部分通过 | 风格与 dispatch 一致（event/gate/tool/session/ok/denied），ts 由 lib/audit.js:92 自动补；实跑样例可读（session/tools/paths/distinctPaths/count 齐全）。偏差：mutation 事件未带 `recentTools`（read-run 有，见 F7）；`dispatched:0` 恒为常量，属噪声。 |
| g 双语 README / market-entry | 部分通过 | 结构等价：14 标题 / 31 表格行 / 35 列表项两侧相同，互切链接正常，README 无版本号（grep 0.2.x 无命中）。market-entry.yml 字段逐条合格：url/name 与 remote 一致（github.com/feigo313/dsh-leader.git）、category workflow 合法、description.en 句号结尾、icon 为 GitHub raw 且实测 180×180 PNG、无 npm: 键、package.json 有 dsh.bundle。**但**文件名不是 `data/plugins/feigo313__dsh-leader.yml`；`G:\dsh-leader-public` 的 assets 尚无 icon-180.png（该 URL 现在 404）；公开仓首提交 2026-11-27 00:00:58，未满 awesome 的「仓库满 1 天」CI 门槛。 |
| h 诚实性 | 部分通过 | 设计 §9 宣称的测试覆盖可逐条在 test/self-exec.test.mjs 找到且实跑通过，未发现虚报测试。**F1/F2 属不实指引**：protocol.default.md:70 与 index.js:243、254 让用户「去设置页把 selfExecCheck 设为 off」，但 client.js 无此控件（仅 routeModelCheck：client.js:106/266/376/395；00:38 的 TEMP-DIAG 也未加），README:55 自己写着「设置页没有这个开关」。 |

## 发现（id / 严重度 / 位置 / 证据 / 修法）

- **F1 · 高 · 关闭指引指向不存在的控件**：protocol.default.md:70、index.js:243、index.js:254 均称设置页可改 selfExecCheck；client.js 无该控件，README:55 与之矛盾。修：三处改为 `/leader off`、写 `$DSH_HOME/dsh-leader/config.json`（建议写进 `config` 子对象）或 `PATCH /dsh-leader/api/config`；若确实想要 UI 开关，补 client.js 下拉并同步测试。
- **F2 · 中 · CHANGELOG 未记本功能**：CHANGELOG.md:5-9 Unreleased 写「（暂无）」；:23 仍称审计「10 类事件」，README.md:139 已列 11 类（含 self-execution）；全文无 selfExecCheck 条目。修：Added 增加 selfExecCheck 一条并更新事件计数，或整条移入 0.2.1。
- **F3 · 中 · 路径等价不归一，enforce 可误拒**：lib/self-exec.js:115-122；实测 `write('./src/a.js')` 得 `./src/a.js`，与 `src/a.js` 计 2 条 → 第 2 次写同文件被拒。修：复用 lib/slices.js `normalizeScope` 口径（去 `./`、解析 `..`、Windows 下大小写折叠），补一条同文件多写法测试。
- **F4 · 中 · enforce 的常态误伤面**：连续读 3 个文件（e 项）与两个日志重定向都触线；默认 audit 只记账，但开启 enforce 前应把这两类列进 README「预期会被拦」示例，或排除只读阶段/把阈值调到 4–5。属产品口径，请 Boss 定。
- **F5 · 中 · 市场投稿未就绪**：docs/market-entry.yml 需复制为 awesome-dsh-plugin 仓库的 `data/plugins/feigo313__dsh-leader.yml`；icon-180.png 尚未进 public 仓 main（先跑 scripts/sync-public.sh 并 push）；公开仓未满 1 天，CI 会以 repo age 拒（等 24h 后再投；远端创建时间未联网核实）。
- **F6 · 低 · 发布物料版本漂移**：docs/marketing-intro.md:3 仍写「适用版本 0.2.0-beta.2」，且全文不含 self-execution 检测（本版新增能力）；该文件不在本次 diff 内，但对同一发布生效。
- **F7 · 低 · 文档/实现细节漂移**：README.md:120 与 README.zh.md:115 示例 `"lines":29`，实际 `countLines(protocol.default.md)=74`（HEAD 时也已不符）；README:51 称通用参数带 `path` 也算，实现只对已知写工具收 `path`（lib/self-exec.js:130-149、164-169）；设计 §5 字段表列了 `recentTools`，mutation 事件未带（index.js:1013-1026；其 `tools` 已是最近窗口，语义在两类事件间不一致）。
- **F8 · 低 · 漏判（部分已披露）**：`git add` / `git commit` 不在 GIT_WRITE_SUBCOMMANDS（实测 null）；`ops_bash: pwsh -Command "Set-Content …"` 不识别（只认段首 cmdlet）；`npm install` 不判（设计 §7 已披露）。
- **F9 · 高（若随发布提交）· client.js TEMP-DIAG 探针**：2026-11-27 00:38:11 其他 agent 加入 22 行 debug：每次 factory/apply/inject/render/label 都写 `window.localStorage['dsh-leader:probe2']`（client.js 顶部 + apply/slots.register 包了一层）。这是调试残留，不属于功能改动；提交/发布前必须移除并复跑 `node --check client.js`。

## 残余风险（不改也能接受，但应记录）

- 空转派活、脚本内 `node -e fs.write*`、`npm install`、terminal_send 打字均可绕过；软拒定位已明示。
- `subagent/start` 标记父会话即豁免：任何来源的子代理（含团队）都会解除检测；未实测 AgentTeams 成员 header 是否 `origin=subagent`。
- 计数在内存，宿主重启/插件重载清零；`/leader reset` 会同时清开关与检测计数。
- 设置页实际渲染未验证（未跑宿主）；client.js 的 TEMP-DIAG 说明该处正被排查。
- 未跑宿主、未改产品文件、未 commit/push（按要求；本次仅新增本报告）。
