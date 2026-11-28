import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { apply, splitModelRoute } from '../index.js'
import { createEffortCatalog } from '../lib/effort-catalog.js'
import { createModelsSource } from '../lib/models-source.js'

const PREFIX = '/dsh-leader/api'

/** 每个用例独立 $DSH_HOME，避免 audit / 会话状态 / 配置串档。 */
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

/**
 * 假宿主 llm 服务：形状照 dsh-llm 的 LlmRuntime（listProviders / listModels / resolveModelInfo）。
 * declared: { 'provider/model': ['low', 'medium'] }；值为 undefined 的模型 = 宿主没有声明档位。
 */
function fakeLlm(declared = {}, options = {}) {
  const byProvider = new Map()
  for (const key of Object.keys(declared)) {
    const slash = key.indexOf('/')
    const provider = key.slice(0, slash)
    const model = key.slice(slash + 1)
    if (!byProvider.has(provider)) byProvider.set(provider, [])
    const listed = byProvider.get(provider)
    if (!listed.includes(model)) listed.push(model)
  }
  return {
    listProviders: () => [...byProvider.keys()].map((id) => ({ id, name: id })),
    listModels: async (provider) => (byProvider.get(provider) ?? []).map((id) => ({ id, name: id })),
    resolveModelInfo: async (provider, model) => {
      if (typeof options.fail === 'function' && options.fail(provider, model)) {
        throw new Error('resolve boom')
      }
      const efforts = declared[provider + '/' + model]
      if (efforts === undefined) return { id: model, name: model }
      return {
        id: model,
        name: model,
        reasoning: {
          efforts: efforts.map((id) => ({ id, name: id.toUpperCase() })),
          ...(options.defaultEffort === undefined ? {} : { defaultEffort: options.defaultEffort }),
        },
      }
    },
  }
}

/** 最小 stub ctx；llm / settings 走 ctx.get。 */
function harness(t, options = {}) {
  const home = tempHome(t)
  const routes = []
  const handlers = new Map()
  const ctx = {
    effect: (fn) => {
      const disposer = fn()
      return typeof disposer === 'function' ? disposer : () => {}
    },
    systemPrompt: { section: () => () => {} },
    on: (event, handler) => {
      handlers.set(event, handler)
      return () => {}
    },
    webServer: { register: (route) => {
      routes.push(route)
      return () => {}
    } },
    get: (name) => {
      if (name === 'llm') return options.llm ?? null
      if (name === 'settings') return options.settings ?? null
      return undefined
    },
  }
  ctx.inject = (deps, callback) => {
    if (deps.every((dep) => ctx[dep] !== undefined && ctx[dep] !== null)) callback(ctx)
    return () => {}
  }
  const runtime = apply(ctx, {
    routeGate: 'audit',
    selfExecCheck: 'off',
    selfExecReadRun: 'off',
    archiveOnComplete: false,
    ...options.config,
  })
  t.after(() => runtime.dispose())
  assert.equal(routes.length, 1, '应挂一条 HTTP 路由')
  return { home, routes, handlers, runtime, route: routes[0] }
}

