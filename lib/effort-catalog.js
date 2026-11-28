/**
 * lib/effort-catalog.js — 宿主模型「思考档位声明」读取源（W1）。
 *
 * 权威来源是宿主的 llm 服务（cordis 服务名 'llm'，不是 modelCatalog）：
 *   ctx.get('llm').listProviders() → [{ id, name }]
 *   ctx.get('llm').listModels(providerId) → [{ id, name, ... }]
 *   await ctx.get('llm').resolveModelInfo(providerId, modelId)
 *     → { ..., reasoning?: { efforts: [{ id, name, description? }], defaultEffort? } }
 * 宿主只在确有档位能力时给 reasoning（pi-ai adapter 在 model 无 reasoning 元数据时整个省略），
 * 所以「没有 reasoning」= 没有声明，本模块返回 efforts: [] + declared: false，绝不编造档位。
 *
 * 读取是异步的（resolveModelInfo 返回 Promise），但门禁/设置页要同步判断，于是：
 *   1. refresh() 拉一份全量快照进缓存（30s TTL，失败 5s 内可重试）；
 *   2. lookup(provider, model) 同步读缓存 —— 没读到就按「未声明」处理（declared:false）。
 * 每次读都不抛；宿主服务缺失/单个 provider 失败只记一次 degraded（同一键只记一次）。
 *
 * 返回形状：
 *   lookup() → { efforts: string[], declared: boolean, defaultEffort: string|null, source }
 *   meta()   → { source, loaded, providers, models, refreshedAt, degraded }
 *   - source：'host-llm'（读到宿主目录）| 'unavailable'（宿主服务不可用/读取失败）| 'pending'（还没读过）
 *   - declared = efforts.length > 0：宿主声明了可选档位才算「有声明」。
 */
export const EFFORT_CACHE_TTL_MS = 30_000

/** 读不到时更短的重试间隔：llm 服务晚挂载时不必等满 30s。 */
export const EFFORT_RETRY_TTL_MS = 5_000

/** 允许的 source 取值（诊断与测试共用）。 */
export const EFFORT_SOURCES = Object.freeze(['host-llm', 'unavailable', 'pending'])

/** 单次扫描上限：防止异常宿主目录把刷新拖死。 */
export const EFFORT_MAX_PROVIDERS = 24
export const EFFORT_MAX_MODELS = 200

const isPlainObject = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

function textOrNull(value) {
  if (typeof value !== 'string') return null
  const text = value.trim()
  return text.length > 0 ? text : null
}

function renderError(value) {
  try {
    if (value instanceof Error) return value.name + ': ' + value.message
    return String(value)
  } catch {
    return '<unrenderable error>'
  }
}

/** reasoning 字段 → { ids, defaultEffort }；形状不对的部分直接丢弃。 */
function readEfforts(info) {
  const reasoning = isPlainObject(info) ? info.reasoning : null
  if (!isPlainObject(reasoning) || !Array.isArray(reasoning.efforts)) {
    return { ids: [], defaultEffort: null }
  }
  const ids = []
  const seen = new Set()
  for (const effort of reasoning.efforts.slice(0, 40)) {
    const id = isPlainObject(effort) ? textOrNull(effort.id) : textOrNull(effort)
    if (id === null) continue
    const key = id.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    ids.push(id)
  }
  const declaredDefault = textOrNull(reasoning.defaultEffort)
  const defaultEffort = declaredDefault !== null && ids.some((id) => id.toLowerCase() === declaredDefault.toLowerCase())
    ? ids.find((id) => id.toLowerCase() === declaredDefault.toLowerCase())
    : null
  return { ids, defaultEffort }
}

/**
 * 创建思考档位目录。
 * @param {{
 *   llm?: (() => unknown)|unknown, now?: () => number, ttlMs?: number, retryTtlMs?: number,
 *   onDegrade?: (error: Error) => void, maxProviders?: number, maxModels?: number,
 * }} [options]
 */
