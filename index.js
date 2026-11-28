/**
 * dsh-leader — 根会话主代理的 Leader 合同（v0.2 beta1）。
 *
 * 三条通道（docs/PLAN-v0.2.md §0）：
 * 1. systemPrompt.section 注入：只对根会话注入；子代理与嵌套会话跳过。
 * 2. 事件观测：subagent/start|end 记账（0 token）；watchdog 自维护 unref 计时器。
 * 3. tools/pre-execute 调用级审计/软拒：读 exec.arguments.prompt 并解析 [ROUTE] 头；
 *    不改写参数、不摘工具、不冒充物理限制（PLAN §4.3 / §7）。
 *    同一 hook 内还有「主代理自我执行检测」（docs/SELF-EXEC-DESIGN.md）：根会话未派活时
 *    累计两条线——变更路径（selfExecCheck，默认 enforce）与连续读/跑（selfExecReadRun，默认 audit）；
 *    两条线各有独立配置，audit 记账 / enforce 触线即拒。
 *    另有「派活默认模型接管」（0.3，docs/DISPATCH-MODEL.md）：dispatchModel / dispatchEffort 非空时
 *    在合同末尾追加接管段，dispatchModelRequired 决定 [ROUTE] 缺声明/写错时记账还是拒。
 *    另有「活跃子代理上限」（0.3，docs/DISPATCH-CAP.md）：dispatchCapMode 决定本会话活跃子代理
 *    达到 maxActiveSubagents 时，新建派活是记账放行（audit）还是直接拒（enforce）。
 *    W3：上限不再永久缓存——宿主 settings.describe() 每次都读实时配置，门禁/状态读按 5s TTL 重探；
 *    读不到宿主值时回退 config 镜像值并如实标注来源（capSource）。
 *    W1：模型声明了思考档位（宿主 llm.resolveModelInfo → reasoning.efforts）时，[ROUTE]/实际参数的
 *    effort 必须落在声明内；读不到声明就按未声明处理，绝不编造可选档位。
 * 4. 宿主 HTTP API（beta2）：/dsh-leader/api/* 提供状态、运行期配置、协议文本、会话开关；
 *    webServer 缺失时只跳过并记 degraded，不影响其余通道。
 * 5. 团队开关提醒（docs/TEAM-FALLBACK.md）：systemPrompt 注入时用 agentTeams.isEnabled(agent)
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
import { auditLogPath, createAuditLog } from './lib/audit.js'
import { createRuntimeConfig } from './lib/runtime-config.js'
import { createHttpApi } from './lib/http-api.js'
import { createSessionStore, dshHome } from './lib/session-state.js'
import { parseDispatchHeader } from './lib/route.js'
import {
  appendDispatchDefaults,
  dispatchDeclarationIssues,
  resolveDispatchDefaults,
} from './lib/dispatch-defaults.js'
import { DISPATCH_TOOLS, SELF_EXEC_EVENT, createSelfExecTracker } from './lib/self-exec.js'
import {
  appendTeamNotice,
  isTeamToolName,
  probeTeamAvailability,
  resolveTeamService,
} from './lib/team-availability.js'
import { createScopeRegistry, normalizeScope, overlaps, PUBLIC_FILES } from './lib/slices.js'
import { planWaves } from './lib/capacity.js'

export const name = 'dsh-leader'
export const inject = ['systemPrompt']
export const SECTION_NAME = 'dsh-leader:protocol'

/** /leader 命令名（宿主要求小写，不带斜杠）。 */
export const COMMAND_NAME = 'leader'

/**
 * 三个派活工具：只有它们的 prompt 参数参与 [ROUTE] 门禁（PLAN §4.3）。
 * 定义在 lib/self-exec.js（分类器也用它），这里再导出，保持单一事实来源。
 */
export { DISPATCH_TOOLS }

/** 工具签名里带 provider/model/reasoning_effort 的派活工具（实际参数只能核对这些）。 */
export const MODEL_ARG_TOOLS = Object.freeze(['subagent'])

/** 派活合同引用（deny reason 里指回合同）。 */
export const ROUTE_CONTRACT_REF = 'docs/PLAN-v0.2.md §4.3'

/** 变更路径线（selfExecCheck）关闭方式提示；设置页控件随下个版本提供。 */
export const SELF_EXEC_SWITCH_HINT = '可运行 /leader off，或改 $DSH_HOME/dsh-leader/config.json / '
  + 'PATCH /dsh-leader/api/config（body {"selfExecCheck":"off"}）关闭拦截；设置页控件随下个版本提供。'

/** 连续读/跑线（selfExecReadRun）关闭方式提示——两键分开，别让用户改错。 */
export const SELF_EXEC_READ_RUN_SWITCH_HINT = '可运行 /leader off，或改 $DSH_HOME/dsh-leader/config.json / '
  + 'PATCH /dsh-leader/api/config（body {"selfExecReadRun":"off"}）关闭拦截；设置页控件随下个版本提供。'

/** 团队退役可观测点：AgentTeams 的移除成员工具（MCP 工具名，按包含匹配）。 */
export const TEAM_RETIRE_TOOL = 'agent_teams_remove_member'

/** 宿主 settings 里「活跃子代理上限」的命名空间与字段（D2 核实：ctx.get('settings').describe()）。 */
export const HOST_CAP_NAMESPACE = 'subagent'
export const HOST_CAP_FIELD = 'maxActiveSubagents'

/**
 * 宿主上限重探间隔（W3）：settings.describe() 每次调用都按实时配置重建描述符
 * （dsh-settings/src/index.ts:302），所以重探能看到运行期改动；5s 内复用上一次结果，避免每次门禁都扫全量表单。
 */
