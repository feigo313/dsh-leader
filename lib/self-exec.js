/**
 * lib/self-exec.js — 主代理自我执行检测（leader self-execution check，0.2.x）。
 *
 * 纯模块：无 I/O、无宿主依赖，便于单测。判定口径见 docs/SELF-EXEC-DESIGN.md：
 * - 变更类调用：已知写工具、显式 file_path/write 参数、shell 里的明显写盘命令；
 *   同一会话按「不同路径」累计，同一文件反复编辑只算 1 条；解析不出路径的调用按
 *   「一次调用 = 一条未知路径」折算；阈值默认 2。
 * - 连续自执行：根会话未派活时，连续「读文件 / 跑命令」调用达到 3 次也算自执行，
 *   用于覆盖「不写文件、直接自己读+跑把任务做完」的绕行。
 * - 事件由调用方（index.js）写入审计：带 session 与工具序列摘要。
 */

import { normalizeScope } from './slices.js'

/** 事件名：与 dispatch / slice-conflict 同一 audit.jsonl 台账。 */
export const SELF_EXEC_EVENT = 'self-execution'

/** 变更类路径阈值：2 个不同路径。 */
export const SELF_EXEC_FILE_THRESHOLD = 2

/** 连续读/跑命令阈值：3 次。 */
export const SELF_EXEC_SEQUENCE_THRESHOLD = 3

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

/** 明显写盘 API：Node fs / fs/promises / Python。命中即算一次变更类调用。 */
const CODE_WRITE_RES = [
  /\b(?:writeFileSync|writeFile|appendFileSync|appendFile|renameSync|rename|copyFileSync|copyFile|unlinkSync|unlink|rmSync|rmdirSync|rmdir|mkdirSync|mkdir|truncateSync|truncate|createWriteStream)\s*\(/,
  /\bfs\.(?:writeFile|appendFile|rename|copyFile|unlink|rm|rmdir|mkdir|truncate|createWriteStream)\s*\(/,
  /\bopen\s*\([^)\n]{0,200}?,\s*(?:mode\s*=\s*)?['"][^'"]*[wax][^'"]*['"]/,
  /\.write_text\s*\(|\.write_bytes\s*\(/,
  /\bshutil\.(?:copy|copy2|copyfile|copyfileobj|move|rmtree)\s*\(/,
  /\bos\.(?:remove|unlink|rename|replace|mkdir|makedirs|rmdir|removedirs)\s*\(/,
]

const CODE_STRING_RE = /'([^'\n]{2,260})'|"([^"\n]{2,260})"/g
const CODE_SKIP_PREFIX_RE = /^(?:node:|data:|https?:)/i

/** 连续自执行里算「读」的工具（只认本地文件/目录，web 检索不算）。 */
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

/** git 子命令：会改工作区/索引/引用，但路径无法静态解析 → 按未知路径计。 */
const GIT_WRITE_SUBCOMMANDS = new Set([
  'apply', 'checkout', 'restore', 'reset', 'clean', 'rm', 'mv', 'stash',
  'switch', 'merge', 'rebase', 'pull', 'cherry-pick',
])

/** 不算写盘的重定向目标。 */
const SAFE_REDIRECT_TARGET = /^(?:\/dev\/(?:null|stdout|stderr|tty)|nul|con|&.*|\d+)$/i

const TOKEN_RE = /"[^"]*"|'[^']*'|\S+/g
const QUOTED_SPAN_RE = /"[^"]*"|'[^']*'/g
const QUOTED_REDIRECT_RE = /(?<!&)>>?\s*(?:"([^"]*)"|'([^']*)')/g
const BARE_REDIRECT_RE = /(?<!&)>>?\s*([^\s;&|<>()]+)/g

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

function isOption(token) {
  return typeof token === 'string' && token.startsWith('-') && token !== '-'
}

/**
 * 路径等价归一：复用 lib/slices.js 的 normalizeScope（小写、正斜杠、去 ./ 与尾斜杠、
 * 词法解析 ..），保证 './src/a.js' 与 'src/a.js' 只算同一条路径；空值返回 null。
 */
export function normalizeMutationPath(value) {
  if (typeof value !== 'string') return null
  const text = value.trim()
  if (!text) return null
  return normalizeScope(text) || null
}

function pushPath(out, value) {
  const path = normalizeMutationPath(value)
  if (path && !out.includes(path)) out.push(path)
}

/** 已知写工具的参数：file_path / filePath / path / files[]。 */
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
  return paths
}

/** 通用参数探针：任何 args 里的 file_path/filePath 或真值 write 都算（只读工具除外）。 */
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
      if (key === 'file_path' || key === 'filePath') {
        if (typeof item === 'string') pushPath(paths, item)
        continue
      }
      if (key === 'write' && item !== false && item !== null && item !== undefined) {
        flaggedWrite = true
        continue
      }
      if (depth > 0) walk(item, depth - 1)
    }
  }
  walk(args, 2)
  return { paths, flaggedWrite }
}

