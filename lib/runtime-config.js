/**
 * lib/runtime-config.js — 运行期配置存储（PLAN §4.1 / §4.7，beta2 宿主侧 API）。
 *
 * 三层优先级（高 → 低）：
 *   1. $DSH_HOME/dsh-leader/config.json —— UI 通过宿主 HTTP API 写入的补丁层；
 *   2. cordis apply 传入的 config —— 插件配置（cordis.patch.yml）；
 *   3. DEFAULT_CONFIG —— lib/config.js 的出厂默认。
 *
 * 读：像 protocol.md 一样按 mtime + size 缓存热读，每次 get() 都过 normalizeConfig；
 *     文件缺失/坏 JSON/坏形状一律回退空补丁（fail-open），绝不抛错。
 * 写：先写同目录 tmp 再 rename（原子替换）；写成功顺带刷新缓存，读回立即可见。
 *
 * API：createRuntimeConfig({ baseConfig, filePath, now? })
 *        → { get(), patch(partial) → { ok, config, errors[] }, reset(),
 *            unset(keys) → { ok, config, errors[], removed[], fileRemoved },
 *            overridden(), subscribe(fn), filePath, baseConfig }
 *
 * unset（W2）：从补丁层删键，键回到 cordis 配置/出厂默认——「Standard 档」要把
 * dispatchModel/dispatchEffort 这类键整个拿掉，而 null 对它们是合法值（= 跟随主模型），
 * 所以不能用 PATCH null 冒充删键。全量校验通过才写盘；层删空就连文件一起删。
 *
 * 补丁语义：patch 逐键校验；非法键/非法值不落盘，但合法键照常生效；
 * ok = errors.length === 0（部分生效时 ok=false 且 config 反映真实生效值）。
 */
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  CONCURRENCY_LIMIT_MAX,
  DEFAULT_CONFIG,
  DISPATCH_CAP_MODES,
  DISPATCH_EFFORTS,
  DISPATCH_MODEL_REQUIRED_MODES,
  ROUTE_GATES,
  ROUTE_MODEL_CHECKS,
  SELF_EXEC_MODES,
  TEAM_NOTICE_MODES,
  normalizeConfig,
} from './config.js'

/** 配置文件结构版本；读取时只认 config 子对象（也兼容裸补丁对象）。 */
export const CONFIG_FILE_VERSION = 1

/** $DSH_HOME 优先，否则 ~/.dsh（与 index.js / session-state.js 口径一致）。 */
export function dshHome() {
  return process.env.DSH_HOME || join(homedir(), '.dsh')
}

/** UI 写入的运行期配置默认路径。 */
export function runtimeConfigPath(home = dshHome()) {
  return join(home, 'dsh-leader', 'config.json')
}

const isPlainObject = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

const isFiniteNumber = (value) => typeof value === 'number' && Number.isFinite(value)

/** 可写补丁允许出现的键：出厂默认的全部键（未知键一律报错，避免污染配置）。 */
const KNOWN_KEYS = Object.freeze(Object.keys(DEFAULT_CONFIG))

function renderError(value) {
  try {
    if (value instanceof Error) return value.name + ': ' + value.message
    return String(value)
  } catch {
    return '<unrenderable error>'
  }
}

/** 合并补丁层；watchdog 是唯一嵌套对象，逐子键合并而不是整体覆盖。 */
function mergeLayers(base, layer) {
  const merged = { ...base, ...layer }
  if (isPlainObject(layer?.watchdog)) {
    const baseWatchdog = isPlainObject(base.watchdog) ? base.watchdog : {}
    merged.watchdog = { ...baseWatchdog, ...layer.watchdog }
  }
  return merged
}

