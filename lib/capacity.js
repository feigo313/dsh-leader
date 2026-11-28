/**
 * lib/capacity.js — 活跃 agent 计数的软限额判断（纯函数）。
 *
 * Boss 2026-11-28：作废旧的「组 / verifier / 波次」算式。
 * concurrencyLimit === null（不设置）→ 插件不拦，走原版 dsh；
 * 设置为 N → 活跃 agent 数达到 N 时拦/提示，避免无限拉新、不复用已有 agent 造成卡顿。
 * 这里的 limit 是用户设定的插件软限制，不是宿主硬容量。
 */

const isPositiveInt = (value) => Number.isInteger(value) && value >= 1

/**
 * 软限额判断：concurrencyLimit 未设置（null/非法）→ 不拦；
 * 否则 active >= limit 时达限。
 * @param {{ active: number, limit?: number|null }} input
 * @returns {{ limited: boolean, limit: number|null, active: number, atLimit: boolean, reason: string|null }}
 */
export function checkConcurrencyLimit(input = {}) {
  const { active, limit = null } = input
  const safeActive = isPositiveInt(active) || active === 0 ? active : 0
  if (!isPositiveInt(limit)) {
    return { limited: false, limit: null, active: safeActive, atLimit: false, reason: null }
  }
  const atLimit = safeActive >= limit
  return {
    limited: true,
    limit,
    active: safeActive,
    atLimit,
    reason: atLimit
      ? '活跃 agent 已达插件软限额 ' + limit + '（当前 ' + safeActive + '）：不再新建，请复用已有 agent。'
      : null,
  }
}