export function createEffortCatalog(options = {}) {
  const opts = isPlainObject(options) ? options : {}
  const now = typeof opts.now === 'function' ? opts.now : Date.now
  const ttlMs = Number.isFinite(opts.ttlMs) && opts.ttlMs >= 0 ? opts.ttlMs : EFFORT_CACHE_TTL_MS
  const retryTtlMs = Number.isFinite(opts.retryTtlMs) && opts.retryTtlMs >= 0
    ? opts.retryTtlMs
    : EFFORT_RETRY_TTL_MS
  const maxProviders = Number.isInteger(opts.maxProviders) && opts.maxProviders > 0
    ? opts.maxProviders
    : EFFORT_MAX_PROVIDERS
  const maxModels = Number.isInteger(opts.maxModels) && opts.maxModels > 0
    ? opts.maxModels
    : EFFORT_MAX_MODELS
  const readLlm = () => (typeof opts.llm === 'function' ? opts.llm() : opts.llm)

  const notified = new Set()
  /** entries: Map<'provider/model', { provider, model, efforts, declared, defaultEffort }> */
  const entries = new Map()
  /** byModel: Map<'model', entry[]> —— 只写 model 时按模型名反查。 */
  const byModel = new Map()
  const state = {
    source: 'pending',
    loaded: false,
    at: 0,
    providers: 0,
    models: 0,
    degraded: false,
    reading: null,
    // 静默预热失败过：下一次「真需要」（非 silent）不受 TTL 限制，立刻重读并如实记降级。
    silentMiss: false,
  }

  function notify(key, error, silent = false) {
    if (silent) return
    if (notified.has(key)) return
    notified.add(key)
    state.degraded = true
    try {
      if (typeof opts.onDegrade === 'function') opts.onDegrade(error instanceof Error ? error : new Error(String(error)))
    } catch {
      // 降级记录自身失败不影响读取
    }
  }

  function reset() {
    entries.clear()
    byModel.clear()
    state.providers = 0
    state.models = 0
  }

  function remember(entry) {
    entries.set((entry.provider + '/' + entry.model).toLowerCase(), entry)
    const list = byModel.get(entry.model.toLowerCase())
    if (list === undefined) byModel.set(entry.model.toLowerCase(), [entry])
    else if (!list.includes(entry)) list.push(entry)
  }

  async function load(silent = false) {
    let llm = null
    try {
      llm = readLlm()
    } catch (error) {
      notify('llm-read', new Error('读取宿主 llm 服务失败：' + renderError(error)), silent)
      return false
    }
    if (!llm || typeof llm.listProviders !== 'function' || typeof llm.listModels !== 'function') {
      notify('llm-missing', new Error('宿主 llm 服务不可用（ctx.get(\'llm\') 读不到）：思考档位按未声明处理。'), silent)
      return false
    }
    let providers = null
    try {
      providers = llm.listProviders()
    } catch (error) {
      notify('providers', new Error('读取宿主 LLM provider 列表失败：' + renderError(error)))
      return false
    }
    if (!Array.isArray(providers)) {
      notify('providers-shape', new Error('宿主 llm.listProviders() 未返回数组：思考档位按未声明处理。'))
      return false
    }

    reset()
    let providerCount = 0
    for (const provider of providers.slice(0, maxProviders)) {
      const providerId = isPlainObject(provider) ? textOrNull(provider.id) : null
      if (providerId === null) continue
      providerCount += 1
      let models = null
      try {
        models = await llm.listModels(providerId)
      } catch (error) {
        notify('models:' + providerId, new Error('读取 ' + providerId + ' 的模型列表失败：' + renderError(error)))
        continue
      }
      if (!Array.isArray(models)) continue
      for (const model of models.slice(0, maxModels)) {
        const modelId = isPlainObject(model) ? textOrNull(model.id) : null
        if (modelId === null) continue
        let info = model
        if (typeof llm.resolveModelInfo === 'function') {
          try {
            const resolved = await llm.resolveModelInfo(providerId, modelId)
            if (isPlainObject(resolved)) info = resolved
          } catch (error) {
            // 单个模型解析失败：不留条目 = 未声明，不猜。
            notify('resolve:' + providerId + '/' + modelId,
              new Error('解析 ' + providerId + '/' + modelId + ' 的思考档位失败：' + renderError(error)))
            continue
          }
        }
        const efforts = readEfforts(info)
        remember({
          provider: providerId,
          model: modelId,
          efforts: efforts.ids,
          declared: efforts.ids.length > 0,
          defaultEffort: efforts.defaultEffort,
        })
      }
    }
    state.providers = providerCount
    state.models = entries.size
    return true
  }

  function stamp(result) {
    state.at = now()
    state.source = result ? 'host-llm' : 'unavailable'
    state.loaded = result
    return state.source
  }

  /**
   * 拉一次全量快照（并发去重）。force=false 时按 TTL 复用缓存。
   * options.silent：启动预热用——llm 还没挂载时不写 degraded（第一次真正需要时再如实记）。
   * @param {boolean} [force]
   * @param {{ silent?: boolean }} [optionsArg]
   */
  function refresh(force = false, optionsArg = {}) {
    const silent = optionsArg?.silent === true
    const stampNow = now()
    const age = state.at === 0 ? Number.POSITIVE_INFINITY : stampNow - state.at
    const effectiveTtl = state.source === 'host-llm' ? ttlMs : retryTtlMs
    const mustRetry = state.silentMiss === true && silent !== true
    if (!force && !mustRetry && state.at !== 0 && age >= 0 && age < effectiveTtl) {
      return Promise.resolve(state.source)
    }
    if (state.reading !== null) return state.reading
    const run = (async () => {
      try {
        const ok = await load(silent)
        state.silentMiss = !ok && silent === true
        return stamp(ok)
      } catch (error) {
        notify('load', new Error('读取宿主思考档位失败：' + renderError(error)), silent)
        state.silentMiss = silent === true
        return stamp(false)
      } finally {
        state.reading = null
      }
    })()
    state.reading = run
    return run
  }

  /**
   * 最多等 timeoutMs 的刷新；超时就用现有缓存，绝不抛。
   * @param {{ timeoutMs?: number }} [options]
   */
  function ensureFresh(optionsArg = {}) {
    const timeoutMs = Number.isFinite(optionsArg?.timeoutMs) && optionsArg.timeoutMs >= 0
      ? optionsArg.timeoutMs
      : 1_500
    const pending = refresh(false)
    if (timeoutMs === 0) return pending.then(() => meta())
    return new Promise((resolve) => {
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        resolve(meta())
      }, timeoutMs)
      if (typeof timer?.unref === 'function') timer.unref()
      pending.then(() => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(meta())
      }, () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(meta())
      })
    })
  }

  /** 同步查一份声明；查不到按未声明处理（declared:false），绝不猜。 */
  function lookup(provider, model) {
    const providerId = textOrNull(provider)
    const modelId = textOrNull(model)
    const empty = { efforts: [], declared: false, defaultEffort: null, source: state.source }
    if (modelId === null) return empty
    if (providerId !== null) {
      const hit = entries.get((providerId + '/' + modelId).toLowerCase())
      return hit === undefined ? empty : { ...hit, source: state.source }
    }
    const candidates = byModel.get(modelId.toLowerCase())
    if (candidates === undefined || candidates.length === 0) return empty
    // 只写模型名时：同名模型只有一个来源才算命中，多个来源不猜。
    if (candidates.length > 1) return { ...empty, ambiguous: true }
    return { ...candidates[0], source: state.source }
  }

  function meta() {
    return {
      source: state.source,
      loaded: state.loaded,
      providers: state.providers,
      models: state.models,
      refreshedAt: state.at === 0 ? null : state.at,
      degraded: state.degraded,
    }
  }

  return { refresh, ensureFresh, lookup, meta }
}