export const HOST_CAP_TTL_MS = 5_000

/**
 * 把 dispatchModel / [ROUTE] model 切成 { provider, model }：
 * 'provider/model' → 两段；裸 'model' → provider=null。与 official 设置里
 * allowedModels 的写法同口径（第一段是 provider）。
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

/**
 * 从宿主 settings 服务读活跃子代理上限（D2）。
 * 形状：describe() → [{ ns, value }]，取 ns==='subagent' 的 value.maxActiveSubagents。
 * 读不到（无 ctx.get / 无 settings / describe 抛错 / 没有该 ns）或非法（非正整数）→ null。
 * 纯读、永不抛。
 */
export function readHostSubagentCap(ctxLike) {
  try {
    if (!ctxLike || typeof ctxLike.get !== 'function') return null
    let service = null
    for (const strict of [true, false]) {
      try {
        service = ctxLike.get('settings', strict)
        if (service) break
      } catch {
        // 单个取法失败不影响下一个取法
      }
    }
    if (!service || typeof service.describe !== 'function') return null
    const entries = service.describe()
    if (!Array.isArray(entries)) return null
    for (const entry of entries) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
      if (entry.ns !== HOST_CAP_NAMESPACE) continue
      const value = entry.value
      const cap = value && typeof value === 'object' && !Array.isArray(value)
        ? value[HOST_CAP_FIELD]
        : null
      return Number.isInteger(cap) && cap > 0 ? cap : null
    }
    return null
  } catch {
    return null
  }
}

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
const MAX_TIMER_MS = 2_147_483_647
/** F2：已归档 childId 的内存集合上限（只用于去重，超出淘汰最早记录）。 */
const MAX_ARCHIVED_CHILDREN = 200

/** run 滑窗镜像的会话数上限（与 lib/self-exec.js 的 maxSessions 默认值一致）。 */
const MAX_RUN_WINDOW_SESSIONS = 200

/**
 * 拒绝分账的固定分类键（0.3.0 / D1，docs/STATS.md）：与 audit.jsonl 事件名一一对应。
 * /state.stats.deniesByGate 恒给全五键（含 0），UI 不必判缺键。
 */
export const DENY_GATES = Object.freeze([
  'route-gate',
  'slice-conflict',
  'self-execution',
  'dispatch-cap',
  'model-check',
])

/** 五键全 0 的拒绝分账（只增不改：形状固定）。 */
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
 * 把一次派活解析结果收敛成登记项：
 * - 有 [SLICE-n] 时，每个切片一条（owner 取自切片，缺失时用 slice#turn-id 兜底）；
 * - 只有 [ROUTE] 写入范围时，按 route#turn 登记一条。
 */
