/**
 * lib/self-exec.js — 主代理自我执行检测（leader self-execution check，门禁 v2.1）。
 *
 * 纯模块：无 I/O、无宿主依赖，便于单测。判定口径见 docs/SELF-EXEC-DESIGN.md：
 * - 分类互斥（mutation > run > read）：一次调用只落一条线，读免费、写按路径、跑按窗口；
 * - mutation：已知写工具、显式 file_path/write 参数、shell 里的明显写盘命令、代码里的 fs 写；
 *   同一会话按「不同路径」累计（阈值 2），同一文件反复编辑只算 1 条；解析不出路径的调用按
 *   「一次调用 = 一条未知路径」折算；multi_edit.edits[] 与补丁正文（+++ 路径）也算；
 * - run：shell / pwsh / ops_bash / terminal_send / 未判 mutation 的 run_code 各计 1 次，
 *   在滑动窗口里第 selfExecRunThreshold 次触线；没有命令白名单；
 * - 豁免只认宿主 subagent/start（parentSessionId）：活跃期间 + 最后一个 end 后 10 分钟；
 * - 事件由调用方（index.js）写入审计：带 session、窗口与工具序列摘要。
 *
 * 0.2.3 修复（F2/F3/F4）：
 * - F2 漏判：run_code 代码串补 fs 的点号 / 方括号 / fs.promises 写方法；shell 侧先解包
 *   bash -c、cmd /c、pwsh -Command、node -e、python -c、sudo/env/xargs 前缀、git -C；
 * - F3 误报：识别前剥掉行注释、块注释、行首 # 注释与字符串内容；write 真值只认 true /
 *   非空字符串 / 非空数组 / 非空对象；模板字符串取不到路径时不再编造路径；
 * - F4 过归一：mutation 路径不再复用写入范围的 normalizeScope —— 保大小写、不猜 cwd、
 *   越界的两点段原样保留（'../x.js' 与 'x.js' 是两条）。
 *
 * 0.2.5 修复（F1/F3，见 docs/VERIFY-0.2.4.md）：
 * - F1 漏判：Windows 原生写命令补别名（pwsh 的 del/erase、copy、move、ren/rename、md、rd/rmdir
 *   映射到对应 cmdlet，支持 -Path/-LiteralPath/-Destination/-NewName）；cmd /c 之后的整行都当
 *   命令文本（不再只取 /c 的下一个 token），cmd 内建 del/copy/move/ren/md/rd 与 type>/echo> 同样识别；
 * - F3 漏判：方括号成员名的相邻字符串字面量先用 + 折叠再匹配（fs['write'+'File'] → writeFile），
 *   折叠不了的（变量/表达式）仍按未知成员计。
 *
 * v2.1（门禁重写，核验结论见 docs/DESIGN-SELFEXEC-V2.md）：
 * - 分类互斥 mutation > run > read：一次调用只落一条线，不会双线计数，也不会互相放大；
 * - read 免费：read/grep/glob/ops_read_* 等只读工具不计数、不清零、不拦；
 * - mutation 仍按「不同路径」累计（阈值 2），补收 multi_edit.edits[] / apply_patch 的
 *   hunks 与补丁正文（+++ 路径），Windows 路径折叠大小写；
 * - run 改为滑动窗口：shell/pwsh/ops_bash/terminal_send/run_code 未判 mutation 时各计 1 次，
 *   窗口（默认 10 分钟）内第 3 次触线；没有命令白名单；
 * - 豁免只认宿主 subagent/start（parentSessionId 匹配本会话）：子代理活跃期间豁免，
 *   最后一个 subagent/end 后给 10 分钟宽限；[ROUTE] 派活调用本身只记账，不再置豁免位。
 *
 * v2.2（派活死锁修复）：
 * - 窗口已满时 run_code 里派活会被当成第 3 次 run 拒掉 → 主代理想派活反而被锁死；
 * - 修法：代码工具（run_code / code / python / node ...）的载荷里出现对派活工具的字面调用
 *   （tools.subagent / tools.subagent_fork / tools.subagent_omp / tools.agent_teams_* 派活族 /
 *   tools.spawn_teammate / tools.team_task_create / tools.ralph）时，整次调用归类 dispatch：
 *   不计数、不拦、不占窗口；
 *   但只进 dispatched 审计计数，绝不置豁免位（空转派活仍是免费的绕过）；
 * - 写盘优先：载荷同时含 fs 写盘时仍判 mutation（先判 mutation 再判载荷派活）；
 * - 残余：只认字面工具名，动态拼名 / 解构调用可绕，见 docs/SELF-EXEC-DESIGN.md §9。
 */

/** 事件名：与 dispatch / slice-conflict 同一 audit.jsonl 台账。 */
export const SELF_EXEC_EVENT = 'self-execution'

/** 变更类路径阈值：2 个不同路径。 */
export const SELF_EXEC_FILE_THRESHOLD = 2

/** run 动作阈值：滑动窗口内第 3 次触线（selfExecRunThreshold 的出厂值）。 */
export const SELF_EXEC_RUN_THRESHOLD = 3

/** run 动作滑动窗口：10 分钟（selfExecRunWindowMinutes 的出厂值）。 */
export const SELF_EXEC_RUN_WINDOW_MS = 10 * 60_000

/** 最后一个子代理结束后保留的宽限：10 分钟。 */
export const SELF_EXEC_DISPATCH_GRACE_MS = 10 * 60_000

/** 派活工具：调用本身永远不计数、不拦（分派仍由 routeGate 管）。 */
export const DISPATCH_TOOLS = Object.freeze(['subagent', 'subagent_fork', 'subagent_omp'])

/**
 * 代码载荷里视为派活的工具名（v2.2）：run_code 里 `await tools.subagent({...})` 这类调用
 * 本身就是派活，不能因为 run 窗口满了就把派活通道一起锁死。只认字面工具名，动态拼名可绕。
 */
export const DISPATCH_PAYLOAD_TOOLS = Object.freeze([
  ...DISPATCH_TOOLS,
  // legacy 团队派活名：0.2.1-rc.2 起官方已移除（被 subagent / subagent_fork 取代），
  // 旧宿主或旧第三方插件仍可能暴露它，派活归类和 self mode deny 名单都保留。
  'spawn_teammate',
  'agent_teams_create',
  'agent_teams_add_member',
  'agent_teams_create_task',
  'agent_teams_reassign_task',
  'agent_teams_approve',
  'agent_teams_send_message',
  'agent_teams_resume',
  'team_task_create',
  'ralph',
])

/** 事件里携带的路径样本上限。 */
export const PATH_SAMPLE_LIMIT = 5

/** 工具序列窗口（事件里的 tools 摘要最多保留最近 N 个）。 */
export const TOOL_WINDOW = 6

/** 未知路径的合成键前缀（每个未识别调用折算一条，永不与真实路径冲突）。 */
const UNKNOWN_PATH_PREFIX = '\u0000unknown:'

const SHELL_TOOLS = new Set(['shell', 'bash', 'ops_bash', 'pwsh', 'sh', 'zsh'])

/**
 * 代码执行类工具：写盘藏在代码字符串里，静态看不见文件参数，需要按代码正文识别。
 * run_code 是当前最大的绕行通道（fs.writeFile 等），因此与 shell 同等按变更类调用处理。
 */
const CODE_TOOLS = new Set([
  'run_code', 'code', 'execute_code', 'code_execution', 'code_interpreter',
  'python', 'python3', 'py', 'ipython', 'node', 'nodejs', 'repl',
])

/** 代码字符串可能出现的参数字段（全部探一遍）。 */
const CODE_FIELDS = ['code', 'script', 'source', 'source_code', 'sourceCode', 'program']

/**
 * 命令/代码执行类工具：未判为 mutation 时一律按 1 次 run 动作计（v2.1：没有命令白名单）。
 * terminal_send 把动作打进持久终端，静态看不见内容，同样只按 run 计。
 */
const RUN_TOOLS = new Set([...SHELL_TOOLS, 'terminal_send', ...CODE_TOOLS])

/**
 * fs / fs.promises 的写盘方法（同步与异步同名族都收）。
 * 只收「会改文件系统」的方法：readFile/stat/access 等只读方法刻意不在表里。
 */
const FS_WRITE_METHODS = [
  'writeFileSync', 'writeFile', 'appendFileSync', 'appendFile',
  'renameSync', 'rename', 'copyFileSync', 'copyFile', 'cpSync', 'cp',
  'rmSync', 'rm', 'rmdirSync', 'rmdir', 'unlinkSync', 'unlink',
  'mkdirSync', 'mkdir', 'mkdtempSync', 'mkdtemp',
  'truncateSync', 'truncate', 'createWriteStream',
  'symlinkSync', 'symlink', 'linkSync', 'link',
  'chmodSync', 'chmod', 'lchmod', 'chownSync', 'chown', 'lchown',
  'utimesSync', 'utimes', 'writevSync', 'writev',
].join('|')

/** 反引号：代码里要用字符比较，写死成常量避免转义。 */
const BACKTICK = String.fromCharCode(96)

/** 模板字符串插值标记（避免在正则/字符串里写死）。 */
const TEMPLATE_INTERP = String.fromCharCode(36) + '{'

/** fs / fsSync 的写盘成员，以及 fs.promises 的写盘成员。 */
const FS_OBJECTS = '(?:fs|fsSync)'
const FS_DOT_WRITE_RE = new RegExp(
  '\\b' + FS_OBJECTS + '\\s*(?:\\.\\s*promises\\s*)?\\.\\s*(?:' + FS_WRITE_METHODS + ')\\s*\\(',
  'g',
)
/** require('fs').writeFile / require('node:fs').writeFile 的显式写 API 接收者。 */
const FS_REQUIRE_DOT_WRITE_RE = new RegExp(
  "\\brequire\\s*\\(\\s*(['\"])\\s*\\1\\s*\\)\\s*\\.\\s*(?:" + FS_WRITE_METHODS + ")\\s*\\(",
  'g',
)

