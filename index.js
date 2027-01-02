/**
 * dsh-leader — 根会话主代理的 Leader 合同（v0.2 beta1）。
 *
 * 三条通道（docs/PLAN-v0.2.md §0）：
 * 1. systemPrompt.section 注入：只对根会话注入；子代理与嵌套会话跳过。
 * 2. 事件观测：subagent/start|end 记账（0 token）；自动归档计时器 unref。
 * 3. tools/pre-execute 调用级审计/软拒：读 exec.arguments.prompt 并解析 [ROUTE] 头；
 *    不改写参数、不摘工具、不冒充物理限制（PLAN §4.3 / §7）。
 *    同一 hook 内还有「主代理自我执行检测」（docs/SELF-EXEC-DESIGN.md）：根会话未派活时
 *    累计两条线——变更路径（selfExecCheck，默认 enforce）与连续读/跑（selfExecReadRun，默认 enforce）；
 *    两条线各有独立配置，audit 记账 / enforce 触线即拒。
 *    W1：模型声明了思考档位（宿主 llm.resolveModelInfo → reasoning.efforts）时，[ROUTE]/实际参数的
 *    effort 必须落在声明内；读不到声明就按未声明处理，绝不编造可选档位。
 * 4. 宿主 HTTP API（beta2）：/dsh-leader/api/* 提供状态、运行期配置、协议文本、会话开关；
 *    webServer 缺失时只跳过并记 degraded，不影响其余通道。
 * 5. 团队开关提醒（README「teamNotice」/ protocol.default.md）：systemPrompt 注入时用 agentTeams.isEnabled(agent)
 *    现场读宿主「启用智能体团队协作」开关——关着就在合同末尾追加 1 行英文提示，开着逐字不变；
 *    读不到服务时退到本步骤工具可见性，再读不到就追加静态回退句。pre-execute 命中 agent_teams_*
 *    且开关确认为关时记一条 team-unavailable（不 deny：工具本就可见）。
 *
 * 配置优先级（PLAN §4.1）：$DSH_HOME/dsh-leader/config.json（UI 写入，热读）
 *  > cordis apply 传入的 config > DEFAULT_CONFIG；section 与 pre-execute 都读实时值。
 *
 * 红线：任何异常只记录（$DSH_HOME/dsh-leader/audit.jsonl 的 event:"degraded"）不抛；
 * apply 自身不得让宿主加载失败；软拒不等于物理限制。
 */
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { normalizeConfig } from './lib/config.js'
import { createEffortCatalog } from './lib/effort-catalog.js'
import { createModelsSource, normalizeModelList } from './lib/models-source.js'
import { planSubagentEffort, findStaticSubagentEffort, findStaticSubagentAgentOptions } from './lib/subagent-effort.js'
import { auditLogPath, createAuditLog } from './lib/audit.js'
import { createRuntimeConfig } from './lib/runtime-config.js'
import { createHttpApi } from './lib/http-api.js'
import { createSessionStore, dshHome } from './lib/session-state.js'
import { PARSE_REASON, parseDispatchHeader } from './lib/route.js'
import { DISPATCH_TOOLS, SELF_EXEC_EVENT, createSelfExecTracker, payloadDispatchTools } from './lib/self-exec.js'
import { SELF_MODE_LINE, isSelfModeDispatchTool, selfModeDenyReason, selfModeEnabled } from './lib/self-mode.js'
import {
  appendTeamNotice,
  isTeamToolName,
  probeTeamAvailability,
  resolveTeamService,
} from './lib/team-availability.js'
import { appendIdleNotice, idleNoticeState } from './lib/idle-notice.js'
import { createScopeRegistry, isPlaceholderScope, normalizeScope, overlaps, PUBLIC_FILES } from './lib/slices.js'

export const name = 'dsh-leader'
// cordis 4.x 的 inject 只接受「必需服务名数组」或 name→config 映射，没有可选后缀语法。
// 写成 'agentTeams?' 会被当成字面服务名，永远等不到，插件会卡在 pending（等待依赖）。
// 因此这里只声明真正必需的 systemPrompt；agentTeams / agents 是可选依赖，
// 由下方 ctx.inject(['agentTeams'], cb) / ctx.inject(['agents'], cb) 在服务就绪时缓存实例，
// 并用 ctx.get(name, false) 兜底。
export const inject = ['systemPrompt']
export const SECTION_NAME = 'dsh-leader:protocol'

/** /leader 命令名（宿主要求小写，不带斜杠）。 */
export const COMMAND_NAME = 'leader'

/**
 * 三个派活工具：只有它们的 prompt 参数参与 [ROUTE] 门禁（PLAN §4.3）。
 * 定义在 lib/self-exec.js（分类器也用它），这里再导出，保持单一事实来源。
 */
export { DISPATCH_TOOLS }

/** 派活合同引用（deny reason 里指回合同）。 */
export const ROUTE_CONTRACT_REF = 'protocol.default.md §3'

/** 变更路径线（selfExecCheck）关闭方式提示。 */
export const SELF_EXEC_SWITCH_HINT = '可运行 /leader off，或改 $DSH_HOME/dsh-leader/config.json / '
  + 'PATCH /dsh-leader/api/config（body {"selfExecCheck":"off"}）关闭拦截。'

/** 连续读/跑线（selfExecReadRun）关闭方式提示——两键分开，别让用户改错。 */
export const SELF_EXEC_READ_RUN_SWITCH_HINT = '可运行 /leader off，或改 $DSH_HOME/dsh-leader/config.json / '
  + 'PATCH /dsh-leader/api/config（body {"selfExecReadRun":"off"}）关闭拦截。'

/** 团队退役可观测点：AgentTeams 的移除成员工具（MCP 工具名，按包含匹配）。 */
export const TEAM_RETIRE_TOOL = 'agent_teams_remove_member'

const here = dirname(fileURLToPath(import.meta.url))
export const defaultProtocolPath = join(here, 'protocol.default.md')

/** 子代理会话判定：只认 origin / delegationDepth。 */
export function isSubagentContext(source) {
  const header = source?.agent?.session?.header ?? source?.scope?.session?.header
  if (!header || typeof header !== 'object') return false
  if (header.origin === 'subagent') return true
  return typeof header.delegationDepth === 'number' && header.delegationDepth > 0
}

/** 根会话判定：缺 header 时按根处理（宁可注入，不误伤主代理）。 */
export function isRootSessionContext(source) {
  let header = null
  try {
    header = source?.agent?.session?.header ?? source?.scope?.session?.header
  } catch {
    // cordis 服务尚未就绪时属性访问可能抛：插件加载期按根会话处理，运行时再判。
    return true
  }
  if (!header || typeof header !== 'object') return true
  if (header.origin === 'subagent') return false
  if (typeof header.delegationDepth === 'number' && header.delegationDepth > 0) return false
  if (typeof header.parentSession === 'string' && header.parentSession.length > 0) return false
  if (typeof header.parentSessionId === 'string' && header.parentSessionId.length > 0) return false
  return true
}

export const homeDir = () => process.env.DSH_HOME || join(homedir(), '.dsh')
export const overridePath = () => join(homeDir(), 'dsh-leader', 'protocol.md')

const cache = new Map()
function readCached(file) {
  try {
    const st = statSync(file)
    const key = st.mtimeMs + ':' + st.size
    const hit = cache.get(file)
    if (hit && hit.key === key) return hit.text
    const text = readFileSync(file, 'utf8').trim()
    cache.set(file, { key, text })
    return text
  } catch {
    return ''
  }
}

/** 协议文本与来源：覆盖优先，出厂兜底；空文件视为未覆盖。 */
export function protocolStatus() {
  try {
    const override = readCached(overridePath())
    if (override) return { text: override, source: 'override' }
    return { text: readCached(defaultProtocolPath), source: 'default' }
  } catch {
    return { text: '', source: 'default' }
  }
}

/** 覆盖优先，出厂兜底；空文件视为未覆盖。 */
export function protocolText() {
  return protocolStatus().text
}

/** PUT /protocol 写前备份路径。 */
export function protocolBackupPath() {
  return overridePath() + '.bak'
}

/**
 * 会话身份安全探针（PLAN §4.7 P0 探针）。
 *
 * 注入侧 AssembleContext 形如 { agent, scope, signal }（dsh-agent/src/dispatch.ts:174
 * assembleContextFor 返回 { agent, scope: agent }）；不同宿主版本/上游还可能只给
 * context.scope.session.header。这里按「从最可靠到最宽松」逐个尝试，任何一步抛错
 * （getter/Proxy）都跳过，全部拿不到时返回 null，绝不猜测。
 * @param {unknown} context 注入回调的 AssembleContext，或命令侧的 invocation/agent。
 * @returns {string|null} 非空 session id，或 null。
 */
const SESSION_ID_READERS = [
  (c) => c.agent.id,
  (c) => c.agent.session.id,
  (c) => c.agent.session.header.id,
  (c) => c.scope.id,
  (c) => c.scope.session.id,
  (c) => c.scope.session.header.id,
  (c) => c.scope.sessionId,
  (c) => c.sessionId,
  (c) => c.session.id,
]

export function getSessionId(context) {
  for (const read of SESSION_ID_READERS) {
    try {
      const value = read(context ?? {})
      if (typeof value === 'string' && value.length > 0) return value
    } catch {
      // 单一取法失败不影响后续取法
    }
  }
  return null
}

const isPlainObject = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

const asString = (value) => (typeof value === 'string' && value.length > 0 ? value : null)

function renderError(value) {
  try {
    if (value instanceof Error) return value.name + ': ' + value.message
    if (typeof value === 'string') return value
    const json = JSON.stringify(value)
    return typeof json === 'string' ? json : String(value)
  } catch {
    return '<unrenderable error>'
  }
}

function countLines(text) {
  return typeof text === 'string' && text.length > 0 ? text.split('\n').length : 0
}

const DEFAULT_SESSION_KEY = '(default)'
const PUBLIC_FILE_SET = new Set(PUBLIC_FILES.map((file) => normalizeScope(file)))
const MAX_TEAM_MEMBERS = 200
const MAX_TEAM_NOTES = 200
/** 团队模式（team/mode 事件）缓存上限：按 session id，超限淘汰最早写入的会话。 */
const MAX_TEAM_MODE_SESSIONS = 200
const MAX_TIMER_MS = 2_147_483_647
/** F2：已归档 childId 的内存集合上限（只用于去重，超出淘汰最早记录）。 */
const MAX_ARCHIVED_CHILDREN = 200

/** run 滑窗镜像的会话数上限（与 lib/self-exec.js 的 maxSessions 默认值一致）。 */
const MAX_RUN_WINDOW_SESSIONS = 200

/** 切片登记 TTL 上限（分钟）：取 reuseWindowMinutes 与它的较小值，避免旧登记永久占位。 */
const SCOPE_TTL_MAX_MINUTES = 10

/** 待绑定派活凭据的队列上限（没等到 subagent/start 的记录，靠 TTL 兜底）。 */
const MAX_PENDING_SCOPE_CLAIMS = 100

/**
 * 拒绝分账的固定分类键（0.3.0 / D1，docs/STATS.md）：与 noteDeny(gate) 的调用键
 * 一一对应（M25，2026-12-15 改准：与 audit.jsonl 事件名并不一一对应——route-gate /
 * slice-conflict / self-execution 的拒绝行用同名事件，model-check 的拒绝行记
 * event:'dispatch'（denied:true，gate 字段为当时的 routeGate 值））。
 * /state.stats.deniesByGate 恒给全四键（含 0），UI 不必判缺键。
 */
export const DENY_GATES = Object.freeze([
  'route-gate',
  'slice-conflict',
  'self-execution',
  'model-check',
])

/** 四键全 0 的拒绝分账（只增不改：形状固定）。 */
function emptyDenyCounts() {
  const counts = {}
  for (const gate of DENY_GATES) counts[gate] = 0
  return counts
}

function sessionKeyOf(sessionId) {
  return typeof sessionId === 'string' && sessionId.length > 0 ? sessionId : DEFAULT_SESSION_KEY
}

