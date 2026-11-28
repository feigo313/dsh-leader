import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { apply, protocolText } from '../index.js'
import { DEFAULT_CONFIG, normalizeConfig } from '../lib/config.js'
import {
  appendDispatchDefaults,
  detectProtocolLanguage,
  dispatchDefaultsText,
  dispatchDeclarationIssues,
  resolveDispatchDefaults,
} from '../lib/dispatch-defaults.js'
import { createModelsSource, parseProfilePatch } from '../lib/models-source.js'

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

function harness(t, config = {}, extra = {}) {
  const home = tempHome(t)
  const handlers = new Map()
  const routes = []
  const sections = []
  const hostService = extra.hostService ?? null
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
    // cordis 的服务读取口：官方设置服务未装时返回 undefined，不抛。
    get: (name) => {
      if (name === 'subagentModelSelection') return hostService
      return undefined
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

/** 写一份带官方设置行的 profile 补丁（形状照真实 desktop/cordis.patch.yml）。 */
function writeProfilePatch(home, rows, profile = 'desktop') {
  const dir = join(home, 'profiles', profile)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'cordis.patch.yml'), rows.join('\n') + '\n')
  return dir
}

const settingsRow = (enabled, models) => {
  const lines = [
    '- id: subagent-model-selection-settings',
    '  name: "@deepseek-ai/dsh-tool-subagent/model-selection-settings"',
    '  config:',
    '    enabled: ' + enabled,
  ]
  if (models.length === 0) {
    lines.push('    allowedModels: []')
  } else {
    lines.push('    allowedModels:')
    for (const [provider, model] of models) {
      lines.push('      - provider: ' + provider)
      lines.push('        model: ' + model)
    }
  }
  return lines
}

/** 读 /models 且确保 env 兜底不干扰（各用例自己控制 DSH_LEADER_MODELS）。 */
async function modelsJson(h) {
  const route = h.routes[0]
  const result = await call(route, { url: api('/models') })
  assert.equal(result.status, 200)
  return result.json
}

