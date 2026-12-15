/**
 * lib/team-availability.js — 宿主「启用智能体团队协作」开关探测（纯模块）。
 *
 * 探测结论见 docs/TEAM-FALLBACK.md（对着 dsh 0.2.2-rc.5 的 asar 源码逐条核过）：
 * - 开关落在根会话日志：TeamService.setEnabled 里 `root.session.append('team/mode', { enabled })`，
 *   进程内由 `agentTeams.isEnabled(agent)` 同步读投影（TeamService 的普通方法，不是 Remote）。
 * - systemPrompt.section 的 text 回调拿到 AssembleContext（agent / scope / signal / toolSet），
 *   官方 team:policy 段就是 `({ agent }) => enabled(agent) ? TEAM_POLICY : ''`，所以注入时可以现场读。
 * - 服务缺失时退而看本步骤工具可见性：`context.toolSet.view(scope)` 里有没有官方团队工具。
 * - 都读不到 → unknown，注入静态回退句；不猜、不冒充物理限制。
 *
 * 纯函数、无 I/O、永不抛；任何异常都收敛成状态值。
 */
import { TEAM_NOTICE_MODES } from './config.js'

/** 开关确认为关时追加的那一行（Boss 指定英文原文，逐字不许改）。 */
export const TEAM_OFF_LINE = 'Team tools are unavailable in this session (the agent-teams toggle is off). '
  + 'Use parallel subagents instead; do not claim a team was created.'

/** 读不到开关时追加的静态回退句（Boss 指定英文原文）。 */
export const TEAM_FALLBACK_LINE = 'If team tools are missing, fall back to parallel subagents and say so.'

/** 官方团队工具（dsh-tool-agent-team 注册；开关关闭时被 when 条件藏起来）。 */
export const TEAM_TOOL_NAMES = Object.freeze([
  'team_task_create',
  'team_task_list',
  'team_task_get',
  'team_task_update',
])

/**
 * legacy 官方团队工具名：spawn_teammate 在 v0.2.1-rc.2 被 subagent / subagent_fork 取代，
 * 0.3.0 线已没有它；旧宿主或旧第三方插件仍可能注册。识别时与现行官方工具同等对待，
 * 不删旧名（团队开关关着时同样要提示，而不是装作看不见）。
 */
export const LEGACY_TEAM_TOOL_NAMES = Object.freeze(['spawn_teammate'])

/**
 * 第三方团队工具前缀（@nanmicoder/dsh-agent-teams 这类插件注册的 agent_teams_*）。
 * 它们不看官方开关，工具照常可见 —— 正是「装作能建队」的来源，所以命中就要记账。
 */
export const TEAM_TOOL_PREFIX = 'agent_teams_'

/** 现行 + legacy 官方团队工具名（探测与 isTeamToolName 共用一份口径）。 */
const OFFICIAL_TEAM_TOOL_NAMES = [...TEAM_TOOL_NAMES, ...LEGACY_TEAM_TOOL_NAMES]

/** teamNotice 的合法取值（定义在 lib/config.js，这里转出给调用方/测试用）。 */
export { TEAM_NOTICE_MODES }

const isPlainObject = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

/** teamNotice 归一：只认 auto|off（大小写不敏感），其它 → auto。 */
export function normalizeTeamNotice(value) {
  if (typeof value !== 'string') return 'auto'
  const mode = value.trim().toLowerCase()
  return TEAM_NOTICE_MODES.includes(mode) ? mode : 'auto'
}

/**
 * 从 cordis 上下文安全取 agentTeams 服务（不强依赖 inject）。
 * cordis 的 `ctx.get(name)` 未提供时返回 undefined，不会抛；这里再兜一层 try。
 * @param {unknown} ctx cordis 上下文（或测试桩）。
 * @returns {{ isEnabled?: (agent: unknown) => boolean } | null}
 */
export function resolveTeamService(ctx) {
  if (!isPlainObject(ctx) && typeof ctx !== 'object') return null
  if (ctx === null || typeof ctx.get !== 'function') return null
  for (const strict of [true, false]) {
    try {
      const service = ctx.get('agentTeams', strict)
      if (service && typeof service.isEnabled === 'function') return service
    } catch {
      // 单个取法失败不影响下一个取法
    }
  }
  return null
}