/** fs['writeFile'] / fs.promises["rm"]（成员名在 masked 里被遮蔽，回原文解析）。 */
const FS_BRACKET_HEAD_RE = new RegExp('\\b' + FS_OBJECTS + '\\s*(?:\\.\\s*promises\\s*)?\\[', 'g')

/** fs.open(path, 'w')：低层 open 只有带写模式时才算。 */
const FS_OPEN_RE = new RegExp('\\b' + FS_OBJECTS + '\\s*(?:\\.\\s*promises\\s*)?\\.\\s*open(?:Sync)?\\s*\\(', 'g')

/** Python：open(path, 写模式)、Path().write_text()、shutil、os。 */
const PY_OPEN_RE = /(?<![.\w$])open\s*\(/g
const PY_WRITE_TEXT_RE = /\.write_text\s*\(|\.write_bytes\s*\(/g
const PY_SHUTIL_RE = /\bshutil\.(?:copy|copy2|copyfile|copyfileobj|move|rmtree)\s*\(/g
const PY_OS_RE = /\bos\.(?:remove|unlink|rename|replace|mkdir|makedirs|rmdir|removedirs)\s*\(/g

/** fs 的只读方法：方括号形式命中这些名字不算变更类调用。 */
const FS_READ_METHODS = new Set([
  'readfile', 'readfilesync', 'readdir', 'readdirsync', 'stat', 'statsync',
  'lstat', 'lstatsync', 'access', 'accesssync', 'existssync', 'realpath',
  'realpathsync', 'readlink', 'readlinksync', 'watch', 'watchfile',
  'createreadstream', 'open', 'opensync', 'opendir', 'opendirsync',
  'read', 'readsync', 'fstat', 'fstatsync', 'statfs', 'statfssync', 'glob', 'globsync',
])

/** 纯读工具（v2.1 的 read 类；只认本地文件/目录，web 检索另有名单）。 */
const READ_TOOLS = new Set([
  'read', 'read_image', 'read_files',
  'ops_read_files', 'ops_inspect_local_file', 'ops_stat', 'ops_grep', 'ops_glob',
  'ops_read_table', 'ops_read_docx', 'ops_read_pdf', 'ops_diff',
  'grep', 'glob',
])

/** 已知写工具（小写精确名）：这些工具本身就是在改文件。 */
const WRITE_TOOLS = new Set([
  'write', 'write_file', 'ops_write_file',
  'edit', 'edit_file', 'ops_edit_file',
  'multi_edit', 'apply_patch', 'patch', 'notebook_edit',
  'create_file', 'delete_file', 'remove_file', 'move_file', 'copy_file',
  'ops_replace', 'ops_remove', 'ops_move', 'ops_copy',
  'str_replace_editor',
])

/**
 * 只读工具：参数里也有 file_path（例如 read），不能按变更类调用计。
 * 前缀兜底见 READ_ONLY_PREFIXES。
 */
const READ_ONLY_TOOLS = new Set([
  ...READ_TOOLS,
  'read_mcp_resource', 'list_mcp_resources',
  'web_fetch', 'web_search', 'research', 'cache_search',
  'list_agents', 'agent_teams_status', 'session_search', 'session_trace',
  'job_output', 'job_list', 'terminal_read', 'user_terminal_list', 'user_terminal_read',
])

const READ_ONLY_PREFIXES = ['read_', 'ops_read', 'get_', 'list_', 'search_', 'find_']

/** shell：所有非选项 token 都是目标路径。 */
const ALL_TARGET_COMMANDS = new Set(['touch', 'mkdir', 'rm', 'rmdir', 'tee'])

/** shell：目标取最后一个非选项 token（cp/mv/ln 是目的路径；chmod/chown 是文件）。 */
const LAST_TARGET_COMMANDS = new Set([
  'cp', 'mv', 'ln', 'chmod', 'chown', 'rsync', 'install', 'truncate',
])

/** PowerShell 写文件 cmdlet（pwsh 工具同样按变更类调用处理）。 */
const PS_WRITE_CMDLETS = new Set([
  'set-content', 'add-content', 'out-file', 'new-item', 'remove-item',
  'copy-item', 'move-item', 'rename-item', 'clear-content',
  'set-itemproperty', 'new-itemproperty', 'remove-itemproperty',
])

/**
 * Windows 原生写命令的别名（0.2.5 / F1）：pwsh 里 del/copy/move 是日常写法，
 * cmd /c 后面的内建命令也是同一批词；映射到对应 cmdlet 后走同一套目标解析。
 */
const PS_WRITE_ALIASES = new Map([
  ['del', 'remove-item'],
  ['erase', 'remove-item'],
  ['rd', 'remove-item'],
  ['rmdir', 'remove-item'],
  ['copy', 'copy-item'],
  ['move', 'move-item'],
  ['ren', 'rename-item'],
  ['rename', 'rename-item'],
  ['md', 'new-item'],
])

/** 别名里「所有位置参数都是目标」的那几个（del a b / md a b 都是多目标）。 */
const PS_ALIAS_ALL_TARGETS = new Set(['del', 'erase', 'rd', 'rmdir', 'md'])

/** PowerShell 里「最后一个位置参数是目的地」的 cmdlet（Copy-Item a b）。 */
const PS_DESTINATION_CMDLETS = new Set(['copy-item', 'move-item', 'rename-item'])

/** PowerShell 里吃一个值的选项：取位置参数时要连值一起跳过。 */
const PS_VALUE_OPTIONS = new Set([
  '-path', '-literalpath', '-lp', '-destination', '-dest', '-newname', '-name',
  '-value', '-itemtype', '-filter', '-include', '-exclude', '-credential',
  '-erroraction', '-errorvariable', '-outvariable', '-outbuffer',
  '-warningaction', '-warningvariable', '-informationaction', '-informationvariable',
  '-pipelinevariable', '-stream', '-encoding', '-delimiter', '-totalcount',
])

/** cmd 内建写命令的开关（/q /y /f /? /a:d）；pwsh 与 cmd 上下文都按开关处理。 */
const CMD_SWITCH_RE = /^\/[A-Za-z?](?::[A-Za-z0-9-]+)?$/

/** git 子命令：会改工作区/索引/引用，但路径无法静态解析 → 按未知路径计。 */
const GIT_WRITE_SUBCOMMANDS = new Set([
  'apply', 'checkout', 'restore', 'reset', 'clean', 'rm', 'mv', 'stash',
  'switch', 'merge', 'rebase', 'pull', 'cherry-pick',
])

/** git 全局选项里需要再吃一个参数的那些（git -C /path checkout ...）。 */
const GIT_GLOBAL_OPTS_WITH_VALUE = new Set([
  '-C', '-c', '--git-dir', '--work-tree', '--namespace', '--super-prefix',
  '--exec-path', '--config-env',
])

/** 不算写盘的重定向目标。 */
const SAFE_REDIRECT_TARGET = /^(?:\/dev\/(?:null|stdout|stderr|tty)|nul|con|\d+)$/i

const TOKEN_RE = /"[^"]*"|'[^']*'|\S+/g
const ENV_ASSIGN_RE = /^[A-Za-z_][A-Za-z0-9_]*=/

/** 命令行包装器：载荷在参数里，需要先解包再跑同一套分析。 */
const SHELL_FAMILY = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh', 'fish'])
const CMD_SHELLS = new Set(['cmd', 'cmd.exe'])
const PS_SHELLS = new Set(['pwsh', 'pwsh.exe', 'powershell', 'powershell.exe'])
const CODE_EVAL_FLAGS = new Map([
  ['node', new Set(['-e', '--eval'])],
  ['nodejs', new Set(['-e', '--eval'])],
  ['python', new Set(['-c'])],
  ['python3', new Set(['-c'])],
  ['py', new Set(['-c'])],
])
const PREFIX_WRAPPERS = new Set(['sudo', 'doas', 'env', 'xargs', 'nohup', 'command', 'exec', 'time', 'builtin'])
/** 前缀包装器里「这个选项还要吃一个值」的名单（小写比较）。 */
const WRAPPER_VALUE_OPTS = new Map([
  ['sudo', new Set(['-u', '-g', '-p', '-c', '-h', '-r', '-t', '-d', '-a'])],
  ['doas', new Set(['-u', '-c'])],
  ['env', new Set(['-u', '-c', '-s', '--chdir', '--unset'])],
  ['xargs', new Set(['-i', '-n', '-p', '-l', '-s', '-a', '-e', '-d'])],
  ['time', new Set(['-f', '-o', '--format', '--output'])],
])
/** 包装器嵌套上限：超过就当不可静态判定（不编造）。 */
const MAX_WRAPPER_DEPTH = 4

function unquote(token) {
  if (typeof token !== 'string') return ''
  if (token.length >= 2) {
    const first = token[0]
    const last = token[token.length - 1]
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return token.slice(1, -1)
    }
  }
  return token
}

function tokenize(segment) {
  return (segment.match(TOKEN_RE) ?? []).map(unquote)
}

/**
 * 拼回包装器载荷时保住带空格的参数（它本来就是被引号括起来的单个参数）：
 * cmd /c del "a b.txt" 不能变成两个 token。
 */
function quoteIfSpaced(token) {
  return /\s/.test(token) ? '"' + token + '"' : token
}

/** 剩余 token 拼回一条命令；只有一个 token 时它本身就是整段命令文本，原样保留。 */
function joinPayload(tokens) {
  return tokens.length === 1 ? tokens[0] : tokens.map(quoteIfSpaced).join(' ')
}

function isOption(token) {
  return typeof token === 'string' && token.startsWith('-') && token !== '-'
}

/** Windows 形状：盘符、UNC（\\\\server 或 //server）或含反斜杠。 */
const WINDOWS_PATH_RE = /^(?:[A-Za-z]:[\\/]|\\\\|\/\/)/

/**
 * 默认是否折叠大小写（v2.1）：Windows 上路径大小写不敏感，全部折叠；其他平台上
 * Windows 形状的路径（盘符 / UNC / 含反斜杠）同样折叠，其余保留大小写。
 */
function defaultCaseFold(raw) {
  if (process.platform === 'win32') return true
  return WINDOWS_PATH_RE.test(raw) || raw.includes('\\')
}

/**
 * mutation 路径归一（不是写入范围归一，不复用 lib/slices.js 的 normalizeScope）：
 * - 反斜杠统一正斜杠、去掉 ./ 与空段、去尾斜杠；
 * - 大小写折叠（v2.1）：Windows 路径大小写不敏感，A.js 与 a.js 是同一个文件；
 *   折叠规则见 defaultCaseFold，可用第二个参数的 caseFold 显式覆盖；
 * - 不按会话 cwd 解析相对路径：绝对路径与相对路径各算一条（取不到 cwd 时不猜）；
 * - 两点段只在前面有真实段时做词法抵消，越界的原样保留，
 *   因此 ../x.js 与 x.js 不会被合并成同一条。
 * @param {unknown} value 原始路径
 * @param {{ caseFold?: boolean }} [options] caseFold=false 可关掉折叠（大小写敏感场景）
 */
export function normalizeMutationPath(value, options = {}) {
  if (typeof value !== 'string') return null
  const raw = value.trim()
  if (!raw) return null
  const foldCase = typeof options?.caseFold === 'boolean' ? options.caseFold : defaultCaseFold(raw)

  let text = raw.replace(/\\/g, '/')
  let root = ''
  if (text.startsWith('//')) {
    // UNC server/share 是根的一部分，不能像普通路径段那样被 .. 抵消。
    const [server, share, ...remainder] = text.slice(2).split('/')
    if (server && share) {
      root = '//' + server + '/' + share
      text = remainder.join('/')
    } else {
      // 非完整 UNC（例如 POSIX 的 //tmp）仍按普通 POSIX 根路径归一。
      root = '/'
      text = text.replace(/^\/+/, '')
    }
  } else {
    const drive = /^([A-Za-z]):(?=\/|$)/.exec(text)
    if (drive) {
      root = drive[1] + ':'
      text = text.slice(root.length)
    } else if (text.startsWith('/')) {
      root = '/'
    }
  }

  const isUncRoot = root.startsWith('//')
  const parts = []
  for (const part of text.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (parts.length > 0 && parts[parts.length - 1] !== '..') parts.pop()
      else if (!isUncRoot) parts.push('..')
      continue
    }
    parts.push(part)
  }

  const body = parts.join('/')
  let normalized
  if (root === '') normalized = body || null
  else if (isUncRoot) normalized = root + (body ? '/' + body : '')
  else if (root === '/') normalized = '/' + body
  else normalized = root + '/' + body
  if (!normalized) return null
  return foldCase ? normalized.toLowerCase() : normalized
}

function pushPath(out, value) {
  const path = normalizeMutationPath(value)
  if (path && !out.includes(path)) out.push(path)
}

/** 嵌套写参数：multi_edit.edits[] / apply_patch.hunks[] 里的每个条目都可能带路径。 */
const NESTED_WRITE_LISTS = ['edits', 'hunks', 'patches', 'changes']

/** 可能承载补丁正文的字段（apply_patch 的 input / patch，patch 工具的 diff）。 */
const PATCH_TEXT_FIELDS = ['patch', 'patch_text', 'patchText', 'diff', 'input']

/** 补丁里的文件头标记（非 +++ / --- 的那几种）。 */
const PATCH_MARKERS = [
  /^\*\*\* (?:Add|Update|Delete) File: (.+)$/i,
  /^\*\*\* Move to: (.+)$/i,
  /^rename to (.+)$/i,
]

/** 补丁路径清洗：去行尾时间戳/引号、跳过 /dev/null、剥掉 git 的 a/ b/ 前缀。 */
function stripPatchPath(raw) {
  let text = String(raw ?? '').trim()
  if (!text) return null
  const tab = text.indexOf('\t')
  if (tab >= 0) text = text.slice(0, tab).trim()
  if (text.length >= 2 && text.startsWith('"') && text.endsWith('"')) text = text.slice(1, -1).trim()
  if (!text || text === '/dev/null') return null
  const prefixed = /^[ab]\/(.+)$/.exec(text)
  if (prefixed) text = prefixed[1]
  return text || null
}

/**
 * 从补丁正文里收集被改文件（v2.1）。
 * 认成对的 ---/+++ 文件头（单独出现的 +++ 可能是补丁正文里的新增行，不认）、
 * *** Add/Update/Delete File: / *** Move to: / rename from|to，以及 diff --git 的目标路径。
 * @param {string} text 补丁正文
 * @param {string[]} [out] 收集数组（默认新建）
 * @returns {string[]} 归一后的路径（去重、保持出现顺序）
 */
export function collectPatchTextPaths(text, out = []) {
  const paths = Array.isArray(out) ? out : []
  if (typeof text !== 'string' || text.length === 0) return paths
  let sawMinus = false
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('--- ')) {
      sawMinus = true
      continue
    }
    if (line.startsWith('+++ ')) {
      const raw = line.slice(4).trim()
      // 成对的 ---/+++ 才是文件头；带 git a/ b/ 前缀的独立 +++ 也按文件头认。
      if (sawMinus || /^[ab]\//.test(raw)) {
        const path = stripPatchPath(raw)
        if (path) pushPath(paths, path)
      }
      sawMinus = false
      continue
    }
    if (line.trim().length > 0) sawMinus = false
    const gitDiff = /^diff --git (\S+) (\S+)$/.exec(line)
    if (gitDiff) {
      const path = stripPatchPath(gitDiff[2])
      if (path) pushPath(paths, path)
      continue
    }
    for (const marker of PATCH_MARKERS) {
      const match = marker.exec(line)
      if (!match) continue
      const path = stripPatchPath(match[1])
      if (path) pushPath(paths, path)
      break
    }
  }
  return paths
}

