import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Readable } from 'node:stream'
import { createServer } from 'node:http'
import { apply } from '../index.js'

const PREFIX = '/dsh-leader/api'

/** 每个用例独立 $DSH_HOME，避免 audit / 会话状态 / 配置串档。 */
function tempHome(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-leader-http-'))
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
 * 最小 stub ctx：webServer.register 捕获路由，systemPrompt.section 记录每次注册。
 * options.webServer=false 模拟服务缺失；options.inject=false 模拟没有服务发现。
 */
function harness(t, options = {}) {
  const home = tempHome(t)
  const routes = []
  const sections = []
  const handlers = new Map()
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
  }
  if (options.webServer !== false) {
    ctx.webServer = {
      register: (route) => {
        routes.push(route)
        return () => {}
      },
    }
  }
  if (options.inject !== false) {
    ctx.inject = (deps, callback) => {
      const ready = deps.every((dep) => ctx[dep] !== undefined && ctx[dep] !== null)
      if (ready) callback(ctx)
      return () => {}
    }
  }
  // 0.5.3：宿主 connection 服务桩（requestRejection）；不传就当宿主没有该服务。
  if ('connection' in options) ctx.connection = options.connection
  // D2：宿主 settings 服务桩（describe() → [{ ns, value }]），不传就当读不到。
  // 官方团队开关 / 根 agent 也只在这里暴露，用于 /session.teamMode 的只读快照。
  if (options.settings || 'agentTeams' in options || 'agents' in options) {
    ctx.get = (name) => {
      if (name === 'settings') return options.settings
      if (name === 'agentTeams') return options.agentTeams
      if (name === 'agents') return options.agents
      return undefined
    }
  }
  const runtime = apply(ctx, Object.assign({ enabled: true }, options.config))
  t.after(() => runtime.dispose())
  return { home, ctx, routes, sections, handlers, runtime }
}

/** 写方法：与 lib/http-api.js 的守卫口径一致，请求桩默认补 JSON content-type。 */
const WRITE_METHODS = new Set(['POST', 'PATCH', 'PUT', 'DELETE'])

/**
 * Node 请求桩：Readable 负责 data/end，附加 method/url/socket。
 * 写方法默认带 content-type: application/json（真实客户端口径）；
 * contentType: null 显式不带头，字符串覆盖具体取值；headers 用于 Sec-Fetch-Site / Origin。
 */
function makeRequest({
  method = 'GET',
  url = '/',
  body,
  remoteAddress = '127.0.0.1',
  headers,
  contentType,
} = {}) {
  const chunks = body === undefined
    ? []
    : [Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8')]
  const req = Readable.from(chunks)
  req.method = method
  req.url = url
  const merged = Object.assign({}, headers ?? {})
  const hasContentType = Object.keys(merged).some((key) => key.toLowerCase() === 'content-type')
  if (WRITE_METHODS.has(String(method).toUpperCase()) && contentType !== null && !hasContentType) {
    merged['content-type'] = typeof contentType === 'string' ? contentType : 'application/json'
  }
  req.headers = merged
  req.socket = remoteAddress === null ? {} : { remoteAddress }
  return req
}

/** 响应桩：记录 status/headers/body，模拟 writeHead + end。 */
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
  assert.match(String(res.headers['content-type'] ?? ''), /application\/json/)
  return { status: res.statusCode, headers: res.headers, body: res.body, json }
}

function prefixRoute(routes) {
  assert.equal(routes.length, 1, '应只挂一条 HTTP 路由')
  const route = routes[0]
  assert.equal(route.kind, 'prefix')
  assert.equal(route.path, PREFIX)
  assert.equal(typeof route.handler, 'function')
  return route
}

const api = (sub) => PREFIX + sub

test('注册形态：prefix 路由挂在 /dsh-leader/api', (t) => {
  const h = harness(t)
  prefixRoute(h.routes)
})

test('GET /state：默认状态是完整可断言对象', async (t) => {
  const h = harness(t)
  const route = prefixRoute(h.routes)
  const { status, json } = await call(route, { url: api('/state') })
  assert.equal(status, 200)
  assert.equal(json.enabled, true)
  assert.equal(json.source, 'default')
  assert.equal(json.globalOverride, false)
  assert.ok(json.lines > 0)
  assert.equal(json.order, 8000)
  assert.equal(json.sessionScoped, true)
  assert.equal(json.activeCount, 0)
  assert.equal(json.routeGate, 'audit')
  assert.equal(json.routeModelCheck, 'audit')
  assert.equal(json.archiveOnComplete, true)
  assert.equal(json.showInputToggle, true)
  assert.equal(json.starTheme, 'collapse')
  assert.equal(json.reuseWindowMinutes, 15)
  assert.equal(json.auditLogMaxMB, 5)
  assert.equal(json.selfExecCheck, 'enforce')
  assert.equal(json.selfExecReadRun, 'enforce')
  assert.equal(json.selfExec, null, '0.5.1：无 sessionId 时不给默认桶数据')
  assert.equal(json.auditCounts.entries, h.runtime.readAudit().length)
  assert.equal(typeof json.auditCounts.byEvent, 'object')
})

test('GET /state：stats 形状固定（四键门禁分账；无结束记录时 avg 为 null）', async (t) => {
  const h = harness(t)
  const route = prefixRoute(h.routes)
  const { status, json } = await call(route, { url: api('/state') })
  assert.equal(status, 200)
  assert.deepEqual(json.stats, {
    dispatchCount: 0,
    deniesByGate: {
      'route-gate': 0,
      'slice-conflict': 0,
      'self-execution': 0,
      'model-check': 0,
    },
    activeCount: 0,
    avgSubagentMs: null,
    subagentEnds: 0,
  })
})

test('GET /state：带 sessionId 返回 selfExec 快照（0.5.1）', async (t) => {
  const h = harness(t)
  const route = prefixRoute(h.routes)
  const next = async () => ({ kind: 'allow' })
  // 一次放行的单路径 mutation（未到阈值 2）：commit 后计数为 1，enforce 不拦
  const denied = await h.runtime.preExecute(
    { name: 'write', arguments: { file_path: 'a.js' }, agent: { id: 'root-1' } },
    next,
  )
  assert.equal(denied.kind, 'allow', '单路径 mutation 放行，不 deny')

  const { status, json } = await call(route, { url: api('/state?sessionId=root-1') })
  assert.equal(status, 200)
  assert.equal(json.selfExec.calls, 1)
  assert.equal(json.selfExec.distinctPaths, 1)
  assert.equal(json.selfExec.exempt, false)
  assert.equal(json.selfExec.runThreshold, 3)
  assert.equal(json.selfExec.runWindowMs, 600000)
})

