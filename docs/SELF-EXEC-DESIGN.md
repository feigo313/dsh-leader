# 主代理自我执行检测（selfExecCheck / selfExecReadRun）设计 v2.2

版本：dsh-leader 0.2.x（门禁 v2.2）。实现：index.js（pre-execute 挂钩 + 分类互斥判定）+
lib/self-exec.js（纯判定模块）。核验输入：docs/DESIGN-SELFEXEC-V2.md（v2 结论 NEEDS_FIX）。

v2.2 只改一件事：**派活类 run_code 视为 dispatch**（修窗口满后无法派活的死锁），分类/阈值/豁免
其余口径与 v2.1 相同。

配置：selfExecCheck = off | audit | enforce（默认 enforce）；selfExecReadRun 同档位（默认 enforce）；
selfExecRunThreshold（默认 3）、selfExecRunWindowMinutes（默认 10）走 DEFAULT_CONFIG /
normalizeConfig / runtime-config 白名单 / GET /dsh-leader/api/state，全部可热改。

## 1. 问题

合同把「实现类工作交给子代理」写成文字约束，但主代理完全可以不派活、自己读文件、跑命令、改文件。
routeGate 只审「派活时的 [ROUTE] 头」，对「根本没有派活」这件事不可见。本检测补上可观测、可拦截的触发规则。

v1 有两个致命问题，v2.1 一并修掉：

1. 豁免看「派活调用被放行」→ 写一个格式合法的 [ROUTE] 空转派活即可整会话永久豁免；
2. 「连续读/跑」按整会话连击计，读文件也计数，正常勘察必误伤，且第 3 条后永久拒绝。

## 2. 生效范围与豁免（只认真实派活）

- 仅根会话：沿用 index.js 的 isRootSessionContext（origin=subagent、delegationDepth>0、
  parentSession/parentSessionId 均判非根；缺少 header 时按根处理，宁可观测不漏）。
- 取不到 session id 时不判定（避免跨会话串号）。合同 enabled=false 或 /leader off 时不判定。
- **豁免只认宿主真实的 subagent/start**：事件里 parentSessionId 匹配本会话才置位。
  - 子代理活跃期间豁免（写、跑都不判、不计数）；
  - 最后一个 subagent/end 之后再给 10 分钟宽限（SELF_EXEC_DISPATCH_GRACE_MS），之后恢复计数；
  - 同一子会话重复 start 不重复计数；没有对应 start 的 end 不产生宽限（宿主重载插件后
    观测不到 start 时，不拿 end 当豁免凭据）。
- **[ROUTE] 派活调用本身永远不计数、不被拦**（pre-execute 先分流），但只进审计计数
  （selfExecStats().dispatched），不再置豁免位。空转派活因此不再是免费绕过。
- **派活类 run_code 视为 dispatch（v2.2）**：run_code / code / python / node 等代码工具的载荷里
  出现对派活工具的字面调用（tools.subagent / tools.subagent_fork / tools.subagent_omp、
  tools.agent_teams_create 等 agent_teams_* 派活族、tools.team_task_create、tools.ralph）时，
  整次调用按 dispatch 处理：不计数、不拦、不占 run 窗口；但只进审计计数（dispatched），
  **不置豁免位**——豁免仍只认宿主真实 subagent/start，空转派活仍是免费绕过。
  修的是死锁：窗口已有 2 次 run 时，带派活的 run_code 会被当成第 3 次 run 拒掉，主代理想派活
  反而被锁死。载荷同时含写盘时仍按 mutation 判（写盘优先）。
- 被拒的调用不落账：拒绝后窗口计数不变，重试仍拒；读文件、其它工具与派活照常可用（无死锁）。

## 3. 分类：互斥（mutation > run > read）

一次调用只属于一个分类（lib/self-exec.js 的 classifySelfExec），不会双线计数、也不会互相放大。

判定顺序：

1. **dispatch**：subagent / subagent_fork / subagent_omp，以及载荷里调派活工具的代码工具
   （v2.2，见 §2）→ 不计数、不拦、不记账（除派活计数）；
2. **read**：read/read_image/read_files、ops_read_*/ops_stat/ops_grep/ops_glob/ops_diff、
   grep/glob、list_*/get_*/search_*/find_ 前缀、web_fetch/web_search/research、terminal_read 等
   → **免费**：不计数、不清零、不拦；
