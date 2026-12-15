import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { apply, createLeaderRuntime } from '../index.js'
import { DEFAULT_CONFIG, normalizeConfig } from '../lib/config.js'
import {
  classifyMutation,
  classifySelfExec,
  collectPatchTextPaths,
  normalizeMutationPath,
  payloadDispatchTools,
} from '../lib/self-exec.js'
import { isSelfModeDispatchTool } from '../lib/self-mode.js'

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
  const runtime = apply(ctx, { enabled: true, ...config })
  t.after(() => runtime.dispose())
  return { handlers, routes, runtime }
}

const allowNext = async () => ({ kind: 'allow' })

const gate = (h) => h.handlers.get('tools/pre-execute')

/** 可控时钟：滑窗与宽限的过期用假时间推进，不真等。 */
function clockAt(start = 1_000_000) {
  let value = start
  return {
    now: () => value,
    advance: (minutes) => {
      value += minutes * 60_000
    },
  }
}

/** 直接建运行期（可注入 now），用于窗口/宽限过期用例。 */
function clockRuntime(t, config = {}) {
  tempHome(t)
  const clock = clockAt()
  const runtime = createLeaderRuntime({ now: clock.now, config: { enabled: true, ...config } })
  t.after(() => runtime.dispose())
  return { runtime, clock, gate: (exec, next = allowNext) => runtime.preExecute(exec, next) }
}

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

  // README 口径：通用参数探针认 file_path / filePath / path / write
  const pathProbe = classifyMutation('custom_tool', { path: 'src/custom.js' })
  assert.equal(pathProbe.mutating, true)
  assert.deepEqual(pathProbe.paths, ['src/custom.js'])

  // 路径等价归一：反斜杠、./ 前缀收敛；Windows 路径折叠大小写（v2.1）
  const win = classifyMutation('write', { file_path: 'C:\\repo\\src\\A.JS' })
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

test('run_code 动态执行字符串中的文件写 API 按未知路径 mutation 计', () => {
  const classify = (code) => classifySelfExec('run_code', { code })
  for (const code of [
    `eval("fs.writeFileSync('x.txt', 'data')")`,
    `new Function("return fs.writeFileSync('x.txt', 'data')")`,
    `Function("fs.writeFileSync('x.txt', 'data')")`,
    `eval("fs.writeFile" + "Sync('x.txt', 'data')")`,
    `new Function("return fs." + "writeFileSync('x.txt', 'data')")`,
  ]) {
    const result = classify(code)
    assert.equal(result.classification, 'mutation', code)
    assert.deepEqual(result.mutation.paths, [], code)
  }

  // 动态执行器之外的普通字符串、注释和无关代码仍是 run。
  for (const code of [
    `const source = "fs.writeFileSync('x.txt', 'data')"; console.log(source)`,
    `// eval("fs.writeFileSync('x.txt', 'data')")\nconsole.log(1)`,
    `const note = "new Function('fs.writeFileSync(1)')"`,
  ]) {
    assert.equal(classify(code).classification, 'run', code)
  }
})

test('ordinary writeFile 函数名不被当成 fs 写盘 API', () => {
  for (const code of [
    'function writeFile(path) { return path }',
    'function writeFile(path) { return path }\nwriteFile("input.txt")',
  ]) {
    assert.equal(classifyMutation('run_code', { code }), null, code)
    assert.equal(classifySelfExec('run_code', { code }).classification, 'run', code)
  }

  const fsSync = classifyMutation('run_code', { code: "fsSync.writeFileSync('output.txt', 'x')" })
  assert.equal(fsSync?.mutating, true)
  assert.deepEqual(fsSync.paths, ['output.txt'])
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

test('selfExecCheck / selfExecReadRun 配置：默认 enforce + enforce、非法回落、运行期可改', async (t) => {
  assert.equal(DEFAULT_CONFIG.selfExecCheck, 'enforce')
  assert.equal(DEFAULT_CONFIG.selfExecReadRun, 'enforce')
  assert.equal(normalizeConfig({}).selfExecCheck, 'enforce')
  assert.equal(normalizeConfig({}).selfExecReadRun, 'enforce')
  for (const bad of ['bogus', '', 1, null, true, ['off'], { mode: 'off' }]) {
    assert.equal(normalizeConfig({ selfExecCheck: bad }).selfExecCheck, 'enforce', String(bad))
    assert.equal(normalizeConfig({ selfExecReadRun: bad }).selfExecReadRun, 'enforce', String(bad))
  }
  assert.equal(normalizeConfig({ selfExecCheck: ' ENFORCE ' }).selfExecCheck, 'enforce')
  assert.equal(normalizeConfig({ selfExecCheck: 'Off' }).selfExecCheck, 'off')
  assert.equal(normalizeConfig({ selfExecReadRun: 'OFF' }).selfExecReadRun, 'off')

  const h = harness(t)
  assert.equal(h.runtime.config.selfExecCheck, 'enforce')
  assert.equal(h.runtime.config.selfExecReadRun, 'enforce')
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
  assert.doesNotMatch(denied.reason, /设置页控件随下个版本提供/)
  assert.match(denied.reason, /selfExecCheck/)
  // B1：deny 文案不再推荐会顺带关掉插件的 /leader reset，只给安全出路。
  assert.doesNotMatch(denied.reason, /运行 \/leader reset/)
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

test('read 免费：连续读不计数、不拦；run 单独按窗口计（audit 只记首条）', async (t) => {
  const h = harness(t, { selfExecCheck: 'enforce', selfExecReadRun: 'audit' })
  const g = gate(h)

  // read 线：连续读 5 次全部放行，一条事件都不记、run 窗口不动
  for (const name of ['a.js', 'b.js', 'c.js', 'd.js', 'e.js']) {
    assert.deepEqual(await g(readExec(name), allowNext), { kind: 'allow' })
  }
  assert.equal(h.runtime.stats().deniedCount, 0)
  assert.equal(selfEvents(h).length, 0)
  assert.equal(h.runtime.selfExecStats('root-1').runInWindow, 0)

  // run 线：窗口内第 3 次触线；audit 同一窗口只记首条
  await g(bashExec('npm test'), allowNext)
  await g(bashExec('npm run lint'), allowNext)
  assert.equal(selfEvents(h).length, 0)
  await g(bashExec('npm run build'), allowNext)
  assert.equal(h.runtime.stats().deniedCount, 0)
  const audited = selfEvents(h)
  assert.equal(audited.length, 1)
  assert.equal(audited[0].kind, 'run')
  assert.equal(audited[0].denied, false)
  assert.equal(audited[0].count, 3)
  assert.equal(audited[0].threshold, 3)
  assert.equal(audited[0].windowMs, 600000)
  assert.deepEqual(audited[0].tools, ['ops_bash', 'ops_bash', 'ops_bash'])

  // 同一窗口第 4 次仍在窗口内，不重复记
  await g(bashExec('npm run docs'), allowNext)
  assert.equal(selfEvents(h).length, 1)
})

test('selfExecReadRun=enforce：窗口内第 3 次 run 被拒，读不占额度', async (t) => {
  const h = harness(t, { selfExecCheck: 'off', selfExecReadRun: 'enforce' })
  const g = gate(h)

  // 连续读 5 次不进 run 窗口
  for (const name of ['a.js', 'b.js', 'c.js', 'd.js', 'e.js']) {
    assert.deepEqual(await g(readExec(name), allowNext), { kind: 'allow' })
  }
  assert.deepEqual(await g(bashExec('git status'), allowNext), { kind: 'allow' })
  assert.deepEqual(await g(bashExec('npm test'), allowNext), { kind: 'allow' })

  let nextCalls = 0
  const denied = await g(bashExec('npm run build'), async () => {
    nextCalls += 1
    return { kind: 'allow' }
  })
  assert.equal(denied.kind, 'deny')
  assert.equal(nextCalls, 0)
  assert.match(denied.reason, /10 分钟窗口内自己跑 ≥3 个 run 动作/)
  assert.match(denied.reason, /selfExecReadRun=enforce/)
  assert.match(denied.reason, /\[ROUTE\]/)
  assert.match(denied.reason, /读文件不计次/)
  assert.doesNotMatch(denied.reason, /运行 \/leader reset/)
  assert.match(denied.reason, /ops_bash → ops_bash → ops_bash/)

  const rows = selfEvents(h)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].kind, 'run')
  assert.equal(rows[0].denied, true)
  assert.equal(rows[0].count, 3)
  assert.equal(rows[0].threshold, 3)
  assert.equal(rows[0].session, 'root-1')
  assert.deepEqual(rows[0].tools, ['ops_bash', 'ops_bash', 'ops_bash'])

  // 重试仍拒（窗口里只有 2 次放行，被拒不计数）
  assert.equal((await g(bashExec('npm run build'), allowNext)).kind, 'deny')
  assert.equal(h.runtime.stats().deniedCount, 2)
  assert.equal(h.runtime.selfExecStats('root-1').runInWindow, 2)
})

test('audit：窗口内第 3 次 run 记 run 事件，同一窗口只记首条', async (t) => {
  const h = harness(t, { selfExecReadRun: 'audit' })
  const g = gate(h)

  await g(readExec('a.js'), allowNext)
  await g(bashExec('npm test'), allowNext)
  await g(bashExec('npm run lint'), allowNext)
  assert.equal(selfEvents(h).length, 0)
  await g(bashExec('npm run build'), allowNext)

  const rows = selfEvents(h)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].kind, 'run')
  assert.equal(rows[0].denied, false)
  assert.equal(rows[0].count, 3)
  assert.equal(rows[0].threshold, 3)
  assert.deepEqual(rows[0].tools, ['ops_bash', 'ops_bash', 'ops_bash'])
  assert.equal(rows[0].session, 'root-1')

  // 第 4 次仍在同一窗口里，不重复记
  await g(readExec('d.js'), allowNext)
  await g(bashExec('npm run docs'), allowNext)
  assert.equal(selfEvents(h).length, 1)
})