test('GET /state：stats 随门禁拒绝与子代理结束增长（纯内存）', async (t) => {
  const h = harness(t, { config: { routeGate: 'enforce', routeModelCheck: 'enforce' } })
  const route = prefixRoute(h.routes)
  const next = async () => ({ kind: 'allow' })

  // ① 缺 [ROUTE] 头 → route-gate 拒绝
  const missing = await h.runtime.preExecute(
    { name: 'subagent', arguments: { prompt: '没有 ROUTE 头' }, agent: { id: 'root-1' } },
    next,
  )
  assert.equal(missing.kind, 'deny')

  // ② 头合法但 model 声明与实际参数不符 → model-check 拒绝
  const mismatch = await h.runtime.preExecute(
    {
      name: 'subagent',
      arguments: {
        prompt: '[ROUTE] 形态=subagent｜理由=模型核对｜写入范围=src/｜验收=npm test｜model=deepseek/v4',
        provider: 'openai',
        model: 'gpt-4o',
      },
    },
    next,
  )
  assert.equal(mismatch.kind, 'deny')
  assert.match(mismatch.reason, /routeModelCheck=enforce/)

  // ③ 同 scope 第二个 owner → slice-conflict 拒绝
  const slicePrompt = (owner) => [
    '[ROUTE] 形态=parallel-slices｜理由=切片｜写入范围=src/x/｜验收=npm test',
    '[SLICE-1] owner=' + owner + '｜scope=src/x/｜产出=out.txt｜验收=npm test',
  ].join('\n')
  const firstSlice = await h.runtime.preExecute(
    { name: 'subagent', arguments: { prompt: slicePrompt('worker-a') }, agent: { id: 'root-1' } },
    next,
  )
  assert.equal(firstSlice.kind, 'allow')
  const conflict = await h.runtime.preExecute(
    { name: 'subagent', arguments: { prompt: slicePrompt('worker-b') }, agent: { id: 'root-1' } },
    next,
  )
  assert.equal(conflict.kind, 'deny')
  assert.match(conflict.reason, /切片写入范围与已登记 owner 冲突/)

  // ④ 子代理开始 / 结束：activeCount 与 subagentEnds / avgSubagentMs
  h.runtime.onSubagentStart({ runId: 'run-1', id: 'child-1', parentSessionId: 'root-1' })
  const active = await call(route, { url: api('/state') })
  assert.equal(active.json.stats.activeCount, 1)
  assert.equal(active.json.activeCount, 1, 'stats.activeCount 与顶层同源')

  h.runtime.onSubagentEnd({
    runId: 'run-1',
    id: 'child-1',
    parentSessionId: 'root-1',
    stopReason: 'completed',
  })
  const after = await call(route, { url: api('/state') })
  assert.equal(after.json.stats.dispatchCount, 4)
  assert.deepEqual(after.json.stats.deniesByGate, {
    'route-gate': 1,
    'slice-conflict': 1,
    'self-execution': 0,
    'model-check': 1,
  })
  assert.equal(after.json.stats.subagentEnds, 1)
  assert.equal(after.json.stats.activeCount, 0)
  assert.ok(Number.isInteger(after.json.stats.avgSubagentMs))
  assert.ok(after.json.stats.avgSubagentMs >= 0)
  // 纯内存：不新增落盘文件承载统计
  assert.equal(h.runtime.readAudit().some((row) => row.event === 'stats'), false)
})

test('auditCounts 随日志增长刷新（mtime+size 缓存会失效）', async (t) => {
  const h = harness(t)
  const route = prefixRoute(h.routes)
  const before = await call(route, { url: api('/state') })
  const entries = before.json.auditCounts.entries

  h.runtime.degrade('test-probe', new Error('boom'))
  const after = await call(route, { url: api('/state') })
  assert.equal(after.json.auditCounts.entries, entries + 1)
  assert.equal(after.json.auditCounts.byEvent.degraded, (before.json.auditCounts.byEvent.degraded ?? 0) + 1)
})

test('audit append failures are visible without recursive writes and recover', async (t) => {
  const h = harness(t)
  const route = prefixRoute(h.routes)
  const before = await call(route, { url: api('/state') })
  const failuresBefore = before.json.auditCounts.auditWriteFailures
  const auditDir = dirname(h.runtime.paths.audit)

  rmSync(auditDir, { recursive: true, force: true })
  writeFileSync(auditDir, 'not a directory')
  h.runtime.degrade('audit-write-failure-probe', new Error('private detail'))

  const failed = await call(route, { url: api('/state') })
  assert.equal(failed.json.auditCounts.auditWriteFailures, failuresBefore + 1)
  assert.equal(failed.json.auditCounts.entries, 0)
  assert.deepEqual(failed.json.auditCounts.byEvent, {})
  assert.deepEqual(h.runtime.readAudit(), [])

  rmSync(auditDir, { force: true })
  h.runtime.degrade('audit-write-recovered', new Error('safe'))
  const recovered = await call(route, { url: api('/state') })
  assert.equal(recovered.json.auditCounts.auditWriteFailures, failuresBefore + 1)
  assert.equal(recovered.json.auditCounts.entries, 1)
  assert.equal(recovered.json.auditCounts.byEvent.degraded, 1)
})

test('loopback 判定照 reload-buttons：127./::1/::ffff:127. 放行', async (t) => {
  const h = harness(t)
  const route = prefixRoute(h.routes)
  for (const remoteAddress of ['127.0.0.1', '127.9.8.7', '::1', '::ffff:127.0.0.1']) {
    const { status } = await call(route, { url: api('/state'), remoteAddress })
    assert.equal(status, 200, remoteAddress + ' 应放行')
  }
})

test('非 loopback 一律 403；缺失 socket 也 403', async (t) => {
  const h = harness(t)
  const route = prefixRoute(h.routes)
  for (const remoteAddress of ['10.0.0.5', '192.168.1.9', '::ffff:10.0.0.5', null]) {
    const { status, json } = await call(route, { url: api('/state'), remoteAddress })
    assert.equal(status, 403)
    assert.equal(json.ok, false)
    assert.equal(json.error.code, 'forbidden')
  }
})

test('403 先于读体：非本机 + 超大请求体仍是 403', async (t) => {
  const h = harness(t)
  const route = prefixRoute(h.routes)
  const { status } = await call(route, {
    method: 'PATCH',
    url: api('/config'),
    remoteAddress: '10.0.0.5',
    body: 'x'.repeat(70 * 1024),
  })
  assert.equal(status, 403)
})

