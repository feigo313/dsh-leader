import test from 'node:test'
import assert from 'node:assert/strict'
import { planWaves, maxFeasibleWidth, CAPACITY_DEFAULTS } from '../lib/capacity.js'

test('默认参数（maxActive=8、reserve=2、groupSize=5）：w=5、verifier=1', () => {
  assert.deepEqual(CAPACITY_DEFAULTS, { groupSize: 5, maxActive: 8, reserve: 2 })
  const plan = planWaves({ sliceCount: 5 })
  assert.equal(plan.fits, true)
  assert.equal(plan.reason, null)
  assert.equal(plan.workersPerWave, 5)
  assert.equal(plan.verifiersPerWave, 1)
  assert.equal(plan.waves, 1)
  assert.equal(plan.totalWorkers, 5)
  assert.equal(plan.totalVerifiers, 1)
  assert.deepEqual(plan.wavePlan, [{ wave: 1, workers: 5, verifiers: 1, slotsUsed: 8 }])
})

test('w=6 不可行：6+ceil(6/6)+2=9 > 8，groupSize=6 时回退到 w=5', () => {
  // 约束本身：w=6 加 1 个 verifier 加 reserve 2 必爆 maxActive=8
  assert.equal(6 + Math.ceil(6 / 6) + 2 <= 8, false)
  assert.equal(maxFeasibleWidth({ groupSize: 6, maxActive: 8, reserve: 2 }), 5)
  assert.equal(maxFeasibleWidth({ groupSize: 5, maxActive: 8, reserve: 2 }), 5)

  const plan = planWaves({ sliceCount: 6, groupSize: 6 })
  assert.equal(plan.fits, true)
  assert.equal(plan.workersPerWave, 5)
  assert.notEqual(plan.workersPerWave, 6)
})

test('超出单波即分波：6 片 → 两波 [5, 1]，每波 1 个 verifier', () => {
  const plan = planWaves({ sliceCount: 6 })
  assert.equal(plan.waves, 2)
  assert.deepEqual(plan.wavePlan.map((w) => w.workers), [5, 1])
  assert.deepEqual(plan.wavePlan.map((w) => w.verifiers), [1, 1])
  assert.equal(plan.totalVerifiers, 2)
  assert.equal(plan.totalWorkers, 6)
})

test('12 片 → 三波 [5, 5, 2]，总 verifier 3', () => {
  const plan = planWaves({ sliceCount: 12 })
  assert.equal(plan.waves, 3)
  assert.deepEqual(plan.wavePlan.map((w) => w.workers), [5, 5, 2])
  assert.equal(plan.totalVerifiers, 3)
  assert.deepEqual(plan.wavePlan.map((w) => w.slotsUsed), [8, 8, 5])
})

test('groupSize=3：w≤3，verifier 仍为 1', () => {
  assert.equal(maxFeasibleWidth({ groupSize: 3, maxActive: 8, reserve: 2 }), 3)
  const plan = planWaves({ sliceCount: 4, groupSize: 3 })
  assert.equal(plan.workersPerWave, 3)
  assert.equal(plan.verifiersPerWave, 1)
  assert.equal(plan.waves, 2)
  assert.deepEqual(plan.wavePlan.map((w) => w.workers), [3, 1])
})

test('容量不足以放 1 worker + 1 verifier + reserve：fits=false 并说明', () => {
  const plan = planWaves({ sliceCount: 3, maxActive: 3, reserve: 2 })
  assert.equal(plan.fits, false)
  assert.equal(plan.workersPerWave, 0)
  assert.equal(plan.waves, 0)
  assert.ok(plan.reason.includes('无可行解'), plan.reason)
  assert.ok(plan.reason.includes('maxActive=3'), plan.reason)

  // reserve=0 + maxActive=2 恰好是下界：1+1+0=2 可行
  const tight = planWaves({ sliceCount: 2, maxActive: 2, reserve: 0 })
  assert.equal(tight.fits, true)
  assert.equal(tight.workersPerWave, 1)
  assert.equal(tight.verifiersPerWave, 1)
  assert.equal(tight.waves, 2)
})

test('参数非法：fits=false 并指出哪个参数', () => {
  const zero = planWaves({ sliceCount: 0 })
  assert.equal(zero.fits, false)
  assert.ok(zero.reason.includes('sliceCount'), zero.reason)

  const fractional = planWaves({ sliceCount: 2.5 })
  assert.equal(fractional.fits, false)
  assert.ok(fractional.reason.includes('sliceCount'), fractional.reason)

  const badMax = planWaves({ sliceCount: 3, maxActive: 0 })
  assert.equal(badMax.fits, false)
  assert.ok(badMax.reason.includes('maxActive'), badMax.reason)

  const badReserve = planWaves({ sliceCount: 3, reserve: -1 })
  assert.equal(badReserve.fits, false)
  assert.ok(badReserve.reason.includes('reserve'), badReserve.reason)
})

test('maxFeasibleWidth：非法参数返回 0', () => {
  assert.equal(maxFeasibleWidth({ groupSize: 0 }), 0)
  assert.equal(maxFeasibleWidth({ maxActive: 1, reserve: 2 }), 0)
  assert.equal(maxFeasibleWidth({ reserve: -1 }), 0)
})