/** 单条命令的写盘识别；命中时把路径推进 paths 并返回 true。 */
function analyzeCommand(segment, paths) {
  const tokens = tokenize(segment)
  if (tokens.length === 0) return false
  const head = tokens[0].toLowerCase()
  const rest = tokens.slice(1)

  if (head === 'tee') {
    for (const token of rest) if (!isOption(token)) pushPath(paths, token)
    return true
  }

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

  if (head === 'git') {
    const sub = (rest[0] ?? '').toLowerCase()
    return GIT_WRITE_SUBCOMMANDS.has(sub)
  }

  if (PS_WRITE_CMDLETS.has(head)) {
    const pathIndex = rest.findIndex((token) => token.toLowerCase() === '-path')
    if (pathIndex >= 0 && rest[pathIndex + 1]) pushPath(paths, rest[pathIndex + 1])
    else {
      const target = rest.find((token) => !isOption(token))
      if (target) pushPath(paths, target)
    }
    return true
  }

  if (ALL_TARGET_COMMANDS.has(head)) {
    for (const token of rest) if (!isOption(token)) pushPath(paths, token)
    return true
  }

  if (LAST_TARGET_COMMANDS.has(head)) {
    const target = [...rest].reverse().find((token) => !isOption(token))
    if (target) pushPath(paths, target)
    return true
  }

  if (head === 'patch') return true
  return false
}

/**
 * shell 命令的写盘分析：重定向 + 已知写命令。
 * 引号内的 > 不算重定向；带引号的重定向目标单独提取后再遮蔽引号段。
 * @returns {{ mutating: boolean, paths: string[] }}
 */