test('404：未知子路径与裸前缀都返回 JSON 错误', async (t) => {
  const h = harness(t)
  const route = prefixRoute(h.routes)
  for (const url of [api('/nope'), PREFIX, '/elsewhere']) {
    const { status, json } = await call(route, { url })
    assert.equal(status, 404, url)
    assert.equal(json.error.code, 'not_found')
  }
})

test('405：路径存在但方法不在白名单', async (t) => {
  const h = harness(t)
  const route = prefixRoute(h.routes)
  const cases = [
    { method: 'POST', url: api('/state') },
    { method: 'GET', url: api('/config') },
    { method: 'PATCH', url: api('/protocol') },
    { method: 'DELETE', url: api('/session') },
  ]
  for (const item of cases) {
    const { status, headers, json } = await call(route, item)
    assert.equal(status, 405, item.method + ' ' + item.url)
    assert.equal(json.error.code, 'method_not_allowed')
    assert.ok(String(headers.allow ?? '').length > 0)
  }
})

// —— 写方法守卫（CSRF）：非 JSON → 415；跨站 → 403；same-origin / 无头 → 放行 ——

test('写方法守卫：非 application/json 的 content-type 一律 415，且写不生效', async (t) => {
  const h = harness(t)
  const route = prefixRoute(h.routes)
  const cases = [
    { method: 'POST', url: api('/session'), body: { sessionId: 's1', enabled: true }, contentType: 'text/plain' },
    { method: 'PATCH', url: api('/config'), body: { order: 9100 }, contentType: 'application/x-www-form-urlencoded' },
    { method: 'PUT', url: api('/protocol'), body: 'x', contentType: null },
    { method: 'DELETE', url: api('/config'), body: { keys: ['order'] }, contentType: 'text/plain; charset=utf-8' },
  ]
  for (const item of cases) {
    const { status, json } = await call(route, item)
    assert.equal(status, 415, item.method + ' ' + item.url + ' / ' + String(item.contentType))
    assert.equal(json.ok, false)
    assert.equal(json.error.code, 'unsupported_media_type')
  }
  const state = await call(route, { url: api('/state') })
  assert.equal(state.json.order, 8000, '被 415 拦下的写不得生效')
  assert.equal(
    (await call(route, { url: api('/session?sessionId=s1') })).json.overridden,
    false,
    '被 415 拦下的会话开关不得落库',
  )
})

test('写方法守卫：application/json 带 charset 参数仍放行', async (t) => {
  const h = harness(t)
  const route = prefixRoute(h.routes)
  const { status, json } = await call(route, {
    method: 'POST',
    url: api('/session'),
    body: { sessionId: 's-json', enabled: true },
    contentType: 'application/json; charset=utf-8',
  })
  assert.equal(status, 200)
  assert.equal(json.ok, true)
})

test('写方法守卫：浏览器跨站写 403，且写不生效', async (t) => {
  const h = harness(t)
  const route = prefixRoute(h.routes)
  const sites = ['cross-site', 'same-site', ' Cross-Site ']
  for (const site of sites) {
    const blocked = await call(route, {
      method: 'PATCH',
      url: api('/config'),
      body: { routeGate: 'off' },
      headers: { 'sec-fetch-site': site },
    })
    assert.equal(blocked.status, 403, site)
    assert.equal(blocked.json.error.code, 'cross_site_write')
  }
  // 头名大小写不敏感（Node 会小写，纯对象桩也要兼容）
  const upper = await call(route, {
    method: 'POST',
    url: api('/session'),
    body: { sessionId: 's-upper', enabled: true },
    headers: { 'Sec-Fetch-Site': 'cross-site' },
  })
  assert.equal(upper.status, 403)
  assert.equal((await call(route, { url: api('/state') })).json.routeGate, 'audit', '跨站写不得生效')
})

test('写方法守卫：same-origin / none 放行；GET 不受 Sec-Fetch-Site 影响', async (t) => {
  const h = harness(t)
  const route = prefixRoute(h.routes)
  for (const site of ['same-origin', 'none']) {
    const ok = await call(route, {
      method: 'PATCH',
      url: api('/config'),
      body: { order: 9100 },
      headers: { 'sec-fetch-site': site },
    })
    assert.equal(ok.status, 200, site)
  }
  const get = await call(route, { url: api('/state'), headers: { 'sec-fetch-site': 'cross-site' } })
  assert.equal(get.status, 200, 'GET 只读，保持宽松')
})

test('写方法守卫：缺 Sec-Fetch-Site 时用 Origin 对齐 Host', async (t) => {
  const h = harness(t)
  const route = prefixRoute(h.routes)
  const allowed = await call(route, {
    method: 'POST',
    url: api('/session'),
    body: { sessionId: 's-origin', enabled: true },
    headers: { origin: 'http://127.0.0.1:64643', host: '127.0.0.1:64643' },
  })
  assert.equal(allowed.status, 200)

  const blocked = await call(route, {
    method: 'POST',
    url: api('/session'),
    body: { sessionId: 's-evil', enabled: true },
    headers: { origin: 'https://evil.example', host: '127.0.0.1:64643' },
  })
  assert.equal(blocked.status, 403)
  assert.equal(blocked.json.error.code, 'cross_origin_write')

  const opaque = await call(route, {
    method: 'DELETE',
    url: api('/config'),
    body: { keys: ['order'] },
    headers: { origin: 'null', host: '127.0.0.1:64643' },
  })
  assert.equal(opaque.status, 403)
  assert.equal(opaque.json.error.code, 'cross_origin_write')
})

test('写方法守卫：没有任何 Fetch 元数据的本机客户端放行（curl / node 口径）', async (t) => {
  const h = harness(t)
  const route = prefixRoute(h.routes)
  const { status, json } = await call(route, {
    method: 'POST',
    url: api('/session'),
    body: { sessionId: 's-curl', enabled: true },
  })
  assert.equal(status, 200)
  assert.equal(json.ok, true)
})