test('其它工具/读调用不清零 run 窗口（v2.1：只有窗口过期才自愈）', async (t) => {
  const h = harness(t, { selfExecReadRun: 'audit' })
  const g = gate(h)

  await g(bashExec('npm test'), allowNext)
  await g(readExec('a.js'), allowNext)
  await g(rootExec('todo_write', { todos: [] }), allowNext)
  await g(bashExec('npm run lint'), allowNext)
  await g(readExec('b.js'), allowNext)
  assert.equal(selfEvents(h).length, 0)

  await g(bashExec('npm run build'), allowNext)
  const rows = selfEvents(h)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].kind, 'run')
  assert.deepEqual(rows[0].tools, ['ops_bash', 'ops_bash', 'ops_bash'])
})

test('①空转 [ROUTE] 派活不豁免：派活本身不计数，后续第 3 条 run 仍拒', async (t) => {
  const h = harness(t, { selfExecCheck: 'enforce', routeGate: 'enforce' })
  const g = gate(h)

  // 先打满两条 run
  assert.deepEqual(await g(bashExec('npm test'), allowNext), { kind: 'allow' })
  assert.deepEqual(await g(bashExec('npm run lint'), allowNext), { kind: 'allow' })

  // 派活调用本身不进 run 窗口、不被拦，只记派活次数
  const prompt = '[ROUTE] 形态=subagent｜理由=自执行测试｜写入范围=src/｜验收=npm test'
  assert.deepEqual(await g(rootExec('subagent', { prompt }), allowNext), { kind: 'allow' })
  assert.equal(h.runtime.selfExecStats('root-1').dispatched > 0, true)
  assert.equal(h.runtime.selfExecStats('root-1').runInWindow, 2)

  // 没有宿主的 subagent/start → 不豁免：第 3 条 run 仍拒
  const denied = await g(bashExec('npm run build'), allowNext)
  assert.equal(denied.kind, 'deny')
  assert.match(denied.reason, /run 动作/)

  // 拒绝后仍可派活（无死锁，派活不被计数/拦截）；换 scope 避免切片冲突干扰断言
  const prompt2 = '[ROUTE] 形态=subagent｜理由=自执行测试｜写入范围=test/｜验收=npm test'
  assert.deepEqual(await g(rootExec('subagent', { prompt: prompt2 }), allowNext), { kind: 'allow' })
  assert.equal(h.runtime.stats().deniedCount, 1)
})

test('②真 subagent/start 后放行；活跃期间不计数（写/跑都不拦）', async (t) => {
  const h = harness(t, { selfExecCheck: 'enforce', selfExecReadRun: 'enforce' })
  const onStart = h.handlers.get('subagent/start')
  const onEnd = h.handlers.get('subagent/end')
  assert.equal(typeof onStart, 'function')
  assert.equal(typeof onEnd, 'function')

  const g = gate(h)
  for (const exec of [bashExec('npm test'), bashExec('npm run lint')]) {
    assert.deepEqual(await g(exec, allowNext), { kind: 'allow' })
  }

  onStart({ runId: 'run-1', id: 'child-1', parentSessionId: 'root-1' })
  assert.equal(h.runtime.selfExecStats('root-1').exempt, true)
  assert.equal(h.runtime.selfExecStats('root-1').activeChildren, 1)

  // 子代理活跃期间：run/写都不计数、不拦
  for (const exec of [
    bashExec('npm run a'), bashExec('npm run b'), bashExec('npm run c'),
    writeExec('src/a.js'), writeExec('src/b.js'),
  ]) {
    assert.deepEqual(await g(exec, allowNext), { kind: 'allow' })
  }
  assert.equal(selfEvents(h).length, 0)
  assert.equal(h.runtime.selfExecStats('root-1').runInWindow, 2)
})

test('off：不拦截也不记账', async (t) => {
  const h = harness(t, { selfExecCheck: 'off', selfExecReadRun: 'off' })
  const g = gate(h)
  for (const exec of [writeExec('src/a.js'), writeExec('src/b.js'), readExec('c.js'), readExec('d.js'), readExec('e.js')]) {
    assert.deepEqual(await g(exec, allowNext), { kind: 'allow' })
  }
  assert.equal(selfEvents(h).length, 0)
})