3. **mutation**：写工具、任意参数里的 file_path/filePath 或真值 write、shell 写盘、run_code 的
   fs 写盘 → 走 §4；载荷同时写盘时优先于载荷派活（mutation > dispatch）；
4. **run**：shell / bash / ops_bash / pwsh / sh / zsh、terminal_send，以及未判 mutation 的
   run_code / code / python / node 等代码工具 → 走 §5；
5. **other**：其余工具（todo_write、render_ui、agent_teams_* 等）→ 不计数、不清零。

读调用之所以「不清零」：v2.1 的 run 线是时间窗口而不是连击，清零语义已无意义；只看窗口里
放行过几次 run。

## 4. mutation 线（阈值 2 个不同路径）

识别口径（classifyMutation，0.2.x 全部保留并补 v2.1 收口）：

- 已知写工具（write/edit/multi_edit/apply_patch/patch/create_file/delete_file/move_file/copy_file、
  ops_* 写变体）；任意非只读工具的 args 含 file_path/filePath，或 write 参数是 true / 非空字符串 /
  非空数组 / 非空对象（空值都不算）。
- **嵌套参数（v2.1）**：multi_edit / apply_patch 的 edits[]、hunks[]、patches[]、changes[] 里每个
  条目的 path / file_path / filePath 都收集。
- **补丁正文（v2.1）**：patch / patch_text / patchText / diff / input 字段按行解析文件头——
  成对的 `--- a/x` + `+++ b/x`（单独出现的 +++ 视为新增内容行，不认；重命名只记目的路径）、
  `*** Add/Update/Delete File:`、`*** Move to:`、`rename to`、`diff --git a/x b/y`；剥掉 git 的
  a/ b/ 前缀，跳过 /dev/null。
  于是一次 apply_patch 改 3 个文件算 3 条路径。
- run_code / python / node 等代码工具按代码正文识别：fs / fsSync 成员写方法、fs.promises 写方法、
  `require('fs')` / `require('node:fs')` 的显式写方法接收者，以及 fs['writeFile']（方括号成员；相邻
  字符串字面量先 + 折叠）、fs.open(path,'w')、Path().write_text()、shutil.copy、os.remove、
  open(path,'w') 等已支持 API。任意裸 `writeFile(...)` 函数名不再推断为 fs 写盘。
  `eval(...)` 的首个静态字符串实参，或 `Function(...)` / `new Function(...)` 的最后一个静态字符串
  实参若含可识别的写盘 API，保守按 mutation + 未知路径计；普通字符串和注释不算执行代码。
- shell 里的明显写盘：重定向 > / >> / &>（引号感知；目标是变量时算「写盘但路径未知」）、tee、
  sed/perl -i、truncate、dd of=、touch/mkdir/rm/mv/cp/ln/chmod/chown、git apply/checkout/...、
  PowerShell Set-Content/Out-File 与 Windows 别名（del/erase/copy/move/ren/md/rd）、cmd /c 内建命令；
  包装器先解包（bash -c、cmd /c、pwsh -Command、node -e、python -c、sudo/env/xargs/nohup/time、git -C）。

计数：按「不同路径」累计（normalizeMutationPath，不复用 normalizeScope）：

- 反斜杠统一正斜杠、去 ./ 与空段、去尾斜杠；有效 UNC 路径保留 `//server/share` 根及其网络路径语义；
- **Windows 路径折叠大小写（v2.1）**：process.platform=win32 时全部转小写；其他平台上盘符 /
  UNC / 含反斜杠的 Windows 形状路径同样折叠；A.js 与 a.js 归一为同一条（旧版「保大小写」作废）；
- 不按会话 cwd 解析相对路径（绝对与相对各算一条）；跨盘符不合并；
- 两点段只在前面有真实段时词法抵消（../x.js 与 x.js 分开）；
- 同一文件反复改只算 1 条；一个调用命中 N 个新路径算 N 条；解析不出路径的变更调用每次折算
  1 条未知路径。

第 2 条不同路径的调用触线：audit 放行并记事件（每新增一个不同路径记 1 条）；enforce 直接拒绝
这次调用（直到出现 2 条路径为止，主代理最多只改到 1 个文件）。