test('PATCH /config：合法补丁 200，且 /state、section 实时生效', async (t) => {
  const h = harness(t)
  const route = prefixRoute(h.routes)
  assert.equal(h.sections.length, 1)
  assert.equal(h.sections[0].order, 8000)

  const patched = await call(route, {
    method: 'PATCH',
    url: api('/config'),
    body: { order: 9100, routeGate: 'enforce', routeModelCheck: ' ENFORCE ' },
  })
  assert.equal(patched.status, 200)
  assert.equal(patched.json.ok, true)
  assert.deepEqual(patched.json.errors, [])
  assert.equal(patched.json.config.order, 9100)
  assert.equal(patched.json.config.routeModelCheck, 'enforce')

  const state = await call(route, { url: api('/state') })
  assert.equal(state.json.order, 9100)
  assert.equal(state.json.routeGate, 'enforce')
  assert.equal(state.json.routeModelCheck, 'enforce')
  assert.equal(state.json.source, 'override')

  // order 变化触发 section 重挂（只挂一次新的）
  assert.equal(h.sections.length, 2)
  assert.equal(h.sections[1].order, 9100)

  assert.ok(existsSync(join(h.home, 'dsh-leader', 'config.json')))
})

test('PATCH /config：enabled=false 实时改变注入（section 文本走实时值）', async (t) => {
  const h = harness(t)
  const route = prefixRoute(h.routes)
  assert.match(h.runtime.text({}), /Leader (?:合同|Contract)/)

  const off = await call(route, { method: 'PATCH', url: api('/config'), body: { enabled: false } })
  assert.equal(off.status, 200)
  assert.match(h.runtime.text({}), /^Leader mode is OFF for this session/)
  const state = await call(route, { url: api('/state') })
  assert.equal(state.json.enabled, false)

  await call(route, { method: 'PATCH', url: api('/config'), body: { enabled: true } })
  assert.match(h.runtime.text({}), /Leader (?:合同|Contract)/)
})

test('优先级修复：/leader off 后 PATCH enabled 立刻生效并清掉运行期覆盖', async (t) => {
  const h = harness(t)
  const route = prefixRoute(h.routes)

  const off = await h.runtime.runCommand({ rawInput: 'off', agent: {} })
  assert.equal(off.kind, 'success')
  assert.equal(h.runtime.stats().globalTouched, true)

  const before = await call(route, { url: api('/state') })
  assert.equal(before.json.enabled, false)
  assert.equal(before.json.globalOverride, true)

  const patched = await call(route, {
    method: 'PATCH',
    url: api('/config'),
    body: { enabled: true },
  })
  assert.equal(patched.status, 200)
  assert.equal(patched.json.ok, true)
  assert.equal(patched.json.config.enabled, true)

  const after = await call(route, { url: api('/state') })
  assert.equal(after.json.enabled, true) // 用户点了开关必须立刻有反应
  assert.equal(after.json.globalOverride, false)
  assert.equal(h.runtime.stats().globalTouched, false)
  assert.match(h.runtime.text({}), /Leader (?:合同|Contract)/)
})

test('优先级修复：PATCH enabled 非法时不动运行期覆盖', async (t) => {
  const h = harness(t)
  const route = prefixRoute(h.routes)
  await h.runtime.runCommand({ rawInput: 'off', agent: {} })

  const bad = await call(route, {
    method: 'PATCH',
    url: api('/config'),
    body: { enabled: 'yes' },
  })
  assert.equal(bad.status, 400)
  assert.equal(bad.json.ok, false)

  const state = await call(route, { url: api('/state') })
  assert.equal(state.json.enabled, false)
  assert.equal(state.json.globalOverride, true)
  assert.equal(h.runtime.stats().globalTouched, true)
})

test('优先级修复：覆盖为 on 时 PATCH enabled=false 同样立刻生效', async (t) => {
  const h = harness(t)
  const route = prefixRoute(h.routes)
  await h.runtime.runCommand({ rawInput: 'on', agent: {} })
  assert.equal(h.runtime.stats().globalTouched, true)

  const patched = await call(route, {
    method: 'PATCH',
    url: api('/config'),
    body: { enabled: false },
  })
  assert.equal(patched.status, 200)
  const state = await call(route, { url: api('/state') })
  assert.equal(state.json.enabled, false)
  assert.equal(state.json.globalOverride, false)
  assert.match(h.runtime.text({}), /^Leader mode is OFF for this session/)
})

test('PATCH /config：非法值 400，合法键仍生效', async (t) => {
  const h = harness(t)
  const route = prefixRoute(h.routes)
  const bad = await call(route, {
    method: 'PATCH',
    url: api('/config'),
    body: { order: 4200, selfExecRunThreshold: 0 },
  })
  assert.equal(bad.status, 400)
  assert.equal(bad.json.ok, false)
  assert.equal(bad.json.config.order, 4200)
  assert.equal(bad.json.config.selfExecRunThreshold, 3)
  assert.equal(bad.json.errors.length, 1)

  const unknown = await call(route, { method: 'PATCH', url: api('/config'), body: { nope: 1 } })
  assert.equal(unknown.status, 400)
  assert.ok(unknown.json.errors[0].includes('nope'))
})

test('PATCH /config：坏 JSON 与超大请求体都 400', async (t) => {
  const h = harness(t)
  const route = prefixRoute(h.routes)

  const invalid = await call(route, { method: 'PATCH', url: api('/config'), body: 'not json' })
  assert.equal(invalid.status, 400)
  assert.equal(invalid.json.error.code, 'invalid_json')

  const oversized = await call(route, {
    method: 'PATCH',
    url: api('/config'),
    body: JSON.stringify({ order: 1, pad: 'x'.repeat(70 * 1024) }),
  })
  assert.equal(oversized.status, 400)
  assert.equal(oversized.json.error.code, 'body_too_large')

  const empty = await call(route, { method: 'PATCH', url: api('/config'), body: '' })
  assert.equal(empty.status, 400)
  assert.equal(empty.json.error.code, 'invalid_body')
})

test('DELETE /config：按 keys 删键回默认，/state 同步', async (t) => {
  const h = harness(t)
  const route = prefixRoute(h.routes)
  const patched = await call(route, {
    method: 'PATCH',
    url: api('/config'),
    body: { order: 9100, reuseWindowMinutes: 20 },
  })
  assert.equal(patched.status, 200)

  const removed = await call(route, {
    method: 'DELETE',
    url: api('/config'),
    body: { keys: ['order'] },
  })
  assert.equal(removed.status, 200)
  assert.equal(removed.json.ok, true)
  assert.deepEqual(removed.json.removed, ['order'])
  assert.equal(removed.json.config.order, 8000)
  assert.equal(removed.json.config.reuseWindowMinutes, 20, '没删的键保留')

  const state = await call(route, { url: api('/state') })
  assert.equal(state.json.order, 8000)
  assert.equal(state.json.reuseWindowMinutes, 20)
})

