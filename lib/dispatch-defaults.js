/**
 * lib/dispatch-defaults.js — 派活默认模型 / 思考等级接管（0.3，纯模块）。
 *
 * 口径（docs/DISPATCH-MODEL.md）：
 * - dispatchModel / dispatchEffort 任一非空 = 接管开启；两者都空 = 跟随主模型（默认），
 *   注入文本与升级前逐字一致（硬约束）。
 * - 接管开启后，system prompt 合同末尾追加 1 行：写明默认值与「不得自行改派其他模型」。
 *   合同是哪种语言就追加哪种句子（protocol.default.md → 英文；protocol.zh.md → 中文）。
 * - dispatchModelRequired 只决定「[ROUTE] 缺声明 / 写错」怎么处理：
 *   off 不查、audit 只记账、enforce 拒这一次调用（不改参数、不摘工具）。
 * - 纯函数、无 I/O、永不抛；非法配置一律按「未设置」处理。
 */
import { DISPATCH_EFFORTS } from './config.js'

/** 中文注入段的行首标记（测试与文档共用，改这里就改所有判定）。 */
export const DISPATCH_DEFAULTS_PREFIX = '【派活默认模型】'

/** 英文注入段的行首标记。 */
export const DISPATCH_DEFAULTS_PREFIX_EN = '[dispatch default model]'

/** 未设置某一项时的两种写法：跟随主模型（默认）。 */
export const FOLLOW_MAIN_MODEL_ZH = '跟随主模型（默认）'
export const FOLLOW_MAIN_MODEL_EN = 'follow the main model (default)'

/** 默认模型长度上限：超长按非法处理，避免把注入撑爆。 */
export const DISPATCH_MODEL_MAX_LENGTH = 120

const isPlainObject = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

function textOrNull(value) {
  if (typeof value !== 'string') return null
  const text = value.trim()
  return text.length > 0 ? text : null
}

/** 默认模型归一：trim；空串/非字符串/超长 → null。 */
export function normalizeDispatchModel(value) {
  const text = textOrNull(value)
  if (text === null || text.length > DISPATCH_MODEL_MAX_LENGTH) return null
  return text
}

/**
 * 默认思考等级归一：只认 DISPATCH_EFFORTS（off/minimal/low/medium/high/xhigh/max/none，
 * 大小写不敏感），其它 → null。宿主模型声明了更细的档位时，越界由 patchConfigAsync /
 * pre-execute 的声明校验负责，这里只做词表归一。
 */
export function normalizeDispatchEffort(value) {
  if (typeof value !== 'string') return null
  const effort = value.trim().toLowerCase()
  return DISPATCH_EFFORTS.includes(effort) ? effort : null
}

/** 解析一次生效的接管配置（保持调用方不用重复判空）。 */
export function resolveDispatchDefaults(config) {
  const cfg = isPlainObject(config) ? config : {}
  const model = normalizeDispatchModel(cfg.dispatchModel)
  const effort = normalizeDispatchEffort(cfg.dispatchEffort)
  return { model, effort, active: model !== null || effort !== null }
}

/**
 * 合同语言判定：含 CJK 统一表意文字按中文，否则按英文。
 * 只用来选追加段的语言，不做翻译；覆盖文件是中文时自动跟着中文。
 * @param {string} text 合同正文。
 * @returns {'zh'|'en'}
 */
export function detectProtocolLanguage(text) {
  return /[\u3400-\u9fff]/.test(typeof text === 'string' ? text : '') ? 'zh' : 'en'
}

/**
 * 追加到合同末尾的接管段；未接管返回空串。
 * 只设一项时另一项写「跟随主模型（默认）」，要求句只要求已设置的那一项。
 * @param {object} config 运行期配置。
 * @param {'zh'|'en'} [lang] 合同语言；默认 zh（历史默认，直接调用时行为不变）。
 * @returns {string}
 */