test('合同关闭（出厂默认 OFF）：self-exec 不拦、不记 denied 审计', async (t) => {
  tempHome(t)
  const runtime = createLeaderRuntime({ config: {} })
  t.after(() => runtime.dispose())
  assert.equal(runtime.config.enabled, false, '出厂默认必须是 OFF')

  const allow = async () => ({ kind: 'allow' })
  assert.deepEqual(await runtime.preExecute(writeExec('src/a.js'), allow), { kind: 'allow' })
  assert.deepEqual(await runtime.preExecute(writeExec('src/b.js'), allow), { kind: 'allow' },
    'OFF 时第 2 个不同路径的写也不拦')
  assert.equal(runtime.stats().deniedCount, 0, 'OFF 不记 denied')
  assert.equal(runtime.stats().deniesByGate['self-execution'], 0)
  assert.equal(runtime.readAudit().filter((row) => row.event === 'self-execution').length, 0,
    'OFF 不记 self-execution 审计')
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

test('GET /dsh-leader/api/state 暴露 selfExecCheck / selfExecReadRun / 窗口配置', async (t) => {
  const h = harness(t)
  assert.equal(h.routes.length, 1)
  const route = h.routes[0]

  const first = makeResponse()
  await route.handler(makeRequest({ url: '/dsh-leader/api/state' }), first)
  assert.equal(first.statusCode, 200)
  assert.equal(JSON.parse(first.body).selfExecCheck, 'enforce')
  assert.equal(JSON.parse(first.body).selfExecReadRun, 'enforce')
  assert.equal(JSON.parse(first.body).selfExecRunThreshold, 3)
  assert.equal(JSON.parse(first.body).selfExecRunWindowMinutes, 10)

  h.runtime.patchConfig({
    selfExecCheck: 'off',
    selfExecReadRun: 'audit',
    selfExecRunThreshold: 5,
    selfExecRunWindowMinutes: 2.5,
  })
  const second = makeResponse()
  await route.handler(makeRequest({ url: '/dsh-leader/api/state' }), second)
  assert.equal(JSON.parse(second.body).selfExecCheck, 'off')
  assert.equal(JSON.parse(second.body).selfExecReadRun, 'audit')
  assert.equal(JSON.parse(second.body).selfExecRunThreshold, 5)
  assert.equal(JSON.parse(second.body).selfExecRunWindowMinutes, 2.5)
})

test('classifyMutation：fs 的点号 / 方括号 / promises 写方法都命中（F2）', () => {
  const code = (body) => classifyMutation('run_code', { code: body })
  for (const [name, body] of [
    ['fs.writeFile', "fs.writeFile('a.js', 'x')"],
    ['fs[writeFile]', "fs['writeFile']('a.js', 'x')"],
    ['fs["writeFile"]', 'fs["writeFile"]("a.js", "x")'],
    ['fs.promises.writeFile', "fs.promises.writeFile('a.js', 'x')"],
    ['fs.promises.rm', "fs.promises.rm('a.js')"],
    ['fs.rm', "fs.rm('a.js')"],
    ['fs.cp', "fs.cp('a', 'b')"],
    ['fs.unlink', "fs.unlink('a.js')"],
    ['fs.mkdir', "fs.mkdir('out')"],
    ['fs.rename', "fs.rename('a', 'b')"],
    ['fs.copyFile', "fs.copyFile('a', 'b')"],
    ['fs.truncate', "fs.truncate('a')"],
    ['fs.createWriteStream', "fs.createWriteStream('a')"],
    ['fs.appendFile', "fs.appendFile('a', 'x')"],
    ['fs.symlink', "fs.symlink('a', 'b')"],
    ['fs.chmod', "fs.chmod('a', 0o644)"],
  ]) {
    const result = code(body)
    assert.equal(result?.mutating, true, name)
    assert.equal(result.reason, 'code-write', name)
  }

  // 动态方法名（方括号里是变量）按变更类调用处理，路径从第一个实参取
  const dynamic = code("const m = 'write' + 'File'; fs[m]('a.js', 'x')")
  assert.equal(dynamic.mutating, true)
  assert.deepEqual(dynamic.paths, ['a.js'])

  // 只读方法不误报
  assert.equal(code("fs.readFileSync('a.js')"), null)
  assert.equal(code("fs['readFile']('a.js')"), null)
  assert.equal(code("fs.promises.readFile('a.js')"), null)

  // 低层 open 只有带写模式才算（读模式不判）
  assert.equal(code("fs.open('a.txt', 'w')").mutating, true)
  assert.equal(code("fs.open('a.txt', 'r')"), null)
})

test('classifyMutation：shell 包装器先解包载荷再跑同一套分析（F2）', () => {
  const shell = (command) => classifyMutation('ops_bash', { command })

  const pwsh = shell('pwsh -Command "Set-Content -Path a.txt -Value x"')
  assert.equal(pwsh.mutating, true)
  assert.deepEqual(pwsh.paths, ['a.txt'])

  assert.deepEqual(shell("bash -c 'echo x > f'").paths, ['f'])
  assert.deepEqual(shell('cmd /c "echo x > f"').paths, ['f'])
  assert.deepEqual(shell("sh -c 'rm -rf x'").paths, ['x'])
  assert.deepEqual(shell("bash -lc 'rm x'").paths, ['x'])
  assert.deepEqual(shell('sudo rm -rf /tmp/x').paths, ['/tmp/x'])
  assert.deepEqual(shell('env FOO=1 rm x').paths, ['x'])
  assert.deepEqual(shell('xargs rm x').paths, ['x'])

  const nodePayload = "require('fs').writeFileSync('x', 'y')"
  assert.deepEqual(shell('node -e "' + nodePayload + '"').paths, ['x'])
  const pyPayload = "open('x', 'w').write('1')"
  assert.deepEqual(shell('python -c "' + pyPayload + '"').paths, ['x'])

  // git 全局选项 -C 之后才取子命令；路径解析不出按未知路径计
  const git = shell('git -C /g/repo checkout -- f')
  assert.equal(git.mutating, true)
  assert.deepEqual(git.paths, [])

  // PowerShell Copy/Move 取目的地，不取源
  assert.deepEqual(shell('Copy-Item a.txt b.txt').paths, ['b.txt'])
  assert.deepEqual(shell('Copy-Item -Path a.txt -Destination b.txt').paths, ['b.txt'])

  // 包装器里的载荷是只读命令时不误报
  assert.equal(shell("bash -c 'npm test'"), null)
  assert.equal(shell('node -e "console.log(1)"'), null)
  assert.equal(shell('pwsh -Command "Get-ChildItem"'), null)
})

test('classifyMutation：Windows 原生写命令与 cmd 内建命令命中（F1）', () => {
  const pwsh = (command) => classifyMutation('pwsh', { command })

  // pwsh / Windows 别名：del→Remove-Item、copy→Copy-Item、move→Move-Item、ren→Rename-Item、md→New-Item
  for (const [name, command, expected] of [
    ['del', 'del notes/a.txt', ['notes/a.txt']],
    ['erase', 'erase notes/b.txt', ['notes/b.txt']],
    ['copy', 'copy notes/a.txt notes/c.txt', ['notes/c.txt']],
    ['move', 'move notes/a.txt notes/d.txt', ['notes/d.txt']],
    ['ren', 'ren notes/a.txt notes/e.txt', ['notes/e.txt']],
    ['rename', 'rename notes/a.txt notes/f.txt', ['notes/f.txt']],
    ['md', 'md notes/out', ['notes/out']],
    ['rd', 'rd notes/old', ['notes/old']],
    ['rmdir', 'rmdir notes/old2', ['notes/old2']],
    ['del -Path', 'del -Path notes/g.txt', ['notes/g.txt']],
    ['copy -Destination', 'copy -Path notes/a.txt -Destination notes/h.txt', ['notes/h.txt']],
    ['ren -NewName', 'ren -Path notes/a.txt -NewName notes/i.txt', ['notes/i.txt']],
    ['del 开关', 'del /q /f notes/j.txt', ['notes/j.txt']],
    ['多目标 del', 'del notes/k.txt notes/l.txt', ['notes/k.txt', 'notes/l.txt']],
    ['cmd /c del', 'cmd /c del notes/m.txt', ['notes/m.txt']],
    ['cmd /c copy', 'cmd /c copy notes/a.txt notes/n.txt', ['notes/n.txt']],
    ['cmd /c move', 'cmd /c move notes/a.txt notes/o.txt', ['notes/o.txt']],
    ['cmd /c ren', 'cmd /c ren notes/a.txt notes/p.txt', ['notes/p.txt']],
    ['cmd /c md', 'cmd /c md notes/new', ['notes/new']],
    ['cmd /c rd', 'cmd /c rd notes/stale', ['notes/stale']],
    ['cmd /c type >', 'cmd /c type notes/a.txt > notes/report.txt', ['notes/report.txt']],
    ['cmd /c echo >', 'cmd /c echo hi > notes/note.txt', ['notes/note.txt']],
    ['带空格路径', 'cmd /c del "notes/r s.txt"', ['notes/r s.txt']],
  ]) {
    const result = pwsh(command)
    assert.equal(result?.mutating, true, name)
    assert.deepEqual(result.paths, expected, name)
  }

  // 全名 cmdlet 与旧口径一致：别名映射不能误伤已有规则
  assert.deepEqual(pwsh('Remove-Item notes/a.txt').paths, ['notes/a.txt'])
  assert.deepEqual(pwsh('Set-Content -Path notes/a.txt -Value x').paths, ['notes/a.txt'])
  assert.deepEqual(pwsh('Copy-Item -Path notes/a.txt -Destination notes/b.txt').paths, ['notes/b.txt'])

  // 只读命令不误报：Get-Content / dir / type / Get-ChildItem / echo
  for (const command of ['Get-Content notes/a.txt', 'dir', 'type notes/a.txt', 'Get-ChildItem', 'echo hi']) {
    assert.equal(pwsh(command), null, command)
  }
  assert.equal(pwsh('cmd /c type notes/a.txt'), null)
  assert.equal(pwsh('cmd /c dir'), null)
})

test('classifyMutation：fs 方括号成员名的字符串拼接先折叠（F3）', () => {
  const code = (body) => classifyMutation('run_code', { code: body })

  for (const [name, body, expected] of [
    ['write+File', "fs['write' + 'File']('a.txt', 'x')", ['a.txt']],
    ['无空格拼接', "fs['write'+'FileSync']('a.txt', 'x')", ['a.txt']],
    ['三段拼接', "fs['wr' + 'ite' + 'FileSync']('a.txt', 'x')", ['a.txt']],
    ['双引号拼接', 'fs["append" + "File"]("logs/a.log", "x")', ['logs/a.log']],
    ['rm+Sync', "fs['rm' + 'Sync']('a.txt')", ['a.txt']],
    ['promises 拼接', "fs.promises['write' + 'File']('a.txt', 'x')", ['a.txt']],
  ]) {
    const result = code(body)
    assert.equal(result?.mutating, true, name)
    assert.deepEqual(result.paths, expected, name)
  }

  // 折叠后是只读方法仍然豁免
  assert.equal(code("fs['read' + 'File']('a.txt')"), null)
  assert.equal(code("fs['stat' + 'Sync']('a.txt')"), null)

  // 拼接里有变量时方法名不可读 → 按未知成员计，不猜方法名（路径仍取第一个实参）
  const dynamic = code("fs['write' + suffix]('a.txt', 'x')")
  assert.equal(dynamic.mutating, true)
  assert.deepEqual(dynamic.paths, ['a.txt'])

  // 纯静态成员名与动态成员名的旧口径不变
  assert.deepEqual(code("fs['writeFile']('a.txt', 'x')").paths, ['a.txt'])
  assert.equal(code("fs[name]('a.txt', 'x')").mutating, true)
})

test('audit：pwsh del / cmd copy 计入变更路径（F1 端到端）', async (t) => {
  const h = harness(t, { selfExecCheck: 'audit' })
  const g = gate(h)

  assert.deepEqual(await g(rootExec('pwsh', { command: 'del notes/a.txt' }), allowNext), { kind: 'allow' })
  assert.equal(selfEvents(h).length, 0)
  assert.deepEqual(
    await g(rootExec('pwsh', { command: 'cmd /c copy notes/a.txt notes/b.txt' }), allowNext),
    { kind: 'allow' },
  )

  const rows = selfEvents(h)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].kind, 'mutation')
  assert.equal(rows[0].tool, 'pwsh')
  assert.equal(rows[0].distinctPaths, 2)
  assert.deepEqual([...rows[0].paths].sort(), ['notes/a.txt', 'notes/b.txt'])
})

