/**
 * lib/subagent-effort.js — 子智能体默认思考等级（0.7.2）。
 *
 * 宿主 0.4 的官方 subagent 工具只在「本次显式带上 reasoning_effort」或
 * tool-subagent.config.agentOptions 静态配置时给子代理指定档位；官方子代理页的
 * defaultModel 只含 provider/model，应用它时还会清空 reasoningEffort。
 *
 * 在 subagent/start 时由插件调用宿主 Agent 的公开 API
 * `agent.model.select({provider, model, reasoningEffort})`：
 * - spawn 的模型路由由官方插件决定，本模块只调整思考等级；
 * - fork 在官方保存了默认子代理模型时也切换到这个官方默认路由（不再继承主模型），
 *   未保存默认模型时保留继承路由，只调整思考等级。本模块始终不自行挑选模型。
 * 生效时机是子代理首个步骤准备之前（宿主在派发首条消息前同步发出 start 事件）。
 *
 * 作用域：全部本地官方子代理（provider === 'spawn' 或 'fork' 且 local === true）；
 * 外部 provider 不动。
 * 优先级：spawn 上显式（非静态配置的）reasoningEffort > 本页设置 > 静态/模型默认；
 * fork 不接收模型参数、其既有档位来自父代理继承，因此本页设置可直接覆盖它。
 * 思考等级只有在目标模型于宿主声明过的档位里能匹配到配置值时才写入；声明读不到就不猜、不写。
 */

export const REASONING_EFFORT_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,39}$/

/** 合法档位 id 或空串（不覆盖）；非字符串/非法/超长一律回落空串。 */
export function normalizeReasoningEffort(value) {
  if (typeof value !== 'string') return ''
  const text = value.trim()
  return REASONING_EFFORT_RE.test(text) ? text : ''
}

/** 在宿主声明的档位里找大小写不敏感匹配；返回宿主声明的规范写法或 null。 */
export function matchDeclaredEffort(declared, wanted) {
  const wantedId = normalizeReasoningEffort(wanted)
  if (wantedId === '' || !Array.isArray(declared)) return null
  const lower = wantedId.toLowerCase()
  for (const effort of declared.slice(0, 40)) {
    if (typeof effort !== 'string') continue
    const id = effort.trim()
    if (id.length === 0 || id.length > 40) continue
    if (id.toLowerCase() === lower) return id
  }
  return null
}

/**
 * 规范化官方 defaultRoute() 返回值；不完整返回 null。
 */
function normalizeRoute(route) {
  if (!route || typeof route !== 'object') return null
  const provider = typeof route.provider === 'string' ? route.provider.trim() : ''
  const model = typeof route.model === 'string' ? route.model.trim() : ''
  return provider !== '' && model !== '' ? { provider, model } : null
}

/**
 * 纯判定：是否要给这个刚启动的子代理写一次模型选择（模型和/或档位）。
 * - `declaredEfforts`: 当前模型声明档位（旧调用方）；`declaredFor(provider, model)`:
 *   按目标路由取声明档位（fork 切到官方默认模型时用它）。
 * - `defaultRoute`: 官方保存的默认子代理模型；仅 fork 使用。未提供/无效时 fork 保留继承路由。
 * @returns {{action: 'apply', reason: 'apply', selection: {provider: string, model: string, reasoningEffort?: string}, effortReason?: string} | {action: 'skip', reason: string}}
 */
