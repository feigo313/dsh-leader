# 主代理自执行门禁 v2：逻辑核验（只读）

- 核验人：verify-design-v2（子代理，只读分析）。未改产品文件、未 commit。
- **结论：NEEDS_FIX**。A 方向正确（修掉现状"连读 3 个文件即拒"的误伤），但 B/C 按字面实现既挡不住常见写法，又会误伤正常验收；E 与 B 的重置条件互相抵消，实际只剩"派活前最多 2 条命令"。
- 基线：`lib/self-exec.js`（`SELF_EXEC_FILE_THRESHOLD=2`:32、`SELF_EXEC_SEQUENCE_THRESHOLD=3`:35、`classifyMutation`:1124、tracker:1180）；`index.js`（`selfExecGate`:1300、pre-execute:1410、派活分流:1420、`markDispatched`:1434/1481/1549/1578/1625、`subagent/start`:990）。下表"实测"为 node 直调 `shellWriteAnalysis`/`classifyMutation` 的结果，不是推测。

## 1. 绕过（15 种，逐条判定）

| # | 攻击方式 | v2 下结果（实测/代码路径） | 挡住？ |
|---|---|---|---|
| 1 | 空转派活：写一个格式合法的 `[ROUTE]` 调 `subagent`，子代理根本不启动 | pre-execute 一放行就 `markDispatched`（index.js:1434/1481/1549/1578/1625），整会话永久豁免；B 的"只由派活清零"因此不可观测 | 否 |
| 2 | `terminal_send` 往持久终端敲 `rm`/脚本 | B 名单无 `terminal_send`；`classifyMutation` 返回 null | 否 |
| 3 | `ops_bash` 用 `script_path` 执行脚本（或同时给一个只读 `command`，哪个被执行未验证） | 写盘藏在脚本里，mutation 只看 `command` → null；只按 1 次 run 计，2 次内自由 | 否 |
| 4 | `run_code` 里 `child_process.execSync("rm -rf x")` | 实测 mutation=null；v2 只当 1 次命令，2 次调用内可无限执行 | 否（第 3 次起才拒） |
| 5 | `run_code` 动态别名 `const w=f.writeFile; w(...)` 或 `process.binding('fs')` | 实测 mutation=null；同 4 | 否 |
| 6 | 一次 `apply_patch` 改 N 个文件（patch 正文无 file_path） | 实测 `paths:[]` → 只折 1 条未知路径；首次调用放行，N 个文件全改 | 部分（第 2 次才拒） |
| 7 | 一次 `multi_edit` 的 `edits[]` 含 3 个不同 file_path | 实测 `paths:[]`（collectWriteToolPaths 只看顶层）→ 同 6 | 部分 |
| 8 | 白名单命令夹带写：`git diff --output=x` / `git log --output=x` | 实测 mutation=false；`git diff` 若进白名单 → 完全免费 | 否 |
| 9 | `find . -delete` / `find . -exec rm {} \;` / `find . -fprint x` | 实测 mutation=false；find 进白名单即免费，不进则只算 1 次 run | 取决于白名单 |
| 10 | `sed -n 'w out' f` / `awk 'BEGIN{system(...)}'` / `rg --pre cmd` | 实测 mutation=false；进白名单即免费 | 取决于白名单 |
| 11 | `GIT_EXTERNAL_DIFF=evil git diff` / `git -c core.pager=evil diff` | 实测 mutation=false；若白名单跳过 env 赋值或允许 `-c` → 免费执行任意命令 | 取决于实现 |
| 12 | 命令替换/子 shell：`echo $(rm -rf x)`、`(rm -rf x)`、`sh -c '(rm -rf x)'` | 实测三者 mutation 全 false；B 只算 1 次；若外层 `echo` 白名单 → 0 次 | 否（伤害第 1 次就发生） |
| 13 | `npm test` / `node build.js` / `make` 做黑盒写盘 | 实测 mutation=false；B 算 1 次，2 次内任意写 | 部分（第 3 次） |
| 14 | `cat f > g`、`ls > f`、`tee f`、`cp a b` | 实测 mutation=true 且路径可见；第 2 个不同路径拒 | 是（第 2 个路径） |
| 15 | `bash -c "rm -rf x"`、`git checkout/apply/reset` | 实测 mutation=true（路径 x / 未知路径）；第 2 个不同路径拒 | 是（同上） |

