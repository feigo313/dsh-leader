import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { createLeaderRuntime } from '../index.js'
import { createHttpApi } from '../lib/http-api.js'
import {
  normalizeReasoningEffort,
  matchDeclaredEffort,
  planSubagentEffort,
  findStaticSubagentEffort,
  findStaticSubagentAgentOptions,
} from '../lib/subagent-effort.js'

/* —— 纯函数 —— */

test('normalizeReasoningEffort：合法 id 保留、trim；空串=不覆盖；非法回落空串', () => {
  assert.equal(normalizeReasoningEffort('xhigh'), 'xhigh')
  assert.equal(normalizeReasoningEffort('  HIGH  '), 'HIGH')
  assert.equal(normalizeReasoningEffort(''), '')
  assert.equal(normalizeReasoningEffort('   '), '')
  assert.equal(normalizeReasoningEffort(undefined), '')
  for (const bad of [null, 1, true, {}, [], 'has space', 'bad/id', '-dash', 'x'.repeat(41)]) {
    assert.equal(normalizeReasoningEffort(bad), '', String(bad))
  }
})

test('matchDeclaredEffort：大小写不敏感，返回宿主声明写法；未声明/非数组不猜', () => {
  assert.equal(matchDeclaredEffort(['low', 'high', 'xhigh'], 'XHIGH'), 'xhigh')
  assert.equal(matchDeclaredEffort([' Low ', 'High'], 'low'), 'Low')
  assert.equal(matchDeclaredEffort(['low', 'high'], 'max'), null)
  assert.equal(matchDeclaredEffort(undefined, 'high'), null)
  assert.equal(matchDeclaredEffort(['', 3, null, 'high'], 'high'), 'high')
})

test('planSubagentEffort：对本地官方 spawn/fork 子代理、在声明内才 apply', () => {
  const base = {
    configured: 'xhigh', provider: 'spawn', local: true,
    current: { provider: 'p', model: 'm', reasoningEffort: undefined },
    staticEffort: '', declaredEfforts: ['low', 'high', 'xhigh'],
  }
  assert.deepEqual(planSubagentEffort(base), {
    action: 'apply', reason: 'apply',
    selection: { provider: 'p', model: 'm', reasoningEffort: 'xhigh' },
  })
  assert.equal(planSubagentEffort({ ...base, configured: '' }).reason, 'not-configured')
  assert.equal(planSubagentEffort({ ...base, provider: 'omp' }).reason, 'provider')
  const forkInherited = { ...base, provider: 'fork', current: { provider: 'p', model: 'm', reasoningEffort: 'high' } }
  assert.deepEqual(planSubagentEffort(forkInherited).selection, { provider: 'p', model: 'm', reasoningEffort: 'xhigh' }, 'fork inherited effort is replaceable')
  assert.equal(planSubagentEffort({ ...base, local: false }).reason, 'non-local')
  assert.equal(planSubagentEffort({ ...base, current: null }).reason, 'no-route')
  assert.equal(planSubagentEffort({ ...base, current: { provider: 'p' } }).reason, 'no-route')
  assert.equal(planSubagentEffort({ ...base, declaredEfforts: ['low', 'high'] }).reason, 'undeclared')
  assert.equal(planSubagentEffort({ ...base, declaredEfforts: [] }).reason, 'undeclared')
  assert.equal(planSubagentEffort({ ...base, configured: 'high', current: { ...base.current, reasoningEffort: 'high' }, staticEffort: 'high' }).reason, 'already-set')
})

test('planSubagentEffort：显式 effort 优先；官方静态默认可被本页设置覆盖', () => {
  const base = {
    configured: 'xhigh', provider: 'spawn', local: true,
    current: { provider: 'p', model: 'm', reasoningEffort: 'low' },
    staticEffort: '', declaredEfforts: ['low', 'high', 'xhigh'],
  }
  assert.equal(planSubagentEffort(base).reason, 'explicit-effort', 'defined effort with no static config is explicit')
  assert.equal(planSubagentEffort({ ...base, staticEffort: 'high' }).reason, 'explicit-effort', 'low differs from static high')
  const staticHigh = { ...base, current: { ...base.current, reasoningEffort: 'high' }, staticEffort: 'high' }
  assert.deepEqual(planSubagentEffort(staticHigh).selection, { provider: 'p', model: 'm', reasoningEffort: 'xhigh' }, 'static default is overridden')
  assert.equal(planSubagentEffort({ ...staticHigh, configured: 'high' }).reason, 'already-set')
})