export function planSubagentEffort(input) {
  const {
    configured, provider, local, current, staticEffort, declaredEfforts,
    declaredFor, defaultRoute, preserveExplicit = true,
  } = input || {}
  const wanted = normalizeReasoningEffort(configured)
  if (local !== true) return { action: 'skip', reason: 'non-local' }
  if (provider !== 'spawn' && provider !== 'fork') return { action: 'skip', reason: 'provider' }
  if (!current || typeof current !== 'object'
    || typeof current.provider !== 'string' || current.provider.length === 0
    || typeof current.model !== 'string' || current.model.length === 0) {
    return { action: 'skip', reason: 'no-route' }
  }
  const existing = typeof current.reasoningEffort === 'string' && current.reasoningEffort.trim().length > 0
    ? current.reasoningEffort
    : null
  const effortsFor = (routeProvider, routeModel) => {
    if (typeof declaredFor === 'function') {
      try {
        const list = declaredFor(routeProvider, routeModel)
        if (Array.isArray(list)) return list
      } catch {
        return []
      }
    }
    return Array.isArray(declaredEfforts) ? declaredEfforts : []
  }

  const official = normalizeRoute(defaultRoute)
  const isFork = provider === 'fork'
  const keepExplicit = !isFork && preserveExplicit === true
  const routeChanged = official !== null
    && (official.provider !== current.provider || official.model !== current.model)

  if (keepExplicit) {
    // 官方模型允许列表开启时，spawn 可被调用方显式指定路由或档位，必须尊重。
    if (routeChanged) return { action: 'skip', reason: 'explicit-route' }
    if (wanted === '') return { action: 'skip', reason: 'not-configured' }
    const pinnedStatic = normalizeReasoningEffort(staticEffort)
    if (existing !== null && (pinnedStatic === '' || existing !== pinnedStatic)) {
      return { action: 'skip', reason: 'explicit-effort' }
    }
  }

  const targetProvider = official !== null ? official.provider : current.provider
  const targetModel = official !== null ? official.model : current.model
  const sameRoute = targetProvider === current.provider && targetModel === current.model

  if (wanted === '' && official === null) return { action: 'skip', reason: 'not-configured' }

  let targetEffort = null
  let effortReason
  if (wanted !== '') {
    const match = matchDeclaredEffort(effortsFor(targetProvider, targetModel), wanted)
    if (match === null) {
      if (sameRoute) return { action: 'skip', reason: 'undeclared' }
      // 路由已经要切到官方默认模型；档位未被目标模型声明时不写入旧档位，回落模型默认。
      effortReason = 'undeclared'
    } else {
      targetEffort = match
    }
  }

  if (sameRoute && targetEffort === existing) return { action: 'skip', reason: 'already-set' }
  const selection = { provider: targetProvider, model: targetModel }
  if (targetEffort !== null) selection.reasoningEffort = targetEffort
  return effortReason === undefined
    ? { action: 'apply', reason: 'apply', selection }
    : { action: 'apply', reason: 'apply', selection, effortReason }
}

/**
 * 只读遍历顶层 loader 条目及其预设内的 plugins 列表，找出 provider===providerName
 * 且带 agentOptions 的 tool-subagent 配置，把 agentOptions 交给回调。
 */
function visitStaticSubagentAgentOptions(configEditor, providerName, onOptions) {
  if (!configEditor || typeof configEditor.configuration !== 'function'
    || typeof providerName !== 'string' || providerName === '') return
  const seen = new Set()
  const walk = (value, depth) => {
    if (depth > 10 || value === null || typeof value !== 'object' || seen.has(value)) return
    seen.add(value)
    if (Array.isArray(value)) {
      for (const item of value) walk(item, depth + 1)
      return
    }
    if (value.provider === providerName
      && value.agentOptions !== null && typeof value.agentOptions === 'object' && !Array.isArray(value.agentOptions)) {
      onOptions(value.agentOptions)
    }
    if (Array.isArray(value.plugins)) walk(value.plugins, depth + 1)
    if (value.config !== null && typeof value.config === 'object') walk(value.config, depth + 1)
  }
  try {
    for (const item of configEditor.configuration()) {
      if (!item || typeof item !== 'object') continue
      walk(item.override, 0)
      walk(item.inherited, 0)
      if (item.entry && item.entry.options && item.entry.options.config !== undefined) {
        walk(item.entry.options.config, 0)
      }
    }
  } catch {
    return
  }
}

/**
 * 读官方 tool-subagent 静态配置里的 agentOptions.reasoningEffort（只读）。
 * 只看顶层 loader 条目及其预设内的 plugins 列表；读不到返回 ''。
 */
export function findStaticSubagentEffort(configEditor, providerName) {
  let found = ''
  visitStaticSubagentAgentOptions(configEditor, providerName, (options) => {
    const effort = normalizeReasoningEffort(options.reasoningEffort)
    if (effort !== '') found = effort
  })
  return found
}

/**
 * 读官方 tool-subagent 静态配置里的 agentOptions（只读）：{ provider, model, reasoningEffort }，
 * 缺失字段为空串；没有任何 agentOptions 返回 null。不写配置、不猜默认值。
 * 官方 settingsDefaultRoute() 在这些静态 provider/model 存在时会直接跳过「与父 Agent 相同」，
 * 因此设置页需要如实提示实际 spawn 路由被静态固定。
 */
export function findStaticSubagentAgentOptions(configEditor, providerName) {
  let found = null
  visitStaticSubagentAgentOptions(configEditor, providerName, (options) => {
    found = {
      provider: typeof options.provider === 'string' ? options.provider.trim() : '',
      model: typeof options.model === 'string' ? options.model.trim() : '',
      reasoningEffort: normalizeReasoningEffort(options.reasoningEffort),
    }
  })
  return found
}