test('classifyMutation：注释 / 字符串 / 引号段不误报（F3）', () => {
  const code = (body) => classifyMutation('run_code', { code: body })
  assert.equal(code('// fs.writeFileSync("x", "y")\nconsole.log(1)'), null)
  assert.equal(code('/* fs.writeFileSync("x") */\nconsole.log(1)'), null)
  assert.equal(code('# fs.writeFileSync("x")\nprint(1)'), null)
  assert.equal(code("const s = 'call fs.writeFileSync(1)'"), null)
  assert.equal(code('const note = "use fs.writeFileSync(path, data)"'), null)

  const shell = (command) => classifyMutation('ops_bash', { command })
  assert.equal(shell('echo "a; rm -rf x"'), null)
  assert.equal(shell("echo 'fs.writeFileSync(1)'"), null)
  // 注释里的重定向 / 写命令不算（shell 注释在整条命令上遮蔽）
  assert.equal(shell('npm test # > out.txt'), null)
  assert.equal(shell('npm test # rm -rf x'), null)
  assert.deepEqual(shell('rm -rf x # clean').paths, ['x'])
  // heredoc 正文是数据：正文里的 > 与 rm 不算写盘
  const heredoc = ["cat > notes/a.txt <<'EOF'", 'const bigger = a > 1', 'rm -rf not-a-path', 'EOF', 'echo done'].join('\n')
  assert.deepEqual(shell(heredoc).paths, ['notes/a.txt'])
  assert.equal(shell(["cat <<'EOF'", 'rm -rf x', 'EOF'].join('\n')), null)

  // write 参数只认 true / 非空字符串 / 非空数组 / 非空对象
  const probe = (value) => classifyMutation('custom_tool', { write: value })
  for (const empty of ['', 0, false, [], {}]) {
    assert.equal(probe(empty), null, JSON.stringify(empty))
  }
  for (const filled of [true, 'x', ['a'], { a: 1 }]) {
    assert.equal(probe(filled).mutating, true, JSON.stringify(filled))
  }

  // 模板字符串带插值：宁可按未知路径，也不编造假路径；纯静态模板仍取得到
  const bt = String.fromCharCode(96)
  const dynamicPath = code('fs.writeFileSync(' + bt + 'notes/' + '$' + '{name}.txt' + bt + ', x)')
  assert.equal(dynamicPath.mutating, true)
  assert.deepEqual(dynamicPath.paths, [])
  const staticPath = code('fs.writeFileSync(' + bt + 'notes/a.txt' + bt + ', x)')
  assert.deepEqual(staticPath.paths, ['notes/a.txt'])
})

test('normalizeMutationPath：Windows 折叠大小写 / 不猜 cwd / 不吞越界两点段（v2.1）', () => {
  const path = (value) => classifyMutation('write', { file_path: value }).paths[0]
  assert.equal(path('../x.js'), '../x.js')
  assert.equal(path('x.js'), 'x.js')
  assert.notEqual(path('../x.js'), path('x.js'))
  assert.equal(path('src/../../x.js'), '../x.js')

  // 绝对路径与相对路径各算一条（取不到 cwd 时不猜）
  assert.equal(path('G:/repo/src/a.js'), 'g:/repo/src/a.js')
  assert.equal(path('src/a.js'), 'src/a.js')
  assert.notEqual(path('G:/repo/src/a.js'), path('src/a.js'))

  // 跨盘符不合并；Windows 路径折叠大小写（v2.1：A.js 与 a.js 是同一个文件）
  assert.equal(path('C:/a.js'), 'c:/a.js')
  assert.equal(path('D:/a.js'), 'd:/a.js')
  assert.notEqual(path('C:/a.js'), path('D:/a.js'))
  assert.equal(path('C:/Repo/A.js'), path('C:/repo/a.js'))
  assert.equal(path('A.js'), path('a.js'))

  // UNC 保留双斜杠与不可被 .. 抵消的 server/share 根组件。
  assert.equal(path('\\\\Server\\Share\\Dir\\File.txt'), '//server/share/dir/file.txt')
  assert.equal(path('//Server/Share/Dir/../File.txt'), '//server/share/file.txt')
  assert.equal(path('\\\\Server\\Share\\..\\File.txt'), '//server/share/file.txt')
  // POSIX 根路径维持单斜杠语义；相对 POSIX 路径保留大小写。
  assert.equal(path('/tmp/work/file.txt'), '/tmp/work/file.txt')
  assert.equal(normalizeMutationPath('/tmp/Case.js', { caseFold: false }), '/tmp/Case.js')

  // 同一文件的不同写法仍然收敛
  assert.equal(path('G:\\repo\\src\\a.js'), 'g:/repo/src/a.js')
  assert.equal(path('./x.js'), 'x.js')
  assert.equal(path('src/./b/../a.js'), 'src/a.js')
})

test('enforce：../x.js 与 x.js、绝对与相对按不同路径累计（F4）', async (t) => {
  const first = harness(t, { selfExecCheck: 'enforce' })
  const firstGate = gate(first)
  assert.deepEqual(await firstGate(writeExec('../x.js'), allowNext), { kind: 'allow' })
  const denied = await firstGate(writeExec('x.js'), allowNext)
  assert.equal(denied.kind, 'deny')
  // 被拒调用不落账，但事件里的 distinctPaths 证明两条路径是分开计的
  const rows = selfEvents(first)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].distinctPaths, 2)

  const second = harness(t, { selfExecCheck: 'enforce' })
  const secondGate = gate(second)
  assert.deepEqual(await secondGate(writeExec('src/a.js'), allowNext), { kind: 'allow' })
  assert.equal((await secondGate(writeExec('G:/repo/src/a.js'), allowNext)).kind, 'deny')

  const third = harness(t, { selfExecCheck: 'audit' })
  const thirdGate = gate(third)
  assert.deepEqual(await thirdGate(writeExec('A.js'), allowNext), { kind: 'allow' })
  assert.deepEqual(await thirdGate(writeExec('a.js'), allowNext), { kind: 'allow' })
  // v2.1：Windows 路径折叠大小写，A.js 与 a.js 归一为同一条
  assert.equal(third.runtime.selfExecStats('root-1').distinctPaths, 1)
})

test('模板字符串路径：一次调用最多折算 1 条未知路径（F3）', async (t) => {
  const h = harness(t, { selfExecCheck: 'audit' })
  const g = gate(h)
  const bt = String.fromCharCode(96)
  const program = 'fs.writeFileSync(' + bt + 'out/' + '$' + '{name}.txt' + bt + ', 1); '
    + 'fs.writeFileSync(' + bt + 'out/' + '$' + '{name}.txt' + bt + ', 2)'

  assert.deepEqual(await g(rootExec('run_code', { code: program }), allowNext), { kind: 'allow' })
  assert.equal(h.runtime.selfExecStats('root-1').distinctPaths, 1)

  // 另一次调用仍按 1 条新增未知路径计（无法静态判断是不是同一文件）
  assert.deepEqual(await g(rootExec('run_code', { code: program }), allowNext), { kind: 'allow' })
  assert.equal(h.runtime.selfExecStats('root-1').distinctPaths, 2)
})

test('enforce：注释 / 字符串里的 fs 调用不累计路径（F3）', async (t) => {
  // run_code 纯读也算 run，这里只验 mutation 线，关掉 run 线避免第 3 条被误拦。
  const h = harness(t, { selfExecCheck: 'enforce', selfExecReadRun: 'off' })
  const g = gate(h)
  const benign = '// fs.writeFileSync("x", "y")\nconsole.log(1)'
  for (let i = 0; i < 3; i += 1) {
    assert.deepEqual(await g(rootExec('run_code', { code: benign }), allowNext), { kind: 'allow' })
  }
  assert.equal(h.runtime.selfExecStats('root-1').distinctPaths, 0)
  assert.equal(selfEvents(h).length, 0)
})

test('默认 selfExecReadRun=enforce：读不计数，第 3 次 run 被拒，拒绝后仍可派活', async (t) => {
  const h = harness(t)
  const g = gate(h)
  assert.equal(h.runtime.config.selfExecReadRun, 'enforce')
  assert.equal(h.runtime.config.selfExecRunThreshold, 3)
  assert.equal(h.runtime.config.selfExecRunWindowMinutes, 10)

  // 连读 5 次不占 run 额度
  for (const name of ['a.js', 'b.js', 'c.js', 'd.js', 'e.js']) {
    assert.deepEqual(await g(readExec(name), allowNext), { kind: 'allow' })
  }
  assert.deepEqual(await g(bashExec('npm test'), allowNext), { kind: 'allow' })
  assert.deepEqual(await g(bashExec('npm run lint'), allowNext), { kind: 'allow' })
  const denied = await g(bashExec('npm run build'), allowNext)
  assert.equal(denied.kind, 'deny')
  assert.match(denied.reason, /10 分钟窗口内自己跑 ≥3 个 run 动作/)
  assert.match(denied.reason, /读文件不计次/)
  assert.equal(h.runtime.stats().deniedCount, 1)

  // 拒绝后仍可派活；但空转派活不解除门禁（豁免只认 subagent/start）
  const prompt = '[ROUTE] 形态=subagent｜理由=自执行测试｜写入范围=src/｜验收=npm test'
  assert.deepEqual(await g(rootExec('subagent', { prompt }), allowNext), { kind: 'allow' })
  assert.equal((await g(bashExec('npm run build'), allowNext)).kind, 'deny')
  assert.equal(h.runtime.stats().deniedCount, 2)
})

/* ------------------------------------------------------------------ *
 * v2.1：分类互斥 / 滑动窗口 / 真实派活豁免 / 多路径收集
 * ------------------------------------------------------------------ */

const terminalSendExec = (text, id = 'root-1') => rootExec('terminal_send', {
  sessionId: 'term-1',
  text,
  submit: true,
}, id)