test('planSubagentEffort：fork 有官方默认模型时切成该模型并套档位；未保存时保留继承路由', () => {
  const fork = {
    configured: 'high', provider: 'fork', local: true,
    current: { provider: 'dsh-opencode-go', model: 'deepseek-v4.1-flash', reasoningEffort: 'high' },
    defaultRoute: { provider: 'dsh-opencode-go', model: 'hy4-flash' },
    declaredFor: (_provider, model) => model === 'hy4-flash'
      ? ['low', 'high', 'xhigh']
      : model === 'deepseek-v4.1-flash' ? ['high', 'xhigh'] : ['high'],
  }
  assert.deepEqual(planSubagentEffort(fork).selection, {
    provider: 'dsh-opencode-go', model: 'hy4-flash', reasoningEffort: 'high',
  }, 'fork switches to the official default model and applies the chosen effort')
  const noEffort = planSubagentEffort({ ...fork, configured: '' }).selection
  assert.deepEqual(noEffort, { provider: 'dsh-opencode-go', model: 'hy4-flash' }, 'empty effort drops the inherited level when switching')
  assert.equal(noEffort.reasoningEffort, undefined)
  assert.equal(planSubagentEffort({ ...fork, defaultRoute: null }).reason, 'already-set', 'no default route keeps inherited route/effort')
  assert.equal(planSubagentEffort({ ...fork, defaultRoute: null, configured: '' }).reason, 'not-configured')
  assert.deepEqual(planSubagentEffort({ ...fork, defaultRoute: null, configured: 'xhigh' }).selection, {
    provider: 'dsh-opencode-go', model: 'deepseek-v4.1-flash', reasoningEffort: 'xhigh',
  })
  const undeclared = planSubagentEffort({ ...fork, configured: 'max' })
  assert.equal(undeclared.effortReason, 'undeclared')
  assert.deepEqual(undeclared.selection, { provider: 'dsh-opencode-go', model: 'hy4-flash' })
})

/* —— 读官方静态配置（只读） —— */

test('findStaticSubagentEffort：读顶层与预设内 plugins 的 tool-subagent 配置；读不到/坏形状返回空', () => {
  const editor = {
    configuration: () => [
      { override: { plugins: [
        { id: 'tool-subagent', name: '@deepseek-ai/dsh-tool-subagent', config: { provider: 'spawn', toolName: 'subagent', agentOptions: { provider: 'p', model: 'm', reasoningEffort: 'high' } } },
        { id: 'tool-subagent-fork', name: '@deepseek-ai/dsh-tool-subagent', config: { provider: 'fork', toolName: 'subagent_fork' } },
      ] }, entry: { options: { id: 'preset-standard', config: {} } } },
      { override: { provider: 'spawn' }, entry: { options: { id: 'tool-other', config: {} } } },
    ],
  }
  assert.equal(findStaticSubagentEffort(editor, 'spawn'), 'high')
  assert.equal(findStaticSubagentEffort(editor, 'fork'), '')
  assert.equal(findStaticSubagentEffort({ configuration: () => { throw new Error('boom') } }, 'spawn'), '')
  assert.equal(findStaticSubagentEffort(null, 'spawn'), '')
  const topLevel = { configuration: () => [{ override: { provider: 'spawn', agentOptions: { reasoningEffort: 'max' } }, entry: { options: { config: {} } } }] }
  assert.equal(findStaticSubagentEffort(topLevel, 'spawn'), 'max')
})

