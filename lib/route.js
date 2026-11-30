/**
 * lib/route.js — 解析派活 prompt 的 [ROUTE] / [SLICE-n] 声明头（纯函数，无 IO）。
 *
 * 只验「声明存在、字段完整、形态合法」，不验「声明属实」（PLAN §4.3 / §7 B2）。
 * 容忍：全角 ｜ 与半角 |；= 与 ＝；[ROUTE] 前的空行；头之间的任务正文行。
 * 字段值原样保留（归一交给 lib/slices.js），只有形态会归一/校验。
 * 字段名中英兼容：英文合同写法 form/reason/write-scope/output/acceptance
 * 读入即归一到 形态/理由/写入范围/产出/验收，故 requireFields 与取值逻辑不变。
 * 有意不做：不校验「形态」与切片数量是否配套——那属于派活策略，不是格式。
 * 长度上限：超过 MAX_PROMPT_CHARS 的 prompt 直接按独立原因 prompt-too-long 拒绝，不解析、不与缺头混淆。
 */

/** prompt 长度上限（字符）。超过直接判失败，不为超长文本做无意义扫描。 */
export const MAX_PROMPT_CHARS = 20000

/**
 * 解析失败的原因码。调用方（门禁 / 审计 / 测试）据此区分失败类别，
 * 不要靠 errors 的中文文案判断；成功时 reason 为 null。
 */
export const PARSE_REASON = Object.freeze({
  PROMPT_NOT_STRING: 'prompt-not-string',
  PROMPT_TOO_LONG: 'prompt-too-long',
  PROMPT_EMPTY: 'prompt-empty',
  ROUTE_HEADER_MISSING: 'route-header-missing',
  INVALID_DECLARATION: 'invalid-declaration',
})

/** 合法形态（PLAN §4.2 / §4.3）。 */
export const ROUTE_FORMS = Object.freeze(['subagent', 'fork', 'omp', 'teams', 'parallel-slices'])

/** 形态别名：模型常直接写工具名，归一进 ROUTE_FORMS。 */
const FORM_ALIASES = new Map([
  ['subagent', 'subagent'],
  ['subagent_fork', 'fork'],
  ['subagent-fork', 'fork'],
  ['fork', 'fork'],
  ['subagent_omp', 'omp'],
  ['subagent-omp', 'omp'],
  ['omp', 'omp'],
  ['teams', 'teams'],
  ['parallel-slices', 'parallel-slices'],
  ['parallel_slices', 'parallel-slices'],
])

const ROUTE_FIELDS = Object.freeze(['形态', '理由', '写入范围', '验收'])
const SLICE_FIELDS = Object.freeze(['owner', 'scope', '产出', '验收'])

/** 英文合同（protocol.default.md §3/§4）字段名 → 现有中文键；owner/scope/model/effort 中英一致，不动。
 * 在 readFields 里读入即归一，中英混写同一字段按重复声明拦截。 */
const FIELD_ALIASES = new Map([
  ['form', '形态'],
  ['reason', '理由'],
  ['write-scope', '写入范围'],
  ['output', '产出'],
  ['acceptance', '验收'],
])

