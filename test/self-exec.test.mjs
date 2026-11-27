import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { apply } from '../index.js'
import { DEFAULT_CONFIG, normalizeConfig } from '../lib/config.js'
import { classifyMutation } from '../lib/self-exec.js'

/** 每个用例独立 $DSH_HOME，避免 audit / 会话状态 / 配置串档。 */
function tempHome(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-leader-self-'))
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
  tempHome(t)
  const handlers = new Map()
  const routes = []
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
  return { handlers, routes, runtime }
}

const allowNext = async () => ({ kind: 'allow' })

const gate = (h) => h.handlers.get('tools/pre-execute')

/** 根会话工具调用（agent.id 即可识别 session）。 */
const rootExec = (name, args = {}, id = 'root-1') => ({ name, arguments: args, agent: { id } })

const writeExec = (path, id = 'root-1') => rootExec('write', { file_path: path, content: 'x' }, id)
const editExec = (path, id = 'root-1') => rootExec('edit', { file_path: path, old_string: 'a', new_string: 'b' }, id)
const readExec = (path, id = 'root-1') => rootExec('read', { file_path: path }, id)
const bashExec = (command, id = 'root-1') => rootExec('ops_bash', { command }, id)

const selfEvents = (h) => h.runtime.readAudit().filter((row) => row.event === 'self-execution')

test('classifyMutation：写工具 / file_path / shell 写盘 / 只读豁免', () => {
  const write = classifyMutation('write', { file_path: 'src/a.js' })
  assert.equal(write.mutating, true)
  assert.deepEqual(write.paths, ['src/a.js'])

  assert.equal(classifyMutation('read', { file_path: 'src/a.js' }), null)
  assert.equal(classifyMutation('ops_read_files', { files: [{ path: 'a.js' }] }), null)
  assert.equal(classifyMutation('ops_bash', { command: 'npm test' }), null)
  assert.equal(classifyMutation('ops_bash', { command: 'echo hi 2>&1' }), null)

  const redirect = classifyMutation('ops_bash', { command: 'echo hi > notes/a.txt' })
  assert.equal(redirect.mutating, true)
  assert.deepEqual(redirect.paths, ['notes/a.txt'])

  const tee = classifyMutation('ops_bash', { command: 'printf x | tee notes/b.txt' })
  assert.equal(tee.mutating, true)
  assert.deepEqual(tee.paths, ['notes/b.txt'])

  const probe = classifyMutation('custom_tool', { write: true })
  assert.equal(probe.mutating, true)
  assert.equal(probe.paths.length, 0)

  // 路径等价归一：反斜杠、大小写、./ 前缀都收敛到 normalizeScope 口径
  const win = classifyMutation('write', { file_path: 'C:\\repo\\src\\a.js' })
  assert.deepEqual(win.paths, ['c:/repo/src/a.js'])
  const dot = classifyMutation('write', { file_path: './src/a.js' })
  assert.deepEqual(dot.paths, ['src/a.js'])
  const dotDot = classifyMutation('write', { file_path: 'src/./b/../a.js' })
  assert.deepEqual(dotDot.paths, ['src/a.js'])
})

test('classifyMutation：run_code / python 代码串里的写盘 API 命中即算变更类', () => {
  const js = classifyMutation('run_code', { code: "await fs.writeFile('notes/a.txt', 'x')" })
  assert.equal(js.mutating, true)
  assert.equal(js.reason, 'code-write')
  assert.deepEqual(js.paths, ['notes/a.txt'])

  assert.equal(classifyMutation('run_code', { code: 'console.log(1)' }), null)
  assert.equal(classifyMutation('run_code', { code: "const fs = await import('node:fs')" }), null)
  assert.equal(classifyMutation('run_code', { code: 'const data = fs.readFileSync("a.txt")' }), null)

  // 字段名 code / script / source 都会探
  assert.equal(classifyMutation('run_code', { script: 'fs.appendFileSync("logs/x.log", "y")' }).mutating, true)
  const py = classifyMutation('python', { source: 'Path("out/x.txt").write_text("y")' })
  assert.equal(py.mutating, true)
  assert.deepEqual(py.paths, ['out/x.txt'])
  assert.equal(classifyMutation('python', { code: "open('tmp/x.json', 'w').write('1')" }).mutating, true)

  // 路径解析不出 → 空路径，由 tracker 按一次调用折算 1 条未知路径
  const unknown = classifyMutation('run_code', { code: 'fs.writeFileSync(process.env.OUT, data)' })
  assert.equal(unknown.mutating, true)
  assert.deepEqual(unknown.paths, [])
})