test('findStaticSubagentAgentOptions：只读返回 provider/model/reasoningEffort；无 agentOptions 返回 null', () => {
  const editor = {
    configuration: () => [
      { override: { plugins: [
        { id: 'tool-subagent', config: { provider: 'spawn', toolName: 'subagent', agentOptions: { provider: 'dsh-opencode-go', model: 'hy4-flash', reasoningEffort: 'high' } } },
        { id: 'tool-subagent-fork', config: { provider: 'fork', toolName: 'subagent_fork' } },
      ] }, entry: { options: { id: 'preset-standard', config: {} } } },
    ],
  }
  assert.deepEqual(findStaticSubagentAgentOptions(editor, 'spawn'), {
    provider: 'dsh-opencode-go', model: 'hy4-flash', reasoningEffort: 'high',
  })
  assert.equal(findStaticSubagentEffort(editor, 'spawn'), 'high', '旧 helper 行为不变')
  assert.equal(findStaticSubagentAgentOptions(editor, 'fork'), null)
  assert.equal(findStaticSubagentAgentOptions({ configuration: () => [{ override: { provider: 'spawn' } }] }, 'spawn'), null)
  assert.equal(findStaticSubagentAgentOptions({ configuration: () => { throw new Error('boom') } }, 'spawn'), null)
  assert.equal(findStaticSubagentAgentOptions(null, 'spawn'), null)
  const partial = { configuration: () => [{ override: { provider: 'spawn', agentOptions: { reasoningEffort: 'max' } } }] }
  assert.deepEqual(findStaticSubagentAgentOptions(partial, 'spawn'), {
    provider: '', model: '', reasoningEffort: 'max',
  })
})

test('F2 集成：静态 tool-subagent agentOptions 经 modelCatalog 与 GET /models 只读暴露', async (t) => {
  const home = tempHome(t)
  const editor = {
    configuration: () => [{
      override: { plugins: [
        { id: 'tool-subagent', config: { provider: 'spawn', toolName: 'subagent', agentOptions: { provider: 'dsh-opencode-go', model: 'hy4-flash', reasoningEffort: 'high' } } },
      ] },
    }],
  }
  const runtime = createLeaderRuntime({
    ctx: { get: (name) => (name === 'configEditor' ? editor : null) },
    config: { enabled: false },
    configPath: join(home, 'dsh-leader', 'config.json'),
    modelSelectionService: {
      defaultRoute: () => undefined,
      allowedRoutes: () => undefined,
      config: { enabled: { get: () => false }, allowedModels: { get: () => [{ provider: 'dsh-opencode-go', model: 'hy4-flash' }] }, defaultModel: { get: () => undefined } },
    },
  })
  t.after(() => runtime.dispose())

  const catalog = runtime.modelCatalog()
  assert.equal(catalog.defaultInherited, true)
  assert.equal(catalog.defaultModel, null)
  assert.equal(catalog.effectiveRoutePinned, true)
  assert.deepEqual(catalog.staticAgentOptions, {
    provider: 'dsh-opencode-go', model: 'hy4-flash', reasoningEffort: 'high',
  })

  const api = createHttpApi({ runtime })
  const req = Readable.from([])
  req.method = 'GET'
  req.url = '/dsh-leader/api/models'
  req.headers = {}
  req.socket = { remoteAddress: '127.0.0.1' }
  let body = ''
  await api.handler(req, { writeHead: () => {}, end: (text) => { body += text } })
  const http = JSON.parse(body)
  assert.equal(http.defaultInherited, true)
  assert.equal(http.effectiveRoutePinned, true)
  assert.deepEqual(http.staticAgentOptions, {
    provider: 'dsh-opencode-go', model: 'hy4-flash', reasoningEffort: 'high',
  })
})

/* —— 运行期：subagent/start 时调用宿主 Agent.model.select() —— */

