/**
 * lib/config.js — Leader 合同的配置默认值与类型/范围收敛（PLAN §4.1）。
 *
 * 纯模块：无 I/O、无宿主依赖。normalizeConfig 只把非法值回落到默认值，
 * 不抛错、不删除未知键；每次返回全新对象，可安全修改，且不污染 DEFAULT_CONFIG。
 */

/** PLAN §4.1 的默认配置。未列出的键按「未知键原样保留」处理。 */
export const DEFAULT_CONFIG = Object.freeze({
  enabled: true,
  order: 8000,
  routeGate: 'audit',
  routeModelCheck: 'audit',
  // 0.3：默认 enforce —— 「自己动手改第二个文件」默认就拦（只管变更路径这一条）。
  selfExecCheck: 'enforce',
  // 0.3：连续读/跑命令单独一档，默认 enforce（Boss 定：第 3 次连读直接拒）。
  // 验收由普通子代理执行（仅 prompt 约束只读、返回 pass/fail），宿主无 verifier 角色。
  selfExecReadRun: 'enforce',
  // v2.1：run 动作按滑动窗口计数——窗口内第 3 次触线；窗口 10 分钟（窗口过期自愈）。
  selfExecRunThreshold: 3,
  selfExecRunWindowMinutes: 10,
  // 0.3 派活默认模型接管：默认全关，升级后注入与行为与 0.2.2 逐字一致。
  dispatchModel: null,
  dispatchEffort: null,
  dispatchModelRequired: 'off',
  parallelFirst: false,
  sliceGroupSize: 5,
  // 活跃子代理上限（docs/DISPATCH-CAP.md）：宿主读不到时的回退值，也是宿主默认值 8 的镜像。
  maxActiveSubagents: 8,
  // Boss 2026-11-28：插件侧「同时开启的 agent 数」软限额。null = 不设置（不拦，走原版 dsh）。
  // 设为 N = 当活跃子代理达 N 时拦/提示，防止无限拉新、不复用已有 agent 导致卡顿。
  // 4096 只是防误填的安全上限，不是用户可见封顶（设置页滑杆刻度 1..32 + 不设置档）。
  concurrencyLimit: null,
  // 派活上限门禁：enforce = 达上限拒新建（默认）；audit = 只记账放行。
  dispatchCapMode: 'enforce',
  routeHeaderRequired: true,
  archiveOnComplete: true,
  reuseWindowMinutes: 15,
  teamArchiveOnRetire: false,
  // 团队开关提醒：auto = 探测宿主团队开关，关着/读不到就追加 1 行提示；off = 不探测、不追加（逐字一致）。
  teamNotice: 'auto',
  watchdog: Object.freeze({ enabled: true, silentMinutes: 10 }),
  auditLogMaxMB: 5,
})

/** routeGate 的合法取值；其它取值（含大小写/空白变体之外的乱写）一律回落到 audit。 */
export const ROUTE_GATES = Object.freeze(['off', 'audit', 'enforce'])

/** routeModelCheck 的合法取值（v0.2：model/effort 声明与实际参数对账）。 */
export const ROUTE_MODEL_CHECKS = Object.freeze(['off', 'audit', 'enforce'])

/** selfExecCheck 的合法取值（0.2.x：主代理自我执行检测；0.3 起只管变更路径）。 */
export const SELF_EXEC_MODES = Object.freeze(['off', 'audit', 'enforce'])

/** selfExecReadRun 共用同一组档位（0.3：连续读/跑命令单独一档）。 */
export const SELF_EXEC_READ_RUN_MODES = SELF_EXEC_MODES

/**
 * dispatchEffort 的合法取值（派活默认思考等级，与宿主 reasoning_effort 同名）。
 * 词表覆盖宿主 pi-ai 的 EXTENDED_THINKING_LEVELS（off/minimal/low/medium/high/xhigh/max，
 * 见 @earendil-works/pi-ai/dist/models.js:679），外加历史值 none（本插件旧口径）。
 * 具体某个模型能选哪些，以宿主 llm.resolveModelInfo() 的 reasoning.efforts 声明为准（W1）。
 */
export const DISPATCH_EFFORTS = Object.freeze([
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'none',
])