/** 工具可见性视图：`toolSet.view(scope)` 返回 Map<string, ToolDefinition>；读不到返回 null。 */
function toolNamesOf(toolSet, scope) {
  if (!toolSet || typeof toolSet !== 'object') return null
  if (typeof toolSet.view !== 'function') return null
  try {
    const view = toolSet.view(scope)
    if (!view || typeof view.has !== 'function' || typeof view.size !== 'number') return null
    return view
  } catch {
    return null
  }
}

/**
 * 探测一次团队开关状态。绝不抛；任何读不到的情况都落到 unavailable / unknown。
 * @param {{ context?: unknown, service?: unknown, toolSet?: unknown }} [options]
 * @returns {{ state: string, source: string }}
 */
export function probeTeamAvailability(options = {}) {
  const context = isPlainObject(options) ? options.context : null
  const source = isPlainObject(context) ? context : null
  if (!source) return { state: 'unknown', source: 'no-context' }

  // 没有 agent = 诊断态拼装（宿主口径：absent on diagnostics），不判、不注入。
  const agent = source.agent
  if (agent === undefined || agent === null) return { state: 'skipped', source: 'no-agent' }

  const service = options.service
  if (service && typeof service.isEnabled === 'function') {
    try {
      const enabled = service.isEnabled(agent)
      if (typeof enabled === 'boolean') return { state: enabled ? 'on' : 'off', source: 'service' }
      return { state: 'unknown', source: 'service' }
    } catch {
      // 已恢复的子代理没有存活根节点时会抛（宿主口径 UNAUTHORIZED），按读不到处理。
      return { state: 'unknown', source: 'service-error' }
    }
  }

  const toolSet = options.toolSet === undefined ? source.toolSet : options.toolSet
  const scope = source.scope === undefined ? agent : source.scope
  const view = toolNamesOf(toolSet, scope)
  if (view && view.size > 0) {
    // 官方 team_task_* / legacy spawn_teammate 与第三方 agent_teams_* 都算「团队工具可见」。
    // M25（2026-12-15）：缺 keys() 的异形视图（有 size/has 却列不出工具名）按
    // unavailable 处理——旧实现落进官方名单兜底循环必然命中，把「读不出可见性」
    // fail-open 成 on。标准 Map 形状行为不变。
    if (typeof view.keys !== 'function') return { state: 'unavailable', source: 'tools' }
    for (const name of view.keys()) {
      if (OFFICIAL_TEAM_TOOL_NAMES.includes(name)) return { state: 'on', source: 'tools' }
      if (typeof name === 'string' && name.startsWith(TEAM_TOOL_PREFIX)) {
        return { state: 'on', source: 'tools' }
      }
    }
    return { state: 'unavailable', source: 'tools' }
  }

  return { state: 'unavailable', source: 'absent' }
}

/**
 * 本次注入该追加哪一行：开关关 → 指定英文行；读不到 → 静态回退句；开了/跳过/配置关闭 → 空串。
 * @param {{ state?: string } | null} probe probeTeamAvailability 的结果。
 * @param {object} [config] 运行期配置（只读 teamNotice）。
 * @returns {string} 追加行，或空串。
 */
export function teamNoticeText(probe, config) {
  const cfg = isPlainObject(config) ? config : {}
  if (normalizeTeamNotice(cfg.teamNotice) === 'off') return ''
  const state = isPlainObject(probe) ? probe.state : 'unknown'
  if (state === 'off') return TEAM_OFF_LINE
  if (state === 'unavailable' || state === 'unknown') return TEAM_FALLBACK_LINE
  return ''
}

/**
 * 入口：合同文本 + 提示行。追加行为空时原样返回（逐字不变是硬约束）。
 * @param {string} text 合同文本（已含派活默认模型段）。
 * @param {{ state?: string } | null} probe 探测结果。
 * @param {object} [config] 运行期配置。
 * @returns {string}
 */
export function appendTeamNotice(text, probe, config) {
  const base = typeof text === 'string' ? text : ''
  const line = teamNoticeText(probe, config)
  if (line.length === 0) return base
  if (base.length === 0) return line
  return base.replace(/\s+$/, '') + '\n\n' + line
}

/** 是否团队工具名：官方 team_task_* / legacy spawn_teammate 与第三方 agent_teams_* 都算。 */
export function isTeamToolName(name) {
  if (typeof name !== 'string' || name.length === 0) return false
  if (OFFICIAL_TEAM_TOOL_NAMES.includes(name)) return true
  return name.startsWith(TEAM_TOOL_PREFIX)
}