function tempHome(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-leader-effort-'))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = dir
  t.after(() => {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

const LLM = {
  listProviders: () => [{ id: 'p' }],
  listModels: async () => [{ id: 'm' }, { id: 'other' }, { id: 'plain' }],
  resolveModelInfo: async (_provider, model) => {
    if (model === 'm') return { id: 'm', reasoning: { efforts: [{ id: 'low' }, { id: 'high' }, { id: 'xhigh' }], defaultEffort: 'high' } }
    if (model === 'other') return { id: 'other', reasoning: { efforts: [{ id: 'high' }, { id: 'xhigh' }], defaultEffort: 'high' } }
    return { id: 'plain' }
  },
}

async function setup(t, {
  config = { subagentReasoningEffort: 'xhigh' }, children = {}, staticEffort, defaultRoute, modelSelectionEnabled = false,
} = {}) {
  const home = tempHome(t)
  const runtime = createLeaderRuntime({
    ctx: {},
    config: { enabled: false, ...config },
    configPath: join(home, 'dsh-leader', 'config.json'),
    llmService: LLM,
    staticSubagentEffort: typeof staticEffort === 'function' ? staticEffort : undefined,
    modelSelectionService: defaultRoute === undefined && modelSelectionEnabled !== true ? undefined : {
      defaultRoute: () => defaultRoute,
      config: { enabled: modelSelectionEnabled },
    },
  })
  t.after(() => runtime.dispose())
  await runtime.modelCatalogAsync()
  runtime.setAgentsService({ get: (id) => children[id] ?? null })
  return { runtime, children }
}

function childWith(current) {
  const calls = []
  return {
    calls,
    model: {
      current: () => current,
      select: (selection) => { calls.push(selection) },
    },
  }
}

test('运行期：配置了 xhigh 时，官方 spawn 子代理启动即在首步前被改成 xhigh（OFF 会话也生效）', async (t) => {
  const child = childWith({ provider: 'p', model: 'm', reasoningEffort: undefined })
  const { runtime } = await setup(t, { children: { 'child-1': child } })
  assert.equal(runtime.config.enabled, false)
  runtime.onSubagentStart({ runId: 'r1', id: 'child-1', parentSessionId: 'root-1', provider: 'spawn', local: true })
  assert.deepEqual(child.calls, [{ provider: 'p', model: 'm', reasoningEffort: 'xhigh' }])
  const rows = runtime.readAudit().filter((row) => row.event === 'subagent-effort')
  assert.equal(rows.length, 1)
  assert.equal(rows[0].action, 'applied')
  assert.equal(rows[0].effort, 'xhigh')
})

test('运行期：配置空串不接管；模型未声明/子代理未声明不写；fork 生效、非本地不写', async (t) => {
  const c1 = childWith({ provider: 'p', model: 'm', reasoningEffort: undefined })
  const c2 = childWith({ provider: 'p', model: 'plain', reasoningEffort: undefined })
  const c3 = childWith({ provider: 'p', model: 'm', reasoningEffort: undefined })
  const c4 = childWith({ provider: 'p', model: 'm', reasoningEffort: undefined })
  const { runtime } = await setup(t, { config: { subagentReasoningEffort: '' }, children: { a: c1, b: c2, c: c3, d: c4 } })
  runtime.onSubagentStart({ runId: 'r0', id: 'a', parentSessionId: 'root', provider: 'spawn', local: true })
  assert.equal(c1.calls.length, 0)
  const patched = runtime.patchConfig({ subagentReasoningEffort: 'max' })
  assert.equal(patched.ok, true)
  assert.equal(patched.config.subagentReasoningEffort, 'max')
  runtime.onSubagentStart({ runId: 'r1', id: 'a', parentSessionId: 'root', provider: 'spawn', local: true })
  assert.equal(c1.calls.length, 0, 'max is not declared by p/m')
  runtime.patchConfig({ subagentReasoningEffort: 'high' })
  runtime.onSubagentStart({ runId: 'r2', id: 'b', parentSessionId: 'root', provider: 'spawn', local: true })
  assert.equal(c2.calls.length, 0, 'plain model declares no thinking levels')
  runtime.onSubagentStart({ runId: 'r3', id: 'd', parentSessionId: 'root', provider: 'fork', local: true })
  assert.deepEqual(c4.calls, [{ provider: 'p', model: 'm', reasoningEffort: 'high' }], 'fork receives the configured effort')
  runtime.onSubagentStart({ runId: 'r4', id: 'c', parentSessionId: 'root', provider: 'spawn', local: false })
  assert.equal(c3.calls.length, 0, 'non-local provider untouched')
  runtime.onSubagentStart({ runId: 'r5', id: 'c', parentSessionId: 'root', provider: 'spawn', local: true })
  assert.deepEqual(c3.calls, [{ provider: 'p', model: 'm', reasoningEffort: 'high' }], 'hot config change applies to next start')
})

test('运行期：显式 effort 保留；官方静态默认 high 会被本页 xhigh 覆盖', async (t) => {
  const explicit = childWith({ provider: 'p', model: 'm', reasoningEffort: 'low' })
  const staticHigh = childWith({ provider: 'p', model: 'm', reasoningEffort: 'high' })
  const { runtime } = await setup(t, {
    children: { explicit, stat: staticHigh },
    staticEffort: (provider) => provider === 'spawn' ? 'high' : '',
    modelSelectionEnabled: true,
  })
  runtime.onSubagentStart({ runId: 'r1', id: 'explicit', parentSessionId: 'root', provider: 'spawn', local: true })
  assert.equal(explicit.calls.length, 0, 'explicit low differs from static high and is respected')
  runtime.onSubagentStart({ runId: 'r2', id: 'stat', parentSessionId: 'root', provider: 'spawn', local: true })
  assert.deepEqual(staticHigh.calls, [{ provider: 'p', model: 'm', reasoningEffort: 'xhigh' }])
  const skips = runtime.readAudit().filter((row) => row.event === 'subagent-effort')
  assert.equal(skips[0].action, 'skipped')
  assert.equal(skips[0].reason, 'explicit-effort')
})

test('运行期：fork 继承的档位被本页 xhigh 覆盖，模型路由保持不变', async (t) => {
  const forked = childWith({ provider: 'p', model: 'm', reasoningEffort: 'high' })
  const { runtime } = await setup(t, { children: { forked } })
  runtime.onSubagentStart({ runId: 'rf', id: 'forked', parentSessionId: 'root', provider: 'fork', local: true })
  assert.deepEqual(forked.calls, [{ provider: 'p', model: 'm', reasoningEffort: 'xhigh' }])
  assert.equal(forked.calls[0].provider, 'p', 'provider is not changed')
  assert.equal(forked.calls[0].model, 'm', 'model is not changed')
  const row = runtime.readAudit().find((entry) => entry.event === 'subagent-effort')
  assert.equal(row.action, 'applied')
  assert.equal(row.effort, 'xhigh')
})

test('运行期：fork 有官方默认模型时切换到该模型并应用本页档位；未保存时保留继承路由', async (t) => {
  const forked = childWith({ provider: 'p', model: 'other', reasoningEffort: 'high' })
  const { runtime } = await setup(t, {
    config: { subagentReasoningEffort: 'high' },
    children: { forked },
    defaultRoute: { provider: 'p', model: 'm' },
  })
  runtime.onSubagentStart({ runId: 'rm', id: 'forked', parentSessionId: 'root', provider: 'fork', local: true })
  assert.deepEqual(forked.calls, [{ provider: 'p', model: 'm', reasoningEffort: 'high' }])
  const row = runtime.readAudit().find((entry) => entry.event === 'subagent-effort')
  assert.equal(row.action, 'applied')
  assert.equal(row.model, 'm')
  assert.equal(row.effort, 'high')
})

test('运行期：模型选择关闭时，续聊的 spawn 也会校正到当前官方默认模型与本页档位', async (t) => {
  const resumed = childWith({ provider: 'p', model: 'other', reasoningEffort: 'high' })
  const { runtime } = await setup(t, {
    config: { subagentReasoningEffort: 'xhigh' },
    children: { resumed },
    defaultRoute: { provider: 'p', model: 'm' },
    modelSelectionEnabled: false,
  })
  runtime.onSubagentStart({ runId: 'rs', id: 'resumed', parentSessionId: 'root', provider: 'spawn', local: true })
  assert.deepEqual(resumed.calls, [{ provider: 'p', model: 'm', reasoningEffort: 'xhigh' }])
})

test('运行期：子代理/模型 API 缺失只跳过，不抛、不影响 start 记账', async (t) => {
  const noModel = { model: { current: () => ({ provider: 'p', model: 'm' }) } }
  const { runtime } = await setup(t, { children: { broken: noModel } })
  assert.doesNotThrow(() => runtime.onSubagentStart({ runId: 'r1', id: 'broken', parentSessionId: 'root', provider: 'spawn', local: true }))
  assert.equal(runtime.status('root').activeCount, 1, 'start accounting still happens')
  assert.doesNotThrow(() => runtime.onSubagentStart({ runId: 'r2', id: 'missing', parentSessionId: 'root', provider: 'spawn', local: true }))
  const rows = runtime.readAudit().filter((row) => row.event === 'subagent-effort')
  assert.ok(rows.some((row) => row.reason === 'host-api-unavailable'))
})
