> **已作废 / OBSOLETE (2026-11-28):** This is a historical verification record describing the removed concurrency slider / soft cap / dispatch gate / default-model takeover. Do not implement from it. 本文为历史验证记录，描述的是被删除的并发滑杆 / 软限额 / 派活门禁 / 默认模型接管实现，勿据此实现。

# 独立验收：dsh-leader 0.2.4

- 验收人：verify-024（子代理，只读；本文件是唯一写入）。日期：2026-11-27。
- 基线：HEAD d3a8711（0.2.4），`git status` 干净；node v24.15.0 / npm 11.15.0。
- 自跑证据：`npm test` → tests **206** / pass **206** / fail 0 / duration **495ms**（exit 0，跑两遍同结果）；`node --check index.js`、`node --check client.js` 均 OK；单跑 self-exec 28、archive-idle 4、team-availability 16、dispatch-defaults 14 全 pass。测试不 import client.js，故另做客户端探针。
- 对抗探针（`C:/Users/MYCAIGC/tmp/verify024/`，不入库）：probe-classify / probe-harness / probe-extra / probe-client / probe-client2 / probe-shell-archive / probe-dupe2 / probe-team-route / probe-paths.mjs，全部直接 import 真实 `index.js` 与 `lib/self-exec.js`；宿主语义只读核对 app.asar（`tools/pre-execute` 签名、`SessionHeader`、`ResolvedToolSet.view`）。
- 结论：**NEEDS_FIX**。无崩溃、无死锁、206 测试全绿；0.2.4 四项新逻辑主路径均与声明一致，但 Windows 原生写命令漏判（F1）让「变更路径」闸门在本机可被常规命令绕过，归档定时器与手动关闭不互斥（F2）会重复归档，另有一处方括号动态成员漏判（F3）。

## 逐项判定（任务 1-2）

| # | 检查项 | 判定 | 证据 |
|---|---|---|---|
| 1 | 全量测试 / 语法检查 / 四个指定用例 | PASS | 见上；无 skip、无 cancelled。 |
| 2a | self-exec：连续读/跑第 3 次真拒、只对根会话、subagent/start 后放行 | PASS | 通过 `apply()` 真入口：read,read,read(2) → allow,allow,deny，第 4/5 次仍 deny（连击停在阈值-1，doc §3.2）；`agent.session.header.origin='subagent'` → 4 次全 allow；`subagent/start` 或派活放行后 4 次全 allow；`enabled=false` 全放行。 |
| 2a | 连击是否被任意非读工具清零 | 符合实现 | `todo_write`/`run_code`/`list_agents` 等一律清零（self-exec.js:1180-1188）；DOC §3.2「任何其它工具清零」已写明，属软拒定位，非崩溃。 |
| 2a | run_code 正则绕法：`fs['writeFile']` / `fs.promises.rm` / 包装器 | PASS | 两者均命中（probe-classify）；`bash -c`、`pwsh -Command`、`cmd /c`、`node -e`、`sudo`、`git -C` 解包后命中。 |
| 2a | 注释 / 字符串误报 | PASS | `// fs.writeFileSync(...)`、`/* fs.rm() */`、纯字符串、静态模板串 → 全部 null；`fs.open('a','w')` 命中、`'r'` 不命中。 |
| 2a | 写盘识别残余绕法 | **FAIL(F1/F3)** | Windows 别名与 cmd 内建写命令漏判；`fs['write'+'File']` 漏判。见失败项。 |
| 2b | archiveOnComplete 默认 true、unref、窗口 0 | PASS | config.js:26-27 默认 true/15min；subagent/end 后 30min 窗口无立即归档，timer 延迟 1800000ms 且 `unref()` 被调用；`reuseWindowMinutes=0` → 60ms 内归档一次，`stopActivity:true`。 |
| 2b | 启动扫描 persistedOnly 只处理上次进程记录 | PASS | 预置 runs.json(persisted-old) + apply 即归档该条；本进程 start/end 的 live run 在启动扫描中不被归档（0 次），随后 `archiveIdle('manual')` 才归档 1 条。 |
| 2b | /leader close --idle 三种情况 | PASS | registry 缺失 → 「已归档 0 个；失败 1 个」；活跃会话（endedAt=null）跳过，只归档已结束的；缺 session id → 记 degraded(`archive-idle-unresolved`) 并报「1 个缺 session id 已跳过」。 |
| 2b | 重复归档幂等 | **FAIL(F2)** | 自动归档后再 `close --idle` 会对同一 child 再归档一次；手动 `close <agent>` 不撤销已挂的定时器，窗口到点再归档一次。见失败项。 |
| 2c | teamNotice=auto 读不到开关 → 静态回退；on 时逐字不变 | PASS | 服务 isEnabled=true / 无服务但 toolSet 含 `team_task_create` → 注入文本与 `protocol.default.md.trim()` **逐字相等**；服务 false → 末尾 1 行指定英文；无服务无 toolSet → 静态回退句；`teamNotice=off` → 逐字相等。子代理上下文 → 空串。 |
| 2c | 第三方 agent_teams_* 命中但不开关 | PASS | 开关确认关时每「会话×工具」记 1 条 `team-unavailable` 且不 deny（同工具重复调用只 1 条，3 个不同工具 3 条）；开关开着不记。 |
| 2d | 声明对但 args 缺 model（enforce） | PASS | `[ROUTE] model=iq3_s effort=high` + args 无 model → deny（「实际参数未设置 model」）；补 provider/model/reasoning_effort 后 allow；[ROUTE] 缺声明但 args 对 → deny；`[ROUTE]` 整个缺失 + enforce → deny。 |
| 2d | subagent_fork / subagent_omp 是否误拒 | PASS | 两者按 `MODEL_ARG_TOOLS` 跳过实际层核对，只查声明；声明齐全时 allow（不因「没传 model」被拒）。 |
| 2d | 未接管时注入与旧版逐字一致 | PASS | dispatchModel/Effort 均空 → 注入 == 当前 protocol.default.md 原文（0.2.4 该文件本身改了 2 行行为说明，注入链路未加字）；audit 行不含 dispatchDefaults 字段；takeover 时精确追加 `【派活默认模型】…` 段，与 team 行顺序为「合同→接管段→团队行」。 |
| 2e | 设置页三块 / 无 textarea / 无合同块 | PASS | 受控渲染：嵌入卡片 3 个 block（状态摘要 / 总开关 / 子代理默认模型）；设置页多 1 个标题头（共 4 个 section 节点）。`textarea` 计数 0；合同正文从不渲染，只出现「合同文本只走文件」说明（client.js:5-8,41-42,543-550）。 |
| 2e | 样式无纵向拉伸 | PASS | 根 section：`display:flex; flexDirection:column; alignSelf:flex-start; width:100%; maxWidth:760`，无 flexGrow / 无 px flexBasis；`sectionText` 已去掉 flex 简写（client.js:179,190-193）。 |
| 2e | 状态摘要 enabled/globalOverride 语义 | PASS | enabled=true,globalOverride=false → 「Active · 出厂默认 · 42 lines」；enabled=false,globalOverride=true → 「Off · runtime override · User override …」；enabled=true,globalOverride=true → 「Active · runtime override」（globalOverride 只追加、不翻转）。/state 侧 enabled=有效全局开关、globalOverride=/leader on|off 运行期覆盖（index.js:488-495,528-543；http-api.js:239-245）。 |
| 2e | locale 切换 | PASS | `zh-CN`/`zh-TW` → 「Leader 合同」；`en-US`/`fr-FR` → 「Leader Contract」；label 是函数，locale 快照变化后随之切换（client.js:152-155,589-615）。 |