test('默认跟随主模型：注入文本与协议文件逐字一致', () => {
  assert.equal(DEFAULT_CONFIG.dispatchModel, null)
  assert.equal(DEFAULT_CONFIG.dispatchEffort, null)
  assert.equal(DEFAULT_CONFIG.dispatchModelRequired, 'off')
  assert.equal(normalizeConfig({}).dispatchModelRequired, 'off')
  assert.deepEqual(resolveDispatchDefaults({}), { model: null, effort: null, active: false })
  // 非法值一律回落到「跟随主模型」，保证升级后行为不变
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

test('接管后注入（英文合同）：默认模型 + 思考等级 + 不得改派（≤6 行）', (t) => {
  const h = harness(t, { dispatchModel: 'openai/gpt-4o', dispatchEffort: 'high' })
  const injected = h.runtime.text({})
  assert.ok(injected.startsWith(protocolText()))
  assert.ok(injected.includes(
    '[dispatch default model] Dispatch default model: openai/gpt-4o; reasoning effort: high.',
  ))
  assert.ok(injected.includes(
    'Every [ROUTE] must declare model=openai/gpt-4o effort=high; '
    + 'do not switch to a different model on your own.',
  ))
  const baseLines = protocolText().split('\n').length
  assert.ok(injected.split('\n').length <= baseLines + 6, '接管段必须 ≤6 行')
  assert.equal(detectProtocolLanguage(protocolText()), 'en')
})

test('接管后注入（中文合同）：跟随主模型（默认）措辞，两语言各写对应句', (t) => {
  const zhContract = '合同正文：先给计划，再派活。'
  assert.equal(detectProtocolLanguage(zhContract), 'zh')

  // 覆盖协议文件是中文时，runtime.text 追加中文句（不是写死中文/英文）
  const h = harness(t, { dispatchModel: 'gpt-4o' })
  mkdirSync(join(h.home, 'dsh-leader'), { recursive: true })
  writeFileSync(join(h.home, 'dsh-leader', 'protocol.md'), zhContract + '\n')
  assert.equal(
    h.runtime.text({}),
    zhContract + '\n\n'
      + '【派活默认模型】派活默认模型：gpt-4o；思考等级：跟随主模型（默认）。'
      + '每次 [ROUTE] 必须写 model=gpt-4o；不得自行改派其他模型。',
  )
  assert.equal(
    appendDispatchDefaults(zhContract, { dispatchModel: 'gpt-4o' }),
    zhContract + '\n\n'
      + '【派活默认模型】派活默认模型：gpt-4o；思考等级：跟随主模型（默认）。'
      + '每次 [ROUTE] 必须写 model=gpt-4o；不得自行改派其他模型。',
  )
  assert.equal(
    dispatchDefaultsText({ dispatchEffort: 'low' }),
    '【派活默认模型】派活默认模型：跟随主模型（默认）；思考等级：low。'
      + '每次 [ROUTE] 必须写 effort=low；不得自行改派其他模型。',
  )
  assert.equal(
    dispatchDefaultsText({ dispatchEffort: 'low' }, 'en'),
    '[dispatch default model] Dispatch default model: follow the main model (default); '
      + 'reasoning effort: low. Every [ROUTE] must declare effort=low; '
      + 'do not switch to a different model on your own.',
  )
  // 两种语言都只在接管开启时追加；未接管一律空串（逐字一致）
  assert.equal(dispatchDefaultsText({}, 'en'), '')
})

test('dispatchDeclarationIssues：缺失 / 不一致 / provider 全写都按预期', () => {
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

test('GET /models 态一（读不到）：unavailable + 只记一次 degraded，不伪造模型', async (t) => {
  const h = harness(t)
  const previous = process.env.DSH_LEADER_MODELS
  delete process.env.DSH_LEADER_MODELS
  t.after(() => {
    if (previous === undefined) delete process.env.DSH_LEADER_MODELS
    else process.env.DSH_LEADER_MODELS = previous
  })

  const first = await modelsJson(h)
  assert.deepEqual(first.models, [])
  assert.equal(first.source, 'unavailable')
  assert.equal(first.enabled, false)
  assert.equal(first.selectionDisabled, true)
  assert.equal(first.defaultModel, null)
  assert.equal(first.degraded, true)
  assert.ok(typeof first.note === 'string' && first.note.length > 0)
  assert.equal(degradedRows(h).length, 1)

  const second = await modelsJson(h)
  assert.equal(second.source, 'unavailable')
  assert.equal(degradedRows(h).length, 1, '降级只记一次，不刷屏')
})

test('GET /models 态二（允许）：官方 allowedModels 原样给出 provider/model/id', async (t) => {
  const h = harness(t)
  delete process.env.DSH_LEADER_MODELS
  writeProfilePatch(h.home, settingsRow(true, [['dsh-opencode-go', 'deepseek-v4.1-flash'], ['openai', 'gpt-4o']]))

  const json = await modelsJson(h)
  assert.equal(json.source, 'profile-patch')
  assert.equal(json.enabled, true)
  assert.equal(json.selectionDisabled, false)
  assert.equal(json.degraded, false)
  // W1：模型列表多带 efforts / declared；宿主 llm 读不到时是空声明（不伪造可选档位）。
  assert.deepEqual(json.models, [
    {
      provider: 'dsh-opencode-go',
      model: 'deepseek-v4.1-flash',
      id: 'dsh-opencode-go/deepseek-v4.1-flash',
      efforts: [],
      declared: false,
    },
    {
      provider: 'openai',
      model: 'gpt-4o',
      id: 'openai/gpt-4o',
      efforts: [],
      declared: false,
    },
  ])
  assert.equal(json.defaultModel, 'dsh-opencode-go/deepseek-v4.1-flash')
  assert.equal(json.note, null)
})

test('GET /models 态三（禁用）：enabled=false → selectionDisabled，列表只作参考', async (t) => {
  const h = harness(t)
  delete process.env.DSH_LEADER_MODELS
  writeProfilePatch(h.home, settingsRow(false, [['openai', 'gpt-4o']]))

  const json = await modelsJson(h)
  assert.equal(json.source, 'profile-patch')
  assert.equal(json.enabled, false)
  assert.equal(json.selectionDisabled, true)
  assert.deepEqual(json.models.map((row) => row.id), ['openai/gpt-4o'])
  assert.match(json.note, /enabled=false/)
})

test('GET /models 态四（空列表）：enabled=true + 空 allowedModels → 空列表并说明', async (t) => {
  const h = harness(t)
  delete process.env.DSH_LEADER_MODELS
  writeProfilePatch(h.home, settingsRow(true, []))

  const json = await modelsJson(h)
  assert.equal(json.source, 'profile-patch')
  assert.equal(json.enabled, true)
  assert.equal(json.selectionDisabled, false)
  assert.deepEqual(json.models, [])
  assert.equal(json.defaultModel, null)
  assert.equal(json.degraded, false)
  assert.match(json.note, /allowedModels 为空/)
})

test('GET /models：宿主服务优先于 profiles 补丁', async (t) => {
  const service = {
    current: () => ({ enabled: true, allowedModels: [{ provider: 'host', model: 'm1' }] }),
  }
  const h = harness(t, {}, { hostService: service })
  delete process.env.DSH_LEADER_MODELS
  writeProfilePatch(h.home, settingsRow(true, [['profile', 'ignored']]))

  const json = await modelsJson(h)
  assert.equal(json.source, 'host-service')
  assert.deepEqual(json.models.map((row) => row.id), ['host/m1'])
  assert.equal(json.enabled, true)
  assert.equal(json.selectionDisabled, false)
})

test('GET /models：DSH_LEADER_MODELS 兜底（本地覆盖，不冒充官方状态）', async (t) => {
  const h = harness(t)
  const previous = process.env.DSH_LEADER_MODELS
  t.after(() => {
    if (previous === undefined) delete process.env.DSH_LEADER_MODELS
    else process.env.DSH_LEADER_MODELS = previous
  })

  process.env.DSH_LEADER_MODELS = 'alpha, provider/beta'
  const json = await modelsJson(h)
  assert.equal(json.source, 'env')
  assert.equal(json.enabled, null)
  assert.equal(json.selectionDisabled, false)
  assert.deepEqual(json.models.map((row) => row.id), ['alpha', 'provider/beta'])
  assert.match(json.note, /DSH_LEADER_MODELS/)
})

test('models-source：30s 缓存 + mtime 变化重读 + 读取失败只记一次 degraded', (t) => {
  const home = tempHome(t)
  writeProfilePatch(home, settingsRow(true, [['p', 'one']]))
  let clock = 1_000_000
  const source = createModelsSource({
    home,
    profile: 'desktop',
    now: () => clock,
    env: () => '',
    onDegrade: () => {},
  })
  assert.deepEqual(source.read().models.map((row) => row.id), ['p/one'])

  // 30s 内即便文件变了也直接复用缓存（不 stat、不重读）
  writeProfilePatch(home, settingsRow(true, [['p', 'two-longer']]))
  clock += 29_000
  assert.deepEqual(source.read().models.map((row) => row.id), ['p/one'])

  // TTL 到期 + mtime/size 变了 → 重读
  clock += 2_000
  assert.deepEqual(source.read().models.map((row) => row.id), ['p/two-longer'])

  // 解析/读取失败只记一次 degraded
  const failures = []
  const broken = createModelsSource({
    home,
    listPatches: () => [{ file: join(home, 'missing.yml'), profile: 'ghost' }],
    readText: () => {
      throw new Error('boom')
    },
    env: () => '',
    onDegrade: (error) => failures.push(error.message),
  })
  broken.read()
  broken.read()
  assert.equal(failures.filter((message) => message.includes('boom')).length, 1)
})

test('parseProfilePatch：真实形状的官方设置行可解析（块式 + 流式 + 空数组）', () => {
  const block = [
    '- id: unrelated',
    '  config:',
    '    enabled: true',
    '- id: subagent-model-selection-settings',
    '  name: "@deepseek-ai/dsh-tool-subagent/model-selection-settings"',
    '  config:',
    '    enabled: true',
    '    allowedModels:',
    '      - provider: a',
    '        model: b',
    '- id: next',
    '  config:',
    '    enabled: false',
  ].join('\n')
  assert.deepEqual(parseProfilePatch(block), {
    found: true,
    enabled: true,
    allowedModels: [{ provider: 'a', model: 'b' }],
  })
  assert.deepEqual(parseProfilePatch(
    '- id: subagent-model-selection-settings\n  config:\n    enabled: false\n    allowedModels: []\n',
  ), { found: true, enabled: false, allowedModels: [] })
  assert.deepEqual(parseProfilePatch(
    '- id: subagent-model-selection-settings\n  config:\n    enabled: true\n'
    + '    allowedModels: [{ provider: a, model: b }]\n',
  ), { found: true, enabled: true, allowedModels: [{ provider: 'a', model: 'b' }] })
  assert.deepEqual(parseProfilePatch('- id: other\n  config:\n    enabled: true\n'), {
    found: false,
    enabled: null,
    allowedModels: [],
  })
})

test('PATCH /config：三个新键白名单校验 + /state 暴露（默认 dispatchModel=null）', async (t) => {
  const h = harness(t)
  const route = h.routes[0]

  const initial = await call(route, { url: api('/state') })
  assert.equal(initial.json.dispatchModel, null)
  assert.equal(initial.json.dispatchEffort, null)
  assert.equal(initial.json.dispatchModelRequired, 'off')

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
