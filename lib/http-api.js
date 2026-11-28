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
 * 安全边界（与 reload-buttons 同一口径）：
 *   - 只接受 loopback（127.0.0.0/8、::1、::ffff:127.x）；
 *   - 每个子路径有方法白名单，其它方法 405；
 *   - 请求体 ≤ 64KB；JSON 解析失败 / 缺字段 → 400；
 *   - 全部失败都以 JSON 返回，handler 自身绝不抛。
 */
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { dirname } from 'node:path'
import { getAuditWriteFailures } from './audit.js'

/** 路由前缀（全部路由都挂在它下面）。 */
export const API_PREFIX = '/dsh-leader/api'

/** 请求体上限：64KB。 */
export const MAX_BODY_BYTES = 64 * 1024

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
 * }} options
 * @returns {{ route: object, handler: (req, res) => Promise<void> }}
 */
export function createHttpApi(options = {}) {
  const runtime = options.runtime ?? {}
  const protocol = isPlainObject(options.protocol) ? options.protocol : {}
  const limit = Number.isInteger(options.maxBodyBytes) && options.maxBodyBytes > 0
    ? options.maxBodyBytes
    : MAX_BODY_BYTES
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
   * 形状固定：dispatchCount / deniesByGate（五键，未知键丢弃）/ activeCount /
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

  function buildState() {
    const cfg = liveConfig()
    let status = {}
    try {
      status = typeof runtime.status === 'function' ? runtime.status(null, true) : {}
    } catch (error) {
      degrade('http-api-status', error)
      status = {}
    }
    const info = protocolInfo()
    const watchdog = isPlainObject(cfg.watchdog) ? cfg.watchdog : {}
    const activeCount = Number.isInteger(status.activeCount) ? status.activeCount : 0
    // D2：生效的活跃子代理上限——宿主 settings 优先，读不到才回退 config。
    let capInfo = null
    try {
      capInfo = typeof runtime.dispatchCapInfo === 'function' ? runtime.dispatchCapInfo() : null
    } catch (error) {
      degrade('http-api-dispatch-cap', error)
      capInfo = null
    }
    // Boss 2026-11-28：插件软限额不封顶到宿主上限；concurrencyLimit=null 时不拦（走原版 dsh）。
    // 设置值 N 由门禁按活跃 agent 数拦；/state 仍暴露宿主上限供 UI 参考。
    let capDetail = null
    try {
      capDetail = typeof runtime.dispatchCapDetail === 'function' ? runtime.dispatchCapDetail() : null
    } catch (error) {
      degrade('http-api-dispatch-cap', error)
      capDetail = null
    }
    const capLimit = Number.isInteger(cfg.concurrencyLimit) && cfg.concurrencyLimit > 0
      ? cfg.concurrencyLimit
      : (capInfo && Number.isInteger(capInfo.limit) && capInfo.limit > 0
        ? capInfo.limit
        : cfg.maxActiveSubagents)
    return {
      enabled: status.enabled === true,
      source: status.source === 'override' ? 'override' : 'default',
      // 诊断字段：全局开关是否被 /leader on|off 的运行期覆盖压住（UI 未知字段容错）。
      globalOverride: typeof runtime.globalOverridden === 'function'
        ? runtime.globalOverridden() === true
        : false,
      lines: countLines(info.text),
      order: cfg.order,
      sessionScoped: typeof runtime.sessionStateAvailable === 'function'
        ? runtime.sessionStateAvailable() === true
        : status.sessionScoped === true,
      activeCount,
      routeGate: cfg.routeGate ?? 'audit',
      routeModelCheck: cfg.routeModelCheck ?? 'audit',
      selfExecCheck: typeof cfg.selfExecCheck === 'string' ? cfg.selfExecCheck : 'enforce',
      selfExecReadRun: typeof cfg.selfExecReadRun === 'string' ? cfg.selfExecReadRun : 'audit',
      selfExecRunThreshold: Number.isInteger(cfg.selfExecRunThreshold)
        ? cfg.selfExecRunThreshold
        : 3,
      selfExecRunWindowMinutes: typeof cfg.selfExecRunWindowMinutes === 'number'
        && Number.isFinite(cfg.selfExecRunWindowMinutes)
        ? cfg.selfExecRunWindowMinutes
        : 10,
      dispatchModel: typeof cfg.dispatchModel === 'string' && cfg.dispatchModel.length > 0
        ? cfg.dispatchModel
        : null,
      dispatchEffort: typeof cfg.dispatchEffort === 'string' ? cfg.dispatchEffort : null,
      dispatchModelRequired: typeof cfg.dispatchModelRequired === 'string'
        ? cfg.dispatchModelRequired
        : 'off',
      parallelFirst: cfg.parallelFirst === true,
      archiveOnComplete: cfg.archiveOnComplete === true,
      reuseWindowMinutes: cfg.reuseWindowMinutes,
      sliceGroupSize: cfg.sliceGroupSize,
      maxActiveSubagents: cfg.maxActiveSubagents,
      // 软限额生效值：concurrencyLimit 设置时就是它；未设置时按宿主上限（供 UI 参考，插件不拦）。
      effectiveMaxActiveSubagents: capLimit,
      capSource: capInfo?.source === 'host-settings' ? 'host-settings' : 'config',
      concurrencyLimit: Number.isInteger(cfg.concurrencyLimit) && cfg.concurrencyLimit > 0
        ? cfg.concurrencyLimit
        : null,
      hostMaxActiveSubagents: capDetail && Number.isInteger(capDetail.hostLimit)
        ? capDetail.hostLimit
        : capLimit,
      hostCapSource: capDetail?.hostSource === 'host-settings' ? 'host-settings' : 'config',
      // W1：档位声明来源；每个模型的 efforts/declared 见 GET /models。
      effortSource: effortSource(),
      dispatchCapMode: typeof cfg.dispatchCapMode === 'string' ? cfg.dispatchCapMode : 'enforce',
      watchdog: {
        enabled: watchdog.enabled === true,
        silentMinutes: watchdog.silentMinutes,
      },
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
    const patch = typeof runtime.patchConfigAsync === 'function'
      ? runtime.patchConfigAsync.bind(runtime)
      : runtime.patchConfig
    if (typeof patch !== 'function') {
      return sendJson(res, 503, errorBody('config_unavailable', '运行期配置不可用'))
    }
    const body = await readJson(req, limit)
    // patchConfigAsync：dispatchEffort 还要对目标模型的声明档位做一次校验（W1）。
    const result = await patch(body)
    const payload = {
      ok: result?.ok === true,
      config: result?.config ?? liveConfig(),
      errors: Array.isArray(result?.errors) ? result.errors : [],
    }
    // 非法档位时把「可选档位」单独给出来，设置页不必解析错误文案。
    if (Array.isArray(result?.allowedEfforts) && result.allowedEfforts.length > 0) {
      payload.allowedEfforts = result.allowedEfforts
    }
    sendJson(res, payload.ok ? 200 : 400, payload)
  }

  /**
   * 删键（W2）：DELETE /config 与 POST /config/reset 共用。
   * body { keys: string[] }，只认 KNOWN_KEYS；未知键/空数组 → 400，不写盘。
   * 「删键回默认」不能靠 PATCH null：dispatchModel/dispatchEffort 的 null 是
   * 「跟随主模型」这个合法值，不是删除。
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
      return sendJson(res, 200, { enabled, overridden })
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
    return sendJson(res, 200, { ok: true, sessionId, enabled: body.enabled, overridden: true })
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
      note: '宿主模型列表不可用',
      degraded: true,
      effortSource: 'unavailable',
    }
  }

  const routes = [
    { path: '/state', methods: ['GET'], handle: async (_req, res) => sendJson(res, 200, buildState()) },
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