test('run_code 写盘：审计线按变更路径计 1 条，纯读代码不计', async (t) => {
  const h = harness(t, { selfExecCheck: 'audit' })
  const g = gate(h)
  const codeExec = (code) => rootExec('run_code', { code })

  assert.deepEqual(
    await g(codeExec("const fs = await import('node:fs'); fs.readFileSync('a.txt')"), allowNext),
    { kind: 'allow' },
  )
  assert.equal(selfEvents(h).length, 0)

  assert.deepEqual(await g(codeExec("fs.writeFileSync('notes/a.txt', 'x')"), allowNext), { kind: 'allow' })
  assert.equal(selfEvents(h).length, 0)

  await g(codeExec("fs.writeFileSync('notes/b.txt', 'y')"), allowNext)
  const rows = selfEvents(h)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].kind, 'mutation')
  assert.equal(rows[0].distinctPaths, 2)
  assert.deepEqual(rows[0].paths, ['notes/a.txt', 'notes/b.txt'])
})

test('run_code 写盘：enforce 下第二次拒，纯读代码不拒', async (t) => {
  const h = harness(t, { selfExecCheck: 'enforce' })
  const g = gate(h)
  const codeExec = (code) => rootExec('run_code', { code })

  assert.deepEqual(await g(codeExec("fs.writeFileSync('a.txt', 'x')"), allowNext), { kind: 'allow' })
  let nextCalls = 0
  const denied = await g(codeExec("fs.writeFileSync('b.txt', 'y')"), async () => {
    nextCalls += 1
    return { kind: 'allow' }
  })
  assert.equal(denied.kind, 'deny')
  assert.equal(nextCalls, 0)
  assert.match(denied.reason, /主代理不得自己改 ≥2 个文件/)
})

test('selfExecCheck / selfExecReadRun 配置：默认 enforce + audit、非法回落、运行期可改', async (t) => {
  assert.equal(DEFAULT_CONFIG.selfExecCheck, 'enforce')
  assert.equal(DEFAULT_CONFIG.selfExecReadRun, 'audit')
  assert.equal(normalizeConfig({}).selfExecCheck, 'enforce')
  assert.equal(normalizeConfig({}).selfExecReadRun, 'audit')
  for (const bad of ['bogus', '', 1, null, true, ['off'], { mode: 'off' }]) {
    assert.equal(normalizeConfig({ selfExecCheck: bad }).selfExecCheck, 'enforce', String(bad))
    assert.equal(normalizeConfig({ selfExecReadRun: bad }).selfExecReadRun, 'audit', String(bad))
  }
  assert.equal(normalizeConfig({ selfExecCheck: ' ENFORCE ' }).selfExecCheck, 'enforce')
  assert.equal(normalizeConfig({ selfExecCheck: 'Off' }).selfExecCheck, 'off')
  assert.equal(normalizeConfig({ selfExecReadRun: 'OFF' }).selfExecReadRun, 'off')

  const h = harness(t)
  assert.equal(h.runtime.config.selfExecCheck, 'enforce')
  assert.equal(h.runtime.config.selfExecReadRun, 'audit')
  const patched = h.runtime.patchConfig({ selfExecCheck: 'enforce' })
  assert.equal(patched.ok, true)
  assert.equal(h.runtime.config.selfExecCheck, 'enforce')

  const bad = h.runtime.patchConfig({ selfExecCheck: 'bogus' })
  assert.equal(bad.ok, false)
  assert.ok(bad.errors.some((message) => message.includes('selfExecCheck')))
  assert.equal(h.runtime.config.selfExecCheck, 'enforce')
})

