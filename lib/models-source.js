/**
 * lib/models-source.js — 官方「Agent 可选子代理模型」设置的读取源（0.3）。
 *
 * 官方设置由 @deepseek-ai/dsh-tool-subagent/model-selection-settings 拥有：
 *   id: subagent-model-selection-settings
 *   config: { enabled: boolean（默认 false）, allowedModels: [{ provider, model }]（默认 []）,
 *             defaultModel?: { provider, model } }
 *   服务名 subagentModelSelection（cordis Service，ctx.get('subagentModelSelection')）。
 * schemastery 的 z.array(AllowedModelRouteSchema) 要求 provider/model 都是非空字符串。
 *
 * 读取优先级（高 → 低）：
 *   1. 宿主服务 ctx.get('subagentModelSelection')（存在即权威）；
 *   2. $DSH_HOME/profiles/<名>/cordis.patch.yml 里该 id 的 config；
 *   3. DSH_LEADER_MODELS 环境变量（逗号分隔或 JSON 数组，本地兜底）；
 *   4. unavailable（如实降级，不伪造候选模型）。
 *
 * 返回形状：
 *   { models: [{ provider, model, id, efforts: string[], declared: boolean, defaultEffort? }],
 *     source, enabled, selectionDisabled, defaultModel, profile?, note?, degraded }
 *   - efforts / declared：宿主 llm 服务声明的思考档位（W1）。没有声明就是 efforts: [] + declared: false，
 *     绝不编造；取值由 createModelsSource({ effortsFor }) 注入，本模块只负责挂在每个模型上。
 *   - enabled：官方开关；env 兜底时是 null（不是官方状态）；不可用时 false。
 *   - selectionDisabled = enabled === false（官方关掉 = 子代理不能选模型）；
 *   - defaultModel：官方 defaultModel 的 id（独立于 enabled/allowedModels，且在候选列表里排首位）；
 *     旧宿主/旧配置没有该项时才退回列表首项；
 *   - defaultInherited：true 表示官方/回退配置未保存固定默认模型（「与父 Agent 相同」），
 *     此时 defaultModel 为 null，allowedModels 仍作为参考列表保留；profile-patch 有显式
 *     defaultModel 或旧宿主无 defaultRoute() 时按显式默认/列表首项处理。
 *
 * 缓存：30s TTL；过期后按 mtime+size 重读，文件没变就继续用缓存。
 * 解析失败只记一次 degraded（同一实例），绝不抛。
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

/** 官方设置 id（cordis.patch.yml 的 - id: 行）。 */
export const SETTINGS_ID = 'subagent-model-selection-settings'

/** 每个 profile 的补丁文件名。 */
export const PROFILE_PATCH_NAME = 'cordis.patch.yml'

/** 本地兜底环境变量名。 */
export const MODELS_ENV_NAME = 'DSH_LEADER_MODELS'

/** 缓存 TTL：30 秒。 */
export const MODELS_CACHE_TTL_MS = 30_000

const UNAVAILABLE_NOTE = '未读到官方 subagent-model-selection 设置：宿主服务、profiles/*/cordis.patch.yml 与 '
  + MODELS_ENV_NAME + ' 都不可用；不伪造候选模型。'
const EMPTY_NOTE = '官方设置 enabled=true 但 allowedModels 为空：不提供任何子代理模型，也不伪造候选项。'
const DISABLED_NOTE = '官方设置 enabled=false：allowedModels 仅作参考展示，子代理当前不能选模型。'
const ENV_NOTE = '来源是 ' + MODELS_ENV_NAME + ' 环境变量（本地兜底），不是官方设置。'

const isPlainObject = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

function textOrNull(value) {
  if (typeof value !== 'string') return null
  const text = value.trim()
  return text.length > 0 ? text : null
}

/** M20：剥掉成对的首尾引号（可叠多层）；不成对不动。env 兜底 split 后的项常带残留引号。 */
function stripPairedQuotes(text) {
  let out = text
  for (;;) {
    if (out.length < 2) break
    const first = out[0]
    const last = out[out.length - 1]
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      out = out.slice(1, -1).trim()
      continue
    }
    break
  }
  return out
}

function renderError(value) {
  try {
    if (value instanceof Error) return value.name + ': ' + value.message
    return String(value)
  } catch {
    return '<unrenderable error>'
  }
}