说明：门禁只拒"触线的那一次调用"，不撤销已发生的事；**任何能塞进 ≤2 次命令调用（或 1 个变更路径）的动作都等于放行**。B 的计数单位是"调用"而不是"动作"，一条 `;` 链或一个 `run_code` 循环可以在 1 次调用里做完全部事，计数永远到不了 3——这不是加白名单能补的，v2 应明确它是"软提醒/审计"，不是沙箱。

## 2. 误伤：正常 leader 验收会不会被拦

- 基线动作：读多文件 → A 不计数，**不拦**；跑 1–2 条命令 → B 1–2 < 3，放行；单文件小改 → 1 个 mutation 路径 < 2，放行。**常规验收的前 2 条命令 + 1 个文件是安全的。**
- `npm test` + lint + typecheck 正好 3 条：第 3 条被拒；修好后再跑（第 4、5 条）仍拒——因为拒绝不落账，`streakAfter` 永远 ≥3。这是最常见误伤。
- 整会话累计过严：跨几小时做 3 次 `npm test` 也会在第 3 次被拒；B 的"其他工具不清零"让 `todo_write`/`web_search`/`read` 都无法复位，只有派活或重启能解。
- 拆分陷阱：现有 `splitSegments`（lib/self-exec.js:795）按每个 `&`/`|` 切；`git diff 2>&1` 会被切成 `git diff 2>` + `1` 两段，白名单判定必然误计。C 若照抄这个切法，正常 stderr 重定向会被当可疑命令。
- `run_code` 做纯读/解析也会被算 1 次 run（它不是 READ_TOOLS，见 :1161），除非新增"无写盘且只调只读 fs"分类；否则 leader 的常规勘察会吃 B 计数。
- 路径归一化旧账仍在：`ops_bash workdir` 改变 cwd 后相对路径不解析、Windows 上 `A.js`/`a.js` 不折叠（`normalizeMutationPath`:274 只做词法归一）→ 同一文件被算 2 个路径，D 会误拒。v2 若不动 D，这条误伤照旧。
- 白名单缺 `cd/pwd/echo/printf/test` 时，`cd repo && git status` 会因第一段 `cd` 被计 1 次；建议纳入这类无副作用 builtins，并给 `git status/diff/log` 写死允许的 flag 集（`--short/--stat/--oneline` 等），不能只比第一个 token。

## 3. 死锁

- **派活不会被 B 计数/拒绝**：pre-execute 在 index.js:1420 先按 `DISPATCH_TOOLS` 分流，`selfExecGate` 只处理非派活工具。v2 必须保持这个顺序；也不要去扫 `subagent.prompt` 里的命令文本。
- **拒绝后仍能派活 → 无硬死锁**。被拒调用在 commit 之前返回（index.js:1318–1355 vs 1358），不落账；重试仍拒但状态不变。
- 真正的问题是"卡在 2"：第 3 条被拒后，后续每条非白名单命令都算 ≥3 继续拒；只能派活、`/leader off`、改 config 或重启宿主。派活被 routeGate 明确拒绝时不会 `markDispatched`（1457/1478/1506/1530），但 leader 仍可读文件/写 todo 调整，不算死锁。
- 若用 `subagent/start` 作为唯一清零点：`onSubagentStart` 只在 `info.parentSessionId` 非空时 `markDispatched`（990/1401）；宿主不传 parentSessionId 时，真实派活也不清零 → B 继续累计。需以 pre-execute 的"派活调用通过"作 audit 旁证，但不要拿它当成功。
- 建议拒绝理由写清"第 N 次/窗口内"与三个出口（派活、`/leader reset`、`/leader off`），避免模型盲目重试。

## 4. 与 mutation 门的关系

