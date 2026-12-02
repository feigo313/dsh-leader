/**
 * lib/idle-notice.js — Never idle 的回合信号（0.5.1，替代 0.5.0 删除的 watchdog timer）。
 *
 * 背景：插件没有消息注入通道，timer 就算发现空转也送不进对话；而 systemPrompt 的
 * text 回调每个模型步都会执行——包括子代理回报唤醒的那一轮。把「本会话刚收工、
 * 确有派活且全部结束」的状态写成合同尾部的一行动态追加，信号就自然出现在
 * leader 最需要决策的时机：零 timer、零新架构，状态不满足时自动消失。
 *
 * 判定（全部只读运行期状态，无 IO，永不抛）：
 * - 本会话当前无活跃子代理（activeCount === 0）；
 * - 宽限窗内（默认 10 分钟）最近确有一次子代理结束（lastEndAt 有效）。
 * 空闲会话没有 lastEndAt → 永不提醒；宽限窗滑过 → 提醒自动消失（天然防刷屏）。
 */

/** 提醒行（英文合同口径；改原文逐字替换这一处即可）。 */
export const IDLE_NOTICE_LINE = 'All lanes have ended; re-examine the remaining work for dispatchable slices (§1b) before closing the turn.'

/** 默认宽限窗：最后一次 subagent/end 之后多久内提醒（毫秒）。 */
export const IDLE_NOTICE_WINDOW_MS = 10 * 60_000

const isPlainObject = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

/**
 * idle 提醒判定。
 * @param {{ activeCount?: number, lastEndAt?: number|null }} state 只读快照。
 * @param {{ now?: number, windowMs?: number }} [options] now 注入时钟（测试用）。
 * @returns {{ active: boolean, windowMs: number, idle: boolean }} idle=true 表示应提醒。
 */
export function idleNoticeState(state, options = {}) {
  const source = isPlainObject(state) ? state : {}
  const opts = isPlainObject(options) ? options : {}
  const now = typeof opts.now === 'number' && Number.isFinite(opts.now)
    ? opts.now
    : Date.now()
  const windowMs = typeof opts.windowMs === 'number' && Number.isFinite(opts.windowMs) && opts.windowMs > 0
    ? opts.windowMs
    : IDLE_NOTICE_WINDOW_MS
  const activeCount = Number.isInteger(source.activeCount) ? source.activeCount : 0
  const lastEndAt = Number.isFinite(source.lastEndAt) ? source.lastEndAt : null
  const idle = activeCount === 0 && lastEndAt !== null && now - lastEndAt <= windowMs
  return { active: activeCount > 0, windowMs, idle }
}

/**
 * 合同文本 + idle 提醒行。不提醒时逐字返回原文（与 appendTeamNotice 同一硬约束）；
 * 文本为空时提醒行独立成文（与 appendTeamNotice 的空文本分支同口径）。
 */
export function appendIdleNotice(text, state, options = {}) {
  const base = typeof text === 'string' ? text : ''
  if (!idleNoticeState(state, options).idle) return base
  if (base.length === 0) return IDLE_NOTICE_LINE
  return base.replace(/\s+$/, '') + '\n\n' + IDLE_NOTICE_LINE
}