/** Volatile 包装（官方 config 用 .get()/.set()）→ 普通值；读失败按 undefined。 */
function readVolatile(value) {
  if (value === null || value === undefined) return value
  if (typeof value === 'function' && typeof value.get === 'function') {
    try {
      return value.get()
    } catch {
      return undefined
    }
  }
  if (isPlainObject(value) && typeof value.get === 'function') {
    try {
      return value.get()
    } catch {
      return undefined
    }
  }
  return value
}

/**
 * 规范成 [{ provider, model, id }]：兼容字符串（provider/model 或纯 model）、
 * { provider, model } 与 { id: 'provider/model' }；空值/重复项丢弃。
 * @param {unknown} list 原始列表。
 * @returns {{provider: string, model: string, id: string}[]}
 */
export function normalizeModelList(list) {
  const models = []
  const seen = new Set()
  const source = Array.isArray(list) ? list.slice(0, 200) : []
  for (const item of source) {
    let provider = null
    let model = null
    if (typeof item === 'string') {
      // M20：DSH_LEADER_MODELS 兜底 split 后逐项 trim 并剥成对引号，模型 id 才干净。
      const text = stripPairedQuotes(item.trim())
      if (text.length === 0) continue
      const slash = text.indexOf('/')
      if (slash > 0 && slash < text.length - 1) {
        provider = text.slice(0, slash).trim()
        model = text.slice(slash + 1).trim()
      } else {
        model = text
      }
    } else if (isPlainObject(item)) {
      provider = textOrNull(item.provider)
      model = textOrNull(item.model)
      if (model === null) {
        // { id: 'provider/model' } 或 { id: 'model' }
        const id = textOrNull(item.id)
        if (id !== null) {
          const slash = id.indexOf('/')
          if (slash > 0 && slash < id.length - 1 && provider === null) {
            provider = id.slice(0, slash).trim()
            model = id.slice(slash + 1).trim()
          } else {
            model = id
          }
        }
      }
      if (provider === null && model !== null && model.includes('/')) {
        const slash = model.indexOf('/')
        if (slash > 0 && slash < model.length - 1) {
          provider = model.slice(0, slash).trim()
          model = model.slice(slash + 1).trim()
        }
      }
    }
    if (model === null || model.length === 0) continue
    if (provider !== null && provider.length === 0) provider = null
    const id = provider !== null ? provider + '/' + model : model
    if (seen.has(id)) continue
    seen.add(id)
    models.push({ provider, model, id })
  }
  return models
}

/** 去掉行尾注释（引号内的 # 不算），用于最小 YAML 扫描。 */
function stripComment(line) {
  let quote = null
  for (let index = 0; index < line.length; index += 1) {
    const ch = line[index]
    if (quote !== null) {
      if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (ch === '#' && (index === 0 || /\s/.test(line[index - 1]))) return line.slice(0, index)
  }
  return line
}

function indentOf(line) {
  let index = 0
  while (index < line.length && (line[index] === ' ' || line[index] === '\t')) index += 1
  return index
}

function unquote(value) {
  let text = String(value ?? '').trim()
  if (text.length >= 2) {
    const first = text[0]
    const last = text[text.length - 1]
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) text = text.slice(1, -1)
  }
  return text.trim()
}

function parseBool(value) {
  const text = unquote(value).toLowerCase()
  if (text === 'true') return true
  if (text === 'false') return false
  return null
}

/** 'key: value' → { key, value }；没有冒号返回 null。 */
function splitKey(text) {
  const trimmed = String(text ?? '').trim()
  const colon = trimmed.indexOf(':')
  if (colon <= 0) return null
  return { key: trimmed.slice(0, colon).trim(), value: trimmed.slice(colon + 1).trim() }
}

/** 列表项 '- provider: x' → { keyValue } / '- { ... }' → { inline }。 */
function listItem(text) {
  const trimmed = String(text ?? '').trim()
  if (!trimmed.startsWith('-')) return null
  const rest = trimmed.slice(1).trim()
  if (rest.length === 0) return { keyValue: null, inline: null }
  if (rest.startsWith('{')) return { keyValue: null, inline: rest }
  return { keyValue: splitKey(rest), inline: null }
}

/** 流式一段 { provider: x, model: y }（或 model 在前）。 */
function parseInlineRoute(text) {
  const provider = /provider\s*:\s*["']?([^"',}\]]+)["']?/.exec(text)
  const model = /model\s*:\s*["']?([^"',}\]]+)["']?/.exec(text)
  return {
    provider: provider === null ? null : unquote(provider[1]),
    model: model === null ? null : unquote(model[1]),
  }
}