export function dispatchDefaultsText(config, lang) {
  const { model, effort, active } = resolveDispatchDefaults(config)
  if (!active) return ''
  const zhong = lang !== 'en'
  const modelText = model ?? (zhong ? FOLLOW_MAIN_MODEL_ZH : FOLLOW_MAIN_MODEL_EN)
  const effortText = effort ?? (zhong ? FOLLOW_MAIN_MODEL_ZH : FOLLOW_MAIN_MODEL_EN)
  const required = []
  if (model !== null) required.push('model=' + model)
  if (effort !== null) required.push('effort=' + effort)
  if (zhong) {
    return DISPATCH_DEFAULTS_PREFIX
      + '派活默认模型：' + modelText + '；思考等级：' + effortText
      + '。每次 [ROUTE] 必须写 ' + required.join(' ') + '；不得自行改派其他模型。'
  }
  return DISPATCH_DEFAULTS_PREFIX_EN + ' '
    + 'Dispatch default model: ' + modelText + '; reasoning effort: ' + effortText
    + '. Every [ROUTE] must declare ' + required.join(' ') + '; do not switch to a different model on your own.'
}

/**
 * 入口：合同文本 + 接管段；未接管时原样返回（逐字不变是硬约束）。
 * 默认按合同正文的语言选句子；显式传 lang 时以传入为准。
 * @param {string} text 合同文本。
 * @param {object} config 运行期配置。
 * @param {'zh'|'en'} [lang] 可选强制语言。
 * @returns {string}
 */
export function appendDispatchDefaults(text, config, lang) {
  const base = typeof text === 'string' ? text : ''
  const block = dispatchDefaultsText(config, lang ?? detectProtocolLanguage(base))
  if (block.length === 0) return base
  if (base.length === 0) return block
  return base.replace(/\s+$/, '') + '\n\n' + block
}

/** 模型声明比对：provider/model 全写与纯 model 都算对上（大小写不敏感）。 */
function modelMatches(declared, expected) {
  const left = declared.toLowerCase()
  const right = expected.toLowerCase()
  if (left === right) return true
  if (left.endsWith('/' + right)) return true
  if (right.endsWith('/' + left)) return true
  return false
}

/**
 * 检查一次 [ROUTE] 是否按默认值声明。
 * route 为 null（缺 [ROUTE] 头）时按「全部缺失」处理。
 * @returns {{ field: 'model'|'effort', declared: string|null, expected: string,
 *   problem: 'missing'|'mismatch' }[]}
 */
export function dispatchDeclarationIssues(route, config) {
  const { model, effort } = resolveDispatchDefaults(config)
  const source = isPlainObject(route) ? route : {}
  const issues = []
  if (model !== null) {
    const declared = textOrNull(source.model)
    if (declared === null) issues.push({ field: 'model', declared: null, expected: model, problem: 'missing' })
    else if (!modelMatches(declared, model)) {
      issues.push({ field: 'model', declared, expected: model, problem: 'mismatch' })
    }
  }
  if (effort !== null) {
    const declared = textOrNull(source.effort)
    if (declared === null) issues.push({ field: 'effort', declared: null, expected: effort, problem: 'missing' })
    else if (declared.toLowerCase() !== effort) {
      issues.push({ field: 'effort', declared, expected: effort, problem: 'mismatch' })
    }
  }
  return issues
}

/** enforce 的 deny 理由（调用级软拒，一次调用一个理由）。 */
export function dispatchDefaultsDenyReason(issues, config) {
  const { model, effort } = resolveDispatchDefaults(config)
  const expected = []
  if (model !== null) expected.push('model=' + model)
  if (effort !== null) expected.push('effort=' + effort)
  const detail = (Array.isArray(issues) ? issues : []).slice(0, 3).map((issue) => {
    const label = issue.field === 'model' ? 'model' : 'effort'
    return issue.problem === 'missing'
      ? '缺少 ' + label + ' 声明（应为 ' + issue.expected + '）'
      : label + ' 声明「' + issue.declared + '」≠ 默认「' + issue.expected + '」'
  }).join('；')
  return 'leader 驳回：派活 [ROUTE] 未按默认模型接管声明（dispatchModelRequired=enforce，'
    + 'docs/DISPATCH-MODEL.md）。' + detail + '。请按「' + expected.join(' ') + '」写，'
    + '或把 dispatchModel / dispatchEffort 清空、dispatchModelRequired 改回 off。'
    + '本插件只做调用级软拒：不改写参数、不摘工具，也不冒充物理限制。'
}