/**
 * 已知写工具的参数：file_path / filePath / path / files[] / paths[]，
 * 嵌套的 edits[] / hunks[]（v2.1），以及补丁正文里的文件头（v2.1）。
 */
function collectWriteToolPaths(args) {
  const paths = []
  const source = args !== null && typeof args === 'object' ? args : {}
  pushPath(paths, source.file_path)
  pushPath(paths, source.filePath)
  pushPath(paths, source.path)
  for (const key of ['files', 'paths']) {
    const list = source[key]
    if (!Array.isArray(list)) continue
    for (const item of list.slice(0, 20)) {
      if (typeof item === 'string') pushPath(paths, item)
      else if (item !== null && typeof item === 'object') {
        pushPath(paths, item.path)
        pushPath(paths, item.file_path)
        pushPath(paths, item.filePath)
      }
    }
  }
  for (const key of NESTED_WRITE_LISTS) {
    const list = source[key]
    if (!Array.isArray(list)) continue
    for (const item of list.slice(0, 50)) {
      if (typeof item === 'string') {
        pushPath(paths, item)
        continue
      }
      if (item === null || typeof item !== 'object') continue
      pushPath(paths, item.path)
      pushPath(paths, item.file_path)
      pushPath(paths, item.filePath)
    }
  }
  for (const key of PATCH_TEXT_FIELDS) {
    if (typeof source[key] === 'string') collectPatchTextPaths(source[key], paths)
  }
  return paths
}

/** write 参数真值：只有 true / 非空字符串 / 非空数组 / 非空对象才算写盘。 */
function isTruthyWriteValue(value) {
  if (value === true) return true
  if (typeof value === 'string') return value.trim().length > 0
  if (Array.isArray(value)) return value.length > 0
  if (value !== null && typeof value === 'object') return Object.keys(value).length > 0
  return false
}

/** 通用参数探针：任何 args 里的 file_path/filePath/path 或真值 write 都算（只读工具除外）。 */
function probeGenericArgs(args) {
  const paths = []
  let flaggedWrite = false
  const seen = new WeakSet()
  const walk = (value, depth) => {
    if (depth < 0 || value === null || typeof value !== 'object') return
    if (seen.has(value)) return
    seen.add(value)
    if (Array.isArray(value)) {
      for (const item of value.slice(0, 20)) walk(item, depth - 1)
      return
    }
    for (const [key, item] of Object.entries(value)) {
      if (key === 'file_path' || key === 'filePath' || key === 'path') {
        if (typeof item === 'string') pushPath(paths, item)
        continue
      }
      if (key === 'write' && isTruthyWriteValue(item)) {
        flaggedWrite = true
        continue
      }
      if (depth > 0) walk(item, depth - 1)
    }
  }
  walk(args, 2)
  return { paths, flaggedWrite }
}

/* ------------------------------------------------------------------ *
 * 代码串分析：剥注释 / 字符串 → 找写盘调用 → 取第一个参数里的路径字面量
 * ------------------------------------------------------------------ */

/**
 * 把代码串扫成两份等长文本：
 * - stripped：注释替换为空格、字符串原样；
 * - masked：注释与字符串内容都替换为空格（引号保留）。
 * 两者与原文偏移一一对应，因此可以在 masked 上定位调用、再回 stripped 取字面量。
 */