test('POST /config/reset：与 DELETE 同一实现（客户端兼容入口）', async (t) => {
  const h = harness(t)
  const route = prefixRoute(h.routes)
  await call(route, {
    method: 'PATCH',
    url: api('/config'),
    body: { order: 9100, reuseWindowMinutes: 20 },
  })

  const reset = await call(route, {
    method: 'POST',
    url: api('/config/reset'),
    body: { keys: ['order', 'reuseWindowMinutes'] },
  })
  assert.equal(reset.status, 200)
  assert.deepEqual(reset.json.removed, ['order', 'reuseWindowMinutes'])
  assert.equal(reset.json.config.order, 8000)
  assert.equal(reset.json.config.reuseWindowMinutes, 15)

  const state = await call(route, { url: api('/state') })
  assert.equal(state.json.order, 8000)
  assert.equal(state.json.reuseWindowMinutes, 15)
})

test('DELETE /config 与 POST /config/reset：未知键 / 缺 keys / 空数组都 400 且不写盘', async (t) => {
  const h = harness(t)
  const route = prefixRoute(h.routes)
  await call(route, { method: 'PATCH', url: api('/config'), body: { order: 9100 } })

  const unknown = await call(route, {
    method: 'DELETE',
    url: api('/config'),
    body: { keys: ['order', 'unknownKey'] },
  })
  assert.equal(unknown.status, 400)
  assert.equal(unknown.json.ok, false)
  assert.ok(unknown.json.errors.some((message) => message.includes('unknownKey')))
  assert.equal(h.runtime.config.order, 9100, '整次不删')

  for (const path of ['/config', '/config/reset']) {
    const method = path === '/config' ? 'DELETE' : 'POST'
    const missing = await call(route, { method, url: api(path), body: {} })
    assert.equal(missing.status, 400, path + ' 缺 keys')
    assert.ok(missing.json.error.code === 'invalid_keys')
    const empty = await call(route, { method, url: api(path), body: { keys: [] } })
    assert.equal(empty.status, 400, path + ' 空数组')
  }
})

test('GET /protocol：默认源与文本', async (t) => {
  const h = harness(t)
  const route = prefixRoute(h.routes)
  const { status, json } = await call(route, { url: api('/protocol') })
  assert.equal(status, 200)
  assert.equal(json.source, 'default')
  assert.match(json.text, /Leader (?:合同|Contract)/)
})

test('PUT /protocol：写覆盖文件（写前备份）+ GET 返回 override；DELETE 恢复出厂', async (t) => {
  const h = harness(t)
  const route = prefixRoute(h.routes)

  const first = await call(route, {
    method: 'PUT',
    url: api('/protocol'),
    body: { text: '# 覆盖协议 A\n[ROUTE] 测试' },
  })
  assert.equal(first.status, 200)
  assert.equal(first.json.ok, true)
  assert.equal(first.json.lines, 2)

  const overridePath = join(h.home, 'dsh-leader', 'protocol.md')
  assert.ok(existsSync(overridePath))
  assert.match(readFileSync(overridePath, 'utf8'), /覆盖协议 A/)

  const read = await call(route, { url: api('/protocol') })
  assert.equal(read.json.source, 'override')
  assert.ok(read.json.text.includes('覆盖协议 A'))

  const second = await call(route, {
    method: 'PUT',
    url: api('/protocol'),
    body: { text: '# 覆盖协议 B\n第二行\n第三行' },
  })
  assert.equal(second.status, 200)
  assert.equal(second.json.lines, 3)
  const backup = readFileSync(overridePath + '.bak', 'utf8')
  assert.match(backup, /覆盖协议 A/) // 备份的是上一版

  const removed = await call(route, { method: 'DELETE', url: api('/protocol') })
  assert.equal(removed.status, 200)
  assert.equal(removed.json.removed, true)
  assert.equal(existsSync(overridePath), false)

  const back = await call(route, { url: api('/protocol') })
  assert.equal(back.json.source, 'default')

  const again = await call(route, { method: 'DELETE', url: api('/protocol') })
  assert.equal(again.json.removed, false)
})

test('PUT /protocol：缺 text / 非字符串 / 空文本都 400', async (t) => {
  const h = harness(t)
  const route = prefixRoute(h.routes)
  const cases = [
    { body: {}, code: 'invalid_text' },
    { body: { text: 123 }, code: 'invalid_text' },
    { body: { text: '   ' }, code: 'empty_text' },
  ]
  for (const item of cases) {
    const { status, json } = await call(route, { method: 'PUT', url: api('/protocol'), body: item.body })
    assert.equal(status, 400)
    assert.equal(json.error.code, item.code)
  }
})

test('GET/POST /session：会话级读写与状态文件', async (t) => {
  const h = harness(t)
  const route = prefixRoute(h.routes)

  const initial = await call(route, { url: api('/session?sessionId=s-a') })
  assert.equal(initial.status, 200)
  assert.deepEqual(initial.json, { enabled: true, overridden: false, selfMode: false, teamMode: null })

  const written = await call(route, {
    method: 'POST',
    url: api('/session'),
    body: { sessionId: 's-a', enabled: false },
  })
  assert.equal(written.status, 200)
  assert.equal(written.json.ok, true)
  assert.equal(written.json.selfMode, true, '显式关闭 → self 模式')

  const after = await call(route, { url: api('/session?sessionId=s-a') })
  assert.deepEqual(after.json, { enabled: false, overridden: true, selfMode: true, teamMode: null })

  // 其它会话不受影响
  const other = await call(route, { url: api('/session?sessionId=s-b') })
  assert.deepEqual(other.json, { enabled: true, overridden: false, selfMode: false, teamMode: null })

  // 注入侧同样实时生效：显式关闭 → self 模式反指令（不是旧语义的空串）
  assert.match(h.runtime.text({ agent: { id: 's-a' } }), /Leader mode is OFF for this session/)
  assert.match(h.runtime.text({ agent: { id: 's-b' } }), /Leader (?:合同|Contract)/)

  const stateFile = JSON.parse(readFileSync(join(h.home, 'dsh-leader', 'session-state.json'), 'utf8'))
  assert.equal(stateFile.sessions['s-a'].enabled, false)
})

test('GET/POST /session：teamMode 是官方开关的只读快照，插件永不写它', async (t) => {
  let official = false
  let setCalls = 0
  const agentTeams = {
    isEnabled: () => official,
    setEnabled: () => { setCalls += 1 },
  }
  const agents = { get: (sessionId) => ({ id: sessionId }) }
  const h = harness(t, { agentTeams, agents })
  const route = prefixRoute(h.routes)

  const off = await call(route, { url: api('/session?sessionId=s-team') })
  assert.equal(off.json.teamMode, false, 'official switch is off')

  official = true
  const on = await call(route, { url: api('/session?sessionId=s-team') })
  assert.equal(on.json.teamMode, true)

  const written = await call(route, {
    method: 'POST',
    url: api('/session'),
    body: { sessionId: 's-team', enabled: true },
  })
  assert.equal(written.status, 200)
  assert.equal(written.json.teamMode, true)
  assert.equal(setCalls, 0, 'writing our own session state never touches the official switch')
})