export function shellWriteAnalysis(command) {
  const paths = []
  if (typeof command !== 'string' || command.trim().length === 0) {
    return { mutating: false, paths }
  }
  let match
  QUOTED_REDIRECT_RE.lastIndex = 0
  while ((match = QUOTED_REDIRECT_RE.exec(command)) !== null) {
    pushPath(paths, match[1] ?? match[2] ?? '')
  }
  const masked = command.replace(QUOTED_SPAN_RE, (chunk) => ' '.repeat(chunk.length))
  BARE_REDIRECT_RE.lastIndex = 0
  while ((match = BARE_REDIRECT_RE.exec(masked)) !== null) {
    const target = match[1]
    if (!target || SAFE_REDIRECT_TARGET.test(target)) continue
    pushPath(paths, target)
  }
  let mutating = paths.length > 0
  for (const segment of command.split(/[;&|\n]+/)) {
    if (analyzeCommand(segment, paths)) mutating = true
  }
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
    const shell = shellWriteAnalysis(command)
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

/** 从代码串里取一个可疑路径字面量（只取第一个，避免一次调用虚报多条路径）。 */
function codePathHint(code) {
  CODE_STRING_RE.lastIndex = 0
  let match
  while ((match = CODE_STRING_RE.exec(code)) !== null) {
    const value = (match[1] ?? match[2] ?? '').trim()
    if (!value || CODE_SKIP_PREFIX_RE.test(value)) continue
    if (!/[\\/]/.test(value) && !/\.[A-Za-z0-9]{1,6}$/.test(value)) continue
    return value
  }
  return null
}

/**
 * 代码字符串的写盘分析（纯函数）。
 * 口径：每个命中的调用最多折算 1 条路径——能取到路径字面量就用它（同一文件反复写只算 1 条），
 * 取不到就返回空路径，由 tracker 按「一次调用 = 一条未知路径」折算；与 git 写子命令同一口径。
 * @returns {{ mutating: boolean, paths: string[] }}
 */
export function codeWriteAnalysis(code) {
  const text = typeof code === 'string' ? code : ''
  if (text.trim().length === 0) return { mutating: false, paths: [] }
  if (!CODE_WRITE_RES.some((re) => re.test(text))) return { mutating: false, paths: [] }
  const hint = codePathHint(text)
  const paths = []
  if (hint) pushPath(paths, hint)
  return { mutating: true, paths }
}

/** 是否算「连续自执行」里的一次读文件 / 跑命令调用。 */
export function isReadRunTool(tool) {
  const name = typeof tool === 'string' ? tool.trim().toLowerCase() : ''
  return READ_TOOLS.has(name) || SHELL_TOOLS.has(name)
}

function sessionKeyOf(sessionId) {
  return typeof sessionId === 'string' && sessionId.length > 0 ? sessionId : '(default)'
}

function trimTail(list, limit) {
  if (list.length > limit) list.splice(0, list.length - limit)
}

/**
 * 创建按会话累计的自我执行跟踪器（纯内存、失败不抛）。
 *
 * inspect() 只预览，不落账；调用方决定放行/拒绝后再 commit()。
 * @param {{ threshold?: number, sequenceThreshold?: number, maxSessions?: number, maxPaths?: number }} [options]
 */
export function createSelfExecTracker(options = {}) {
  const threshold = Number.isInteger(options.threshold) && options.threshold > 0
    ? options.threshold
    : SELF_EXEC_FILE_THRESHOLD
  const sequenceThreshold = Number.isInteger(options.sequenceThreshold) && options.sequenceThreshold > 0
    ? options.sequenceThreshold
    : SELF_EXEC_SEQUENCE_THRESHOLD
  const maxSessions = Number.isInteger(options.maxSessions) && options.maxSessions > 0
    ? options.maxSessions
    : 200
  const maxPaths = Number.isInteger(options.maxPaths) && options.maxPaths > 0
    ? options.maxPaths
    : 64
  const sessions = new Map()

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
        streak: 0,
        streakTools: [],
        recentTools: [],
        sequenceFlagged: false,
      }
      sessions.set(key, entry)
      trim()
    }
    return entry
  }

  function snapshot(sessionId) {
    const entry = sessions.get(sessionKeyOf(sessionId))
    return {
      calls: entry?.calls ?? 0,
      distinctPaths: entry?.paths.size ?? 0,
      dispatched: entry?.dispatched ?? 0,
      recordedPaths: entry?.recordedPaths ?? 0,
      streak: entry?.streak ?? 0,
      sequenceFlagged: entry?.sequenceFlagged === true,
    }
  }

  return {
    threshold,
    sequenceThreshold,

    /** 预览一次调用的判定材料（不落账）。 */
    inspect(sessionId, tool, args) {
      const name = typeof tool === 'string' ? tool.trim().toLowerCase() : ''
      const entry = ensure(sessionId)
      const readRun = isReadRunTool(name)

      const recent = [...entry.recentTools]
      if (name) {
        recent.push(name)
        trimTail(recent, TOOL_WINDOW)
      }
      const streakAfter = readRun ? entry.streak + 1 : 0
      const streakTools = []
      if (readRun) {
        streakTools.push(...entry.streakTools, name)
        trimTail(streakTools, TOOL_WINDOW)
      }
      const sequenceCrossed = readRun && streakAfter >= sequenceThreshold
        && entry.sequenceFlagged !== true

      let mutation = null
      let probe = null
      try {
        probe = classifyMutation(tool, args)
      } catch {
        probe = null
      }
      if (probe) {
        const newPaths = []
        for (const path of probe.paths) {
          if (entry.paths.has(path) || newPaths.includes(path)) continue
          newPaths.push(path)
        }
        if (probe.paths.length === 0) {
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
          reason: probe.reason,
          newPaths,
          pathsSample: sample,
          distinctPathsAfter: entry.paths.size + newPaths.length,
          callsAfter: entry.calls + 1,
        }
      }

      return {
        tool: name,
        readRun,
        streakAfter,
        streakTools,
        toolsAfter: recent,
        sequenceCrossed,
        mutation,
      }
    },

    /** 记一次已放行的调用：更新工具序列、连续计数与变更路径。 */
    commit(sessionId, inspection) {
      if (!inspection) return snapshot(sessionId)
      const entry = ensure(sessionId)
      entry.recentTools = [...inspection.toolsAfter]
      if (inspection.readRun) {
        entry.streak = inspection.streakAfter
        entry.streakTools = [...inspection.streakTools]
        if (inspection.sequenceCrossed) entry.sequenceFlagged = true
      } else {
        entry.streak = 0
        entry.streakTools = []
        entry.sequenceFlagged = false
      }
      if (inspection.mutation) {
        entry.calls += 1
        for (const path of inspection.mutation.newPaths) {
          if (entry.paths.size >= maxPaths) break
          entry.paths.add(path)
        }
      }
      return snapshot(sessionId)
    },

    /** 标记本会话已派出过子代理（>0 后不再干预）。 */
    markDispatched(sessionId) {
      ensure(sessionId).dispatched += 1
    },

    dispatchedCount(sessionId) {
      return sessions.get(sessionKeyOf(sessionId))?.dispatched ?? 0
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

    reset(sessionId) {
      sessions.delete(sessionKeyOf(sessionId))
    },

    snapshot,
  }
}