## 5. run 线（滑动窗口，无命令白名单）

- 计数单位：**调用**。shell / pwsh / ops_bash / terminal_send / run_code（未判 mutation）各计 1 次。
  **没有命令白名单**——npm test、git status、node build.js 一样计数（白名单本身就是新攻击面：
  git diff --output=x、find -delete、sed w、rg --pre 都能夹带写盘）。
- 窗口：每会话维护放行时刻列表，判定前先剪掉 `<= now - windowMs` 的条目；窗口内第
  selfExecRunThreshold 次（默认 3）触线。窗口过期自动恢复（自愈），不依赖任何工具清零。
- enforce 拒绝触线的那次调用，且**不落账**（计数停在阈值-1）；audit 每个窗口只记首条。
- 读调用不进窗口，也不清窗口；其它工具同样不影响窗口。

## 6. enforce 语义、事件与死锁

- 只 deny 当前这一次工具调用，不改参数、不摘工具、不引入物理限制；deny 后模型仍可调用任意工具。
- 派活工具在 selfExecGate 之前分流，从不被检查/拒绝 → 不存在「必须先派活才能解锁、但派活被拒」
  的死锁；**被拒后仍可派活**（测试断言）。v2.2 起派活类 run_code 也按 dispatch 放行，窗口满时
  仍能通过 run_code 派活；这只解除死锁，不解除门禁（派活本身不计数，也不豁免）。
- 无豁免时窗口满 10 分钟自愈；另有 /leader reset（清本会话计数）与 /leader off / 配置三档出口。
- 异常只写 degraded、放行工具（fail-open）。

事件（audit.jsonl，event=self-execution，只新增、不改旧字段）：

    { event, kind: 'mutation'|'run', gate: 'audit'|'enforce', tool, session, ok, denied,
      count, distinctPaths?, paths?, threshold?, windowMs?, windowStart?, tools, recentTools,
      dispatched, ts }

- mutation：count = 已放行的变更调用数；distinctPaths = 触线后的路径数；paths = 路径样本（≤5）。
- run：count = 本次在窗口里的第几次；threshold / windowMs / windowStart 描述判定窗口；
  tools = 窗口内的 run 工具序列（≤6）。
- dispatched = 本会话「派活调用被放行」的累计次数（仅审计参考；不再决定豁免）。
- audit 只记触线：mutation 每新增一个不同路径记 1 条；run 每个窗口只记首条；enforce 每次拒绝记 1 条。

## 7. 配置与暴露

- DEFAULT_CONFIG：selfExecCheck='enforce'、selfExecReadRun='enforce'、selfExecRunThreshold=3、
  selfExecRunWindowMinutes=10。normalizeConfig 只接受 off/audit/enforce（trim+小写）与正数，
  非法回落默认；未知键照旧保留。
- runtime-config 白名单校验四个键；GET /dsh-leader/api/state 返回 selfExecCheck /
  selfExecReadRun / selfExecRunThreshold / selfExecRunWindowMinutes；PATCH /config 热改（无需重启）。
- /leader reset 清空本会话的 mutation 路径、run 窗口与豁免状态。
- 拒绝理由写清：第几次 / 阈值 / 窗口分钟数，以及三个出口（派活、/leader reset、调档）。

## 8. 误伤边界（明确不判）

- 判不到的方法：os.system / subprocess / execSync 之类「代码里再开子进程」的载荷、动态 import、
  编码/加密后的代码、原生插件、terminal_send 里敲的内容、npm/pnpm install、docker、构建工具
  产物：静态不可见，不判。eval / Function 构造只检查静态字符串中的已知写 API；变量引用、含非
  字面量项的拼接或运行期计算出的源码不追踪。
- 只读工具参数里的 path 不算变更；read/read_*/ops_read* 等前缀豁免。
- 代码里取不到静态路径的写盘统一按「一次调用 = 一条未知路径」折算，不编造路径。
- heredoc 正文按数据处理（cat > f <<'EOF' 只算 f）；shell 注释里的重定向与写命令不算。
- sed -i 只取最后一个非选项 token；多目标命令可能只记一个（计数偏少）。
- 命令内的多次动作（`a; b; c`、run_code 里循环写 10 个文件）都按**一次调用**计；这是 v2.1 的
  已知残余，见 §9。