function validateEntry(key, value) {
  switch (key) {
    case 'enabled':
    case 'parallelFirst':
    case 'routeHeaderRequired':
    case 'archiveOnComplete':
    case 'teamArchiveOnRetire':
      return typeof value === 'boolean'
        ? { ok: true, value }
        : { ok: false, error: '必须是布尔值' }
    case 'order':
      return isFiniteNumber(value) ? { ok: true, value } : { ok: false, error: '必须是有限数字' }
    case 'routeGate': {
      if (typeof value !== 'string') return { ok: false, error: '必须是字符串（off / audit / enforce）' }
      const gate = value.trim().toLowerCase()
      return ROUTE_GATES.includes(gate)
        ? { ok: true, value: gate }
        : { ok: false, error: '必须是 off / audit / enforce 之一' }
    }
    case 'routeModelCheck': {
      if (typeof value !== 'string') return { ok: false, error: '必须是字符串（off / audit / enforce）' }
      const mode = value.trim().toLowerCase()
      return ROUTE_MODEL_CHECKS.includes(mode)
        ? { ok: true, value: mode }
        : { ok: false, error: '必须是 off / audit / enforce 之一' }
    }
    case 'selfExecCheck':
    case 'selfExecReadRun': {
      if (typeof value !== 'string') return { ok: false, error: '必须是字符串（off / audit / enforce）' }
      const mode = value.trim().toLowerCase()
      return SELF_EXEC_MODES.includes(mode)
        ? { ok: true, value: mode }
        : { ok: false, error: '必须是 off / audit / enforce 之一' }
    }
    case 'selfExecRunThreshold':
      return Number.isInteger(value) && value > 0
        ? { ok: true, value }
        : { ok: false, error: '必须是正整数（窗口内第几次触线）' }
    case 'selfExecRunWindowMinutes':
      return isFiniteNumber(value) && value > 0
        ? { ok: true, value }
        : { ok: false, error: '必须是 >0 的数字（分钟）' }
    case 'dispatchModelRequired': {
      if (typeof value !== 'string') return { ok: false, error: '必须是字符串（off / audit / enforce）' }
      const mode = value.trim().toLowerCase()
      return DISPATCH_MODEL_REQUIRED_MODES.includes(mode)
        ? { ok: true, value: mode }
        : { ok: false, error: '必须是 off / audit / enforce 之一' }
    }
    case 'dispatchModel': {
      if (value === null) return { ok: true, value: null }
      if (typeof value !== 'string') return { ok: false, error: '必须是字符串或 null' }
      const text = value.trim()
      if (text.length === 0) return { ok: true, value: null }
      if (text.length > 120) return { ok: false, error: '必须 ≤120 字符' }
      return { ok: true, value: text }
    }
    case 'dispatchEffort': {
      if (value === null) return { ok: true, value: null }
      if (typeof value !== 'string') {
        return {
          ok: false,
          error: '必须是字符串或 null（' + DISPATCH_EFFORTS.join(' / ') + '）',
        }
      }
      const effort = value.trim().toLowerCase()
      return DISPATCH_EFFORTS.includes(effort)
        ? { ok: true, value: effort }
        : { ok: false, error: '必须是 ' + DISPATCH_EFFORTS.join(' / ') + ' 之一，或 null' }
    }
    case 'sliceGroupSize':
    case 'maxActiveSubagents':
      return Number.isInteger(value) && value > 0
        ? { ok: true, value }
        : { ok: false, error: '必须是正整数' }
    case 'concurrencyLimit': {
      if (value === null) return { ok: true, value: null }
      if (!Number.isInteger(value)) {
        return { ok: false, error: '必须是 1..' + CONCURRENCY_LIMIT_MAX + ' 的整数，或 null（跟随宿主上限）' }
      }
      return value >= 1 && value <= CONCURRENCY_LIMIT_MAX
        ? { ok: true, value }
        : { ok: false, error: '必须在 1..' + CONCURRENCY_LIMIT_MAX + ' 之间' }
    }
    case 'dispatchCapMode': {
      if (typeof value !== 'string') return { ok: false, error: '必须是字符串（audit / enforce）' }
      const mode = value.trim().toLowerCase()
      return DISPATCH_CAP_MODES.includes(mode)
        ? { ok: true, value: mode }
        : { ok: false, error: '必须是 audit / enforce 之一' }
    }
    case 'reuseWindowMinutes':
      return isFiniteNumber(value) && value >= 0
        ? { ok: true, value }
        : { ok: false, error: '必须是 ≥0 的数字' }
    case 'auditLogMaxMB':
      return isFiniteNumber(value) && value > 0
        ? { ok: true, value }
        : { ok: false, error: '必须是 >0 的数字' }
    case 'teamNotice': {
      if (typeof value !== 'string') return { ok: false, error: '必须是字符串（auto / off）' }
      const mode = value.trim().toLowerCase()
      return TEAM_NOTICE_MODES.includes(mode)
        ? { ok: true, value: mode }
        : { ok: false, error: '必须是 auto / off 之一' }
    }
    default:
      return { ok: false, error: '未知配置项' }
  }
}