test('audit：2 个不同路径的变更只记账不阻断（含 session 与工具序列）', async (t) => {
  const h = harness(t, { selfExecCheck: 'audit' })
  const g = gate(h)

  assert.deepEqual(await g(writeExec('src/a.js'), allowNext), { kind: 'allow' })
  assert.equal(selfEvents(h).length, 0)

  assert.deepEqual(await g(writeExec('src/b.js'), allowNext), { kind: 'allow' })
  const rows = selfEvents(h)
  assert.equal(rows.length, 1)
  const row = rows[0]
  assert.equal(row.kind, 'mutation')
  assert.equal(row.gate, 'audit')
  assert.equal(row.denied, false)
  assert.equal(row.session, 'root-1')
  assert.equal(row.tool, 'write')
  assert.equal(row.count, 2)
  assert.equal(row.distinctPaths, 2)
  assert.deepEqual([...row.paths].sort(), ['src/a.js', 'src/b.js'])
  assert.deepEqual(row.tools, ['write', 'write'])
  assert.deepEqual(row.recentTools, ['write', 'write'])

  // 同一路径继续改不重复记账
  await g(editExec('src/a.js'), allowNext)
  assert.equal(selfEvents(h).length, 1)

  // 触线后每新增一个不同路径再记 1 条（count/路径跟着长）
  await g(writeExec('src/c.js'), allowNext)
  const grown = selfEvents(h)
  assert.equal(grown.length, 2)
  assert.equal(grown[1].distinctPaths, 3)
  assert.equal(grown[1].count, 4)
})

test('audit：同一文件反复编辑只算 1 条路径', async (t) => {
  const h = harness(t, { selfExecCheck: 'audit' })
  const g = gate(h)
  for (let i = 0; i < 4; i += 1) {
    assert.deepEqual(await g(editExec('src/same.js'), allowNext), { kind: 'allow' })
  }
  assert.equal(selfEvents(h).length, 0)
  assert.equal(h.runtime.selfExecStats('root-1').distinctPaths, 1)
})

test('路径等价归一：./src/a.js 与 src/a.js 只算 1 条', async (t) => {
  const h = harness(t, { selfExecCheck: 'audit' })
  const g = gate(h)
  assert.deepEqual(await g(writeExec('./src/a.js'), allowNext), { kind: 'allow' })
  assert.deepEqual(await g(writeExec('src/a.js'), allowNext), { kind: 'allow' })
  assert.deepEqual(await g(writeExec('.\\src\\a.js'), allowNext), { kind: 'allow' })
  assert.equal(selfEvents(h).length, 0)
  assert.equal(h.runtime.selfExecStats('root-1').distinctPaths, 1)
})

test('enforce：第 2 个不同路径的变更被拒，同路径重写仍放行', async (t) => {
  const h = harness(t, { selfExecCheck: 'enforce' })
  const g = gate(h)

  assert.deepEqual(await g(writeExec('src/a.js'), allowNext), { kind: 'allow' })
  assert.deepEqual(await g(editExec('src/a.js'), allowNext), { kind: 'allow' })

  let nextCalls = 0
  const denied = await g(writeExec('src/b.js'), async () => {
    nextCalls += 1
    return { kind: 'allow' }
  })
  assert.equal(denied.kind, 'deny')
  assert.equal(nextCalls, 0)
  assert.match(denied.reason, /主代理不得自己改 ≥2 个文件/)
  assert.match(denied.reason, /\[ROUTE\]/)
  assert.match(denied.reason, /\/leader off/)
  assert.match(denied.reason, /PATCH \/dsh-leader\/api\/config/)
  assert.match(denied.reason, /设置页控件随下个版本提供/)
  assert.match(denied.reason, /selfExecCheck/)
  assert.equal(h.runtime.stats().deniedCount, 1)

  const rows = selfEvents(h)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].kind, 'mutation')
  assert.equal(rows[0].denied, true)
  assert.equal(rows[0].session, 'root-1')
  assert.equal(rows[0].distinctPaths, 2)

  // 同路径重写不受影响；再改新路径仍拒
  assert.deepEqual(await g(editExec('src/a.js'), allowNext), { kind: 'allow' })
  assert.equal((await g(writeExec('src/c.js'), allowNext)).kind, 'deny')
  assert.equal(selfEvents(h).length, 2)
})

test('selfExecCheck=enforce 不再管连续读/跑；默认 selfExecReadRun=audit 只记账', async (t) => {
  const h = harness(t, { selfExecCheck: 'enforce' })
  const g = gate(h)

  for (const name of ['a.js', 'b.js', 'c.js']) {
    assert.deepEqual(await g(readExec(name), allowNext), { kind: 'allow' })
  }
  assert.equal(h.runtime.stats().deniedCount, 0)
  const audited = selfEvents(h)
  assert.equal(audited.length, 1)
  assert.equal(audited[0].kind, 'read-run')
  assert.equal(audited[0].denied, false)
})