const SEPARATOR_RE = /[｜|]/
const ASSIGN_RE = /[=＝]/
const LABEL_RE = /^\[(ROUTE|SLICE-(\d+))\]\s*[:：]?\s*(.*)$/i
/** 值里还藏着下一个「字段=」→ 多半是分隔符写错（逗号/分号/顿号）。 */
const HIDDEN_FIELD_RE = /(?:^|[\s,，;；、])(形态|理由|写入范围|验收|owner|scope|产出|form|reason|write-scope|output|acceptance)\s*[=＝]/i
const BAD_SLICE_HEAD_RE = /^\[SLICE-/i

const typeName = (value) => (value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value)
const clip = (text, size = 48) => (text.length > size ? text.slice(0, size) + '…' : text)

/** 形态归一；不认识返回 null。 */
export function normalizeRouteForm(raw) {
  if (typeof raw !== 'string') return null
  return FORM_ALIASES.get(raw.trim().toLowerCase()) ?? null
}

/** 可选 model 归一：trim 后保留大小写（provider/model 或纯 model 都接受）；空/非字符串 → null。 */
export function normalizeRouteModel(raw) {
  if (typeof raw !== 'string') return null
  const value = raw.trim()
  return value.length > 0 ? value : null
}

/** 可选 effort 归一：只 trim + 小写，不硬校验枚举（low/medium/high/xhigh/none 只是示例）；空/非字符串 → null。 */
export function normalizeRouteEffort(raw) {
  if (typeof raw !== 'string') return null
  const value = raw.trim().toLowerCase()
  return value.length > 0 ? value : null
}

function readLabel(line) {
  const match = LABEL_RE.exec(line)
  if (!match) return null
  const tag = match[1].toUpperCase()
  return tag.startsWith('ROUTE')
    ? { kind: 'route', id: null, body: match[3] }
    : { kind: 'slice', id: Number(match[2]), body: match[3] }
}

/** 把「key=value｜key=value」拆成字段表；坏字段段、重复键、疑似坏分隔符都进 errors。 */
function readFields(body) {
  const fields = new Map()
  const errors = []
  for (const segment of body.split(SEPARATOR_RE)) {
    const text = segment.trim()
    if (!text) continue
    const at = text.search(ASSIGN_RE)
    if (at < 0) {
      errors.push(`坏字段段「${clip(text)}」：应为 key=value`)
      continue
    }
    const rawKey = text.slice(0, at).trim().toLowerCase()
    const key = FIELD_ALIASES.get(rawKey) ?? rawKey
    const value = text.slice(at + 1).trim()
    if (!key) {
      errors.push(`坏字段段「${clip(text)}」：缺少字段名`)
      continue
    }
    if (HIDDEN_FIELD_RE.test(value)) {
      errors.push(`坏分隔符：段「${clip(text)}」里还有下一个字段，只认 ｜ 或 | 分隔`)
    }
    if (fields.has(key)) {
      errors.push(`字段「${key}」重复声明`)
      continue
    }
    fields.set(key, value)
  }
  return { fields, errors }
}

function requireFields(fields, required, errors, where) {
  for (const field of required) {
    const value = fields.get(field.toLowerCase())
    if (value === undefined) errors.push(`${where}缺字段「${field}」`)
    else if (!value) errors.push(`${where}字段「${field}」值为空`)
  }
}

/**
 * 解析派活头。
 * @param {unknown} promptText 派活工具的 prompt 参数（应当带 [ROUTE] 头）
 * @returns {{ ok: boolean, reason: string|null, route: object|null, slices: object[], errors: string[] }}
 *   reason 是失败原因码（见 PARSE_REASON），成功为 null；
 *   route 为 null 仅当没有可解析的 ROUTE 头；头存在但字段缺失时仍回填已解析部分（便于记账）。
 */
export function parseDispatchHeader(promptText) {
  const errors = []

  if (typeof promptText !== 'string') {
    errors.push(`prompt 必须是字符串（收到 ${typeName(promptText)}），无法解析派活头`)
    return { ok: false, reason: PARSE_REASON.PROMPT_NOT_STRING, route: null, slices: [], errors }
  }
  if (promptText.length > MAX_PROMPT_CHARS) {
    // 专用错误：超长既不是「缺头」也不是「头写坏」，文案要点明长度并给出唯一出路（拆小）。
    errors.push(
      `派活正文超长（${promptText.length} > ${MAX_PROMPT_CHARS} 字符），请先拆小后再派；`
      + '这是单条派活正文的长度上限，不是缺 [ROUTE] 头，补头重试不会通过',
    )
    return { ok: false, reason: PARSE_REASON.PROMPT_TOO_LONG, route: null, slices: [], errors }
  }

  const lines = promptText.split(/\r?\n/)
  let cursor = 0
  while (cursor < lines.length && lines[cursor].trim() === '') cursor++
  if (cursor >= lines.length) {
    errors.push('prompt 为空，缺 [ROUTE] 头')
    return { ok: false, reason: PARSE_REASON.PROMPT_EMPTY, route: null, slices: [], errors }
  }

  const head = readLabel(lines[cursor].trim())
  if (!head || head.kind !== 'route') {
    const misplaced = lines.findIndex((line, index) => index !== cursor && readLabel(line.trim())?.kind === 'route')
    errors.push(
      misplaced > 0
        ? `[ROUTE] 头必须在第一行，实际在第 ${misplaced + 1} 行`
        : `首行不是 [ROUTE] 头：「${clip(lines[cursor].trim())}」`,
    )
    return { ok: false, reason: PARSE_REASON.ROUTE_HEADER_MISSING, route: null, slices: [], errors }
  }

  const routeFields = readFields(head.body)
  errors.push(...routeFields.errors)
  requireFields(routeFields.fields, ROUTE_FIELDS, errors, '[ROUTE] ')

  const formRaw = routeFields.fields.get('形态') ?? null
  let form = null
  if (formRaw) {
    form = normalizeRouteForm(formRaw)
    if (!form) errors.push(`[ROUTE] 形态「${clip(formRaw, 24)}」不合法，只接受 ${ROUTE_FORMS.join(' / ')}`)
  }

  const route = {
    form,
    formRaw,
    model: normalizeRouteModel(routeFields.fields.get('model')),
    effort: normalizeRouteEffort(routeFields.fields.get('effort')),
    reason: routeFields.fields.get('理由') || null,
    writeScope: routeFields.fields.get('写入范围') || null,
    acceptance: routeFields.fields.get('验收') || null,
    raw: lines[cursor].trim(),
  }

  const slices = []
  const seenIds = new Set()
  for (let index = cursor + 1; index < lines.length; index++) {
    const line = lines[index].trim()
    const label = readLabel(line)
    if (!label) {
      if (BAD_SLICE_HEAD_RE.test(line)) errors.push(`坏切片头：「${clip(line)}」`)
      continue
    }
    if (label.kind !== 'slice') continue // 正文里再出现 [ROUTE] 不算切片

    const sliceErrors = []
    if (!Number.isInteger(label.id) || label.id < 1) {
      sliceErrors.push(`[SLICE-${label.id}] 编号必须是 ≥1 的整数`)
    } else if (seenIds.has(label.id)) {
      sliceErrors.push(`[SLICE-${label.id}] 编号重复`)
    } else {
      seenIds.add(label.id)
    }

    const sliceFields = readFields(label.body)
    sliceErrors.push(...sliceFields.errors)
    requireFields(sliceFields.fields, SLICE_FIELDS, sliceErrors, `[SLICE-${label.id}] `)

    slices.push({
      id: label.id,
      owner: sliceFields.fields.get('owner') || null,
      scope: sliceFields.fields.get('scope') || null,
      deliverable: sliceFields.fields.get('产出') || null,
      acceptance: sliceFields.fields.get('验收') || null,
      raw: line,
      errors: sliceErrors,
    })
    errors.push(...sliceErrors)
  }

  return {
    ok: errors.length === 0,
    reason: errors.length === 0 ? null : PARSE_REASON.INVALID_DECLARATION,
    route,
    slices,
    errors,
  }
}
