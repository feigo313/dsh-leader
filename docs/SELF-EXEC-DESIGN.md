# 主代理自我执行检测（selfExecCheck）设计

版本：dsh-leader 0.2.x。实现：index.js（pre-execute 挂钩）+ lib/self-exec.js（纯判定模块）；配置
selfExecCheck = off | audit | enforce，默认 enforce；selfExecReadRun 同档位，默认 enforce（0.3 起；0.2.x 为 audit），走 DEFAULT_CONFIG /
normalizeConfig / runtime-config 白名单 / GET /dsh-leader/api/state。

## 1. 问题

合同把「实现类工作交给子代理」写成文字约束，但主代理完全可以不派活、自己读文件、跑命令、改文件。
routeGate 只审「派活时的 [ROUTE] 头」，对「根本没有派活」这件事不可见。本检测补上可观测、可拦截的触发规则。

## 2. 生效范围（只有根会话）

- 仅根会话：沿用 index.js 的 isRootSessionContext（origin=subagent、delegationDepth>0、
  parentSession/parentSessionId 均判非根；缺少 header 时按根处理，宁可观测不漏）。
- 取不到 session id 时不判定（避免跨会话串号）。
- 本会话已派出过子代理（派活被放行，或 subagent/start 的 parentSessionId）→ 不判定、不记账。
  派活是解除检测的开关。

## 3. 两条判定线

### 3.1 变更类调用（mutation，阈值 2 个不同路径）

识别（lib/self-exec.js 的 classifyMutation）：
- 已知写工具（write/edit/multi_edit/apply_patch/create_file/delete_file/move_file/copy_file、ops_* 写变体）；
  任意非只读工具的 args 含 file_path/filePath，或 write 参数是 true / 非空字符串 / 非空数组 / 非空对象
  （空串、0、false、空数组、空对象都不算；read/read_* 等只读工具豁免，否则读文件会被误判）。
- run_code / python / node 等代码工具按代码正文识别：fs.writeFile、fs['writeFile']（方括号成员；
  相邻字符串字面量先用 + 折叠，fs['write'+'File'] 与 fs.writeFile 同口径，0.2.5 / F3）、
  fs.promises.rm、fs.cp、fs.rm、fs.unlink、fs.mkdir、fs.rename、fs.copyFile、fs.truncate、
  fs.createWriteStream、fs.appendFile、fs.symlink、fs.chmod、fs.open(path, 'w')，以及 Path().write_text()、
  shutil.copy、os.remove、open(path, 'w') 等。识别前先剥掉行注释、块注释、行首 # 注释与字符串内容，
  注释或字符串里提到写盘 API 不算。
- shell 里的明显写盘：重定向 > / >> / &>（引号感知；目标是变量时算「写盘但路径未知」）、tee、
  sed/perl -i、truncate、dd of=、touch/mkdir/rm/mv/cp/ln/chmod/chown、git apply/checkout/...、
  PowerShell Set-Content/Out-File 等。Windows 原生写命令同样识别（0.2.5 / F1）：pwsh 的别名
  del/erase（Remove-Item）、copy（Copy-Item）、move（Move-Item）、ren/rename（Rename-Item）、
  md（New-Item 目录）、rd/rmdir（Remove-Item 目录）映射到对应 cmdlet，支持 -Path/-LiteralPath/
  -Destination/-NewName；del/erase/md/rd 收全部位置参数，copy/move/ren 取最后一个位置参数（目的地）。
  cmd /c 之后整行都当命令文本（del a.txt 通常不带引号），内建 del/erase/copy/move/ren/md/rd 与
  type > / echo > 同样识别，/q /y /f 这类开关不算路径；单独调用的 type/dir/Get-Content 等只读命令不判。
  包装器先解包载荷再跑同一套分析：bash/sh/zsh -c（含 -lc）、cmd /c、pwsh -Command、node -e、
  python -c、sudo/env/xargs/nohup/time 前缀、git -C/--git-dir 全局选项；node -e / python -c 的载荷
  按代码正文分析。