test('selfExecReadRun=enforce：连续第 3 次读/跑命令被拒', async (t) => {
  const h = harness(t, { selfExecCheck: 'off', selfExecReadRun: 'enforce' })
  const g = gate(h)

  assert.deepEqual(await g(readExec('a.js'), allowNext), { kind: 'allow' })
  assert.deepEqual(await g(readExec('b.js'), allowNext), { kind: 'allow' })

  let nextCalls = 0
  const denied = await g(readExec('c.js'), async () => {
    nextCalls += 1
    return { kind: 'allow' }
  })
  assert.equal(denied.kind, 'deny')
  assert.equal(nextCalls, 0)
  assert.match(denied.reason, /连续自己读\+跑命令 ≥3 次/)
  assert.match(denied.reason, /selfExecReadRun=enforce/)
  assert.match(denied.reason, /\[ROUTE\]/)
  assert.match(denied.reason, /read → read → read/)

  const rows = selfEvents(h)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].kind, 'read-run')
  assert.equal(rows[0].denied, true)
  assert.equal(rows[0].count, 3)
  assert.equal(rows[0].session, 'root-1')
  assert.deepEqual(rows[0].tools, ['read', 'read', 'read'])

  // 重试仍拒（累积拒绝次数）
  assert.equal((await g(readExec('c.js'), allowNext)).kind, 'deny')
  assert.equal(h.runtime.stats().deniedCount, 2)
})

test('audit：连续 3 次读/跑命令记 read-run 事件，连击只记首条', async (t) => {
  const h = harness(t, { selfExecReadRun: 'audit' })
  const g = gate(h)

  await g(readExec('a.js'), allowNext)
  await g(readExec('b.js'), allowNext)
  assert.equal(selfEvents(h).length, 0)
  await g(bashExec('npm test'), allowNext)

  const rows = selfEvents(h)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].kind, 'read-run')
  assert.equal(rows[0].denied, false)
  assert.equal(rows[0].count, 3)
  assert.deepEqual(rows[0].tools, ['read', 'read', 'ops_bash'])
  assert.equal(rows[0].session, 'root-1')

  // 第 4 次仍在同一连击里，不重复记
  await g(readExec('d.js'), allowNext)
  assert.equal(selfEvents(h).length, 1)
})

test('连续计数被其它工具打断后重新累计', async (t) => {
  const h = harness(t, { selfExecReadRun: 'audit' })
  const g = gate(h)

  await g(readExec('a.js'), allowNext)
  await g(readExec('b.js'), allowNext)
  await g(rootExec('todo_write', { todos: [] }), allowNext)
  await g(readExec('c.js'), allowNext)
  await g(readExec('d.js'), allowNext)
  assert.equal(selfEvents(h).length, 0)

  await g(readExec('e.js'), allowNext)
  const rows = selfEvents(h)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].kind, 'read-run')
  assert.deepEqual(rows[0].tools, ['read', 'read', 'read'])
})

test('已派活 >0：两条判定线都不再拦截、不再记账', async (t) => {
  const h = harness(t, { selfExecCheck: 'enforce', routeGate: 'enforce' })
  const g = gate(h)

  const prompt = '[ROUTE] 形态=subagent｜理由=自执行测试｜写入范围=src/｜验收=npm test'
  const dispatched = await g(rootExec('subagent', { prompt }), allowNext)
  assert.deepEqual(dispatched, { kind: 'allow' })
  assert.equal(h.runtime.selfExecStats('root-1').dispatched > 0, true)

  for (const exec of [writeExec('src/a.js'), writeExec('src/b.js'), readExec('c.js'), readExec('d.js'), readExec('e.js')]) {
    assert.deepEqual(await g(exec, allowNext), { kind: 'allow' })
  }
  assert.equal(selfEvents(h).length, 0)
})

test('已派活也可由 subagent/start 的 parentSessionId 标记', async (t) => {
  const h = harness(t, { selfExecCheck: 'enforce' })
  const onStart = h.handlers.get('subagent/start')
  assert.equal(typeof onStart, 'function')
  onStart({ runId: 'run-1', id: 'child-1', parentSessionId: 'root-1' })

  const g = gate(h)
  assert.deepEqual(await g(writeExec('src/a.js'), allowNext), { kind: 'allow' })
  assert.deepEqual(await g(writeExec('src/b.js'), allowNext), { kind: 'allow' })
  assert.equal(selfEvents(h).length, 0)
})