function scanCode(text) {
  const stripped = []
  const masked = []
  const n = text.length
  let i = 0
  while (i < n) {
    const ch = text[i]
    if (ch === '\n' || ch === '\r' || ch === ' ' || ch === '\t') {
      stripped.push(ch)
      masked.push(ch)
      i += 1
      continue
    }
    // 行首 / 空白后的 # 注释（python、shell）；不误伤 this.#field 与 shell 的变量长度写法
    if (ch === '#' && (i === 0 || /\s/.test(text[i - 1]))) {
      while (i < n && text[i] !== '\n') {
        stripped.push(' ')
        masked.push(' ')
        i += 1
      }
      continue
    }
    if (ch === '/' && text[i + 1] === '/') {
      while (i < n && text[i] !== '\n') {
        stripped.push(' ')
        masked.push(' ')
        i += 1
      }
      continue
    }
    if (ch === '/' && text[i + 1] === '*') {
      stripped.push(' ', ' ')
      masked.push(' ', ' ')
      i += 2
      while (i < n && !(text[i] === '*' && text[i + 1] === '/')) {
        const fill = text[i] === '\n' ? '\n' : ' '
        stripped.push(fill)
        masked.push(fill)
        i += 1
      }
      if (i < n) {
        stripped.push(' ', ' ')
        masked.push(' ', ' ')
        i += 2
      }
      continue
    }
    if (ch === '"' || ch === "'" || ch === BACKTICK) {
      const quote = ch
      stripped.push(ch)
      masked.push(ch)
      i += 1
      while (i < n) {
        const inner = text[i]
        if (inner === '\\' && i + 1 < n) {
          stripped.push(inner, text[i + 1])
          masked.push(' ', ' ')
          i += 2
          continue
        }
        if (inner === quote) {
          stripped.push(inner)
          masked.push(inner)
          i += 1
          break
        }
        if (inner === '\n') {
          if (quote !== BACKTICK) break
          stripped.push('\n')
          masked.push('\n')
          i += 1
          continue
        }
        stripped.push(inner)
        masked.push(' ')
        i += 1
      }
      continue
    }
    stripped.push(ch)
    masked.push(ch)
    i += 1
  }
  return { stripped: stripped.join(''), masked: masked.join('') }
}

/** 取调用括号内、匹配右括号之前的实参文本（限额 800 字符）。 */
function callArguments(text, openIndex) {
  let depth = 0
  for (let i = openIndex; i < text.length && i < openIndex + 800; i += 1) {
    const ch = text[i]
    if (ch === '(') depth += 1
    else if (ch === ')') {
      depth -= 1
      if (depth === 0) return text.slice(openIndex + 1, i)
    }
  }
  return ''
}