/**
 * 用户可见的滑杆刻度上限：1..32，外加一个「不设置」档（对应 null，默认选中）。
 * 32 只是刻度，不是硬顶；插件配置层仍接受 1..4096，避免堵住已有配置。
 */
export const CONCURRENCY_SLIDER_MAX = 32

/** concurrencyLimit 的配置校验上限：插件限额必须在 1..4096 内（安全上限，非用户可见封顶）。 */
export const CONCURRENCY_LIMIT_MAX = 4096

/** dispatchModelRequired 的合法取值（[ROUTE] 缺声明/写错时怎么处理）。 */
export const DISPATCH_MODEL_REQUIRED_MODES = Object.freeze(['off', 'audit', 'enforce'])

/** dispatchCapMode 的合法取值（活跃子代理达上限时：audit 只记账 / enforce 拒新建）。 */
export const DISPATCH_CAP_MODES = Object.freeze(['audit', 'enforce'])

/** teamNotice 的合法取值（宿主「启用智能体团队协作」开关探测）。 */
export const TEAM_NOTICE_MODES = Object.freeze(['auto', 'off'])

const DEFAULT_WATCHDOG = Object.freeze({ enabled: true, silentMinutes: 10 })

const isPlainObject = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

const isFiniteNumber = (value) => typeof value === 'number' && Number.isFinite(value)

function pickBool(value, fallback) {
  return typeof value === 'boolean' ? value : fallback
}

function pickFiniteNumber(value, fallback) {
  return isFiniteNumber(value) ? value : fallback
}

/** 正整数：0、负数、小数、字符串（如 "5"）都算非法。 */
function pickPositiveInt(value, fallback) {
  return Number.isInteger(value) && value > 0 ? value : fallback
}

/** 正数（允许小数，用于 MB 这类上限）：0、负数、NaN、Infinity 都算非法。 */
function pickPositiveNumber(value, fallback) {
  return isFiniteNumber(value) && value > 0 ? value : fallback
}

/** 非负数（允许小数，用于分钟这类窗口）。 */
function pickNonNegativeNumber(value, fallback) {
  return isFiniteNumber(value) && value >= 0 ? value : fallback
}

function pickRouteGate(value, fallback) {
  if (typeof value !== 'string') return fallback
  const gate = value.trim().toLowerCase()
  return ROUTE_GATES.includes(gate) ? gate : fallback
}

function pickRouteModelCheck(value, fallback) {
  if (typeof value !== 'string') return fallback
  const mode = value.trim().toLowerCase()
  return ROUTE_MODEL_CHECKS.includes(mode) ? mode : fallback
}

function pickSelfExecCheck(value, fallback) {
  if (typeof value !== 'string') return fallback
  const mode = value.trim().toLowerCase()
  return SELF_EXEC_MODES.includes(mode) ? mode : fallback
}

/** null 或非空字符串；空串/纯空白/超长/非字符串 → 默认值（默认值本身是 null）。 */
function pickNullableText(value, fallback, maxLength = 120) {
  if (value === null) return null
  if (typeof value !== 'string') return fallback
  const text = value.trim()
  return text.length > 0 && text.length <= maxLength ? text : null
}

function pickDispatchEffort(value, fallback) {
  if (value === null) return null
  if (typeof value !== 'string') return fallback
  const effort = value.trim().toLowerCase()
  return DISPATCH_EFFORTS.includes(effort) ? effort : fallback
}

/** null（不设置 / 不拦）或 1..CONCURRENCY_LIMIT_MAX 的整数；其余一律回落默认值。 */
function pickConcurrencyLimit(value, fallback) {
  if (value === null) return null
  if (!Number.isInteger(value)) return fallback
  return value >= 1 && value <= CONCURRENCY_LIMIT_MAX ? value : fallback
}

function pickDispatchModelRequired(value, fallback) {
  if (typeof value !== 'string') return fallback
  const mode = value.trim().toLowerCase()
  return DISPATCH_MODEL_REQUIRED_MODES.includes(mode) ? mode : fallback
}

function pickDispatchCapMode(value, fallback) {
  if (typeof value !== 'string') return fallback
  const mode = value.trim().toLowerCase()
  return DISPATCH_CAP_MODES.includes(mode) ? mode : fallback
}