function validateWatchdog(value, errors) {
  if (!isPlainObject(value)) {
    errors.push('watchdog: 必须是对象')
    return null
  }
  const watchdog = {}
  for (const [subKey, subValue] of Object.entries(value)) {
    if (subKey === 'enabled') {
      if (typeof subValue === 'boolean') watchdog.enabled = subValue
      else errors.push('watchdog.enabled: 必须是布尔值')
      continue
    }
    if (subKey === 'silentMinutes') {
      if (isFiniteNumber(subValue) && subValue >= 0) watchdog.silentMinutes = subValue
      else errors.push('watchdog.silentMinutes: 必须是 ≥0 的数字')
      continue
    }
    // 未知子键原样保留（与 normalizeConfig 的「未知键不删」口径一致）
    watchdog[subKey] = subValue
  }
  return Object.keys(watchdog).length > 0 ? watchdog : null
}

/** 校验一次 UI 补丁；返回可落盘的值与人类可读错误列表。 */
function validatePatch(partial) {
  if (!isPlainObject(partial)) {
    return { out: {}, errors: ['配置补丁必须是 JSON 对象'] }
  }
  const out = {}
  const errors = []
  for (const [key, value] of Object.entries(partial)) {
    if (!KNOWN_KEYS.includes(key)) {
      errors.push('未知配置项「' + key + '」')
      continue
    }
    if (key === 'watchdog') {
      const watchdog = validateWatchdog(value, errors)
      if (watchdog) out.watchdog = watchdog
      continue
    }
    const verdict = validateEntry(key, value)
    if (verdict.ok) out[key] = verdict.value
    else errors.push(key + ': ' + verdict.error)
  }
  return { out, errors }
}

/**
 * 创建运行期配置存储。
 * @param {{ baseConfig?: object, filePath?: string, now?: () => number }} [options]
 */
