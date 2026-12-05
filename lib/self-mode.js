/**
 * lib/self-mode.js — 显式关闭会话后的 self 模式（2026-12-05）。
 *
 * 背景：插件 OFF 的旧语义是「完全静默」——不注入、不设门禁。但模型会带着本会话
 * 已有的派活惯性继续拉子代理：合同没了，行为还在。静默不是反指令，收回不了。
 *
 * 新语义（仅对「显式写入会话状态且 enabled=false」的会话生效；新装/从未开关过的
 * 会话保持出厂静默）：
 * - selfMode=silent：旧行为（完全静默）；
 * - selfMode=advisory：注入一行 self 模式指令，不拦调用；
 * - selfMode=enforce：指令 + 对派活类工具做调用级软拒（默认）。
 *
 * 红线不变：不摘工具、不改参数、不冒充物理限制；软拒只拦这一次调用。
 */

import { SELF_MODES } from './config.js'
import { DISPATCH_PAYLOAD_TOOLS } from './self-exec.js'

/** 显式关闭后的注入行（英文，跟合同同语言；一行约 30 token）。 */
export const SELF_MODE_LINE = 'Leader mode is OFF for this session: do the work yourself. '
  + 'Do not dispatch subagents, team tasks, or ralph; no [ROUTE] header is needed.'

/** selfMode 归一：只认 silent|advisory|enforce，其它回落 silent（保守）。 */
export function normalizeSelfMode(value) {
  if (typeof value !== 'string') return 'silent'
  const mode = value.trim().toLowerCase()
  return SELF_MODES.includes(mode) ? mode : 'silent'
}

/** 显式关闭 + 非 silent → self 模式生效。 */
export function selfModeEnabled(mode) {
  return mode === 'advisory' || mode === 'enforce'
}

/** 该工具名是否属于「派活类」：三个 subagent 工具 + 团队派活 + ralph。 */
export function isSelfModeDispatchTool(name) {
  if (typeof name !== 'string') return false
  const tool = name.trim().toLowerCase()
  if (!tool) return false
  return DISPATCH_PAYLOAD_TOOLS.includes(tool)
}

/** self 模式下的拒绝文案（调用级软拒，指回恢复路径）。 */
export function selfModeDenyReason(tool) {
  const name = typeof tool === 'string' && tool.trim().length > 0 ? tool.trim() : 'dispatch'
  return 'leader 驳回：本会话已关闭 Leader 合同并切到 self 模式，请自己执行，不要派发（本次：' + name + '）。'
    + '工具仍可见——这是调用级软拒，不是物理限制；要恢复编排，请点输入栏机器人按钮或运行 /leader on。'
}