test('分类互斥：一次调用只属于 read / run / mutation / dispatch / other 之一', () => {
  assert.equal(classifySelfExec('read', { file_path: 'a.js' }).classification, 'read')
  assert.equal(classifySelfExec('ops_read_files', { files: [{ path: 'a.js' }] }).classification, 'read')
  assert.equal(classifySelfExec('subagent', { prompt: 'x' }).classification, 'dispatch')
  assert.equal(classifySelfExec('subagent_fork', { prompt: 'x' }).classification, 'dispatch')
  assert.equal(classifySelfExec('ops_bash', { command: 'echo hi > a.txt' }).classification, 'mutation')
  assert.equal(classifySelfExec('ops_bash', { command: 'npm test' }).classification, 'run')
  assert.equal(classifySelfExec('ops_bash', { command: 'cat f' }).classification, 'run')
  assert.equal(classifySelfExec('terminal_send', { text: 'rm x' }).classification, 'run')
  assert.equal(classifySelfExec('run_code', { code: 'fs.writeFileSync("a", 1)' }).classification, 'mutation')
  assert.equal(classifySelfExec('run_code', { code: '1 + 1' }).classification, 'run')
  assert.equal(classifySelfExec('todo_write', { todos: [] }).classification, 'other')
})

test('④apply_patch / multi_edit：edits[]、hunks 与补丁正文的文件头都收', async (t) => {
  const patch = [
    '*** Begin Patch',
    '*** Update File: src/a.js',
    '@@ -1 +1 @@',
    '-a',
    '+b',
    '*** Update File: src/b.js',
    '*** Add File: src/C.js',
    '*** End Patch',
  ].join('\n')
  assert.deepEqual(classifyMutation('apply_patch', { input: patch }).paths, [
    'src/a.js', 'src/b.js', 'src/c.js',
  ])

  // git 风格补丁：成对的 ---/+++ 才认，单独出现的 +++ 可能是正文新增行
  const diff = '--- a/src/a.js\n+++ b/src/a.js\n@@ -1 +1 @@\n-x\n+y\n--- a/src/b.js\n+++ b/src/b.js\n'
  assert.deepEqual(collectPatchTextPaths(diff), ['src/a.js', 'src/b.js'])
  assert.deepEqual(collectPatchTextPaths('+ +++ not-a-header\n'), [])

  // multi_edit.edits[]
  const edits = classifyMutation('multi_edit', {
    edits: [{ file_path: 'src/a.js' }, { file_path: 'src/b.js' }, { file_path: 'src/c.js' }],
  })
  assert.deepEqual(edits.paths, ['src/a.js', 'src/b.js', 'src/c.js'])

  // enforce：3 条路径一次调用即触线（≥2），拒绝且不落账
  const h = harness(t, { selfExecCheck: 'enforce', selfExecReadRun: 'off' })
  const denied = await gate(h)(rootExec('apply_patch', { input: patch }), allowNext)
  assert.equal(denied.kind, 'deny')
  const rows = selfEvents(h)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].kind, 'mutation')
  assert.equal(rows[0].distinctPaths, 3)
  assert.deepEqual(rows[0].paths, ['src/a.js', 'src/b.js', 'src/c.js'])
  assert.equal(h.runtime.selfExecStats('root-1').distinctPaths, 0)
})

test('⑤同一调用 mutation 与 run 互斥：写盘命令不占 run 窗口', async (t) => {
  const h = harness(t, { selfExecCheck: 'enforce', selfExecReadRun: 'enforce' })
  const g = gate(h)

  assert.deepEqual(await g(bashExec('echo hi > notes/a.txt'), allowNext), { kind: 'allow' })
  assert.equal(h.runtime.selfExecStats('root-1').distinctPaths, 1)
  assert.equal(h.runtime.selfExecStats('root-1').runInWindow, 0)

  assert.deepEqual(await g(bashExec('npm test'), allowNext), { kind: 'allow' })
  assert.deepEqual(await g(bashExec('npm run lint'), allowNext), { kind: 'allow' })
  assert.equal(h.runtime.selfExecStats('root-1').runInWindow, 2)
  // 窗口里只有 2 次 run → 第 3 条才拒；写盘那次没有偷占额度
  assert.equal((await g(bashExec('npm run build'), allowNext)).kind, 'deny')
  assert.equal(h.runtime.selfExecStats('root-1').runInWindow, 2)
  assert.equal(h.runtime.selfExecStats('root-1').distinctPaths, 1)
})

test('⑥terminal_send 计 1 次 run，第 3 次拒', async (t) => {
  const h = harness(t, { selfExecCheck: 'off', selfExecReadRun: 'enforce' })
  const g = gate(h)

  assert.deepEqual(await g(terminalSendExec('npm test'), allowNext), { kind: 'allow' })
  assert.deepEqual(await g(terminalSendExec('npm run lint'), allowNext), { kind: 'allow' })
  const denied = await g(terminalSendExec('npm run build'), allowNext)
  assert.equal(denied.kind, 'deny')
  const rows = selfEvents(h)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].kind, 'run')
  assert.deepEqual(rows[0].tools, ['terminal_send', 'terminal_send', 'terminal_send'])
})

test('⑦无命令白名单：git status 也计数，第 3 次 npm test 照样被拒', async (t) => {
  const h = harness(t, { selfExecCheck: 'off', selfExecReadRun: 'enforce' })
  const g = gate(h)

  // 看起来「只读」的 git status 也占额度
  assert.deepEqual(await g(bashExec('git status'), allowNext), { kind: 'allow' })
  assert.deepEqual(await g(bashExec('npm test'), allowNext), { kind: 'allow' })
  assert.equal(h.runtime.selfExecStats('root-1').runInWindow, 2)

  const denied = await g(bashExec('npm test'), allowNext)
  assert.equal(denied.kind, 'deny')
  assert.match(denied.reason, /10 分钟窗口内自己跑 ≥3 个 run 动作/)
  assert.equal(h.runtime.selfExecStats('root-1').runInWindow, 2)
})

test('⑧被拒的 run 不计数：重试仍拒，窗口计数停在阈值-1', async (t) => {
  const h = harness(t, { selfExecCheck: 'off', selfExecReadRun: 'enforce' })
  const g = gate(h)

  await g(bashExec('npm test'), allowNext)
  await g(bashExec('npm run lint'), allowNext)
  for (let i = 0; i < 3; i += 1) {
    assert.equal((await g(bashExec('npm run build'), allowNext)).kind, 'deny')
  }
  assert.equal(h.runtime.selfExecStats('root-1').runInWindow, 2)
  assert.equal(h.runtime.stats().deniedCount, 3)
  assert.equal(selfEvents(h).length, 3)

  // 读调用依然免费放行，不占额度也不清零
  assert.deepEqual(await g(readExec('a.js'), allowNext), { kind: 'allow' })
  assert.equal(h.runtime.selfExecStats('root-1').runInWindow, 2)
})

test('③窗口过期自愈：10 分钟后重新计数', async (t) => {
  const { runtime, clock, gate: g } = clockRuntime(t, {
    selfExecCheck: 'off',
    selfExecReadRun: 'enforce',
  })

  await g(bashExec('npm test'))
  await g(bashExec('npm run lint'))
  assert.equal((await g(bashExec('npm run build'))).kind, 'deny')
  assert.equal(runtime.selfExecStats('root-1').runInWindow, 2)

  // 窗口未过期：仍拒，且拒绝不推进计数
  clock.advance(9)
  assert.equal((await g(bashExec('npm run e2e'))).kind, 'deny')
  assert.equal(runtime.selfExecStats('root-1').runInWindow, 2)

  // 10 分钟边界过后：窗口清空，恢复计数
  clock.advance(1)
  assert.equal(runtime.selfExecStats('root-1').runInWindow, 0)
  assert.deepEqual(await g(bashExec('npm run e2e')), { kind: 'allow' })
  assert.deepEqual(await g(bashExec('npm run docs')), { kind: 'allow' })
  assert.equal((await g(bashExec('npm run build'))).kind, 'deny')
})

test('②豁免宽限：start 活跃期放行，end 后 10 分钟内仍放行，超过后恢复计数', async (t) => {
  const { runtime, clock, gate: g } = clockRuntime(t, {
    selfExecCheck: 'enforce',
    selfExecReadRun: 'enforce',
  })

  await g(bashExec('npm test'))
  await g(bashExec('npm run lint'))
  assert.equal(runtime.selfExecStats('root-1').runInWindow, 2)

  runtime.onSubagentStart({ runId: 'run-1', id: 'child-1', parentSessionId: 'root-1' })
  assert.equal(runtime.selfExecStats('root-1').exempt, true)
  clock.advance(9)
  for (const command of ['npm run a', 'npm run b', 'npm run c']) {
    assert.deepEqual(await g(bashExec(command)), { kind: 'allow' })
  }
  // 活跃期间不计数：窗口仍是 start 前的 2 次（此刻仍在 10 分钟窗内）
  assert.equal(runtime.selfExecStats('root-1').runInWindow, 2)

  runtime.onSubagentEnd({ runId: 'run-1', id: 'child-1', stopReason: 'completed' })
  assert.equal(runtime.selfExecStats('root-1').activeChildren, 0)
  clock.advance(9)
  assert.equal(runtime.selfExecStats('root-1').exempt, true)
  assert.deepEqual(await g(bashExec('npm run d')), { kind: 'allow' })

  // t0+20：宽限到期，且 t0 的两次 hit 已出窗 → 从 0 重新累计
  clock.advance(2)
  assert.equal(runtime.selfExecStats('root-1').exempt, false)
  assert.equal(runtime.selfExecStats('root-1').runInWindow, 0)
  assert.deepEqual(await g(bashExec('npm run e')), { kind: 'allow' })
  assert.deepEqual(await g(bashExec('npm run f')), { kind: 'allow' })
  assert.equal((await g(bashExec('npm run h'))).kind, 'deny')
})