## 失败项

### F1（P2，高影响）Windows 原生写命令漏判 → 变更路径闸门可绕过
- 位置：`lib/self-exec.js:39`（SHELL_TOOLS 含 `pwsh`）、`:137`（ALL_TARGET_COMMANDS 只有 touch/mkdir/rm/rmdir/tee）、`:140-142`（LAST_TARGET 只有 cp/mv/ln/chmod/chown/rsync/install/truncate）、`:145-149`（PS_WRITE_CMDLETS 只有 remove-item/set-content/… 全名，无别名）。
- 现象：`classifyMutation('pwsh',{command:'del a.txt'})` → **null**；`copy`、`move`、`ren`、`md`、`rd`、`cmd /c del`、`cmd /c copy` 全部 null；而 `Remove-Item`/`Set-Content`/`Out-File`、bash 的 rm/cp/mv/touch/dd/sed -i 正常命中。本机仅 Windows，`del`/`copy` 是最常见写法，等于 mutation 线在这条通道失效。
- 最小复现：`node -e "import('file:///G:/dsh-leader/lib/self-exec.js').then(m=>console.log(m.classifyMutation('pwsh',{command:'del a.txt'})))"`（打印 null，期望 mutating=true）。
- 修法：给 pwsh 加别名映射（del/erase→remove-item，copy/cp→copy-item，move/mv→move-item，ren/rename→rename-item，md/mkdir→new-item -ItemType Directory，rd/rmdir→remove-item），cmd 内建写命令（del/erase/copy/move/ren/md/rd）加入 ALL_TARGET/LAST_TARGET；补对应单测。

