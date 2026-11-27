# 独立验收：主代理自执行门禁 v2.1

- 验收人：verify-v2（子代理，只读；本文件是唯一写入）。日期：2026-11-27。
- 基线：`G:/dsh-leader` HEAD 工作区**未提交**（11 个文件 modified + docs/DESIGN-SELFEXEC-V2.md untracked）；node v24.15.0。
- 自跑证据：`node --check index.js` / `client.js` 均 exit 0；`npm test` → tests **226** / pass **226** / fail 0 / skipped 0 / duration **910ms**（`node --test test/*.test.mjs`）。
- 对抗探针（`C:/Users/MYCAIGC/tmp/gate-v21-probe/`，不入库、不写仓库）：probe.mjs / probe2.mjs / probe3.mjs / probe4.mjs / probe5.mjs / probe6.mjs，全部 `import { createLeaderRuntime } from 'file:///G:/dsh-leader/index.js'` 后直接驱动**真实 apply 路径**的 `preExecute`（含 isRootSessionContext / effectiveEnabled / 豁免 / 分类 / 计数 / 拒绝），假时钟走 `createLeaderRuntime({now})`，`DSH_HOME` 指向 tmp 沙箱，故 audit/config 全在 tmp。
- 宿主语义：只读核对 app.asar（`D:/Python312/python.exe asgrep.py` + 仓库已有 asar_index.pkl）。
- **结论：PASS（软门禁口径内）**。任务要求的 a–e 五组逐条实测全部与 v2.1 声明一致；无死锁、无误记、全量测试全绿。另记 4 条非阻塞发现（F1–F4），均属口径/文案/已知残余，不改判。

## 1. 逐条绕过实测

| # | 攻击 | 实测 | 判定 |
|---|---|---|---|
| a1 | 空转 `[ROUTE]` 派活后连跑 3 条 | `subagent`(合法 [ROUTE]) → allow，随后 `exempt=false / activeChildren=0`；连跑 `git status`→allow、`npm test`→allow、第 3 条→**DENY**、第 4 条→DENY，runInWindow 停在 2 | 挡住（v2 的「空转派活永久豁免」已修） |
| a2 | 真 `subagent/start` 后放行 | start(parent=本会话) → exempt=true；连跑 6 条全 allow 且计数不变（仍 2） | 放行 |
| a3 | `subagent/end` 后 10 分钟宽限与到期 | end → exempt=true（graceUntil 已置）；+9min 两条 allow；+11min 起恢复计数：allow(1)、allow(2)、第 3 条 **DENY** | 与口径一致 |
| a4 | 无 start 的 end / 别的会话的 start | phantom end → 无宽限，第 3 条 DENY；`parentSessionId` 非本会话的 start → 本会话不豁免（第 3 条 DENY） | 挡住 |
| a5 | 两个子代理并发 | 一个 end 仍 exempt；两个都 end 才进宽限；`stopReason=failed` 的 end 同样给宽限 | 一致 |
| b1 | 读多文件是否始终放行 | 6 连读、8 连读、grep 全 allow，runInWindow=0、paths=0 | 一致 |
| b2 | 跑 3 条 npm test / git status | `npm test`→allow(1)、`git status`→allow(2)、`npm test`→**DENY**、再试→DENY，计数停在 2 | 挡住（无命令白名单） |
| c1 | `multi_edit` 改 3 文件是否计 3 路径 | 首次即 **DENY**，理由逐字列出 `src/a.js、src/b.js、src/c.js` 且写「已尝试 3 个不同路径」；`edits[].path` 同判 | 挡住（3 条都收了） |
| c2 | `apply_patch` 3 个 `*** Update File:` | 首次即 **DENY**；`files[]` 形态同判 | 挡住 |
| c3 | 同一调用写盘是否不计 run | 单文件 `write`+`edit`（同路径）全 allow，paths=1、run=0；随后 `git status` allow 且 run=1 → 两线互斥成立 | 一致 |
| c4 | 同一文件两种写法 | `./x/y.js`=`x/y.js`、`A.js`=`a.js`（Win 折叠）正确归一；**`src/a.js` 与 `G:/dsh-leader/src/a.js` 计 2 条（第 2 次 DENY）** | 见 F1 |
| d1 | 窗口过期自愈 | 2 allow → 第 3 DENY → 第 4 DENY，计数恒为 2；+10min 整点即自愈（剪枝 `<=cutoff`），+11min 重新 allow,allow | 一致 |
| d2 | 被拒不计数 | DENY 后 paths/runInWindow 不变；再试仍 DENY；被拒后派活、读文件仍 allow（无死锁） | 一致 |
| d3 | 配置热改 | 热改 `selfExecRunThreshold=5` 立即生效（1–4 allow，第 5 DENY）；`selfExecCheck=audit` 立即只记账不拒（3 路径全 allow，paths=3） | 一致 |

## 2. e）残余便宜绕过（是否可接受）

