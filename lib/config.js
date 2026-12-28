/**
 * lib/config.js — Leader 合同的配置默认值与类型/范围收敛（PLAN §4.1）。
 *
 * 纯模块：无 I/O、无宿主依赖。normalizeConfig 只把非法值回落到默认值，
 * 不抛错、不删除未知键；每次返回全新对象，可安全修改，且不污染 DEFAULT_CONFIG。
 */

/** PLAN §4.1 的默认配置。未列出的键按「未知键原样保留」处理。 */
export const DEFAULT_CONFIG = Object.freeze({
  enabled: false,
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
  archiveOnComplete: true,
  reuseWindowMinutes: 15,
  teamArchiveOnRetire: false,
  // 团队开关提醒：auto = 探测宿主团队开关，关着/读不到就追加 1 行提示；off = 不探测、不追加（逐字一致）。
  teamNotice: 'auto',
  // 子智能体默认思考等级（0.7.2）：空串 = 不覆盖（跟随官方静态配置 / 模型默认）。
  // 非空时在本地官方 spawn / subagent_fork 子代理启动、首步之前由插件调用 agent.model.select() 设置；
  // 候选值由宿主对该模型声明的 efforts 决定，不在此写死枚举。
  subagentReasoningEffort: '',
  // UI 可见性：只控制输入栏机器人按钮是否渲染，与插件启停（enabled / POST /session）无关。
  showInputToggle: true,
  // 输入栏星标主题：collapse（坍缩，默认）/ advent（黑客）/ overclock（超频）/ king（君临）。
  // 只换星标外观、过场与触发音，不改变 OFF/ON 的模式语义。
  starTheme: 'collapse',
  // 更新提示：记录用户最近一次已读的插件版本；版本更新后（与当前版本不同）再提示一次。
  themeNoticeVersion: '',
  // 显式关闭会话后的自我执行模式（2026-12-05）：
  // - silent：旧行为，显式关闭 = 插件完全静默；
  // - advisory：显式关闭后注入一行 self 模式指令，不拦调用；
  // - enforce：指令 + 对派活类工具做调用级软拒（默认）。
  // 未显式写入会话状态的会话（新装 / 从未开关过）不受影响，保持出厂静默。
  selfMode: 'enforce',
  auditLogMaxMB: 5,
})

/** routeGate 的合法取值；其它取值（含大小写/空白变体之外的乱写）一律回落到 audit。 */
export const ROUTE_GATES = Object.freeze(['off', 'audit', 'enforce'])

/** routeModelCheck 的合法取值（v0.2：model/effort 声明与实际参数对账）。 */
export const ROUTE_MODEL_CHECKS = Object.freeze(['off', 'audit', 'enforce'])

/** selfExecCheck 的合法取值（0.2.x：主代理自我执行检测；0.3 起只管变更路径）。 */
export const SELF_EXEC_MODES = Object.freeze(['off', 'audit', 'enforce'])

/** teamNotice 的合法取值（宿主「启用智能体团队协作」开关探测）。 */
export const TEAM_NOTICE_MODES = Object.freeze(['auto', 'off'])

/** selfMode 的合法取值（显式关闭会话后的自我执行模式）。 */
export const SELF_MODES = Object.freeze(['silent', 'advisory', 'enforce'])

/** 输入栏星标主题的合法取值。 */
export const STAR_THEMES = Object.freeze(['collapse', 'advent', 'overclock', 'king'])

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

function pickTeamNotice(value, fallback) {
  if (typeof value !== 'string') return fallback
  const mode = value.trim().toLowerCase()
  return TEAM_NOTICE_MODES.includes(mode) ? mode : fallback
}

function pickSelfMode(value, fallback) {
  if (typeof value !== 'string') return fallback
  const mode = value.trim().toLowerCase()
  return SELF_MODES.includes(mode) ? mode : fallback
}

function pickStarTheme(value, fallback) {
  if (typeof value !== 'string') return fallback
  const theme = value.trim().toLowerCase()
  return STAR_THEMES.includes(theme) ? theme : fallback
}

function pickSubagentReasoningEffort(value, fallback) {
  if (typeof value !== 'string') return fallback
  const text = value.trim()
  if (text === '') return ''
  return /^[A-Za-z0-9][A-Za-z0-9._:-]{0,39}$/.test(text) ? text : fallback
}

/**
 * 收敛原始配置：合法值原样保留，非法值回落默认；未知键保留不报错。
 * raw 为 null / 数组 / 非对象时直接返回一份默认配置。
 */
export function normalizeConfig(raw) {
  const src = isPlainObject(raw) ? raw : {}
  const out = { ...DEFAULT_CONFIG, ...src }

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
  out.archiveOnComplete = pickBool(src.archiveOnComplete, DEFAULT_CONFIG.archiveOnComplete)
  out.reuseWindowMinutes = pickNonNegativeNumber(
    src.reuseWindowMinutes,
    DEFAULT_CONFIG.reuseWindowMinutes,
  )
  out.teamArchiveOnRetire = pickBool(src.teamArchiveOnRetire, DEFAULT_CONFIG.teamArchiveOnRetire)
  out.teamNotice = pickTeamNotice(src.teamNotice, DEFAULT_CONFIG.teamNotice)
  out.subagentReasoningEffort = pickSubagentReasoningEffort(
    src.subagentReasoningEffort,
    DEFAULT_CONFIG.subagentReasoningEffort,
  )
  out.showInputToggle = pickBool(src.showInputToggle, DEFAULT_CONFIG.showInputToggle)
  out.starTheme = pickStarTheme(src.starTheme, DEFAULT_CONFIG.starTheme)
  out.themeNoticeVersion = typeof src.themeNoticeVersion === 'string' && src.themeNoticeVersion.length <= 64
    ? src.themeNoticeVersion
    : DEFAULT_CONFIG.themeNoticeVersion
  out.selfMode = pickSelfMode(src.selfMode, DEFAULT_CONFIG.selfMode)
  out.auditLogMaxMB = pickPositiveNumber(src.auditLogMaxMB, DEFAULT_CONFIG.auditLogMaxMB)

  return out
}