test('GET /session：官方服务、根 agent 或读值不可用时 teamMode 为 null', async (t) => {
  const missing = harness(t)
  const none = await call(prefixRoute(missing.routes), { url: api('/session?sessionId=s-1') })
  assert.equal(none.json.teamMode, null, 'no official service -> null')

  const noAgent = harness(t, { agentTeams: { isEnabled: () => true }, agents: { get: () => null } })
  const noneAgent = await call(prefixRoute(noAgent.routes), { url: api('/session?sessionId=s-1') })
  assert.equal(noneAgent.json.teamMode, null, 'no live root agent -> null, never a guess')

  const boom = harness(t, { agentTeams: { isEnabled: () => { throw new Error('closed') } }, agents: { get: (id) => ({ id }) } })
  const threw = await call(prefixRoute(boom.routes), { url: api('/session?sessionId=s-1') })
  assert.equal(threw.json.teamMode, null, 'a throwing probe degrades to null')
})

test('GET/POST /session：参数缺失或类型错都 400', async (t) => {
  const h = harness(t)
  const route = prefixRoute(h.routes)
  const cases = [
    { method: 'GET', url: api('/session'), code: 'invalid_session_id' },
    { method: 'GET', url: api('/session?sessionId=%20'), code: 'invalid_session_id' },
    { method: 'POST', url: api('/session'), body: {}, code: 'invalid_session_id' },
    { method: 'POST', url: api('/session'), body: { sessionId: 's1' }, code: 'invalid_enabled' },
    {
      method: 'POST',
      url: api('/session'),
      body: { sessionId: 's1', enabled: 'yes' },
      code: 'invalid_enabled',
    },
  ]
  for (const item of cases) {
    const { status, json } = await call(route, item)
    assert.equal(status, 400, JSON.stringify(item))
    assert.equal(json.error.code, item.code)
  }
})

test('pre-execute 读实时 routeGate：audit → enforce → off', async (t) => {
  const h = harness(t)
  const route = prefixRoute(h.routes)
  const exec = { name: 'subagent', arguments: { prompt: '没有 ROUTE 头的派活' } }
  let allowed = 0
  const next = async () => {
    allowed += 1
    return { kind: 'allow' }
  }

  assert.equal((await h.runtime.preExecute(exec, next)).kind, 'allow') // 默认 audit

  await call(route, { method: 'PATCH', url: api('/config'), body: { routeGate: 'enforce' } })
  const denied = await h.runtime.preExecute(exec, next)
  assert.equal(denied.kind, 'deny')

  const allowedBefore = allowed
  await call(route, { method: 'PATCH', url: api('/config'), body: { routeGate: 'off' } })
  assert.equal((await h.runtime.preExecute(exec, next)).kind, 'allow')
  assert.equal(allowed, allowedBefore + 1)
})

test('PATCH /config showInputToggle：只改输入栏按钮可见性，不改插件启停或会话状态', async (t) => {
  const h = harness(t)
  const route = prefixRoute(h.routes)
  const before = await call(route, { url: api('/session?sessionId=s-1') })
  const patched = await call(route, { method: 'PATCH', url: api('/config'), body: { showInputToggle: false } })
  assert.equal(patched.status, 200)
  assert.equal(patched.json.ok, true)
  assert.equal(patched.json.config.showInputToggle, false)
  assert.equal(patched.json.config.enabled, true, 'plugin enabled unchanged')
  const state = await call(route, { url: api('/state') })
  assert.equal(state.json.showInputToggle, false)
  assert.equal(state.json.enabled, true)
  const after = await call(route, { url: api('/session?sessionId=s-1') })
  assert.deepEqual(after.json, before.json, 'session orchestration untouched by visibility PATCH')
  const bad = await call(route, { method: 'PATCH', url: api('/config'), body: { showInputToggle: 'no' } })
  assert.equal(bad.status, 400)
  assert.ok(bad.json.errors.some((message) => message.includes('showInputToggle')))
})

test('PATCH /config starTheme：只换星标主题，/state 回读一致，会话状态与启停不变', async (t) => {
  const h = harness(t)
  const route = prefixRoute(h.routes)
  const before = await call(route, { url: api('/session?sessionId=s-1') })
  const patched = await call(route, { method: 'PATCH', url: api('/config'), body: { starTheme: 'advent' } })
  assert.equal(patched.status, 200)
  assert.equal(patched.json.ok, true)
  assert.equal(patched.json.config.starTheme, 'advent')
  assert.equal(patched.json.config.enabled, true, 'plugin enabled unchanged')
  const state = await call(route, { url: api('/state') })
  assert.equal(state.json.starTheme, 'advent')
  assert.equal(state.json.showInputToggle, true, 'visibility untouched')
  const king = await call(route, { method: 'PATCH', url: api('/config'), body: { starTheme: 'king' } })
  assert.equal(king.status, 200)
  assert.equal(king.json.config.starTheme, 'king')
  assert.equal((await call(route, { url: api('/state') })).json.starTheme, 'king')
  const after = await call(route, { url: api('/session?sessionId=s-1') })
  assert.deepEqual(after.json, before.json, 'session orchestration untouched by theme PATCH')
  const bad = await call(route, { method: 'PATCH', url: api('/config'), body: { starTheme: 'bogus' } })
  assert.equal(bad.status, 400)
  assert.ok(bad.json.errors.some((message) => message.includes('starTheme')))
})