### F2（P3）归档不幂等：定时器与手动关闭互相不撤销
- 位置：`index.js:776-788`（scheduleArchive 建 timer，未按 childId 记录/撤销）、`:750-773`（archiveChild 成功后不动 runs、不清 timer）、`:886-889`（只有 archiveIdle 成功后才删 run）、`:1580-1586`（close --idle 走 archiveIdle）。
- 现象 1：`reuseWindowMinutes=0` 自动归档后执行 `close --idle` → 同一 child 被归档**两次**（probe-shell-archive：afterTimer=['child-z']，afterCloseIdle=['child-z','child-z']），命令仍报「已归档空闲子代理 1 个」。
- 现象 2：subagent/end 已挂 timer 后手动 `close child-a` → 立即归档一次，窗口到点 timer 再归档一次（probe-dupe2：afterManual=['child-a']，afterTimer=['child-a','child-a']）。宿主对已归档会话通常幂等，但 audit 多一条、archivedCount 虚高；若宿主按「未知会话」报错则变成 failed+degraded。
- 最小复现：`node C:/Users/MYCAIGC/tmp/verify024/probe-dupe2.mjs`（看 manualThenTimer.afterTimer 含两条 child-a）。
- 修法：state 里按 childId 存 timer，archiveChild 成功（含手动 close）后 clearTimeout 并从 runs 删除；scheduleArchive 前先清同 id 旧 timer；archiveIdle 对同 id 去重。

### F3（P3）`fs['write'+'File']` 字符串拼接成员漏判
- 位置：`lib/self-exec.js:489-517`（bracketCall 引号分支取到成员名后强制要求紧跟 `]`，遇 `+` 直接返回 null，整条调用被跳过；设计 §7 声称「其余成员（含动态变量名）按变更类调用计」）。
- 现象：`classifyMutation('run_code',{code:"fs['write'+'File']('a.txt','x')"})` → null；`fs[name]('a.txt')`（动态变量）与 `fs['writeFile']` 均命中，只有拼接式漏掉。
- 修法：引号分支读完后若不是 `]`，回退到「未知成员 → 按变更类调用计」；补一条拼接用例。

## 误报清单（怀疑过、实测正常）
- 「注入在开关 on 时不逐字」：不成立——三路探测（服务 true / 工具可见 / teamNotice=off）全部与 protocol 原文逐字相等，子代理为空串。
- 「subagent_fork / omp 被默认模型接管误拒」：不成立——只查声明层，声明对即 allow。
- 「启动扫描会误归档本进程 live run」：不成立——persistedOnly 只挑 `persisted:true`；同 id 重新 start 时旧 persisted 记录还会被删（index.js:902-908）。
- 「窗口 0 或 registry 缺失时 close --idle 报错/抛异常」：不成立——返回 success 文案并计入 failed，不抛。
- 「缺 session id 的 runs 会崩」：不成立——跳过并记 `archive-idle-unresolved` degraded。
- 「设置页重新出现 textarea/合同块或纵向拉伸」：不成立——受控渲染 0 textarea、0 合同正文，根容器 alignSelf:flex-start 且无 flexGrow。
- 「read-run 会把子代理也拦」：不成立——宿主 pre-execute 的 exec.agent 带 `session.header`（app.asar 内 `agent.session.header.origin` 多处实证），子代理被正确跳过；无 header 的合成上下文才会按根处理（fail-open 设计）。
- 「team-unavailable 会重复刷日志」：不成立——同工具重复调用只记 1 条。

## 残余风险（已在 docs/SELF-EXEC-DESIGN.md 声明，非本轮 bug）
- 连续读/跑可被任一非读工具（含 `run_code`、`todo_write`）清零；`run_code` 自身不做 read-run 计数——只 deny 单次调用的软拒定位（§7、§8）。
- 写盘识别是正则启发式：`const {writeFileSync:w}=fs; w(...)`（解构改名）、`require('child_process').execSync('echo > f')`、模板插值 `${fs.writeFileSync(...)}`、`fs['write'+'File']` 均漏判；shell 变量路径/更深包装器/`terminal_send` 打字同样是盲区（§8，F3 属其中可低成本修的一条）。
- 同一文件用「相对 + 绝对」两种写法各写一次会被判成 2 条路径而拒（F4 有意不猜 cwd，§7）。
- `reuseWindowMinutes` 同时是「路由复用窗口」和「完成后归档延迟」，设 0 = 结束即归档；设置页已不暴露该键，语义耦合建议在文档/提示里写明。
- 归档去重只依赖 host 对「已归档会话」的幂等；F2 未修前，自动归档后再 close 会多一次调用与一条 audit。
- 检测状态在内存：宿主重启/插件重载后计数清零（audit 台账保留历史）。

## 复现资产
`C:/Users/MYCAIGC/tmp/verify024/`：probe-classify.mjs（分类矩阵 44 例）、probe-harness.mjs（39 项 behavior）、probe-extra.mjs（闸门边界）、probe-paths.mjs（路径写法）、probe-shell-archive.mjs（F1 别名 + 重复归档）、probe-dupe2.mjs（F2 手动+定时器）、probe-team-route.mjs（团队审计/缺 ROUTE）、probe-client.mjs / probe-client2.mjs（渲染/locale）。
