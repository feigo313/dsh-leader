> **已作废 / OBSOLETE (2026-11-28):** This is a historical verification record describing the removed concurrency slider / soft cap / dispatch gate / default-model takeover. Do not implement from it. 本文为历史验证记录，描述的是被删除的并发滑杆 / 软限额 / 派活门禁 / 默认模型接管实现，勿据此实现。

# VERIFY 0.3.0 — 未提交工作树独立复核

日期：2026-11-28（Asia/Shanghai）。范围：只读复核 `G:/dsh-leader` 当前工作树；作者未改产品文件。
快照：HEAD `0a1bbe9`，工作树未提交（统计时点 15:42：28 改 + 7 未跟踪，随并发编辑仍在变）；`package.json` 仍 `0.2.12`，`CHANGELOG.md` 已写 `## 0.3.0 (2026-11-28)`。
注意：审计期间 README / CHANGELOG / docs/SPEC.md / docs/UI-SPEC.md 被他方并发修改（mtime 15:41），本报告以 15:33–15:43 读到的代码与测试为准。

## 结论

六项功能点全部按 PASS 判定：self-exec v2.2、dispatch-cap、子代理默认模型、归档代际、`/state` 与 `auditWriteFailures`、`client.js` 只读卡与模型卡。
无代码级 FAIL。发布前建议处理 R2（审计文档与当前树不一致、E6 宿主侧未证）与 R6（版本号未 bump）。

## 独立复跑（非引用仓库自述）

- `npm test`：271 tests / 271 pass / 0 fail / 0 skipped（15:33 与 15:42 各跑一次，均绿；含新增 `test/dispatch-cap.test.mjs`）。
- `node --check`：`index.js`、`client.js`、`lib/*.js`、`test/*.mjs` 全通过。
- 对抗探针：`C:/Users/MYCAIGC/tmp/verify-030/probe.mjs`，41 项全 PASS（不入库，不改产品文件）。

## 逐项判定

| # | 检查点 | 判定 | 关键证据 |
| --- | --- | --- | --- |
| 1 | 读免费：25 次 read 全放行，runInWindow=0、distinctPaths=0 | PASS | A1 |
| 1 | run 3/10min：第 3 次拒、读不清零、第 4 次仍拒；窗口过期自愈（300ms 档复测） | PASS | A2、A11 |
| 1 | 豁免只认 `subagent/start`：2 run 后 start 放行，end 后宽限仍放行 | PASS | A3 |
| 1 | 空转 `[ROUTE]` 派活不豁免、不占 run 窗口（3 次派活后第 3 次 run 仍拒，dispatched=3） | PASS | A4 |
| 1 | run_code 字面派活=dispatch：不计数、不豁免；subagent/fork/omp/agent_teams_*/team_task_create/ralph 同族 | PASS | A5、A8 |
| 1 | 写盘优先：`fs.writeFileSync`+`tools.subagent` 判 mutation（纯派活在 mutation 触线后仍放行） | PASS | A7 |
| 1 | 防误判：字符串/注释里的派活字样、裸属性引用 `tools.subagent` 均不算 dispatch；`function writeFile` 不算 mutation；eval 写盘算 mutation | PASS | A9、H1、H2、H3 |
| 2 | 默认 `maxActiveSubagents=8`、`dispatchCapMode=enforce`；第 9 个新建被拒且理由含复用/关闭/扩容出路 | PASS | B1 |
| 2 | 达上限时 `send_message` 放行，`subagent_fork`/`subagent_omp` 同拒；end 释放名额 | PASS | B2、B3 |
| 2 | 按 parent 计数：root 满额时 other-root 仍可派；leader status 的 activeCount 按 root 会话=7 | PASS | B3 |
| 2 | 重复 start 不重复计数；重复 end 不清零（A/B 两 run，A end 两次仍 activeCount=1） | PASS | B4、H5 |
| 2 | `audit` 模式放行并记 `dispatch-cap{denied:false,active:8,limit:8}`；patchConfig 热改立即生效 | PASS | B5、B7 |
| 3 | `/models` 来源优先级：host-service > profile-patch > env > unavailable；`current()` 抛错回落 config | PASS | C1、C3、C9 |
| 3 | 官方开关关着：`selectionDisabled=true` 但列表如实给出；空列表/不可用给 note，不伪造 | PASS | C2、C3 |
| 3 | 未设置时注入逐字不变（与 protocol.default.md 全等）；设置后按合同语言追加声明句（英/中） | PASS | C4、C7、C8 |
| 3 | `dispatchModelRequired`：enforce 拒缺声明/实际参数缺 model/声明与 args 不符；audit 只记账 | PASS | C5、C6 |
| 3 | fork/omp 不误拒：签名无 model 参数时只核对 `[ROUTE]` 声明，声明对即放行 | PASS | C6 |
| 4 | 自动 timer `stopActivity:false`、启动扫描 false、手动 close true | PASS | D1、D4 |
| 4 | 竞态：延迟 archiveSession 期间同 childId 新 run 仍在（trackedRuns=1、activeCount=1） | PASS | D2 |
| 4 | `runs.json` 不被 50 截断：60 条 start/end 落盘 60 行 | PASS | D3 |
| 5 | `/state` 暴露 0.3 新字段（阈值/窗口/dispatch* /cap*）与 `auditCounts.auditWriteFailures`（故障下 0→2） | PASS | E1 |
| 5 | `PATCH /config` 改 `maxActiveSubagents` 立即被 `/state` 回读 | PASS | E2 |
| 6 | 无轮询/无 `setInterval`；挂载各读一次 `/state`、`/models`；刷新按钮只再读 `/state`（失败静默保留旧值） | PASS | F1、client-render 用例 |
| 6 | 模型卡：首项「跟随主模型」，选项来自官方允许列表，空/关/不可用→隐藏下拉只留说明（无死控件）；保存走单键 PATCH、写入期置灰；插件详情页只读 | PASS | F1、client.js:514-568、client-render 用例 |