test('②末：没有对应 start 的 end 不产生宽限（只有真实派活才算）', async (t) => {
  const { runtime, clock, gate: g } = clockRuntime(t, {
    selfExecCheck: 'off',
    selfExecReadRun: 'enforce',
  })
  await g(bashExec('npm test'))
  await g(bashExec('npm run lint'))

  runtime.onSubagentEnd({ runId: 'ghost-run', id: 'ghost-child', stopReason: 'completed' })
  assert.equal(runtime.selfExecStats('root-1').exempt, false)
  assert.equal(runtime.selfExecStats('root-1').graceUntil, 0)
  clock.advance(1)
  assert.equal((await g(bashExec('npm run build'))).kind, 'deny')
})

/* ------------------------------------------------------------------ *
 * v2.2：派活类 run_code 视为 dispatch（不计数、不占窗口、不授予豁免）
 * ------------------------------------------------------------------ */

/** 载荷含派活调用的 run_code：真实调用形态是 tools.<name>({...})。 */
const dispatchCode = (tool = 'subagent', body = '') =>
  'const r = await tools.' + tool + '({ prompt: "[ROUTE] 形态=subagent｜理由=测试｜写入范围=无｜验收=npm test" })\n'
  + body
  + '\nreturn r'

test('v2.2 分类：run_code 载荷含派活调用 → dispatch；写盘仍按 mutation 优先', () => {
  // 三种派活工具 + agent_teams_* 都算
  assert.equal(classifySelfExec('run_code', { code: dispatchCode('subagent') }).classification, 'dispatch')
  assert.equal(classifySelfExec('run_code', { code: dispatchCode('subagent_fork') }).classification, 'dispatch')
  assert.equal(classifySelfExec('run_code', { code: dispatchCode('subagent_omp') }).classification, 'dispatch')
  assert.equal(
    classifySelfExec('run_code', { code: 'await tools.agent_teams_create({ name: "t" })' }).classification,
    'dispatch',
  )
  // legacy 团队派活名 spawn_teammate（0.2.1-rc.2 起官方移除）仍按派活归类
  assert.equal(
    classifySelfExec('run_code', { code: 'await tools.spawn_teammate({ name: "w" })' }).classification,
    'dispatch',
  )
  assert.equal(classifySelfExec('code', { script: dispatchCode('subagent') }).classification, 'dispatch')
  assert.equal(
    classifySelfExec('python', { code: 'await tools.subagent({ prompt: "x" })' }).classification,
    'dispatch',
  )

  // 方括号字面成员名同样认：tools['subagent'] / tools?.['ralph']
  assert.equal(
    classifySelfExec('run_code', { code: "await tools['subagent']({ prompt: 'x' })" }).classification,
    'dispatch',
  )
  assert.equal(
    classifySelfExec('run_code', { code: "await tools?.['ralph']({ objective: 'o' })" }).classification,
    'dispatch',
  )

  // 只有实际属性调用（含可选调用）才按派活豁免；取值/赋值引用仍是普通 run。
  for (const code of [
    'const unused = tools.subagent; console.log(1)',
    'const unused = tools[\"subagent\"]; console.log(1)',
    'tools.subagent = handler; console.log(1)',
  ]) {
    assert.equal(classifySelfExec('run_code', { code }).classification, 'run', code)
  }
  for (const code of [
    'tools.subagent()',
    'tools[\"subagent\"]()',
    'tools?.subagent()',
    'tools?.[\"subagent\"]()',
    'tools.subagent?.()',
    'tools[\"subagent\"]?.()',
  ]) {
    assert.equal(classifySelfExec('run_code', { code }).classification, 'dispatch', code)
  }

  // 普通 run_code、字符串里提到名字、注释里的调用 → 仍是 run
  assert.equal(classifySelfExec('run_code', { code: 'console.log(1)' }).classification, 'run')
  assert.equal(
    classifySelfExec('run_code', { code: 'const s = "tools.subagent({})"' }).classification,
    'run',
  )
  assert.equal(
    classifySelfExec('run_code', { code: '// tools.subagent({})\nconsole.log(1)' }).classification,
    'run',
  )

  // 载荷同时写盘：mutation 优先（不因派活字样降级为 dispatch）
  const both = classifySelfExec('run_code', {
    code: 'fs.writeFileSync("src/a.js", "1")\nawait tools.subagent({ prompt: "x" })',
  })
  assert.equal(both.classification, 'mutation')
  assert.deepEqual(both.mutation.paths, ['src/a.js'])
  // 顺序无关：派活写在前面、写盘在后面，仍按 mutation（写盘优先）
  const bothReversed = classifySelfExec('run_code', {
    code: 'await tools.subagent({ prompt: "x" })\nfs.writeFileSync("src/b.js", "1")',
  })
  assert.equal(bothReversed.classification, 'mutation')
  assert.deepEqual(bothReversed.mutation.paths, ['src/b.js'])
})

test('v2.2 复现修复：窗口已 2 次 run 时 run_code 派活放行且不占窗口', async (t) => {
  const h = harness(t, { selfExecCheck: 'off', selfExecReadRun: 'enforce' })
  const g = gate(h)
  await g(bashExec('npm test'), allowNext)
  await g(bashExec('npm run lint'), allowNext)
  assert.equal(h.runtime.selfExecStats('root-1').runInWindow, 2)

  // 修复前：run_code 被当成第 3 次 run → deny（死锁：窗口满了就无法派活）
  assert.deepEqual(
    await g(rootExec('run_code', { code: dispatchCode('subagent') }), allowNext),
    { kind: 'allow' },
  )
  assert.equal(h.runtime.selfExecStats('root-1').runInWindow, 2)

  // 连续派活同样不占窗口
  assert.deepEqual(
    await g(rootExec('run_code', { code: dispatchCode('subagent_fork') }), allowNext),
    { kind: 'allow' },
  )
  assert.deepEqual(
    await g(rootExec('run_code', { code: dispatchCode('subagent_omp') }), allowNext),
    { kind: 'allow' },
  )
  assert.deepEqual(
    await g(rootExec('run_code', { code: 'await tools.agent_teams_create({ name: "t" })' }), allowNext),
    { kind: 'allow' },
  )
  assert.equal(h.runtime.selfExecStats('root-1').runInWindow, 2)

  // 但普通 run 仍按窗口：第 3 次照样拒
  assert.equal((await g(bashExec('npm run build'), allowNext)).kind, 'deny')
  assert.equal(h.runtime.selfExecStats('root-1').runInWindow, 2)
})

test('v2.2 纯 run_code 仍计数：窗口 2 次后第 3 次 run_code 被拒', async (t) => {
  const h = harness(t, { selfExecCheck: 'off', selfExecReadRun: 'enforce' })
  const g = gate(h)
  assert.deepEqual(await g(bashExec('npm test'), allowNext), { kind: 'allow' })
  assert.deepEqual(await g(bashExec('npm run lint'), allowNext), { kind: 'allow' })

  const denied = await g(rootExec('run_code', { code: 'console.log(1)' }), allowNext)
  assert.equal(denied.kind, 'deny')
  assert.match(denied.reason, /10 分钟窗口内自己跑 ≥3 个 run 动作/)
  assert.equal(h.runtime.selfExecStats('root-1').runInWindow, 2)
})

test('v2.2 派活 + 写盘：按 mutation 判，不占 run 窗口', async (t) => {
  const h = harness(t, { selfExecCheck: 'enforce', selfExecReadRun: 'enforce' })
  const g = gate(h)

  const first = await g(rootExec('run_code', {
    code: 'await fs.writeFile("src/a.js", "1")\nawait tools.subagent({ prompt: "x" })',
  }), allowNext)
  assert.deepEqual(first, { kind: 'allow' })
  assert.equal(h.runtime.selfExecStats('root-1').distinctPaths, 1)
  assert.equal(h.runtime.selfExecStats('root-1').runInWindow, 0)

  // 第 2 条路径触线：仍未降级为 dispatch，照样拒
  const second = await g(rootExec('run_code', {
    code: 'await fs.writeFile("src/b.js", "1")\nawait tools.subagent({ prompt: "x" })',
  }), allowNext)
  assert.equal(second.kind, 'deny')
  assert.equal(h.runtime.selfExecStats('root-1').distinctPaths, 1)
  assert.equal(h.runtime.selfExecStats('root-1').runInWindow, 0)
})