/** 流式 allowedModels: [] / [ { ... }, { ... } ]；非流式返回 null（交给块解析）。 */
function parseFlowModels(value) {
  const text = String(value ?? '').trim()
  if (text.length === 0) return null
  if (text === '[]') return []
  if (!text.startsWith('[') || !text.endsWith(']')) return null
  const inner = text.slice(1, -1).trim()
  if (inner.length === 0) return []
  const routes = []
  for (const chunk of inner.split('}')) {
    if (!chunk.includes(':')) continue
    const route = parseInlineRoute(chunk)
    if (route.model !== null) routes.push(route)
  }
  return routes
}

/**
 * 从一份 cordis.patch.yml 文本里解析官方设置行。
 * 只做这本文件需要的 YAML 子集（块式 key/list + 简单流式数组），不引第三方依赖。
 * @param {string} text 文件内容。
 * @returns {{found: boolean, enabled: boolean|null, allowedModels: object[], defaultModel: object|null}}
 */
export function parseProfilePatch(text) {
  const empty = { found: false, enabled: null, allowedModels: [], defaultModel: null }
  if (typeof text !== 'string' || text.length === 0) return empty
  const lines = text.split(/\r?\n/)
  const rowPattern = new RegExp('^\\s*-\\s*id:\\s*[\'"]?' + SETTINGS_ID + '[\'"]?\\s*$')
  let start = -1
  for (let index = 0; index < lines.length; index += 1) {
    const line = stripComment(lines[index])
    if (rowPattern.test(line)) {
      start = index
      break
    }
  }
  if (start < 0) return empty

  const rowIndent = indentOf(lines[start])
  const block = []
  for (let index = start + 1; index < lines.length; index += 1) {
    const line = stripComment(lines[index])
    if (line.trim().length === 0) {
      block.push({ text: '', indent: -1 })
      continue
    }
    const indent = indentOf(line)
    if (indent <= rowIndent) break
    block.push({ text: line.trimEnd(), indent })
  }

  const configAt = block.findIndex((row) => {
    const pair = splitKey(row.text)
    return pair !== null && pair.key === 'config'
  })
  if (configAt < 0) return { found: true, enabled: null, allowedModels: [], defaultModel: null }
  const configIndent = block[configAt].indent

  let childIndent = null
  for (let index = configAt + 1; index < block.length; index += 1) {
    if (block[index].indent <= configIndent) break
    childIndent = block[index].indent
    break
  }
  if (childIndent === null) return { found: true, enabled: null, allowedModels: [], defaultModel: null }

  let enabled = null
  let allowedModels = []
  let defaultModel = null
  let index = configAt + 1
  while (index < block.length) {
    const row = block[index]
    if (row.indent <= configIndent) break
    if (row.indent !== childIndent) {
      index += 1
      continue
    }
    const pair = splitKey(row.text)
    if (pair === null) {
      index += 1
      continue
    }
    if (pair.key === 'enabled') {
      enabled = parseBool(pair.value)
      index += 1
      continue
    }
    if (pair.key === 'defaultModel') {
      if (pair.value.trim().length > 0) {
        const inline = parseInlineRoute(pair.value)
        defaultModel = inline.provider !== null && inline.model !== null ? inline : null
        index += 1
        continue
      }
      const route = { provider: null, model: null }
      index += 1
      while (index < block.length && block[index].indent > childIndent) {
        const continuation = splitKey(block[index].text)
        if (continuation !== null && (continuation.key === 'provider' || continuation.key === 'model')) {
          route[continuation.key] = unquote(continuation.value)
        }
        index += 1
      }
      defaultModel = route.provider !== null && route.model !== null ? route : null
      continue
    }
    if (pair.key !== 'allowedModels') {
      index += 1
      continue
    }
    const flow = parseFlowModels(pair.value)
    if (flow !== null) {
      allowedModels = flow
      index += 1
      continue
    }
    index += 1
    let current = null
    const routes = []
    while (index < block.length && block[index].indent > childIndent) {
      const itemRow = block[index]
      const item = listItem(itemRow.text)
      if (item !== null) {
        if (current !== null) routes.push(current)
        if (item.inline !== null) {
          current = parseInlineRoute(item.inline)
        } else if (item.keyValue !== null) {
          current = { provider: null, model: null }
          current[item.keyValue.key] = unquote(item.keyValue.value)
        } else {
          current = { provider: null, model: null }
        }
      } else if (current !== null) {
        const continuation = splitKey(itemRow.text)
        if (continuation !== null && (continuation.key === 'provider' || continuation.key === 'model')) {
          current[continuation.key] = unquote(continuation.value)
        }
      }
      index += 1
    }
    if (current !== null) routes.push(current)
    allowedModels = routes
    continue
  }

  return { found: true, enabled, allowedModels, defaultModel }
}