/** open(...) 的模式参数里出现 w/a/x 才算写盘。 */
const WRITE_MODE_RE = /,\s*(?:mode\s*=\s*)?(['"])([^'"\n]*)\1/

function hasWriteMode(text, openIndex) {
  const match = WRITE_MODE_RE.exec(callArguments(text, openIndex))
  return Boolean(match && /[wax]/.test(match[2]))
}

/**
 * 第一个实参是纯字符串/模板字面量时返回它，否则返回 null（宁可按未知路径，也不编造）。
 * 模板字面量里带插值时同样返回 null。
 */
function firstArgumentLiteral(text, openIndex) {
  let i = openIndex + 1
  while (i < text.length && /\s/.test(text[i])) i += 1
  if (i >= text.length) return null
  const quote = text[i]
  if (quote !== '"' && quote !== "'" && quote !== BACKTICK) return null
  let value = ''
  let j = i + 1
  while (j < text.length) {
    const ch = text[j]
    if (ch === '\n') return null
    if (ch === '\\') {
      const next = text[j + 1]
      if (next === undefined) return null
      if (next === '\\' || next === '/' || next === quote) {
        value += next
        j += 2
        continue
      }
      return null
    }
    if (ch === quote) {
      if (quote === BACKTICK && value.includes(TEMPLATE_INTERP)) return null
      let k = j + 1
      while (k < text.length && /\s/.test(text[k])) k += 1
      if (text[k] !== ',' && text[k] !== ')') return null
      return value
    }
    value += ch
    j += 1
  }
  return null
}

/** Path("a/b").write_text(...) 的接收者就是路径；解析不出返回 null。 */
const PATH_RECEIVER_RE = /(?:[A-Za-z_$][\w$]*\.)*Path\s*\(\s*(['"])([^'"\n]{1,260})\1\s*\)\s*$/

function receiverPath(text, dotIndex) {
  const start = Math.max(0, dotIndex - 260)
  const match = PATH_RECEIVER_RE.exec(text.slice(start, dotIndex))
  return match ? match[2] : null
}

/** 读一个字符串字面量（' " `）；带转义/换行/未闭合时返回 null（宁可不猜）。 */
function readStringLiteral(text, start) {
  const quote = text[start]
  if (quote !== '"' && quote !== "'" && quote !== BACKTICK) return null
  let value = ''
  let i = start + 1
  while (i < text.length) {
    const ch = text[i]
    if (ch === '\n' || ch === '\\') return null
    if (ch === quote) return { value, end: i + 1 }
    value += ch
    i += 1
  }
  return null
}

/**
 * 解析 fs[...] 调用：返回成员名（无法静态解析时为 null）与 '(' 的位置。
 * 成员名里的相邻字符串字面量先按 + 折叠（0.2.5 / F3）：fs['write' + 'File'] 等价
 * fs.writeFile；拼接里出现变量/表达式时折叠失败，成员名按不可静态解析（null）处理，
 * 由调用方按「未知成员 = 变更类调用」折算，不猜方法名。
 * @param {string} text 剥离注释后的原文（字符串内容完好）
 * @param {number} index 左方括号之后的位置
 */
function bracketCall(text, index) {
  let i = index
  const skipSpaces = () => {
    while (i < text.length && /\s/.test(text[i])) i += 1
  }
  skipSpaces()
  if (i >= text.length) return null
  let name = null
  const ch = text[i]
  if (ch === '"' || ch === "'" || ch === BACKTICK) {
    let value = ''
    for (;;) {
      const literal = readStringLiteral(text, i)
      if (!literal) {
        value = null
        break
      }
      value += literal.value
      i = literal.end
      skipSpaces()
      if (text[i] !== '+') break
      i += 1
      skipSpaces()
    }
    if (value !== null) {
      name = value
    } else {
      // 变量/表达式拼接：成员名不可读，但整条调用仍要识别 → 跳到右方括号
      const close = text.indexOf(']', i)
      if (close < 0) return null
      i = close
    }
  } else {
    const close = text.indexOf(']', i)
    if (close < 0) return null
    i = close
  }
  skipSpaces()
  if (text[i] !== ']') return null
  i += 1
  skipSpaces()
  if (text[i] !== '(') return null
  return { name, paren: i }
}

/** 顶层调用实参范围；scan.masked 已把注释与字符串内容遮住，括号边界可安全匹配。 */
function callArgumentRanges(scan, openIndex) {
  const ranges = []
  const text = scan.masked
  let start = openIndex + 1
  let parens = 0
  let brackets = 0
  let braces = 0
  const add = (end) => {
    if (scan.stripped.slice(start, end).trim()) ranges.push([start, end])
  }
  for (let i = openIndex + 1; i < text.length; i += 1) {
    const ch = text[i]
    if (ch === '(') parens += 1
    else if (ch === ')') {
      if (parens === 0) {
        add(i)
        return ranges
      }
      parens -= 1
    } else if (ch === '[') brackets += 1
    else if (ch === ']') brackets = Math.max(0, brackets - 1)
    else if (ch === '{') braces += 1
    else if (ch === '}') braces = Math.max(0, braces - 1)
    else if (ch === ',' && parens === 0 && brackets === 0 && braces === 0) {
      add(i)
      start = i + 1
    }
  }
  return []
}

/** 仅解读动态执行器参数中的静态字符串字面量；它之外的普通字符串不参与代码分析。 */
function staticStringArgument(scan, range) {
  if (!range) return null
  const source = scan.stripped.slice(range[0], range[1])
  const expression = scanCode(source)
  const parts = []
  let start = 0
  let parens = 0
  let brackets = 0
  let braces = 0
  const add = (end) => {
    const value = firstArgumentLiteral('(' + expression.stripped.slice(start, end) + ')', 0)
    if (value === null) return false
    parts.push(value)
    return true
  }
  for (let i = 0; i < expression.masked.length; i += 1) {
    const ch = expression.masked[i]
    if (ch === '(') parens += 1
    else if (ch === ')') parens = Math.max(0, parens - 1)
    else if (ch === '[') brackets += 1
    else if (ch === ']') brackets = Math.max(0, brackets - 1)
    else if (ch === '{') braces += 1
    else if (ch === '}') braces = Math.max(0, braces - 1)
    else if (ch === '+' && parens === 0 && brackets === 0 && braces === 0) {
      if (!add(i)) return null
      start = i + 1
    }
  }
  if (!add(expression.stripped.length)) return null
  return parts.join('')
}

/** eval / Function 构造的动态源码含写盘 API 时保守判 mutation，不猜运行期路径。 */
const DYNAMIC_EXEC_RE = /(?<![\w$.])(eval|Function)\s*(?:\?\.\s*)?\(/g

function hasDynamicCodeWrite(scan) {
  DYNAMIC_EXEC_RE.lastIndex = 0
  let match
  while ((match = DYNAMIC_EXEC_RE.exec(scan.masked)) !== null) {
    const openIndex = match.index + match[0].lastIndexOf('(')
    const args = callArgumentRanges(scan, openIndex)
    const bodyRange = match[1] === 'eval' ? args[0] : args[args.length - 1]
    const body = staticStringArgument(scan, bodyRange)
    if (body !== null && findCodeWriteCall(scanCode(body))) return true
  }
  return false
}

/** 在所有写盘调用候选里取最靠前的一条；路径取不到就留空（由 tracker 折算未知路径）。 */
function findCodeWriteCall(scan) {
  const { stripped, masked } = scan
  const candidates = []
  const consider = (index, path) => candidates.push({ index, path })

  const collect = (re, options = {}) => {
    re.lastIndex = 0
    let match
    while ((match = re.exec(masked)) !== null) {
      const paren = match.index + match[0].length - 1
      if (options.modeCheck === true && !hasWriteMode(stripped, paren)) continue
      consider(match.index, options.receiver === true
        ? receiverPath(stripped, match.index)
        : firstArgumentLiteral(stripped, paren))
    }
  }

  collect(FS_DOT_WRITE_RE)
  FS_REQUIRE_DOT_WRITE_RE.lastIndex = 0
  let requireWrite
  while ((requireWrite = FS_REQUIRE_DOT_WRITE_RE.exec(masked)) !== null) {
    const requireOpen = requireWrite.index + requireWrite[0].indexOf('(')
    let receiverIndex = requireOpen + 1
    while (receiverIndex < stripped.length && /\s/.test(stripped[receiverIndex])) receiverIndex += 1
    const receiver = readStringLiteral(stripped, receiverIndex)
    if (!receiver || !['fs', 'node:fs', 'fs/promises', 'node:fs/promises'].includes(receiver.value)) continue
    const paren = requireWrite.index + requireWrite[0].lastIndexOf('(')
    consider(requireWrite.index, firstArgumentLiteral(stripped, paren))
  }
  collect(FS_OPEN_RE, { modeCheck: true })
  collect(PY_OPEN_RE, { modeCheck: true })
  collect(PY_WRITE_TEXT_RE, { receiver: true })
  collect(PY_SHUTIL_RE)
  collect(PY_OS_RE)

  FS_BRACKET_HEAD_RE.lastIndex = 0
  let bracket
  while ((bracket = FS_BRACKET_HEAD_RE.exec(masked)) !== null) {
    const parsed = bracketCall(stripped, bracket.index + bracket[0].length)
    if (!parsed) continue
    const member = parsed.name ? parsed.name.toLowerCase() : null
    // fs['open'] 与点号形式同口径：只有写模式才算
    if (member === 'open' || member === 'opensync') {
      if (hasWriteMode(stripped, parsed.paren)) {
        consider(bracket.index, firstArgumentLiteral(stripped, parsed.paren))
      }
      continue
    }
    if (member && FS_READ_METHODS.has(member)) continue
    consider(bracket.index, firstArgumentLiteral(stripped, parsed.paren))
  }

  if (candidates.length === 0) return null
  candidates.sort((left, right) => left.index - right.index)
  return candidates[0]
}

/** 代码执行工具的参数里抽出代码正文（code / script / source 等字段全部探）。 */
function collectCode(args) {
  const source = args !== null && typeof args === 'object' ? args : {}
  const parts = []
  for (const key of CODE_FIELDS) {
    const value = source[key]
    if (typeof value === 'string' && value.trim().length > 0) parts.push(value)
  }
  return parts.length > 0 ? parts.join('\n') : ''
}

/**
 * 代码字符串的写盘分析（纯函数）。
 * 口径：每次调用最多折算 1 条路径——第一个实参是纯字面量就用它（同一文件反复写只算 1 条），
 * 取不到（变量、模板插值、表达式）就返回空路径，由 tracker 按「一次调用 = 一条未知路径」折算。
 * @returns {{ mutating: boolean, paths: string[] }}
 */
export function codeWriteAnalysis(code) {
  const text = typeof code === 'string' ? code : ''
  if (text.trim().length === 0) return { mutating: false, paths: [] }
  const scan = scanCode(text)
  if (hasDynamicCodeWrite(scan)) return { mutating: true, paths: [] }
  const call = findCodeWriteCall(scan)
  if (!call) return { mutating: false, paths: [] }
  const paths = []
  if (call.path) pushPath(paths, call.path)
  return { mutating: true, paths }
}

/* ------------------------------------------------------------------ *
 * 代码载荷里的派活调用（v2.2）：tools.subagent / tools['subagent_fork'] ...
 * ------------------------------------------------------------------ */

/** 派活工具名的正则片段（字面名，转义后 join）。 */
const DISPATCH_NAME_ALT = DISPATCH_PAYLOAD_TOOLS
  .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  .join('|')

/** tools.subagent( / tools?.subagent(（点号形式的字面调用）。 */
const DISPATCH_DOT_RE = new RegExp(
  '\\btools\\s*\\??\\s*\\.\\s*(' + DISPATCH_NAME_ALT + ')\\b\\s*(?:\\?\\.\\s*)?\\(',
  'g',
)

/** tools['subagent'] / tools?.["subagent"] 的方括号头（成员名回 stripped 里读）。 */
const DISPATCH_BRACKET_HEAD_RE = /\btools\s*(?:\?\.)?\s*\[/g

/**
 * 代码载荷里的派活调用检测（v2.2）。
 *
 * - 只认字面形态：`tools.<name>(...)`、`tools['<name>'](...)`，属性后必须是直接或可选调用；
 *   单纯取值/赋值不算调用。注释与字符串内容先遮蔽，字符串里提到名字不算派活；
 * - 动态拼名（tools['sub' + 'agent']）、解构后再调用（const { subagent } = tools）静态不可见，
 *   按残余风险处理，见 docs/SELF-EXEC-DESIGN.md §9；
 * - 不管调用是否可达（if (false) 里的字面调用同样算），静态可达性不判。
 * @param {string} code 代码正文
 * @returns {{ dispatch: boolean, tools: string[] }} 命中的派活工具名（去重、按出现顺序）
 */
export function codeDispatchAnalysis(code) {
  const text = typeof code === 'string' ? code : ''
  if (text.trim().length === 0) return { dispatch: false, tools: [] }
  const scan = scanCode(text)
  const tools = []
  const add = (name) => {
    if (!tools.includes(name)) tools.push(name)
  }

  DISPATCH_DOT_RE.lastIndex = 0
  let match
  while ((match = DISPATCH_DOT_RE.exec(scan.masked)) !== null) add(match[1])

  DISPATCH_BRACKET_HEAD_RE.lastIndex = 0
  while ((match = DISPATCH_BRACKET_HEAD_RE.exec(scan.masked)) !== null) {
    let i = match.index + match[0].length
    while (i < text.length && /\s/.test(text[i])) i += 1
    const literal = readStringLiteral(scan.stripped, i)
    if (!literal) continue
    let j = literal.end
    while (j < text.length && /\s/.test(text[j])) j += 1
    if (scan.stripped[j] !== ']') continue
    j += 1
    while (j < text.length && /\s/.test(text[j])) j += 1
    if (scan.stripped.slice(j, j + 2) === '?.') {
      j += 2
      while (j < text.length && /\s/.test(text[j])) j += 1
    }
    if (scan.stripped[j] !== '(') continue
    if (DISPATCH_PAYLOAD_TOOLS.includes(literal.value)) add(literal.value)
  }

  return { dispatch: tools.length > 0, tools }
}

/* ------------------------------------------------------------------ *
 * shell 分析：引号感知分段 / 重定向 / 包装器解包 / 写命令
 * ------------------------------------------------------------------ */

/** 把成对引号（含引号本身）替换为空格，长度不变；未闭合引号到行尾。 */
function maskQuotedSpans(text) {
  const out = []
  let i = 0
  while (i < text.length) {
    const ch = text[i]
    if (ch !== '"' && ch !== "'") {
      out.push(ch)
      i += 1
      continue
    }
    out.push(' ')
    i += 1
    while (i < text.length) {
      const inner = text[i]
      if (inner === '\\' && ch === '"' && i + 1 < text.length) {
        out.push(' ', ' ')
        i += 2
        continue
      }
      if (inner === '\n') {
        out.push('\n')
        i += 1
        break
      }
      out.push(' ')
      i += 1
      if (inner === ch) break
    }
  }
  return out.join('')
}

/** heredoc 起始标记：<<EOF / <<'EOF' / <<-"EOF"（<<< here-string 不算）。 */
const HEREDOC_START_RE = /<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_.-]*)\1/

/**
 * 把 heredoc 正文与结束行遮蔽掉（按行处理）。
 * 正文是数据不是命令，里面的 > 与 rm 不能算写盘；起始行保留，cat > f <<'EOF' 的重定向照常识别。
 */
function maskHeredocBodies(text) {
  if (!text.includes('<<')) return text
  const lines = text.split('\n')
  const out = []
  let terminator = null
  let stripTabs = false
  for (const line of lines) {
    if (terminator !== null) {
      const candidate = stripTabs ? line.replace(/^\t+/, '') : line
      out.push(' ')
      if (candidate.trim() === terminator) {
        terminator = null
        stripTabs = false
      }
      continue
    }
    out.push(line)
    const masked = maskQuotedSpans(line)
    const index = masked.indexOf('<<')
    if (index < 0) continue
    if (masked[index + 2] === '<') continue
    const match = HEREDOC_START_RE.exec(line.slice(index))
    if (!match) continue
    terminator = match[2]
    stripTabs = line.slice(index + 2, index + 3) === '-'
  }
  return out.join('\n')
}

/**
 * 把 shell 注释（# 只在行首或空白之后才算）遮蔽为空格，长度不变。
 * 引号内的 # 不算注释；shell 的变量长度写法也不误伤。重定向与分段都在遮蔽后的
 * 文本上做，注释里的 > 或 rm 不会变成假变更。
 */
function maskShellComments(text) {
  const out = []
  let quote = null
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (quote) {
      out.push(ch)
      if (ch === '\\' && quote === '"' && i + 1 < text.length) {
        out.push(text[i + 1])
        i += 1
        continue
      }
      if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      out.push(ch)
      continue
    }
    if (ch === '#' && (i === 0 || /\s/.test(text[i - 1]))) {
      while (i < text.length && text[i] !== '\n') {
        out.push(' ')
        i += 1
      }
      if (i < text.length) {
        out.push('\n')
        i += 1
      }
      i -= 1
      continue
    }
    out.push(ch)
  }
  return out.join('')
}

/** 按分号/与号/竖线/换行分段（引号内的分隔符不算）；注释已在调用前遮蔽。 */
function splitSegments(text) {
  const masked = maskQuotedSpans(text)
  const segments = []
  let start = 0
  for (let i = 0; i < masked.length; i += 1) {
    const ch = masked[i]
    if (ch === ';' || ch === '&' || ch === '|' || ch === '\n' || ch === '\r') {
      segments.push(text.slice(start, i))
      start = i + 1
    }
  }
  segments.push(text.slice(start))
  return segments.filter((segment) => segment.trim().length > 0)
}

/**
 * 重定向目标提取（引号感知）。
 * 目标是变量时按「写盘但路径未知」算（不计假路径）。
 * @returns {boolean} 是否出现写盘重定向
 */
function extractRedirects(text, paths) {
  let mutating = false
  let quote = null
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (quote) {
      if (ch === '\\' && quote === '"') {
        i += 1
        continue
      }
      if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (ch !== '>') continue
    let cursor = i + 1
    if (text[cursor] === '>') cursor += 1
    while (cursor < text.length && (text[cursor] === ' ' || text[cursor] === '\t')) cursor += 1
    if (cursor >= text.length) continue
    let target = ''
    if (text[cursor] === '"' || text[cursor] === "'") {
      const targetQuote = text[cursor]
      let j = cursor + 1
      while (j < text.length && text[j] !== targetQuote && text[j] !== '\n') {
        if (text[j] === '\\' && targetQuote === '"' && j + 1 < text.length) {
          target += text[j + 1]
          j += 2
          continue
        }
        target += text[j]
        j += 1
      }
      cursor = j + 1
    } else {
      let j = cursor
      while (j < text.length && !/[\s;&|<>()]/.test(text[j])) {
        target += text[j]
        j += 1
      }
      cursor = j
    }
    if (!target) continue
    i = cursor - 1
    if (SAFE_REDIRECT_TARGET.test(target)) continue
    mutating = true
    if (target.includes('$') || target.includes(BACKTICK)) continue
    pushPath(paths, target)
  }
  return mutating
}

/** 取 PowerShell 选项值：-Path foo / -Path:foo / -Path=foo。 */
function readOptionValue(tokens, names) {
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i].toLowerCase()
    for (const name of names) {
      if (token === name) {
        const next = tokens[i + 1]
        if (next && !isOption(next)) return next
        continue
      }
      if (token.startsWith(name + ':') || token.startsWith(name + '=')) {
        return tokens[i].slice(name.length + 1) || null
      }
    }
  }
  return null
}

/** 这个 token 是选项/开关：-Path 这类短横线选项，以及 cmd / pwsh 上下文里的 /q /y /? 开关。 */
function isOptionToken(token, dialect) {
  if (isOption(token)) return true
  if ((dialect === 'cmd' || dialect === 'powershell') && CMD_SWITCH_RE.test(token)) return true
  return false
}

/**
 * 位置参数（路径候选）：跳过选项，并跳过 -Path a 这类「吃一个值」的选项值；
 * -Path:a / -Path=a 自带值，不再吃下一个 token。
 */
function positionalArgs(rest, dialect) {
  const out = []
  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i]
    if (isOptionToken(token, dialect)) {
      const lower = token.toLowerCase()
      if (!lower.includes(':') && !lower.includes('=') && PS_VALUE_OPTIONS.has(lower)) i += 1
      continue
    }
    out.push(token)
  }
  return out
}