test('off：不拦截也不记账', async (t) => {
  const h = harness(t, { selfExecCheck: 'off', selfExecReadRun: 'off' })
  const g = gate(h)
  for (const exec of [writeExec('src/a.js'), writeExec('src/b.js'), readExec('c.js'), readExec('d.js'), readExec('e.js')]) {
    assert.deepEqual(await g(exec, allowNext), { kind: 'allow' })
  }
  assert.equal(selfEvents(h).length, 0)
})

test('子代理 / 嵌套会话：两条判定线都不生效', async (t) => {
  const h = harness(t, { selfExecCheck: 'enforce' })
  const g = gate(h)
  const child = (name, args) => ({
    name,
    arguments: args,
    agent: { id: 'child-1', session: { header: { origin: 'subagent' } } },
  })
  const nested = (name, args) => ({
    name,
    arguments: args,
    scope: { id: 'child-2', session: { header: { delegationDepth: 1 } } },
  })

  assert.deepEqual(await g(child('write', { file_path: 'x.js' }), allowNext), { kind: 'allow' })
  assert.deepEqual(await g(child('write', { file_path: 'y.js' }), allowNext), { kind: 'allow' })
  assert.deepEqual(await g(nested('read', { file_path: 'a.js' }), allowNext), { kind: 'allow' })
  assert.deepEqual(await g(nested('read', { file_path: 'b.js' }), allowNext), { kind: 'allow' })
  assert.deepEqual(await g(nested('read', { file_path: 'c.js' }), allowNext), { kind: 'allow' })
  assert.equal(selfEvents(h).length, 0)
})

test('ops_bash：明显写盘按变更计，npm test 不算', async (t) => {
  const h = harness(t, { selfExecCheck: 'enforce' })
  const g = gate(h)

  assert.deepEqual(await g(bashExec('npm test'), allowNext), { kind: 'allow' })
  assert.deepEqual(await g(bashExec('echo hi > notes/a.txt'), allowNext), { kind: 'allow' })

  const denied = await g(bashExec('echo hi > notes/b.txt'), allowNext)
  assert.equal(denied.kind, 'deny')
  const rows = selfEvents(h)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].kind, 'mutation')
  assert.equal(rows[0].tool, 'ops_bash')
  assert.deepEqual([...rows[0].paths].sort(), ['notes/a.txt', 'notes/b.txt'])
})

function makeRequest({ method = 'GET', url = '/' } = {}) {
  const req = Readable.from([])
  req.method = method
  req.url = url
  req.headers = {}
  req.socket = { remoteAddress: '127.0.0.1' }
  return req
}

function makeResponse() {
  const res = { statusCode: 0, headers: Object.create(null), body: '' }
  res.writeHead = (code, headers) => {
    res.statusCode = code
    Object.assign(res.headers, headers ?? {})
  }
  res.end = (text) => {
    if (typeof text === 'string') res.body += text
  }
  return res
}

test('无法静态解析路径的变更调用按次数折算（git checkout）', async (t) => {
  const h = harness(t, { selfExecCheck: 'enforce' })
  const g = gate(h)

  assert.deepEqual(await g(bashExec('git checkout -- a.js'), allowNext), { kind: 'allow' })
  const denied = await g(bashExec('git restore b.js'), allowNext)
  assert.equal(denied.kind, 'deny')
  const rows = selfEvents(h)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].kind, 'mutation')
  assert.equal(rows[0].distinctPaths, 2)
  assert.ok(rows[0].paths.every((path) => path === '(未识别路径)'))
})

test('GET /dsh-leader/api/state 暴露 selfExecCheck / selfExecReadRun', async (t) => {
  const h = harness(t)
  assert.equal(h.routes.length, 1)
  const route = h.routes[0]

  const first = makeResponse()
  await route.handler(makeRequest({ url: '/dsh-leader/api/state' }), first)
  assert.equal(first.statusCode, 200)
  assert.equal(JSON.parse(first.body).selfExecCheck, 'enforce')
  assert.equal(JSON.parse(first.body).selfExecReadRun, 'audit')

  h.runtime.patchConfig({ selfExecCheck: 'off', selfExecReadRun: 'enforce' })
  const second = makeResponse()
  await route.handler(makeRequest({ url: '/dsh-leader/api/state' }), second)
  assert.equal(JSON.parse(second.body).selfExecCheck, 'off')
  assert.equal(JSON.parse(second.body).selfExecReadRun, 'enforce')
})