计数：按「不同路径」累计。mutation 路径有独立归一（normalizeMutationPath，不复用写入范围的
normalizeScope）：反斜杠统一正斜杠、去 ./ 与尾斜杠、大小写原样保留（A.js 与 a.js 是两个文件）、
不按会话 cwd 解析相对路径（绝对路径与相对路径各算一条，取不到 cwd 时不猜、跨盘符不合并）、
两点段只在前面有真实段时词法抵消（../x.js 与 x.js 不会被合并）。同一文件反复编辑只算 1 条；
一个调用命中 N 个新路径算 N 条；解析不出路径的变更类调用（git checkout、含插值的模板字符串路径）
每次折算 1 条未知路径。第 2 条不同路径的调用即触线：audit 放行并记 1 条事件；enforce 直接拒绝这次调用
（主代理因此最多只改到 1 个文件）。

### 3.2 连续读/跑命令（read-run，阈值 3 次）

- 「读」= read/read_*、ops_read_*、ops_stat/grep/glob/diff、grep/glob（只认本地文件）；
  「跑」= 所有 shell 工具调用（含写盘命令）。
- 连续计数；任何其它工具调用会把连击清零。第 3 次连续读/跑触线：默认 enforce 直接拒绝第 3 次
  （重试仍拒，但派活/其它工具不受影响）；显式配成 audit 时只记首条、不拦。

## 4. enforce 语义与死锁分析

- 只 deny 当前这一次工具调用，不改参数、不摘工具、不引入物理限制；deny 后模型仍可调用任意工具。
- 派活工具在 selfExecGate 之前分流，从不被它检查/拒绝 → 不存在「必须先派活才能解锁、但派活被拒」的死锁。
- 被拒不落账：拒绝的变更调用不写路径、不推进连续计数；读/跑被拒后连击停在阈值-1。
- reason 明确给出：主代理不得自己改 ≥2 个文件 / 不得连续自己读+跑 ≥3 次、请先派子代理（[ROUTE] 头）、
  /leader off 或 config.json / PATCH /dsh-leader/api/config 关闭（设置页控件随下个版本提供）。
- 合同 enabled=false 或 /leader off（会话级）时不判定；检测/记账异常只写 degraded，放行工具（fail-open）。

## 5. 事件（audit.jsonl）

event=self-execution，与 dispatch/slice-conflict 同台账，只新增、不改旧字段：

    { event, kind: 'mutation'|'read-run', gate: 'audit'|'enforce', tool, session, ok, denied,
      count, distinctPaths?, paths?, tools, recentTools, dispatched, ts }

- session：会话标识，便于跨会话对账；tools：read-run 的连续序列 / mutation 的最近工具序列（≤6 个）；
  recentTools：含非读跑调用的最近窗口，便于还原现场。
- audit：read-run 每次连击只记首条；mutation 触线后每新增一个不同路径记 1 条（同路径重写不重复）；
  同一次调用同时触线时只记 mutation（enforce 也按 mutation 理由拒）；enforce 每次拒绝记 1 条（denied=true）。
- 原有 dispatch / route-gate / slice-conflict 字段不变。

## 6. 配置与暴露

- DEFAULT_CONFIG.selfExecCheck='enforce'、selfExecReadRun='enforce'（0.3 硬闸门不下放）；normalizeConfig
  只接受 off/audit/enforce（trim+小写），非法回落 enforce；未知键照旧保留。
- runtime-config 白名单校验 selfExecCheck；GET /dsh-leader/api/state 返回 selfExecCheck；
  PATCH /config 可热改（无需重启）。
- /leader reset 清空本会话的自我执行计数（mutation 路径、连续连击、已派活标记）。
- /leader status 的 lines 是合同实时行数（本版 73），示例不要照抄旧值 29。

## 7. 误伤边界（明确不判）

- 判不到的方法：os.system / subprocess / execSync 之类「代码里再开子进程」的载荷、eval 与动态
  import、编码/加密后的代码、原生插件、terminal_send 打字、npm/pnpm install、docker、构建工具产物：
  静态不可见，不判。