function makeRequest({ method = 'GET', url = '/', body, remoteAddress = '127.0.0.1' } = {}) {
  const chunks = body === undefined
    ? []
    : [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8')]
  const req = Readable.from(chunks)
  req.method = method
  req.url = url
  req.headers = {}
  req.socket = { remoteAddress }
  return req
}

function makeResponse() {
  const res = {
    statusCode: 0,
    headers: Object.create(null),
    body: '',
    headersSent: false,
    writableEnded: false,
  }
  res.writeHead = (code, headers) => {
    res.statusCode = code
    res.headersSent = true
    Object.assign(res.headers, headers ?? {})
  }
  res.end = (text) => {
    if (typeof text === 'string') res.body += text
    res.writableEnded = true
  }
  return res
}

async function call(route, options = {}) {
  const req = makeRequest(options)
  const res = makeResponse()
  await route.handler(req, res)
  let json = null
  try {
    json = JSON.parse(res.body)
  } catch {
    json = null
  }
  assert.notEqual(res.statusCode, 0, 'handler 必须写响应：' + res.body)
  return { status: res.statusCode, json, body: res.body }
}

const api = (subPath) => PREFIX + subPath
const routePrompt = (fields = '') =>
  '[ROUTE] 形态=subagent｜理由=档位测试｜写入范围=src/｜验收=npm test' + fields

/** 走真实 pre-execute 入口。 */
async function gate(h, args = { prompt: routePrompt() }) {
  const handler = h.handlers.get('tools/pre-execute')
  assert.equal(typeof handler, 'function', 'pre-execute 应已注册')
  let nextCalls = 0
  const decision = await handler(
    { name: 'subagent', arguments: args, agent: { id: 'root-1' } },
    async () => {
      nextCalls += 1
      return { kind: 'allow' }
    },
  )
  return { decision, nextCalls }
}

test('splitModelRoute：provider/model 与裸 model 两种写法', () => {
  assert.deepEqual(splitModelRoute('dsh-opencode-go/deepseek-v4.1-flash'), {
    provider: 'dsh-opencode-go',
    model: 'deepseek-v4.1-flash',
  })
  assert.deepEqual(splitModelRoute(' gpt-4o '), { provider: null, model: 'gpt-4o' })
  assert.deepEqual(splitModelRoute(''), { provider: null, model: null })
  assert.deepEqual(splitModelRoute(null), { provider: null, model: null })
})

test('effort-catalog：读到宿主声明 → efforts/declared/defaultEffort 原样给出', async () => {
  const catalog = createEffortCatalog({
    llm: fakeLlm({ 'p/a': ['low', 'medium'], 'p/plain': undefined }),
    now: () => 1_000,
    ttlMs: 30_000,
  })
  assert.equal(catalog.meta().source, 'pending')
  assert.equal(await catalog.refresh(), 'host-llm')
  const declared = catalog.lookup('p', 'a')
  assert.deepEqual(declared.efforts, ['low', 'medium'])
  assert.equal(declared.declared, true)
  assert.equal(declared.source, 'host-llm')
  const plain = catalog.lookup('p', 'plain')
  assert.deepEqual(plain.efforts, [])
  assert.equal(plain.declared, false, '宿主没有 reasoning → 未声明，不猜')
  assert.equal(catalog.lookup('p', 'missing').declared, false)
  assert.equal(catalog.meta().models, 2)
})

test('effort-catalog：只写 model 时按模型名反查；同名多来源不猜', async () => {
  const catalog = createEffortCatalog({ llm: fakeLlm({ 'p/a': ['low'], 'q/a': ['high'], 'p/solo': ['medium'] }) })
  await catalog.refresh()
  assert.equal(catalog.lookup(null, 'solo').declared, true)
  assert.equal(catalog.lookup(null, 'solo').efforts[0], 'medium')
  assert.equal(catalog.lookup(null, 'a').declared, false, '两个 provider 都有 a：不猜')
})

test('effort-catalog：宿主服务缺失 / 单模型解析失败都只降级、不抛', async () => {
  const failures = []
  const missing = createEffortCatalog({ llm: () => null, onDegrade: (e) => failures.push(e.message) })
  assert.equal(await missing.refresh(), 'unavailable')
  assert.equal(missing.lookup('p', 'a').declared, false)
  assert.equal(failures.length, 1, '服务缺失只记一次')
  await missing.refresh(false)
  assert.equal(failures.length, 1, '未过重试窗口时不再记')

  const partial = createEffortCatalog({
    llm: fakeLlm({ 'p/a': ['low'], 'p/b': ['high'] }, { fail: (_p, model) => model === 'a' }),
    onDegrade: () => {},
  })
  await partial.refresh()
  assert.equal(partial.lookup('p', 'a').declared, false, '解析失败按未声明处理')
  assert.equal(partial.lookup('p', 'b').declared, true, '其余模型不受影响')
})

test('models-source：effortsFor 把声明挂到每个模型上，缺省是空声明', () => {
  const withEfforts = createModelsSource({
    effortsFor: (provider, model) => (provider === 'p' && model === 'a'
      ? { efforts: ['low', 'medium'], declared: true, defaultEffort: 'medium', source: 'host-llm' }
      : { efforts: [], declared: false, defaultEffort: null, source: 'host-llm' }),
    env: () => 'p/a,p/b',
  })
  const snap = withEfforts.read()
  assert.deepEqual(snap.models.map((row) => [row.id, row.efforts, row.declared, row.defaultEffort]), [
    ['p/a', ['low', 'medium'], true, 'medium'],
    ['p/b', [], false, undefined],
  ])

  const bare = createModelsSource({ env: () => 'p/a' })
  assert.deepEqual(bare.read().models[0].efforts, [])
  assert.equal(bare.read().models[0].declared, false)
})

test('GET /models：宿主声明原样带出，effortSource=host-llm', async (t) => {
  const h = harness(t, {
    llm: fakeLlm({ 'p/a': ['low', 'medium'] }, { defaultEffort: 'low' }),
    config: { routeModelCheck: 'audit' },
  })
  // 官方允许列表走 env 兜底，避免依赖 profile 文件。
  process.env.DSH_LEADER_MODELS = 'p/a'
  t.after(() => { delete process.env.DSH_LEADER_MODELS })

  const { status, json } = await call(h.route, { url: api('/models') })
  assert.equal(status, 200)
  assert.equal(json.effortSource, 'host-llm')
  assert.deepEqual(json.models, [{
    provider: 'p',
    model: 'a',
    id: 'p/a',
    efforts: ['low', 'medium'],
    declared: true,
    defaultEffort: 'low',
  }])
})

test('GET /models：读不到宿主声明 → efforts:[] + declared:false + effortSource=unavailable', async (t) => {
  const h = harness(t)
  process.env.DSH_LEADER_MODELS = 'p/a'
  t.after(() => { delete process.env.DSH_LEADER_MODELS })

  const { json } = await call(h.route, { url: api('/models') })
  assert.equal(json.effortSource, 'unavailable')
  assert.deepEqual(json.models[0].efforts, [])
  assert.equal(json.models[0].declared, false)
})

test('PATCH /config：effort 不在目标模型声明内 → 400 + 可选档位，值不落盘', async (t) => {
  const h = harness(t, { llm: fakeLlm({ 'p/a': ['low', 'medium'] }) })
  const { status, json } = await call(h.route, {
    method: 'PATCH',
    url: api('/config'),
    body: { dispatchModel: 'p/a', dispatchEffort: 'high' },
  })
  assert.equal(status, 400)
  assert.equal(json.ok, false)
  assert.deepEqual(json.allowedEfforts, ['low', 'medium'])
  assert.ok(json.errors.some((message) => message.includes('dispatchEffort')))
  assert.ok(json.errors.some((message) => message.includes('可选档位')))
  assert.equal(json.config.dispatchEffort, null, '非法档位不写盘')
  assert.equal(json.config.dispatchModel, null)
})

test('PATCH /config：声明内的档位照常写入；未声明模型只做格式校验', async (t) => {
  const h = harness(t, { llm: fakeLlm({ 'p/a': ['off', 'low', 'medium'], 'p/plain': undefined }) })

  const ok = await call(h.route, {
    method: 'PATCH',
    url: api('/config'),
    body: { dispatchModel: 'p/a', dispatchEffort: 'off' },
  })
  assert.equal(ok.status, 200)
  assert.equal(ok.json.config.dispatchEffort, 'off')

  const plain = await call(h.route, {
    method: 'PATCH',
    url: api('/config'),
    body: { dispatchModel: 'p/plain', dispatchEffort: 'xhigh' },
  })
  assert.equal(plain.status, 200, '未声明档位的模型不拦（格式合法即可）')
  assert.equal(plain.json.config.dispatchEffort, 'xhigh')

  const bogus = await call(h.route, {
    method: 'PATCH',
    url: api('/config'),
    body: { dispatchEffort: 'bogus' },
  })
  assert.equal(bogus.status, 400)
  assert.ok(bogus.json.errors.some((message) => message.includes('dispatchEffort')))
})

test('pre-execute（enforce）：effort 不在目标模型声明内 → 拒绝并列出可选档位', async (t) => {
  const h = harness(t, {
    llm: fakeLlm({ 'p/a': ['low', 'medium'] }),
    config: { routeModelCheck: 'enforce' },
  })
  const { decision, nextCalls } = await gate(h, {
    prompt: routePrompt('｜model=p/a｜effort=high'),
    provider: 'p',
    model: 'a',
    reasoning_effort: 'high',
  })
  assert.equal(decision.kind, 'deny')
  assert.equal(nextCalls, 0, '被拒时不得继续派发')
  assert.match(decision.reason, /不在目标模型/)
  assert.match(decision.reason, /可选：low \/ medium/)

  const row = h.runtime.readAudit().find((entry) => entry.event === 'dispatch' && entry.denied === true)
  assert.ok(row, '应记 dispatch 拒绝')
  assert.equal(row.effortDeclaration.model, 'p/a')
  assert.deepEqual(row.effortDeclaration.allowed, ['low', 'medium'])
  assert.equal(row.effortDeclaration.source, 'host-llm')
})

test('pre-execute（audit）：档位越界只记账放行', async (t) => {
  const h = harness(t, {
    llm: fakeLlm({ 'p/a': ['low', 'medium'] }),
    config: { routeModelCheck: 'audit' },
  })
  const { decision, nextCalls } = await gate(h, {
    prompt: routePrompt('｜model=p/a｜effort=high'),
    provider: 'p',
    model: 'a',
    reasoning_effort: 'high',
  })
  assert.deepEqual(decision, { kind: 'allow' })
  assert.equal(nextCalls, 1)
  const row = h.runtime.readAudit().find((entry) => entry.event === 'dispatch')
  assert.ok(row.effortDeclaration, 'audit 要记账')
  assert.deepEqual(row.effortDeclaration.allowed, ['low', 'medium'])
})

test('pre-execute：声明内的档位 / 未声明模型 / routeModelCheck=off 都不拦', async (t) => {
  const declaredInside = harness(t, {
    llm: fakeLlm({ 'p/a': ['low', 'medium'] }),
    config: { routeModelCheck: 'enforce' },
  })
  const ok = await gate(declaredInside, {
    prompt: routePrompt('｜model=p/a｜effort=medium'),
    provider: 'p',
    model: 'a',
    reasoning_effort: 'medium',
  })
  assert.deepEqual(ok.decision, { kind: 'allow' })

  const undeclared = harness(t, {
    llm: fakeLlm({ 'p/plain': undefined }),
    config: { routeModelCheck: 'enforce' },
  })
  const free = await gate(undeclared, {
    prompt: routePrompt('｜model=p/plain｜effort=xhigh'),
    provider: 'p',
    model: 'plain',
    reasoning_effort: 'xhigh',
  })
  assert.deepEqual(free.decision, { kind: 'allow' }, '宿主没声明就不猜、不拦')

  const off = harness(t, {
    llm: fakeLlm({ 'p/a': ['low'] }),
    config: { routeModelCheck: 'off' },
  })
  const skipped = await gate(off, {
    prompt: routePrompt('｜model=p/a｜effort=high'),
    provider: 'p',
    model: 'a',
    reasoning_effort: 'high',
  })
  assert.deepEqual(skipped.decision, { kind: 'allow' })
})

test('启动预热静默；/models 第一次真正需要时才记一次 degraded', async (t) => {
  const h = harness(t)
  process.env.DSH_LEADER_MODELS = 'p/a'
  t.after(() => { delete process.env.DSH_LEADER_MODELS })
  await new Promise((resolve) => setTimeout(resolve, 0))
  const rows = () => h.runtime.readAudit()
    .filter((row) => row.event === 'degraded' && row.where === 'effort-catalog')
  assert.equal(rows().length, 0, 'llm 没挂好时的启动预热不写 degraded')

  await call(h.route, { url: api('/models') })
  assert.equal(rows().length, 1, '真需要时如实记一次')
  await call(h.route, { url: api('/models') })
  assert.equal(rows().length, 1, '同一实例只记一次')
})

test('/state：暴露 effortSource（启动那次刷新落地后是 unavailable）', async (t) => {
  const h = harness(t)
  // 启动时那次异步刷新在下一个宏任务落地；/state 不主动刷（避免每次轮询都扫宿主目录）。
  await new Promise((resolve) => setTimeout(resolve, 0))
  const { json } = await call(h.route, { url: api('/state') })
  assert.equal(json.effortSource, 'unavailable')
})