## 残余风险

1. **R1（中）动态派活不可见。** `tools['sub'+'agent']`、解构后再调用不算 dispatch，窗口满时真实派活仍会被 run 门拒（A6 实测被拒）；反向地，不可达字面调用（`if (false) tools.subagent(...)`）可白嫖 dispatch 分类（A10）。前者是残余死锁路径，后者只省一次 run 计数、不豁免；文档 §9 已声明。
2. **R2（中）归档的宿主侧未证，审计文档已过时。** 插件账本按 generation 守卫（D2），但旧归档请求一旦进了宿主就无法撤回；`stopActivity:true` 的手动 close / session-close 在竞态下可能停掉同 ID 新 run。`docs/AUDIT-RUNTIME.md` 仍记 "E6 still reproducible" 与 "persistRuns 只留最后 50"，与当前树不符（D2 trackedRuns=1、D3 60/60）——该文档需按当前树更新，否则会误导发布结论。
3. **R3（低）归档去重按 childId。** 旧代归档在飞时对新代执行 `/leader close` 会返回「已归档过」而实际未归档，需再 close 一次（D5）；提示误导，无数据丢失。
4. **R4（低）宿主事件契约依赖。** `subagent/start` 不带 `parentSessionId` 时不归属任何会话槽位、也不开豁免（B6）：cap 与 self-exec 豁免同时失效，且不报错。
5. **R5（低）模型面细节。** 块式 YAML 里的纯字符串条目（`- openai/gpt-5`）被解析丢弃（官方 schema 只要求对象形式，影响面小）；模型列表仅挂载时读一次，Refresh 只重读 `/state`，官方允许列表变更需重挂卡片；`MODEL_ARG_TOOLS=['subagent']`，将来若有新派活工具带 model 参数会静默跳过实际核对。
6. **R6（低）版本口径。** `package.json` 仍 `0.2.12` 而 CHANGELOG 已写 0.3.0：按现树发布会把 0.3.0 内容标成 0.2.12。README/CHANGELOG 双语标题齐平（13/13、15/15），符合 AGENTS.md 双语规则。

## 未验证 / 边界

- 未接真实宿主：`archiveSession` 全用 fake registry，`/state`、`/models`、`PATCH /config` 走路由桩；真实 `webServer` 注入与宿主归档语义未执行。
- 未证嵌套派活是否再次经过 `tools/pre-execute`（本轮只证外层 run_code 的分类与不计数）。
- E6 的"宿主是否接受对已重启 child 的 archive"只能由宿主行为决定，插件侧无法证伪。

## 不改动声明

只新增本文件。未改产品文件、未 commit / push / publish / 重启；探针与临时 `$DSH_HOME` 均在 `C:/Users/MYCAIGC/tmp/verify-030` 下，测试结束自动清理。