- **非文件类写工具不判**：mnemon_*（记忆）、univer_*（文档/表格/幻灯片）、mcp_*（第三方 MCP）、
  schedule_*（定时任务）都不写工作区文件，按 other 分类不计；它们改的是宿主侧状态，不在本门禁范围。
- **前缀兜底可能放过来写工具**：READ_ONLY_PREFIXES（read_ / ops_read / get_ / list_ / search_ / find_）
  按名字判读，第三方同名后缀的写工具会被当只读（免费）——名单外工具的已知代价；要收紧就把它显式
  加进 READ_TOOLS / READ_ONLY_TOOLS，而不是去掉前缀兜底。
- 子代理与嵌套会话完全不判。

## 9. 残余风险（不能当已解决）

- 软拒：只拒触线的那一次，前 threshold-1 次 run / 前 1 条 mutation 路径永远执行；一次调用内的
  循环或长脚本不受次数约束（计数单位是调用，不是动作）。
- 静态不可见：shell 内嵌脚本（ops_bash script_path 内容）、terminal_send 打字、构建脚本写盘、
  MCP/office/univer/mnemon 写工具。
- 路径归一不解析 cwd：绝对与相对路径各算一条，可能把同一文件算成两条（偏严）；也可能把
  a/ b/ 前缀误当 git 约定剥掉（偏松，仅在补丁正文里）。
- 计数在内存：宿主重启/插件重载清零（audit 台账仍在）；跨会话不共享。
- **相对/绝对同文件算两条**（F1）：路径归一不解析 cwd，`src/a.js` 与 `G:/repo/src/a.js` 算两个
  不同路径，可能把同一个文件误算成 2 条而提前拒；Windows 上同一文件的大小写写法已归一。
- **豁免可被真实但琐碎的派活换取**（F3）：派一个立刻结束的子代理即可拿到活跃期 + 10 分钟宽限，
  这段时间自执行不受限；这是「豁免只认真实派活」口径的代价，换来的是空转 [ROUTE] 不再免费。
- **派活类 run_code 只认实际的成员调用（v2.2）**：`tools.<name>(...)`、`tools?.<name>(...)`、字面
  方括号成员调用及其 `?.()` 可选调用会归 dispatch；只取值或赋值（例如 `const x = tools.subagent`）
  不会豁免 run。动态拼名（tools['sub' + 'agent']）、解构后再调用（const { subagent } = tools;
  subagent()）仍不可识别；反之，字面调用即使不可达（if (false) ...）也会按 dispatch 处理。静态
  可达性不可判定，这是「防死锁优先于堵绕过」的口径代价。
- **动态源码与未知路径**：eval / Function 构造中的静态字符串若含已知写盘 API 会折算 1 条未知路径；
  Function 构造体即使之后没有被调用也会保守计入。普通字符串/注释不会计入；由变量引用、非字面量
  拼接或运行期计算组装的源码无法静态追踪。
- 只 deny 单次调用，不阻止换工具继续，属于软门禁定位。

## 10. 测试

test/self-exec.test.mjs（v2.1 追加 11 组）：分类互斥、read 免费、窗口第 3 次拒、audit 每窗口
只记首条、其它工具不清零窗口、空转 [ROUTE] 派活不豁免、真 subagent/start 后放行、end 后
10 分钟宽限与到期恢复、没有 start 的 end 不产生宽限、窗口过期自愈、apply_patch/multi_edit
多路径（3 文件 = 3 路径）、mutation 与 run 互斥（写盘不占 run 额度）、terminal_send 计数、
无命令白名单（git status/npm test 一样计数）、被拒不计数、/state 暴露窗口配置。

v2.2 追加 5 组：载荷派活分类（subagent 三兄弟 / agent_teams_* / 方括号字面形态；字符串与注释里
提到名字不算）、窗口 2 次 run 后 run_code 派活放行且窗口不变、纯 run_code 仍计 run 且第 3 次拒、
派活 + 写盘按 mutation（两条路径仍触线）、空转派活类 run_code 不授予豁免（dispatched 记账、
窗口不变、随后 run 仍拒）。新增定向回归覆盖：派活属性引用 vs 实际调用、eval / Function 动态写盘、
普通 writeFile 同名函数、Windows UNC 与 POSIX 根路径归一。
