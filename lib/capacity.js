/**
 * lib/capacity.js — 按宿主 maxActiveSubagents 算每波 worker / verifier 与波次（纯函数）。
 *
 * 约束（PLAN §4.5）：w + ceil(w/groupSize) + reserve ≤ maxActive，且 w ≤ groupSize；
 * 取最大可行 w 作为每波 worker 数，片数超出即分波（一波跑完再起下一波）。
 * maxActive=8、reserve=2、groupSize=5：w=5、verifier=1、合计 8 槽；w=6 无解。
 */

export const CAPACITY_DEFAULTS = Object.freeze({ groupSize: 5, maxActive: 8, reserve: 2 })

const isPositiveInt = (value) => Number.isInteger(value) && value >= 1
const isNonNegativeInt = (value) => Number.isInteger(value) && value >= 0
const show = (value) => (typeof value === 'string' ? `"${value}"` : String(value))

/** 单波最多放几个 worker（w+ceil(w/groupSize)+reserve ≤ maxActive）；无可行解返回 0。 */
export function maxFeasibleWidth({ groupSize = 5, maxActive = 8, reserve = 2 } = {}) {
  if (!isPositiveInt(groupSize) || !isPositiveInt(maxActive) || !isNonNegativeInt(reserve)) return 0
  for (let width = groupSize; width >= 1; width--) {
    if (width + Math.ceil(width / groupSize) + reserve <= maxActive) return width
  }
  return 0
}

/**
 * 波次计划。
 * @param {{ sliceCount: number, groupSize?: number, maxActive?: number, reserve?: number }} input
 * @returns {{ workersPerWave: number, verifiersPerWave: number, waves: number, totalWorkers: number,
 *   totalVerifiers: number, fits: boolean, reason: string|null, wavePlan: object[] }}
 */
export function planWaves(input = {}) {
  const { sliceCount, groupSize = 5, maxActive = 8, reserve = 2 } = input
  const empty = {
    workersPerWave: 0,
    verifiersPerWave: 0,
    waves: 0,
    totalWorkers: 0,
    totalVerifiers: 0,
    fits: false,
    reason: null,
    wavePlan: [],
  }

  const bad = []
  if (!isPositiveInt(sliceCount)) bad.push(`sliceCount 必须是 ≥1 的整数（收到 ${show(sliceCount)}）`)
  if (!isPositiveInt(groupSize)) bad.push(`groupSize 必须是 ≥1 的整数（收到 ${show(groupSize)}）`)
  if (!isPositiveInt(maxActive)) bad.push(`maxActive 必须是 ≥1 的整数（收到 ${show(maxActive)}）`)
  if (!isNonNegativeInt(reserve)) bad.push(`reserve 必须是 ≥0 的整数（收到 ${show(reserve)}）`)
  if (bad.length > 0) return { ...empty, reason: `参数非法：${bad.join('；')}` }

  const workersPerWave = maxFeasibleWidth({ groupSize, maxActive, reserve })
  if (workersPerWave === 0) {
    const needed = 1 + Math.ceil(1 / groupSize) + reserve
    return {
      ...empty,
      reason: `无可行解：单波最少 1 worker + 1 verifier + reserve ${reserve} = ${needed} 槽，超过 maxActive=${maxActive}`,
    }
  }

  const waves = Math.ceil(sliceCount / workersPerWave)
  const wavePlan = []
  let totalVerifiers = 0
  for (let index = 0; index < waves; index++) {
    const workers = Math.min(workersPerWave, sliceCount - index * workersPerWave)
    const verifiers = Math.ceil(workers / groupSize)
    totalVerifiers += verifiers
    wavePlan.push({ wave: index + 1, workers, verifiers, slotsUsed: workers + verifiers + reserve })
  }

  return {
    workersPerWave,
    verifiersPerWave: Math.ceil(workersPerWave / groupSize),
    waves,
    totalWorkers: sliceCount,
    totalVerifiers,
    fits: true,
    reason: null,
    wavePlan,
  }
}
