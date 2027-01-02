import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { createLeaderRuntime } from '../index.js'
import { createHttpApi } from '../lib/http-api.js'
import {
  createModelsSource, normalizeModelList, parseProfilePatch,
  PROFILE_PATCH_NAME, MODELS_ENV_NAME,
} from '../lib/models-source.js'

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

test('models-source：defaultRoute 不在允许列表里也排首位并进入候选（默认模型独立于允许列表）', () => {
  const snap = sourceWith(() => ({
    allowedRoutes: () => [{ provider: 'p', model: 'a' }, { provider: 'p', model: 'b' }],
    defaultRoute: () => ({ provider: 'x', model: 'z' }),
  })).read()
  assert.deepEqual(snap.models.map((row) => row.id), ['x/z', 'p/a', 'p/b'])
  assert.equal(snap.defaultModel, 'x/z')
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

test('models-source：官方关闭且默认模型是另一款（GLM 场景）时，defaultModel 仍是官方默认而不是允许列表首项', () => {
  const snap = sourceWith(() => ({
    allowedRoutes: () => undefined,
    defaultRoute: () => ({ provider: 'dsh-opencode-go', model: 'glm-5.3-flash' }),
    config: {
      enabled: { get: () => false },
      allowedModels: { get: () => [{ provider: 'dsh-opencode-go', model: 'hy4-flash' }] },
      defaultModel: { get: () => ({ provider: 'dsh-opencode-go', model: 'glm-5.3-flash' }) },
    },
  })).read()
  assert.equal(snap.enabled, false)
  assert.equal(snap.defaultModel, 'dsh-opencode-go/glm-5.3-flash')
  assert.deepEqual(snap.models.map((row) => row.id), [
    'dsh-opencode-go/glm-5.3-flash',
    'dsh-opencode-go/hy4-flash',
  ])
})

test('models-source：旧服务没有 defaultRoute() 时回落到 config.defaultModel；两者都无仍取列表首项', () => {
  const withConfig = sourceWith(() => ({
    allowedRoutes: () => undefined,
    config: {
      enabled: { get: () => false },
      allowedModels: { get: () => [{ provider: 'p', model: 'a' }] },
      defaultModel: { get: () => ({ provider: 'p', model: 'b' }) },
    },
  })).read()
  assert.equal(withConfig.defaultModel, 'p/b')
  assert.deepEqual(withConfig.models.map((row) => row.id), ['p/b', 'p/a'])
  const legacy = sourceWith(() => ({
    allowedRoutes: () => undefined,
    config: { enabled: { get: () => false }, allowedModels: { get: () => [{ provider: 'p', model: 'a' }] } },
  })).read()
  assert.equal(legacy.defaultModel, 'p/a')
})

test('models-source：现代宿主 defaultRoute() 返回 undefined（跟随父 Agent）时不再把允许列表首项当默认模型', () => {
  const snap = sourceWith(() => ({
    allowedRoutes: () => undefined,
    defaultRoute: () => undefined,
    config: {
      enabled: { get: () => false },
      allowedModels: { get: () => [{ provider: 'dsh-opencode-go', model: 'hy4-flash' }] },
      defaultModel: { get: () => undefined },
    },
  })).read()
  assert.equal(snap.source, 'host-service')
  assert.equal(snap.enabled, false)
  assert.equal(snap.selectionDisabled, true)
  assert.deepEqual(snap.models.map((row) => row.id), ['dsh-opencode-go/hy4-flash'])
  assert.equal(snap.defaultModel, null, '跟随父 Agent 时不得把允许列表首项当成官方默认模型')
  assert.equal(snap.defaultInherited, true)
})

test('models-source：现代宿主启用允许列表且未保存默认模型时保留列表原序并标记继承', () => {
  const snap = sourceWith(() => ({
    allowedRoutes: () => [{ provider: 'p', model: 'a' }, { provider: 'p', model: 'b' }],
    defaultRoute: () => undefined,
    config: { enabled: { get: () => true }, allowedModels: { get: () => [] } },
  })).read()
  assert.equal(snap.enabled, true)
  assert.deepEqual(snap.models.map((row) => row.id), ['p/a', 'p/b'])
  assert.equal(snap.defaultModel, null)
  assert.equal(snap.defaultInherited, true)
})

test('models-source：显式 defaultRoute 有效时 defaultInherited 为 false', () => {
  const snap = sourceWith(() => ({
    allowedRoutes: () => undefined,
    defaultRoute: () => ({ provider: 'p', model: 'b' }),
    config: { enabled: { get: () => false }, allowedModels: { get: () => [{ provider: 'p', model: 'a' }] } },
  })).read()
  assert.equal(snap.defaultModel, 'p/b')
  assert.equal(snap.defaultInherited, false)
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
  assert.equal(snapshot.defaultModel, null, 'env 只是参考列表，不是官方默认模型')
  assert.equal(snapshot.defaultInherited, true)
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

test('parseProfilePatch：读取默认模型（块式 / 流式），保留 enabled 与 allowedModels', () => {
  const parsed = parseProfilePatch([
    '- id: subagent-model-selection-settings',
    '  config:',
    '    enabled: false',
    '    allowedModels:',
    '      - provider: dsh-opencode-go',
    '        model: hy4-flash',
    '    defaultModel:',
    '      provider: dsh-opencode-go',
    '      model: glm-5.3-flash',
  ].join('\n'))
  assert.equal(parsed.enabled, false)
  assert.deepEqual(parsed.allowedModels, [{ provider: 'dsh-opencode-go', model: 'hy4-flash' }])
  assert.deepEqual(parsed.defaultModel, { provider: 'dsh-opencode-go', model: 'glm-5.3-flash' })
  const inline = parseProfilePatch([
    '- id: subagent-model-selection-settings',
    '  config:',
    '    enabled: true',
    '    defaultModel: { provider: p, model: m }',
  ].join('\n'))
  assert.deepEqual(inline.defaultModel, { provider: 'p', model: 'm' })
})

/* —— F1：profile-patch / env 回退不得把参考列表首项误报成官方默认模型 —— */

const PATCH_INHERITED = [
  '- id: subagent-model-selection-settings',
  '  config:',
  '    enabled: false',
  '    allowedModels:',
  '      - provider: dsh-opencode-go',
  '        model: hy4-flash',
].join('\n')

function patchSource(text, extras = {}) {
  return createModelsSource(Object.assign({
    home: '/isolated-home',
    hostService: null,
    env: () => undefined,
    listPatches: () => [{ file: '/isolated-home/profiles/standard/' + PROFILE_PATCH_NAME, profile: 'standard' }],
    readText: () => text,
    statFile: () => ({ mtimeMs: 1, size: text.length }),
  }, extras))
}

test('F1 profile-patch 回退：无保存 defaultModel 时标记继承，不把允许列表首项当默认模型', () => {
  const snap = patchSource(PATCH_INHERITED).read()
  assert.equal(snap.source, 'profile-patch')
  assert.equal(snap.profile, 'standard')
  assert.equal(snap.enabled, false)
  assert.equal(snap.selectionDisabled, true)
  assert.deepEqual(snap.models.map((m) => m.id), ['dsh-opencode-go/hy4-flash'])
  assert.equal(snap.defaultModel, null)
  assert.equal(snap.defaultInherited, true)
})

test('F1 profile-patch 回退：显式 defaultModel 仍排首位且 defaultInherited 为 false', () => {
  const snap = patchSource(PATCH_INHERITED + '\n    defaultModel:\n      provider: dsh-opencode-go\n      model: glm-5.3-flash\n').read()
  assert.equal(snap.source, 'profile-patch')
  assert.deepEqual(snap.models.map((m) => m.id), [
    'dsh-opencode-go/glm-5.3-flash',
    'dsh-opencode-go/hy4-flash',
  ])
  assert.equal(snap.defaultModel, 'dsh-opencode-go/glm-5.3-flash')
  assert.equal(snap.defaultInherited, false)
})

test('F1 env 回退：标记 defaultInherited 并保留参考列表', () => {
  const snap = createModelsSource({
    home: '', hostService: null, env: () => 'dsh-opencode-go/hy4-flash',
  }).read()
  assert.equal(snap.source, 'env')
  assert.deepEqual(snap.models.map((m) => m.id), ['dsh-opencode-go/hy4-flash'])
  assert.equal(snap.defaultModel, null)
  assert.equal(snap.defaultInherited, true)
})

test('F1 集成：隔离 DSH_HOME 的 profile-patch 回退经 runtime.modelCatalog 与 GET /models 均为继承态', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-leader-f1-'))
  const prevHome = process.env.DSH_HOME
  const prevEnv = process.env[MODELS_ENV_NAME]
  const prevProfile = process.env.DSH_PROFILE
  const prevProfileName = process.env.DSH_PROFILE_NAME
  process.env.DSH_HOME = dir
  delete process.env[MODELS_ENV_NAME]
  delete process.env.DSH_PROFILE
  delete process.env.DSH_PROFILE_NAME
  t.after(() => {
    if (prevHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevHome
    if (prevEnv === undefined) delete process.env[MODELS_ENV_NAME]
    else process.env[MODELS_ENV_NAME] = prevEnv
    if (prevProfile === undefined) delete process.env.DSH_PROFILE
    else process.env.DSH_PROFILE = prevProfile
    if (prevProfileName === undefined) delete process.env.DSH_PROFILE_NAME
    else process.env.DSH_PROFILE_NAME = prevProfileName
    rmSync(dir, { recursive: true, force: true })
  })
  mkdirSync(join(dir, 'profiles', 'standard'), { recursive: true })
  writeFileSync(join(dir, 'profiles', 'standard', PROFILE_PATCH_NAME), PATCH_INHERITED)
  const runtime = createLeaderRuntime({
    ctx: {},
    config: { enabled: false },
    configPath: join(dir, 'dsh-leader', 'config.json'),
    modelSelectionService: null,
  })
  t.after(() => runtime.dispose())

  const catalog = runtime.modelCatalog()
  assert.equal(catalog.source, 'profile-patch')
  assert.equal(catalog.defaultModel, null)
  assert.equal(catalog.defaultInherited, true)
  assert.deepEqual(catalog.models.map((m) => m.id), ['dsh-opencode-go/hy4-flash'])

  const api = createHttpApi({ runtime })
  const req = Readable.from([])
  req.method = 'GET'
  req.url = '/dsh-leader/api/models'
  req.headers = {}
  req.socket = { remoteAddress: '127.0.0.1' }
  let body = ''
  await api.handler(req, { writeHead: () => {}, end: (text) => { body += text } })
  const http = JSON.parse(body)
  assert.equal(http.source, 'profile-patch')
  assert.equal(http.defaultModel, null)
  assert.equal(http.defaultInherited, true)
  assert.deepEqual(http.models.map((m) => m.id), ['dsh-opencode-go/hy4-flash'])
})