/** writeScope 允许用顿号/逗号/分号分隔多个路径。 */
function splitScopeList(text) {
  if (typeof text !== 'string') return []
  return text
    .split(/[，,、;；]/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
}

/**
 * 切片登记 TTL：reuseWindowMinutes 与 SCOPE_TTL_MAX_MINUTES 的较小值（毫秒）。
 * 配置非法时用上限；TTL 是「没等到 subagent/end」时的第二道保险。
 */
function scopeTtlMs(config) {
  const reuse = Number(config?.reuseWindowMinutes)
  // 至少 1 分钟（reuseWindowMinutes=0 时不能让登记立即失效），至多 SCOPE_TTL_MAX_MINUTES。
  const minutes = Number.isFinite(reuse)
    ? Math.min(Math.max(reuse, 1), SCOPE_TTL_MAX_MINUTES)
    : SCOPE_TTL_MAX_MINUTES
  return Math.round(minutes * 60_000)
}

/**
 * 把一次派活解析结果收敛成登记项：
 * - 有 [SLICE-n] 时，每个切片一条（owner 取自切片，缺失时用 slice#turn-id 兜底）；
 * - 只有 [ROUTE] 写入范围时，按 route#turn 登记一条；
 * - 占位符（none（只读）/ - / 无 / n/a）不是真实路径，跳过不登记。
 */
function collectDeclarations(parsed, turn) {
  const declarations = []
  for (const slice of parsed?.slices ?? []) {
    if (typeof slice?.scope !== 'string' || !slice.scope.trim()) continue
    if (isPlaceholderScope(slice.scope)) continue
    const owner = asString(slice.owner)?.trim() || 'slice#' + turn + '-' + slice.id
    declarations.push({ owner, scopes: [slice.scope], source: 'slice', sliceId: slice.id })
  }
  if (declarations.length === 0) {
    const routeScope = parsed?.route?.writeScope
    const scopes = splitScopeList(routeScope).filter((scope) => !isPlaceholderScope(scope))
    if (scopes.length > 0) {
      declarations.push({ owner: 'route#' + turn, scopes, source: 'route', sliceId: null })
    }
  }
  return declarations
}

function compactConflict(conflict) {
  return {
    kind: conflict?.kind ?? 'scope-overlap',
    scope: conflict?.scope ?? null,
    owner: conflict?.owner ?? null,
    heldBy: conflict?.heldBy ?? null,
    registeredScope: conflict?.registeredScope ?? null,
    reason: conflict?.reason ?? null,
  }
}

function conflictReason(conflict) {
  if (conflict?.reason) return conflict.reason
  if (conflict?.kind === 'public-file') {
    return '公共文件「' + (conflict.scope ?? '?') + '」本会话已由 ' + (conflict.heldBy ?? '?') + ' 独占'
  }
  return 'scope「' + (conflict?.scope ?? '?') + '」与 ' + (conflict?.heldBy ?? '?') + ' 已登记的「'
    + (conflict?.registeredScope ?? '?') + '」相交'
}

function denyReason(errors, reason) {
  const detail = Array.isArray(errors) && errors.length > 0
    ? errors.slice(0, 3).join('；')
    : '未提供可解析的 [ROUTE] 头'
  // 超长有自己的原因码：直接用错误明细开头，不能套「缺头」外壳把真实原因说错。
  if (reason === PARSE_REASON.PROMPT_TOO_LONG) {
    return 'leader 驳回：' + detail
      + '。这不是缺少 [ROUTE] 声明头，补头重试不会通过；请把这次派活拆成多条，'
      + '每条各自带完整的 [ROUTE] 头后重试。'
      + '本插件只做调用级软拒：不改写参数、不摘工具，也不冒充物理限制。'
  }
  return 'leader 驳回：派活 prompt 缺少合法的 [ROUTE] 声明头（合同 ' + ROUTE_CONTRACT_REF
    + '）。' + detail
    + '。请以「[ROUTE] 形态=…｜理由=…｜写入范围=…｜验收=…」开头；多切片再逐条写 [SLICE-n]。'
    + '本插件只做调用级软拒：不改写参数、不摘工具，也不冒充物理限制。'
}

function selfExecMutationDenyReason(mutation) {
  const sample = Array.isArray(mutation?.pathsSample) && mutation.pathsSample.length > 0
    ? '（' + mutation.pathsSample.slice(0, 3).join('、') + '）'
    : ''
  return 'leader 驳回：主代理不得自己改 ≥2 个文件，请先派子代理（[ROUTE] 头）再改' + sample
    + '。本会话已尝试 ' + (mutation?.distinctPathsAfter ?? 2) + ' 个不同路径'
    + '（selfExecCheck=enforce，合同 protocol.default.md 十一 / ' + ROUTE_CONTRACT_REF + '）；'
    + SELF_EXEC_SWITCH_HINT
    + '本插件只做调用级软拒：不改写参数、不摘工具，也不冒充物理限制。'
}

/**
 * run 线拒绝理由（D1）：原有判定文案不变，追加窗口余量——当前窗口已放行 X/Y 次，
 * 以及距最早一次滑出窗口约 N 分钟（拿不到时刻时整句省略，不编造）。判定逻辑不变。
 * @param {object} info selfExec.inspect() 的返回
 * @param {{ inWindow?: number, releaseMs?: number|null }} [window] 窗口余量
 */
function selfExecRunDenyReason(info, window) {
  const run = info?.run ?? {}
  const tools = Array.isArray(run.tools) && run.tools.length > 0
    ? run.tools.join(' → ')
    : (info?.tool ?? '命令')
  const minutes = Math.round(((run.windowMs ?? 600000) / 60_000) * 10) / 10
  const threshold = run.threshold ?? 3
  const inWindow = Number.isInteger(window?.inWindow)
    ? window.inWindow
    : Math.max(0, (run.countAfter ?? threshold) - 1)
  const releaseMinutes = Number.isFinite(window?.releaseMs)
    ? Math.max(1, Math.ceil(window.releaseMs / 60_000))
    : null
  const windowLine = '当前窗口 ' + inWindow + '/' + threshold + ' 次已放行'
    + (releaseMinutes === null ? '' : '，距释放约 ' + releaseMinutes + ' 分钟')
    + '。'
  return 'leader 驳回：主代理不得在 ' + minutes + ' 分钟窗口内自己跑 ≥' + threshold
    + ' 个 run 动作（本次第 ' + (run.countAfter ?? threshold) + ' 次：' + tools + '）。'
    + windowLine
    + '读文件不计次；被拒的调用不计数，窗口过期自动恢复。'
    + '请先派子代理（[ROUTE] 头）再接活'
    + '（selfExecReadRun=enforce，合同 protocol.default.md 十一 / ' + ROUTE_CONTRACT_REF + '）；'
    + SELF_EXEC_READ_RUN_SWITCH_HINT
    + '本插件只做调用级软拒：不改写参数、不摘工具，也不冒充物理限制。'
}

function sliceDenyReason(conflicts) {
  const detail = conflicts.slice(0, 3).map((conflict) => conflictReason(conflict)).join('；')
  return 'leader 驳回：切片写入范围与已登记 owner 冲突（合同 protocol.default.md §4）。'
    + detail + '。已派出的不撤销；请改为互不相交的 scope，或等该登记释放（子代理结束会自动释放）。'
    + '若确认旧登记已失效，可运行 /leader reset --scopes 只清切片登记（不改开关、不清会话状态）。'
}

/** 只接受非空字符串，trim 后为空视同缺失。 */
function textOrNull(value) {
  if (typeof value !== 'string') return null
  const text = value.trim()
  return text.length > 0 ? text : null
}

function clipText(value, size = 48) {
  const text = value === null || value === undefined ? '缺失' : String(value)
  return text.length > size ? text.slice(0, size) + '…' : text
}

/**
 * 把 [ROUTE] 的 model/effort 声明与本次派活的真实参数对账（v0.2，纯函数）。
 * - 实际 model = arguments.provider + '/' + arguments.model；只有 model 时按纯 model 记。
 * - 实际 effort = arguments.reasoning_effort（记录原值，比较时小写）。
 * - 只核对声明过的字段：未声明不算错；缺失/不一致才进 mismatches。
 * - model 全写（provider/model）要求 provider 与 model 同时对上；纯 model 只比 model 名。
 * @param {object|null} route parseDispatchHeader 解析出的 route
 * @param {object} args 派活工具的 exec.arguments
 * @returns {{ declared: object, actual: object, mismatches: object[] }}
 */
/**
 * 把 'provider/model' 切成 { provider, model }（routeModelCheck 的档位目录查询用）。
 * @param {unknown} raw
 * @returns {{ provider: string|null, model: string|null }}
 */
export function splitModelRoute(raw) {
  if (typeof raw !== 'string') return { provider: null, model: null }
  const text = raw.trim()
  if (text.length === 0) return { provider: null, model: null }
  const slash = text.indexOf('/')
  if (slash > 0 && slash < text.length - 1) {
    return { provider: text.slice(0, slash).trim(), model: text.slice(slash + 1).trim() }
  }
  return { provider: null, model: text }
}

export function reconcileRouteModel(route, args) {
  const source = isPlainObject(args) ? args : {}
  const declaredModel = textOrNull(route?.model)
  const declaredEffort = textOrNull(route?.effort)
  const declared = {
    model: declaredModel,
    effort: declaredEffort === null ? null : declaredEffort.toLowerCase(),
  }
  const provider = textOrNull(source.provider)
  const modelName = textOrNull(source.model)
  const effortRaw = textOrNull(source.reasoning_effort)
  const actual = {
    provider,
    model: modelName === null ? null : provider === null ? modelName : provider + '/' + modelName,
    effort: effortRaw,
  }
  const mismatches = []

  if (declared.model !== null) {
    const want = declared.model.toLowerCase()
    // 候选：模型名本身 + provider/model 全写。带 / 的模型 id（如 org/model）也能对
    // 上 arguments.model 里原样写的值，而不是强求 provider 也存在。
    const candidates = []
    if (modelName !== null) {
      candidates.push(modelName.toLowerCase())
      if (provider !== null) candidates.push((provider + '/' + modelName).toLowerCase())
    }
    if (!candidates.includes(want)) {
      mismatches.push({ field: 'model', declared: declared.model, actual: actual.model })
    }
  }

  if (declared.effort !== null) {
    const hit = effortRaw !== null && effortRaw.toLowerCase() === declared.effort
    if (!hit) mismatches.push({ field: 'effort', declared: declared.effort, actual: actual.effort })
  }

  return { declared, actual, mismatches }
}

function routeModelDenyReason(reconciliation, effortCheck) {
  const parts = []
  const mismatches = Array.isArray(reconciliation?.mismatches) ? reconciliation.mismatches : []
  if (mismatches.length > 0) {
    parts.push(mismatches.map((item) => {
      const label = item.field === 'model' ? 'model' : 'effort'
      return label + ' 声明 ' + clipText(item.declared) + '，实际 ' + clipText(item.actual)
    }).join('；'))
  }
  const issues = Array.isArray(effortCheck?.issues) ? effortCheck.issues : []
  if (issues.length > 0) {
    parts.push(issues.map((issue) => 'effort「' + clipText(issue.effort, 24) + '」不在目标模型 '
      + clipText(issue.model, 64) + ' 的声明档位内（可选：' + issue.allowed.join(' / ') + '）').join('；'))
  }
  return 'leader 驳回：派活 [ROUTE] 的 model/effort 声明与实际派发参数不一致（routeModelCheck=enforce，合同 '
    + ROUTE_CONTRACT_REF + '）。' + parts.join('；')
    + '。请让 model= / effort= 与本次工具参数（provider + model、reasoning_effort）一致，或删除声明；'
    + 'effort 只能从目标模型声明过的档位里选（GET /dsh-leader/api/models 可查）。'
    + '本插件只做调用级软拒：不改写参数、不摘工具，也不冒充物理限制。'
}

/**
 * 创建一个 Leader 运行时（配置 + 会话状态 + 审计 + 切片登记 + 生命周期记账）。
 * 所有对外方法都自行兜底，不抛异常；测试可注入 now 固定时钟。
 * @param {{ ctx?: object, config?: object, now?: () => number,
 *   configPath?: string, runtimeConfig?: object }} [options]
 */
export function createLeaderRuntime(options = {}) {
  const clock = typeof options.now === 'function' ? options.now : Date.now
  const initialConfig = normalizeConfig(options.config)
  let runtimeConfig
  try {
    runtimeConfig = options.runtimeConfig ?? createRuntimeConfig({
      baseConfig: initialConfig,
      filePath: options.configPath,
      now: clock,
    })
  } catch {
    // 运行期配置自身起不来也不能让 apply 抛：退化成「只有 cordis 配置」的只读视图。
    runtimeConfig = {
      filePath: null,
      get: () => initialConfig,
      patch: () => ({ ok: false, config: initialConfig, errors: ['运行期配置初始化失败'] }),
      reset: () => ({ ok: false, config: initialConfig, errors: ['运行期配置初始化失败'] }),
      overridden: () => false,
      subscribe: () => () => {},
    }
  }
  /** 实时配置：每个调用点重新取（UI 写 config.json 后热生效，PLAN §4.1）。 */
  const cfg = () => {
    try {
      return runtimeConfig.get()
    } catch {
      return initialConfig
    }
  }
  // B1：登记带 TTL（取 reuseWindowMinutes 与 10 分钟的较小值），配置改了热生效。
  const registry = createScopeRegistry({
    now: clock,
    ttlMs: () => scopeTtlMs(cfg()),
  })
  // 注入运行期时钟：滑窗与派活宽限都用同一个 now（测试可注入假时钟）。
  const selfExec = createSelfExecTracker({ now: clock })
  const state = {
    globalEnabled: cfg().enabled,
    globalTouched: false,
    activeCount: 0,
    activeCountsByParent: new Map(),
    currentRootSessionId: null,
    runGeneration: 0,
    dispatchCount: 0,
    deniedCount: 0,
    // 拒绝分账（D1）：与 audit 事件名一一对应；/state.stats.deniesByGate 固定四键。
    deniesByGate: emptyDenyCounts(),
    // 子代理结束记账（D1）：avgSubagentMs 的分子/分母；只统计本进程内真实结束。
    subagentEnds: 0,
    subagentMsTotal: 0,
    // run 滑窗镜像（D1）：self-exec.js 窗口内放行时刻，只用于 deny 理由的「距释放」。
    runHitsBySession: new Map(),
    degradedCount: 0,
    abnormalEnds: 0,
    archivedCount: 0,
    runs: new Map(),
    completedRuns: new Map(),
    // M18：跨写已见行集合（id / runId）——loadPersistedRuns 读过的行与本实例
    // persistRuns 写过的行都记入；persistRuns 合并既有文件时跳过已见行，
    // 行被归档/清理移出内存后文件行同步消失，「归档清行」契约保持。
    persistedSeenIds: new Set(),
    persistedSeenRunIds: new Set(),
    // F2：按 childId 记已归档集合与待执行的自动归档 timer，三条归档路径共用。
    // B1：派活成功的登记凭据，等 subagent/start 绑定 run、subagent/end 释放 owner。
    scopeClaims: [],
    archivedChildren: new Set(),
    archiveTimers: new Map(),
    archiveInFlight: new Map(),
    teamMembers: new Map(),
    teamNotes: new Set(),
    // 团队模式缓存：官方服务读不到时，team/mode 会话事件的最近值就是回退来源。
    teamModes: new Map(),
    workspaceRegistry: null,
    timers: new Set(),
    disposed: false,
    startupScanDone: false,
    startupScan: null,
  }

  function rememberRootSessionId(sessionId) {
    if (typeof sessionId === 'string' && sessionId.length > 0) state.currentRootSessionId = sessionId
  }

  function activeCountForParent(sessionId) {
    return typeof sessionId === 'string' && sessionId.length > 0
      ? state.activeCountsByParent.get(sessionId) ?? 0
      : 0
  }

  function changeParentActiveCount(sessionId, delta) {
    if (typeof sessionId !== 'string' || sessionId.length === 0) return
    const next = Math.max(0, activeCountForParent(sessionId) + delta)
    if (next === 0) state.activeCountsByParent.delete(sessionId)
    else state.activeCountsByParent.set(sessionId, next)
  }

  /** 拒绝分账：deniedCount 仍是总数，deniesByGate 按门禁归类（键固定，未知键忽略）。 */
  function noteDeny(gate) {
    state.deniedCount += 1
    if (Object.prototype.hasOwnProperty.call(state.deniesByGate, gate)) {
      state.deniesByGate[gate] += 1
    }
  }

  /** run 滑窗镜像剪枝：与 lib/self-exec.js 的 pruneRun 同口径（<= cutoff 滑出窗口）。 */
  function pruneRunHits(sessionId, windowMs) {
    const hits = state.runHitsBySession.get(sessionKeyOf(sessionId))
    if (!hits) return []
    const limit = Number.isFinite(windowMs) && windowMs > 0 ? windowMs : 0
    const cutoff = clock() - limit
    while (hits.length > 0 && hits[0] <= cutoff) hits.shift()
    if (hits.length === 0) state.runHitsBySession.delete(sessionKeyOf(sessionId))
    return hits
  }

  /** 记一次「run 放行」的时刻（被拒不记）：deny 理由用最早时刻算「距释放」。 */
  function noteRunHit(sessionId, windowMs) {
    const key = sessionKeyOf(sessionId)
    const hits = pruneRunHits(sessionId, windowMs)
    hits.push(clock())
    // 镜像只服务 deny 理由：保留最近 64 条足够算最早时刻，也防长跑会话无界增长。
    if (hits.length > 64) hits.splice(0, hits.length - 64)
    state.runHitsBySession.set(key, hits)
    // 会话数同样有界（FIFO 淘汰最早插入的会话，口径与 self-exec 跟踪器一致）。
    while (state.runHitsBySession.size > MAX_RUN_WINDOW_SESSIONS) {
      const oldest = state.runHitsBySession.keys().next()
      if (oldest.done) break
      state.runHitsBySession.delete(oldest.value)
    }
  }

  /** 距窗口内最早一次放行滑出窗口的毫秒数；没有放行记录时返回 null（不编造）。 */
  function runReleaseMs(sessionId, windowMs) {
    const hits = pruneRunHits(sessionId, windowMs)
    if (hits.length === 0) return null
    return Math.max(0, hits[0] + windowMs - clock())
  }

  let initialRootSessionId = null
  try {
    initialRootSessionId = isRootSessionContext(options.ctx) ? getSessionId(options.ctx) : null
  } catch {
    // 加载期 ctx 服务未就绪：跳过初始 root 记录，首个 root 注入时再记。
  }
  rememberRootSessionId(initialRootSessionId)

  let audit = null
  let teamServiceRef = null
  let agentsServiceRef = null
  let sessionStore = null
  let sessionStoreOk = false
  let auditMaxMB = cfg().auditLogMaxMB

  // 插件加载即恢复上次进程落盘的子代理台账（空闲归档的输入）。
  // 必须先完成上面的 let 声明再调用：坏 JSON/读失败会走 degrade→record，TDZ 下会抛。
  try {
    loadPersistedRuns()
  } catch (error) {
    degrade('runs-load', error)
  }

  /** auditLogMaxMB 运行期可变：上限变化时重建无状态句柄（失败也不每轮重试）。 */
  function ensureAuditLimit() {
    const want = cfg().auditLogMaxMB
    if (!(want > 0) || want === auditMaxMB) return
    auditMaxMB = want
    if (!audit) return
    try {
      audit = createAuditLog({ filePath: auditLogPath(), maxMB: want, now: clock })
    } catch {
      // 重建失败：沿用旧句柄继续记账
    }
  }

  function record(entry) {
    if (!audit) return
    try {
      ensureAuditLimit()
      audit.append(isPlainObject(entry) ? entry : { value: entry })
    } catch {
      // 审计自身失败只能计数，不能再抛
    }
  }

  function degrade(where, error, extra) {
    state.degradedCount += 1
    const base = isPlainObject(extra) ? { ...extra } : {}
    record({ event: 'degraded', where, message: renderError(error), ...base })
  }

  try {
    sessionStore = createSessionStore({ now: clock })
    sessionStoreOk = true
  } catch (error) {
    degrade('session-store-init', error)
  }

  try {
    audit = createAuditLog({ filePath: auditLogPath(), maxMB: auditMaxMB, now: clock })
  } catch (error) {
    audit = null
    degrade('audit-init', error)
  }

  /**
   * 全局开关：/leader on|off 显式改过就用运行期值，否则跟随实时配置。
   * UI 通过 PATCH /config 显式改 enabled 会清掉这层运行期覆盖（见 syncGlobalEnabledPatch）。
   */
  function globalEnabled() {
    return state.globalTouched ? state.globalEnabled : cfg().enabled
  }

  /** 当前全局开关是否被 /leader on|off 的运行期覆盖压住（HTTP /state 诊断字段）。 */
  function globalOverridden() {
    return state.globalTouched
  }

  function effectiveEnabled(sessionId) {
    const fallback = globalEnabled()
    if (sessionStoreOk && sessionId) {
      try {
        return sessionStore.get(sessionId, fallback)
      } catch (error) {
        degrade('session-state-read', error, { session: sessionId })
      }
    }
    return fallback
  }

  /**
   * self 模式是否生效（2026-12-14 扩展）：任何 OFF 会话 + selfMode 非 silent。
   * Boss 定的「关＝真关」：不只用户亲手关掉过的会话，出厂 OFF 的新会话同样进入
   * self 模式（注入一行自执行指令；enforce 下调用层软拒派活）。按钮 ON 才放行派活。
   */
  function selfModeActive(sessionId) {
    try {
      if (!selfModeEnabled(cfg().selfMode)) return false
      return !effectiveEnabled(sessionId)
    } catch {
      return false
    }
  }

  /**
   * 自动路径总闸（审计 F4）：生命周期记账、自动归档一律按父会话判 effectiveEnabled。
   * OFF 时这些自动路径直接静默退出——不写审计、不累计计数、不落盘、不归档。
   * 显式用户命令（/leader close、/leader reset 等）不经过此闸，保持原行为。
   */
  function autoPathEnabled(sessionId) {
    return effectiveEnabled(sessionId)
  }

  /** 是否有非空的 UI 配置补丁层（状态来源展示用）。 */
  function hasSessionOverride(sessionId) {
    if (!sessionStoreOk || !sessionId) return false
    try {
      return sessionStore.list().some((entry) => entry.sessionId === sessionId)
    } catch (error) {
      degrade('session-state-list', error, { session: sessionId })
      return false
    }
  }

  /** M22：该会话是否被显式写过关闭状态（会话存储里有条目且 enabled=false）。 */
  function sessionExplicitlyOff(sessionId) {
    if (!sessionStoreOk || !sessionId) return false
    try {
      return sessionStore.list().some((entry) => entry.sessionId === sessionId && entry.enabled === false)
    } catch (error) {
      degrade('session-state-list', error, { session: sessionId })
      return false
    }
  }

  /**
   * M23（2026-12-15）：status.source 的 config 层判定按「门控键是否被覆盖」——
   * 覆盖层只写非门控键（order / auditLogMaxMB / 归档窗口等）时不算 override
   * （README：source 指「开关被会话 / 全局覆盖」）。runtime-config 只给
   * overridden() 布尔、没有键级查询，这里直接读它的覆盖层文件判键交集；
   * 读不到 / 坏 JSON 一律按未覆盖处理（不猜）。
   */
  const GATING_CONFIG_KEYS = Object.freeze([
    'enabled',
    'routeGate',
    'routeModelCheck',
    'selfMode',
    'selfExecCheck',
    'selfExecReadRun',
    'dispatchCapMode',
  ])

  function configGatesOverridden() {
    try {
      const file = runtimeConfig.filePath
      if (typeof file !== 'string' || file.length === 0) return false
      const parsed = JSON.parse(readFileSync(file, 'utf8'))
      const layer = isPlainObject(parsed?.config) ? parsed.config : (isPlainObject(parsed) ? parsed : null)
      if (!layer) return false
      return GATING_CONFIG_KEYS.some((key) => Object.prototype.hasOwnProperty.call(layer, key))
    } catch {
      return false
    }
  }

  function statusOf(sessionId, isRoot) {
    if (isRoot === true && sessionId) rememberRootSessionId(sessionId)
    const enabled = effectiveEnabled(sessionId)
    const selfMode = selfModeActive(sessionId)
    const config = cfg()
    const source = hasSessionOverride(sessionId) || state.globalTouched || configGatesOverridden()
      ? 'override'
      : 'default'
    const text = isRoot === true
      ? (enabled ? protocolText() : (selfMode ? SELF_MODE_LINE : ''))
      : ''
    return {
      enabled,
      selfMode,
      source,
      lines: countLines(text),
      order: config.order,
      isRoot: isRoot === true,
      sessionScoped: Boolean(sessionId && sessionStoreOk),
      activeCount: activeCountForParent(sessionId || state.currentRootSessionId),
    }
  }

  /**
   * agentTeams 服务：优先用注入值（测试/宿主显式给），否则从 cordis 上下文实时取。
   * 不强依赖 inject —— 宿主没装 agent-team 插件时取到 null，探测自动退到工具可见性。
   */
  function teamService() {
    try {
      const injected = options.teamService
      if (injected && typeof injected.isEnabled === 'function') return injected
    } catch {
      // 读注入值失败按「没有服务」处理
    }
    // inject(['agentTeams']) 命中时缓存下来的实例优先（最可靠的一条路）。
    if (teamServiceRef) return teamServiceRef
    return resolveTeamService(options.ctx)
  }

  /** 缓存 inject(['agentTeams']) 拿到的实例；形状不对就当没有。 */
  function setTeamService(service) {
    teamServiceRef = service && typeof service.isEnabled === 'function' ? service : null
  }

  /**
   * 取根 agent：优先用 inject(['agents']) 缓存的实例，再 fallback ctx.get('agents', false)。
   * cordis 对未 inject 的服务属性 getter 会直接抛（可选链挡不住），所以全程 try/catch。
   */
  function rootAgentOf(sessionId) {
    try {
      const agents = agentsServiceRef
        ?? (options.ctx && typeof options.ctx.get === 'function' ? options.ctx.get('agents', false) : null)
      if (!agents || typeof agents.get !== 'function') return null
      return agents.get(sessionId) ?? null
    } catch {
      return null
    }
  }

  /** 缓存 inject(['agents']) 拿到的实例；形状不对就当没有。 */
  function setAgentsService(service) {
    agentsServiceRef = service && typeof service.get === 'function' ? service : null
  }

  /**
   * idle 提醒判定快照（0.5.1，替代已删除的 watchdog）：本会话活跃子代理数 +
   * 最近一次子代理结束时刻。completedRuns 是全进程的，按 parent 会话过滤取最大值。
   */
  function idleSnapshot(sessionId) {
    const key = sessionKeyOf(sessionId)
    const activeCount = activeCountForParent(sessionId)
    let lastEndAt = null
    for (const run of state.completedRuns.values()) {
      if (sessionKeyOf(run.parentSessionId) !== key) continue
      const endedAt = Number.isFinite(run.endedAt) ? run.endedAt : null
      if (endedAt !== null && (lastEndAt === null || endedAt > lastEndAt)) lastEndAt = endedAt
    }
    return { activeCount, lastEndAt }
  }

  /**
   * 拆解复盘（0.5.2，审计 3-1 修正口径）：最近已结束派活的时长/异常摘要。
   * 只算「本会话、真实结束、有时长」的行：persisted 毒行（跨进程重灌、无时长）与
   * session-disposed / parent-disposed 收账行剔除，口径与 abnormalEnds 一致
   * （只在真实 subagent/end 落账）；自动归档删行后的未归档台账如实标签。
   * @returns {{ count: number, avgMs: number, abnormal: number } | null}
   */
  function recentDispatchSummary(sessionId, limit = 10) {
    const key = sessionKeyOf(sessionId)
    const rows = []
    for (const run of state.runs.values()) {
      if (run.endedAt == null || !Number.isFinite(run.endedAt)) continue
      if (run.persisted === true) continue
      if (run.stopReason === 'session-disposed' || run.stopReason === 'parent-disposed') continue
      if (!Number.isFinite(run.durationMs)) continue
      if (sessionKeyOf(run.parentSessionId) !== key) continue
      rows.push(run)
    }
    rows.sort((a, b) => b.endedAt - a.endedAt)
    const recent = rows.slice(0, limit)
    if (recent.length === 0) return null
    const totalMs = recent.reduce((sum, run) => sum + (run.durationMs ?? 0), 0)
    const abnormal = recent.filter((run) => run.stopReason !== 'completed').length
    return { count: recent.length, avgMs: Math.round(totalMs / recent.length), abnormal }
  }

  /**
   * 官方「启用智能体团队协作」开关的只读探测（GET /session 的 teamMode 字段）。
   * 只读 isEnabled，绝不调用 setEnabled —— 本插件永不写官方开关。
   * @returns {boolean|null} true / false；服务、根 agent 或读值不可用时 null
   */
  function teamModeOf(sessionId) {
    try {
      const service = teamService()
      if (!service || typeof service.isEnabled !== 'function') return null
      const agent = rootAgentOf(sessionId)
      if (!agent) return null
      const value = service.isEnabled(agent)
      return typeof value === 'boolean' ? value : null
    } catch {
      return null
    }
  }

  /**
   * 团队模式判定（0.3.0）：优先读官方服务（teamModeOf → isEnabled），读不到（null）时
   * 回退到 team/mode 会话事件缓存。两者都没有 → null（未知，绝不猜成开或关）。
   * @returns {boolean|null}
   */
  function teamModeFor(sessionId) {
    const live = teamModeOf(sessionId)
    if (live !== null) return live
    if (typeof sessionId !== 'string' || sessionId.length === 0) return null
    const cached = state.teamModes.get(sessionId)
    return typeof cached === 'boolean' ? cached : null
  }

  /** 当前根会话 id（apply 期快照，供启动初始态对账用）。 */
  function rootSessionId() {
    return initialRootSessionId ?? state.currentRootSessionId ?? null
  }

  /**
   * 探测一次团队开关状态；teamNotice=off 时直接跳过（不探测、不注入）。
   * 一切异常收敛成 unknown（注入静态回退句），绝不抛进拼装链路。
   * @param {unknown} context systemPrompt 的 AssembleContext，或 pre-execute 的 exec。
   * @returns {{ state: string, source: string }}
   */
  function teamProbe(context) {
    try {
      if (cfg().teamNotice === 'off') return { state: 'skipped', source: 'config' }
      return probeTeamAvailability({ context, service: teamService() })
    } catch (error) {
      degrade('team-availability', error)
      return { state: 'unknown', source: 'error' }
    }
  }

  /**
   * 第三方团队工具不看官方开关（@nanmicoder/dsh-agent-teams 无条件注册），
   * 所以命中 agent_teams_* 且开关确认为关时记一条审计 —— 不 deny：工具本来就可见。
   * 每个「会话 × 工具」只记一次，避免刷日志。
   */
  function noteTeamToolUse(exec, tool, sessionId) {
    try {
      if (cfg().teamNotice === 'off' || !isTeamToolName(tool)) return
      if (!effectiveEnabled(sessionId)) return
      const probe = teamProbe(exec)
      if (probe.state !== 'off') return
      const key = sessionKeyOf(sessionId) + '\u0000' + tool
      if (state.teamNotes.has(key)) return
      state.teamNotes.add(key)
      if (state.teamNotes.size > MAX_TEAM_NOTES) {
        const oldest = state.teamNotes.values().next()
        if (!oldest.done) state.teamNotes.delete(oldest.value)
      }
      record({
        event: 'team-unavailable',
        tool,
        session: sessionId,
        state: probe.state,
        source: probe.source,
        denied: false,
      })
    } catch (error) {
      degrade('team-unavailable', error)
    }
  }

  /** 注入文本函数：异常一律返回空串，绝不让回合失败。 */
  function text(context) {
    try {
      if (isSubagentContext(context)) return ''
      if (!isRootSessionContext(context)) return ''
      const sessionId = getSessionId(context)
      rememberRootSessionId(sessionId)
      if (!effectiveEnabled(sessionId)) {
        // 显式关闭（按钮 / /leader off 写过会话状态）→ self 模式：注入一行反指令，
        // 收回派活惯性。新装 / 从未开关过的会话仍是出厂静默（零注入）。
        return selfModeActive(sessionId) ? SELF_MODE_LINE : ''
      }
      const base = protocolText()
      // 团队开关提醒：宿主开关关着就追加 1 行提示；开着时逐字不变（teamNotice=off 等于升级前）。
      const withTeam = appendTeamNotice(base, teamProbe(context), cfg())
      // Never idle 回合信号（0.5.1，替代已删除的 watchdog）：本会话刚收工且确有派活
      // 刚结束 → 合同尾部一行提醒；状态不满足自动消失，无 timer、无消息注入。
      return appendIdleNotice(withTeam, idleSnapshot(sessionId), { now: clock() })
    } catch {
      return ''
    }
  }

  function setGlobal(enabled) {
    state.globalEnabled = enabled === true
    state.globalTouched = true
  }

  /**
   * 会话级写优先；写失败显式上报（M9，2026-12-15）：不再静默回落全局 override——
   * 那会把单会话的开关意图放大成全局，波及其它会话。只有「根本没有会话级通道」
   * （缺 session id / 会话状态存储初始化失败）才退回全局运行期开关。
   */
  function applyEnabled(enabled, sessionId) {
    if (sessionId && sessionStoreOk) {
      try {
        if (sessionStore.set(sessionId, enabled)) return { scoped: true }
        // set 明确返回 false：写入未落盘（危险键被拒 / 重试后仍失败）。取存储层的
        // 失败明信号（lastError，M9 约定接口）如实上报，不静默回落全局。
        const storeError = typeof sessionStore.lastError === 'function' ? sessionStore.lastError() : null
        const detail = storeError && typeof storeError.message === 'string' && storeError.message.length > 0
          ? storeError.message
          : '该 session id 被存储层拒绝'
        return { scoped: false, error: '会话状态写入失败：' + detail }
      } catch (error) {
        degrade('session-state-write', error, { session: sessionId })
        return { scoped: false, error: '会话状态写入失败：' + renderError(error) }
      }
    }
    setGlobal(enabled)
    return { scoped: false }
  }

  function success(textValue) {
    return { kind: 'success', text: textValue }
  }

  function failure(textValue) {
    return { kind: 'error', text: textValue }
  }

  function renderStatus(sessionId, isRoot) {
    const json = statusOf(sessionId, isRoot)
    return [
      'Leader 合同状态',
      '  开关：' + (json.enabled ? '开' : '关') + '（来源：' + json.source + '）',
      // M22（2026-12-15）：文案按来源分档——任何 OFF 会话都进 self 模式（0.5.9
      // 「OFF＝真关」），但只有显式写过关闭状态的才叫「显式关闭」；config/出厂
      // OFF 的会话是「未启用」。JSON 行不变，只修人读文案。
      '  Self 模式：' + (json.selfMode
        ? (sessionExplicitlyOff(sessionId) ? '显式关闭（自执行模式生效）' : '未启用（自执行模式生效）')
        : '关'),
      '  会话：' + (json.isRoot ? '根会话' : '非根会话（不注入）')
        + '；sessionScoped=' + json.sessionScoped,
      '  注入文本：' + json.lines + ' 行；order=' + json.order,
      '  活跃子代理：' + json.activeCount,
      '  Never idle：' + (idleNoticeState(idleSnapshot(sessionId), { now: clock() }).idle
        ? '提醒中（宽限窗内刚收工）' : '静默'),
      '  异常结束：' + state.abnormalEnds,
      '  最近派活：' + (() => {
        const summary = recentDispatchSummary(sessionId)
        if (summary === null) return '暂无已结束派活记录'
        const minutes = Math.round((summary.avgMs / 60_000) * 10) / 10
        return '最近 ' + summary.count + ' 次已结束派活平均 ' + minutes + ' 分钟、异常 '
          + summary.abnormal + ' 次（未归档台账）'
      })(),
      JSON.stringify(json),
    ].join('\n')
  }

  /** <agent> 支持 runId 或子代理 session id；两者都认不出时按 session id 原样尝试。 */
  function resolveAgentTarget(target) {
    const needle = String(target ?? '').trim()
    if (!needle) return ''
    const runs = [...state.runs.values()]
    for (let index = runs.length - 1; index >= 0; index -= 1) {
      const run = runs[index]
      if (run.id === needle || run.runId === needle) return run.id ?? needle
    }
    return needle
  }

  /** 归档失败分类（F2）：活跃被拒、未知会话、其他失败分开写文案。 */
  function classifyArchiveError(error) {
    const name = error instanceof Error ? error.name : ''
    if (name === 'WorkspaceActiveSessionError') {
      return {
        kind: 'active',
        message: '子代理会话仍在运行，宿主拒绝归档（stopActivity 未生效）；请等它结束或先停止后再试：'
          + renderError(error),
      }
    }
    if (name === 'WorkspaceUnknownSessionError') {
      return {
        kind: 'unknown',
        message: '宿主不认识该 session id（可能已删除或不属于当前工作区）：' + renderError(error),
      }
    }
    return { kind: 'error', message: '归档失败：' + renderError(error) }
  }

  /** F2：撤销某个 childId 已挂的自动归档 timer（手动 close / 重新 start / 归档成功时调用）。 */
  function clearArchiveTimer(childId) {
    const timer = state.archiveTimers.get(childId)
    if (timer === undefined) return false
    state.archiveTimers.delete(childId)
    state.timers.delete(timer)
    try {
      clearTimeout(timer)
    } catch {
      // timer 已触发或被宿主清掉：忽略
    }
    return true
  }

  /** F2：已归档集合带容量上限；只用于去重，长进程里淘汰最早记录避免无界增长。 */
  function markArchived(childId) {
    state.archivedChildren.add(childId)
    while (state.archivedChildren.size > MAX_ARCHIVED_CHILDREN) {
      const oldest = state.archivedChildren.values().next().value
      state.archivedChildren.delete(oldest)
    }
  }

  /** F2：移除该 child 的台账行（含 persisted 行）；归档后 close --idle 与下次启动扫描不再枚举到。 */
  function dropRunsByChildId(childId) {
    let removed = 0
    for (const [key, run] of [...state.runs]) {
      if (run.id === childId) {
        state.runs.delete(key)
        removed += 1
      }
    }
    return removed
  }

  async function archiveChild(childId, trigger, options = {}) {
    if (typeof childId !== 'string' || childId.length === 0) {
      degrade('archive', new Error('缺少子代理 session id'), { trigger: trigger ?? null })
      return { ok: false, reason: '缺少子代理 session id' }
    }
    // F2：同一 childId 只归档一次。自动 timer / 手动 close / 启动扫描任一先到后，
    // 其余路径命中 archivedChildren 即跳过：不再打宿主、不再虚增 archivedCount。
    if (state.archivedChildren.has(childId)) {
      clearArchiveTimer(childId)
      if (dropRunsByChildId(childId) > 0) persistRuns()
      return { ok: true, deduped: true }
    }
    // F2：同一 childId 的并发归档（auto timer 与 close --idle 撞车）复用同一次宿主调用。
    const inFlight = state.archiveInFlight.get(childId)
    if (inFlight !== undefined) {
      const previous = await inFlight
      return previous.ok
        ? { ok: true, deduped: true }
        : { ok: false, kind: previous.kind, reason: previous.reason }
    }
    const job = runArchiveAttempt(childId, trigger, options)
    state.archiveInFlight.set(childId, job)
    try {
      return await job
    } finally {
      state.archiveInFlight.delete(childId)
    }
  }

  /**
   * E6：归档调用前快照该 childId 的台账代。完成时只能清理「调用前已存在、且代未变」的行；
   * 期间同一 childId 新 run 开工（新代）的记录绝不能被旧 promise 顺手删掉。
   */
  function snapshotChildRuns(childId) {
    const rows = []
    for (const [key, run] of state.runs) {
      if (run.id !== childId) continue
      rows.push({ key, generation: run.generation ?? null })
    }
    return rows
  }

  /**
   * E6：按代裁剪台账。removed = 本次真正清掉的旧代行；kept = 调用期间新出现的行（新 run 或代已变）。
   * kept > 0 时调用方不得 markArchived / 清新 timer，也不得声称归档是原子的：本次只处理旧代会话。
   */
  function pruneArchivedRuns(childId, snapshot) {
    const expected = new Map(snapshot.map((row) => [row.key, row.generation]))
    let removed = 0
    let kept = 0
    for (const [key, run] of [...state.runs]) {
      if (run.id !== childId) continue
      if (!expected.has(key) || expected.get(key) !== (run.generation ?? null)) {
        kept += 1
        continue
      }
      state.runs.delete(key)
      removed += 1
    }
    return { removed, kept }
  }

  /** archiveChild 的单次宿主归档尝试：调用方已保证 archivedSet / in-flight 去重。 */
  async function runArchiveAttempt(childId, trigger, options = {}) {
    const service = state.workspaceRegistry
    if (!service || typeof service.archiveSession !== 'function') {
      degrade('archive-unavailable', new Error('workspaceRegistry.archiveSession 不可用'), {
        childId,
        trigger: trigger ?? null,
      })
      return { ok: false, reason: 'workspaceRegistry 不可用（服务缺失，已跳过归档）' }
    }
    // E6：自动 timer / 启动扫描只归档已结束的旧代，运行中的交给宿主拒绝并跳过；
    // 手动 /leader close 仍走 stopActivity=true（宿主先停再归档）。
    const stopActivity = options.stopActivity !== false
    const snapshot = snapshotChildRuns(childId)
    try {
      await service.archiveSession(childId, { stopActivity })
      state.archivedCount += 1
      // E6：先按代裁剪，再决定是否 markArchived：期间同 id 已有新 run 时保留它的跟踪与归档资格。
      const pruned = pruneArchivedRuns(childId, snapshot)
      if (pruned.kept === 0) {
        markArchived(childId)
        clearArchiveTimer(childId)
      }
      // F2：归档成功即清台账并落盘，避免下次进程启动扫描把同一 child 再归档一次。
      if (pruned.removed > 0) persistRuns()
      record({
        event: 'archive',
        childId,
        trigger: trigger ?? 'manual',
        stopActivity,
        superseded: pruned.kept > 0,
      })
      return { ok: true, superseded: pruned.kept > 0 }
    } catch (error) {
      const failure = classifyArchiveError(error)
      degrade('archive', error, {
        childId,
        trigger: trigger ?? null,
        kind: failure.kind,
        stopActivity,
      })
      return { ok: false, kind: failure.kind, reason: failure.message }
    }
  }

  function scheduleArchive(childId, runId, generation) {
    const config = cfg()
    if (!config.archiveOnComplete) return
    // 自动归档总闸（审计 F4）：父会话 OFF 时不挂 timer；显式 /leader close 不走这里。
    if (!autoPathEnabled(state.runs.get(runId)?.parentSessionId)) return
    if (state.archivedChildren.has(childId)) return
    // F2：同一 childId 只留一个待执行 timer；重复 end 不会重置窗口。
    clearArchiveTimer(childId)
    const minutes = Number(config.reuseWindowMinutes)
    const rawDelay = Number.isFinite(minutes) && minutes > 0 ? minutes * 60_000 : 0
    const delay = Math.min(MAX_TIMER_MS, Math.max(0, Math.round(rawDelay)))
    const timer = setTimeout(() => {
      state.timers.delete(timer)
      // clearTimeout 可能赶不上已排入队列的回调；只有当前 timer 仍属此 child 才可继续。
      if (state.archiveTimers.get(childId) !== timer) return
      state.archiveTimers.delete(childId)
      const run = state.runs.get(runId)
      // timer 只能归档它捕获的同一代、已结束的 run，不能影响 childId 的新一轮。
      if (state.disposed || state.archivedChildren.has(childId)) return
      if (!run || run.generation !== generation || run.id !== childId || run.endedAt == null) return
      // 到点时再判一次：挂 timer 后开关可能被关掉，OFF 不再归档。
      if (!autoPathEnabled(run.parentSessionId)) return
      // E6：自动归档不要求宿主停活动；运行中的新代由宿主拒绝，绝不删新记录。
      void archiveChild(childId, 'auto', { stopActivity: false })
        .catch((error) => degrade('archive-auto', error, { childId, runId }))
    }, delay)
    if (typeof timer.unref === 'function') timer.unref()
    state.timers.add(timer)
    state.archiveTimers.set(childId, timer)
  }

  /** 跟踪台账落盘路径（插件加载时扫描空闲子代理用）。 */
  function runsFilePath() {
    return join(dshHome(), 'dsh-leader', 'runs.json')
  }

  /**
   * best-effort 落盘：只写带 session id 的记录；失败只 degraded，不抛。
   * M18（2026-12-15）：写前合并既有台账（按 id / runId union，内存版本优先）——
   * 多挂载 / 多实例下不再 last-writer-wins 吞掉他实例落盘的行；temp+rename
   * 原子替换保持不变。
   */
  function persistRuns() {
    try {
      const rows = []
      for (const run of state.runs.values()) {
        const id = asString(run.id)
        if (!id) continue
        const lastActiveAt = Number.isFinite(run.endedAt) ? run.endedAt : run.startedAt
        rows.push({
          id,
          runId: run.runId ?? null,
          parentSessionId: run.parentSessionId ?? null,
          lastActiveAt: Number.isFinite(lastActiveAt) ? lastActiveAt : clock(),
        })
        // M18：本实例写出的行记为已见——他轮文件里的同名行不再并入；行被归档 /
        // 清理移出内存后，文件行也随之消失（「归档清行」契约保持）。
        state.persistedSeenIds.add(id)
        if (typeof run.runId === 'string' && run.runId.length > 0) {
          state.persistedSeenRunIds.add(run.runId)
        }
      }
      // 他实例（或上一进程）落盘、本实例从未见过（loadPersistedRuns 之后新出现的）
      // 行原样并入；命中已见 id / runId 的行一律以内存为准，避免旧数据盖新账。
      try {
        const parsed = JSON.parse(readFileSync(runsFilePath(), 'utf8'))
        const existing = Array.isArray(parsed?.runs) ? parsed.runs : []
        for (const row of existing) {
          if (!isPlainObject(row)) continue
          const id = asString(row.id)
          const runId = asString(row.runId)
          if (!id && !runId) continue
          if (id && state.persistedSeenIds.has(id)) continue
          if (runId && state.persistedSeenRunIds.has(runId)) continue
          rows.push({
            id: id || null,
            runId: runId || null,
            parentSessionId: asString(row.parentSessionId) || null,
            lastActiveAt: Number.isFinite(row.lastActiveAt) ? row.lastActiveAt : null,
          })
          if (id) state.persistedSeenIds.add(id)
          if (runId) state.persistedSeenRunIds.add(runId)
        }
      } catch {
        // 无台账 / 坏 JSON：按纯内存内容写
      }
      const file = runsFilePath()
      mkdirSync(dirname(file), { recursive: true })
      const tmp = file + '.' + process.pid + '.tmp'
      writeFileSync(tmp, JSON.stringify({ version: 1, runs: rows }) + '\n', 'utf8')
      renameSync(tmp, file)
    } catch (error) {
      degrade('runs-persist', error)
    }
  }

  /** 读取上次落盘台账（坏 JSON / 坏形状当空）；缺 id 的记录也保留，供扫描时记 degraded。 */
  function loadPersistedRuns() {
    try {
      const parsed = JSON.parse(readFileSync(runsFilePath(), 'utf8'))
      const rows = Array.isArray(parsed?.runs) ? parsed.runs : []
      for (let index = 0; index < rows.length; index += 1) {
        const row = rows[index]
        if (!isPlainObject(row)) continue
        const id = asString(row.id)
        const lastActiveAt = Number.isFinite(row.lastActiveAt) ? row.lastActiveAt : null
        // M18：本轮读到的行记为已见，persistRuns 不再重复并入。
        if (id) state.persistedSeenIds.add(id)
        if (asString(row.runId)) state.persistedSeenRunIds.add(asString(row.runId))
        const key = 'persisted:' + (id ?? 'unknown:' + index)
        if (state.runs.has(key)) continue
        state.runs.set(key, {
          runId: key,
          id,
          parentSessionId: asString(row.parentSessionId),
          provider: null,
          startedAt: lastActiveAt ?? clock(),
          endedAt: lastActiveAt ?? clock(),
          stopReason: 'persisted',
          durationMs: null,
          persisted: true,
        })
      }
    } catch {
      // 无台账 / 坏 JSON：按首次启动处理
    }
  }

  /**
   * 归档空闲子代理（窗口 = reuseWindowMinutes）。
   * - 只处理已结束（endedAt 非空）且最后活跃时间超过窗口的记录；运行中的不碰。
   * - 解析不到 session id 记 degraded 跳过，绝不猜。
   * - options.persistedOnly：启动扫描只处理上次进程落盘的条目，避免和本次进程的自动归档重复。
   * @returns {Promise<{ archived: number, failed: number, unresolved: number }>}
   */
  async function archiveIdle(trigger, options = {}) {
    const persistedOnly = options.persistedOnly === true
    // E6：启动扫描不向宿主请求停止活动；手动 close --idle 仍按原样 stopActivity=true。
    const stopActivity = options.stopActivity !== false
    const result = { archived: 0, failed: 0, unresolved: 0 }
    // 自动路径总闸（审计 F4）：startup 扫描要求开关 ON 且 archiveOnComplete !== false；
    // 显式命令（/leader close --idle）照旧不受控。
    const automatic = options.automatic === true || trigger === 'startup'
    if (automatic) {
      const gateConfig = cfg()
      if (gateConfig.archiveOnComplete === false || !globalEnabled()) return result
    }
    try {
      const config = cfg()
      const minutes = Number(config.reuseWindowMinutes)
      const windowMs = Number.isFinite(minutes) && minutes > 0 ? minutes * 60_000 : 0
      const now = clock()
      const targets = []
      for (const run of [...state.runs.values()]) {
        if (persistedOnly && run.persisted !== true) continue
        // F2：已归档集合优先，命中即跳过（自动 timer / 手动 close 已处理过）。
        if (asString(run.id) && state.archivedChildren.has(run.id)) continue
        // 自动路径按父会话再判一次：全局 ON、该会话自己 OFF 的子代理也不自动归档。
        if (automatic && !autoPathEnabled(run.parentSessionId)) continue
        if (run.endedAt === null || !Number.isFinite(run.endedAt)) continue
        if (now - run.endedAt < windowMs) continue
        if (!asString(run.id)) {
          result.unresolved += 1
          degrade('archive-idle-unresolved', new Error('缺少可解析的子代理 session id，已跳过归档'), {
            trigger: trigger ?? 'idle',
            runId: run.runId ?? null,
          })
          continue
        }
        targets.push({ id: run.id })
      }
      for (const target of targets) {
        const archived = await archiveChild(target.id, trigger ?? 'idle', { stopActivity })
        if (!archived.ok) {
          result.failed += 1
          continue
        }
        // F2：并发路径（如自动 timer 先到）返回 deduped 时不算新归档，避免「已归档 N 个」虚高。
        if (archived.deduped !== true) result.archived += 1
      }
      persistRuns()
    } catch (error) {
      degrade('archive-idle', error, { trigger: trigger ?? 'idle' })
    }
    return result
  }

  function rememberCompletedRun(run) {
    const runId = asString(run?.runId)
    if (!runId) return
    state.completedRuns.delete(runId)
    state.completedRuns.set(runId, {
      runId,
      id: run.id,
      parentSessionId: run.parentSessionId,
      endedAt: run.endedAt,
    })
    while (state.completedRuns.size > MAX_ARCHIVED_CHILDREN) {
      const oldest = state.completedRuns.keys().next().value
      state.completedRuns.delete(oldest)
    }
  }

  function findRunForEnd(info) {
    const runId = asString(info.runId)
    if (runId) {
      const run = state.runs.get(runId)
      const completed = state.completedRuns.get(runId)
      const known = run ?? completed
      if (!known) return { run: null, reason: 'untracked' }
      const eventChildId = asString(info.id)
      const eventParentId = asString(info.parentSessionId)
      if ((eventChildId && eventChildId !== known.id)
        || (eventParentId && eventParentId !== known.parentSessionId)) {
        return { run: null, reason: 'identity-mismatch' }
      }
      if (!run || run.endedAt != null) return { run: null, reason: 'duplicate' }
      return { run, reason: null }
    }

    // 缺 runId 时只在 childId + 可用 parentSessionId 能唯一指向单次 run 时接受。
    const childId = asString(info.id)
    if (!childId) return { run: null, reason: 'untracked' }
    const parentId = asString(info.parentSessionId)
    const candidates = new Map()
    for (const run of state.runs.values()) {
      if (run.id === childId && (!parentId || run.parentSessionId === parentId)) candidates.set(run.runId, run)
    }
    for (const run of state.completedRuns.values()) {
      if (run.id === childId && (!parentId || run.parentSessionId === parentId) && !candidates.has(run.runId)) {
        candidates.set(run.runId, run)
      }
    }
    if (candidates.size !== 1) {
      if (candidates.size > 1) return { run: null, reason: 'ambiguous' }
      return { run: null, reason: 'untracked' }
    }
    const run = candidates.values().next().value
    if (run.endedAt != null || state.completedRuns.has(run.runId)) return { run: null, reason: 'duplicate' }
    return { run, reason: null }
  }

  /**
   * 官方静态 tool-subagent 配置里的默认档位（只读）：用于区分「官方静态默认」
   * 与「调用方显式传入的 reasoning_effort」。读不到返回 ''（不猜）。
   */
  function staticSubagentEffort(providerName) {
    if (typeof options.staticSubagentEffort === 'function') {
      try { return options.staticSubagentEffort(providerName) ?? '' } catch { return '' }
    }
    try {
      const editor = typeof options.ctx?.get === 'function' ? options.ctx.get('configEditor', false) : null
      return findStaticSubagentEffort(editor, providerName)
    } catch {
      return ''
    }
  }

  /** 官方子智能体设置：保存的默认子模型（未保存时 null = 继承父代理）与是否允许调用方选模型。 */
  function officialSubagentSettings() {
    const empty = { defaultRoute: null, modelSelectionEnabled: false }
    try {
      const injected = options.modelSelectionService
      const service = injected ?? (typeof options.ctx?.get === 'function'
        ? options.ctx.get('subagentModelSelection', false)
        : null)
      if (!service) return empty
      let defaultRoute = null
      if (typeof service.defaultRoute === 'function') {
        const route = service.defaultRoute()
        if (isPlainObject(route)) {
          const provider = asString(route.provider)
          const model = asString(route.model)
          if (provider !== '' && model !== '') defaultRoute = { provider, model }
        }
      }
      let modelSelectionEnabled = false
      try {
        if (typeof service.allowedRoutes === 'function' && Array.isArray(service.allowedRoutes())) {
          modelSelectionEnabled = true
        }
      } catch {
        // allowedRoutes() 抛错时不据此认定启用，下面继续读 config.enabled
      }
      if (!modelSelectionEnabled) {
        try {
          let value = service.config && service.config.enabled
          if (value && typeof value.get === 'function') value = value.get()
          modelSelectionEnabled = value === true
        } catch {
          // 读不到按关闭处理
        }
      }
      return { defaultRoute, modelSelectionEnabled }
    } catch {
      return empty
    }
  }

  /**
   * 子智能体默认模型/思考等级：在 subagent/start 的同一次同步派发里，用宿主
   * Agent 的公开 `model.current()` / `model.select()` 修改刚建好的子代理选择。
   * spawn 沿用官方已选路由，只调档位；fork 在官方保存了默认子模型时也切到该模型
   * （否则继承父代理），并应用本页档位。只读官方配置 + 官方 Agent API，不写官方文件。
   */
  function applySubagentEffort(info) {
    try {
      const rawConfigured = cfg().subagentReasoningEffort
      const configured = typeof rawConfigured === 'string' ? rawConfigured : ''
      if (!isPlainObject(info) || info.local !== true || (info.provider !== 'spawn' && info.provider !== 'fork')) return
      const official = officialSubagentSettings()
      // 配置为空时 spawn 仍可能需要在续聊/重启子代理时校正官方默认模型（模型选择关闭时）。
      if (configured === '' && official.defaultRoute === null) {
        const nothingToDo = info.provider === 'fork'
          || (info.provider === 'spawn' && official.modelSelectionEnabled === true)
        if (nothingToDo) return
      }
      const child = rootAgentOf(asString(info.id))
      const model = child && child.model
      if (!model || typeof model.current !== 'function' || typeof model.select !== 'function') {
        record({ event: 'subagent-effort', runId: asString(info.runId), id: asString(info.id), action: 'skipped', reason: 'host-api-unavailable' })
        return
      }
      const current = model.current()
      if (!current || typeof current !== 'object') return
      const plan = planSubagentEffort({
        configured,
        provider: info.provider,
        local: info.local,
        current,
        staticEffort: staticSubagentEffort(info.provider),
        defaultRoute: official.defaultRoute,
        preserveExplicit: info.provider === 'spawn' && official.modelSelectionEnabled === true,
        declaredFor: (provider, model) => {
          const declared = effortCatalog.lookup(provider, model)
          return declared && Array.isArray(declared.efforts) ? declared.efforts : []
        },
      })
      if (plan.action !== 'apply') {
        if (plan.reason === 'not-configured') return
        if (configured === '' && plan.reason === 'already-set') return
        record({
          event: 'subagent-effort',
          runId: asString(info.runId),
          id: asString(info.id),
          action: 'skipped',
          reason: plan.reason,
          provider: current.provider,
          model: current.model,
          desired: configured,
        })
        if (plan.reason === 'undeclared') {
          try { Promise.resolve(effortCatalog.refresh(false)).catch(() => {}) } catch { /* 下一轮再读 */ }
        }
        return
      }
      model.select(plan.selection)
      record({
        event: 'subagent-effort',
        runId: asString(info.runId),
        id: asString(info.id),
        action: 'applied',
        provider: plan.selection.provider,
        model: plan.selection.model,
        effort: typeof plan.selection.reasoningEffort === 'string' ? plan.selection.reasoningEffort : '',
        ...(plan.effortReason === undefined ? {} : { effortReason: plan.effortReason }),
      })
    } catch (error) {
      degrade('subagent-effort', error)
    }
  }

  function onSubagentStart(info) {
    try {
      if (!isPlainObject(info)) return
      applySubagentEffort(info)
      const childSessionId = asString(info.id)
      const parentSessionId = asString(info.parentSessionId)
      let runId = asString(info.runId)
      if (runId) {
        const existing = state.runs.get(runId) ?? state.completedRuns.get(runId)
        if (existing) {
          const duplicate = existing.id === childSessionId && existing.parentSessionId === parentSessionId
          // OFF 期重复 start：豁免已在前一次 start 记过（M12 台账照记），不重复记、
          // 不写审计行，直接退出。
          if (!autoPathEnabled(parentSessionId)) return
          record({
            event: 'subagent-start',
            runId,
            id: childSessionId,
            parentSessionId,
            provider: asString(info.provider),
            ignored: true,
            deduped: duplicate,
            reason: duplicate ? 'duplicate-start' : 'run-id-conflict',
          })
          return
        }
      }
      let generation
      if (runId) {
        generation = ++state.runGeneration
      } else {
        do {
          generation = ++state.runGeneration
          runId = 'anonymous-' + generation
        } while (state.runs.has(runId) || state.completedRuns.has(runId))
      }
      const dispatchKey = 'subagent-run:' + generation
      // 同一个 session id 再次开工：撤销旧 timer，清除已归档标记与 persisted 记录。
      if (childSessionId) {
        clearArchiveTimer(childSessionId)
        state.archivedChildren.delete(childSessionId)
        for (const [key, run] of [...state.runs]) {
          if (run.persisted && run.id === childSessionId) state.runs.delete(key)
        }
      }
      // M12（2026-12-15）：生命周期记账（派活豁免 + run 台账 + 活跃计数 + 落盘）
      // 移出 enabled 总闸——任何状态照记（台账真实性；OFF 期 start 记下的豁免在
      // 重 ON 后仍有效，end 侧才能按 run token 闭环解除）。总闸收窄后只管审计行
      // 与自动归档，注入与派活软拒在 preExecute 侧。
      // 只有真实 start 建立派活豁免；按 run 独立 token 避免相同 childId 串到其他 parent/run。
      try {
        selfExec.beginDispatch(parentSessionId, { id: dispatchKey, runId })
      } catch (error) {
        degrade('self-exec-subagent-start', error)
      }
      const run = {
        runId,
        generation,
        dispatchKey,
        id: childSessionId,
        parentSessionId,
        provider: asString(info.provider),
        startedAt: clock(),
        endedAt: null,
        stopReason: null,
        durationMs: null,
      }
      state.runs.set(runId, run)
      // B1：本次派活登记过的 owner 绑定到该 run，结束时按 owner 释放。
      bindScopeClaim(run)
      state.activeCount += 1
      changeParentActiveCount(parentSessionId, 1)
      persistRuns()
      // F4 总闸（收窄后）：OFF 期到此为止——不写审计行；显式命令不受影响。
      if (!autoPathEnabled(parentSessionId)) return
      record({
        event: 'subagent-start',
        runId,
        id: childSessionId,
        parentSessionId,
        provider: run.provider,
      })
    } catch (error) {
      degrade('subagent-start', error)
    }
  }

  function onSubagentEnd(info) {
    try {
      if (!isPlainObject(info)) return
      const resolution = findRunForEnd(info)
      const stopReason = asString(info.stopReason) ?? 'unknown'
      const run = resolution.run
      // B1：结束（含 abnormal / 被中断）即释放本次派活登记的 owner；幂等、不动别的 owner。
      if (run) releaseScopeClaim(run)
      // 自动路径总闸（审计 F4，M12 2026-12-15 收窄）：OFF 不写审计、不挂自动归档
      // timer；run 台账与豁免解除照收——releaseDisabledRun 内含 endDispatch 与
      // 活跃计数回落，OFF 期 start 落盘的行在 end 后同样照落盘（台账真实性）。
      if (!autoPathEnabled(run?.parentSessionId ?? asString(info.parentSessionId))) {
        if (run) {
          releaseDisabledRun(run, stopReason)
          persistRuns()
        }
        return
      }
      if (!run) {
        record({
          event: 'subagent-end',
          runId: asString(info.runId),
          id: asString(info.id),
          parentSessionId: asString(info.parentSessionId),
          stopReason,
          durationMs: null,
          abnormal: false,
          archived: false,
          ignored: true,
          deduped: resolution.reason === 'duplicate',
          reason: resolution.reason,
        })
        return
      }

      const runId = run.runId
      const childId = run.id
      const parentSessionId = run.parentSessionId
      const endedAt = clock()
      const durationMs = Math.max(0, endedAt - run.startedAt)
      const abnormal = stopReason !== 'completed'
      state.activeCount = Math.max(0, state.activeCount - 1)
      changeParentActiveCount(parentSessionId, -1)
      if (abnormal) state.abnormalEnds += 1
      // D1：只统计真实结束（无法归属的 end 在上面提前 return，重复 end 走 ignored 分支）。
      state.subagentEnds += 1
      if (Number.isFinite(durationMs)) state.subagentMsTotal += durationMs
      // endDispatch 使用 start 时保存的 run token，parent/child 身份由该 run 单独绑定。
      try {
        selfExec.endDispatch({ id: run.dispatchKey ?? runId, runId })
      } catch (error) {
        degrade('self-exec-subagent-end', error)
      }
      run.endedAt = endedAt
      run.stopReason = stopReason
      run.durationMs = durationMs
      rememberCompletedRun(run)
      record({
        event: 'subagent-end',
        runId,
        id: childId,
        parentSessionId,
        stopReason,
        durationMs,
        abnormal,
        archived: false,
      })
      if (childId) {
        // 0.3.0 团队模型：teammate 就是可继续的 subagent 条目（team/member 不再产生新事件），
        // 团队模式下 subagent 结束即退役。archiveOnComplete 的 timer 仍照常挂：归档成功时
        // 它会被清掉（即便到点也命中已归档集合空转），归档失败时正好充当复用窗口后的一次重试。
        archiveTeamRetire(childId, parentSessionId)
        scheduleArchive(childId, runId, run.generation)
      }
      persistRuns()
    } catch (error) {
      degrade('subagent-end', error)
    }
  }

  /**
   * 0.3.0 团队退员（teammate = subagent）：父根会话处于团队模式时，subagent 结束即退役。
   * 只在 teamArchiveOnRetire 打开时动作；尽力而为，任何异常只 degrade，
   * 绝不抛进生命周期回调，也不改变 subagent/end 的记账。
   * @returns {boolean} 是否已按团队退役路径发起归档
   */
  function archiveTeamRetire(childId, parentSessionId) {
    try {
      if (!cfg().teamArchiveOnRetire) return false
      if (!childId || !parentSessionId) return false
      if (teamModeFor(parentSessionId) !== true) return false
      record({
        event: 'team-retire',
        tool: null,
        name: null,
        target: childId,
        resolved: true,
        source: 'subagent-end',
      })
      // 子代理已经结束：绝不向宿主请求停止活动（与自动归档同一口径）。
      void archiveChild(childId, 'team-retire', { stopActivity: false })
        .catch((error) => degrade('team-retire-archive', error, { target: childId }))
      return true
    } catch (error) {
      degrade('team-retire', error, { target: childId ?? null })
      return false
    }
  }

  /**
   * OFF 期间到达的 end：只给开关切换前已开始的 run 清账（计数 / 豁免 token），
   * 不写审计、不落盘、不挂自动归档——总闸语义下这些都属于自动路径。
   */
  function releaseDisabledRun(run, stopReason) {
    try {
      state.activeCount = Math.max(0, state.activeCount - 1)
      changeParentActiveCount(run.parentSessionId, -1)
      run.endedAt = clock()
      run.stopReason = stopReason
      run.durationMs = Math.max(0, run.endedAt - run.startedAt)
      rememberCompletedRun(run)
      try {
        selfExec.endDispatch({ id: run.dispatchKey ?? run.runId, runId: run.runId })
      } catch (error) {
        degrade('self-exec-subagent-end', error)
      }
    } catch (error) {
      degrade('subagent-end-disabled', error)
    }
  }

  /**
   * m1：会话销毁时收回计数。该会话派出去且仍未结束的 run、以及该会话自身作为子代理
   * 且仍未结束的 run 都算悬挂——逐条减 activeCount 与 parent 分账，并标记结束，
   * 之后迟到的 subagent/end 只会被判为重复，不会二次扣减。
   */
  function releaseRunsForSession(sessionId) {
    const endedAt = clock()
    for (const run of [...state.runs.values()]) {
      if (run.endedAt != null) continue
      const ownsRun = run.parentSessionId === sessionId
      const isRun = run.id === sessionId
      if (!ownsRun && !isRun) continue
      state.activeCount = Math.max(0, state.activeCount - 1)
      changeParentActiveCount(run.parentSessionId, -1)
      run.endedAt = endedAt
      run.stopReason = ownsRun ? 'session-disposed' : 'parent-disposed'
      run.durationMs = Math.max(0, endedAt - run.startedAt)
      releaseScopeClaim(run)
      rememberCompletedRun(run)
      try {
        selfExec.endDispatch({ id: run.dispatchKey ?? run.runId, runId: run.runId })
      } catch (error) {
        degrade('self-exec-subagent-end', error)
      }
    }
  }

  /** 会话关闭时机（PLAN §4.6）：归档该会话已跟踪的直接子代理，不归档会话自身（避免误隐藏主会话）。 */
  function onSessionDisposed(session) {
    try {
      const sessionId = asString(session?.id) ?? asString(session?.header?.id)
      if (!sessionId) return
      // 团队模式缓存属于该会话：销毁即清，避免长进程里残留旧开关值。
      state.teamModes.delete(sessionId)
      // B1：切片登记是纯内存态，会话销毁即清空（不受自动路径总闸影响，避免登记泄漏）。
      try {
        registry.clearSession(sessionId)
        forgetScopeClaims(sessionId)
      } catch (error) {
        degrade('session-scope-clear', error, { session: sessionId })
      }
      // m1：销毁即清账——该会话尚未等到 subagent/end 的 run 逐条收回，
      // 否则 activeCount / activeCountsByParent 永久悬挂（实机 start 658 vs end 639）。
      releaseRunsForSession(sessionId)
      // 自动路径总闸（审计 F4）：OFF 时不写审计、不归档被关闭会话的子代理。
      if (!autoPathEnabled(sessionId)) return
      record({ event: 'session-disposed', session: sessionId })
      const childIds = []
      for (const run of state.runs.values()) {
        if (run.id && run.parentSessionId === sessionId) childIds.push(run.id)
      }
      for (const childId of childIds) {
        void archiveChild(childId, 'session-close')
          .catch((error) => degrade('session-close-archive', error, { childId, session: sessionId }))
      }
    } catch (error) {
      degrade('session-disposed', error)
    }
  }

  /**
   * 会话事件的两种用途：
   * - team/mode：缓存官方团队开关的最近值，供团队模式判定的回退读取。它只是内存缓存
   *   （有上限、会话销毁即清），不受 teamArchiveOnRetire 影响，运行期打开开关也能用上；
   * - team/member：旧宿主 / 第三方 agent-teams 的 name → session id 映射来源，
   *   只在 teamArchiveOnRetire 打开时维护（开关在回调内按实时配置判定）。
   */
  function onSessionEvent(session, event) {
    try {
      if (!isPlainObject(event)) return
      const sessionId = getSessionId(session) ?? asString(session?.id) ?? asString(session?.header?.id)
      if (event.type === 'team/mode') {
        const data = isPlainObject(event.data) ? event.data : {}
        if (typeof data.enabled !== 'boolean' || !sessionId) return
        state.teamModes.set(sessionId, data.enabled)
        while (state.teamModes.size > MAX_TEAM_MODE_SESSIONS) {
          const oldest = state.teamModes.keys().next()
          if (oldest.done) break
          state.teamModes.delete(oldest.value)
        }
        return
      }
      // m3：apply 期永远注册；开关关着时零副作用（运行期改配置后下一次事件即生效）。
      if (!cfg().teamArchiveOnRetire) return
      if (event.type !== 'team/member') return
      const data = isPlainObject(event.data) ? event.data : {}
      const member = isPlainObject(data.member) ? data.member : {}
      const name = asString(member.name)
      const id = asString(member.id)
      if (!name || !id) return
      state.teamMembers.set(name, id)
      if (state.teamMembers.size > MAX_TEAM_MEMBERS) {
        for (const key of state.teamMembers.keys()) {
          if (state.teamMembers.size <= MAX_TEAM_MEMBERS) break
          state.teamMembers.delete(key)
        }
      }
    } catch (error) {
      degrade('session-event', error)
    }
  }

  function pickSessionIdFrom(value) {
    if (!isPlainObject(value)) return null
    for (const key of ['sessionId', 'session_id', 'agentId', 'agent_id', 'childId', 'child_id']) {
      const found = asString(value[key])
      if (found) return found
    }
    return null
  }

  /** 团队退役（PLAN §4.6）：先从参数/结果取 session id，取不到再用 team/member 的 name→id 映射。 */
  function resolveTeamRetireTarget(exec, result) {
    const args = isPlainObject(exec?.arguments) ? exec.arguments : {}
    const direct = pickSessionIdFrom(args) ?? pickSessionIdFrom(result?.value)
    if (direct) return direct
    const name = asString(args.name) ?? asString(args.agent) ?? asString(args.member)
    return name ? state.teamMembers.get(name) ?? null : null
  }

  /**
   * tools/post-execute：团队退役观察者。
   * 只包自己的旁路逻辑；next() 原样返回，下游监听器的异常/拒绝必须照常传播，
   * 不被吞成 accept（宿主把它转成 isError 的语义由宿主决定）。
   */
  async function postExecute(exec, result, next) {
    try {
      const tool = asString(exec?.name)
      // 自动路径总闸（审计 F4）：OFF 时不记 team-retire、不自动归档退役成员。
      if (cfg().teamArchiveOnRetire && tool && tool.includes(TEAM_RETIRE_TOOL)
        && result?.isError === false && autoPathEnabled(getSessionId(exec))) {
        const args = isPlainObject(exec.arguments) ? exec.arguments : {}
        const name = asString(args.name) ?? asString(args.agent) ?? asString(args.member)
        const target = resolveTeamRetireTarget(exec, result)
        if (target) {
          record({ event: 'team-retire', tool, name, target, resolved: true })
          void archiveChild(target, 'team-retire')
            .catch((error) => degrade('team-retire-archive', error, { target }))
        } else {
          state.degradedCount += 1
          record({ event: 'team-retire', tool, name, resolved: false })
          record({
            event: 'degraded',
            where: 'team-retire-unresolved',
            message: 'agent_teams_remove_member 成功，但参数/结果/team-member 映射里没有可解析的 session id',
            tool,
            name,
          })
        }
      }
    } catch (error) {
      degrade('post-execute', error)
    }
    return typeof next === 'function' ? next() : { kind: 'accept' }
  }

  function declarationScopes(declarations) {
    const scopes = []
    for (const declaration of declarations) {
      for (const raw of declaration.scopes) {
        const scope = normalizeScope(raw)
        if (scope && !scopes.includes(scope)) scopes.push(scope)
      }
    }
    return scopes
  }

  /** 只读预检：把本次声明的全部 scope 与快照 + 本次先前声明比较，全有或全无。 */
  function findConflicts(declarations, sessionId) {
    if (declarations.length === 0) return []
    let snapshot
    try {
      snapshot = registry.snapshot()
    } catch (error) {
      degrade('slice-snapshot', error)
      return []
    }
    const bucket = snapshot.sessions.find((row) => row.sessionId === sessionKeyOf(sessionId))
    const entries = bucket ? bucket.entries.map((entry) => ({ owner: entry.owner, scopes: [...entry.scopes] })) : []
    const publicOwners = bucket ? { ...bucket.publicOwners } : {}
    const pending = []
    const conflicts = []

    for (const declaration of declarations) {
      for (const raw of declaration.scopes) {
        const scope = normalizeScope(raw)
        if (!scope) continue
        if (PUBLIC_FILE_SET.has(scope)) {
          const held = publicOwners[scope]
            ?? pending.find((row) => row.owner !== declaration.owner && row.scopes.includes(scope))?.owner
          if (held && held !== declaration.owner) {
            conflicts.push({
              kind: 'public-file',
              scope,
              owner: declaration.owner,
              heldBy: held,
              registeredScope: scope,
              reason: '公共文件「' + scope + '」本会话已由 ' + held + ' 独占',
            })
          }
        }
        for (const entry of entries) {
          if (entry.owner === declaration.owner) continue
          for (const held of entry.scopes) {
            if (!overlaps(scope, held)) continue
            conflicts.push({
              kind: 'scope-overlap',
              scope,
              owner: declaration.owner,
              heldBy: entry.owner,
              registeredScope: held,
              reason: 'scope「' + scope + '」与 ' + entry.owner + ' 已登记的「' + held + '」相交',
            })
          }
        }
        for (const row of pending) {
          if (row.owner === declaration.owner) continue
          for (const held of row.scopes) {
            if (!overlaps(scope, held)) continue
            conflicts.push({
              kind: 'scope-overlap',
              scope,
              owner: declaration.owner,
              heldBy: row.owner,
              registeredScope: held,
              reason: 'scope「' + scope + '」与 ' + row.owner + ' 已登记的「' + held + '」相交',
            })
          }
        }
      }
      const normalized = declaration.scopes.map((raw) => normalizeScope(raw)).filter(Boolean)
      const existing = pending.find((row) => row.owner === declaration.owner)
      if (existing) {
        for (const scope of normalized) if (!existing.scopes.includes(scope)) existing.scopes.push(scope)
      } else {
        pending.push({ owner: declaration.owner, scopes: normalized })
      }
    }
    return conflicts
  }

  function registerDeclarations(declarations, sessionId, turn) {
    const results = []
    for (const declaration of declarations) {
      try {
        results.push(registry.tryRegister({
          owner: declaration.owner,
          scopes: declaration.scopes,
          sessionId: sessionId ?? undefined,
          turn,
        }))
      } catch (error) {
        degrade('slice-register', error, { owner: declaration.owner })
        results.push({ ok: false, conflicts: [] })
      }
    }
    return results
  }

  /**
   * B1：记下「这次派活成功登记了哪些 owner」，等 subagent/start 绑到 run 上。
   * 没等到 start 的（宿主拒绝 / 工具失败）留在队列里，靠 TTL 与队列上限兜底。
   */
  function rememberScopeClaim(sessionId, turn, results) {
    try {
      const owners = []
      for (const result of Array.isArray(results) ? results : []) {
        if (result?.ok !== true) continue
        if (!Array.isArray(result.scopes) || result.scopes.length === 0) continue
        const owner = typeof result.owner === 'string' ? result.owner.trim() : ''
        if (owner && !owners.includes(owner)) owners.push(owner)
      }
      if (owners.length === 0) return
      state.scopeClaims.push({ sessionId: sessionKeyOf(sessionId), turn, owners, at: clock() })
      while (state.scopeClaims.length > MAX_PENDING_SCOPE_CLAIMS) state.scopeClaims.shift()
    } catch (error) {
      degrade('slice-claim', error)
    }
  }

  /** B1：释放 run 绑定的 owner 登记；幂等，只删这些 owner，不动别人的 scope。 */
  function releaseScopeClaim(run) {
    const claim = run?.scopeClaim
    if (!claim) return 0
    run.scopeClaim = null
    if (!Array.isArray(claim.owners) || claim.owners.length === 0) return 0
    try {
      return registry.releaseOwners(claim.sessionId, claim.owners)
    } catch (error) {
      degrade('slice-release', error, { session: claim.sessionId })
      return 0
    }
  }

  /**
   * B1：把最早的、属于该父会话的待绑定凭据挂到 run 上（一次派活一个 run）。
   * 已知近似（审计 0.5.2）：宿主 subagent/start 事件不带 dispatch 关联 ID，无法
   * 精确匹配 claim 与 run；同会话并发派活且 start 乱序到达时，claim 会绑反。
   * 后果有限：所有 run 正常 end 后释放集合最终一致，中途窗口靠 TTL 自愈，
   * 偏差方向是误拦（fail-closed）不是漏检。队列超 MAX_PENDING_SCOPE_CLAIMS 丢出的
   * 凭据不再回绑，对应登记同样由 TTL 兜底——均为已声明的兜底语义，不是缺陷。
   */
  function bindScopeClaim(run) {
    try {
      if (!run) return
      const key = sessionKeyOf(run.parentSessionId)
      const index = state.scopeClaims.findIndex((claim) => claim.sessionId === key)
      if (index === -1) return
      const [claim] = state.scopeClaims.splice(index, 1)
      run.scopeClaim = claim
    } catch (error) {
      degrade('slice-claim-bind', error)
    }
  }

  /** B1：清掉某会话的待绑定凭据（会话销毁 / reset --scopes）。 */
  function forgetScopeClaims(sessionId) {
    const key = sessionKeyOf(sessionId)
    state.scopeClaims = state.scopeClaims.filter((claim) => claim.sessionId !== key)
  }

  /** B1：给仍存活的 run 刷新切片登记 TTL——TTL 只回收孤儿登记，不误杀长跑子代理。 */
  function refreshLiveScopeClaims(sessionId) {
    try {
      const key = sessionKeyOf(sessionId)
      const owners = []
      for (const run of state.runs.values()) {
        if (run.endedAt != null) continue
        if (sessionKeyOf(run.parentSessionId) !== key) continue
        const claim = run.scopeClaim
        if (!claim || !Array.isArray(claim.owners)) continue
        for (const owner of claim.owners) {
          if (!owners.includes(owner)) owners.push(owner)
        }
      }
      if (owners.length > 0) registry.touchOwners(key, owners)
    } catch (error) {
      degrade('slice-claim-touch', error)
    }
  }

  /**
   * 主代理自我执行检测（v2.1：分类互斥，mutation > run > read）。
   *
   * 只对根会话、合同开启、未处于派活豁免期的会话生效；一切异常只降级，绝不阻断工具。
   * - mutation（selfExecCheck）：2 个不同路径触线，enforce 拒该次调用；
   * - run（selfExecReadRun）：窗口内第 selfExecRunThreshold 次 run 动作触线，enforce 拒；
   * - read：不计数、不清零、不拦；
   * - dispatch（v2.2）：派活工具在 pre-execute 更早分流；代码工具载荷里调派活工具的整次调用
   *   同样算 dispatch（不计数、不拦、不占窗口；只进 dispatched 审计计数，不置豁免）；
   * - 豁免只认宿主 subagent/start（parentSessionId 匹配本会话）：活跃期间 + 最后一个 end 后 10 分钟。
   * 拒绝后仍可派活（无死锁）。
   * audit 只记账：mutation 触线后每新增一个不同路径记 1 条；run 每个窗口只记首条。
   */
  function selfExecGate(exec, tool, sessionId) {
    try {
      const live = cfg()
      const mutationMode = live.selfExecCheck
      const runMode = live.selfExecReadRun
      if (mutationMode === 'off' && runMode === 'off') return null
      if (!sessionId) return null
      if (!isRootSessionContext(exec)) return null
      if (!effectiveEnabled(sessionId)) return null

      // 豁免只认真实派活（subagent/start）；pre-execute 的派活调用只记账、不置位。
      if (selfExec.exemption(sessionId).exempt) return null

      const info = selfExec.inspect(sessionId, tool, exec?.arguments, {
        runThreshold: live.selfExecRunThreshold,
        runWindowMs: Math.round(live.selfExecRunWindowMinutes * 60_000),
      })
      if (!info) return null

      const mutationCrossed = info.classification === 'mutation'
        && info.mutation !== null
        && info.mutation.distinctPathsAfter >= selfExec.threshold
      const runCrossed = info.classification === 'run'
        && info.run !== null
        && info.run.crossed
      const dispatched = selfExec.dispatchedCount(sessionId)

      // ⓪ v2.2：派活类代码调用（run_code / code / python 载荷里调 tools.subagent 等）
      // 归类 dispatch：不计数、不拦、不占 run 窗口；只进 dispatched 审计计数，绝不置豁免。
      if (info.classification === 'dispatch') {
        noteDispatchAttempt(sessionId)
        return null
      }

      // ① 变更类路径触线优先拒绝（理由最具体，也是 Boss 要求的口径）。
      if (mutationMode === 'enforce' && mutationCrossed) {
        noteDeny('self-execution')
        record({
          event: SELF_EXEC_EVENT,
          kind: 'mutation',
          gate: 'enforce',
          tool,
          session: sessionId,
          ok: false,
          denied: true,
          count: info.mutation.callsAfter,
          distinctPaths: info.mutation.distinctPathsAfter,
          paths: info.mutation.pathsSample,
          tools: info.toolsAfter,
          recentTools: info.toolsAfter,
          dispatched,
        })
        return { kind: 'deny', reason: selfExecMutationDenyReason(info.mutation) }
      }

      // ② run 触线：只有 selfExecReadRun=enforce 才拒；与 selfExecCheck 互不影响。
      if (runMode === 'enforce' && runCrossed) {
        noteDeny('self-execution')
        record({
          event: SELF_EXEC_EVENT,
          kind: 'run',
          gate: 'enforce',
          tool,
          session: sessionId,
          ok: false,
          denied: true,
          count: info.run.countAfter,
          threshold: info.run.threshold,
          windowMs: info.run.windowMs,
          windowStart: info.run.windowStart,
          tools: info.run.tools,
          recentTools: info.toolsAfter,
          dispatched,
        })
        return {
          kind: 'deny',
          reason: selfExecRunDenyReason(info, {
            inWindow: info.run.inWindowBefore,
            releaseMs: runReleaseMs(sessionId, info.run.windowMs),
          }),
        }
      }

      // ③ 放行并落账；分类互斥，所以同一调用只可能落一条线。
      selfExec.commit(sessionId, info)
      if (info.classification === 'run') noteRunHit(sessionId, info.run?.windowMs ?? 0)
      if (mutationMode === 'audit' && mutationCrossed
        && info.mutation.distinctPathsAfter > selfExec.recordedPaths(sessionId)) {
        selfExec.markRecorded(sessionId, info.mutation.distinctPathsAfter)
        record({
          event: SELF_EXEC_EVENT,
          kind: 'mutation',
          gate: 'audit',
          tool,
          session: sessionId,
          ok: true,
          denied: false,
          count: info.mutation.callsAfter,
          distinctPaths: info.mutation.distinctPathsAfter,
          paths: info.mutation.pathsSample,
          tools: info.toolsAfter,
          recentTools: info.toolsAfter,
          dispatched,
        })
      } else if (runMode === 'audit' && runCrossed && info.run.flagged !== true) {
        selfExec.markRunFlagged(sessionId)
        record({
          event: SELF_EXEC_EVENT,
          kind: 'run',
          gate: 'audit',
          tool,
          session: sessionId,
          ok: true,
          denied: false,
          count: info.run.countAfter,
          threshold: info.run.threshold,
          windowMs: info.run.windowMs,
          windowStart: info.run.windowStart,
          tools: info.run.tools,
          recentTools: info.toolsAfter,
          dispatched,
        })
      }
      return null
    } catch (error) {
      degrade('self-exec', error)
      return null
    }
  }

  /**
   * 记一次「派活调用被放行」的审计计数（v2.1：只记账，不置豁免位）。
   * 豁免只由宿主的 subagent/start（parentSessionId 匹配本会话）置位。
   */
  function noteDispatchAttempt(sessionId) {
    if (typeof sessionId !== 'string' || sessionId.length === 0) return
    try {
      selfExec.noteDispatchAttempt(sessionId)
    } catch (error) {
      degrade('self-exec-dispatch', error)
    }
  }

  /**
   * self 模式派活软拒（2026-12-05）：显式关闭的会话在 selfMode=enforce 下，
   * 对三个 subagent 工具、团队派活与 ralph、以及代码载荷里的字面派活调用返回 deny。
   * 不写审计（OFF 自动路径静默），不改参数、不摘工具、不冒充物理限制。
   */
  function selfModeDispatchDeny(exec, tool, sessionId) {
    try {
      if (cfg().selfMode !== 'enforce') return null
      if (!selfModeActive(sessionId)) return null
      const direct = isSelfModeDispatchTool(tool)
      const payload = direct ? [] : payloadDispatchTools(tool, exec?.arguments)
      if (!direct && payload.length === 0) return null
      return { kind: 'deny', reason: selfModeDenyReason(direct ? tool : payload[0]) }
    } catch (error) {
      degrade('self-mode', error)
      return null
    }
  }

  /** tools/pre-execute：派活门禁 + 主代理自我执行检测（selfExecCheck）。 */
  async function preExecute(exec, next) {
    const passThrough = async () => (typeof next === 'function' ? await next() : { kind: 'allow' })
    try {
      const tool = asString(exec?.name)
      if (!tool) return await passThrough()

      const sessionId = getSessionId(exec)
      if (isRootSessionContext(exec)) rememberRootSessionId(sessionId)
      // 团队开关提醒：团队工具命中且开关确认为关 → 记一条 team-unavailable（只记账，不拦）。
      if (isTeamToolName(tool)) noteTeamToolUse(exec, tool, sessionId)
      // F1：合同关闭后彻底不管（连 audit 都不记）—— self-execution 分支同样先判：
      // OFF 时直接放行，不 deny、不记 denied 审计（selfExecGate 内部还有一道同判做防御）。
      // 例外（2026-12-05）：显式关闭且 selfMode=enforce 的会话进入 self 模式，
      // 对派活类工具做调用级软拒，把「关掉开关」真正收回成主代理自执行。
      if (!effectiveEnabled(sessionId)) {
        const selfDenied = isRootSessionContext(exec) ? selfModeDispatchDeny(exec, tool, sessionId) : null
        return selfDenied ?? await passThrough()
      }

      // 非派活工具先过「主代理自我执行」检测；派活本身不是变更类调用，不会被它卡住。
      // 载荷里调派活工具的 run_code 在 classifySelfExec 里归类 dispatch，同样不计数、不被拦。
      if (!DISPATCH_TOOLS.includes(tool)) {
        const denied = selfExecGate(exec, tool, sessionId)
        return denied ?? await passThrough()
      }
      // B1：存活 run 的登记在每次派活前续期（TTL 只回收没等到 end 的孤儿登记）。
      refreshLiveScopeClaims(sessionId)
      const liveCfg = cfg()
      const gate = liveCfg.routeGate
      if (gate === 'off') {
        // M11（2026-12-15，Boss 拍板：改成独立）：routeGate=off 只关 route-gate 本身
        // （不校验 [ROUTE] 头、不拒无头派活、不登记 scope）；routeModelCheck 是独立
        // 开关，仍按自身 audit/enforce 生效——有合法头时照常对账，enforce 违规照拒。
        // 无头派活没有声明可对账，不判违规（model-check 的职责是对账声明与参数）。
        const args = isPlainObject(exec?.arguments) ? exec.arguments : {}
        const parsed = parseDispatchHeader(args.prompt)
        const modelCheck = liveCfg.routeModelCheck
        if (parsed.ok && modelCheck !== 'off') {
          if (modelCheck === 'enforce') await ensureEffortCatalog()
          const reconciliation = reconcileRouteModel(parsed.route, args)
          const effortCheck = checkEffortDeclaration(parsed.route, args, liveCfg)
          const effortIssues = Array.isArray(effortCheck?.issues) ? effortCheck.issues : []
          const modelMismatches = Array.isArray(reconciliation?.mismatches) ? reconciliation.mismatches : []
          if (modelCheck === 'enforce' && (modelMismatches.length > 0 || effortIssues.length > 0)) {
            noteDeny('model-check')
            record({
              event: 'dispatch',
              gate: 'off',
              tool,
              session: sessionId,
              turn: state.dispatchCount + 1,
              ok: false,
              denied: true,
              form: parsed.route?.form ?? null,
              sliceCount: parsed.slices.length,
              scopes: declarationScopes(collectDeclarations(parsed, state.dispatchCount + 1)),
              ...(reconciliation ?? {}),
              ...(effortIssues.length > 0 ? { effortDeclaration: effortCheck.payload } : {}),
            })
            return { kind: 'deny', reason: routeModelDenyReason(reconciliation, effortCheck) }
          }
        }
        noteDispatchAttempt(sessionId)
        return await passThrough()
      }

      const turn = state.dispatchCount + 1
      state.dispatchCount = turn
      const args = isPlainObject(exec?.arguments) ? exec.arguments : {}
      const parsed = parseDispatchHeader(args.prompt)

      if (!parsed.ok) {
        if (gate !== 'off') {
          record({
            event: 'route-gate',
            gate,
            tool,
            session: sessionId,
            turn,
            ok: false,
            errors: parsed.errors.slice(0, 8),
          })
          if (gate === 'enforce') {
            noteDeny('route-gate')
            return { kind: 'deny', reason: denyReason(parsed.errors, parsed.reason) }
          }
        }
        // v2.1：派活被放行只记审计计数；豁免等宿主的 subagent/start（空转派活不再解除判定）。
        noteDispatchAttempt(sessionId)
        return await passThrough()
      }

      // v0.2 P0：派活前对账 [ROUTE] 的 model/effort 声明与实际参数。
      // routeModelCheck=off 完全不检查；enforce 只拒这一次调用，不改参数、不摘工具。
      const modelCheck = cfg().routeModelCheck
      if (modelCheck !== 'off') await ensureEffortCatalog()
      const reconciliation = modelCheck === 'off'
        ? null
        : reconcileRouteModel(parsed.route, args)
      // W1：目标模型声明了思考档位时，effort 必须落在声明内；读不到声明 = 不检查（不猜）。
      const effortCheck = modelCheck === 'off'
        ? null
        : checkEffortDeclaration(parsed.route, args, liveCfg)
      const effortIssues = Array.isArray(effortCheck?.issues) ? effortCheck.issues : []
      const modelMismatches = Array.isArray(reconciliation?.mismatches) ? reconciliation.mismatches : []
      if (modelCheck === 'enforce' && (modelMismatches.length > 0 || effortIssues.length > 0)) {
        noteDeny('model-check')
        record({
          event: 'dispatch',
          gate,
          tool,
          session: sessionId,
          turn,
          ok: false,
          denied: true,
          form: parsed.route?.form ?? null,
          sliceCount: parsed.slices.length,
          scopes: declarationScopes(collectDeclarations(parsed, turn)),
          ...(reconciliation ?? {}),
          ...(effortIssues.length > 0 ? { effortDeclaration: effortCheck.payload } : {}),
        })
        return { kind: 'deny', reason: routeModelDenyReason(reconciliation, effortCheck) }
      }

      const form = parsed.route?.form ?? null
      const declarations = collectDeclarations(parsed, turn)

      if (gate === 'audit') {
        // audit 不阻断：能登记就登记（与 enforce 共用声明表），冲突只记账。
        const results = registerDeclarations(declarations, sessionId, turn)
        const conflicts = results.flatMap((result) => result.conflicts ?? [])
        record({
          event: 'dispatch',
          gate: 'audit',
          tool,
          session: sessionId,
          turn,
          ok: true,
          form,
          sliceCount: parsed.slices.length,
          scopes: declarationScopes(declarations),
          conflictCount: conflicts.length,
          conflicts: conflicts.length > 0 ? conflicts.map(compactConflict) : undefined,
          ...(reconciliation ?? {}),
          ...(effortIssues.length > 0 ? { effortDeclaration: effortCheck.payload } : {}),
        })
        // B1：只记真正登记成功的 owner，等 subagent/start 绑定、subagent/end 释放。
        rememberScopeClaim(sessionId, turn, results)
        noteDispatchAttempt(sessionId)
        return await passThrough()
      }

      // enforce：先全量预检，任何一条冲突整次拒绝，不做半登记。
      const conflicts = findConflicts(declarations, sessionId)
      if (conflicts.length > 0) {
        noteDeny('slice-conflict')
        record({
          event: 'slice-conflict',
          gate: 'enforce',
          tool,
          session: sessionId,
          turn,
          conflicts: conflicts.map(compactConflict),
        })
        return { kind: 'deny', reason: sliceDenyReason(conflicts) }
      }
      const registered = registerDeclarations(declarations, sessionId, turn)
      const late = registered.flatMap((result) => result.conflicts ?? [])
      if (late.length > 0) {
        noteDeny('slice-conflict')
        record({
          event: 'slice-conflict',
          gate: 'enforce',
          tool,
          session: sessionId,
          turn,
          conflicts: late.map(compactConflict),
        })
        return { kind: 'deny', reason: sliceDenyReason(late) }
      }
      record({
        event: 'dispatch',
        gate: 'enforce',
        tool,
        session: sessionId,
        turn,
        ok: true,
        form,
        sliceCount: parsed.slices.length,
        scopes: declarationScopes(declarations),
        ...(reconciliation ?? {}),
        ...(effortIssues.length > 0 ? { effortDeclaration: effortCheck.payload } : {}),
      })
      // B1：记录本次成功登记的 owner，供 subagent/end 精确释放。
      rememberScopeClaim(sessionId, turn, registered)
      noteDispatchAttempt(sessionId)
      return await passThrough()
    } catch (error) {
      degrade('pre-execute', error)
      // F6：catch 内不再调 next（next 抛错后再调会二次派发）；fail-open 直接放行。
      return { kind: 'allow' }
    }
  }

  async function runCommand(invocation) {
    try {
      const sessionId = getSessionId(invocation)
      const isRoot = isRootSessionContext({ agent: invocation?.agent })
      const raw = typeof invocation?.rawInput === 'string' ? invocation.rawInput.trim() : ''
      const words = raw.split(/\s+/).filter(Boolean)
      const verb = (words[0] ?? 'status').toLowerCase()
      const arg = words.slice(1).join(' ').trim()

      switch (verb) {
        case 'status':
          return success(renderStatus(sessionId, isRoot))
        case 'show': {
          const body = protocolText()
          return body ? success(body) : failure('协议文本为空：检查 protocol.default.md 或 $DSH_HOME/dsh-leader/protocol.md。')
        }
        case 'on':
        case 'off': {
          const enabled = verb === 'on'
          const applied = applyEnabled(enabled, sessionId)
          // M9（2026-12-15）：会话状态写入失败必须显式报错，绝不静默回落全局
          // override（那会点亮其它会话）。失败时开关不生效，提示用户重试。
          if (applied.error) {
            return failure('Leader 合同' + (enabled ? '开启' : '关闭') + '失败：' + applied.error
              + '。开关未生效——不回落全局开关，请重试或用 /leader status 查看现状。')
          }
          const source = applied.scoped ? '会话级' : '全局运行期'
          return success('Leader 合同已' + (enabled ? '开启' : '关闭') + '（' + source + '）。'
            + (applied.scoped ? '' : ' 未取得 session id 或会话状态不可写，已退回全局开关。'))
        }
        case 'close': {
          // 无参数 / --idle / idle：归档所有超过复用窗口的空闲子代理，用户不必记名字。
          const closeArg = arg.trim().toLowerCase()
          if (closeArg === '' || closeArg === '--idle' || closeArg === 'idle') {
            const idle = await archiveIdle('command-idle')
            return success('已归档空闲子代理 ' + idle.archived + ' 个（窗口 '
              + cfg().reuseWindowMinutes + ' 分钟）'
              + (idle.failed > 0 ? '；失败 ' + idle.failed + ' 个（详见 degraded）' : '')
              + (idle.unresolved > 0 ? '；' + idle.unresolved + ' 个缺 session id 已跳过' : '')
              + '。')
          }
          const target = resolveAgentTarget(arg)
          // F2：手动 close 撤销该 run 已挂的自动归档 timer，窗口到点不会再归档一次。
          clearArchiveTimer(target)
          const result = await archiveChild(target, 'command')
          if (result.ok && result.deduped) {
            return success('子代理会话已归档过：' + target + '（跳过重复归档）。')
          }
          return result.ok
            ? success('已归档子代理会话：' + target + '（界面管理，不回收磁盘；可 unarchive 恢复）。')
            : failure(result.reason)
        }
        case 'reset': {
          // B1：--scopes 只清切片登记：不碰开关、不清会话状态、不动自我执行计数。
          if (arg.trim().toLowerCase() === '--scopes') {
            const key = sessionId ? sessionId : DEFAULT_SESSION_KEY
            let cleared = 0
            try {
              cleared = registry.clearSession(key)
            } catch (error) {
              degrade('scope-reset', error, { session: key })
            }
            forgetScopeClaims(key)
            return success('已清空本会话切片登记'
              + (cleared > 0 ? '（' + cleared + ' 个会话桶）' : '（原本为空）')
              + '；开关与会话状态未改动，可重新派活。')
          }
          if (sessionId) selfExec.reset(sessionId)
          else selfExec.reset(DEFAULT_SESSION_KEY)
          if (sessionId && sessionStoreOk) {
            try {
              sessionStore.clear(sessionId)
            } catch (error) {
              degrade('session-state-clear', error, { session: sessionId })
            }
            registry.clearSession(sessionId)
            forgetScopeClaims(sessionId)
            state.runHitsBySession.delete(sessionKeyOf(sessionId))
          } else {
            state.globalEnabled = cfg().enabled
            state.globalTouched = false
            registry.clearSession(DEFAULT_SESSION_KEY)
            forgetScopeClaims(DEFAULT_SESSION_KEY)
            state.runHitsBySession.delete(DEFAULT_SESSION_KEY)
          }
          return success('已重置 Leader 合同开关与切片登记（回到默认值 enabled=' + cfg().enabled
            + '）；只清切片登记、不动开关请用 /leader reset --scopes。')
        }
        default:
          return failure('未知子命令「' + verb + '」。用法：/leader [status|show|on|off|close <agent>|close --idle|reset [--scopes]]')
      }
    } catch (error) {
      degrade('command', error)
      return failure('leader 命令失败：' + renderError(error))
    }
  }

  function setWorkspaceRegistry(service) {
    const next = service && typeof service.archiveSession === 'function' ? service : null
    const gained = next !== null && state.workspaceRegistry === null
    state.workspaceRegistry = next
    // 插件加载 / registry 就绪时扫一次：把上次进程遗留、超过复用窗口的空闲子代理真正归档。
    if (gained && state.startupScanDone !== true) {
      state.startupScanDone = true
      state.startupScan = Promise.resolve()
        .then(() => archiveIdle('startup', { persistedOnly: true, stopActivity: false, automatic: true }))
        .catch((error) => {
          degrade('archive-startup', error)
          return { archived: 0, failed: 0, unresolved: 0 }
        })
    }
  }

  function stats() {
    return {
      // 无根会话身份（插件先加载 / 无 ctx 的调用方）时退回全局计数，保持 stats() 既有语义：
      // 有根会话才按 parent 分账（activeCountsByParent 不变量不变）。
      activeCount: state.currentRootSessionId
        ? activeCountForParent(state.currentRootSessionId)
        : state.activeCount,
      totalActiveCount: state.activeCount,
      dispatchCount: state.dispatchCount,
      deniedCount: state.deniedCount,
      degradedCount: state.degradedCount,
      abnormalEnds: state.abnormalEnds,
      archivedCount: state.archivedCount,
      trackedRuns: state.runs.size,
      globalEnabled: state.globalEnabled,
      globalTouched: state.globalTouched,
      // D1：/state.stats 的固定形状；纯内存，进程重启归零（docs/STATS.md）。
      deniesByGate: { ...state.deniesByGate },
      subagentEnds: state.subagentEnds,
      avgSubagentMs: state.subagentEnds > 0
        ? Math.round(state.subagentMsTotal / state.subagentEnds)
        : null,
    }
  }

  function readAudit() {
    if (!audit) return []
    try {
      return audit.readAll()
    } catch {
      return []
    }
  }

  function dispose() {
    state.disposed = true
    for (const timer of state.timers) {
      try {
        clearTimeout(timer)
        clearInterval(timer)
      } catch {
        // 单个 timer 清理失败不影响其余
      }
    }
    state.timers.clear()
    state.archiveTimers.clear()
    state.archiveInFlight.clear()
    // B1：卸载插件即清空切片登记与待绑定凭据，避免进程内残留。
    try {
      registry.clearSession()
    } catch {
      // 清空失败不影响卸载流程
    }
    state.scopeClaims = []
  }

  /**
   * W1：effort 是否落在目标模型的声明档位内。
   * 目标模型优先级：[ROUTE] model > 实际参数 provider/model。
   * 只核对「宿主确有声明」的模型（declared=true）；读不到/空声明 → 返回 null，不检查也不猜。
   * @returns {{ issues: object[], payload: object }|null}
   */
  function checkEffortDeclaration(route, args, config) {
    const source = isPlainObject(args) ? args : {}
    const declaredModel = textOrNull(route?.model)
    const providerArg = textOrNull(source.provider)
    const modelArg = textOrNull(source.model)
    const actualModel = modelArg === null ? null : providerArg === null ? modelArg : providerArg + '/' + modelArg
    const target = declaredModel ?? actualModel
    if (target === null) return null
    const effort = textOrNull(route?.effort) ?? textOrNull(source.reasoning_effort)
    if (effort === null) return null
    const parts = splitModelRoute(target)
    let info = effortCatalog.lookup(parts.provider, parts.model)
    // 声明写的是纯 model、实际参数带 provider：按实际 provider 再查一次。
    if (info.declared !== true && parts.provider === null && providerArg !== null) {
      const withProvider = effortCatalog.lookup(providerArg, parts.model)
      if (withProvider.declared === true) info = withProvider
    }
    if (info.declared !== true) {
      // 还没读到宿主真值：踢一次后台刷新（不阻塞本次派发），下一次门禁才有声明可对。
      if (info.source !== 'host-llm') {
        try {
          Promise.resolve(effortCatalog.refresh()).catch(() => {})
        } catch {
          // 刷新失败不影响本次派发
        }
      }
      return null
    }
    const allowed = info.efforts.filter((id) => typeof id === 'string' && id.length > 0)
    const want = effort.toLowerCase()
    if (allowed.some((id) => id.toLowerCase() === want)) return null
    return {
      issues: [{ field: 'effort', problem: 'undeclared', model: target, effort: want, allowed }],
      payload: {
        model: target,
        effort: want,
        allowed,
        defaultEffort: typeof info.defaultEffort === 'string' ? info.defaultEffort : null,
        source: info.source,
      },
    }
  }

  /**
   * 官方「Agent 可选子代理模型」设置（GET /dsh-leader/api/models）：
   * 来源与降级见 lib/models-source.js —— 宿主服务 subagentModelSelection >
   * $DSH_HOME/profiles/<名>/cordis.patch.yml 的 subagent-model-selection-settings >
   * DSH_LEADER_MODELS。都读不到才 unavailable，并只记一次 degraded；不伪造模型。
   */
  /** 当前 profile 名（多 profile 都写了该设置时，用它挑对那份补丁）。 */
  function activeProfileName() {
    try {
      const context = typeof options.ctx?.get === 'function' ? options.ctx.get('profileContext') : null
      if (context && typeof context.name === 'string' && context.name.length > 0) return context.name
    } catch {
      // 读不到 profileContext 就退环境变量
    }
    return process.env.DSH_PROFILE ?? process.env.DSH_PROFILE_NAME ?? null
  }

  /** 宿主 llm 服务（cordis 服务名 'llm'）：测试可用 options.llmService 注入。 */
  function hostLlmService() {
    if (options.llmService !== undefined) return options.llmService
    try {
      return typeof options.ctx?.get === 'function' ? options.ctx.get('llm') : null
    } catch {
      return null
    }
  }

  /** W1：思考档位目录（宿主模型声明）——异步刷新、同步查；读不到按未声明处理。 */
  const effortCatalog = options.effortCatalog !== undefined
    && options.effortCatalog !== null
    && typeof options.effortCatalog.lookup === 'function'
    ? options.effortCatalog
    : createEffortCatalog({
      llm: hostLlmService,
      now: clock,
      onDegrade: (error) => degrade('effort-catalog', error),
    })

  // 启动时先读一次宿主档位目录（异步、不阻塞 apply、不写 degraded）；
  // llm 服务没就绪就等第一次门禁 / GET /models 再如实记降级。
  try {
    Promise.resolve(effortCatalog.refresh(false, { silent: true })).catch(() => {})
  } catch {
    // 刷新失败不影响加载
  }

  const modelsSource = createModelsSource({
    home: dshHome(),
    profile: activeProfileName(),
    // W1：每个模型挂上宿主声明的思考档位；读不到就是空声明（declared:false），不伪造。
    effortsFor: (provider, model) => effortCatalog.lookup(provider, model),
    hostService: () => {
      const injected = options.modelSelectionService
      if (injected) return injected
      try {
        return typeof options.ctx?.get === 'function' ? options.ctx.get('subagentModelSelection') : null
      } catch {
        return null
      }
    },
    env: () => process.env.DSH_LEADER_MODELS,
    onDegrade: (error) => degrade('models-source', error),
  })

  /** 读不到时的如实降级形状（与 models-source 的 unavailable 一致）。 */
  const EMPTY_MODEL_CATALOG = Object.freeze({
    models: [],
    source: 'unavailable',
    enabled: false,
    selectionDisabled: true,
    defaultModel: null,
    defaultInherited: false,
    degraded: true,
  })

  /** 测试/宿主注入的 options.modelCatalog()（数组或 { models }）→ 同一返回形状。 */
  function normalizeModelCatalog(value, source) {
    let list = null
    let enabled = null
    const inherited = !Array.isArray(value) && isPlainObject(value) && value.defaultInherited === true
    if (Array.isArray(value)) list = value
    else if (isPlainObject(value)) {
      if (Array.isArray(value.models)) list = value.models
      if (typeof value.enabled === 'boolean') enabled = value.enabled
    }
    if (!list) return null
    const models = normalizeModelList(list)
    return {
      models,
      source,
      enabled,
      selectionDisabled: enabled === false,
      defaultModel: inherited ? null : (models.length > 0 ? models[0].id : null),
      defaultInherited: inherited,
      degraded: false,
    }
  }

  /** 目录级 effort 元信息：读不到也不抛。 */
  function effortMetaSafe() {
    try {
      const info = effortCatalog.meta()
      return isPlainObject(info) ? info : { source: 'unavailable', refreshedAt: null }
    } catch {
      return { source: 'unavailable', refreshedAt: null }
    }
  }

  /** 给模型目录挂上 effortSource（host-llm / unavailable / pending）与刷新时刻。 */
  function withEffortMeta(catalog) {
    const info = effortMetaSafe()
    return {
      ...catalog,
      effortSource: typeof info.source === 'string' ? info.source : 'unavailable',
      effortRefreshedAt: Number.isFinite(info.refreshedAt) ? new Date(info.refreshedAt).toISOString() : null,
    }
  }

  function modelCatalog() {
    try {
      if (typeof options.modelCatalog === 'function') {
        const injected = normalizeModelCatalog(options.modelCatalog(), 'host-service')
        if (injected) return withEffortMeta(injected)
      }
    } catch (error) {
      degrade('models-source', error)
    }
    try {
      const catalog = withEffortMeta(modelsSource.read())
      // 只读检测 preset 中 tool-subagent 的静态 agentOptions：官方 settingsDefaultRoute()
      // 在 provider/model 已静态配置时直接跳过「与父 Agent 相同」，spawn 仍用该静态路由。
      // 仅暴露事实，不写配置、不调用 model.select 强行改模型。
      let editor = null
      try {
        editor = typeof options.ctx?.get === 'function' ? options.ctx.get('configEditor', false) : null
      } catch {
        editor = null
      }
      const staticOptions = findStaticSubagentAgentOptions(editor, 'spawn')
      if (staticOptions !== null) {
        const clean = {}
        for (const key of ['provider', 'model', 'reasoningEffort']) {
          if (typeof staticOptions[key] === 'string' && staticOptions[key] !== '') clean[key] = staticOptions[key]
        }
        if (Object.keys(clean).length > 0) {
          catalog.staticAgentOptions = clean
          catalog.effectiveRoutePinned = typeof clean.provider === 'string' && typeof clean.model === 'string'
        }
      }
      return catalog
    } catch (error) {
      degrade('models-source', error)
      return withEffortMeta({ ...EMPTY_MODEL_CATALOG })
    }
  }

  /**
   * 首次门禁前确保档位目录读过一次（最多等 1s）。读不到就按未声明处理——
   * routeModelCheck=enforce 也不会因为「还没读完」而误拒。
   */
  async function ensureEffortCatalog() {
    try {
      const info = effortMetaSafe()
      if (info.loaded === true || info.source === 'host-llm') return
      await effortCatalog.ensureFresh({ timeoutMs: 1_000 })
    } catch {
      // 读不到就按未声明处理
    }
  }

  /** GET /models 用：先按 TTL 刷一次思考档位目录（最多等 1.5s），再返回带 efforts 的列表。 */
  async function modelCatalogAsync() {
    try {
      await effortCatalog.ensureFresh({ timeoutMs: 1_500 })
    } catch {
      // 档位目录刷不到不影响模型列表本身
    }
    return modelCatalog()
  }

  function patchConfig(partial) {
    let result
    try {
      result = runtimeConfig.patch(partial)
    } catch (error) {
      degrade('config-patch', error)
      return { ok: false, config: cfg(), errors: ['写入运行期配置失败：' + renderError(error)] }
    }
    syncGlobalEnabledPatch(partial, result)
    return result
  }

  /**
   * UI 显式 PATCH enabled：写盘成功后清掉 /leader on|off 的运行期覆盖。
   * 不清的话 globalEnabled() 会一直返回旧覆盖值，用户点了开关「没反应」。
   * 只认合法的布尔 enabled；写入失败或值没真正生效时保持覆盖不动。
   */
  function syncGlobalEnabledPatch(partial, result) {
    if (!isPlainObject(partial) || !Object.prototype.hasOwnProperty.call(partial, 'enabled')) return
    if (typeof partial.enabled !== 'boolean') return
    if (!isPlainObject(result)) return
    const errors = Array.isArray(result.errors) ? result.errors : []
    if (errors.some((message) => typeof message === 'string' && message.includes('写入'))) return
    if (isPlainObject(result.config) && result.config.enabled !== partial.enabled) return
    state.globalTouched = false
    state.globalEnabled = partial.enabled
  }

  /**
   * 清掉 /leader on|off 留下的运行期全局覆盖，让「恢复默认」真正回到实时配置值。
   * 只由成功的删键/重置调用触发；写盘失败时保持覆盖不动（与 syncGlobalEnabledPatch 同口径）。
   */
  function clearGlobalOverride() {
    if (!state.globalTouched) return
    state.globalTouched = false
    state.globalEnabled = cfg().enabled
  }

  /**
   * W2：从 UI 补丁层删键（回到 cordis 配置/出厂默认）。
   */
  function unsetConfig(keys) {
    let result
    try {
      result = runtimeConfig.unset(keys)
    } catch (error) {
      degrade('config-unset', error)
      return {
        ok: false,
        config: cfg(),
        errors: ['删除运行期配置失败：' + renderError(error)],
        removed: [],
        fileRemoved: false,
      }
    }
    // DELETE /config 与 POST /config/reset 共用：删 enabled 时同步撤掉运行期覆盖。
    if (Array.isArray(keys)
      && keys.some((key) => typeof key === 'string' && key.trim() === 'enabled')
      && isPlainObject(result) && result.ok === true) {
      clearGlobalOverride()
    }
    return result
  }

  function subscribe(listener) {
    try {
      return runtimeConfig.subscribe(listener)
    } catch {
      return () => {}
    }
  }

  function sessionEnabled(sessionId) {
    return effectiveEnabled(sessionId)
  }

  function sessionOverridden(sessionId) {
    return hasSessionOverride(sessionId)
  }

  /** 会话状态存储是否可用（HTTP /state 的 sessionScoped 口径，不依赖具体 sessionId）。 */
  function sessionStateAvailable() {
    return sessionStoreOk && Boolean(sessionStore)
  }

  /** HTTP API 的会话级写入：失败不悄悄退回全局开关，而是如实报错。 */
  function setSessionState(sessionId, enabled) {
    if (!sessionStoreOk || !sessionStore) {
      return { ok: false, code: 'unavailable', reason: '会话状态存储不可用' }
    }
    if (typeof sessionId !== 'string' || sessionId.trim().length === 0) {
      return { ok: false, code: 'invalid', reason: 'sessionId 非法' }
    }
    try {
      const written = sessionStore.set(sessionId, enabled === true)
      if (!written) {
        return { ok: false, code: 'write_failed', reason: '会话状态写入失败（目录不可写？）' }
      }
      return { ok: true }
    } catch (error) {
      degrade('session-state-write', error, { session: sessionId })
      return { ok: false, code: 'write_failed', reason: renderError(error) }
    }
  }

  return {
    get config() {
      return cfg()
    },
    runtimeConfig,
    patchConfig,
    unsetConfig,
    subscribe,
    sessionEnabled,
    selfMode: selfModeActive,
    rootAgentOf,
    setAgentsService,
    rootSessionId,
    teamMode: teamModeOf,
    sessionOverridden,
    sessionStateAvailable,
    setSessionState,
    globalOverridden,
    text,
    teamAvailability: (context) => teamProbe(context),
    setTeamService,
    modelCatalog,
    modelCatalogAsync,
    effortCatalog: () => effortMetaSafe(),
    status: statusOf,
    runCommand,
    preExecute,
    onSubagentStart,
    onSubagentEnd,
    onSessionDisposed,
    onSessionEvent,
    postExecute,
    archiveChild,
    archiveIdle,
    waitForStartupScan: () => state.startupScan
      ?? Promise.resolve({ archived: 0, failed: 0, unresolved: 0 }),
    setWorkspaceRegistry,
    getSessionId,
    stats,
    readAudit,
    selfExecStats: (sessionId) => {
      try {
        const live = cfg()
        return selfExec.snapshot(sessionId, {
          runThreshold: live.selfExecRunThreshold,
          runWindowMs: Math.round(live.selfExecRunWindowMinutes * 60_000),
        })
      } catch {
        return selfExec.snapshot(sessionId)
      }
    },
    degrade,
    dispose,
    paths: {
      audit: audit?.filePath ?? null,
      sessionState: sessionStore?.filePath ?? null,
      config: runtimeConfig.filePath ?? null,
    },
  }
}

/** createLeaderRuntime 自身意外失败时的空操作运行期：保证 apply 绝不抛。 */
function createFallbackRuntime(config) {
  let cfg
  try {
    cfg = normalizeConfig(config)
  } catch {
    cfg = { enabled: false, order: 8000 }
  }
  return {
    config: cfg,
    text: () => '',
    modelCatalog: () => ({
      models: [],
      source: 'unavailable',
      enabled: false,
      selectionDisabled: true,
      defaultModel: null,
      degraded: true,
      effortSource: 'unavailable',
    }),
    modelCatalogAsync: async () => ({
      models: [],
      source: 'unavailable',
      enabled: false,
      selectionDisabled: true,
      defaultModel: null,
      degraded: true,
      effortSource: 'unavailable',
    }),
    effortCatalog: () => ({ source: 'unavailable' }),
    status: () => ({
      enabled: false,
      selfMode: false,
      source: 'default',
      lines: 0,
      order: cfg.order ?? 8000,
      isRoot: true,
      sessionScoped: false,
      activeCount: 0,
    }),
    runCommand: async () => ({
      kind: 'error',
      text: 'leader 运行期初始化失败，已降级为空操作；请检查 audit / 会话状态目录权限。',
    }),
    unsetConfig: () => ({
      ok: false,
      config: cfg,
      errors: ['运行期初始化失败'],
      removed: [],
      fileRemoved: false,
    }),
    preExecute: async (_exec, next) => (typeof next === 'function' ? next() : { kind: 'allow' }),
    onSubagentStart: () => {},
    onSubagentEnd: () => {},
    onSessionDisposed: () => {},
    onSessionEvent: () => {},
    postExecute: async (_exec, _result, next) => (typeof next === 'function' ? next() : { kind: 'accept' }),
    archiveChild: async () => ({ ok: false, reason: '运行期初始化失败' }),
    archiveIdle: async () => ({ archived: 0, failed: 0, unresolved: 0 }),
    waitForStartupScan: () => Promise.resolve({ archived: 0, failed: 0, unresolved: 0 }),
    setWorkspaceRegistry: () => {},
    getSessionId,
    selfExecStats: () => ({
      calls: 0,
      distinctPaths: 0,
      dispatched: 0,
      recordedPaths: 0,
      runHits: 0,
      runInWindow: 0,
      runThreshold: 3,
      runWindowMs: 600000,
      activeChildren: 0,
      graceUntil: 0,
      exempt: false,
      streak: 0,
      sequenceFlagged: false,
    }),
    stats: () => ({
      activeCount: 0,
      dispatchCount: 0,
      deniedCount: 0,
      deniesByGate: emptyDenyCounts(),
      subagentEnds: 0,
      avgSubagentMs: null,
      degradedCount: 1,
      abnormalEnds: 0,
      archivedCount: 0,
      trackedRuns: 0,
      globalEnabled: false,
      globalTouched: false,
    }),
    readAudit: () => [],
    patchConfig: () => ({ ok: false, config: cfg, errors: ['运行期初始化失败'] }),
    subscribe: () => () => {},
    sessionEnabled: () => false,
    selfMode: () => false,
    sessionOverridden: () => false,
    sessionStateAvailable: () => false,
    setSessionState: () => ({ ok: false, code: 'unavailable', reason: '运行期初始化失败' }),
    globalOverridden: () => false,
    degrade: () => {},
    teamMode: () => null,
    setAgentsService: () => {},
    rootSessionId: () => null,
    dispose: () => {},
    paths: { audit: null, sessionState: null, config: null },
  }
}

/**
 * 插件入口：注册 section，并可选接入 /leader 命令、pre-execute 门禁、
 * subagent 生命周期、workspaceRegistry 归档与宿主 HTTP API。全部 fail-open。
 * @param {object} ctx cordis 上下文。
 * @param {object} [config] cordis.patch.yml 的插件配置。
 * @returns {ReturnType<typeof createLeaderRuntime>} 运行期（便于测试与状态断言）。
 */
export function apply(ctx, config = {}) {
  let runtime
  try {
    runtime = createLeaderRuntime({ ctx, config })
  } catch (error) {
    // 初始化失败不能静默：写一份可核对的文件，便于重启后定位。
    try {
      const dir = join(homeDir(), 'dsh-leader')
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'init-error.log'), new Date().toISOString() + ' ' + (error && error.stack ? error.stack : String(error)) + '\n', 'utf8')
    } catch {
      // 诊断文件写失败也不阻断加载
    }
    runtime = createFallbackRuntime(config)
  }
  const safely = (label, fn) => {
    try {
      fn()
    } catch (error) {
      try {
        runtime.degrade(label, error)
      } catch {
        // 连降级记录都失败也不能抛：apply 不得让宿主加载失败
      }
    }
  }

  safely('section', () => {
    if (!ctx || typeof ctx.effect !== 'function' || typeof ctx.systemPrompt?.section !== 'function') {
      throw new Error('systemPrompt 服务不可用')
    }
    ctx.effect(() => {
      let disposeSection = null
      let lastOrder = null
      // order 读实时配置：UI 改 order 后重挂一次 section（文本回调本来就是实时的）。
      const mountSection = () => {
        const order = runtime.config.order
        if (disposeSection) {
          try {
            disposeSection()
          } catch {
            // 旧注册注销失败不影响新注册
          }
          disposeSection = null
        }
        lastOrder = order
        disposeSection = ctx.systemPrompt.section({
          name: SECTION_NAME,
          order,
          interpolate: false,
          text: runtime.text,
        })
      }
      mountSection()
      const unsubscribe = runtime.subscribe(() => {
        if (runtime.config.order === lastOrder) return
        try {
          mountSection()
        } catch {
          // 重挂失败保留旧 section，绝不把异常抛进配置写入链路
        }
      })
      return () => {
        unsubscribe()
        if (disposeSection) {
          try {
            disposeSection()
          } catch {
            // 卸载失败不影响其余清理
          }
          disposeSection = null
        }
      }
    }, 'dsh-leader: root-session protocol section')
  })

  safely('team-service', () => {
    // 团队开关服务是可选的：inject 命中就缓存实例，没装 agent-team 插件也不影响加载。
    if (!ctx || typeof ctx.inject !== 'function') return
    ctx.inject(['agentTeams'], (child) => {
      try {
        runtime.setTeamService(child?.agentTeams)
      } catch {
        // 取不到就继续走 ctx.get 兜底
      }
    })
    ctx.inject(['agents'], (child) => {
      try {
        runtime.setAgentsService(child?.agents)
      } catch {
        // 取不到就继续走 ctx.get('agents') 兜底
      }
    })
  })

  safely('http-api', () => {
    // 0.5.3：宿主连接层准入（写路由先问 requestRejection）。服务可选：inject 命中就缓存，
    // 没装 / 取不到 / 抛错都 fail-open，由 http-api.js 退回原有自我保护。
    let connectionService = null
    const captureConnection = (child) => {
      try {
        const candidate = child?.connection
          || (typeof child?.get === 'function' ? child.get('connection') : undefined)
        if (candidate && typeof candidate.requestRejection === 'function') connectionService = candidate
      } catch {
        // 取不到就走 fail-open
      }
    }
    try {
      if (typeof ctx?.inject === 'function') ctx.inject(['connection'], captureConnection)
      else captureConnection(ctx)
    } catch {
      // inject 失败不影响 HTTP API 注册
    }
    // Reflect.get 兜底：宿主把 connection 挂在 ctx 上但 inject 不可用时仍能取到。
    try {
      if (!connectionService && ctx) {
        const fallback = Reflect.get(ctx, 'connection')
        if (fallback && typeof fallback.requestRejection === 'function') connectionService = fallback
      }
    } catch {
      // fail-open
    }
    // m3：webServer 未就绪的 degraded 只记一次（宿主可能在就绪前反复触发同一个 inject 回调）。
    let warned = false
    const api = createHttpApi({
      runtime,
      protocol: {
        read: protocolStatus,
        path: () => overridePath(),
        backupPath: () => protocolBackupPath(),
      },
      rejectWrite: (request) => {
        // 0.2.2-rc.2 起宿主已移除 connection.requestRejection：这里是有 guard 的空转，
        // 保留只为更旧宿主的 fail-open 兼容，不要当成有效校验。
        const service = connectionService
        if (!service || typeof service.requestRejection !== 'function') return undefined
        try {
          return service.requestRejection(request)
        } catch {
          return undefined
        }
      },
    })
    runtime.httpApi = api
    const mount = (host) => {
      const webServer = host && (host.webServer
        || (typeof host.get === 'function' ? host.get('webServer') : undefined))
      if (!webServer || typeof webServer.register !== 'function') {
        // m3：宿主可能在 webServer 就绪前反复触发同一个回调；只记一次，避免刷满 degraded。
        if (!warned) {
          warned = true
          runtime.degrade('http-api', new Error('webServer 服务不可用，宿主 HTTP API 已跳过'))
        }
        return
      }
      const register = () => webServer.register(api.route)
      if (typeof host.effect === 'function') host.effect(register, 'dsh-leader: http api')
      else register()
    }
    // apply 期 webServer 往往还没就绪：优先 inject，桩 ctx 没有 inject 时直接尝试。
    if (typeof ctx?.inject === 'function') ctx.inject(['webServer'], mount)
    else mount(ctx)
  })

  safely('commands', () => {
    const register = (host) => {
      if (!host || typeof host.commands?.register !== 'function') return
      host.effect(() => host.commands.register({
        name: COMMAND_NAME,
        description: 'Leader 合同：status / show / on / off / close / reset',
        input: { hint: '[status|show|on|off|close <agent>|close --idle|reset [--scopes]]' },
        handler: (invocation) => runtime.runCommand(invocation),
      }), 'dsh-leader: /leader command')
    }
    if (typeof ctx?.inject === 'function') ctx.inject(['commands'], (child) => register(child))
    else register(ctx)
  })

  safely('workspaceRegistry', () => {
    const bind = (host) => {
      if (!host || typeof host.effect !== 'function') return
      if (!host.workspaceRegistry) return
      host.effect(() => {
        runtime.setWorkspaceRegistry(host.workspaceRegistry)
        return () => runtime.setWorkspaceRegistry(null)
      }, 'dsh-leader: workspace registry')
    }
    if (typeof ctx?.inject === 'function') ctx.inject(['workspaceRegistry'], (child) => bind(child))
    else bind(ctx)
  })

  safely('pre-execute', () => {
    if (!ctx || typeof ctx.on !== 'function' || typeof ctx.effect !== 'function') return
    ctx.effect(
      () => ctx.on('tools/pre-execute', (exec, next) => runtime.preExecute(exec, next)),
      'dsh-leader: dispatch gate',
    )
  })

  safely('subagent-start', () => {
    if (!ctx || typeof ctx.on !== 'function' || typeof ctx.effect !== 'function') return
    ctx.effect(
      () => ctx.on('subagent/start', (info) => runtime.onSubagentStart(info)),
      'dsh-leader: subagent start',
    )
  })

  safely('subagent-end', () => {
    if (!ctx || typeof ctx.on !== 'function' || typeof ctx.effect !== 'function') return
    ctx.effect(
      () => ctx.on('subagent/end', (info) => runtime.onSubagentEnd(info)),
      'dsh-leader: subagent end',
    )
  })

  safely('session-disposed', () => {
    if (!ctx || typeof ctx.on !== 'function' || typeof ctx.effect !== 'function') return
    ctx.effect(
      () => ctx.on('session/disposed', (session) => runtime.onSessionDisposed(session)),
      'dsh-leader: session disposed',
    )
  })

  safely('post-execute', () => {
    // m3：永远注册，开关由 postExecute 内部按实时 cfg 判定——apply 期短路会让运行期改配置静默无效。
    if (!ctx || typeof ctx.on !== 'function' || typeof ctx.effect !== 'function') return
    ctx.effect(
      () => ctx.on('tools/post-execute', (exec, result, next) => runtime.postExecute(exec, result, next)),
      'dsh-leader: team retire observer',
    )
  })

  safely('team-member-events', () => {
    // m3：永远注册；onSessionEvent 内部按实时 cfg().teamArchiveOnRetire 判定，默认零副作用。
    if (!ctx || typeof ctx.on !== 'function' || typeof ctx.effect !== 'function') return
    ctx.effect(
      () => ctx.on('session/event', (session, event) => runtime.onSessionEvent(session, event)),
      'dsh-leader: team member map',
    )
  })

  safely('dispose', () => {
    // F6：插件卸载时清掉全部自动归档计时器，避免泄漏。
    if (!ctx || typeof ctx.effect !== 'function') return
    ctx.effect(() => () => runtime.dispose(), 'dsh-leader: dispose')
  })

  return runtime
}