export function createRuntimeConfig(options = {}) {
  const file =
    typeof options.filePath === 'string' && options.filePath.length > 0
      ? options.filePath
      : runtimeConfigPath()
  const clock = typeof options.now === 'function' ? options.now : Date.now
  const base = normalizeConfig(options.baseConfig)
  const listeners = new Set()
  let cache = { key: null, layer: {} }
  let seq = 0

  function readLayer() {
    let stat
    try {
      stat = statSync(file)
    } catch {
      // 文件不存在：空补丁，且让缓存失效（之后外部创建文件也能读到）
      cache = { key: null, layer: {} }
      return {}
    }
    const key = stat.mtimeMs + ':' + stat.size
    if (cache.key === key) return cache.layer
    try {
      const text = readFileSync(file, 'utf8')
      const parsed = JSON.parse(text)
      const raw = isPlainObject(parsed?.config) ? parsed.config : parsed
      const layer = isPlainObject(raw) ? raw : {}
      cache = { key, layer }
      return layer
    } catch {
      // 坏 JSON / 坏形状：当空补丁，绝不抛给调用方
      cache = { key, layer: {} }
      return {}
    }
  }

  function merged() {
    return normalizeConfig(mergeLayers(base, readLayer()))
  }

  function notify(config) {
    for (const listener of [...listeners]) {
      try {
        listener(config)
      } catch {
        // 单个监听器失败不影响其它监听器，也不影响写入结果
      }
    }
  }

  function writeLayer(layer) {
    const dir = dirname(file)
    mkdirSync(dir, { recursive: true })
    const body = JSON.stringify({
      version: CONFIG_FILE_VERSION,
      updatedAt: new Date(clock()).toISOString(),
      config: layer,
    }, null, 2) + '\n'
    const tmp = file + '.' + process.pid + '.' + seq++ + '.tmp'
    try {
      writeFileSync(tmp, body, 'utf8')
      renameSync(tmp, file) // 同目录 rename：读者只会看到旧文件或新文件
    } catch (error) {
      try {
        rmSync(tmp, { force: true })
      } catch {
        // 清理失败不影响错误上报
      }
      throw error
    }
    try {
      const stat = statSync(file)
      cache = { key: stat.mtimeMs + ':' + stat.size, layer }
    } catch {
      cache = { key: null, layer: {} }
    }
  }

  return {
    filePath: file,
    baseConfig: base,

    /** 当前生效配置（出厂默认 ← cordis 配置 ← UI 补丁），每次返回全新对象。 */
    get() {
      try {
        return merged()
      } catch {
        return normalizeConfig(base)
      }
    },

    /** 是否有非空 UI 补丁层（设置页展示「来源」用）。 */
    overridden() {
      try {
        return Object.keys(readLayer()).length > 0
      } catch {
        return false
      }
    },

    /**
     * 写入部分配置。
     * @returns {{ ok: boolean, config: object, errors: string[] }} 部分生效时 ok=false。
     */
    patch(partial) {
      const { out, errors } = validatePatch(partial)
      const hasValues = Object.keys(out).length > 0
      if (hasValues) {
        try {
          writeLayer(mergeLayers(readLayer(), out))
        } catch (error) {
          return {
            ok: false,
            config: merged(),
            errors: [...errors, '写入配置失败：' + renderError(error)],
          }
        }
      }
      const config = merged()
      if (hasValues) notify(config)
      return { ok: errors.length === 0, config, errors }
    },

    /** 删除 UI 补丁层，回到 cordis 配置/出厂默认。 */
    reset() {
      let removed = false
      try {
        if (existsSync(file)) {
          rmSync(file, { force: true })
          removed = true
        }
      } catch (error) {
        return {
          ok: false,
          config: merged(),
          errors: ['删除配置失败：' + renderError(error)],
        }
      }
      cache = { key: null, layer: {} }
      const config = merged()
      notify(config)
      return { ok: true, config, errors: [], removed }
    },

    /**
     * 从 UI 补丁层删除若干键（回到 cordis 配置/出厂默认）。
     * 任一键非法（非字符串 / 空串 / 未知键）→ 整次不写盘，返回 errors。
     * @param {unknown} keys 键名数组。
     * @returns {{ ok: boolean, config: object, errors: string[], removed: string[], fileRemoved: boolean }}
     */
    unset(keys) {
      const list = Array.isArray(keys) ? keys : null
      if (list === null) {
        return {
          ok: false,
          config: merged(),
          errors: ['keys 必须是字符串数组'],
          removed: [],
          fileRemoved: false,
        }
      }
      const errors = []
      const wanted = []
      for (const raw of list.slice(0, 200)) {
        const key = typeof raw === 'string' ? raw.trim() : ''
        if (key.length === 0) {
          errors.push('keys 里有非字符串或空键')
          continue
        }
        if (!KNOWN_KEYS.includes(key)) {
          errors.push('未知配置项「' + key + '」')
          continue
        }
        wanted.push(key)
      }
      if (errors.length > 0) {
        return { ok: false, config: merged(), errors, removed: [], fileRemoved: false }
      }
      const layer = { ...readLayer() }
      const removed = []
      for (const key of wanted) {
        if (!Object.prototype.hasOwnProperty.call(layer, key)) continue
        delete layer[key]
        removed.push(key)
      }
      if (removed.length === 0) {
        return { ok: true, config: merged(), errors: [], removed, fileRemoved: false }
      }
      let fileRemoved = false
      try {
        if (Object.keys(layer).length === 0) {
          // 层删空：删文件，让「是否有补丁层」如实回到 false。
          if (existsSync(file)) {
            rmSync(file, { force: true })
            fileRemoved = true
          }
          cache = { key: null, layer: {} }
        } else {
          writeLayer(layer) // 原子写（tmp + rename）
        }
      } catch (error) {
        return {
          ok: false,
          config: merged(),
          errors: ['删除配置失败：' + renderError(error)],
          removed: [],
          fileRemoved,
        }
      }
      const config = merged()
      notify(config)
      return { ok: true, config, errors: [], removed, fileRemoved }
    },

    /** 订阅写入成功后的配置变化；返回取消函数。 */
    subscribe(listener) {
      if (typeof listener !== 'function') return () => {}
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}
