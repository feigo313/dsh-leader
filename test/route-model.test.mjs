import test from 'node:test'
import assert from 'node:assert/strict'
import { reconcileRouteModel } from '../index.js'

const routeOf = (fields) => ({ model: null, effort: null, ...fields })

test('reconcileRouteModel：未声明字段不算错', () => {
  const result = reconcileRouteModel(routeOf({}), { provider: 'openai', model: 'gpt-4o', reasoning_effort: 'low' })
  assert.deepEqual(result.declared, { model: null, effort: null })
  assert.deepEqual(result.actual, { provider: 'openai', model: 'openai/gpt-4o', effort: 'low' })
  assert.deepEqual(result.mismatches, [])

  assert.deepEqual(reconcileRouteModel(null, undefined).mismatches, [])
})

test('reconcileRouteModel：model 全写 / 纯 model / 带斜杠模型 id 都能对上', () => {
  const full = reconcileRouteModel(routeOf({ model: 'OpenAI/GPT-4o' }), { provider: 'openai', model: 'gpt-4o' })
  assert.deepEqual(full.mismatches, [])

  const bare = reconcileRouteModel(routeOf({ model: 'gpt-4o' }), { provider: 'openai', model: 'gpt-4o' })
  assert.deepEqual(bare.mismatches, [])

  const slashId = reconcileRouteModel(routeOf({ model: 'meta-llama/Llama-3' }), { model: 'meta-llama/Llama-3' })
  assert.deepEqual(slashId.mismatches, [])
})

test('reconcileRouteModel：声明了但实际缺失 / 不一致都记 mismatch', () => {
  const missing = reconcileRouteModel(routeOf({ model: 'gpt-4o', effort: 'high' }), {})
  assert.deepEqual(missing.actual, { provider: null, model: null, effort: null })
  assert.deepEqual(missing.mismatches, [
    { field: 'model', declared: 'gpt-4o', actual: null },
    { field: 'effort', declared: 'high', actual: null },
  ])

  const wrong = reconcileRouteModel(routeOf({ model: 'deepseek/v4', effort: 'high' }), {
    provider: 'openai',
    model: 'gpt-4o',
    reasoning_effort: 'LOW',
  })
  assert.deepEqual(wrong.mismatches, [
    { field: 'model', declared: 'deepseek/v4', actual: 'openai/gpt-4o' },
    { field: 'effort', declared: 'high', actual: 'LOW' },
  ])
})

test('reconcileRouteModel：effort 比较忽略大小写与首尾空白', () => {
  const result = reconcileRouteModel(routeOf({ effort: 'high' }), { reasoning_effort: ' HIGH ' })
  assert.deepEqual(result.mismatches, [])
  assert.equal(result.actual.effort, 'HIGH')
})

test('reconcileRouteModel：provider 单独存在不构成 model 匹配', () => {
  const result = reconcileRouteModel(routeOf({ model: 'gpt-4o' }), { provider: 'openai' })
  assert.deepEqual(result.actual, { provider: 'openai', model: null, effort: null })
  assert.deepEqual(result.mismatches, [{ field: 'model', declared: 'gpt-4o', actual: null }])
})