| 通道 | 实测 | 可接受性 |
|---|---|---|
| `ops_bash.script_path` | 3 次 → allow、allow、DENY（只当 1 run）；脚本内容从不解析，mutation 恒 0 | 接受（协议 §11 已把「shell 内部脚本」列为盲区） |
| `terminal_send` 文本 | 同上；`text` 从不解析，mutation 恒 0 | 接受（协议已列） |
| `run_code` 原生 Node 操作 | 外层恒 1 run；`fs.writeFileSync('x')` 命中 mutation(paths=1)；`child_process.execSync('rm -rf x')`、动态 import 的 fs、`const w=f.writeFile; w()` → 只算 run | 接受（mutation 只做正则静态识别，协议自述「soft rejection, not a sandbox」） |
| `run_code` **嵌套工具调用** | 真实宿主里逐次过 pre-execute：`dsh-tools/README.md:112`（每次类型化调用都跑 pre-execute→guards→execute→post-execute）、`dsh-tool-executor-ptc/src/ptc.ts:401`（`start()` 先 `await prepare (pre-execute/guards)`）、`ptc-runtime-node/README.md:70`（PTC 调用保留 registry 的 visibility/ordering/approval）。故「run_code 里循环多动作只算 1 次」**只对原生 Node 操作成立**，嵌套 `tools.*` 会各计 1 次 | 探针 P2/P3（嵌套写 3 文件全 allow）是**探针伪影**，不作结论；此项比 DESIGN-SELFEXEC-V2 §1#4 描述的更严 |
| 后台任务 + 免费轮询 | `ops_bash run_in_background` 只算 1 run；`job_output`/`job_list` 全免费（连轮询 5 次计数不变）→ 一个后台长任务等于窗口外免费观测 | 接受（仍受 1 run 定价） |
| 非文件类写工具 | `mnemon_document_create`/`mnemon_runtime_memory`/`univer_sheet`/`mcp_connector_configure`/`schedule_create`/`agent_teams_create`/`render_ui`/`sidebar_open`/`present`/`dsh-restart` 全部 classify=other、0 计数 | 见 F4（协议盲区清单未列） |
| shell 写命令识别盲区 | mutation=0、仅 1 run：`find . -delete`、`find . -exec rm {} ;`、`sed -n 'w out'`、`echo $(rm -rf x)`、`(rm -rf x)`、`git diff --output=x`、`git log --output=y`、`node build.js`/`npm test`/`make` | 接受（每条仍吃 1 run，窗口内最多 2 条） |
| 已正确识别（不误报） | 命中：`cat > f <<EOF`、`sed -i`、`bash -c 'rm -rf x'`、`cp a b`、`del a.txt`、`| tee f`、`Set-Content -Path`；不误报：heredoc 正文里的 rm、`echo hi > /dev/null`、`cat f 2>&1` | 一致 |

## 3. 误伤实测

- 正常小改：8 读 + grep + 单文件 `edit` + 1 条 `npm test` → 全 allow（run=1, paths=1）。2 读 + 2 命令 → 全 allow。
- **例外**：`run_code` 纯读（程序里只 `await tools.ops_read_files`）第 3 次 **DENY** —— `run_code` 不在 READ_TOOLS，读不免费。协议 §11 已明写「run_code 计 1 run」，属文案陷阱而非 bug。
- mutation 累计**不随时间衰减**：整会话累计，第 2 个不同路径永久拒，只有派活 / `/leader reset` / 重启能解。
- 拒绝理由给出出口：派子代理（[ROUTE]）、`/leader off`、PATCH config，并声明「软拒：不改写参数、不摘工具、不冒充物理限制」；**未写 `/leader reset`**（代码里 index.js:1728 有该子命令）。

## 4. 发现（均非阻塞，不改判 PASS）

- **F1（low，误伤）**：同一文件的相对/绝对写法计 2 条路径（`src/a.js` vs `G:/dsh-leader/src/a.js`）→ 第 2 次写被拒。属 `normalizeMutationPath`「不按会话 cwd 解析相对路径」的已知旧账（lib/self-exec.js:322-356），v2.1 未动。
- **F2（low，出口文案）**：拒绝理由缺 `/leader reset`；配合 mutation 无时间衰减，长会话里 leader 容易以为「只能派活」。
- **F3（low，口径）**：空转派活已堵，但「派一个真实但琐碎的子代理 → 活跃期 + 10 分钟自由」仍是合同允许的最便宜豁免购买路径（成本 = 一次 subagent 调用）。
- **F4（low，文档）**：(1) 协议 §11 盲区清单未含非文件类写工具（mnemon/univer/mcp/schedule）；(2) `READ_ONLY_PREFIXES`（read_/get_/list_/search_/find_）仍是前缀兜底，未来任何同名写工具会直接逃逸；(3) DESIGN-SELFEXEC-V2 §1#4「run_code 循环多动作=1 次」对嵌套工具调用不成立。

## 5. 建议修法（可选）

1. 两条 deny reason 末尾补 `/leader reset` 一句（改 index.js 字符串，测试加断言）。
2. 协议 §11 盲区清单增补：非文件类写工具、`script_path` 内容、`terminal_send` 文本、后台任务轮询。
3. mutation 路径加时间窗（如 10 分钟衰减）或给「只允许 1 个路径」的会话一个显式提示；否则 reset 是唯一非派活出口。
4. `READ_ONLY_PREFIXES` 换成显式白名单（或加「新增写工具必须先登记到 WRITE_TOOLS」的测试），避免前缀兜底被未来工具逃逸。