function collectDeclarations(parsed, turn) {
  const declarations = []
  for (const slice of parsed?.slices ?? []) {
    if (typeof slice?.scope !== 'string' || !slice.scope.trim()) continue
    const owner = asString(slice.owner)?.trim() || 'slice#' + turn + '-' + slice.id
    declarations.push({ owner, scopes: [slice.scope], source: 'slice', sliceId: slice.id })
  }
  if (declarations.length === 0) {
    const routeScope = parsed?.route?.writeScope
    const scopes = splitScopeList(routeScope)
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

function denyReason(errors) {
  const detail = Array.isArray(errors) && errors.length > 0
    ? errors.slice(0, 3).join('；')
    : '未提供可解析的 [ROUTE] 头'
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
    + '也可运行 /leader reset 清空本会话计数后重试；'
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
    + '也可运行 /leader reset 清空本会话计数后重试；'
    + SELF_EXEC_READ_RUN_SWITCH_HINT
    + '本插件只做调用级软拒：不改写参数、不摘工具，也不冒充物理限制。'
}

function sliceDenyReason(conflicts) {
  const detail = conflicts.slice(0, 3).map((conflict) => conflictReason(conflict)).join('；')
  return 'leader 驳回：切片写入范围与已登记 owner 冲突（合同 docs/PLAN-v0.2.md §4.4）。'
    + detail + '。已派出的不撤销；请改为互不相交的 scope，或复用已有 owner。'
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
  const registry = createScopeRegistry({ now: clock })
  // 注入运行期时钟：滑窗与派活宽限都用同一个 now（测试可注入假时钟）。
  const selfExec = createSelfExecTracker({ now: clock })
  const state = {
    globalEnabled: cfg().enabled,
    globalTouched: false,
    activeCount: 0,
    activeCountsByParent: new Map(),
    currentRootSessionId: null,
    // D2/W3：宿主 settings 上限的探测结果（5s TTL，不永久缓存；每次门禁/状态读都可能重探）。
    capProbe: { value: null, at: 0, probed: false, fallbackNotified: false },
    runGeneration: 0,
    dispatchCount: 0,
    deniedCount: 0,
    // 拒绝分账（D1）：与 audit 事件名一一对应；/state.stats.deniesByGate 固定五键。
    deniesByGate: emptyDenyCounts(),
    // 子代理结束记账（D1）：avgSubagentMs 的分子/分母；只统计本进程内真实结束。
    subagentEnds: 0,
    subagentMsTotal: 0,
    // run 滑窗镜像（D1）：self-exec.js 窗口内放行时刻，只用于 deny 理由的「距释放」。
    runHitsBySession: new Map(),
    degradedCount: 0,
    watchdogAlerts: 0,
    abnormalEnds: 0,
    archivedCount: 0,
    lastActivityAt: clock(),
    watchdogAlarmed: false,
    runs: new Map(),
    completedRuns: new Map(),
    // F2：按 childId 记已归档集合与待执行的自动归档 timer，三条归档路径共用。
    archivedChildren: new Set(),
    archiveTimers: new Map(),
    archiveInFlight: new Map(),
    lastSliceCount: new Map(),
    teamMembers: new Map(),
    teamNotes: new Set(),
    workspaceRegistry: null,
    timers: new Set(),
    disposed: false,
    startupScanDone: false,
    startupScan: null,
  }

  /**
   * D2/W3：探一次宿主 settings 的上限。宿主 settings.describe() 每次调用都按实时配置重建
   * （dsh-settings/src/index.ts:302），所以重探能看到运行期改动；按 5s TTL 复用上一次结果。
   * 读不到 → 返回 null，由 resolveDispatchCap 回退 config 镜像值；若此前读到过宿主值，
   * 记一次 degraded（同一段「丢失」只记一次，恢复后重置）。
   * @param {boolean} [force] 跳过 TTL 强制重探（测试/诊断用）。
   */
  function probeHostCap(force = false) {
    const stamp = clock()
    const age = state.capProbe.at === 0 ? Number.POSITIVE_INFINITY : stamp - state.capProbe.at
    if (!force && state.capProbe.probed && age >= 0 && age < HOST_CAP_TTL_MS) {
      return state.capProbe.value
    }
    const previous = state.capProbe.value
    let value = null
    try {
      value = readHostSubagentCap(options.ctx)
    } catch {
      value = null
    }
    state.capProbe.at = stamp
    state.capProbe.probed = true
    state.capProbe.value = value
    if (value !== null) {
      state.capProbe.fallbackNotified = false
      return value
    }
    if (previous !== null && state.capProbe.fallbackNotified !== true) {
      state.capProbe.fallbackNotified = true
      degrade(
        'dispatch-cap-host',
        new Error('宿主 settings 的 subagent.maxActiveSubagents 由可读变为读不到：回退 config.maxActiveSubagents 镜像值。'),
      )
    }
    return null
  }

  /**
   * 上限明细（D2/W3 + 插件并发限额）：
   *   hostLimit   = 宿主 settings 值；读不到回退 config.maxActiveSubagents（宿主默认 8 的镜像）
   *   pluginLimit = concurrencyLimit ?? null（null = 跟随宿主上限）
   *   effective   = min(hostLimit, pluginLimit ?? hostLimit) —— 插件限额不得高于宿主上限
   * @returns {{ effective: number, hostLimit: number, hostSource: 'host-settings'|'config',
   *   configured: number, pluginLimit: number|null, clamped: boolean }}
   */
  function dispatchCapDetail() {
    const hostValue = probeHostCap()
    const configuredRaw = cfg().maxActiveSubagents
    const configured = Number.isInteger(configuredRaw) && configuredRaw > 0 ? configuredRaw : 8
    const hostKnown = Number.isInteger(hostValue) && hostValue > 0
    const hostLimit = hostKnown ? hostValue : configured
    const pluginRaw = cfg().concurrencyLimit
    const pluginLimit = Number.isInteger(pluginRaw) && pluginRaw > 0 ? pluginRaw : null
    const effective = pluginLimit === null ? hostLimit : Math.min(hostLimit, pluginLimit)
    return {
      effective,
      hostLimit,
      hostSource: hostKnown ? 'host-settings' : 'config',
      configured,
      pluginLimit,
      clamped: pluginLimit !== null && pluginLimit > hostLimit,
    }
  }

  /**
   * 生效的活跃子代理上限（D2/W3）：宿主真值（读不到则 config 镜像）先被插件限额 clamp，
   * 门禁与容量计算都用这个值；source 始终标宿主值来源（host-settings / config）。
   */
  function resolveDispatchCap() {
    const detail = dispatchCapDetail()
    return { limit: detail.effective, source: detail.hostSource, configured: detail.configured }
  }

  probeHostCap()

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

  function touch() {
    state.lastActivityAt = clock()
    state.watchdogAlarmed = false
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

  /** 是否有非空的 UI 配置补丁层（状态来源展示用）。 */
  function configOverridden() {
    try {
      return runtimeConfig.overridden() === true
    } catch {
      return false
    }
  }

  function hasSessionOverride(sessionId) {
    if (!sessionStoreOk || !sessionId) return false
    try {
      return sessionStore.list().some((entry) => entry.sessionId === sessionId)
    } catch (error) {
      degrade('session-state-list', error, { session: sessionId })
      return false
    }
  }

  function statusOf(sessionId, isRoot) {
    if (isRoot === true && sessionId) rememberRootSessionId(sessionId)
    const enabled = effectiveEnabled(sessionId)
    const config = cfg()
    const source = hasSessionOverride(sessionId) || state.globalTouched || configOverridden()
      ? 'override'
      : 'default'
    const text = enabled && isRoot === true ? appendDispatchDefaults(protocolText(), config) : ''
    return {
      enabled,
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
      if (!effectiveEnabled(sessionId)) return ''
      // 0.3：未接管默认模型时原样返回合同（逐字不变）；接管后才在末尾追加接管段。
      const base = appendDispatchDefaults(protocolText(), cfg())
      // 团队开关提醒：宿主开关关着就追加 1 行提示；开着时逐字不变（teamNotice=off 等于升级前）。
      return appendTeamNotice(base, teamProbe(context), cfg())
    } catch {
      return ''
    }
  }

  function setGlobal(enabled) {
    state.globalEnabled = enabled === true
    state.globalTouched = true
  }

  /** 会话级写优先；拿不到 session id 或写失败时退回全局运行期开关。 */
  function applyEnabled(enabled, sessionId) {
    if (sessionId && sessionStoreOk) {
      try {
        if (sessionStore.set(sessionId, enabled)) return { scoped: true }
      } catch (error) {
        degrade('session-state-write', error, { session: sessionId })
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

  /** 本会话真实声明数：优先已登记 scope 数，其次最近一次派活的切片数；都没有返回 null。 */
  function sessionSliceCount(sessionId) {
    let scopeCount = 0
    try {
      const bucket = registry.snapshot().sessions.find((row) => row.sessionId === sessionKeyOf(sessionId))
      if (bucket) scopeCount = bucket.entries.reduce((total, entry) => total + entry.scopes.length, 0)
    } catch (error) {
      degrade('capacity-snapshot', error)
    }
    if (scopeCount > 0) return scopeCount
    const last = state.lastSliceCount.get(sessionKeyOf(sessionId))
    return Number.isInteger(last) && last > 0 ? last : null
  }

  /** 容量/波次（PLAN §4.5）：只读展示，不占槽位、不拦派活；maxActiveOverride 传生效上限（D2）。 */
  function capacityPlan(sliceCount, maxActiveOverride) {
    try {
      const config = cfg()
      // 没显式传生效上限时也按 clamp 后的生效值算，别退回被限额压住的配置值。
      const maxActive = Number.isInteger(maxActiveOverride) && maxActiveOverride > 0
        ? maxActiveOverride
        : resolveDispatchCap().limit || config.maxActiveSubagents
      return planWaves({
        sliceCount,
        groupSize: config.sliceGroupSize,
        maxActive,
        reserve: 2,
      })
    } catch (error) {
      degrade('capacity', error)
      return {
        fits: false,
        reason: '容量计算失败',
        workersPerWave: 0,
        verifiersPerWave: 0,
        waves: 0,
      }
    }
  }

  function renderStatus(sessionId, isRoot) {
    const json = statusOf(sessionId, isRoot)
    const cap = resolveDispatchCap()
    const maxActive = cap.limit
    const capOrigin = cap.source === 'host-settings' ? '宿主设置' : '配置文件'
    const sliceCount = sessionSliceCount(sessionId)
    const capacity = sliceCount === null ? null : capacityPlan(sliceCount, maxActive)
    const capacityLine = sliceCount === null
      ? '  容量：活跃 ' + json.activeCount + '/' + maxActive
        + '；切片数 -；每波 -（reserve 2）'
      : capacity.fits
        ? '  容量：活跃 ' + json.activeCount + '/' + maxActive
          + '；切片数 ' + sliceCount
          + '；每波 ' + capacity.workersPerWave + ' worker + ' + capacity.verifiersPerWave
          + ' verifier（reserve 2）'
        : '  容量：无可行解（' + (capacity.reason ?? '未知') + '）；切片数 ' + sliceCount
    return [
      'Leader 合同状态',
      '  开关：' + (json.enabled ? '开' : '关') + '（来源：' + json.source + '）',
      '  会话：' + (json.isRoot ? '根会话' : '非根会话（不注入）')
        + '；sessionScoped=' + json.sessionScoped,
      '  注入文本：' + json.lines + ' 行；order=' + json.order,
      '  活跃子代理：' + json.activeCount,
      '  派活上限：' + maxActive + '（' + (cfg().dispatchCapMode === 'audit' ? 'audit：只记账' : 'enforce：达上限拒新建')
        + '；来源：' + capOrigin
        + (Number.isInteger(cfg().concurrencyLimit) ? '；插件限额 ' + cfg().concurrencyLimit : '')
        + '）',
      '  watchdog：告警 ' + state.watchdogAlerts + '；异常结束 ' + state.abnormalEnds,
      capacityLine,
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

  /** best-effort 落盘：只写带 session id 的记录；失败只 degraded，不抛。 */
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

  function onSubagentStart(info) {
    touch()
    try {
      if (!isPlainObject(info)) return
      const childSessionId = asString(info.id)
      const parentSessionId = asString(info.parentSessionId)
      let runId = asString(info.runId)
      if (runId) {
        const existing = state.runs.get(runId) ?? state.completedRuns.get(runId)
        if (existing) {
          const duplicate = existing.id === childSessionId && existing.parentSessionId === parentSessionId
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
      state.activeCount += 1
      changeParentActiveCount(parentSessionId, 1)
      record({
        event: 'subagent-start',
        runId,
        id: childSessionId,
        parentSessionId,
        provider: run.provider,
      })
      persistRuns()
    } catch (error) {
      degrade('subagent-start', error)
    }
  }

  function onSubagentEnd(info) {
    touch()
    try {
      if (!isPlainObject(info)) return
      const resolution = findRunForEnd(info)
      const stopReason = asString(info.stopReason) ?? 'unknown'
      const run = resolution.run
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
      if (childId) scheduleArchive(childId, runId, run.generation)
      persistRuns()
    } catch (error) {
      degrade('subagent-end', error)
    }
  }

  /** 会话关闭时机（PLAN §4.6）：归档该会话已跟踪的直接子代理，不归档会话自身（避免误隐藏主会话）。 */
  function onSessionDisposed(session) {
    try {
      const sessionId = asString(session?.id) ?? asString(session?.header?.id)
      if (!sessionId) return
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

  /** team/member 事件是团队退役时 name → session id 的映射来源（仅在 teamArchiveOnRetire 时注册）。 */
  function onSessionEvent(session, event) {
    try {
      if (!isPlainObject(event) || event.type !== 'team/member') return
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
      if (cfg().teamArchiveOnRetire && tool && tool.includes(TEAM_RETIRE_TOOL)
        && result?.isError === false) {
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

  function startWatchdog() {
    // 阈值每个 tick 重新读：UI 改 watchdog.* 后无需重启（轮询粒度取创建时的值）。
    const initialSilent = Number(cfg().watchdog?.silentMinutes)
    const tickMs = Number.isFinite(initialSilent) && initialSilent > 0
      ? Math.min(60_000, Math.max(1_000, Math.floor((initialSilent * 60_000) / 2)))
      : 60_000
    const timer = setInterval(() => {
      try {
        if (state.disposed) return
        const watchdog = cfg().watchdog
        if (!watchdog?.enabled || !(Number(watchdog.silentMinutes) > 0)) {
          state.watchdogAlarmed = false
          return
        }
        const silentMs = Number(watchdog.silentMinutes) * 60_000
        const activeCount = activeCountForParent(state.currentRootSessionId)
        if (activeCount <= 0) {
          state.watchdogAlarmed = false
          return
        }
        const idleMs = clock() - state.lastActivityAt
        if (idleMs < silentMs || state.watchdogAlarmed) return
        state.watchdogAlarmed = true
        state.watchdogAlerts += 1
        record({
          event: 'watchdog',
          kind: 'silent',
          activeCount,
          silentMinutes: watchdog.silentMinutes,
          idleMs,
        })
      } catch {
        // 定时器回调内绝不抛
      }
    }, tickMs)
    if (typeof timer.unref === 'function') timer.unref()
    state.timers.add(timer)
    return () => {
      clearInterval(timer)
      state.timers.delete(timer)
    }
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
   * 活跃子代理上限（docs/DISPATCH-CAP.md）：
   * - 只数本会话（派活发起方的 session id）名下的活跃直接子代理，口径与 /leader status 一致
   *   （依赖宿主 subagent/start 带 parentSessionId；不带的 start 不占任何会话的槽）；
   * - 低于上限直接放行；dispatchCapMode=enforce 拒这一次新建，audit 只记 dispatch-cap 后放行；
   * - 只拦新建派活（subagent / subagent_fork / subagent_omp）；send_message 复用不受限。
   */
  function dispatchCapGate(tool, sessionId) {
    try {
      if (typeof sessionId !== 'string' || sessionId.length === 0) return null
      const live = cfg()
      const cap = dispatchCapDetail()
      const limit = cap.effective
      if (!Number.isInteger(limit) || limit <= 0) return null
      const active = activeCountForParent(sessionId)
      if (active < limit) return null
      const mode = live.dispatchCapMode === 'audit' ? 'audit' : 'enforce'
      const denied = mode === 'enforce'
      if (denied) noteDeny('dispatch-cap')
      record({
        event: 'dispatch-cap',
        gate: mode,
        tool,
        session: sessionId,
        ok: !denied,
        denied,
        active,
        limit,
        capSource: cap.hostSource,
        configuredLimit: cap.configured,
        hostLimit: cap.hostLimit,
        pluginLimit: cap.pluginLimit,
        totalActive: state.activeCount,
      })
      return denied ? { kind: 'deny', reason: dispatchCapDenyReason(active, cap) } : null
    } catch (error) {
      degrade('dispatch-cap', error)
      return null
    }
  }

  /** 达上限的拒绝理由：写明插件限额 / 宿主上限与 active，给可执行出路，并点明 /leader reset 不放宽此门。 */
  function dispatchCapDenyReason(active, detail) {
    const origin = detail.hostSource === 'host-settings' ? '宿主设置' : '配置文件'
    const scope = detail.pluginLimit === null
      ? '宿主上限 ' + detail.hostLimit
      : '插件限额 ' + detail.pluginLimit + ' / 宿主上限 ' + detail.hostLimit
    return '活跃子代理已达上限 ' + detail.effective + '（' + scope + '；来源：' + origin
      + '；本会话活跃 ' + active + '/' + detail.effective + '）：不再新建。'
      + '请 send_message 复用已有子代理，或 /leader close 关闭空闲的再派；'
      + (detail.hostSource === 'host-settings'
        ? '宿主设置（设置 → 子代理 → 最大活跃子代理数；settings 的 subagent.maxActiveSubagents）才是硬容量，'
          + '插件限额不得高于它；宿主值 5 秒内跟随。'
        : '确需扩容：宿主设置可读时以宿主为准；读不到时改 $DSH_HOME/dsh-leader/config.json 的 '
          + 'maxActiveSubagents（或 PATCH /dsh-leader/api/config），它只是宿主默认值 8 的镜像。')
      + '/leader reset 不适用此门：它只重置会话开关，不释放名额、也不改上限。'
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
      // 非派活工具先过「主代理自我执行」检测；派活本身不是变更类调用，不会被它卡住。
      // 载荷里调派活工具的 run_code 在 classifySelfExec 里归类 dispatch，同样不计数、不被拦。
      if (!DISPATCH_TOOLS.includes(tool)) {
        const denied = selfExecGate(exec, tool, sessionId)
        return denied ?? await passThrough()
      }

      // F1：合同关闭后彻底不管（连 audit 都不记）。
      if (!effectiveEnabled(sessionId)) return await passThrough()
      // 活跃子代理上限：达到上限时不再新建；与 routeGate 无关，routeGate=off 也照拦。
      const capDenied = dispatchCapGate(tool, sessionId)
      if (capDenied) return capDenied
      const liveCfg = cfg()
      const gate = liveCfg.routeGate
      const defaultsMode = typeof liveCfg.dispatchModelRequired === 'string'
        ? liveCfg.dispatchModelRequired
        : 'off'
      // routeGate 与默认模型接管都关：零解析、零记账（与原版行为逐字一致）。
      if (gate === 'off' && defaultsMode === 'off') {
        noteDispatchAttempt(sessionId)
        return await passThrough()
      }

      touch()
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
            return { kind: 'deny', reason: denyReason(parsed.errors) }
          }
        }
        // [ROUTE] 整个缺失时，默认模型接管仍按「声明全缺」处理。
        const missing = defaultsMode === 'off' ? [] : [
          ...dispatchDeclarationIssues(null, liveCfg),
          ...actualDispatchIssues(null, args, liveCfg, tool),
        ]
        if (missing.length > 0) {
          const denied = defaultsMode === 'enforce'
          if (denied) noteDeny('model-check')
          record({
            event: 'dispatch',
            gate,
            tool,
            session: sessionId,
            turn,
            ok: !denied,
            denied,
            dispatchDefaults: dispatchDefaultsPayload(liveCfg, missing),
          })
          if (denied) return { kind: 'deny', reason: dispatchEnforcementReason(missing, liveCfg) }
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

      // 0.3：默认模型接管对账——[ROUTE] 必须按 dispatchModel / dispatchEffort 写。
      const defaultsIssues = defaultsMode === 'off'
        ? []
        : [
          ...dispatchDeclarationIssues(parsed.route, liveCfg),
          ...actualDispatchIssues(parsed.route, args, liveCfg, tool),
        ]
      if (defaultsMode === 'enforce' && defaultsIssues.length > 0) {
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
          dispatchDefaults: dispatchDefaultsPayload(liveCfg, defaultsIssues),
        })
        return { kind: 'deny', reason: dispatchEnforcementReason(defaultsIssues, liveCfg) }
      }

      // routeGate=off 但接管仍在查（audit）：只记账，不参与切片登记/冲突判定。
      if (gate === 'off') {
        if (defaultsIssues.length > 0) {
          record({
            event: 'dispatch',
            gate: 'off',
            tool,
            session: sessionId,
            turn,
            ok: true,
            denied: false,
            form: parsed.route?.form ?? null,
            sliceCount: parsed.slices.length,
            dispatchDefaults: dispatchDefaultsPayload(liveCfg, defaultsIssues),
          })
        }
        noteDispatchAttempt(sessionId)
        return await passThrough()
      }

      const form = parsed.route?.form ?? null
      const declarations = collectDeclarations(parsed, turn)
      state.lastSliceCount.set(sessionKeyOf(sessionId), parsed.slices.length || declarations.length)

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
          ...(defaultsIssues.length > 0
            ? { dispatchDefaults: dispatchDefaultsPayload(liveCfg, defaultsIssues) }
            : {}),
        })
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
      const late = registerDeclarations(declarations, sessionId, turn)
        .flatMap((result) => result.conflicts ?? [])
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
        ...(defaultsIssues.length > 0
          ? { dispatchDefaults: dispatchDefaultsPayload(liveCfg, defaultsIssues) }
          : {}),
      })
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
          if (sessionId) selfExec.reset(sessionId)
          else selfExec.reset(DEFAULT_SESSION_KEY)
          if (sessionId && sessionStoreOk) {
            try {
              sessionStore.clear(sessionId)
            } catch (error) {
              degrade('session-state-clear', error, { session: sessionId })
            }
            registry.clearSession(sessionId)
            state.lastSliceCount.delete(sessionKeyOf(sessionId))
            state.runHitsBySession.delete(sessionKeyOf(sessionId))
          } else {
            state.globalEnabled = cfg().enabled
            state.globalTouched = false
            registry.clearSession(DEFAULT_SESSION_KEY)
            state.lastSliceCount.delete(DEFAULT_SESSION_KEY)
            state.runHitsBySession.delete(DEFAULT_SESSION_KEY)
          }
          return success('已重置 Leader 合同开关与切片登记（回到默认值 enabled=' + cfg().enabled + '）。')
        }
        default:
          return failure('未知子命令「' + verb + '」。用法：/leader [status|show|on|off|close <agent>|close --idle|reset]')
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
        .then(() => archiveIdle('startup', { persistedOnly: true, stopActivity: false }))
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
      watchdogAlerts: state.watchdogAlerts,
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
  }

  /** 审计里的接管快照：只放稳定字段，别把整份配置抄进 audit.jsonl。 */
  function dispatchDefaultsPayload(config, issues) {
    const resolved = resolveDispatchDefaults(config)
    return {
      model: resolved.model,
      effort: resolved.effort,
      required: typeof config?.dispatchModelRequired === 'string' ? config.dispatchModelRequired : 'off',
      active: resolved.active,
      mismatches: Array.isArray(issues) ? issues : [],
    }
  }

  /** 模型名互认：provider/model 全写与纯 model（大小写不敏感）。 */
  function dispatchModelMatches(declared, expected) {
    const left = declared.toLowerCase()
    const right = expected.toLowerCase()
    return left === right || left.endsWith('/' + right) || right.endsWith('/' + left)
  }

  /**
   * 0.3.1 复审 F1：实际派发参数核对（只核对，不改参数）。
   * - 接管开启时，支持 model 参数的派活工具（subagent）必须带 provider/model 与
   *   reasoning_effort，并与默认值、[ROUTE] 声明一致；缺一项或对不上都要记 / 拒。
   * - subagent_fork / subagent_omp 的工具签名里没有这些参数，实际核对跳过（只核对声明），
   *   见 docs/DISPATCH-MODEL.md「误伤边界」。
   */
  function actualDispatchIssues(route, args, config, tool) {
    const resolved = resolveDispatchDefaults(config)
    if (!resolved.active) return []
    if (!MODEL_ARG_TOOLS.includes(tool)) return []
    const source = isPlainObject(args) ? args : {}
    const declaredModel = textOrNull(route?.model)
    const declaredEffort = textOrNull(route?.effort)
    const issues = []
    if (resolved.model !== null) {
      const provider = textOrNull(source.provider)
      const modelName = textOrNull(source.model)
      const actual = modelName === null
        ? null
        : provider === null ? modelName : provider + '/' + modelName
      if (actual === null) {
        issues.push({
          field: 'model', problem: 'actual-missing',
          expected: resolved.model, declared: declaredModel, actual: null,
        })
      } else if (!dispatchModelMatches(actual, resolved.model)) {
        issues.push({
          field: 'model', problem: 'actual-mismatch',
          expected: resolved.model, declared: declaredModel, actual,
        })
      } else if (declaredModel !== null && !dispatchModelMatches(actual, declaredModel)) {
        issues.push({
          field: 'model', problem: 'actual-mismatch',
          expected: declaredModel, declared: declaredModel, actual,
        })
      }
    }
    if (resolved.effort !== null) {
      const actual = textOrNull(source.reasoning_effort)
      if (actual === null) {
        issues.push({
          field: 'effort', problem: 'actual-missing',
          expected: resolved.effort, declared: declaredEffort, actual: null,
        })
      } else if (actual.toLowerCase() !== resolved.effort) {
        issues.push({
          field: 'effort', problem: 'actual-mismatch',
          expected: resolved.effort, declared: declaredEffort, actual,
        })
      } else if (declaredEffort !== null && actual.toLowerCase() !== declaredEffort.toLowerCase()) {
        issues.push({
          field: 'effort', problem: 'actual-mismatch',
          expected: declaredEffort, declared: declaredEffort, actual,
        })
      }
    }
    return issues
  }

  /**
   * W1：effort 是否落在目标模型的声明档位内。
   * 目标模型优先级：[ROUTE] model > dispatchModel > 实际参数 provider/model。
   * 只核对「宿主确有声明」的模型（declared=true）；读不到/空声明 → 返回 null，不检查也不猜。
   * @returns {{ issues: object[], payload: object }|null}
   */
  function checkEffortDeclaration(route, args, config) {
    const source = isPlainObject(args) ? args : {}
    const declaredModel = textOrNull(route?.model)
    const configuredModel = textOrNull(config?.dispatchModel)
    const providerArg = textOrNull(source.provider)
    const modelArg = textOrNull(source.model)
    const actualModel = modelArg === null ? null : providerArg === null ? modelArg : providerArg + '/' + modelArg
    const target = declaredModel ?? configuredModel ?? actualModel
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

  /** enforce 理由：同时覆盖「[ROUTE] 声明」与「实际派发参数」两类不符。 */
  function dispatchEnforcementReason(issues, config) {
    const resolved = resolveDispatchDefaults(config)
    const expected = []
    if (resolved.model !== null) expected.push('model=' + resolved.model)
    if (resolved.effort !== null) expected.push('effort=' + resolved.effort)
    const detail = (Array.isArray(issues) ? issues : []).slice(0, 4).map((issue) => {
      const label = issue.field === 'model' ? 'model' : 'effort'
      switch (issue.problem) {
        case 'missing':
          return '[ROUTE] 缺少 ' + label + ' 声明（应为 ' + issue.expected + '）'
        case 'mismatch':
          return '[ROUTE] ' + label + ' 声明「' + issue.declared + '」≠ 「' + issue.expected + '」'
        case 'actual-missing':
          return '实际参数未设置 ' + label + '（应为 ' + issue.expected + '）'
        default:
          return '实际参数 ' + label + '「' + issue.actual + '」≠ 「' + issue.expected + '」'
      }
    }).join('；')
    return 'leader 驳回：派活未按「默认模型声明」交接（dispatchModelRequired=enforce，'
      + 'docs/DISPATCH-MODEL.md）。' + detail + '。请按「' + expected.join(' ') + '」声明，'
      + '并把同样的值如实传给实际派发参数；本插件只核对、不改参数，要改派其他模型请清空 '
      + 'dispatchModel / dispatchEffort 或把 dispatchModelRequired 调回 off。'
  }

  /**
   * 官方「Agent 可选子代理模型」设置（GET /dsh-leader/api/models）：
   * 来源与降级见 lib/models-source.js —— 宿主服务 subagentModelSelection >
   * $DSH_HOME/profiles/<名>/cordis.patch.yml 的 subagent-model-selection-settings >
   * DSH_LEADER_MODELS。都读不到才 unavailable，并只记一次 degraded；不伪造模型。
   * 默认 = 跟随主模型：dispatchModel 为空时插件不指定模型，候选只来自官方允许列表。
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
    degraded: true,
  })

  /** 测试/宿主注入的 options.modelCatalog()（数组或 { models }）→ 同一返回形状。 */
  function normalizeModelCatalog(value, source) {
    let list = null
    let enabled = null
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
      defaultModel: models.length > 0 ? models[0].id : null,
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
      return withEffortMeta(modelsSource.read())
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

  /**
   * W1：dispatchEffort 对「目标模型声明档位」的校验（格式校验仍由 runtime-config 的枚举负责）。
   * 目标模型 = 本次补丁里的 dispatchModel（若有）否则当前生效值；模型未声明档位 → 不拦（不伪造）。
   * @returns {{ error: string, allowed: string[] }|null}
   */
  function effortPatchIssue(partial) {
    if (!isPlainObject(partial) || !Object.prototype.hasOwnProperty.call(partial, 'dispatchEffort')) return null
    const effort = partial.dispatchEffort
    if (typeof effort !== 'string') return null
    const wanted = effort.trim().toLowerCase()
    if (wanted.length === 0) return null
    const targetRaw = Object.prototype.hasOwnProperty.call(partial, 'dispatchModel')
      ? partial.dispatchModel
      : cfg().dispatchModel
    const target = textOrNull(targetRaw)
    if (target === null) return null
    const parts = splitModelRoute(target)
    const info = effortCatalog.lookup(parts.provider, parts.model)
    if (info.declared !== true) return null
    const allowed = info.efforts.filter((id) => typeof id === 'string' && id.length > 0)
    if (allowed.some((id) => id.toLowerCase() === wanted)) return null
    return {
      error: 'dispatchEffort: 目标模型 ' + target + ' 只声明了 ' + allowed.join(' / ')
        + '，不接受「' + wanted + '」；可选档位：' + allowed.join(' / '),
      allowed,
    }
  }

  /**
   * 异步 PATCH：先按需刷新宿主档位目录，再做「effort 必须在目标模型声明内」这一步；
   * 通过后仍走同步 patchConfig（枚举/类型/未知键校验都在 runtime-config）。
   */
  async function patchConfigAsync(partial) {
    let issue = null
    try {
      if (isPlainObject(partial) && Object.prototype.hasOwnProperty.call(partial, 'dispatchEffort')) {
        await effortCatalog.ensureFresh({ timeoutMs: 1_200 })
        issue = effortPatchIssue(partial)
      }
    } catch (error) {
      degrade('config-patch-effort', error)
      issue = null
    }
    if (issue !== null) {
      return { ok: false, config: cfg(), errors: [issue.error], allowedEfforts: issue.allowed }
    }
    return patchConfig(partial)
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

  function resetConfig() {
    try {
      return runtimeConfig.reset()
    } catch (error) {
      degrade('config-reset', error)
      return { ok: false, config: cfg(), errors: ['重置运行期配置失败：' + renderError(error)] }
    }
  }

  /**
   * W2：从 UI 补丁层删键（回到 cordis 配置/出厂默认）。
   * 不能拿 PATCH null 冒充：dispatchModel / dispatchEffort 的 null 是「跟随主模型」这个合法值。
   */
  function unsetConfig(keys) {
    try {
      return runtimeConfig.unset(keys)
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
      return written
        ? { ok: true }
        : { ok: false, code: 'write_failed', reason: '会话状态写入失败（目录不可写？）' }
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
    patchConfigAsync,
    resetConfig,
    unsetConfig,
    subscribe,
    sessionEnabled,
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
    capacity: capacityPlan,
    dispatchCapInfo: () => resolveDispatchCap(),
    dispatchCapDetail: () => dispatchCapDetail(),
    startWatchdog,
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
    capacity: () => ({
      fits: false,
      reason: '运行期初始化失败',
      workersPerWave: 0,
      verifiersPerWave: 0,
      waves: 0,
    }),
    startWatchdog: () => () => {},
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
      watchdogAlerts: 0,
      abnormalEnds: 0,
      archivedCount: 0,
      trackedRuns: 0,
      globalEnabled: false,
      globalTouched: false,
    }),
    readAudit: () => [],
    patchConfig: () => ({ ok: false, config: cfg, errors: ['运行期初始化失败'] }),
    patchConfigAsync: async () => ({ ok: false, config: cfg, errors: ['运行期初始化失败'] }),
    resetConfig: () => ({ ok: false, config: cfg, errors: ['运行期初始化失败'] }),
    subscribe: () => () => {},
    sessionEnabled: () => false,
    sessionOverridden: () => false,
    sessionStateAvailable: () => false,
    setSessionState: () => ({ ok: false, code: 'unavailable', reason: '运行期初始化失败' }),
    globalOverridden: () => false,
    degrade: () => {},
    dispose: () => {},
    paths: { audit: null, sessionState: null, config: null },
  }
}

/**
 * 插件入口：注册 section，并可选接入 /leader 命令、pre-execute 门禁、
 * subagent 生命周期、workspaceRegistry 归档、watchdog 与宿主 HTTP API。全部 fail-open。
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
  })

  safely('http-api', () => {
    const api = createHttpApi({
      runtime,
      protocol: {
        read: protocolStatus,
        path: () => overridePath(),
        backupPath: () => protocolBackupPath(),
      },
    })
    runtime.httpApi = api
    const mount = (host) => {
      const webServer = host && (host.webServer
        || (typeof host.get === 'function' ? host.get('webServer') : undefined))
      if (!webServer || typeof webServer.register !== 'function') {
        runtime.degrade('http-api', new Error('webServer 服务不可用，宿主 HTTP API 已跳过'))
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
        input: { hint: '[status|show|on|off|close <agent>|close --idle|reset]' },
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
    // teamArchiveOnRetire=false 时完全不注册：调用链零副作用（复审 medium）。
    if (!runtime.config.teamArchiveOnRetire) return
    if (!ctx || typeof ctx.on !== 'function' || typeof ctx.effect !== 'function') return
    ctx.effect(
      () => ctx.on('tools/post-execute', (exec, result, next) => runtime.postExecute(exec, result, next)),
      'dsh-leader: team retire observer',
    )
  })

  safely('team-member-events', () => {
    // 只有开启 teamArchiveOnRetire 才需要 name→session 映射；默认零开销。
    if (!runtime.config.teamArchiveOnRetire) return
    if (!ctx || typeof ctx.on !== 'function' || typeof ctx.effect !== 'function') return
    ctx.effect(
      () => ctx.on('session/event', (session, event) => runtime.onSessionEvent(session, event)),
      'dsh-leader: team member map',
    )
  })

  safely('watchdog', () => {
    if (!ctx || typeof ctx.effect !== 'function') return
    ctx.effect(() => runtime.startWatchdog(), 'dsh-leader: watchdog')
  })

  safely('dispose', () => {
    // F6：插件卸载时清掉全部计时器（watchdog + 自动归档），避免泄漏。
    if (!ctx || typeof ctx.effect !== 'function') return
    ctx.effect(() => () => runtime.dispose(), 'dsh-leader: dispose')
  })

  return runtime
}
