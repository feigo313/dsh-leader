/**
 * lib/http-api.js — 宿主侧 HTTP API（beta2 UI 的数据面，PLAN §4.7）。
 *
 * 路由：GET /state、GET /models、PATCH|DELETE /config、POST|DELETE /config/reset、
 * GET|PUT|DELETE /protocol、GET|POST /session。
 *
 * 注册形态照 dsh-reload-buttons：ctx.inject(['webServer'])，webServer.register({ kind, path, handler })；
 * 本模块用 kind:'prefix' 挂载 /dsh-leader/api，再按子路径 + 方法白名单分派，
 * 这样未知子路径能稳定返回 404，而不是落到宿主的静态兜底。
 *
 * 安全边界（与 reload-buttons 同一口径，另加写方法守卫）：
 *   - 只接受 loopback（127.0.0.0/8、::1、::ffff:127.x）；
 *   - 每个子路径有方法白名单，其它方法 405；
 *   - 写方法先过宿主连接层准入（connection.requestRejection → 401/403 拒绝）；宿主服务 / 方法缺失或调用抛错时
 *     fail-open，退回下面的自我保护；GET 不问准入；
 *   - 写方法（POST/PATCH/PUT/DELETE）必须是 application/json（非 JSON → 415，浏览器会因此发预检），
 *     且浏览器跨站写一律 403：Sec-Fetch-Site 存在时只认 same-origin / none，缺失时退到 Origin 与 Host 对齐；
 *     两个头都没有（curl / node 客户端）→ 放行，不打断本机脚本；
 *   - GET 只读，不做上述校验；
 *   - 请求体 ≤ 64KB；JSON 解析失败 / 缺字段 → 400；
 *   - 全部失败都以 JSON 返回，handler 自身绝不抛。
 */
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { dirname } from 'node:path'
import { getAuditWriteFailures } from './audit.js'

/** 路由前缀（全部路由都挂在它下面）。 */
export const API_PREFIX = '/dsh-leader/api'

/** 当前插件版本：更新提示按版本去重，每次发版后自动重新提示一次。 */
const PLUGIN_VERSION = (() => {
  try {
    return JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version || ''
  } catch {
    return ''
  }
})()

/** 请求体上限：64KB。 */
export const MAX_BODY_BYTES = 64 * 1024

/** 写方法：只有它们要过跨站 / content-type 守卫；GET 只读，保持宽松。 */
export const WRITE_METHODS = Object.freeze(['POST', 'PATCH', 'PUT', 'DELETE'])

/** 与 dsh-reload-buttons 完全一致的 loopback 判定。 */
export function isLocalRequest(req) {
  const addr = req?.socket && req.socket.remoteAddress
  return typeof addr === 'string' && /^(::1|127\.|::ffff:127\.)/.test(addr)
}

/** 统一 JSON 响应（content-type / no-store 与 reload-buttons 对齐）。 */
export function sendJson(res, code, value, headers) {
  const merged = {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...(headers && typeof headers === 'object' ? headers : {}),
  }
  res.writeHead(code, merged)
  res.end(JSON.stringify(value))
}

function errorBody(code, message) {
  return { ok: false, error: { code, message } }
}

function httpError(status, code, message) {
  const error = new Error(message)
  error.status = status
  error.code = code
  return error
}

/** 错误文案里的头值截断（避免把超长/不可控的头原样回显）。 */
function clipHeader(value) {
  const text = String(value)
  return text.length > 64 ? text.slice(0, 64) + '…' : text
}

/** 读一个请求头（名字大小写不敏感；缺失 / 非字符串 → null）。 */
export function headerValue(req, name) {
  const headers = req && req.headers
  if (!headers || typeof headers !== 'object') return null
  const wanted = String(name).toLowerCase()
  const direct = headers[wanted]
  if (typeof direct === 'string') return direct
  if (Array.isArray(direct) && typeof direct[0] === 'string') return direct[0]
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() !== wanted) continue
    const value = headers[key]
    if (typeof value === 'string') return value
    if (Array.isArray(value) && typeof value[0] === 'string') return value[0]
  }
  return null
}

