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
 * unset（W2）：从补丁层删键，键回到 cordis 配置/出厂默认。
 * 全量校验通过才写盘；层删空就连文件一起删。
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
  DEFAULT_CONFIG,
  ROUTE_GATES,
  ROUTE_MODEL_CHECKS,
  SELF_EXEC_MODES,
  SELF_MODES,
  STAR_THEMES,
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

/**
 * M24 护栏（Boss 拍板：加护栏）：极端阈值不是合法配置——越界一律回落默认值并
 * 产生可见告警，不许静默吞。范围按「现实里说得通」取值：
 *   selfExecRunThreshold     1..10000 的整数（窗口内第几次触线）
 *   selfExecRunWindowMinutes 1..10080 的数字（分钟，最长一周）
 *   auditLogMaxMB            0.1..1024 的数字（MB；太小每条轮转，太大失去轮转意义）
 */
const CONFIG_GUARDRAILS = Object.freeze({
  selfExecRunThreshold: { min: 1, max: 10_000, error: '必须是 1..10000 的整数（窗口内第几次触线）' },
  selfExecRunWindowMinutes: { min: 1, max: 10_080, error: '必须是 1..10080 的数字（分钟）' },
  auditLogMaxMB: { min: 0.1, max: 1024, error: '必须是 0.1..1024 的数字（MB）' },
})

function renderError(value) {
  try {
    if (value instanceof Error) return value.name + ': ' + value.message
    return String(value)
  } catch {
    return '<unrenderable error>'
  }
}

/** 合并补丁层；标量键直接覆盖。 */
function mergeLayers(base, layer) {
  return { ...base, ...layer }
}

function validateEntry(key, value) {
  switch (key) {
    case 'enabled':
    case 'showInputToggle':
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
      return Number.isInteger(value)
        && value >= CONFIG_GUARDRAILS.selfExecRunThreshold.min
        && value <= CONFIG_GUARDRAILS.selfExecRunThreshold.max
        ? { ok: true, value }
        : { ok: false, error: CONFIG_GUARDRAILS.selfExecRunThreshold.error }
    case 'selfExecRunWindowMinutes':
      return isFiniteNumber(value)
        && value >= CONFIG_GUARDRAILS.selfExecRunWindowMinutes.min
        && value <= CONFIG_GUARDRAILS.selfExecRunWindowMinutes.max
        ? { ok: true, value }
        : { ok: false, error: CONFIG_GUARDRAILS.selfExecRunWindowMinutes.error }
    case 'reuseWindowMinutes':
      return isFiniteNumber(value) && value >= 0
        ? { ok: true, value }
        : { ok: false, error: '必须是 ≥0 的数字' }
    case 'selfMode': {
      if (typeof value !== 'string') return { ok: false, error: '必须是字符串（silent / advisory / enforce）' }
      const mode = value.trim().toLowerCase()
      return SELF_MODES.includes(mode)
        ? { ok: true, value: mode }
        : { ok: false, error: '必须是 silent / advisory / enforce 之一' }
    }
    case 'auditLogMaxMB':
      return isFiniteNumber(value)
        && value >= CONFIG_GUARDRAILS.auditLogMaxMB.min
        && value <= CONFIG_GUARDRAILS.auditLogMaxMB.max
        ? { ok: true, value }
        : { ok: false, error: CONFIG_GUARDRAILS.auditLogMaxMB.error }
    case 'starTheme': {
      if (typeof value !== 'string') return { ok: false, error: '必须是字符串（collapse / advent / overclock / king）' }
      const theme = value.trim().toLowerCase()
      return STAR_THEMES.includes(theme)
        ? { ok: true, value: theme }
        : { ok: false, error: '必须是 collapse / advent / overclock / king 之一' }
    }
    case 'themeNoticeVersion': {
      if (typeof value !== 'string' || value.length > 64) return { ok: false, error: '必须是不超过 64 个字符的字符串' }
      return { ok: true, value: value.trim() }
    }
    case 'teamNotice': {
      if (typeof value !== 'string') return { ok: false, error: '必须是字符串（auto / off）' }
      const mode = value.trim().toLowerCase()
      return TEAM_NOTICE_MODES.includes(mode)
        ? { ok: true, value: mode }
        : { ok: false, error: '必须是 auto / off 之一' }
    }
    case 'subagentReasoningEffort': {
      if (typeof value !== 'string') return { ok: false, error: '必须是字符串（空串表示不覆盖，或宿主声明的思考等级 id）' }
      const effort = value.trim()
      if (effort === '') return { ok: true, value: '' }
      return /^[A-Za-z0-9][A-Za-z0-9._:-]{0,39}$/.test(effort)
        ? { ok: true, value: effort }
        : { ok: false, error: '必须是不超过 40 个字符的思考等级 id（字母数字开头，可含 . _ : -）' }
    }
    default:
      return { ok: false, error: '未知配置项' }
  }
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
  const onWarning = typeof options.onWarning === 'function' ? options.onWarning : null
  /** M24：可见告警留痕（同一条消息只记一次）；onWarning 供 index 侧接 degrade/审计通道。 */
  const configWarnings = []
  function emitWarning(message) {
    if (configWarnings.some((warning) => warning.message === message)) return
    configWarnings.push({ message, at: new Date(clock()).toISOString() })
    if (onWarning !== null) {
      try {
        onWarning(new Error(message))
      } catch {
        // 告警通道自身失败不影响配置读取
      }
    }
  }

  /** M24：normalizeConfig 之后按护栏收敛阈值键；越界回落默认值并留痕告警。 */
  function guarded(raw) {
    const config = normalizeConfig(raw)
    for (const [key, rule] of Object.entries(CONFIG_GUARDRAILS)) {
      const value = config[key]
      const outOfRange = typeof value !== 'number'
        || !Number.isFinite(value)
        || value < rule.min
        || value > rule.max
        || (key === 'selfExecRunThreshold' && !Number.isInteger(value))
      if (!outOfRange) continue
      config[key] = DEFAULT_CONFIG[key]
      emitWarning(`运行期配置护栏：${key}=${String(value)} 超出 [${rule.min}, ${rule.max}]，回落默认值 ${DEFAULT_CONFIG[key]}`)
    }
    return config
  }

  const base = guarded(options.baseConfig)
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
    return guarded(mergeLayers(base, readLayer()))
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
        return guarded(base)
      }
    },

    /** M24：护栏告警快照（越界回落记录）；告警通道自身不静默——上层可读可转发。 */
    warnings() {
      return configWarnings.map((warning) => ({ ...warning }))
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