test('PATCH /config subagentReasoningEffort：默认空串不覆盖，合法档位写入并 /state 回读，非法值 400 不落盘', async (t) => {
  const h = harness(t)
  const route = prefixRoute(h.routes)
  const initial = await call(route, { url: api('/state') })
  assert.equal(initial.json.subagentReasoningEffort, '', 'default does not override')
  const sessionBefore = await call(route, { url: api('/session?sessionId=s-effort') })
  const set = await call(route, { method: 'PATCH', url: api('/config'), body: { subagentReasoningEffort: 'xhigh' } })
  assert.equal(set.status, 200)
  assert.equal(set.json.ok, true)
  assert.equal(set.json.config.subagentReasoningEffort, 'xhigh')
  assert.equal(set.json.config.enabled, true, 'plugin enabled unchanged')
  assert.equal((await call(route, { url: api('/state') })).json.subagentReasoningEffort, 'xhigh')
  assert.deepEqual((await call(route, { url: api('/session?sessionId=s-effort') })).json, sessionBefore.json, 'session state untouched')
  for (const bad of [7, null, ['high'], 'bad space', 'x'.repeat(41), 'bad/slash']) {
    const res = await call(route, { method: 'PATCH', url: api('/config'), body: { subagentReasoningEffort: bad } })
    assert.equal(res.status, 400, String(bad))
    assert.equal(res.json.ok, false)
    assert.ok(res.json.errors.some((message) => message.includes('subagentReasoningEffort')))
  }
  assert.equal((await call(route, { url: api('/state') })).json.subagentReasoningEffort, 'xhigh', 'invalid values never persisted')
  const reset = await call(route, { method: 'PATCH', url: api('/config'), body: { subagentReasoningEffort: '' } })
  assert.equal(reset.status, 200)
  assert.equal(reset.json.config.subagentReasoningEffort, '')
})

