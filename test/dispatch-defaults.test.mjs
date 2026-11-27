import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { apply, protocolText } from '../index.js'
import { DEFAULT_CONFIG, normalizeConfig } from '../lib/config.js'
import {
  appendDispatchDefaults,
  dispatchDefaultsText,
  dispatchDeclarationIssues,
} from '../lib/dispatch-defaults.js'

/** 每个用例独立 $DSH_HOME，避免 audit / 会话状态 / 配置串档。 */
function tempHome(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-leader-dispatch-'))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = dir
  t.after(() => {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

function harness(t, config = {}) {
  const home = tempHome(t)
  const handlers = new Map()
  const routes = []
  const sections = []
  const ctx = {
    effect: (fn) => {
      const disposer = fn()
      return typeof disposer === 'function' ? disposer : () => {}
    },
    systemPrompt: {
      section: (section) => {
        sections.push(section)
        return () => {}
      },
    },
    on: (event, handler) => {
      handlers.set(event, handler)
      return () => {}
    },
    webServer: {
      register: (route) => {
        routes.push(route)
        return () => {}
      },
    },
    inject: (deps, callback) => {
      if (deps.every((dep) => ctx[dep] !== undefined && ctx[dep] !== null)) callback(ctx)
      return () => {}
    },
  }
  const runtime = apply(ctx, config)
  t.after(() => runtime.dispose())
  return { home, ctx, handlers, routes, sections, runtime }
}

function makeRequest({ method = 'GET', url = '/', body, remoteAddress = '127.0.0.1' } = {}) {
  const chunks = body === undefined
    ? []
    : [Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8')]
  const req = Readable.from(chunks)
  req.method = method
  req.url = url
  req.headers = {}
  req.socket = remoteAddress === null ? {} : { remoteAddress }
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
  return { status: res.statusCode, json, body: res.body }
}

const api = (subPath) => '/dsh-leader/api' + subPath
const allowNext = async () => ({ kind: 'allow' })
const gate = (h) => h.handlers.get('tools/pre-execute')
const rootExec = (name, args = {}, id = 'root-1') => ({ name, arguments: args, agent: { id } })

/** [ROUTE] 四项必填齐全；fields 追加 model=/effort=。 */
const routePrompt = (fields = '') =>
  '[ROUTE] 形态=subagent｜理由=默认模型测试｜写入范围=src/｜验收=npm test' + fields
const dispatchExec = (fields = '') => rootExec('subagent', { prompt: routePrompt(fields) })
const dispatchRows = (h) => h.runtime.readAudit().filter((row) => row.event === 'dispatch')
const degradedRows = (h) => h.runtime.readAudit()
  .filter((row) => row.event === 'degraded' && row.where === 'models-source')

test('默认不接管：注入文本与协议文件逐字一致', () => {
  assert.equal(DEFAULT_CONFIG.dispatchModel, null)
  assert.equal(DEFAULT_CONFIG.dispatchEffort, null)
  assert.equal(DEFAULT_CONFIG.dispatchModelRequired, 'off')
  assert.equal(normalizeConfig({}).dispatchModelRequired, 'off')
  // 非法值一律回落到「未接管」，保证升级后行为不变
  assert.equal(normalizeConfig({ dispatchModel: '   ' }).dispatchModel, null)
  assert.equal(normalizeConfig({ dispatchModel: 42 }).dispatchModel, null)
  assert.equal(normalizeConfig({ dispatchModel: 'x'.repeat(121) }).dispatchModel, null)
  assert.equal(normalizeConfig({ dispatchEffort: 'HIGH' }).dispatchEffort, 'high')
  assert.equal(normalizeConfig({ dispatchEffort: 'bogus' }).dispatchEffort, null)
  assert.equal(normalizeConfig({ dispatchModelRequired: 'ENFORCE' }).dispatchModelRequired, 'enforce')
  assert.equal(normalizeConfig({ dispatchModelRequired: 'bogus' }).dispatchModelRequired, 'off')
})

test('默认不接管：runtime.text 原样返回合同，子代理仍不注入', (t) => {
  const h = harness(t)
  assert.equal(h.runtime.text({}), protocolText())
  assert.equal(appendDispatchDefaults(protocolText(), {}), protocolText())
  assert.equal(dispatchDefaultsText({}), '')

  const subagent = { agent: { session: { header: { origin: 'subagent' } } } }
  assert.equal(h.runtime.text(subagent), '')
})

test('接管后注入：默认模型 + 思考等级 + 不得改派（≤6 行）', (t) => {
  const h = harness(t, { dispatchModel: 'openai/gpt-4o', dispatchEffort: 'high' })
  const injected = h.runtime.text({})
  assert.ok(injected.startsWith(protocolText()))
  assert.ok(injected.includes('派活默认模型：openai/gpt-4o；思考等级：high。'))
  assert.ok(injected.includes('每次 [ROUTE] 必须写 model=openai/gpt-4o effort=high；不得自行改派其他模型。'))
  const baseLines = protocolText().split('\n').length
  assert.ok(injected.split('\n').length <= baseLines + 6, '接管段必须 ≤6 行')

  // 只设一项时，另一项显示「（未设置）」，要求句只要求已设置项
  assert.equal(
    dispatchDefaultsText({ dispatchModel: 'gpt-4o' }),
    '【派活默认模型】派活默认模型：gpt-4o；思考等级：（未设置）。每次 [ROUTE] 必须写 model=gpt-4o；不得自行改派其他模型。',
  )
  assert.equal(
    dispatchDefaultsText({ dispatchEffort: 'low' }),
    '【派活默认模型】派活默认模型：（未设置）；思考等级：low。每次 [ROUTE] 必须写 effort=low；不得自行改派其他模型。',
  )
})

test('dudispatchDeclarationIssues：缺失 / 不一致 / provider 全写都按预期', () => {
  const cfg = { dispatchModel: 'gpt-4o', dispatchEffort: 'high' }
  assert.deepEqual(dispatchDeclarationIssues({ model: 'gpt-4o', effort: 'HIGH' }, cfg), [])
  assert.deepEqual(dispatchDeclarationIssues({ model: 'openai/gpt-4o', effort: 'high' }, cfg), [])
  const missing = dispatchDeclarationIssues(null, cfg)
  assert.deepEqual(missing.map((row) => [row.field, row.problem]), [['model', 'missing'], ['effort', 'missing']])
  const wrong = dispatchDeclarationIssues({ model: 'deepseek/v4', effort: 'low' }, cfg)
  assert.deepEqual(wrong.map((row) => [row.field, row.problem]), [['model', 'mismatch'], ['effort', 'mismatch']])
})

test('required=audit：缺声明只记账、放行；对上不写 dispatchDefaults', async (t) => {
  const h = harness(t, { dispatchModel: 'gpt-4o', dispatchModelRequired: 'audit' })
  const g = gate(h)
  assert.deepEqual(await g(dispatchExec(''), allowNext), { kind: 'allow' })
  const rows = dispatchRows(h).filter((row) => row.dispatchDefaults)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].dispatchDefaults.required, 'audit')
  assert.equal(rows[0].dispatchDefaults.mismatches[0].problem, 'missing')

  const ok = harness(t, { dispatchModel: 'gpt-4o', dispatchModelRequired: 'audit' })
  assert.deepEqual(
    await gate(ok)(rootExec('subagent', { prompt: routePrompt('｜model=gpt-4o'), model: 'gpt-4o' }), allowNext),
    { kind: 'allow' },
  )
  assert.equal(dispatchRows(ok).filter((row) => row.dispatchDefaults).length, 0)
})

test('required=enforce：缺声明 / 写错 soft-deny，写对放行', async (t) => {
  const h = harness(t, { dispatchModel: 'gpt-4o', dispatchEffort: 'high', dispatchModelRequired: 'enforce' })
  let nextCalls = 0
  const denied = await gate(h)(dispatchExec(''), async () => {
    nextCalls += 1
    return { kind: 'allow' }
  })
  assert.equal(denied.kind, 'deny')
  assert.equal(nextCalls, 0)
  assert.match(denied.reason, /dispatchModelRequired=enforce/)
  assert.match(denied.reason, /缺少 model 声明（应为 gpt-4o）/)
  assert.match(denied.reason, /缺少 effort 声明（应为 high）/)
  assert.equal(h.runtime.stats().deniedCount, 1)
  assert.equal(dispatchRows(h)[0].denied, true)

  const ok = harness(t, { dispatchModel: 'gpt-4o', dispatchEffort: 'high', dispatchModelRequired: 'enforce' })
  assert.deepEqual(
    await gate(ok)(rootExec('subagent', {
      prompt: routePrompt('｜model=openai/gpt-4o｜effort=HIGH'),
      provider: 'openai',
      model: 'gpt-4o',
      reasoning_effort: 'high',
    }), allowNext),
    { kind: 'allow' },
  )
})

test('F1：接管开启但实际 args 缺 model/effort → enforce 拒、audit 只记账', async (t) => {
  const h = harness(t, { dispatchModel: 'gpt-4o', dispatchEffort: 'high', dispatchModelRequired: 'enforce' })
  let nextCalls = 0
  const denied = await gate(h)(dispatchExec('｜model=gpt-4o｜effort=high'), async () => {
    nextCalls += 1
    return { kind: 'allow' }
  })
  assert.equal(denied.kind, 'deny')
  assert.equal(nextCalls, 0)
  assert.match(denied.reason, /实际参数未设置 model（应为 gpt-4o）/)
  assert.match(denied.reason, /实际参数未设置 effort（应为 high）/)
  const mismatches = dispatchRows(h)[0].dispatchDefaults.mismatches
  assert.deepEqual(mismatches.map((row) => row.problem).sort(), ['actual-missing', 'actual-missing'])

  const audit = harness(t, { dispatchModel: 'gpt-4o', dispatchModelRequired: 'audit' })
  assert.deepEqual(await gate(audit)(dispatchExec('｜model=gpt-4o'), allowNext), { kind: 'allow' })
  const issues = dispatchRows(audit)[0].dispatchDefaults.mismatches
  assert.deepEqual(issues.map((row) => [row.field, row.problem]), [['model', 'actual-missing']])
})

test('F1：声明与实际 args 都对 → 放行；实际模型不符 → 拒', async (t) => {
  const ok = harness(t, { dispatchModel: 'gpt-4o', dispatchModelRequired: 'enforce' })
  assert.deepEqual(
    await gate(ok)(rootExec('subagent', {
      prompt: routePrompt('｜model=openai/gpt-4o'),
      provider: 'openai',
      model: 'gpt-4o',
    }), allowNext),
    { kind: 'allow' },
  )

  const bad = harness(t, { dispatchModel: 'gpt-4o', dispatchModelRequired: 'enforce' })
  const denied = await gate(bad)(rootExec('subagent', {
    prompt: routePrompt('｜model=gpt-4o'),
    provider: 'openai',
    model: 'o3',
  }), allowNext)
  assert.equal(denied.kind, 'deny')
  assert.match(denied.reason, /实际参数 model「openai\/o3」/)
})

test('F1：subagent_omp 签名没有 model 参数 → 跳过实际核对（只核对声明）', async (t) => {
  const h = harness(t, { dispatchModel: 'gpt-4o', dispatchModelRequired: 'enforce' })
  assert.deepEqual(
    await gate(h)(rootExec('subagent_omp', { prompt: routePrompt('｜model=gpt-4o') }), allowNext),
    { kind: 'allow' },
  )
})

test('F5：[ROUTE] 解析失败但被放行只记派活次数，不再置豁免位（v2.1）', async (t) => {
  const configs = [
    { routeGate: 'audit' },
    { routeGate: 'off', dispatchModel: 'gpt-4o', dispatchModelRequired: 'audit' },
  ]
  for (const config of configs) {
    const h = harness(t, config)
    const g = gate(h)
    assert.deepEqual(await g(rootExec('subagent', { prompt: '没有 ROUTE 头的派活' }), allowNext), { kind: 'allow' })
    // 审计计数照记，但豁免只认宿主的 subagent/start
    assert.equal(h.runtime.selfExecStats('root-1').dispatched > 0, true)
    assert.deepEqual(await g(rootExec('write', { file_path: 'src/a.js', content: 'x' }), allowNext), { kind: 'allow' })
    const denied = await g(rootExec('write', { file_path: 'src/b.js', content: 'x' }), allowNext)
    assert.equal(denied.kind, 'deny')
    assert.equal(h.runtime.readAudit().filter((row) => row.event === 'self-execution').length, 1)
  }
})

test('required 默认 off：[ROUTE] 不写 model/effort 也不产生 dispatchDefaults 字段', async (t) => {
  const h = harness(t)
  assert.deepEqual(await gate(h)(dispatchExec(''), allowNext), { kind: 'allow' })
  const rows = dispatchRows(h)
  assert.equal(rows.length, 1)
  assert.equal(Object.hasOwn(rows[0], 'dispatchDefaults'), false)
})

test('GET /models 降级：200 + unavailable + 只记一次 degraded', async (t) => {
  const h = harness(t)
  const route = h.routes[0]
  const previous = process.env.DSH_LEADER_MODELS
  delete process.env.DSH_LEADER_MODELS
  t.after(() => {
    if (previous === undefined) delete process.env.DSH_LEADER_MODELS
    else process.env.DSH_LEADER_MODELS = previous
  })

  const first = await call(route, { url: api('/models') })
  assert.equal(first.status, 200)
  assert.deepEqual(first.json.models, [])
  assert.equal(first.json.source, 'unavailable')
  assert.equal(first.json.degraded, true)
  assert.equal(degradedRows(h).length, 1)

  const second = await call(route, { url: api('/models') })
  assert.equal(second.status, 200)
  assert.equal(degradedRows(h).length, 1, '降级只记一次，不刷屏')
})

test('GET /models 来源：DSH_LEADER_MODELS 与本地 settings.json', async (t) => {
  const h = harness(t)
  const route = h.routes[0]
  const previous = process.env.DSH_LEADER_MODELS
  t.after(() => {
    if (previous === undefined) delete process.env.DSH_LEADER_MODELS
    else process.env.DSH_LEADER_MODELS = previous
  })

  process.env.DSH_LEADER_MODELS = 'alpha, beta'
  const fromEnv = await call(route, { url: api('/models') })
  assert.deepEqual(fromEnv.json.models, ['alpha', 'beta'])
  assert.equal(fromEnv.json.source, 'env')

  delete process.env.DSH_LEADER_MODELS
  writeFileSync(join(h.home, 'settings.json'), JSON.stringify({
    models: ['host-a', 'host-b'],
    defaultModel: 'host-a',
  }))
  const fromFile = await call(route, { url: api('/models') })
  assert.deepEqual(fromFile.json.models, ['host-a', 'host-b'])
  assert.equal(fromFile.json.source, 'host-settings')
  assert.equal(fromFile.json.defaultModel, 'host-a')
})

test('PATCH /config：三个新键白名单校验 + /state 暴露', async (t) => {
  const h = harness(t)
  const route = h.routes[0]

  const patched = await call(route, {
    method: 'PATCH',
    url: api('/config'),
    body: { dispatchModel: ' openai/gpt-4o ', dispatchEffort: ' HIGH ', dispatchModelRequired: ' ENFORCE ' },
  })
  assert.equal(patched.status, 200)
  assert.equal(patched.json.config.dispatchModel, 'openai/gpt-4o')
  assert.equal(patched.json.config.dispatchEffort, 'high')
  assert.equal(patched.json.config.dispatchModelRequired, 'enforce')

  const state = await call(route, { url: api('/state') })
  assert.equal(state.json.dispatchModel, 'openai/gpt-4o')
  assert.equal(state.json.dispatchEffort, 'high')
  assert.equal(state.json.dispatchModelRequired, 'enforce')
  // /state 的 lines 只反映协议文件本身；接管段只进 system prompt
  assert.equal(state.json.lines, protocolText().split('\n').length)

  const cleared = await call(route, {
    method: 'PATCH',
    url: api('/config'),
    body: { dispatchModel: null, dispatchEffort: null },
  })
  assert.equal(cleared.status, 200)
  assert.equal(cleared.json.config.dispatchModel, null)
  assert.equal(cleared.json.config.dispatchEffort, null)

  const badEffort = await call(route, { method: 'PATCH', url: api('/config'), body: { dispatchEffort: 'bogus' } })
  assert.equal(badEffort.status, 400)
  assert.ok(badEffort.json.errors.some((message) => message.includes('dispatchEffort')))
  assert.equal(h.runtime.config.dispatchEffort, null)

  const tooLong = await call(route, { method: 'PATCH', url: api('/config'), body: { dispatchModel: 'x'.repeat(121) } })
  assert.equal(tooLong.status, 400)

  const unknown = await call(route, { method: 'PATCH', url: api('/config'), body: { dispatchModelz: 'x' } })
  assert.equal(unknown.status, 400)
})