/** 单个已分词命令的写盘识别；命中时把路径推进 paths 并返回 true。 */
function analyzeCommandTokens(head, rest, paths, dialect = 'posix') {
  if (head === 'sed' || head === 'perl') {
    const inPlace = rest.some((token) => token === '-i' || token.startsWith('-i')
      || token === '--in-place' || token.startsWith('--in-place'))
    if (!inPlace) return false
    const file = [...rest].reverse().find((token) => !isOption(token))
    if (file) pushPath(paths, file)
    return true
  }

  if (head === 'dd') {
    let mutating = false
    for (const token of rest) {
      if (token.toLowerCase().startsWith('of=')) {
        pushPath(paths, token.slice(3))
        mutating = true
      }
    }
    return mutating
  }

  // git 的全局选项在子命令之前（-C /path、-c k=v、--git-dir=...），先跳过再取子命令。
  if (head === 'git') {
    let cursor = 0
    while (cursor < rest.length) {
      const token = rest[cursor]
      if (GIT_GLOBAL_OPTS_WITH_VALUE.has(token)) {
        cursor += 2
        continue
      }
      if (isOption(token)) {
        cursor += 1
        continue
      }
      break
    }
    const sub = (rest[cursor] ?? '').toLowerCase()
    return GIT_WRITE_SUBCOMMANDS.has(sub)
  }

  // Windows 原生写命令（0.2.5 / F1）：别名先映射到 cmdlet，再按 cmdlet 的目标规则解析。
  const cmdlet = PS_WRITE_ALIASES.get(head) ?? head
  if (PS_WRITE_CMDLETS.has(cmdlet)) {
    const destination = readOptionValue(rest, ['-destination', '-dest', '-newname'])
    if (destination) {
      pushPath(paths, destination)
      return true
    }
    const declared = readOptionValue(rest, ['-path', '-literalpath'])
    const positionals = positionalArgs(rest, dialect)
    if (PS_DESTINATION_CMDLETS.has(cmdlet)) {
      // copy/move/ren 的目标是目的地：取最后一个位置参数；没有位置参数时退回 -Path
      const last = positionals[positionals.length - 1]
      if (last) pushPath(paths, last)
      else if (declared) pushPath(paths, declared)
      return true
    }
    if (declared) {
      pushPath(paths, declared)
      return true
    }
    if (PS_ALIAS_ALL_TARGETS.has(head)) {
      // del a b / md a b：每个位置参数都是目标
      for (const token of positionals) pushPath(paths, token)
      return true
    }
    const first = positionals[0]
    if (first) pushPath(paths, first)
    return true
  }

  if (ALL_TARGET_COMMANDS.has(head)) {
    for (const token of rest) if (!isOptionToken(token, dialect)) pushPath(paths, token)
    return true
  }

  if (LAST_TARGET_COMMANDS.has(head)) {
    const target = [...rest].reverse().find((token) => !isOptionToken(token, dialect))
    if (target) pushPath(paths, target)
    return true
  }

  if (head === 'patch') return true
  return false
}

/**
 * 包装器解包：bash/sh/zsh -c、cmd /c、pwsh -Command、node -e、python -c。
 * cmd 的 /c 与 pwsh 的 -Command 之后整行都是命令文本（del a.txt 通常不带引号），
 * 因此把剩余 token 用空格拼回一条命令（0.2.5 / F1），并带上对应方言。
 * @returns {{ kind: 'shell'|'code', payload: string, dialect?: string } | null}
 */
function unwrapPayload(head, rest) {
  if (SHELL_FAMILY.has(head)) {
    const index = rest.findIndex((token) => /^-[A-Za-z]*c[A-Za-z]*$/.test(token))
    if (index >= 0 && typeof rest[index + 1] === 'string') {
      return { kind: 'shell', payload: rest[index + 1], dialect: 'posix' }
    }
    return null
  }
  if (CMD_SHELLS.has(head)) {
    const index = rest.findIndex((token) => /^\/(?:c|k)$/i.test(token))
    if (index >= 0 && index + 1 < rest.length) {
      return { kind: 'shell', payload: joinPayload(rest.slice(index + 1)), dialect: 'cmd' }
    }
    return null
  }
  if (PS_SHELLS.has(head)) {
    for (let i = 0; i < rest.length; i += 1) {
      const token = rest[i].toLowerCase()
      if (token.startsWith('-command:')) {
        return {
          kind: 'shell',
          payload: rest[i].slice(rest[i].indexOf(':') + 1),
          dialect: 'powershell',
        }
      }
      if (token === '-command' || token === '-c'
        || (token.length > 2 && token.startsWith('-c') && '-command'.startsWith(token))) {
        if (i + 1 >= rest.length) return null
        return { kind: 'shell', payload: joinPayload(rest.slice(i + 1)), dialect: 'powershell' }
      }
    }
    return null
  }
  const evalFlags = CODE_EVAL_FLAGS.get(head)
  if (evalFlags) {
    const index = rest.findIndex((token) => evalFlags.has(token.toLowerCase()))
    if (index >= 0 && typeof rest[index + 1] === 'string') {
      return { kind: 'code', payload: rest[index + 1] }
    }
  }
  return null
}

/** 按 token 判定一条命令：先解包包装器，再识别写命令。 */
function analyzeTokens(tokens, paths, depth, dialect = 'posix') {
  if (!Array.isArray(tokens) || tokens.length === 0) return false
  if (depth > MAX_WRAPPER_DEPTH) return false
  let index = 0
  while (index < tokens.length && ENV_ASSIGN_RE.test(tokens[index])) index += 1
  if (index >= tokens.length) return false
  const head = tokens[index].toLowerCase()
  const rest = tokens.slice(index + 1)

  // ① 载荷在参数里的包装器：取出载荷，shell 载荷回到本函数、代码载荷走代码分析。
  const unwrapped = unwrapPayload(head, rest)
  if (unwrapped) {
    if (unwrapped.kind === 'shell') {
      return analyzeShellText(unwrapped.payload, paths, depth + 1, unwrapped.dialect ?? dialect)
    }
    const analysis = codeWriteAnalysis(unwrapped.payload)
    if (!analysis.mutating) return false
    for (const path of analysis.paths) pushPath(paths, path)
    return true
  }

  // ② 纯前缀包装器（sudo / env / xargs / nohup / time ...）：跳过选项与赋值后分析剩余命令。
  if (PREFIX_WRAPPERS.has(head)) {
    const valueOpts = WRAPPER_VALUE_OPTS.get(head)
    let cursor = 0
    while (cursor < rest.length) {
      const token = rest[cursor]
      if (isOption(token)) {
        cursor += valueOpts && valueOpts.has(token.toLowerCase()) ? 2 : 1
        continue
      }
      if (head === 'env' && ENV_ASSIGN_RE.test(token)) {
        cursor += 1
        continue
      }
      break
    }
    if (cursor >= rest.length) return false
    return analyzeTokens(rest.slice(cursor), paths, depth + 1, dialect)
  }

  return analyzeCommandTokens(head, rest, paths, dialect)
}

