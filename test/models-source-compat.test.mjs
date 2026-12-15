import test from 'node:test'
import assert from 'node:assert/strict'
import { createModelsSource, normalizeModelList, parseProfilePatch } from '../lib/models-source.js'

/** 无 $DSH_HOME、无 env：只靠 hostService 说话，验证宿主分支本身。 */
function sourceWith(hostService) {
  return createModelsSource({ hostService, env: () => undefined })
}

test('models-source：旧宿主 current() 仍被优先使用', () => {
  const snap = sourceWith(() => ({
    current: () => ({ enabled: true, allowedModels: [{ provider: 'p', model: 'a' }, { provider: 'p', model: 'b' }] }),
    config: { enabled: { get: () => true }, allowedModels: { get: () => [] } },
  })).read()
  assert.equal(snap.source, 'host-service')
  assert.equal(snap.enabled, true)
  assert.deepEqual(snap.models.map((row) => row.id), ['p/a', 'p/b'])
})

test('models-source：0.2.3-alpha 只有 allowedRoutes() 时也能读到，且 defaultRoute 排首位', () => {
  const snap = sourceWith(() => ({
    allowedRoutes: () => [{ provider: 'p', model: 'a' }, { provider: 'p', model: 'b' }, { provider: 'p', model: 'c' }],
    defaultRoute: () => ({ provider: 'p', model: 'b' }),
  })).read()
  assert.equal(snap.source, 'host-service')
  assert.equal(snap.enabled, true)
  assert.equal(snap.selectionDisabled, false)
  assert.deepEqual(snap.models.map((row) => row.id), ['p/b', 'p/a', 'p/c'])
  assert.equal(snap.defaultModel, 'p/b')
})

test('models-source：defaultRoute 不在候选里时顺序不变', () => {
  const snap = sourceWith(() => ({
    allowedRoutes: () => [{ provider: 'p', model: 'a' }, { provider: 'p', model: 'b' }],
    defaultRoute: () => ({ provider: 'x', model: 'z' }),
  })).read()
  assert.deepEqual(snap.models.map((row) => row.id), ['p/a', 'p/b'])
})

test('models-source：allowedRoutes 抛错（enabled 但列表为空）时回落到 config 直读', () => {
  const snap = sourceWith(() => ({
    allowedRoutes: () => { throw new Error('enabled subagent model selection requires at least one allowed model') },
    defaultRoute: () => undefined,
    config: { enabled: { get: () => true }, allowedModels: { get: () => [{ provider: 'q', model: 'm' }] } },
  })).read()
  assert.equal(snap.source, 'host-service')
  assert.equal(snap.enabled, true)
  assert.deepEqual(snap.models.map((row) => row.id), ['q/m'])
})

test('models-source：allowedRoutes() 返回 undefined（官方关闭）时保留 config 里的参考列表', () => {
  const snap = sourceWith(() => ({
    allowedRoutes: () => undefined,
    defaultRoute: () => ({ provider: 'p', model: 'a' }),
    config: { enabled: { get: () => false }, allowedModels: { get: () => [{ provider: 'p', model: 'a' }] } },
  })).read()
  assert.equal(snap.enabled, false)
  assert.equal(snap.selectionDisabled, true)
  assert.deepEqual(snap.models.map((row) => row.id), ['p/a'])
})

test('models-source：两者都没有时如实降级', () => {
  const snap = sourceWith(() => ({})).read()
  assert.equal(snap.degraded, true)
  assert.deepEqual(snap.models, [])
})
test('M20 DSH_LEADER_MODELS 兜底：split 后逐项 trim 并剥成对引号', () => {
  assert.deepEqual(
    normalizeModelList(['"openai/gpt-5"', '"qwen4"']).map((m) => m.id),
    ['openai/gpt-5', 'qwen4'],
  )
  assert.deepEqual(
    normalizeModelList(["'basalt/qwen4'"]).map((m) => m.id),
    ['basalt/qwen4'],
  )
  // 不成对的引号不动，绝不吞半截 id
  assert.deepEqual(normalizeModelList(['"half']).map((m) => m.id), ['"half'])
  // 叠层引号 + 首尾空白
  assert.deepEqual(normalizeModelList(['  \'"x/y"\'  ']).map((m) => m.id), ['x/y'])
})

test('M20 env 兜底端到端产出干净 id；YAML 主路径不回归', () => {
  const source = createModelsSource({ home: '', hostService: null, env: () => '"openai/gpt-5", qwen4' })
  const snapshot = source.read()
  assert.equal(snapshot.source, 'env')
  assert.deepEqual(snapshot.models.map((m) => m.id), ['openai/gpt-5', 'qwen4'])
  assert.equal(snapshot.defaultModel, 'openai/gpt-5')
  // YAML 主路径（块式 + 流式带引号值）依旧由 unquote 负责剥引号
  const blockYaml = parseProfilePatch([
    'plugins:',
    '  - id: subagent-model-selection-settings',
    '    config:',
    '      enabled: true',
    '      allowedModels:',
    '        - provider: "openai"',
    '          model: \'gpt-5\'',
    '        - { provider: a, model: b }',
  ].join('\n'))
  assert.deepEqual(normalizeModelList(blockYaml.allowedModels).map((m) => m.id), ['openai/gpt-5', 'a/b'])
})