/**
 * 列出 $DSH_HOME/profiles/<名>/cordis.patch.yml（按 profile 名排序；active 优先）。
 * @param {string} home $DSH_HOME。
 * @param {string|null} [active] 当前 profile 名（DSH_PROFILE）。
 * @returns {{file: string, profile: string}[]}
 */
export function listProfilePatches(home, active) {
  if (typeof home !== 'string' || home.length === 0) return []
  let entries = []
  try {
    entries = readdirSync(join(home, 'profiles'), { withFileTypes: true })
  } catch {
    return []
  }
  const found = []
  for (const entry of entries) {
    if (!entry || typeof entry.name !== 'string') continue
    if (typeof entry.isDirectory === 'function' && entry.isDirectory() !== true) continue
    const file = join(home, 'profiles', entry.name, PROFILE_PATCH_NAME)
    try {
      if (statSync(file).isFile() !== true) continue
    } catch {
      continue
    }
    found.push({ file, profile: entry.name })
  }
  found.sort((left, right) => left.profile.localeCompare(right.profile))
  if (typeof active === 'string' && active.length > 0) {
    const at = found.findIndex((item) => item.profile === active)
    if (at > 0) found.unshift(found.splice(at, 1)[0])
  }
  return found
}

/**
 * 创建模型设置读取源。
 * @param {{
 *   home?: string, hostService?: (() => unknown)|unknown, profile?: string|null,
 *   env?: (() => unknown)|unknown, now?: () => number, ttlMs?: number,
 *   listPatches?: (home: string, active: string|null) => {file: string, profile: string}[],
 *   readText?: (file: string) => string, statFile?: (file: string) => {mtimeMs: number, size: number},
 *   onDegrade?: (error: Error) => void,
 * }} [options]
 */