/** shell 文本分析：重定向 + 逐段命令（含包装器递归解包）。 */
function analyzeShellText(rawText, paths, depth, dialect = 'posix') {
  if (typeof rawText !== 'string' || rawText.trim().length === 0) return false
  if (depth > MAX_WRAPPER_DEPTH) return false
  const text = maskHeredocBodies(maskShellComments(rawText))
  let mutating = extractRedirects(text, paths)
  for (const segment of splitSegments(text)) {
    if (analyzeTokens(tokenize(segment), paths, depth, dialect)) mutating = true
  }
  return mutating
}

/**
 * shell 命令的写盘分析：重定向 + 已知写命令 + 包装器载荷。
 * 引号内的 > 与分号不算；包装器先取载荷再跑同一套分析。
 * @param {string} command 命令文本
 * @param {'posix'|'cmd'|'powershell'} dialect 参与分析的方言（决定 /q 这类开关是否算路径）
 * @returns {{ mutating: boolean, paths: string[] }}
 */
export function shellWriteAnalysis(command, dialect = 'posix') {
  const paths = []
  const mutating = analyzeShellText(command, paths, 0, dialect)
  return { mutating, paths }
}

/**
 * 变更类调用判定。
 * @param {unknown} tool 工具名
 * @param {unknown} args 工具参数
 * @returns {{ mutating: boolean, paths: string[], reason: string } | null} 非变更类调用返回 null。
 */
export function classifyMutation(tool, args) {
  const name = typeof tool === 'string' ? tool.trim().toLowerCase() : ''
  if (!name) return null
  const source = args !== null && typeof args === 'object' ? args : {}

  if (WRITE_TOOLS.has(name)) {
    return { mutating: true, paths: collectWriteToolPaths(source), reason: 'write-tool' }
  }

  if (SHELL_TOOLS.has(name)) {
    const command = typeof source.command === 'string'
      ? source.command
      : typeof source.script === 'string' ? source.script : ''
    // pwsh 按 PowerShell 方言解析（/q 这类 cmd 开关不算路径）；其余 shell 按 POSIX
    const shell = shellWriteAnalysis(command, name === 'pwsh' ? 'powershell' : 'posix')
    return shell.mutating ? { mutating: true, paths: shell.paths, reason: 'shell-write' } : null
  }

  if (CODE_TOOLS.has(name)) {
    const analysis = codeWriteAnalysis(collectCode(source))
    return analysis.mutating
      ? { mutating: true, paths: analysis.paths, reason: 'code-write' }
      : null
  }

  const readOnly = READ_ONLY_TOOLS.has(name)
    || READ_ONLY_PREFIXES.some((prefix) => name.startsWith(prefix))
  if (readOnly) return null

  const probe = probeGenericArgs(source)
  if (probe.paths.length > 0 || probe.flaggedWrite) {
    return { mutating: true, paths: probe.paths, reason: 'args-probe' }
  }
  return null
}

/** 纯读工具（v2.1 的 read 类）：不计数、不清零、不拦。 */
export function isReadTool(tool) {
  const name = typeof tool === 'string' ? tool.trim().toLowerCase() : ''
  if (!name) return false
  return READ_ONLY_TOOLS.has(name) || READ_ONLY_PREFIXES.some((prefix) => name.startsWith(prefix))
}

/** 命令/代码执行类工具：未判 mutation 时计 1 次 run 动作（v2.1：无命令白名单）。 */
export function isRunTool(tool) {
  const name = typeof tool === 'string' ? tool.trim().toLowerCase() : ''
  return RUN_TOOLS.has(name)
}

/**
 * 一次调用的唯一分类（v2.2：互斥，优先级 dispatch/read 先判，再 mutation > 载荷派活 > run > other）。
 *
 * - dispatch：派活工具（含代码载荷里调派活工具的 run_code/code/python），永远不计数、不拦；
 * - read：纯读工具，不计数、不清零、不拦；
 * - mutation：写工具 / file_path / shell 写盘 / run_code fs 写盘（载荷同时写盘时优先于载荷派活）；
 * - run：shell / pwsh / ops_bash / terminal_send / run_code（未判 mutation、未判载荷派活的）各计 1 次；
 * - other：其余工具，不计数、不清零。
 * @param {unknown} tool 工具名
 * @param {unknown} args 工具参数
 * @returns {{ tool: string, classification: 'read'|'run'|'mutation'|'dispatch'|'other',
 *   mutation: { mutating: boolean, paths: string[], reason: string } | null }}
 */
export function classifySelfExec(tool, args) {
  const name = typeof tool === 'string' ? tool.trim().toLowerCase() : ''
  if (!name) return { tool: '', classification: 'other', mutation: null }
  if (DISPATCH_TOOLS.includes(name)) {
    return { tool: name, classification: 'dispatch', mutation: null }
  }
  if (isReadTool(name)) return { tool: name, classification: 'read', mutation: null }

  let mutation = null
  try {
    mutation = classifyMutation(name, args)
  } catch {
    mutation = null
  }
  if (mutation) return { tool: name, classification: 'mutation', mutation }
  // v2.2：代码工具载荷里含派活调用 → 整次调用算 dispatch（不计数、不拦、不占 run 窗口，也不置豁免）。
  // 写盘优先：上面的 mutation 已先判，所以「派活 + 写盘」仍走 mutation。
  if (CODE_TOOLS.has(name)) {
    let dispatch = { dispatch: false, tools: [] }
    try {
      dispatch = codeDispatchAnalysis(collectCode(args))
    } catch {
      dispatch = { dispatch: false, tools: [] }
    }
    if (dispatch.dispatch) {
      return { tool: name, classification: 'dispatch', mutation: null, dispatch }
    }
  }
  if (isRunTool(name)) return { tool: name, classification: 'run', mutation: null }
  return { tool: name, classification: 'other', mutation: null }
}

/**
 * 一次代码类调用载荷里命中的派活工具名（self 模式门禁用，2026-12-05）。
 * 只看 run_code / code / python 这类工具的代码正文；非代码工具返回空数组。
 * 与 classifySelfExec 的 v2.2 载荷派活识别共用同一套扫描，不另造规则。
 * @param {unknown} tool 工具名
 * @param {unknown} args 工具参数
 * @returns {string[]} 命中的派活工具名（去重、按出现顺序）
 */
export function payloadDispatchTools(tool, args) {
  const name = typeof tool === 'string' ? tool.trim().toLowerCase() : ''
  if (!CODE_TOOLS.has(name)) return []
  try {
    return codeDispatchAnalysis(collectCode(args)).tools
  } catch {
    return []
  }
}

function positiveInt(value, fallback) {
  return Number.isInteger(value) && value > 0 ? value : fallback
}

function positiveNumber(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback
}

function nonNegativeNumber(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback
}

function sessionKeyOf(sessionId) {
  return typeof sessionId === 'string' && sessionId.length > 0 ? sessionId : '(default)'
}

/** 子会话标识：id 优先，其次 runId / childId（subagent/end 可能只带其中一个）。 */
function childKeyOf(child) {
  if (typeof child === 'string' && child.length > 0) return child
  if (child === null || typeof child !== 'object') return null
  for (const key of ['id', 'runId', 'childId']) {
    const value = child[key]
    if (typeof value === 'string' && value.length > 0) return value
  }
  return null
}

function trimTail(list, limit) {
  if (list.length > limit) list.splice(0, list.length - limit)
}

/**
 * 创建按会话累计的自我执行跟踪器（纯内存、失败不抛）。
 *
 * inspect() 只预览，不落账；调用方决定放行/拒绝后再 commit()（被拒的调用不 commit = 不计数）。
 * 豁免只由 beginDispatch（宿主 subagent/start）置位，endDispatch 收尾并开始宽限；
 * noteDispatchAttempt 只进审计计数，不置豁免位。
 * @param {{ threshold?: number, runThreshold?: number, runWindowMs?: number, graceMs?: number,
 *   maxSessions?: number, maxPaths?: number, now?: () => number }} [options]
 */