/** 写请求必须是 application/json（charset 等参数忽略，其它媒体类型一律算非 JSON）。 */
export function isJsonContentType(value) {
  if (typeof value !== 'string') return false
  return value.split(';')[0].trim().toLowerCase() === 'application/json'
}

/** Origin 的 host 部分；非法值（含字面量 "null"）→ null。 */
function hostOfOrigin(origin) {
  try {
    return new URL(origin).host.toLowerCase()
  } catch {
    return null
  }
}

/**
 * 浏览器跨站写请求的拒绝理由；null = 放行。
 * - Sec-Fetch-Site 存在：只接受 same-origin / none（none = 地址栏直达等浏览器原生请求）；
 *   cross-site / same-site 等一律拒——本机任意网页正是靠这条挡住 CSRF。
 * - 该头缺失（curl / node 客户端）时退到 Origin：Origin 的 host 必须与 Host 头一致。
 * - 两个头都没有：放行，不打断本机脚本。
 */
export function crossSiteWriteError(req) {
  const site = headerValue(req, 'sec-fetch-site')
  if (site !== null) {
    const normalized = site.trim().toLowerCase()
    if (normalized !== 'same-origin' && normalized !== 'none') {
      return {
        code: 'cross_site_write',
        message: '拒绝跨站写请求：sec-fetch-site=' + clipHeader(site) + '（只接受 same-origin / none）',
      }
    }
    return null
  }
  const origin = headerValue(req, 'origin')
  if (origin === null) return null
  const host = headerValue(req, 'host')
  const originHost = hostOfOrigin(origin)
  if (originHost === null || host === null || originHost !== host.trim().toLowerCase()) {
    return {
      code: 'cross_origin_write',
      message: '拒绝跨站写请求：Origin ' + clipHeader(origin)
        + ' 与 Host ' + (host === null ? '(缺失)' : clipHeader(host)) + ' 不一致',
    }
  }
  return null
}

/**
 * 宿主连接层准入结果：只有 401 / 403 算拒绝；其余（含 undefined、服务缺失、抛错）fail-open。
 * 宿主的 requestRejection 可能异步，统一 await 后再判定。
 */
export async function hostRejectionStatus(rejectWrite, req) {
  if (typeof rejectWrite !== 'function') return undefined
  try {
    const verdict = await rejectWrite(req)
    return verdict === 401 || verdict === 403 ? verdict : undefined
  } catch {
    return undefined
  }
}

/**
 * 写方法前置守卫：先问宿主连接层准入（401/403），再拒跨站（403），最后要求 JSON content-type（415）。
 * 抛 httpError，由 handler 的 catch 统一成 JSON 错误；GET 不经过这里。
 */
async function assertWriteAllowed(req, method, rejectWrite) {
  if (!WRITE_METHODS.includes(method)) return
  const hostStatus = await hostRejectionStatus(rejectWrite, req)
  if (hostStatus !== undefined) {
    throw httpError(
      hostStatus,
      'host_rejected',
      'Host connection layer rejected this write request (HTTP ' + hostStatus + ')',
    )
  }
  const crossSite = crossSiteWriteError(req)
  if (crossSite) throw httpError(403, crossSite.code, crossSite.message)
  const contentType = headerValue(req, 'content-type')
  if (!isJsonContentType(contentType)) {
    throw httpError(
      415,
      'unsupported_media_type',
      '写请求必须使用 content-type: application/json（收到 '
        + (contentType === null ? '缺失' : clipHeader(contentType)) + '）',
    )
  }
}

const isPlainObject = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

function countLines(text) {
  return typeof text === 'string' && text.length > 0 ? text.split('\n').length : 0
}

function parseUrl(raw) {
  try {
    return new URL(typeof raw === 'string' && raw.length > 0 ? raw : '/', 'http://127.0.0.1')
  } catch {
    return new URL('/', 'http://127.0.0.1')
  }
}