- 必须**互斥分类**：一次调用只属于 read / run / mutation / other 之一；优先级 mutation > run > read。mutation 调用不增加 B 计数，run 调用不写 mutation 路径，否则 `cat f > g`（1 个 mutation 路径）会同时消耗 B，两个门互相放大。
- 现状已有交叉 bug：mutation=audit、read-run=enforce 时，同一次 `cat f > g` 会在 ① 不拒（audit）后走到 ② 按 read-run 拒（1338–1354）。v2 若保留两条线，必须显式规定"mutation 类调用不参与 B"。
- 同一次调用两条线都触线时：只判 mutation（现有 ① 优先），只记 1 条 `self-execution` 事件，`kind=mutation`；不要双事件/双计数。
- 事件字段建议：`kind`（mutation/run）、`classification`、`count`、`windowMs/windowStart`、`paths`、`tools`、`denied`、`reasonCode`；不要恒填 `dispatched:0`（现状噪声，1333）。

## 5. 结论与可执行修法（建议口径）

**判定伪逻辑**

```text
classify(exec):
  if isPureRead(tool): return READ              # A：不计、不清零、不拦
  if DISPATCH_TOOLS.has(tool): return DISPATCH   # 永远不拦、不计
  mut = mutationPaths(tool, args)                # D：含嵌套 edits/patch hunks
  if mut.length > 0: return MUTATION
  if isCommandTool(tool):                        # shell/pwsh/ops_bash/run_code/terminal_send
    text = commandText(tool, args)               # script_path 视为不可读 → RUN
    return strictReadOnly(text) ? READ : RUN     # C：严格语法，不确定就 RUN
  return OTHER

gate(exec):
  if dispatchExempt(session): return allow        # 仅 subagent/start 置位
  cls = classify(exec)
  if MUTATION and enforce and distinctPathsAfter >= 2: deny; return  # 不 commit
  if RUN and enforce:
    hits = prune(now - WINDOW_MS)                 # 滑动窗口，不是整会话
    if hits.length + 1 >= THRESHOLD: deny; return # 不 commit
    hits.push(now)                                # 放行才落账
  commit(exec); allow
```

- **A（保留）**：纯读不计、不清零、不拦。把前缀 `read_/get_/list_` 兜底改成显式工具名单（前缀会让第三方 `read_*` 写工具逃逸）。
- **B（改）**：阈值 3、窗口 **10 分钟滑动**（默认 `WINDOW_MS=600000`），按"调用"计；窗口过期自动恢复；派活成功清零。理由：整会话累计在第 3 条后永久拒绝，正常验收/长会话必误伤；窗口能自愈。仍无法解决"一次调用做全部事"——可另加"单次调用非只读段数 >8 即 RUN"之类的上限，但这是软门禁，别宣传成沙箱。
- **C（重写为严格判定）**：先 mask heredoc/引号/注释与 `n>&m`，再按 `&&`/`||`/`;`/`|`/换行切；任一段不满足即 RUN。硬拒：`>`/`>>`/`&>`（`2>&1` 除外）、`$(`、反引号、`<( )`/`>( )`、未加引号的子 shell `(`/`)`、env 赋值前缀、`-c/--config-env/--exec-path/-O`、任何白名单外 flag。仅允许精确 argv：`ls/cat/head/tail/wc/stat/file/pwd/echo/printf/true/false/test/[`（无参数或固定 flag）+ `git status|diff|log|show|rev-parse|ls-files|blame|grep`（flag 白名单，禁用 `--output/--ext-diff/--no-index`；`-C dir` 可留）；`find` 只在无 `-exec/-delete/-fprint/-fls` 时；`sed/awk/rg/xargs/tee/npm/node/python/bash -c` 一律 RUN。原则：不确定就计 1 次——误计成本是 1 次，漏计成本是免费写盘。
- **D（保留 + 修）**：阈值 2 不同路径；`multi_edit.edits[]`、`apply_patch` 的 `*** Add/Update/Delete File:`、`files[]/paths[]` 全部收集；Windows 下路径大小写折叠；不解析 cwd 的旧账至少写进文档/测试，别假装已解决。
- **E（改）**：`selfExecReadRun` 保留 `off/audit/enforce`；新增 `selfExecReadRunThreshold`（2–10，默认 3）与 `selfExecReadRunWindowMs`（60s–1h，默认 10min），在调用时读 `cfg()`，不要用 `createSelfExecTracker()` 时冻结的字段（index.js:405）。默认建议：mutation=enforce；run 线先 **audit 一版**，或 enforce + 阈值 4 + 窗口 10min（白名单是新增攻击面，别同时开最严）。
- **豁免（改）**：只在 `subagent/start`（parentSessionId）置位；pre-execute 的 5 处 `markDispatched` 改成只记 audit/握手，不解除。豁免 = 子代理活跃期间 + 结束后 10 分钟；不要"派过一次空活永久放行"。若 Boss 坚持整会话豁免，必须在文档里明写"空转派活是已知免费绕过"，不能声称 v2 修好了。
- **覆盖（补）**：`terminal_send`（text 字段）纳入 run；`ops_bash.script_path` 一律 RUN 且不算 read-only；`run_code` 含 `child_process/spawn/exec/eval/Function` → RUN（不是 read），含 fs 写 → MUTATION；纯 fs 读 → READ。这些是 v2 字面没写、但决定成败的边界。