- 只读工具参数里的 path 不算变更；通用探针只认 file_path/filePath 与真值 write（true / 非空字符串 /
  非空数组 / 非空对象），且 read/read_* 豁免。
- 代码里取不到静态路径的写盘（变量、表达式、含插值的模板字符串、fs.open 不带写模式）统一按
  「一次调用 = 一条未知路径」折算，不编造路径；同一文件用变量路径连写两次会被算成 2 条未知路径
  （宁可少判，不造错路径）。
- heredoc 正文按数据处理：cat > f <<'EOF' 只算 f 一条路径，正文里的 > 与 rm 不算（正文本来就是数据）；
  同理 shell 注释（# 行首/空白后）里的重定向与写命令也不算。
- sed -i 只取最后一个非选项 token 当路径；多目标命令（chmod a b）可能只记一个，计数偏少。
- 同一文件反复改只算 1 条，所以「一个文件改 10 次」不会触发 mutation；行数不参与判定
  （无法静态判断时按次数折算）。
- 已派活即永久解除：先派一个空转任务即可绕过后续检测（当前口径的取舍，见 §8）。
- 连续读/跑只认本地 read/shell；web 检索、todo/render 等会清零连击，不判。
- 默认 selfExecReadRun=enforce，连续读 3 个文件即拦（第 3 次读/跑调用被 deny）；需要连续读/跑时
  先派子代理（或显式把 selfExecReadRun 配成 audit，0.3 默认不下放给自执行）。
- 子代理与嵌套会话完全不判。
- 方括号形式 fs[...] 的成员名先折叠单层字符串字面量拼接（fs['write' + 'File'] 与 fs.writeFile
  同口径；0.2.5 起），再按名单区分读写：读方法（readFile/readdir/stat/...）豁免，其余成员按变更类
  调用计。拼接里只要有一段不是字面量（fs['write' + suffix]），方法名就不可读、不猜，按「未知成员 =
  变更类调用」折算——其他对象的同名成员调用（如 list.rm()）可能被误计，属启发式代价。

## 8. 残余风险

- 空转派活绕过；派活后主代理继续自执行不会被拦。
- 写盘识别是启发式：读写混合工具、脚本封装、stdin 管道写盘会漏判；shell 变量路径（> "$OUT"）
  记成未知路径而非真实路径。包装器只解到常见几层（上限 4 层），更深的嵌套按不可判定放行。
- 代码里的 os.system / subprocess.run / execSync 载荷不判（本轮只覆盖 fs 与包装器里的直接命令）。
- git add/commit 这类只改索引/对象、不直接落工作区的命令不判。
- 检测状态在内存：宿主重启/插件重载后计数清零（audit 台账保留历史）。
- 派活放行即视为「已派活」（即使下游 hook 最终拒绝该次派发）；被 routeGate 拒绝的派发不计入。
- 只 deny 单次调用，不阻止模型换一个工具继续（如改用 run_code），属于软拒定位。

## 9. 测试

test/self-exec.test.mjs 覆盖：audit 记账（mutation/read-run）、enforce 两种拒绝、已派活不拦、
off 不记、子代理会话不生效、同路径去重与 ./ 归一、ops_bash 写盘识别、session 与工具序列字段、/state 暴露。
另有对抗用例：fs 点号 / 方括号 / promises / 动态方法名与 fs.open 写模式、shell 包装器（pwsh -Command、
bash -c 与 -lc、cmd /c、sh -c、node -e、python -c、sudo/env/xargs、git -C）、注释与字符串里的写盘 API
不误报、heredoc 正文不误报、write 参数真值、模板字符串不编造路径、mutation 路径不合并
（../x.js 与 x.js、绝对与相对、跨盘符、大小写）。0.2.5 追加：Windows 原生写命令（pwsh 的
del/copy/move/ren/md/rd 别名、多目标 del、cmd /c 内建命令、type>/echo>、带空格路径与 /q /y 开关、
Get-Content/dir/type 反例）、fs 方括号成员名字符串拼接（fs['write'+'File'] 命中、fs['read'+'File']
豁免、变量拼接按未知成员计）。