export function createSelfExecTracker(options = {}) {
  const threshold = positiveInt(options.threshold, SELF_EXEC_FILE_THRESHOLD)
  const runThreshold = positiveInt(options.runThreshold, SELF_EXEC_RUN_THRESHOLD)
  const runWindowMs = positiveNumber(options.runWindowMs, SELF_EXEC_RUN_WINDOW_MS)
  const graceMs = nonNegativeNumber(options.graceMs, SELF_EXEC_DISPATCH_GRACE_MS)
  const maxSessions = positiveInt(options.maxSessions, 200)
  const maxPaths = positiveInt(options.maxPaths, 64)
  const clock = typeof options.now === 'function' ? options.now : Date.now
  const sessions = new Map()

  /** 时间源兜底：注入的 now 返回非法值时退回 Date.now。 */
  function stamp() {
    const value = Number(clock())
    return Number.isFinite(value) ? value : Date.now()
  }

  function trim() {
    while (sessions.size > maxSessions) {
      const oldest = sessions.keys().next().value
      sessions.delete(oldest)
    }
  }

  function ensure(sessionId) {
    const key = sessionKeyOf(sessionId)
    let entry = sessions.get(key)
    if (!entry) {
      entry = {
        calls: 0,
        paths: new Set(),
        dispatched: 0,
        recordedPaths: 0,
        // run 线：滑动窗口内已放行调用的时刻（毫秒）；窗口过期即自愈。
        runHits: [],
        runRecent: [],
        runFlagged: false,
        // 豁免：真实 subagent/start 记账的活跃子会话，与最后一个 end 之后的宽限。
        activeChildren: 0,
        children: new Map(),
        graceUntil: 0,
        recentTools: [],
      }
      sessions.set(key, entry)
      trim()
    }
    return entry
  }

  /** 剪掉窗口外的 run 计数；窗口空了顺带清掉窗口内的工具序列与「本窗口已记过」标记。 */
  function pruneRun(entry, windowMs, at) {
    const cutoff = at - windowMs
    while (entry.runHits.length > 0 && entry.runHits[0] <= cutoff) entry.runHits.shift()
    if (entry.runHits.length === 0) {
      entry.runRecent = []
      entry.runFlagged = false
    }
  }

  /** 当前豁免状态：活跃子代理期间，或最后一个 subagent/end 之后的宽限内。 */
  function exemptionOf(sessionId) {
    const entry = sessions.get(sessionKeyOf(sessionId))
    if (!entry) return { activeChildren: 0, graceUntil: 0, exempt: false }
    return {
      activeChildren: entry.activeChildren,
      graceUntil: entry.graceUntil,
      exempt: entry.activeChildren > 0 || entry.graceUntil > stamp(),
    }
  }

  function snapshot(sessionId, limits = {}) {
    const windowMs = positiveNumber(limits.runWindowMs, runWindowMs)
    const thresholdForRun = positiveInt(limits.runThreshold, runThreshold)
    const entry = sessions.get(sessionKeyOf(sessionId))
    if (!entry) {
      return {
        calls: 0,
        distinctPaths: 0,
        dispatched: 0,
        recordedPaths: 0,
        runHits: 0,
        runInWindow: 0,
        runThreshold: thresholdForRun,
        runWindowMs: windowMs,
        activeChildren: 0,
        graceUntil: 0,
        exempt: false,
        // 兼容 0.2.x 的旧字段；新代码请用 runInWindow / runHits。
        streak: 0,
        sequenceFlagged: false,
      }
    }
    pruneRun(entry, windowMs, stamp())
    const exemption = exemptionOf(sessionId)
    return {
      calls: entry.calls,
      distinctPaths: entry.paths.size,
      dispatched: entry.dispatched,
      recordedPaths: entry.recordedPaths,
      runHits: entry.runHits.length,
      runInWindow: entry.runHits.length,
      runThreshold: thresholdForRun,
      runWindowMs: windowMs,
      activeChildren: exemption.activeChildren,
      graceUntil: exemption.graceUntil,
      exempt: exemption.exempt,
      streak: entry.runHits.length,
      sequenceFlagged: entry.runFlagged === true,
    }
  }

  return {
    threshold,
    runThreshold,
    runWindowMs,
    graceMs,

    /** 预览一次调用的判定材料（不落账）。limits 可覆盖 run 阈值/窗口（配置热改）。 */
    inspect(sessionId, tool, args, limits = {}) {
      const name = typeof tool === 'string' ? tool.trim().toLowerCase() : ''
      const entry = ensure(sessionId)
      const at = stamp()
      const windowMs = positiveNumber(limits.runWindowMs, runWindowMs)
      const thresholdForRun = positiveInt(limits.runThreshold, runThreshold)
      pruneRun(entry, windowMs, at)

      const recent = [...entry.recentTools]
      if (name) {
        recent.push(name)
        trimTail(recent, TOOL_WINDOW)
      }

      const classified = classifySelfExec(tool, args)
      const classification = classified.classification
      const exemption = exemptionOf(sessionId)

      let mutation = null
      if (classification === 'mutation' && classified.mutation) {
        const newPaths = []
        for (const path of classified.mutation.paths) {
          if (entry.paths.has(path) || newPaths.includes(path)) continue
          newPaths.push(path)
        }
        if (classified.mutation.paths.length === 0) {
          // 解析不出路径的变更调用：每次折算 1 条未知路径（同一调用内不重复）。
          newPaths.push(UNKNOWN_PATH_PREFIX + (entry.calls + 1))
        }
        const displayPath = (path) => (path.startsWith(UNKNOWN_PATH_PREFIX) ? '(未识别路径)' : path)
        const sample = []
        for (const path of entry.paths) {
          if (sample.length >= PATH_SAMPLE_LIMIT) break
          sample.push(displayPath(path))
        }
        for (const path of newPaths) {
          if (sample.length >= PATH_SAMPLE_LIMIT) break
          sample.push(displayPath(path))
        }
        if (sample.length === 0) sample.push('(未识别路径)')
        mutation = {
          reason: classified.mutation.reason,
          newPaths,
          pathsSample: sample,
          distinctPathsAfter: entry.paths.size + newPaths.length,
          callsAfter: entry.calls + 1,
        }
      }

      let run = null
      if (classification === 'run') {
        const inWindowBefore = entry.runHits.length
        const toolsAfter = [...entry.runRecent, name]
        trimTail(toolsAfter, TOOL_WINDOW)
        run = {
          inWindowBefore,
          countAfter: inWindowBefore + 1,
          threshold: thresholdForRun,
          windowMs,
          windowStart: at - windowMs,
          crossed: inWindowBefore + 1 >= thresholdForRun,
          flagged: entry.runFlagged === true,
          newEpisode: inWindowBefore === 0,
          tools: toolsAfter,
        }
      }

      return {
        tool: name,
        classification,
        read: classification === 'read',
        mutation,
        run,
        exemption,
        toolsAfter: recent,
      }
    },

    /**
     * 记一次已放行的调用（被拒的调用不 commit，因此不计数）。
     * 分类互斥：mutation 只写路径、run 只进窗口，绝不双线计数。
     */
    commit(sessionId, inspection) {
      if (!inspection) return snapshot(sessionId)
      const entry = ensure(sessionId)
      entry.recentTools = [...inspection.toolsAfter]
      if (inspection.classification === 'mutation' && inspection.mutation) {
        entry.calls += 1
        for (const path of inspection.mutation.newPaths) {
          if (entry.paths.size >= maxPaths) break
          entry.paths.add(path)
        }
      } else if (inspection.classification === 'run' && inspection.run) {
        entry.runHits.push(stamp())
        entry.runRecent = [...inspection.run.tools]
      }
      return snapshot(sessionId)
    },

    /**
     * 记一次「派活调用被放行」：只进审计计数，绝不置豁免位（v2.1）。
     * 豁免只由宿主的 subagent/start（parentSessionId 匹配本会话）置位。
     */
    noteDispatchAttempt(sessionId) {
      if (typeof sessionId !== 'string' || sessionId.length === 0) return 0
      const entry = ensure(sessionId)
      entry.dispatched += 1
      return entry.dispatched
    },

    dispatchedCount(sessionId) {
      return sessions.get(sessionKeyOf(sessionId))?.dispatched ?? 0
    },

    /**
     * 真实派活开始（宿主 subagent/start，parentSessionId 匹配本会话）：
     * 该子会话活跃期间豁免；同一子会话重复 start 不重复计数。
     */
    beginDispatch(parentSessionId, child) {
      if (typeof parentSessionId !== 'string' || parentSessionId.length === 0) return null
      const entry = ensure(parentSessionId)
      // dispatched 只统计「派活调用被放行」的次数；这里的 start 计数落在 activeChildren。
      const childId = childKeyOf(child)
      if (childId === null) return exemptionOf(parentSessionId)
      if (!entry.children.has(childId)) {
        entry.children.set(childId, sessionKeyOf(parentSessionId))
        entry.activeChildren += 1
      }
      entry.graceUntil = 0
      return exemptionOf(parentSessionId)
    },

    /**
     * 真实派活结束（宿主 subagent/end）：活跃数减一，最后一个结束时给宽限。
     * 没有对应 start 的 end 不置宽限（只有真实派活才算数）。
     */
    endDispatch(child) {
      const childId = childKeyOf(child)
      if (childId === null) return null
      for (const [key, entry] of sessions) {
        if (!entry.children.has(childId)) continue
        entry.children.delete(childId)
        entry.activeChildren = Math.max(0, entry.activeChildren - 1)
        if (entry.activeChildren === 0) entry.graceUntil = stamp() + graceMs
        return exemptionOf(key)
      }
      return null
    },

    /** 当前豁免状态（活跃子代理期间 / 最后一个 end 之后的宽限内）。 */
    exemption(sessionId) {
      return exemptionOf(sessionId)
    },

    /** 已记过事件的路径数（audit 按新增路径去重，不重复记同路径）。 */
    recordedPaths(sessionId) {
      return sessions.get(sessionKeyOf(sessionId))?.recordedPaths ?? 0
    },

    markRecorded(sessionId, distinctPaths) {
      const entry = ensure(sessionId)
      const value = Number.isInteger(distinctPaths) ? distinctPaths : entry.paths.size
      entry.recordedPaths = Math.max(entry.recordedPaths, value)
    },

    /** 本窗口的 run 事件已记过：audit 只记首条，窗口清空后重新记。 */
    markRunFlagged(sessionId) {
      ensure(sessionId).runFlagged = true
    },

    reset(sessionId) {
      sessions.delete(sessionKeyOf(sessionId))
    },

    snapshot,
  }
}