test('真实 HTTP 冒烟：200/404/400 与 64KB 上限（loopback 全链路）', async (t) => {
  const h = harness(t)
  const route = prefixRoute(h.routes)
  const server = createServer((req, res) => {
    void route.handler(req, res)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise((resolve) => {
    server.closeAllConnections?.()
    server.close(() => resolve())
  }))
  const { port } = server.address()
  const base = 'http://127.0.0.1:' + port
  const jsonHeaders = { 'content-type': 'application/json' }

  const state = await fetch(base + api('/state'))
  assert.equal(state.status, 200)
  assert.equal((await state.json()).enabled, true)

  const missing = await fetch(base + api('/nope'))
  assert.equal(missing.status, 404)

  const invalid = await fetch(base + api('/config'), {
    method: 'PATCH',
    headers: jsonHeaders,
    body: '{bad json',
  })
  assert.equal(invalid.status, 400)

  const patched = await fetch(base + api('/config'), {
    method: 'PATCH',
    headers: jsonHeaders,
    body: JSON.stringify({ order: 6200 }),
  })
  assert.equal(patched.status, 200)
  assert.equal((await patched.json()).config.order, 6200)

  const oversized = await fetch(base + api('/config'), {
    method: 'PATCH',
    headers: jsonHeaders,
    body: JSON.stringify({ order: 1, pad: 'x'.repeat(70 * 1024) }),
  })
  assert.equal(oversized.status, 400)
})

test('webServer 缺失：跳过路由并记 degraded（不抛）', (t) => {
  const h = harness(t, { webServer: false, inject: false })
  assert.equal(h.routes.length, 0)
  const degraded = h.runtime.readAudit().filter((row) => row.event === 'degraded' && row.where === 'http-api')
  assert.equal(degraded.length, 1)
  assert.match(degraded[0].message, /webServer/)
})

test('webServer 反复未就绪：同一回调多次触发只记一次 degraded', (t) => {
  tempHome(t)
  let mountHttp = null
  const ctx = {
    effect: (fn) => {
      const disposer = fn()
      return typeof disposer === 'function' ? disposer : () => {}
    },
    systemPrompt: { section: () => () => {} },
    on: () => () => {},
    inject: (deps, callback) => {
      if (deps.includes('webServer')) mountHttp = callback
      return () => {}
    },
  }
  const runtime = apply(ctx, { enabled: true })
  t.after(() => runtime.dispose())
  assert.equal(typeof mountHttp, 'function')
  mountHttp(ctx)
  mountHttp(ctx)
  mountHttp(ctx)
  const degraded = runtime.readAudit()
    .filter((row) => row.event === 'degraded' && row.where === 'http-api')
  assert.equal(degraded.length, 1)
})

test('GET /state：lines/enabled 与 statusOf 精确等值（OFF=1 行 self 指令；会话级覆盖优先）', async (t) => {
  const h = harness(t)
  const route = prefixRoute(h.routes)
  // statusOf 是 /leader status 的同一函数：/state.lines 必须严格相等，不能只断言 > 0。
  const linesOf = (sessionId) => h.runtime.status(sessionId, true).lines
  const globalOn = await call(route, { url: api('/state') })
  assert.equal(globalOn.json.enabled, true)
  assert.equal(globalOn.json.lines, linesOf(null), 'ON 时 /state.lines 与 statusOf 精确相等')
  assert.ok(globalOn.json.lines > 0)

  // 全局 OFF + 会话 ON：/state 是全局口径，/state?sessionId 是该会话的 effective 值
  await call(route, { method: 'PATCH', url: api('/config'), body: { enabled: false } })
  const on = await call(route, {
    method: 'POST',
    url: api('/session'),
    body: { sessionId: 's-on', enabled: true },
  })
  assert.equal(on.status, 200)

  const globalOff = await call(route, { url: api('/state') })
  assert.equal(globalOff.json.enabled, false)
  assert.equal(globalOff.json.lines, linesOf(null), 'OFF 时 /state.lines 与 statusOf 精确相等')
  assert.equal(globalOff.json.lines, 1, 'OFF 注入一行 self 指令')

  const scopedOn = await call(route, { url: api('/state?sessionId=s-on') })
  assert.equal(scopedOn.json.enabled, true, '会话级 ON 时不得显示 OFF')
  assert.equal(scopedOn.json.lines, linesOf('s-on'), '会话级 ON 时与 statusOf 精确相等')
  assert.ok(scopedOn.json.lines > 0)
  const session = await call(route, { url: api('/session?sessionId=s-on') })
  assert.equal(session.json.enabled, scopedOn.json.enabled, '/state 与 /session 必须同口径')

  // 全局 ON + 会话 OFF：反向一致
  await call(route, { method: 'PATCH', url: api('/config'), body: { enabled: true } })
  await call(route, {
    method: 'POST',
    url: api('/session'),
    body: { sessionId: 's-off', enabled: false },
  })
  const scopedOff = await call(route, { url: api('/state?sessionId=s-off') })
  assert.equal(scopedOff.json.enabled, false)
  assert.equal(scopedOff.json.selfMode, true, '显式关闭 → self 模式')
  assert.equal(scopedOff.json.lines, linesOf('s-off'))
  assert.equal(scopedOff.json.lines, 1, 'self 模式注入一行指令')
  const fallback = await call(route, { url: api('/state') })
  assert.equal(fallback.json.enabled, true)
  assert.equal(fallback.json.lines, linesOf(null), '回落到全局时也与 statusOf 精确相等')
  assert.ok(fallback.json.lines > 0)
})

test('DELETE /config 与 /config/reset：删 enabled 时清掉 /leader off 运行期覆盖', async (t) => {
  const h = harness(t)
  const route = prefixRoute(h.routes)

  await h.runtime.runCommand({ rawInput: 'off', agent: {} })
  assert.equal(h.runtime.stats().globalTouched, true)
  assert.equal((await call(route, { url: api('/state') })).json.enabled, false)

  // 删别的键不清覆盖：只有 enabled 才触发
  const other = await call(route, { method: 'DELETE', url: api('/config'), body: { keys: ['order'] } })
  assert.equal(other.status, 200)
  assert.equal(h.runtime.stats().globalTouched, true, '只删 enabled 才清覆盖')

  const removed = await call(route, { method: 'DELETE', url: api('/config'), body: { keys: ['enabled'] } })
  assert.equal(removed.status, 200)
  assert.equal(removed.json.ok, true)
  assert.equal(h.runtime.stats().globalTouched, false, '删 enabled 必须清掉运行期覆盖')
  const after = await call(route, { url: api('/state') })
  assert.equal(after.json.enabled, true, '恢复默认后不再被旧覆盖压住')
  assert.equal(after.json.globalOverride, false)

  // POST /config/reset 与 DELETE /config 同一实现
  await h.runtime.runCommand({ rawInput: 'off', agent: {} })
  const reset = await call(route, {
    method: 'POST',
    url: api('/config/reset'),
    body: { keys: ['enabled'] },
  })
  assert.equal(reset.status, 200)
  assert.equal(h.runtime.stats().globalTouched, false)
  assert.equal((await call(route, { url: api('/state') })).json.enabled, true)
})

// —— 宿主连接层准入（0.5.3）：写方法先问 requestRejection；GET 不问；缺服务 fail-open ——

function rejectionConnection(impl, calls) {
  return {
    requestRejection(request) {
      calls.push(request)
      return impl(request)
    },
  }
}

test('宿主准入：requestRejection 返回 403 时四种写方法都被拒，且写不生效', async (t) => {
  const calls = []
  const h = harness(t, { connection: rejectionConnection(() => 403, calls) })
  const route = prefixRoute(h.routes)
  const writes = [
    { method: 'POST', url: api('/session'), body: { sessionId: 's-403', enabled: true } },
    { method: 'PATCH', url: api('/config'), body: { order: 9100 } },
    { method: 'PUT', url: api('/protocol'), body: { text: 'host blocked' } },
    { method: 'DELETE', url: api('/config'), body: { keys: ['order'] } },
  ]
  for (const item of writes) {
    const blocked = await call(route, item)
    assert.equal(blocked.status, 403, item.method + ' ' + item.url)
    assert.equal(blocked.json.ok, false)
    assert.equal(blocked.json.error.code, 'host_rejected')
  }
  assert.equal(calls.length, writes.length)
  assert.equal(calls[0].method, 'POST')
  assert.equal(calls[0].url, api('/session'))
  assert.equal((await call(route, { url: api('/state') })).json.order, 8000, '宿主拒绝的写不得生效')
  assert.equal(
    (await call(route, { url: api('/session?sessionId=s-403') })).json.overridden,
    false,
    '宿主拒绝的会话开关不得落库',
  )
})

test('宿主准入：requestRejection 返回 401 时拒绝（401），写不生效', async (t) => {
  const calls = []
  const h = harness(t, { connection: rejectionConnection(() => 401, calls) })
  const route = prefixRoute(h.routes)
  const blocked = await call(route, {
    method: 'POST', url: api('/session'), body: { sessionId: 's-401', enabled: true },
  })
  assert.equal(blocked.status, 401)
  assert.equal(blocked.json.ok, false)
  assert.equal(blocked.json.error.code, 'host_rejected')
  assert.equal(calls.length, 1)
  assert.equal((await call(route, { url: api('/session?sessionId=s-401') })).json.overridden, false)
})

test('宿主准入：返回 undefined 时放行到现有保护链', async (t) => {
  const calls = []
  const h = harness(t, { connection: rejectionConnection(() => undefined, calls) })
  const route = prefixRoute(h.routes)
  const ok = await call(route, { method: 'PATCH', url: api('/config'), body: { order: 9100 } })
  assert.equal(ok.status, 200)
  assert.equal(ok.json.ok, true)
  assert.equal(calls.length, 1)
  // 现有自我保护仍在：非 JSON 内容类型仍 415
  const bad = await call(route, {
    method: 'PATCH', url: api('/config'), body: { order: 9200 }, contentType: 'text/plain',
  })
  assert.equal(bad.status, 415)
  assert.equal(bad.json.error.code, 'unsupported_media_type')
})

test('宿主准入：无服务 / 无 requestRejection / 钩子抛错时 fail-open，行为与今天一致', async (t) => {
  const variants = [
    { name: '无 connection 服务' },
    { name: '有服务但无 requestRejection', connection: { name: 'stub' } },
    { name: 'requestRejection 抛错', connection: { requestRejection() { throw new Error('host bug') } } },
  ]
  for (const variant of variants) {
    const h = harness(t, 'connection' in variant ? { connection: variant.connection } : {})
    const route = prefixRoute(h.routes)
    const ok = await call(route, { method: 'PATCH', url: api('/config'), body: { order: 9100 } })
    assert.equal(ok.status, 200, variant.name + ': 写应放行')
    const bad = await call(route, {
      method: 'PATCH', url: api('/config'), body: { order: 9200 }, contentType: 'text/plain',
    })
    assert.equal(bad.status, 415, variant.name + ': 现有 415 保护仍在')
    const csrf = await call(route, {
      method: 'POST', url: api('/session'),
      body: { sessionId: 's-open', enabled: true },
      headers: { 'sec-fetch-site': 'cross-site' },
    })
    assert.equal(csrf.status, 403, variant.name + ': 现有跨站保护仍在')
    assert.equal(csrf.json.error.code, 'cross_site_write')
  }
})

test('宿主准入：GET 不调用 requestRejection，保持开放', async (t) => {
  const calls = []
  const h = harness(t, { connection: rejectionConnection(() => 403, calls) })
  const route = prefixRoute(h.routes)
  for (const url of [api('/state'), api('/protocol'), api('/models'), api('/session?sessionId=s1')]) {
    const got = await call(route, { url })
    assert.equal(got.status, 200, url)
  }
  assert.equal(calls.length, 0, 'GET 不应触发宿主准入')
})