## 6. 必加测试用例（建议 test/self-exec-v2.test.mjs）

1. A：连续 5 次 read/read_files/grep/glob 全 allow，计数不增。
2. B：2 条非白名单命令 allow，第 3 条 deny；第 4 条仍 deny；窗口过期后 allow。
3. B：命令之间插 read/todo_write/web_search 不清零（v2 语义）。
4. 派活：`subagent` 在 0/1/2 状态都不被计数、不被拒；`subagent/start`（parent 正确）后命令 allow。
5. 失败派活（[ROUTE] 非法 / 下游不启动）不清零、不豁免（与现状 1481 的行为相反，是本次要改的）。
6. 被拒调用不落账：deny 后状态不变；重试仍 deny；派活后 allow。
7. 白名单正例：`ls -la`、`cat f`、`git status --short`、`git diff --stat`、`git log --oneline -5`、`git -C repo status`、`cd repo && git status`。
8. 白名单反例：`git diff --output=x`、`git log --output=x`、`find . -delete`、`find . -exec rm {} ;`、`find . -fprint x`、`sed -n 'w x' f`、`awk 'BEGIN{system("x")}'`、`rg --pre x`、`GIT_EXTERNAL_DIFF=x git diff`、`git -c core.pager=x diff`、`echo $(rm x)`、`(rm x)`、`sh -c '(rm x)'`。
9. 重定向/管道/子 shell：`cat f 2>&1` 不算写、不误计；`cat f > g` 只算 mutation 路径 g、不增 B；`ls | tee f` 同。
10. `npm test` / `node build.js` 算 RUN 不算 READ；连续 3 次 deny；mutation 路径不变。
11. `run_code`：fs.writeFile → MUTATION；`child_process.execSync` → RUN；纯 `ops_read_files` → READ；`const w=f.writeFile; w()` → 至少 RUN（现状漏判）。
12. `ops_bash script_path` / `terminal_send` → RUN；`terminal_read` → READ。
13. `multi_edit.edits[]` 3 路径 → mutation 3 条，第 2 个不同路径 deny；`apply_patch` 多文件同。
14. 同一文件重复写 10 次只算 1 条；`./a.js`/`a.js` 归一为 1；Windows `A.js`/`a.js` 归一。
15. 双线：mutation 类调用不增 B；B 类调用不写路径；同时触线只记 1 条 mutation 事件。
16. 配置热改 threshold/window 立即生效；非法值回落默认；`/leader reset` 清窗口与 mutation。
17. 子代理会话不判；分类器抛异常时 fail-open 放行。

## 7. 残余风险（必须写进文档，不能当已解决）

- 软拒：只拒触线的那一次，前 2 次命令 / 前 1 个变更路径永远执行；一次调用内的循环/长脚本不受次数约束。
- 静态不可见：`child_process`/`eval`/动态 import/加密代码/`npm test` 等构建脚本写盘；`ops_bash script_path` 内容；`terminal_send`（若不加）；MCP/office/univer/mnemon 写工具（实测 `univer_sheet`/`mnemon_document_create` classify 为 null）。
- 计数在内存：宿主重启/插件重载清零（audit 台账仍在）；跨会话不共享。
- 白名单永远有漏：`git diff` 的 textconv、仓库 hooks、alias、pager 都可能执行外部命令；"只读命令"不等于"无副作用"。
- 结论：v2 可作为"减少主代理自执行、留下审计线索"的**软门禁**上线，但不能宣传为"阻止自执行"；按 §5 修完，重点补 §6 的 5/7/8/10/11/13 六组用例后再决定默认档。