function pickTeamNotice(value, fallback) {
  if (typeof value !== 'string') return fallback
  const mode = value.trim().toLowerCase()
  return TEAM_NOTICE_MODES.includes(mode) ? mode : fallback
}

function normalizeWatchdog(raw) {
  const src = isPlainObject(raw) ? raw : {}
  return {
    ...src,
    enabled: pickBool(src.enabled, DEFAULT_WATCHDOG.enabled),
    silentMinutes: pickNonNegativeNumber(src.silentMinutes, DEFAULT_WATCHDOG.silentMinutes),
  }
}

/**
 * 收敛原始配置：合法值原样保留，非法值回落默认；未知键保留不报错。
 * raw 为 null / 数组 / 非对象时直接返回一份默认配置。
 */
export function normalizeConfig(raw) {
  const src = isPlainObject(raw) ? raw : {}
  const out = { ...DEFAULT_CONFIG, watchdog: { ...DEFAULT_CONFIG.watchdog }, ...src }

  out.enabled = pickBool(src.enabled, DEFAULT_CONFIG.enabled)
  out.order = pickFiniteNumber(src.order, DEFAULT_CONFIG.order)
  out.routeGate = pickRouteGate(src.routeGate, DEFAULT_CONFIG.routeGate)
  out.routeModelCheck = pickRouteModelCheck(src.routeModelCheck, DEFAULT_CONFIG.routeModelCheck)
  out.selfExecCheck = pickSelfExecCheck(src.selfExecCheck, DEFAULT_CONFIG.selfExecCheck)
  out.selfExecReadRun = pickSelfExecCheck(src.selfExecReadRun, DEFAULT_CONFIG.selfExecReadRun)
  out.selfExecRunThreshold = pickPositiveInt(
    src.selfExecRunThreshold,
    DEFAULT_CONFIG.selfExecRunThreshold,
  )
  out.selfExecRunWindowMinutes = pickPositiveNumber(
    src.selfExecRunWindowMinutes,
    DEFAULT_CONFIG.selfExecRunWindowMinutes,
  )
  out.dispatchModel = pickNullableText(src.dispatchModel, DEFAULT_CONFIG.dispatchModel)
  out.dispatchEffort = pickDispatchEffort(src.dispatchEffort, DEFAULT_CONFIG.dispatchEffort)
  out.dispatchModelRequired = pickDispatchModelRequired(
    src.dispatchModelRequired,
    DEFAULT_CONFIG.dispatchModelRequired,
  )
  out.concurrencyLimit = pickConcurrencyLimit(src.concurrencyLimit, DEFAULT_CONFIG.concurrencyLimit)
  out.parallelFirst = pickBool(src.parallelFirst, DEFAULT_CONFIG.parallelFirst)
  out.sliceGroupSize = pickPositiveInt(src.sliceGroupSize, DEFAULT_CONFIG.sliceGroupSize)
  out.maxActiveSubagents = pickPositiveInt(
    src.maxActiveSubagents,
    DEFAULT_CONFIG.maxActiveSubagents,
  )
  out.dispatchCapMode = pickDispatchCapMode(
    src.dispatchCapMode,
    DEFAULT_CONFIG.dispatchCapMode,
  )
  out.routeHeaderRequired = pickBool(src.routeHeaderRequired, DEFAULT_CONFIG.routeHeaderRequired)
  out.archiveOnComplete = pickBool(src.archiveOnComplete, DEFAULT_CONFIG.archiveOnComplete)
  out.reuseWindowMinutes = pickNonNegativeNumber(
    src.reuseWindowMinutes,
    DEFAULT_CONFIG.reuseWindowMinutes,
  )
  out.teamArchiveOnRetire = pickBool(src.teamArchiveOnRetire, DEFAULT_CONFIG.teamArchiveOnRetire)
  out.teamNotice = pickTeamNotice(src.teamNotice, DEFAULT_CONFIG.teamNotice)
  out.auditLogMaxMB = pickPositiveNumber(src.auditLogMaxMB, DEFAULT_CONFIG.auditLogMaxMB)
  out.watchdog = normalizeWatchdog(src.watchdog)

  return out
}