/** 把 /dsh-leader/api/xxx 切成子路径；前缀之外返回 null。 */
function subPathOf(pathname) {
  if (typeof pathname !== 'string') return null
  if (pathname === API_PREFIX) return ''
  if (!pathname.startsWith(API_PREFIX + '/')) return null
  let rest = pathname.slice(API_PREFIX.length)
  if (rest.length > 1 && rest.endsWith('/')) rest = rest.slice(0, -1)
  return rest
}

/**
 * 读取请求体：超过 limit 立即拒收（不再累积），全部失败走带 code 的 Error。
 * @returns {Promise<string>} UTF-8 文本（可能为空串）。
 */
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    let settled = false
    const fail = (code, message) => {
      if (settled) return
      settled = true
      reject(httpError(400, code, message))
    }
    req.on('data', (chunk) => {
      if (settled) return
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))
      size += buffer.length
      if (size > limit) {
        fail('body_too_large', '请求体超过 ' + limit + ' 字节上限')
        // 0.5.1：超限即拒收——响应写出之后再断开连接，别让未消费的请求体
        // 在 keep-alive 连接上污染下一个请求。setTimeout 让 400 先发出去。
        const killer = setTimeout(() => {
          try { req.destroy() } catch { /* 已断开则忽略 */ }
        }, 0)
        if (typeof killer.unref === 'function') killer.unref()
        return
      }
      chunks.push(buffer)
    })
    req.on('end', () => {
      if (settled) return
      settled = true
      resolve(Buffer.concat(chunks).toString('utf8'))
    })
    req.on('error', () => fail('body_read_failed', '读取请求体失败'))
  })
}

async function readJson(req, limit) {
  const raw = await readBody(req, limit)
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    throw httpError(400, 'invalid_body', '请求体为空，需要 JSON 对象')
  }
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw httpError(400, 'invalid_json', '请求体不是合法 JSON')
  }
  if (!isPlainObject(parsed)) {
    throw httpError(400, 'invalid_body', '请求体必须是 JSON 对象')
  }
  return parsed
}

function resolvePathValue(value) {
  if (typeof value === 'function') {
    try {
      const resolved = value()
      return typeof resolved === 'string' && resolved.length > 0 ? resolved : null
    } catch {
      return null
    }
  }
  return typeof value === 'string' && value.length > 0 ? value : null
}

/**
 * 创建 HTTP API。
 * @param {{
 *   runtime: object,
 *   protocol: { read: () => { text: string, source: string }, path: string|Function, backupPath?: string|Function },
 *   maxBodyBytes?: number,
 *   rejectWrite?: (request: object) => 401|403|undefined|Promise<401|403|undefined>,
 *   connection?: { requestRejection: (request: object) => any },
 * }} options
 * @returns {{ route: object, handler: (req, res) => Promise<void> }}
 */
