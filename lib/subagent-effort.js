/**
 * lib/subagent-effort.js — 子智能体默认思考等级（0.7.2）。
 *
 * 宿主 0.4 的官方 subagent 工具只在「本次显式带上 reasoning_effort」或
 * tool-subagent.config.agentOptions 静态配置时给子代理指定档位；官方子代理页的
 * defaultModel 只含 provider/model，应用它时还会清空 reasoningEffort。
 *
 * 本模块不接管模型路由、不改工具参数、不写官方配置：在 subagent/start 时由
 * 插件调用宿主 Agent 的公开 API `agent.model.select({provider, model, reasoningEffort})`，
 * 把已经由官方插件选好的子代理路由的思考等级改成用户在本页选择的值。
 * 生效时机是子代理首个步骤准备之前（宿主在派发首条消息前同步发出 start 事件）。
 *
 * 作用域：全部本地官方子代理（provider === 'spawn' 或 'fork' 且 local === true）；
 * 外部 provider 不动。模型路由始终由官方插件决定，本模块只改思考等级。
 * 优先级：spawn 上显式（非静态配置的）reasoningEffort > 本页设置 > 静态/模型默认；
 * fork 不接收模型参数、其既有档位来自父代理继承，因此本页设置可直接覆盖它。
 * 只有目标模型在宿主声明过的档位里能匹配到配置值时才会写入；声明读不到就不猜、不写。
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
 * 纯判定：是否要给这个刚启动的子代理改档位。
 * @returns {{action: 'apply', reason: 'apply', selection: {provider: string, model: string, reasoningEffort: string}} | {action: 'skip', reason: string}}
 */
export function planSubagentEffort(input) {
  const { configured, provider, local, current, staticEffort, declaredEfforts } = input || {}
  const wanted = normalizeReasoningEffort(configured)
  if (wanted === '') return { action: 'skip', reason: 'not-configured' }
  if (local !== true) return { action: 'skip', reason: 'non-local' }
  if (provider !== 'spawn' && provider !== 'fork') return { action: 'skip', reason: 'provider' }
  if (!current || typeof current !== 'object'
    || typeof current.provider !== 'string' || current.provider.length === 0
    || typeof current.model !== 'string' || current.model.length === 0) {
    return { action: 'skip', reason: 'no-route' }
  }
  const existing = typeof current.reasoningEffort === 'string' && current.reasoningEffort.length > 0
    ? current.reasoningEffort
    : null
  const pinnedStatic = normalizeReasoningEffort(staticEffort)
  // spawn 已有档位且不是官方静态默认 → 调用方显式指定，尊重它。
  // fork 没有模型/档位参数，既有档位只是从父代理继承，不算显式指定。
  if (provider === 'spawn' && existing !== null && (pinnedStatic === '' || existing !== pinnedStatic)) {
    return { action: 'skip', reason: 'explicit-effort' }
  }
  const match = matchDeclaredEffort(declaredEfforts, wanted)
  if (match === null) return { action: 'skip', reason: 'undeclared' }
  if (existing === match) return { action: 'skip', reason: 'already-set' }
  return {
    action: 'apply',
    reason: 'apply',
    selection: { provider: current.provider, model: current.model, reasoningEffort: match },
  }
}

/**
 * 读官方 tool-subagent 静态配置里的 agentOptions.reasoningEffort（只读）。
 * 只看顶层 loader 条目及其预设内的 plugins 列表；读不到返回 ''。
 */
export function findStaticSubagentEffort(configEditor, providerName) {
  if (!configEditor || typeof configEditor.configuration !== 'function'
    || typeof providerName !== 'string' || providerName === '') return ''
  let found = ''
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
      const effort = normalizeReasoningEffort(value.agentOptions.reasoningEffort)
      if (effort !== '') found = effort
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
    return ''
  }
  return found
}
