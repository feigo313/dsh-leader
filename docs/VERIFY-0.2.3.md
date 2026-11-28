> **已作废 / OBSOLETE (2026-11-28):** This is a historical verification record describing the removed concurrency slider / soft cap / dispatch gate / default-model takeover. Do not implement from it. 本文为历史验证记录，描述的是被删除的并发滑杆 / 软限额 / 派活门禁 / 默认模型接管实现，勿据此实现。

# 独立验收：dsh-leader 0.2.3 代码与逻辑审计

- 验收人：verify-023（子代理，只读；本文件是唯一写入）。日期：2026-11-27。
- 基线：HEAD fb662b4（0.2.3 产品提交 a7a98de；其后 fb662b4 只改 AGENTS.md / CHANGELOG*，产品文件哈希未变）。工作树审计时为干净。
- 自跑证据：npm test -> tests 174 / pass 174 / fail 0 / duration 449ms（exit 0，测试不 import client.js）；node --check 对 index.js、client.js、lib/*.js 全部通过；node v24.15.0。
- 探针（临时目录，不入库）：C:/Users/MYCAIGC/tmp/verify023-probe.mjs、verify023-probe2.mjs、verify023-probe3.mjs，直接 import 真实 lib/self-exec.js 与 index.js。
- 宿主语义对照（只读 app.asar 源码）：ptc.ts:520-530/597（run_code 子调用带 agent 走同一个 prepare 流水线）、pipeline.ts:158（exec.arguments 深冻结）、dsh-agent/src/index.ts:215（Agent.id 即 SessionId）。
- 结论：**NEEDS_FIX**。无崩溃、无死锁、174 测试全绿；但 0.2.3 的两个卖点都有实质缺陷：默认模型「接管」不改变真实派发参数（F1）；run_code 直接 fs 通道的写盘识别可被常见写法绕开并会误报（F2/F3）。默认 selfExecCheck=enforce 下，F3/F4 的误报会拒掉合法调用。

## 逐项判定（任务 1-6）

| # | 检查项 | 判定 | 证据 |
|---|---|---|---|
| 1 | self-exec.js 变更识别 / 路径归一 / 同路径去重 / 连续读跑 / 未知路径折算 | FAIL | 37 例分类器探针：fs['writeFile']、动态方法名、fs.promises.rm、fs.cp、os.system、subprocess.run、pwsh -Command、bash -c、cmd /c、python -c、node -e、sudo rm、git -C 全部 null（漏判）；代码注释或字符串里出现 fs.writeFileSync( 即判 mutation（误报）；模板字符串路径取不到 -> 同文件两次写被折成 2 条未知路径；../x.js 与 x.js 归一成同一路径（漏计），src/a.js 与 G:/repo/src/a.js 算 2 条（误计）。已核实**不是**漏判：run_code 里的 tools.write / tools.edit / tools.ops_bash 会被宿主 PTC 子调用带 agent 走同一 pre-execute（ptc.ts:520-530,597），分类器 null 不影响宿主拦截；直接 import('node:fs') 在本机 run_code 沙箱实测可用（existsSync 成功），正则才是唯一防线。 |
| 2 | index.js pre-execute 顺序 / markDispatched 触发点 / 被拒调用计数 / 异常降级 | PARTIAL | 顺序正确：非派活先过 selfExecGate（index.js:1131-1134），派活工具永不被该闸检查（无死锁）；deny 在 commit 之前返回（index.js:1031-1067 vs 1071），代码路径与 enforce 单测（test/self-exec.test.mjs）确认被拒不落账、stats 不变。缺陷：!parsed.ok 的放行分支（gate=audit；或 gate=off + 接管 audit）直接 passThrough，不调 markDispatched（index.js:1155-1188）。探针 gate-audit-malformed-route -> allow / dispatched=0；routeGate=off + dispatchModelRequired=audit -> allow / dispatched=0（probe3）。异常 catch 返回 {kind:'allow'} 而不调 next（index.js:1330-1333），会跳过后续插件的 pre-execute 监听（宿主是 waterfall）。 |
| 3 | dispatch-defaults 与 index.js 对账 / 注入逐字一致 / audit-enforce 语义 / 大小写 / provider-model 组合 | PARTIAL | 未接管时注入逐字不变：单测 test/dispatch-defaults.test.mjs:137-145 通过，探针 appendDispatchDefaults(protocolText(), {}) === protocolText()。声明对账语义正确：缺声明 / 写错在 enforce 下 deny，audit 只记 dispatchDefaults；[ROUTE] 整缺按全缺处理（probe2 missing-route-off-enforce deny）；字段大小写不敏感（EFFORT=HIGH 通过，parser 键统一小写 lib/route.js:84）。缺陷：默认模型不写实际派发参数（F1）；dispatchModelRequired 只校验文本，实际 args 由另一个默认 audit 的 routeModelCheck 管，两个匹配器口径不同（默认 modelMatches 宽松、reconcileRouteModel 严格），声明全写 + 实参只给裸 model 会被 routeModelCheck=enforce 拒（probe2 declared-full-actual-bare deny）。 |
| 4 | lib/config.js 默认值与归一化 | PASS（有 caveat） | 默认值符合 0.2.3：selfExecCheck=enforce、selfExecReadRun=audit、dispatchModel/Effort=null、dispatchModelRequired=off（config.js:9-31）；未发现 enforce->audit 的危险降级；非法 selfExecCheck 静默升级为 enforce（config.js:93-97,141），非法 routeGate 回落 audit，超长 dispatchModel 静默变 null（config.js:100-105,143）——都不报错，手改 config.json 写错时行为会静默改变。 |
| 5 | lib/http-api.js（/models 降级、PATCH 白名单、/state 字段） | PASS | GET /models 读不到时 200 + source=unavailable + degraded=true，runtime 侧只记一次 degraded（单测 dispatch-defaults.test.mjs:225-241）；PATCH /config 白名单拒绝未知键、超长 dispatchModel、非法 effort、非法 required（test:268-308）；/state 暴露 selfExecCheck/selfExecReadRun/dispatchModel/dispatchEffort/dispatchModelRequired/globalOverride 等（http-api.js:239-273）。Caveat：/state.lines 只算协议文件（http-api.js:246，实测 75 行），而 /leader status 的 lines 含接管段（index.js:514，接管时 77 行），两个口径不一致。 |
| 6 | client.js 四块页面 / 合同三态 / dispatch 置灰 / locale / 残留探针 | PASS（F6 除外） | 四块确实只渲染状态摘要、总开关、子代理默认模型与思考等级、合同文本；被撤掉的 routeGate/routeModelCheck/selfExec/parallel/数字项无控件（grep 无渲染点）。合同三态已实现：加载中 / 空文本提示 editor.blank / 有文本 textarea（client.js:621-625）。/state 缺 dispatch 字段时 select 置灰并显示重启提示（client.js:542-607）。locale：LocaleBound 订阅 ctx.locale，t 读 langRef，切换会重渲染（client.js:700-714）。无 TEMP/probe 残留；但有死代码（F8）。本项为静态核对，未跑宿主 UI。 |

## 失败项（id / 严重度 / 位置 / 复现 / 修法）

| id | severity | file:line | 复现与证据 | 修法 |
|---|---|---|---|---|
| F1 | 高 | index.js:1215-1234；lib/dispatch-defaults.js:55-64；client.js:62；CHANGELOG.md:11 | 默认模型「接管」完全不改派发参数：preExecute 只读 exec.arguments.prompt 做声明比对，从不设置 provider/model/reasoning_effort（宿主 pipeline.ts:158 把 arguments 深冻结，插件也改不了）。探针 takeover-enforce-declared-but-no-args：config {dispatchModel:openai/gpt-4o, dispatchModelRequired:enforce}，prompt 声明 model=openai/gpt-4o，args 不带 model -> allow，子代理仍继承父模型；routeModelCheck 侧只记 mismatches actual=null（默认 audit 不拦）。默认 dispatchModelRequired=off 时连声明都不查，注入段只是提示。UI 文案 "Overrides the model and reasoning effort for subagents" 与事实不符。 | required=enforce 时同时校验实际 args 的 provider/model 与 reasoning_effort 等于默认（或 dispatchModel 非空时强制 routeModelCheck=enforce）；注入段明确要求派发时把 provider/model 与 reasoning_effort 传给工具；把 client/CHANGELOG 的「接管」降级为「默认声明要求」，或在文档写明必须同时开 routeModelCheck=enforce 且模型必须传参。 |
| F2 | 中高 | lib/self-exec.js:48-55,352-362 | run_code 直接 fs 通道的常见写法漏判（本机沙箱实测 node:fs 可 import）：fs['writeFile']('a','x') -> null；const m='write'+'File'; fs[m](...) -> null；await fs.promises.rm('a') -> null；fs.cp('a','b') / fs.promises.cp -> null；os.system('rm a') -> null；subprocess.run(['cp',...]) -> null。shell 侧：pwsh -Command "Set-Content ..."、bash -c 'echo x > f'、cmd /c "echo x > f"、python -c "open(...)"、node -e、sudo rm -rf、git -C /g/repo checkout -- f 全部 null。CODE_WRITE_RES 只认点号直呼 API 且表里缺 rm/cp；analyzeCommand 只认段首命令，不展开 wrapper；git 子命令读 rest[0]，遇全局选项失效。 | 正则补 fs.promises. 前缀与 rm/cp、方括号索引、动态方法名；shell 先递归解包 bash/sh/zsh -c、cmd /c、pwsh/powershell -Command、sudo/env/xargs，git 跳过 -C/--git-dir/-c 后再取子命令；CHANGELOG 把「closing the bypass」改成「覆盖常见写法」。 |
| F3 | 中 | lib/self-exec.js:48-55,57,197,352-362；index.js:1026-1028 | 误报：run_code 的注释 // use fs.writeFileSync(path,data) 或字符串 "call fs.writeFileSync('x')" 即判 mutation（探针 rc-comment / rc-string-literal，paths=[]，每次按 1 条未知路径计；两次此类程序在 enforce 下第 2 次被拒）。classifyMutation('custom',{write:''}) 与 {write:0} 也判 mutation（self-exec.js:197 只排除 false/null/undefined）。shell：echo "a; rm -rf x" 被拆出 rm 段并得到假路径 x"（探针 echo-semicolon）。去重失效：fs.writeFile(`notes/a.txt`, x) 两次 -> 每次 paths=[] -> 同文件算 2 条未知路径，enforce 第 2 次拒。PS 的 Copy-Item a.txt b.txt 取到源 a.txt（路径归属错）。 | 代码扫描先去注释/字符串再匹配，或要求命中处在可执行上下文；write 真值改 Boolean；shell 先遮蔽引号段再按 ;&| 分段；CODE_STRING_RE 支持反引号；模板字符串路径至少归一后去重；PS 的 Copy/Move 取 -Destination。 |
| F4 | 中 | lib/self-exec.js:145-150；lib/slices.js:25-40 | 路径归一是为写入范围前缀设计的，不是文件路径：write src/a.js 后 write G:/repo/src/a.js -> distinctPaths=2（同一文件误计，第 2 次会被 enforce 拒）；write ../x.js 后 write x.js -> distinctPaths=1（不同文件漏计，永远不触线）；A.js 与 a.js 在大小写敏感文件系统上算 1 条（漏计）。 | 记录 mutation 路径前按会话 cwd 解析绝对/相对（统一成绝对路径），.. 越界保留标记；仅 win32 折叠大小写；或为 mutation 单独实现路径归一，不复用 normalizeScope。 |
| F5 | 中低 | index.js:1155-1188,1112-1119 | dispatch 被放行却不算已派活：routeGate=audit（默认）+ 无 [ROUTE] 的 subagent -> allow，selfExecStats().dispatched=0（probe1 gate-audit-malformed-route）；routeGate=off + takeover audit 同样（probe3）。若宿主某路径不发 subagent/start（或下游 hook 最终拒绝该派发），本会话将持续累计 selfExec 并在 enforce 下拦截。 | 该分支 return 前调用 markDispatched(sessionId)，与 index.js:1112 注释「派活放行即视为已派活」一致。 |
| F6 | 低 | client.js:559-560；index.js:472-475 | 根会话执行 /leader on 后（globalTouched=true 且 enabled=true），设置页摘要走 globalOverride===true 分支显示 summary.globalOff（"全局关闭/Globally off"），与真实 enabled=true 相反；globalOverride 只表示被运行期覆盖，不表示关闭。 | 仅当 enabled===false && globalOverride===true 才显示 globalOff；或在 /state 增加 globalOverrideValue。 |
| F7 | 低 | docs/SELF-EXEC-DESIGN.md:4,65-67,74-75；README.md:125；docs/DISPATCH-MODEL.md:59-68；CHANGELOG.md:12 | 设计文档仍写默认 audit、非法回落 audit、设置页可改 selfExecCheck（实际默认 enforce，设置页已撤控件）；§7 仍说 run_code/node:fs 不判（0.2.3 已按正则判）；README 示例 lines:73，实际 protocol.default.md 75 行；DISPATCH-MODEL 要求设置页新增 dispatchModelRequired/selfExecCheck/selfExecReadRun 下拉，实际只有四块；CHANGELOG「closing the bypass」与 F2 不符。 | 按实现改文档；把 CHANGELOG 的措辞改成「覆盖常见写盘 API」；补一行明确 routeModelCheck 与 dispatchModelRequired 的组合语义。 |
| F8 | 低 | client.js:27-31,289-295,344-360,476-500,263 | 无功能影响的死代码：NUMBER_FIELDS / NumberRow / commitNumber / saveNumbers / formatGate / formatCheck 均只有定义（grep 计数 1）；MESSAGES 里 status.gate、status.selfExec、row.gate* 等已不再渲染；formFromState 仍把 selfExecCheck 缺省回填成 audit（与真实默认 enforce 不一致）。 | 删除死代码；formFromState 不再伪造未渲染字段，避免未来复用出错。 |
| F9 | 低 | .tmp-shot.png（git ls-files） | 0.2.3 提交 a7a98de 把 104KB 的 .tmp-shot.png 提交进仓库根；.gitignore 的 *.tmp 不匹配它（npm files 未包含，但 git 仓库有）。 | git rm --cached .tmp-shot.png；.gitignore 增加 .tmp-*。 |

## 漏判清单（分类器实测；宿主是否兜住已注明）

| 输入 | 分类器 | 宿主兜底 | 备注 |
|---|---|---|---|
| run_code 内 tools.write / tools.edit / tools.ops_bash | null | **兜住** | PTC 子调用 input 带 agent，走同一 pre-execute（ptc.ts:520-530,597） |
| run_code 直接 import('node:fs') 写盘：fs.writeFileSync / fs.promises.writeFile | 命中 | 正则唯一防线 | 沙箱实测可 import node:fs |
| fs['writeFile'] / fs[动态方法名] / fs.promises.rm / fs.cp / os.system / subprocess | null | 不兜 | 见 F2 |
| pwsh -Command、bash -c、cmd /c、python -c、node -e | null | 不兜 | 只认段首命令 |
| sudo / env / xargs 包装、git -C | null | 不兜 | 命令头与 git 子命令解析 |
| echo x &> out.txt | null | 不兜 | 重定向正则排除前导 & |
| echo x > "$OUT" | 命中但记成字面 $out | 不兜 | 变量路径无法解析，未折算成 unknown |
| MCP 前缀写工具用 path（mcp__fs__write_file {path}） | null | 不兜 | args-probe 只认 file_path/filePath；用 file_path 则命中 |
| terminal_send 键入、npm install、构建产物 | 不判 | 不兜 | 合同/设计已披露 |
| present files[].path、ops_read_files files[] | null | 正确 | 只读工具未被误计 |

## 误报 / 过归一（enforce 默认档下会拒合法调用）

- 代码注释/字符串里出现写盘 API 即计 mutation；同一会话两次分析类 run_code 就可能触线。
- write 类参数 write:'' 或 write:0 被判成写盘（self-exec.js:197）。
- 模板字符串路径不参与 codePathHint（只认单双引号，self-exec.js:57），同一文件重复写被折成多条未知路径。
- 相对与绝对混用同一文件算 2 条；../x.js 与 x.js 被归一同一条；大小写敏感文件系统上 A.js/a.js 合并。
- shell 引号内的 ; 与 rm 被当真命令（echo "a; rm -rf x" -> 假路径 x"）；PS Copy-Item 取源路径。

## 残余风险

- 已派活即永久豁免：先派一个空转任务即可绕过全部检测（设计 §8 已披露）；派活后主代理继续自执行也不会被拦。
- 直接 fs 通道是启发式：补正则也只能覆盖常见写法，eval/编码/动态导入/子进程/原生插件仍可绕过；PTC 沙箱允许 node:fs，无法静态穷尽。
- 被拒是调用级软拒，模型可换工具继续；run_code 程序中途被拒会留下已写文件（部分落盘），无回滚。
- 关闭指引之一「改 config.json」本身受同一闸限制：已改 1 个文件后再写 config.json 会被算第 2 条而拒绝；/leader off 与 PATCH /config 仍可用，但提示文案没提这一点。
- selfExecReadRun 默认 audit；且任何非读/跑工具（todo_write、render_ui 等）都会清零连击，插一个 todo 即可绕过 streak。
- AgentTeams 派活不在 DISPATCH_TOOLS（index.js:51）：teams 形态的 [ROUTE] 不被门禁检查，markDispatched 只能等子代理 start；合同 §3「每次派活都写 ROUTE」对 teams 不可执行。
- AgentTeams 成员是 subagent，通常最终会触发 subagent/start 而解锁；若某后端不发该事件，root 会在 enforce 下一直被拦（未实测）。
- pre-execute 的 catch 返回 allow 而不调 next（index.js:1330-1333）：dsh-leader 自身异常时，后续插件的 pre-execute 策略被跳过（fail-open 的副作用）。
- 计数在内存，宿主重启/插件重载清零；/leader reset 同时清路径、连击与已派活标记。
- client 结论为静态核对（未跑宿主 UI）；locale 实际重渲染、slot label 是否随语言变化需真机确认。

## 复跑方式

    cd G:/dsh-leader
    npm test                                  # tests 174 / pass 174 / fail 0
    node --check index.js && node --check client.js && for f in lib/*.js; do node --check $f; done
    node C:/Users/MYCAIGC/tmp/verify023-probe.mjs    # 分类器 37 例 + tracker 9 例 + preExecute 9 例
    node C:/Users/MYCAIGC/tmp/verify023-probe2.mjs   # 接管/模型对账 8 例
    node C:/Users/MYCAIGC/tmp/verify023-probe3.mjs   # off+audit 不标记复现

## 边界

- 未改产品代码、未 commit/push、未重启宿主；除本文件外无仓库写入；临时探针在 C:/Users/MYCAIGC/tmp。
- 审计期间 HEAD 由 a7a98de 前进到 fb662b4（仅 docs/AGENTS/CHANGELOG.zh）；index.js/client.js/lib/* 哈希与 a7a98de 一致，结论对 fb662b4 有效。