export function createHttpApi(options = {}) {
  const runtime = options.runtime ?? {}
  const protocol = isPlainObject(options.protocol) ? options.protocol : {}
  const limit = Number.isInteger(options.maxBodyBytes) && options.maxBodyBytes > 0
    ? options.maxBodyBytes
    : MAX_BODY_BYTES
  // 宿主连接层准入钩子：显式钩子优先，也接受直接传 connection 对象的简写；取不到就 fail-open。
  const rejectWrite = typeof options.rejectWrite === 'function'
    ? options.rejectWrite
    : (isPlainObject(options.connection) && typeof options.connection.requestRejection === 'function'
      ? (req) => options.connection.requestRejection(req)
      : undefined)
  let seq = 0
  // auditCounts 按 audit.jsonl 的 mtime+size 缓存；写失败数始终读取进程内的实时计数。
  let auditCache = { key: null, counts: { entries: 0, byEvent: {} } }

  function degrade(where, error) {
    try {
      if (typeof runtime.degrade === 'function') runtime.degrade(where, error)
    } catch {
      // 降级记录自身失败不影响响应
    }
  }

  /**
   * 官方「启用智能体团队协作」开关的只读快照（/session 的 teamMode 字段）。
   * 只读 runtime.teamMode，绝不写官方开关；运行期缺失 / 读值不是布尔 → null。
   */
  function teamModeOf(sessionId) {
    try {
      if (typeof runtime.teamMode !== 'function') return null
      const value = runtime.teamMode(sessionId)
      return typeof value === 'boolean' ? value : null
    } catch {
      return null
    }
  }

  function liveConfig() {
    try {
      const value = runtime.config
      return isPlainObject(value) ? value : {}
    } catch {
      return {}
    }
  }

  function protocolInfo() {
    try {
      const info = typeof protocol.read === 'function' ? protocol.read() : null
      if (isPlainObject(info)) {
        return {
          text: typeof info.text === 'string' ? info.text : '',
          source: info.source === 'override' ? 'override' : 'default',
        }
      }
    } catch (error) {
      degrade('http-api-protocol-read', error)
    }
    return { text: '', source: 'default' }
  }

  function auditCounts() {
    const file = typeof runtime.paths?.audit === 'string' ? runtime.paths.audit : null
    let key = null
    if (file) {
      try {
        const stat = statSync(file)
        key = stat.mtimeMs + ':' + stat.size
      } catch {
        key = 'missing'
      }
      if (key === auditCache.key) {
        return {
          entries: auditCache.counts.entries,
          byEvent: { ...auditCache.counts.byEvent },
          auditWriteFailures: getAuditWriteFailures(),
        }
      }
    }
    let records = []
    try {
      records = typeof runtime.readAudit === 'function' ? runtime.readAudit() : []
    } catch {
      records = []
    }
    const byEvent = {}
    for (const row of Array.isArray(records) ? records : []) {
      const event = isPlainObject(row) ? row.event : null
      if (typeof event !== 'string' || event.length === 0) continue
      byEvent[event] = (byEvent[event] ?? 0) + 1
    }
    const counts = { entries: Array.isArray(records) ? records.length : 0, byEvent }
    if (key !== null) auditCache = { key, counts }
    return {
      entries: counts.entries,
      byEvent: { ...counts.byEvent },
      auditWriteFailures: getAuditWriteFailures(),
    }
  }

  /**
   * /state.stats（D1）：只读运行期内存计数（runtime.stats()），不回放 audit.jsonl。
   * 形状固定：dispatchCount / deniesByGate（四键，未知键丢弃）/ activeCount /
   * avgSubagentMs（无结束记录为 null）/ subagentEnds。activeCount 与顶层同源。
   */
  function statsSnapshot(activeCount) {
    let raw = {}
    try {
      raw = typeof runtime.stats === 'function' ? runtime.stats() : {}
    } catch (error) {
      degrade('http-api-stats', error)
    }
    if (!isPlainObject(raw)) raw = {}
    const source = isPlainObject(raw.deniesByGate) ? raw.deniesByGate : {}
    const deniesByGate = {}
    for (const [gate, count] of Object.entries(source)) {
      if (Number.isInteger(count) && count >= 0) deniesByGate[gate] = count
    }
    return {
      dispatchCount: Number.isInteger(raw.dispatchCount) && raw.dispatchCount >= 0
        ? raw.dispatchCount
        : 0,
      deniesByGate,
      activeCount: Number.isInteger(activeCount) && activeCount >= 0 ? activeCount : 0,
      avgSubagentMs: Number.isInteger(raw.avgSubagentMs) && raw.avgSubagentMs >= 0
        ? raw.avgSubagentMs
        : null,
      subagentEnds: Number.isInteger(raw.subagentEnds) && raw.subagentEnds >= 0
        ? raw.subagentEnds
        : 0,
    }
  }

  /**
   * 0.5.1：本会话自我执行计数与豁免态（runtime.selfExecStats 已有，接进数据面）。
   * sessionId 缺失时给 null——不给默认桶的数据，避免误导。
   */
  function selfExecSnapshot(sessionId) {
    if (typeof sessionId !== 'string' || sessionId.trim().length === 0) return null
    try {
      if (typeof runtime.selfExecStats !== 'function') return null
      const raw = runtime.selfExecStats(sessionId)
      return isPlainObject(raw) ? raw : null
    } catch {
      return null
    }
  }

  /** W1：思考档位声明的来源（host-llm / unavailable / pending），读不到就 unavailable。 */
  function effortSource() {
    try {
      const info = typeof runtime.effortCatalog === 'function' ? runtime.effortCatalog() : null
      return isPlainObject(info) && typeof info.source === 'string' ? info.source : 'unavailable'
    } catch (error) {
      degrade('http-api-effort', error)
      return 'unavailable'
    }
  }

  function buildState(url) {
    const cfg = liveConfig()
    // 会话级口径：GET /state?sessionId=… 与 /session 同源（都是 effectiveEnabled）；缺省回落全局。
    const raw = url && typeof url.searchParams?.get === 'function'
      ? url.searchParams.get('sessionId')
      : null
    const sessionId = typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : null
    let status = {}
    try {
      // isRoot=false：只取该会话的 effective 开关与来源，不产生「记住根会话」副作用。
      status = typeof runtime.status === 'function' ? runtime.status(sessionId, false) : {}
    } catch (error) {
      degrade('http-api-status', error)
      status = {}
    }
    const info = protocolInfo()
    const enabled = status.enabled === true
    const activeCount = Number.isInteger(status.activeCount) ? status.activeCount : 0
    return {
      enabled,
      source: status.source === 'override' ? 'override' : 'default',
      // 诊断字段：全局开关是否被 /leader on|off 的运行期覆盖压住（UI 未知字段容错）。
      globalOverride: typeof runtime.globalOverridden === 'function'
        ? runtime.globalOverridden() === true
        : false,
      // 与 statusOf 同一口径：合同开 → 合同行数；显式关闭的 self 模式 → 1 行指令；其余 OFF → 0。
      lines: enabled ? countLines(info.text) : (status.selfMode === true ? 1 : 0),
      // 2026-12-05：显式关闭且 selfMode 非 silent → self 模式（客户端据此显示 OFF · self mode）。
      selfMode: status.selfMode === true,
      order: cfg.order,
      sessionScoped: typeof runtime.sessionStateAvailable === 'function'
        ? runtime.sessionStateAvailable() === true
        : status.sessionScoped === true,
      activeCount,
      routeGate: cfg.routeGate ?? 'audit',
      routeModelCheck: cfg.routeModelCheck ?? 'audit',
      selfExecCheck: typeof cfg.selfExecCheck === 'string' ? cfg.selfExecCheck : 'enforce',
      selfExecReadRun: typeof cfg.selfExecReadRun === 'string' ? cfg.selfExecReadRun : 'enforce',
      selfExecRunThreshold: Number.isInteger(cfg.selfExecRunThreshold)
        ? cfg.selfExecRunThreshold
        : 3,
      selfExecRunWindowMinutes: typeof cfg.selfExecRunWindowMinutes === 'number'
        && Number.isFinite(cfg.selfExecRunWindowMinutes)
        ? cfg.selfExecRunWindowMinutes
        : 10,
      archiveOnComplete: cfg.archiveOnComplete === true,
      // 子智能体默认思考等级：'' = 不覆盖；生效逻辑见 lib/subagent-effort.js。
      subagentReasoningEffort: typeof cfg.subagentReasoningEffort === 'string' ? cfg.subagentReasoningEffort : '',
      // UI-only visibility of the composer button; never the plugin on/off state.
      showInputToggle: cfg.showInputToggle === true,
      // 输入栏星标主题（只换外观、过场与触发音，不改变 OFF/ON 语义）。
      starTheme: cfg.starTheme === 'advent' || cfg.starTheme === 'overclock' || cfg.starTheme === 'king'
        ? cfg.starTheme
        : 'collapse',
      pluginVersion: PLUGIN_VERSION,
      themeNoticeVersion: typeof cfg.themeNoticeVersion === 'string' ? cfg.themeNoticeVersion : '',
      reuseWindowMinutes: cfg.reuseWindowMinutes,
      // W1：档位声明来源；每个模型的 efforts/declared 见 GET /models。
      effortSource: effortSource(),
      // 0.5.1：本会话自我执行计数与豁免态（?sessionId=… 才给；缺失为 null）。
      selfExec: selfExecSnapshot(sessionId),
      auditLogMaxMB: cfg.auditLogMaxMB,
      auditCounts: auditCounts(),
      // 0.3.0（D1）：本进程内的门禁/派活/子代理统计（只增不改；重启归零，见 docs/STATS.md）。
      stats: statsSnapshot(activeCount),
    }
  }

  function writeProtocolText(text) {
    const target = resolvePathValue(protocol.path)
    if (!target) throw httpError(500, 'protocol_unavailable', '协议覆盖文件路径不可用')
    try {
      mkdirSync(dirname(target), { recursive: true })
      const backup = resolvePathValue(protocol.backupPath) ?? target + '.bak'
      if (existsSync(target)) {
        try {
          copyFileSync(target, backup) // 写前 .bak；备份失败不阻断新文本落盘
        } catch (error) {
          degrade('http-api-protocol-backup', error)
        }
      }
      const body = text.endsWith('\n') ? text : text + '\n'
      const tmp = target + '.' + process.pid + '.' + seq++ + '.tmp'
      try {
        writeFileSync(tmp, body, 'utf8')
        renameSync(tmp, target)
      } catch (error) {
        try {
          rmSync(tmp, { force: true })
        } catch {
          // 清理失败不改变错误上报
        }
        throw error
      }
      return { ok: true, lines: countLines(text) }
    } catch (error) {
      if (error && typeof error === 'object' && error.status) throw error
      degrade('http-api-protocol-write', error)
      throw httpError(500, 'write_failed', '写入协议文本失败：' + (error instanceof Error ? error.message : String(error)))
    }
  }

  function removeProtocolFile() {
    const target = resolvePathValue(protocol.path)
    if (!target) return { ok: true, removed: false }
    try {
      if (!existsSync(target)) return { ok: true, removed: false }
      rmSync(target, { force: true })
      return { ok: true, removed: true }
    } catch (error) {
      degrade('http-api-protocol-remove', error)
      throw httpError(500, 'remove_failed', '删除协议覆盖文件失败')
    }
  }

  async function handleConfigPatch(req, res) {
    const patch = runtime.patchConfig
    if (typeof patch !== 'function') {
      return sendJson(res, 503, errorBody('config_unavailable', '运行期配置不可用'))
    }
    const body = await readJson(req, limit)
    const result = await patch(body)
    const payload = {
      ok: result?.ok === true,
      config: result?.config ?? liveConfig(),
      errors: Array.isArray(result?.errors) ? result.errors : [],
    }
    sendJson(res, payload.ok ? 200 : 400, payload)
  }

  /**
   * 删键（W2）：DELETE /config 与 POST /config/reset 共用。
   * body { keys: string[] }，只认 KNOWN_KEYS；未知键/空数组 → 400，不写盘。
   */
  async function handleConfigUnset(req, res) {
    if (typeof runtime.unsetConfig !== 'function') {
      return sendJson(res, 503, errorBody('config_unavailable', '运行期配置不可用'))
    }
    const body = await readJson(req, limit)
    const keys = body.keys
    if (!Array.isArray(keys) || keys.length === 0) {
      throw httpError(400, 'invalid_keys', 'body.keys 必须是非空字符串数组')
    }
    const result = runtime.unsetConfig(keys)
    const payload = {
      ok: result?.ok === true,
      config: result?.config ?? liveConfig(),
      errors: Array.isArray(result?.errors) ? result.errors : [],
      removed: Array.isArray(result?.removed) ? result.removed : [],
    }
    sendJson(res, payload.ok ? 200 : 400, payload)
  }

  /** /config：PATCH 合并写；DELETE = 按 keys 删键（回到 cordis 配置/出厂默认）。 */
  async function handleConfig(req, res, _url, method) {
    if (method === 'DELETE') return handleConfigUnset(req, res)
    return handleConfigPatch(req, res)
  }

  async function handleProtocol(req, res, url, method) {
    if (method === 'GET') {
      const info = protocolInfo()
      return sendJson(res, 200, { text: info.text, source: info.source })
    }
    if (method === 'PUT') {
      const body = await readJson(req, limit)
      if (typeof body.text !== 'string') {
        throw httpError(400, 'invalid_text', 'body.text 必须是字符串')
      }
      const text = body.text.trim()
      if (text.length === 0) throw httpError(400, 'empty_text', '协议文本不能为空')
      if (Buffer.byteLength(text, 'utf8') > limit) {
        throw httpError(400, 'text_too_large', '协议文本超过 ' + limit + ' 字节上限')
      }
      const result = writeProtocolText(text)
      return sendJson(res, 200, { ok: true, lines: result.lines })
    }
    return sendJson(res, 200, removeProtocolFile())
  }

  async function handleSession(req, res, url, method) {
    if (method === 'GET') {
      const raw = url.searchParams.get('sessionId')
      const sessionId = typeof raw === 'string' ? raw.trim() : ''
      if (!sessionId) throw httpError(400, 'invalid_session_id', '缺少 sessionId 查询参数')
      const enabled = typeof runtime.sessionEnabled === 'function'
        ? runtime.sessionEnabled(sessionId) === true
        : false
      const overridden = typeof runtime.sessionOverridden === 'function'
        ? runtime.sessionOverridden(sessionId) === true
        : false
      // 只读字段：官方「启用智能体团队协作」开关的真实状态。插件永不写它；读不到给 null。
      const selfMode = typeof runtime.selfMode === 'function' ? runtime.selfMode(sessionId) === true : false
      return sendJson(res, 200, { enabled, overridden, selfMode, teamMode: teamModeOf(sessionId) })
    }
    const body = await readJson(req, limit)
    const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : ''
    if (!sessionId) throw httpError(400, 'invalid_session_id', 'body.sessionId 必须是非空字符串')
    if (typeof body.enabled !== 'boolean') {
      throw httpError(400, 'invalid_enabled', 'body.enabled 必须是布尔值')
    }
    if (typeof runtime.setSessionState !== 'function') {
      return sendJson(res, 503, errorBody('session_unavailable', '会话状态存储不可用'))
    }
    const result = runtime.setSessionState(sessionId, body.enabled)
    if (!result || result.ok !== true) {
      const code = result?.code === 'unavailable' ? 503 : 500
      return sendJson(res, code, errorBody(result?.code ?? 'write_failed', result?.reason ?? '写入会话状态失败'))
    }
    // 写入只动插件自己的会话状态；teamMode 是官方开关的只读快照，供客户端决定要不要弹提示。
    const selfMode = typeof runtime.selfMode === 'function' ? runtime.selfMode(sessionId) === true : false
    return sendJson(res, 200, { ok: true, sessionId, enabled: body.enabled, overridden: true, selfMode, teamMode: teamModeOf(sessionId) })
  }

  /**
   * GET /models：宿主模型列表；读不到时如实返回 unavailable（runtime 侧已记一次 degraded）。
   * 每个模型的 efforts / declared 来自宿主 llm 服务（W1），返回前按 TTL 刷一次档位目录。
   */
  async function modelsInfo() {
    try {
      const value = typeof runtime.modelCatalogAsync === 'function'
        ? await runtime.modelCatalogAsync()
        : (typeof runtime.modelCatalog === 'function' ? runtime.modelCatalog() : null)
      if (isPlainObject(value)) {
        return {
          models: Array.isArray(value.models) ? value.models : [],
          source: typeof value.source === 'string' ? value.source : 'unavailable',
          // 官方 subagent-model-selection-settings：enabled 与 selectionDisabled 分开给，
          // 让设置页能区分「开关关着」和「列表为空」。
          enabled: typeof value.enabled === 'boolean' ? value.enabled : null,
          selectionDisabled: value.selectionDisabled === true,
          defaultModel: typeof value.defaultModel === 'string' ? value.defaultModel : null,
          defaultInherited: value.defaultInherited === true,
          // 只读暴露 preset 中 tool-subagent 的静态 agentOptions：有 provider+model 时
          // 官方 settingsDefaultRoute() 跳过「与父 Agent 相同」，spawn 被静态固定。
          staticAgentOptions: isPlainObject(value.staticAgentOptions) ? {
            ...(typeof value.staticAgentOptions.provider === 'string'
              ? { provider: value.staticAgentOptions.provider } : {}),
            ...(typeof value.staticAgentOptions.model === 'string'
              ? { model: value.staticAgentOptions.model } : {}),
            ...(typeof value.staticAgentOptions.reasoningEffort === 'string'
              ? { reasoningEffort: value.staticAgentOptions.reasoningEffort } : {}),
          } : null,
          effectiveRoutePinned: value.effectiveRoutePinned === true,
          note: typeof value.note === 'string' ? value.note : null,
          degraded: value.degraded === true,
          // W1：每个模型的 efforts/declared 来自宿主 llm 服务；来源单独标一层，
          // 读不到就是 unavailable（不冒充「该模型没有档位」）。
          effortSource: typeof value.effortSource === 'string' ? value.effortSource : 'unavailable',
        }
      }
    } catch (error) {
      degrade('http-api-models', error)
    }
    return {
      models: [],
      source: 'unavailable',
      enabled: false,
      selectionDisabled: true,
      defaultModel: null,
      defaultInherited: false,
      staticAgentOptions: null,
      effectiveRoutePinned: false,
      note: '宿主模型列表不可用',
      degraded: true,
      effortSource: 'unavailable',
    }
  }

  const routes = [
    { path: '/state', methods: ['GET'], handle: async (_req, res, url) => sendJson(res, 200, buildState(url)) },
    { path: '/models', methods: ['GET'], handle: async (_req, res) => sendJson(res, 200, await modelsInfo()) },
    { path: '/config', methods: ['PATCH', 'DELETE'], handle: handleConfig },
    { path: '/config/reset', methods: ['POST', 'DELETE'], handle: handleConfigUnset },
    { path: '/protocol', methods: ['GET', 'PUT', 'DELETE'], handle: handleProtocol },
    { path: '/session', methods: ['GET', 'POST'], handle: handleSession },
  ]

  async function handler(req, res) {
    try {
      if (!isLocalRequest(req)) {
        return sendJson(res, 403, errorBody('forbidden', '只接受本机请求（loopback）'))
      }
      const method = typeof req?.method === 'string' ? req.method.toUpperCase() : ''
      const url = parseUrl(req?.url)
      const subPath = subPathOf(url.pathname)
      const route = subPath === null ? null : routes.find((row) => row.path === subPath)
      if (!route) {
        return sendJson(res, 404, errorBody('not_found', '未知路由 ' + url.pathname))
      }
      if (!route.methods.includes(method)) {
        return sendJson(
          res,
          405,
          errorBody('method_not_allowed', '该路由只支持 ' + route.methods.join(' / ')),
          { allow: route.methods.join(', ') },
        )
      }
      // 404 / 405 先判（无副作用），再对写方法问宿主准入并做跨站 / content-type 守卫，最后才进 handler。
      await assertWriteAllowed(req, method, rejectWrite)
      await route.handle(req, res, url, method)
    } catch (error) {
      const status = Number.isInteger(error?.status) ? error.status : 500
      const code = typeof error?.code === 'string' ? error.code : 'internal_error'
      const message = error instanceof Error ? error.message : String(error)
      if (status >= 500) degrade('http-api', error)
      try {
        if (res && res.writableEnded !== true && res.headersSent !== true) {
          sendJson(res, status, errorBody(code, message))
        }
      } catch {
        // 响应已经发出去/连接已断：不能再抛
      }
    }
  }

  return {
    handler,
    route: { kind: 'prefix', path: API_PREFIX, handler },
  }
}