test('v2.2 空转派活类 run_code 不授予豁免：随后连续 run 仍被拒', async (t) => {
  const h = harness(t, { selfExecCheck: 'off', selfExecReadRun: 'enforce' })
  const g = gate(h)
  await g(bashExec('npm test'), allowNext)
  await g(bashExec('npm run lint'), allowNext)

  for (let i = 0; i < 3; i += 1) {
    assert.deepEqual(
      await g(rootExec('run_code', { code: dispatchCode('subagent') }), allowNext),
      { kind: 'allow' },
    )
  }
  // 只进 dispatched 审计计数；不置豁免位，也不占窗口
  assert.equal(h.runtime.selfExecStats('root-1').dispatched, 3)
  assert.equal(h.runtime.selfExecStats('root-1').exempt, false)
  assert.equal(h.runtime.selfExecStats('root-1').runInWindow, 2)

  // 窗口仍满 2/3 → 随后的普通 run 照样拒
  assert.equal((await g(bashExec('npm run build'), allowNext)).kind, 'deny')
})

/* ------------------------------------------------------------------ *
 * 2026-12-15 审计修复：M1 解构/别名 fs 写 · M2 正则字面量击穿 · M3 git 写子命令
 * · M19 open 模式 / writeSync / sed 多文件 · M16 进替换 · M6 派活名单
 * ------------------------------------------------------------------ */

test('M1：require/import/await import 解构引入的 fs 写方法，裸调用按变更计', () => {
  const code = (body) => classifyMutation('run_code', { code: body })
  for (const [name, body, expected] of [
    ['cjs 解构', "const { writeFileSync } = require('fs'); writeFileSync('a.txt', 'x')", ['a.txt']],
    ['node:fs 解构', "const { writeFile } = require('node:fs'); writeFile('b.txt', 'x')", ['b.txt']],
    ['fs/promises 解构', "const { writeFile } = require('fs/promises'); writeFile('c.txt', 'x')", ['c.txt']],
    ['esm import 解构', "import { writeFile } from 'node:fs/promises'\nawait writeFile('d.txt', x)", ['d.txt']],
    ['解构重命名', "const { writeFileSync: wfs } = require('fs'); wfs('e.txt', 'x')", ['e.txt']],
    ['promises 解构', "const { promises } = require('fs'); promises.writeFile('f.txt', 'x')", ['f.txt']],
    ['promises 重命名解构', "const { promises: p } = require('node:fs'); p.rm('g.txt')", ['g.txt']],
    ['await import 解构', "const { appendFile } = await import('node:fs/promises')\nappendFile('h.txt', x)", ['h.txt']],
    ['多名字解构', "const { mkdirSync, rm } = require('fs'); rm('i.txt')", ['i.txt']],
    ['let 解构', "let { writeFileSync } = require('fs'); writeFileSync('a2.txt', 'x')", ['a2.txt']],
    ['var 解构', "var { rm } = require('node:fs'); rm('a3.txt')", ['a3.txt']],
    ['import as 重命名', "import { writeFile as wf } from 'fs/promises'\nwf('a4.txt', x)", ['a4.txt']],
    ['双引号 require 解构', 'const { rm } = require("fs"); rm("a5.txt")', ['a5.txt']],
  ]) {
    const result = code(body)
    assert.equal(result?.mutating, true, name)
    assert.equal(result.reason, 'code-write', name)
    assert.deepEqual(result.paths, expected, name)
  }

  // open/openSync 解构改名后走「写模式才算」同口径
  const renamedOpen = code("const { openSync: o } = require('fs'); o('j.txt', 'w')")
  assert.equal(renamedOpen?.mutating, true)
  assert.deepEqual(renamedOpen.paths, ['j.txt'])
  assert.equal(code("const { openSync: o } = require('fs'); o('j.txt', 'r')"), null)

  // 非 fs 说明符 / 只读方法解构不误报
  assert.equal(code("const { promisify } = require('util'); promisify(fn)"), null)
  assert.equal(code("const { readFile } = require('fs'); readFile('a.txt', 'utf8')"), null)
  // 绑定语句出现在字符串里不产生假绑定
  assert.equal(code(`const s = "const { writeFileSync } = require('fs')"`), null)
  // 对象字面量赋值不是解构绑定：不产生假绑定
  assert.equal(code("const cfg = { writeFileSync: true }; fs.readFileSync('r.txt')"), null)
  // 解构但不调用：整次调用仍是非变更类
  assert.equal(code("const { writeFileSync } = require('fs'); console.log('x')"), null)
})

test('M1：const 赋值别名（方法 / promises 对象 / 模块对象）与一层透传', () => {
  const code = (body) => classifyMutation('run_code', { code: body })
  for (const [name, body, expected] of [
    ['方法别名', "const w = fs.writeFile; w('a.txt', d)", ['a.txt']],
    ['fsSync 方法别名', "const w = fsSync.writeFileSync; w('b.txt', d)", ['b.txt']],
    ['promises 方法别名', 'const w = fs.promises.writeFile; w(\'c.txt\', d)', ['c.txt']],
    ['require 链方法别名', "const w = require('fs').writeFileSync; w('d.txt', d)", ['d.txt']],
    ['promises 对象别名', 'const p = fs.promises; p.writeFile(\'e.txt\', d)', ['e.txt']],
    ['require 对象别名', "const f = require('fs'); f.writeFileSync('f.txt', d)", ['f.txt']],
    ['await import 对象别名', "const fsp = await import('node:fs/promises')\nfsp.writeFile('g.txt', d)", ['g.txt']],
    ['import 默认别名', "import fsp from 'node:fs/promises'\nawait fsp.writeFile('h.txt', d)", ['h.txt']],
    ['import * as 别名', "import * as fsp from 'fs/promises'\nawait fsp.writeFile('i.txt', d)", ['i.txt']],
    ['import 默认+命名', "import fs, { writeFile } from 'node:fs'\nfs.writeFileSync('j.txt', d)", ['j.txt']],
    ['对象别名再绑定方法', 'const w = fs.writeFile; const w2 = w; w2(\'k.txt\', d)', ['k.txt']],
  ]) {
    const result = code(body)
    assert.equal(result?.mutating, true, name)
    assert.deepEqual(result.paths, expected, name)
  }

  // 只读成员不因别名误报；绑定不改变 readFileSync 的旧口径
  assert.equal(code("const p = fs.promises; p.readFile('a.txt', 'utf8')"), null)
  assert.equal(code("const r = require('fs').readdirSync; r('dir')"), null)
  // open/openSync 简单别名与点号形式同口径：写模式才算，纯读模式不算
  const aliasOpen = code("const o = fs.open; o('l.txt', 'w')")
  assert.equal(aliasOpen?.mutating, true)
  assert.deepEqual(aliasOpen.paths, ['l.txt'])
  assert.equal(code("const o = fs.open; o('l.txt', 'r')"), null)
  // 别名绑定后重赋值的残余风险按设计文档 §9 留档（不追运行期重赋值）
})

test('M1 端到端：解构引入的 fs 写按路径累计，enforce 下第二路径被拒', async (t) => {
  const h = harness(t, { selfExecCheck: 'enforce', selfExecReadRun: 'off' })
  const g = gate(h)
  const first = rootExec('run_code', {
    code: "const { writeFileSync } = require('fs'); writeFileSync('a.txt', 'x')",
  })
  assert.deepEqual(await g(first, allowNext), { kind: 'allow' })
  const second = rootExec('run_code', {
    code: "import { writeFile } from 'node:fs/promises'\nawait writeFile('b.txt', x)",
  })
  const denied = await g(second, allowNext)
  assert.equal(denied.kind, 'deny')
  // 被拒不落账，但事件里的 distinctPaths 证明别名写法与点号写法同口径累计
  assert.equal(selfEvents(h).length, 1)
  assert.equal(selfEvents(h)[0].distinctPaths, 2)
})

test('M2：正则字面量含引号不再击穿字符串遮罩，同行真实写调用命中', () => {
  const code = (body) => classifyMutation('run_code', { code: body })

  const sameLine = code(`const s = v.replace(/"/g, ''); fs.writeFileSync('out.json', s)`)
  assert.equal(sameLine?.mutating, true)
  assert.deepEqual(sameLine.paths, ['out.json'])

  const altQuote = code(`const t = /'/g; fs.writeFileSync('out.txt', x)`)
  assert.equal(altQuote?.mutating, true)
  assert.deepEqual(altQuote.paths, ['out.txt'])

  // 既有跨行 / 注释后正则口径不回归
  const crossLine = code(`const re = /"/;\nfs.writeFileSync('x.txt', d)`)
  assert.equal(crossLine?.mutating, true)
  assert.deepEqual(crossLine.paths, ['x.txt'])

  // 字符类里的 / 不收尾；转义的 \\/ 不提前收尾
  const classSlash = code(`const cleaned = v.replace(/[/]/g, ''); fs.writeFileSync('y.txt', cleaned)`)
  assert.equal(classSlash?.mutating, true)
  assert.deepEqual(classSlash.paths, ['y.txt'])

  // 除法 / 后缀自增 / 属性名关键字都不是正则起点：真实代码不被吞
  const division = code(`const half = total / 2; fs.writeFileSync('z.txt', s)`)
  assert.equal(division?.mutating, true)
  assert.deepEqual(division.paths, ['z.txt'])
  const postfix = code(`const n = i++ / 2; fs.writeFileSync('p.txt', s)`)
  assert.equal(postfix?.mutating, true)
  assert.deepEqual(postfix.paths, ['p.txt'])
  const propKeyword = code(`const n = obj.delete / 2; fs.writeFileSync('q.txt', s)`)
  assert.equal(propKeyword?.mutating, true)
  assert.deepEqual(propKeyword.paths, ['q.txt'])

  // 关键字后仍是正则起点（return /re/）
  const keyword = code(`function f(v) { return /'/g.test(v) || fs.writeFileSync('k.txt', v) }`)
  assert.equal(keyword?.mutating, true)
  assert.deepEqual(keyword.paths, ['k.txt'])

  // 同行找不到收尾 /（正则不能跨行）按除法放行，不吞后续真实代码
  const valve = code(`const r = {} / 's'; fs.writeFileSync('u.txt', s)`)
  assert.equal(valve?.mutating, true)
  assert.deepEqual(valve.paths, ['u.txt'])

  // 除法右操作数是正则字面量 / 正则收尾后再除法 / 模板串之后的正则：都不吞真实写调用
  const divByRegex = code(`const r = total / /sep/.exec(s).length; fs.writeFileSync('v.txt', r)`)
  assert.equal(divByRegex?.mutating, true)
  assert.deepEqual(divByRegex.paths, ['v.txt'])
  const regexCloseDiv = code(`const ok = /x/.test(v) / 2; fs.writeFileSync('w.txt', ok)`)
  assert.equal(regexCloseDiv?.mutating, true)
  assert.deepEqual(regexCloseDiv.paths, ['w.txt'])
  const templateThenRegex = code('const t = `${a}`.replace(/"/g, ""); fs.writeFileSync("t.txt", t)')
  assert.equal(templateThenRegex?.mutating, true)
  assert.deepEqual(templateThenRegex.paths, ['t.txt'])
})

