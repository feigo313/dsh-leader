import test from 'node:test'
import assert from 'node:assert/strict'
import { checkConcurrencyLimit } from '../lib/capacity.js'

test('不设置（null / 非法）→ limited=false，插件不拦', () => {
  for (const limit of [null, undefined, 0, -1, 2.5, '4', NaN, Infinity, true, {}]) {
    const result = checkConcurrencyLimit({ active: 99, limit })
    assert.equal(result.limited, false, String(limit))
    assert.equal(result.limit, null)
    assert.equal(result.atLimit, false)
    assert.equal(result.reason, null)
  }
})

test('设置 N → active < N 不触限；active >= N 达限并给理由', () => {
  const below = checkConcurrencyLimit({ active: 2, limit: 3 })
  assert.equal(below.limited, true)
  assert.equal(below.limit, 3)
  assert.equal(below.active, 2)
  assert.equal(below.atLimit, false)
  assert.equal(below.reason, null)

  const at = checkConcurrencyLimit({ active: 3, limit: 3 })
  assert.equal(at.atLimit, true)
  assert.match(at.reason, /软限额 3/)
  assert.match(at.reason, /复用已有 agent/)

  const over = checkConcurrencyLimit({ active: 8, limit: 3 })
  assert.equal(over.atLimit, true)
  assert.match(over.reason, /当前 8/)
})

test('无 group / verifier / 波次语义：limit 不按宿主上限封顶', () => {
  // 32 是滑杆刻度上限，也允许作为软限额；函数不做 clamp。
  const result = checkConcurrencyLimit({ active: 16, limit: 32 })
  assert.equal(result.limited, true)
  assert.equal(result.limit, 32)
  assert.equal(result.atLimit, false)
  assert.ok(!('waves' in result))
  assert.ok(!('verifiers' in result))
})

test('非法 active 按 0 处理，不误拦', () => {
  for (const active of [undefined, -1, 2.5, '3', NaN]) {
    const result = checkConcurrencyLimit({ active, limit: 1 })
    assert.equal(result.active, 0, String(active))
    assert.equal(result.atLimit, false)
  }
})