export function createModelsSource(options = {}) {
  const opts = isPlainObject(options) ? options : {}
  const home = typeof opts.home === 'string' && opts.home.length > 0 ? opts.home : ''
  const profile = typeof opts.profile === 'string' && opts.profile.length > 0 ? opts.profile : null
  const now = typeof opts.now === 'function' ? opts.now : Date.now
  const ttlMs = Number.isFinite(opts.ttlMs) && opts.ttlMs >= 0 ? opts.ttlMs : MODELS_CACHE_TTL_MS
  const listPatches = typeof opts.listPatches === 'function'
    ? opts.listPatches
    : (root) => listProfilePatches(root, profile)
  const readText = typeof opts.readText === 'function' ? opts.readText : (file) => readFileSync(file, 'utf8')
  const statFile = typeof opts.statFile === 'function' ? opts.statFile : (file) => statSync(file)
  const readHost = () => (typeof opts.hostService === 'function' ? opts.hostService() : opts.hostService)
  const readEnv = () => (typeof opts.env === 'function' ? opts.env() : opts.env)
  const effortsFor = typeof opts.effortsFor === 'function' ? opts.effortsFor : null
  const notified = new Set()
  let cache = { loaded: false, key: null, at: 0, value: null }

  function notify(key, message) {
    if (notified.has(key)) return
    notified.add(key)
    try {
      if (typeof opts.onDegrade === 'function') opts.onDegrade(new Error(message))
    } catch {
      // 降级记录自身失败不影响读取
    }
  }

  /** 给一个模型挂上宿主声明的思考档位；读不到/形状不对就是空声明。 */
  function annotate(model) {
    let info = null
    if (effortsFor !== null) {
      try {
        info = effortsFor(model.provider, model.model)
      } catch {
        info = null
      }
    }
    const efforts = isPlainObject(info) && Array.isArray(info.efforts)
      ? info.efforts.filter((id) => typeof id === 'string' && id.length > 0)
      : []
    const entry = { ...model, efforts, declared: isPlainObject(info) && info.declared === true && efforts.length > 0 }
    if (isPlainObject(info) && typeof info.defaultEffort === 'string' && efforts.includes(info.defaultEffort)) {
      entry.defaultEffort = info.defaultEffort
    }
    return entry
  }

  function snapshot(source, enabled, allowedModels, extra) {
    let list = normalizeModelList(allowedModels)
    // 官方 defaultModel 与 enabled/allowedModels 相互独立：关闭允许列表时也仍可指定默认模型；
    // 且默认模型不要求在 allowedModels 里。显式默认路由必须排到首位并收进候选，否则
    // 「默认模型」会被误认为列表第一个允许项（0.4.0-rc.1 实机踩过：默认 GLM、允许列表仍旧 hy4）。
    const explicitDefault = extra && isPlainObject(extra.defaultModel)
      ? normalizeModelList([extra.defaultModel])[0] ?? null
      : null
    if (explicitDefault !== null) {
      list = [explicitDefault, ...list.filter((model) => model.id !== explicitDefault.id)]
    }
    const models = list.map(annotate)
    const enabledValue = typeof enabled === 'boolean' ? enabled : null
    const inherited = extra && extra.defaultInherited === true
    const out = {
      models,
      source,
      enabled: enabledValue,
      selectionDisabled: enabledValue === false,
      defaultModel: inherited
        ? null
        : (explicitDefault !== null ? explicitDefault.id : (models.length > 0 ? models[0].id : null)),
      defaultInherited: inherited,
      degraded: false,
    }
    if (extra && typeof extra.profile === 'string') out.profile = extra.profile
    if (source === 'env') out.note = ENV_NOTE
    else if (enabledValue === true && models.length === 0) out.note = EMPTY_NOTE
    else if (enabledValue === false && models.length > 0) out.note = DISABLED_NOTE
    return out
  }

  /** 宿主服务优先：current()（旧版）或 allowedRoutes()（0.2.3-alpha 起）是官方校验过的快照；启用但空列表会抛，于是回落到 config 直读。 */
  function hostSetting() {
    let service = null
    try {
      service = readHost()
    } catch {
      return null
    }
    if (!service || (typeof service !== 'object' && typeof service !== 'function')) return null
    // 默认模型与「允许 Agent 选模型」开关无关；独立取样，关闭时也必须保留。
    let explicitDefault = null
    let hasDefaultRoute = false
    let defaultRouteRead = false
    try {
      if (typeof service.defaultRoute === 'function') {
        hasDefaultRoute = true
        const route = service.defaultRoute()
        defaultRouteRead = true
        if (isPlainObject(route)) {
          const parsed = normalizeModelList([route])[0]
          if (parsed !== undefined) explicitDefault = parsed
        }
      }
    } catch {
      // 读不到默认模型不阻断允许列表/开关。
    }
    // 官方 defaultRoute() 返回 undefined 表示未保存默认模型（子代理跟随父 Agent）。
    // 旧宿主没有 defaultRoute() 方法时才允许回退 config / current() / 列表首项。
    const defaultInherited = hasDefaultRoute && defaultRouteRead && explicitDefault === null
    if (typeof service.current === 'function') {
      try {
        const current = service.current()
        if (isPlainObject(current) && typeof current.enabled === 'boolean') {
          const legacyCurrentDefault = hasDefaultRoute
            ? null
            : (isPlainObject(current.defaultModel) ? current.defaultModel : null)
          return {
            enabled: current.enabled,
            allowedModels: Array.isArray(current.allowedModels) ? current.allowedModels : [],
            defaultModel: explicitDefault ?? legacyCurrentDefault,
            defaultInherited,
          }
        }
      } catch {
        // 官方语义：enabled 但 allowedModels 为空会抛；下面直读 config。
      }
    } else if (typeof service.allowedRoutes === 'function') {
      // 0.2.3-alpha 起官方移除了 current()，改为公开的 allowedRoutes()/defaultRoute()：
      // allowedRoutes() 关闭时返回 undefined，启用时返回 [{ provider, model }]，启用但为空/非法会抛；
      // defaultRoute() 是默认子代理路由且与 enabled 无关，旧代码把列表首项当默认，这里把它排到首位保持同义。
      try {
        const routes = service.allowedRoutes()
        if (Array.isArray(routes)) {
          return { enabled: true, allowedModels: routes, defaultModel: explicitDefault, defaultInherited }
        }
        // routes === undefined：官方设置关闭，落到 config 直读以保留 allowedModels 参考展示。
      } catch {
        // 官方语义：enabled 但 allowedModels 为空/非法会抛；下面直读 config。
      }
    }
    let config = null
    try {
      config = service.config
    } catch {
      config = null
    }
    if (!isPlainObject(config)) return null
    const enabled = readVolatile(config.enabled)
    const allowedModels = readVolatile(config.allowedModels)
    const configuredDefault = readVolatile(config.defaultModel)
    const legacyDefault = hasDefaultRoute ? null : (isPlainObject(configuredDefault) ? configuredDefault : null)
    const defaultModel = explicitDefault ?? legacyDefault
    if (typeof enabled !== 'boolean' && !Array.isArray(allowedModels)) return null
    return {
      enabled: typeof enabled === 'boolean' ? enabled : null,
      allowedModels: Array.isArray(allowedModels) ? allowedModels : [],
      defaultModel,
      defaultInherited,
    }
  }

  /** profiles 下各 cordis.patch.yml：30s 内直接复用；过期后 mtime+size 变了才重读。 */
  function profileSetting() {
    if (home.length === 0) return null
    let patches = []
    try {
      patches = listPatches(home, profile)
    } catch (error) {
      notify('list', '列出 profiles 失败：' + renderError(error))
      return null
    }
    if (!Array.isArray(patches) || patches.length === 0) return null
    const stamp = now()
    if (cache.loaded && stamp - cache.at < ttlMs) return cache.value

    let key = ''
    for (const patch of patches) {
      try {
        const stat = statFile(patch.file)
        key += patch.file + ':' + stat.mtimeMs + ':' + stat.size + '|'
      } catch {
        key += patch.file + ':missing|'
      }
    }
    if (cache.loaded && cache.key === key) {
      cache.at = stamp
      return cache.value
    }

    let value = null
    for (const patch of patches) {
      let text = ''
      try {
        text = readText(patch.file)
      } catch (error) {
        notify('read', '读取 ' + patch.file + ' 失败：' + renderError(error))
        continue
      }
      let parsed
      try {
        parsed = parseProfilePatch(text)
      } catch (error) {
        notify('parse', '解析 ' + patch.file + ' 失败：' + renderError(error))
        continue
      }
      if (!parsed.found) continue
      value = { ...parsed, profile: patch.profile }
      break
    }
    cache = { loaded: true, key, at: stamp, value }
    return value
  }

  /** DSH_LEADER_MODELS：逗号分隔或 JSON 数组（字符串 / { provider, model } 都收）。 */
  function envSetting() {
    let raw = ''
    try {
      const value = readEnv()
      raw = typeof value === 'string' ? value.trim() : ''
    } catch {
      raw = ''
    }
    if (raw.length === 0) return null
    let list = null
    if (raw.startsWith('[')) {
      try {
        list = JSON.parse(raw)
      } catch {
        list = raw.split(',')
      }
    } else {
      list = raw.split(',')
    }
    const models = normalizeModelList(list)
    if (models.length === 0) return null
    return { enabled: null, allowedModels: models }
  }

  function read() {
    const host = hostSetting()
    if (host !== null) {
      return snapshot('host-service', host.enabled, host.allowedModels, {
        defaultModel: host.defaultModel,
        defaultInherited: host.defaultInherited === true,
      })
    }
    const profileValue = profileSetting()
    if (profileValue !== null) {
      // 现代语义：profile 补丁未保存 defaultModel 即「与父 Agent 相同」，不得把 allowedModels 首项当默认。
      const explicitDefault = isPlainObject(profileValue.defaultModel)
        && normalizeModelList([profileValue.defaultModel]).length > 0
      return snapshot('profile-patch', profileValue.enabled, profileValue.allowedModels, {
        profile: profileValue.profile,
        defaultModel: explicitDefault ? profileValue.defaultModel : null,
        defaultInherited: !explicitDefault,
      })
    }
    const env = envSetting()
    // env 只是本地参考列表，不含官方默认路由。
    if (env !== null) return snapshot('env', env.enabled, env.allowedModels, { defaultInherited: true })
    notify('unavailable', UNAVAILABLE_NOTE)
    return {
      models: [],
      source: 'unavailable',
      enabled: false,
      selectionDisabled: true,
      defaultModel: null,
      defaultInherited: false,
      degraded: true,
      note: UNAVAILABLE_NOTE,
    }
  }

  return { read }
}