test('M3：git commit/add/push/tag 按变更计，add/rm/mv 抽位置参数路径', () => {
  const shell = (command) => classifyMutation('ops_bash', { command })
  for (const [name, command, expected] of [
    ['commit', 'git commit -m "x"', []],
    ['add dot', 'git add .', []],
    ['add paths', 'git add src/a.js src/b.js', ['src/a.js', 'src/b.js']],
    ['add after --', 'git add -- src/c.js', ['src/c.js']],
    ['push', 'git push origin main', []],
    ['tag', 'git tag v1', []],
    ['rm 路径', 'git rm notes/a.txt', ['notes/a.txt']],
    ['mv 路径', 'git mv a.js b.js', ['a.js', 'b.js']],
    ['全局 -C 后 add', 'git -C /g/repo add src/d.js', ['src/d.js']],
    ['add -A 与路径混排', 'git add -A src/e.js', ['src/e.js']],
  ]) {
    const result = shell(command)
    assert.equal(result?.mutating, true, name)
    assert.equal(result.reason, 'shell-write', name)
    assert.deepEqual(result.paths, expected, name)
  }

  // 既有写子命令与只读子命令口径不回归
  assert.equal(shell('git checkout -b feat')?.mutating, true)
  assert.equal(shell('git apply p.patch')?.mutating, true)
  assert.equal(shell('git status --short'), null)
  assert.equal(shell('git log -1'), null)
  assert.equal(shell('git diff HEAD~1'), null)
})

test('M19：open 写模式补带 + 的读写模式，fs.writeSync 计变更，sed -i 多文件全收', () => {
  const code = (body) => classifyMutation('run_code', { code: body })
  const shell = (command) => classifyMutation('ops_bash', { command })

  // ① open 模式族：w/a/x 之外，带 + 的读写模式也算；纯读模式不算
  for (const [name, body, expected] of [
    ['python r+', "open('a.txt', 'r+').write('x')", ['a.txt']],
    ['python a', "open('a.txt', 'a')", ['a.txt']],
    ['python w+', "open('a.txt', 'w+')", ['a.txt']],
    ['python r+b', "open('a.txt', 'r+b')", ['a.txt']],
    ['python x', "open('a.txt', 'x')", ['a.txt']],
    ['python mode= 关键字 r+', "open('m.txt', mode='r+')", ['m.txt']],
    ['python rb 不算', "open('a.txt', 'rb')", null],
    ['fs open r 不算（既有口径）', "fs.open('x.txt', 'r')", null],
    ['fs open w 算（既有口径）', "fs.open('x.txt', 'w')", ['x.txt']],
  ]) {
    const result = code(body)
    if (expected === null) assert.equal(result, null, name)
    else {
      assert.equal(result?.mutating, true, name)
      assert.deepEqual(result.paths, expected, name)
    }
  }

  // ② fs.writeSync 裸调用（fd 写，路径静态不可解析 → 未知路径折算）；
  //    openSync(r+) 与 writeSync 同现时路径取 open 的目标
  const writeSync = code("fs.writeSync(3, Buffer.from('x'))")
  assert.equal(writeSync?.mutating, true)
  assert.deepEqual(writeSync.paths, [])
  const openThenWrite = code(`const fd = fs.openSync('x.txt', 'r+'); fs.writeSync(fd, 'data')`)
  assert.equal(openThenWrite?.mutating, true)
  assert.deepEqual(openThenWrite.paths, ['x.txt'])

  // ③ sed -i / perl -i 收集全部文件参数；-e/-f 的值是脚本
  assert.deepEqual(shell("sed -i 's/a/b/' f1.txt f2.txt").paths, ['f1.txt', 'f2.txt'])
  assert.deepEqual(shell(`sed -i.bak 's/a/b/' a.md b.md`).paths, ['a.md', 'b.md'])
  assert.deepEqual(shell(`sed -iE 's/a/b/' f5 f6`).paths, ['f5', 'f6'])
  assert.deepEqual(shell(`sed -e 's/a/b/' -i c.txt d.txt`).paths, ['c.txt', 'd.txt'])
  assert.deepEqual(shell(`perl -pi -e 's/a/b/' e1.txt e2.txt`).paths, ['e1.txt', 'e2.txt'])
  assert.deepEqual(shell(`sed -i '1d' only.txt`).paths, ['only.txt'])
  // 既有口径不回归：单文件、无 -i、perl 非 -i
  assert.deepEqual(shell(`sed -i 's/a/b/' file.txt`).paths, ['file.txt'])
  assert.equal(shell(`sed 's/a/b/' f.txt`), null)
  assert.equal(shell(`perl -pe 's/a/b/' f.txt`), null)
  assert.equal(shell(`perl -Ci -e 'print' f.txt`), null)
  // 无文件参数（stdin）不写盘
  assert.equal(shell(`sed -i 's/a/b/'`), null)
})

test('M16：进程替换 >>(…) 目标按变更计（unknown path 折算）', () => {
  const shell = (command) => classifyMutation('ops_bash', { command })
  for (const command of ['cmd > >(logger)', 'cmd >> >(tee out.log)', 'npm test 2> >(tee err.log)']) {
    const result = shell(command)
    assert.equal(result?.mutating, true, command)
    assert.equal(result.reason, 'shell-write', command)
    assert.deepEqual(result.paths, [], command)
  }
  // 既有口径不回归：fd 复制与读侧进替换不是写盘；普通重定向照常取路径
  assert.equal(shell('cmd 2>&1'), null)
  assert.equal(shell('cmd 1>&2'), null)
  assert.equal(shell('cmd < <(gen)'), null)
  assert.deepEqual(shell('echo hi > out.txt').paths, ['out.txt'])
})

test('M6：self mode 派活名单补 send_message / team_task_update 与任务板写同族', () => {
  for (const name of [
    'send_message', 'team_task_update', 'team_task_claim', 'team_task_complete',
    'team_task_reopen', 'team_task_reassign', 'team_task_edit', 'team_task_delete',
    'team_task_set_dependencies', 'team_task_create',
  ]) {
    assert.equal(isSelfModeDispatchTool(name), true, name)
    assert.equal(isSelfModeDispatchTool(' ' + name.toUpperCase() + ' '), true, name)
  }
  // 只读类不拦（同 agent_teams_status 口径）
  for (const name of ['team_task_get', 'team_task_list', 'agent_teams_status', 'list_agents']) {
    assert.equal(isSelfModeDispatchTool(name), false, name)
  }
  // 既有名单口径不回归
  for (const name of ['subagent', 'subagent_fork', 'subagent_omp', 'ralph', 'spawn_teammate', 'agent_teams_send_message']) {
    assert.equal(isSelfModeDispatchTool(name), true, name)
  }

  // run_code 载荷里的派活调用与直调共用同一份名单
  assert.deepEqual(
    payloadDispatchTools('run_code', { code: 'await tools.send_message({ agent: "a", message: "continue" })' }),
    ['send_message'],
  )
  assert.deepEqual(
    payloadDispatchTools('run_code', { code: 'await tools.team_task_update({ task_id: "t", owner: "m2" })' }),
    ['team_task_update'],
  )
  assert.deepEqual(
    payloadDispatchTools('run_code', { code: `tools['team_task_create']({ subject: 'x' })` }),
    ['team_task_create'],
  )
  // 字符串里提到派活名不算；非代码工具没有载荷派活
  assert.deepEqual(payloadDispatchTools('run_code', { code: 'const s = "tools.send_message({})"' }), [])
  assert.deepEqual(payloadDispatchTools('shell', { command: 'send_message' }), [])

  // 直调分类口径不变：send_message 仍落 other（计数与拦截由 self mode 门禁负责）
  assert.equal(classifySelfExec('send_message', { agent: 'x', message: 'hi' }).classification, 'other')
})
