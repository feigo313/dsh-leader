import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply, createLeaderRuntime, getSessionId, DISPATCH_TOOLS } from '../index.js'

/** 每个用例独立 $DSH_HOME，避免 audit/会话状态串档。 */
function tempHome(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-leader-int-'))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = dir
  t.after(() => {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

/** 最小 stub ctx：effect/on/inject/commands/workspaceRegistry 都可按需缺失。 */
function harness(options = {}) {
  const handlers = new Map()
  const commands = []
  const archived = []
  const archiveCalls = []
  const disposers = []
  const ctx = {
    effect: (fn) => {
      const disposer = fn()
      if (typeof disposer === 'function') disposers.push(disposer)
      return () => {}
    },
  }
  if (options.systemPrompt !== false) {
    ctx.systemPrompt = {
      section: (section) => {
        ctx.section = section
        return () => {}
      },
    }
  }
  if (options.events !== false) {
    ctx.on = (event, handler) => {
      handlers.set(event, handler)
      return () => {}
    }
  }
  if (options.commands !== false) {
    ctx.commands = {
      register: (definition) => {
        commands.push(definition)
        return () => {}
      },
    }
  }
  if (options.workspaceRegistry !== false) {
    ctx.workspaceRegistry = {
      archiveSession: async (sessionId, archiveOptions) => {
        archiveCalls.push({ sessionId, options: archiveOptions })
        if (typeof options.archiveImpl === 'function') {
          await options.archiveImpl(sessionId, archiveOptions)
          return
        }
        archived.push(sessionId)
      },
    }
  }
  if (options.inject !== false) {
    ctx.inject = (dependencies, callback) => {
      const ready = dependencies.every((dep) => ctx[dep] !== undefined && ctx[dep] !== null)
      if (ready) callback(ctx)
      return () => {}
    }
  }
  return { ctx, handlers, commands, archived, archiveCalls, disposers }
}

function mount(t, { config = {}, ...options } = {}) {
  tempHome(t)
  const h = harness(options)
  const runtime = apply(h.ctx, { enabled: true, ...config })
  t.after(() => runtime.dispose())
  return { ...h, runtime }
}

/** status 文本的最后一行是机器可读 JSON。 */
function statusOf(text) {
  const line = text.split('\n').find((row) => row.trim().startsWith('{'))
  assert.ok(line, 'status 输出应含一行 JSON：\n' + text)
  return JSON.parse(line)
}

async function run(h, rawInput, agent) {
  const definition = h.commands[0]
  assert.ok(definition, '/leader 命令应已注册')
  assert.equal(definition.name, 'leader')
  return definition.handler({ rawInput, agent, signal: new AbortController().signal })
}

function routePrompt(scope, owner = 'worker-a') {
  return [
    '[ROUTE] 形态=parallel-slices｜理由=切片实现｜写入范围=' + scope + '｜验收=npm test',
    '[SLICE-1] owner=' + owner + '｜scope=' + scope + '｜产出=out.txt｜验收=npm test',
  ].join('\n')
}

const allowNext = async () => ({ kind: 'allow' })

/** v0.2：带可选 model/effort 声明的单点派活头。 */
function modelPrompt(options = {}) {
  let head = '[ROUTE] 形态=subagent｜理由=模型核对｜写入范围=' + (options.scope ?? 'src/model/') + '｜验收=npm test'
  if (options.model !== undefined) head += '｜model=' + options.model
  if (options.effort !== undefined) head += '｜effort=' + options.effort
  return [head, '', '只做模型/推理等级核对，不写文件。'].join('\n')
}

function dispatchExec(prompt, extra = {}) {
  return { name: 'subagent', arguments: { prompt, ...extra }, agent: { id: 'root-1' } }
}

test('enabled=false 注入 self 模式指令；order 默认为 8000', (t) => {
  const h = mount(t, { config: { enabled: false } })
  assert.match(h.ctx.section.text({}), /^Leader mode is OFF for this session/)
  assert.equal(h.ctx.section.order, 8000)
  assert.equal(h.ctx.section.interpolate, false)
})

test('order 可配置', (t) => {
  const h = mount(t, { config: { order: 9000 } })
  assert.equal(h.ctx.section.order, 9000)
})

test('sessionScoped=false 时 /leader off 写全局运行期开关', async (t) => {
  const h = mount(t)
  assert.match(h.ctx.section.text({}), /Leader (?:合同|Contract)/)

  const off = await run(h, 'off', {})
  assert.equal(off.kind, 'success')
  assert.match(h.ctx.section.text({}), /^Leader mode is OFF for this session/)

  const status = statusOf((await run(h, 'status', {})).text)
  assert.equal(status.sessionScoped, false)
  assert.equal(status.enabled, false)
  assert.equal(status.source, 'override')

  const on = await run(h, 'on', {})
  assert.equal(on.kind, 'success')
  assert.match(h.ctx.section.text({}), /Leader (?:合同|Contract)/)
})

test('/leader status 的 JSON 可断言', async (t) => {
  const h = mount(t)
  const result = await run(h, 'status', { id: 'root-1' })
  assert.equal(result.kind, 'success')
  const status = statusOf(result.text)
  assert.deepEqual(Object.keys(status).sort(), [
    'activeCount',
    'enabled',
    'isRoot',
    'lines',
    'order',
    'selfMode',
    'sessionScoped',
    'source',
  ])
  assert.equal(status.enabled, true)
  assert.equal(status.selfMode, false)
  assert.equal(status.source, 'default')
  assert.equal(status.order, 8000)
  assert.equal(status.isRoot, true)
  assert.equal(status.sessionScoped, true)
  assert.equal(status.activeCount, 0)
  assert.ok(status.lines > 0)
})

test('会话级 on/off 只影响本会话；reset 恢复默认', async (t) => {
  const h = mount(t)
  await run(h, 'off', { id: 's1' })
  assert.match(h.ctx.section.text({ agent: { id: 's1' } }), /Leader mode is OFF for this session/)
  assert.equal(statusOf((await run(h, 'status', { id: 's1' })).text).selfMode, true)
  assert.match(h.ctx.section.text({ agent: { id: 's2' } }), /Leader (?:合同|Contract)/)

  const status = statusOf((await run(h, 'status', { id: 's1' })).text)
  assert.equal(status.enabled, false)
  assert.equal(status.source, 'override')

  await run(h, 'reset', { id: 's1' })
  assert.match(h.ctx.section.text({ agent: { id: 's1' } }), /Leader (?:合同|Contract)/)
})

test('getSessionId 探针：多路径与抛错 getter', () => {
  assert.equal(getSessionId({ agent: { id: 'a' } }), 'a')
  assert.equal(getSessionId({ agent: { session: { id: 'b' } } }), 'b')
  assert.equal(getSessionId({ scope: { session: { header: { id: 'c' } } } }), 'c')
  assert.equal(getSessionId({ scope: { sessionId: 'd' } }), 'd')
  assert.equal(getSessionId({}), null)
  assert.equal(getSessionId(null), null)

  const hostile = {}
  Object.defineProperty(hostile, 'agent', {
    get() {
      throw new Error('boom')
    },
  })
  assert.equal(getSessionId(hostile), null)
  assert.deepEqual([...DISPATCH_TOOLS], ['subagent', 'subagent_fork', 'subagent_omp'])
})

test('pre-execute audit：缺 [ROUTE] 仍放行并记账', async (t) => {
  const h = mount(t, { config: { routeGate: 'audit' } })
  const gate = h.handlers.get('tools/pre-execute')
  assert.equal(typeof gate, 'function')

  let nextCalls = 0
  const decision = await gate(
    { name: 'subagent', arguments: { prompt: '普通任务，没有头' }, agent: { id: 'root-1' } },
    async () => {
      nextCalls += 1
      return { kind: 'allow' }
    },
  )
  assert.deepEqual(decision, { kind: 'allow' })
  assert.equal(nextCalls, 1)
  assert.ok(h.runtime.readAudit().some((row) => row.event === 'route-gate' && row.ok === false))

  const untouched = await gate({ name: 'read', arguments: {} }, allowNext)
  assert.deepEqual(untouched, { kind: 'allow' })
})

test('pre-execute enforce：缺头 deny 且不调用 next；合法头放行', async (t) => {
  const h = mount(t, { config: { routeGate: 'enforce' } })
  const gate = h.handlers.get('tools/pre-execute')

  let nextCalls = 0
  const denied = await gate(
    { name: 'subagent', arguments: { prompt: '没有头的任务' }, agent: { id: 'root-1' } },
    async () => {
      nextCalls += 1
      return { kind: 'allow' }
    },
  )
  assert.equal(denied.kind, 'deny')
  assert.match(denied.reason, /protocol\.default\.md §3/)
  assert.equal(nextCalls, 0)

  const allowed = await gate(
    { name: 'subagent', arguments: { prompt: routePrompt('src/a/') }, agent: { id: 'root-1' } },
    async () => {
      nextCalls += 1
      return { kind: 'allow' }
    },
  )
  assert.deepEqual(allowed, { kind: 'allow' })
  assert.equal(nextCalls, 1)
  assert.equal(h.runtime.stats().deniedCount, 1)
})

test('prompt-too-long 的 deny 文案走超长原因，不冒充缺 [ROUTE] 头', async (t) => {
  const h = mount(t, { config: { routeGate: 'enforce' } })
  const gate = h.handlers.get('tools/pre-execute')
  const tooLong = '[ROUTE] 形态=subagent｜理由=x｜写入范围=src/｜验收=y\n' + 'x'.repeat(20001)
  const denied = await gate(
    { name: 'subagent', arguments: { prompt: tooLong }, agent: { id: 'root-1' } },
    allowNext,
  )
  assert.equal(denied.kind, 'deny')
  assert.match(denied.reason, /派活正文超长/)
  assert.match(denied.reason, /20000/)
  assert.doesNotMatch(denied.reason, /缺少合法的 \[ROUTE\] 声明头/)

  const missing = await gate(
    { name: 'subagent', arguments: { prompt: '没有头的任务' }, agent: { id: 'root-1' } },
    allowNext,
  )
  assert.equal(missing.kind, 'deny')
  assert.match(missing.reason, /缺少合法的 \[ROUTE\] 声明头/)
  assert.notEqual(denied.reason, missing.reason)
})

test('enforce 切片冲突：后到 deny，公共文件单 owner', async (t) => {
  const h = mount(t, { config: { routeGate: 'enforce' } })
  const gate = h.handlers.get('tools/pre-execute')
  const dispatch = (prompt) => gate({ name: 'subagent', arguments: { prompt }, agent: { id: 'root-1' } }, allowNext)

  assert.equal((await dispatch(routePrompt('src/a/', 'worker-a'))).kind, 'allow')
  const conflict = await dispatch(routePrompt('src/a/index.js', 'worker-b'))
  assert.equal(conflict.kind, 'deny')
  assert.match(conflict.reason, /protocol\.default\.md §4/)
  assert.match(conflict.reason, /worker-a/)

  assert.equal((await dispatch(routePrompt('src/b/', 'worker-c'))).kind, 'allow')

  assert.equal((await dispatch(routePrompt('README.md', 'owner-readme'))).kind, 'allow')
  const publicConflict = await dispatch(routePrompt('README.md', 'owner-other'))
  assert.equal(publicConflict.kind, 'deny')
  assert.match(publicConflict.reason, /公共文件/)
})

test('audit 模式下的切片冲突只记账、不阻断', async (t) => {
  const h = mount(t, { config: { routeGate: 'audit' } })
  const gate = h.handlers.get('tools/pre-execute')
  const dispatch = (prompt) => gate({ name: 'subagent', arguments: { prompt }, agent: { id: 'root-1' } }, allowNext)

  assert.equal((await dispatch(routePrompt('src/a/', 'worker-a'))).kind, 'allow')
  assert.equal((await dispatch(routePrompt('src/a/', 'worker-b'))).kind, 'allow')
  const logged = h.runtime.readAudit().find((row) => row.event === 'dispatch' && row.conflictCount > 0)
  assert.ok(logged, 'audit 应记录冲突数')
})

test('B1：subagent/end 释放切片登记，同路径可再次派活（含异常结束）', async (t) => {
  const h = mount(t, { config: { routeGate: 'enforce' } })
  const gate = h.handlers.get('tools/pre-execute')
  const dispatch = (scope, owner) => gate(
    { name: 'subagent', arguments: { prompt: routePrompt(scope, owner) }, agent: { id: 'root-1' } },
    allowNext,
  )

  assert.equal((await dispatch('src/a/', 'worker-a')).kind, 'allow')
  // 子代理未结束前，同路径换 owner 仍冲突
  assert.equal((await dispatch('src/a/', 'worker-b')).kind, 'deny')

  h.handlers.get('subagent/start')({ runId: 'r1', id: 'child-1', parentSessionId: 'root-1' })
  h.handlers.get('subagent/end')({ runId: 'r1', id: 'child-1', stopReason: 'interrupted' })

  // abnormal / 被中断结束也释放：同路径可以再次派活
  assert.equal((await dispatch('src/a/', 'worker-b')).kind, 'allow')
  assert.equal(h.runtime.readAudit().filter((row) => row.event === 'slice-conflict').length, 1)
})

test('B1：session/disposed 清空该会话切片登记，且不误清其它会话', async (t) => {
  const h = mount(t, { config: { routeGate: 'enforce' } })
  const gate = h.handlers.get('tools/pre-execute')
  const dispatchTo = (sessionId, scope, owner) => gate(
    { name: 'subagent', arguments: { prompt: routePrompt(scope, owner) }, agent: { id: sessionId } },
    allowNext,
  )

  assert.equal((await dispatchTo('root-1', 'src/a/', 'worker-a')).kind, 'allow')
  assert.equal((await dispatchTo('root-2', 'src/b/', 'worker-b')).kind, 'allow')

  h.handlers.get('session/disposed')({ id: 'root-1' })

  assert.equal((await dispatchTo('root-1', 'src/a/', 'worker-c')).kind, 'allow', '销毁会话的登记应清空')
  assert.equal((await dispatchTo('root-2', 'src/b/', 'worker-d')).kind, 'deny', '其它会话的登记不应被动')
})

test('B1：/leader reset --scopes 只清切片登记，不动开关与会话状态', async (t) => {
  const h = mount(t, { config: { enabled: false, routeGate: 'enforce' } })
  const gate = h.handlers.get('tools/pre-execute')
  const dispatch = (scope, owner) => gate(
    { name: 'subagent', arguments: { prompt: routePrompt(scope, owner) }, agent: { id: 'root-1' } },
    allowNext,
  )

  assert.equal((await run(h, 'on', { id: 'root-1' })).kind, 'success')
  assert.equal((await dispatch('src/a/', 'worker-a')).kind, 'allow')
  assert.equal((await dispatch('src/a/', 'worker-b')).kind, 'deny')

  const reset = await run(h, 'reset --scopes', { id: 'root-1' })
  assert.equal(reset.kind, 'success')
  assert.match(reset.text, /切片登记/)

  // 开关与会话状态保持不变：仍是会话级 override、仍开启
  const status = statusOf((await run(h, 'status', { id: 'root-1' })).text)
  assert.equal(status.enabled, true)
  assert.equal(status.source, 'override')

  // 切片登记已清：同路径可再次派活
  assert.equal((await dispatch('src/a/', 'worker-b')).kind, 'allow')
})

test('B1：写入范围是占位符时不登记、不产生冲突', async (t) => {
  const h = mount(t, { config: { routeGate: 'enforce' } })
  const gate = h.handlers.get('tools/pre-execute')
  const dispatch = (prompt) => gate(
    { name: 'subagent', arguments: { prompt }, agent: { id: 'root-1' } },
    allowNext,
  )
  const placeholderPrompt = (scope) => '[ROUTE] 形态=subagent｜理由=只读检查｜写入范围=' + scope + '｜验收=无'
  const slicePlaceholderPrompt = [
    '[ROUTE] 形态=parallel-slices｜理由=只读切片｜写入范围=none（只读）｜验收=npm test',
    '[SLICE-1] owner=worker-x｜scope=-｜产出=none｜验收=npm test',
  ].join('\n')

  // 同一占位符连派两次也不能互相冲突（占位符不登记）
  for (const scope of ['none（只读）', '-', '无', 'n/a']) {
    assert.equal((await dispatch(placeholderPrompt(scope))).kind, 'allow', scope)
    assert.equal((await dispatch(placeholderPrompt(scope))).kind, 'allow', scope + '（第二次）')
  }
  assert.equal((await dispatch(slicePlaceholderPrompt)).kind, 'allow')
  assert.equal((await dispatch(slicePlaceholderPrompt)).kind, 'allow')

  const dispatches = h.runtime.readAudit().filter((row) => row.event === 'dispatch')
  assert.equal(dispatches.length, 10)
  for (const row of dispatches) assert.deepEqual(row.scopes, [], '占位符不应进入登记 scope')
})

test('B1：长跑子代理的登记会续期，不会被 TTL 误杀', async (t) => {
  tempHome(t)
  let now = 0
  const runtime = createLeaderRuntime({
    now: () => now,
    config: { enabled: true, routeGate: 'enforce', reuseWindowMinutes: 15 },
  })
  t.after(() => runtime.dispose())
  const gate = (prompt) => runtime.preExecute(
    { name: 'subagent', arguments: { prompt }, agent: { id: 'root-1' } },
    allowNext,
  )

  assert.equal((await gate(routePrompt('src/a/', 'worker-a'))).kind, 'allow')
  runtime.onSubagentStart({ runId: 'r1', id: 'child-1', parentSessionId: 'root-1' })

  // 超过 TTL（10 分钟）后 run 仍存活：登记被续期，新派活仍冲突
  now = 11 * 60_000
  assert.equal((await gate(routePrompt('src/a/', 'worker-b'))).kind, 'deny')

  runtime.onSubagentEnd({ runId: 'r1', id: 'child-1', stopReason: 'completed' })
  assert.equal((await gate(routePrompt('src/a/', 'worker-b'))).kind, 'allow')
})

test('/leader close 调 workspaceRegistry.archiveSession（假实现）', async (t) => {
  const h = mount(t)
  const result = await run(h, 'close child-1', { id: 'root-1' })
  assert.equal(result.kind, 'success')
  assert.deepEqual(h.archived, ['child-1'])
  assert.deepEqual(h.archiveCalls, [{ sessionId: 'child-1', options: { stopActivity: true } }])
  assert.ok(h.runtime.readAudit().some((row) => row.event === 'archive' && row.childId === 'child-1'))
})

test('subagent/start|end 记账：activeCount、耗时、stopReason；close 支持 runId', async (t) => {
  const h = mount(t)
  const start = h.handlers.get('subagent/start')
  const end = h.handlers.get('subagent/end')
  assert.equal(typeof start, 'function')
  assert.equal(typeof end, 'function')

  start({ runId: 'r1', id: 'child-1', parentSessionId: 'root-1', provider: 'subagent', local: true })
  assert.equal(h.runtime.stats().activeCount, 1)
  end({
    runId: 'r1',
    id: 'child-1',
    parentSessionId: 'root-1',
    provider: 'subagent',
    local: true,
    stopReason: 'completed',
  })
  assert.equal(h.runtime.stats().activeCount, 0)

  const record = h.runtime.readAudit().find((row) => row.event === 'subagent-end')
  assert.ok(record)
  assert.equal(record.stopReason, 'completed')
  assert.equal(typeof record.durationMs, 'number')

  const statusText = (await run(h, 'status', { id: 'root-1' })).text
  const status = statusOf(statusText)
  assert.equal(status.activeCount, 0)
  assert.match(statusText, /异常结束：0/)

  const result = await run(h, 'close r1', { id: 'root-1' })
  assert.equal(result.kind, 'success')
  assert.deepEqual(h.archived, ['child-1'])
})

test('subagent end/start count is scoped to the requested parent and mismatched ends do not cross-count', async (t) => {
  const h = mount(t)
  const start = h.handlers.get('subagent/start')
  const end = h.handlers.get('subagent/end')

  start({ runId: 'run-a', id: 'child-a', parentSessionId: 'parent-a' })
  start({ runId: 'run-a', id: 'child-a', parentSessionId: 'parent-a' }) // duplicate start
  start({ runId: 'run-b', id: 'child-b', parentSessionId: 'parent-b' })

  assert.equal(h.runtime.status('parent-a', true).activeCount, 1)
  assert.equal(h.runtime.status('parent-b', true).activeCount, 1)
  assert.equal(h.runtime.stats().totalActiveCount, 2)

  // A runId paired with another run's ids must not end either run.
  end({ runId: 'run-a', id: 'child-b', parentSessionId: 'parent-b', stopReason: 'completed' })
  assert.equal(h.runtime.status('parent-a', true).activeCount, 1)
  assert.equal(h.runtime.status('parent-b', true).activeCount, 1)

  const endA = { runId: 'run-a', id: 'child-a', parentSessionId: 'parent-a', stopReason: 'completed' }
  end(endA)
  assert.equal(h.runtime.status('parent-a', true).activeCount, 0)
  assert.equal(h.runtime.status('parent-b', true).activeCount, 1)
  end(endA) // duplicate end must not decrement parent-b
  assert.equal(h.runtime.status('parent-b', true).activeCount, 1)

  end({ runId: 'unknown-run', id: 'child-b', parentSessionId: 'parent-b', stopReason: 'completed' })
  assert.equal(h.runtime.status('parent-b', true).activeCount, 1)
  end({ runId: 'run-b', id: 'child-b', parentSessionId: 'parent-b', stopReason: 'completed' })
  assert.equal(h.runtime.status('parent-b', true).activeCount, 0)
  assert.equal(h.runtime.stats().totalActiveCount, 0)

  const ends = h.runtime.readAudit().filter((row) => row.event === 'subagent-end')
  assert.equal(ends.filter((row) => row.ignored === true).length, 3)
  assert.equal(ends.filter((row) => row.ignored !== true).length, 2)
  assert.ok(h.runtime.readAudit().some((row) => row.event === 'subagent-start' && row.runId === 'run-a' && row.deduped === true))
})
test('archiveOnComplete=true 到期自动归档；默认 false 不归档', async (t) => {
  const auto = mount(t, { config: { archiveOnComplete: true, reuseWindowMinutes: 0 } })
  auto.handlers.get('subagent/start')({ runId: 'r-auto', id: 'child-auto', parentSessionId: 'root-1' })
  auto.handlers.get('subagent/end')({
    runId: 'r-auto',
    id: 'child-auto',
    parentSessionId: 'root-1',
    stopReason: 'completed',
  })
  await new Promise((resolve) => setTimeout(resolve, 25))
  assert.deepEqual(auto.archived, ['child-auto'])
  assert.ok(auto.runtime.readAudit().some((row) => row.event === 'archive' && row.trigger === 'auto'))

  const manual = mount(t)
  manual.handlers.get('subagent/start')({ runId: 'r-keep', id: 'child-keep', parentSessionId: 'root-1' })
  manual.handlers.get('subagent/end')({
    runId: 'r-keep',
    id: 'child-keep',
    parentSessionId: 'root-1',
    stopReason: 'completed',
  })
  await new Promise((resolve) => setTimeout(resolve, 25))
  assert.deepEqual(manual.archived, [])
})

test('异常结束计入 abnormalEnds', async (t) => {
  const h = mount(t)
  h.handlers.get('subagent/start')({ runId: 'r2', id: 'child-2', parentSessionId: 'root-1' })
  h.handlers.get('subagent/end')({ runId: 'r2', id: 'child-2', parentSessionId: 'root-1', stopReason: 'error' })
  assert.equal(h.runtime.stats().abnormalEnds, 1)
})

test('服务缺失不抛：无 systemPrompt 也能 apply', (t) => {
  tempHome(t)
  assert.doesNotThrow(() => apply({}, {}))
  const h = harness({ systemPrompt: false, commands: false, events: false, inject: false, workspaceRegistry: false })
  assert.doesNotThrow(() => apply(h.ctx, {}))
})

test('workspaceRegistry 缺失时 close 只记 degraded、不抛', async (t) => {
  const h = mount(t, { workspaceRegistry: false })
  const result = await run(h, 'close child-1', { id: 'root-1' })
  assert.equal(result.kind, 'error')
  assert.match(result.text, /workspaceRegistry 不可用/)
  assert.ok(
    h.runtime.readAudit().some((row) => row.event === 'degraded' && row.where === 'archive-unavailable'),
  )
})

test('F2 /leader close 传 stopActivity，并区分活跃/未知错误', async (t) => {
  const active = mount(t, {
    archiveImpl: async () => {
      const error = new Error('active')
      error.name = 'WorkspaceActiveSessionError'
      throw error
    },
  })
  const activeResult = await run(active, 'close child-active', { id: 'root-1' })
  assert.equal(activeResult.kind, 'error')
  assert.match(activeResult.text, /仍在运行/)
  assert.ok(active.runtime.readAudit().some((row) => row.event === 'degraded' && row.kind === 'active'))

  const unknown = mount(t, {
    archiveImpl: async () => {
      const error = new Error('unknown')
      error.name = 'WorkspaceUnknownSessionError'
      throw error
    },
  })
  const unknownResult = await run(unknown, 'close child-missing', { id: 'root-1' })
  assert.equal(unknownResult.kind, 'error')
  assert.match(unknownResult.text, /不认识该 session id/)
})

test('F1 /leader off 后 self 模式拒绝派活；/leader on 后回到 [ROUTE] 门禁', async (t) => {
  const h = mount(t, { config: { routeGate: 'enforce' } })
  const gate = h.handlers.get('tools/pre-execute')
  await run(h, 'off', {})

  let nextCalls = 0
  const deniedOff = await gate(
    { name: 'subagent', arguments: { prompt: '没有头的任务' }, agent: { id: 'root-1' } },
    async () => {
      nextCalls += 1
      return { kind: 'allow' }
    },
  )
  assert.equal(deniedOff.kind, 'deny')
  assert.match(deniedOff.reason, /self 模式/)
  assert.equal(nextCalls, 0)

  await run(h, 'on', {})
  const denied = await gate(
    { name: 'subagent', arguments: { prompt: '没有头的任务' }, agent: { id: 'root-1' } },
    async () => {
      nextCalls += 1
      return { kind: 'allow' }
    },
  )
  assert.equal(denied.kind, 'deny')
  assert.doesNotMatch(denied.reason, /self 模式/)
  assert.equal(nextCalls, 0)
})

test('F3 会话关闭时归档已跟踪子代理', async (t) => {
  const h = mount(t)
  h.handlers.get('subagent/start')({ runId: 'r-close', id: 'child-close', parentSessionId: 'root-1' })
  h.handlers.get('subagent/end')({
    runId: 'r-close',
    id: 'child-close',
    parentSessionId: 'root-1',
    stopReason: 'completed',
  })
  h.handlers.get('session/disposed')({ id: 'root-1' })
  await new Promise((resolve) => setTimeout(resolve, 25))
  assert.deepEqual(h.archived, ['child-close'])
  assert.ok(
    h.runtime.readAudit().some((row) => row.event === 'session-disposed' && row.session === 'root-1'),
  )
})

test('m1 会话销毁回收未结束 run 的计数；迟到 end 不二次扣减', async (t) => {
  const h = mount(t)
  h.handlers.get('subagent/start')({ runId: 'r-hang-1', id: 'child-hang-1', parentSessionId: 'root-1' })
  h.handlers.get('subagent/start')({ runId: 'r-hang-2', id: 'child-hang-2', parentSessionId: 'root-1' })
  assert.equal(h.runtime.stats().activeCount, 2)
  assert.equal(h.runtime.stats().totalActiveCount, 2)

  h.handlers.get('session/disposed')({ id: 'root-1' })
  assert.equal(h.runtime.stats().activeCount, 0)
  assert.equal(h.runtime.stats().totalActiveCount, 0)

  h.handlers.get('subagent/end')({
    runId: 'r-hang-1',
    id: 'child-hang-1',
    parentSessionId: 'root-1',
    stopReason: 'completed',
  })
  assert.equal(h.runtime.stats().activeCount, 0)
  assert.equal(h.runtime.stats().totalActiveCount, 0)
})

test('m1 子会话销毁也回收自己作为子代理的悬挂计数', async (t) => {
  const h = mount(t)
  h.handlers.get('subagent/start')({ runId: 'r-child', id: 'child-1', parentSessionId: 'root-1' })
  assert.equal(h.runtime.stats().totalActiveCount, 1)
  h.handlers.get('session/disposed')({ id: 'child-1' })
  assert.equal(h.runtime.stats().totalActiveCount, 0)
})

test('F3 团队退役：team/member 映射后归档；解析不到记 degraded', async (t) => {
  const h = mount(t, { config: { teamArchiveOnRetire: true } })
  const memberEvent = h.handlers.get('session/event')
  assert.equal(typeof memberEvent, 'function')
  memberEvent({ id: 'lead-1' }, {
    type: 'team/member',
    data: { member: { name: 'worker-a', id: 'child-team' } },
  })

  const post = h.handlers.get('tools/post-execute')
  assert.equal(typeof post, 'function')
  let nextCalls = 0
  const decision = await post(
    { name: 'agent_teams_remove_member', arguments: { name: 'worker-a' } },
    { isError: false },
    async () => {
      nextCalls += 1
      return { kind: 'accept' }
    },
  )
  assert.deepEqual(decision, { kind: 'accept' })
  assert.equal(nextCalls, 1)
  await new Promise((resolve) => setTimeout(resolve, 25))
  assert.deepEqual(h.archived, ['child-team'])

  const unresolved = await post(
    { name: 'agent_teams_remove_member', arguments: { name: 'worker-unknown' } },
    { isError: false },
    async () => ({ kind: 'accept' }),
  )
  assert.deepEqual(unresolved, { kind: 'accept' })
  assert.ok(h.runtime.readAudit().some((row) => row.event === 'team-retire' && row.resolved === false))
  assert.ok(
    h.runtime.readAudit().some((row) => row.event === 'degraded' && row.where === 'team-retire-unresolved'),
  )
})

test('postExecute 不吞下游异常；teamArchiveOnRetire 运行期打开即生效（apply 期不短路）', async (t) => {
  const off = mount(t, { config: { teamArchiveOnRetire: false } })
  // m3：apply 期永远注册，开关判定留给回调内实时 cfg（否则运行期改配置静默无效）。
  assert.equal(typeof off.handlers.get('tools/post-execute'), 'function')
  assert.equal(typeof off.handlers.get('session/event'), 'function')
  const offPost = off.handlers.get('tools/post-execute')
  const offDecision = await offPost(
    { name: 'agent_teams_remove_member', arguments: { name: 'worker-a' } },
    { isError: false },
    async () => ({ kind: 'accept' }),
  )
  assert.deepEqual(offDecision, { kind: 'accept' })
  assert.equal(off.archived.length, 0)
  assert.equal(off.runtime.readAudit().some((row) => row.event === 'team-retire'), false)

  assert.equal(off.runtime.patchConfig({ teamArchiveOnRetire: true }).ok, true)
  off.handlers.get('session/event')({ id: 'lead-1' }, {
    type: 'team/member',
    data: { member: { name: 'worker-a', id: 'child-team' } },
  })
  const onDecision = await offPost(
    { name: 'agent_teams_remove_member', arguments: { name: 'worker-a' } },
    { isError: false },
    async () => ({ kind: 'accept' }),
  )
  assert.deepEqual(onDecision, { kind: 'accept' })
  await new Promise((resolve) => setTimeout(resolve, 25))
  assert.deepEqual(off.archived, ['child-team'])

  const on = mount(t, { config: { teamArchiveOnRetire: true } })
  const post = on.handlers.get('tools/post-execute')
  assert.equal(typeof post, 'function')
  await assert.rejects(
    post(
      { name: 'read', arguments: {} },
      { isError: false },
      async () => {
        throw new Error('downstream boom')
      },
    ),
    /downstream boom/,
  )
})

/* ------------------------------------------------------------------ *
 * 0.3.0 团队模型：teammate = subagent，subagent/end 即团队退役
 * ------------------------------------------------------------------ */

test('0.3.0 团队退员：team/mode 开启 + subagent 结束 → 立即归档，且不双重归档', async (t) => {
  // reuseWindowMinutes=0：archiveOnComplete 的 timer 立刻到点，用来验证不会第二次调宿主。
  const h = mount(t, { config: { teamArchiveOnRetire: true, reuseWindowMinutes: 0 } })
  h.handlers.get('session/event')({ id: 'root-team' }, { type: 'team/mode', data: { enabled: true } })
  h.handlers.get('subagent/start')({ runId: 'r-team-030', id: 'child-team-030', parentSessionId: 'root-team' })
  h.handlers.get('subagent/end')({
    runId: 'r-team-030',
    id: 'child-team-030',
    parentSessionId: 'root-team',
    stopReason: 'completed',
  })
  await new Promise((resolve) => setTimeout(resolve, 30))

  const retireRows = h.runtime.readAudit().filter((row) => row.event === 'team-retire')
  assert.equal(retireRows.length, 1)
  assert.equal(retireRows[0].target, 'child-team-030')
  assert.equal(retireRows[0].resolved, true)
  assert.equal(retireRows[0].source, 'subagent-end')
  // 团队退役已归档：归档成功会清掉自动归档 timer，即便到点也命中去重集合
  assert.deepEqual(h.archived, ['child-team-030'])
  assert.equal(h.archiveCalls.length, 1)
  assert.equal(h.archiveCalls[0].options.stopActivity, false)
})

test('0.3.0 团队退员：teamArchiveOnRetire=false 时团队路径不归档', async (t) => {
  // 关掉 archiveOnComplete 以隔离团队路径
  const h = mount(t, { config: { teamArchiveOnRetire: false, archiveOnComplete: false } })
  h.handlers.get('session/event')({ id: 'root-team-switch-off' }, {
    type: 'team/mode',
    data: { enabled: true },
  })
  h.handlers.get('subagent/start')({
    runId: 'r-team-switch-off',
    id: 'child-team-switch-off',
    parentSessionId: 'root-team-switch-off',
  })
  h.handlers.get('subagent/end')({
    runId: 'r-team-switch-off',
    id: 'child-team-switch-off',
    parentSessionId: 'root-team-switch-off',
    stopReason: 'completed',
  })
  await new Promise((resolve) => setTimeout(resolve, 25))

  assert.deepEqual(h.archived, [])
  assert.equal(h.runtime.readAudit().some((row) => row.event === 'team-retire'), false)
})

test('0.3.0 团队退员：团队模式关着或未知时不归档', async (t) => {
  const h = mount(t, { config: { teamArchiveOnRetire: true, archiveOnComplete: false } })
  h.handlers.get('session/event')({ id: 'root-team-mode-off' }, {
    type: 'team/mode',
    data: { enabled: false },
  })
  for (const [runId, childId, parentSessionId] of [
    ['r-mode-off', 'child-mode-off', 'root-team-mode-off'],
    // 该父会话从未收到 team/mode 事件：未知不等于开
    ['r-mode-unknown', 'child-mode-unknown', 'root-team-mode-unknown'],
  ]) {
    h.handlers.get('subagent/start')({ runId, id: childId, parentSessionId })
    h.handlers.get('subagent/end')({ runId, id: childId, parentSessionId, stopReason: 'completed' })
  }
  await new Promise((resolve) => setTimeout(resolve, 25))

  assert.deepEqual(h.archived, [])
  assert.equal(h.runtime.readAudit().some((row) => row.event === 'team-retire'), false)
})

test('0.3.0 团队退员：官方 isEnabled 读到开时直接归档（无需 team/mode 事件）', async (t) => {
  tempHome(t)
  const calls = []
  const runtime = createLeaderRuntime({
    ctx: {
      get: (name) => {
        if (name === 'agentTeams') return { isEnabled: () => true }
        if (name === 'agents') return { get: (id) => ({ id }) }
        return undefined
      },
    },
    config: { enabled: true, teamArchiveOnRetire: true, archiveOnComplete: false },
  })
  t.after(() => runtime.dispose())
  runtime.setWorkspaceRegistry({
    archiveSession: async (id) => {
      calls.push(id)
    },
  })
  runtime.onSubagentStart({ runId: 'r-team-svc', id: 'child-team-svc', parentSessionId: 'root-team-svc' })
  runtime.onSubagentEnd({
    runId: 'r-team-svc',
    id: 'child-team-svc',
    parentSessionId: 'root-team-svc',
    stopReason: 'completed',
  })
  await new Promise((resolve) => setTimeout(resolve, 25))

  assert.deepEqual(calls, ['child-team-svc'])
  assert.ok(
    runtime.readAudit().some((row) => row.event === 'team-retire' && row.source === 'subagent-end'),
  )
})

test('0.3.0 团队退员：团队模式缓存随会话销毁清理', async (t) => {
  const h = mount(t, { config: { teamArchiveOnRetire: true, archiveOnComplete: false } })
  h.handlers.get('session/event')({ id: 'root-gone' }, { type: 'team/mode', data: { enabled: true } })
  h.handlers.get('session/disposed')({ id: 'root-gone' })
  // 会话已销毁：缓存清掉，之后的 subagent 结束不再当作团队退役
  h.handlers.get('subagent/start')({ runId: 'r-gone', id: 'child-gone', parentSessionId: 'root-gone' })
  h.handlers.get('subagent/end')({
    runId: 'r-gone',
    id: 'child-gone',
    parentSessionId: 'root-gone',
    stopReason: 'completed',
  })
  await new Promise((resolve) => setTimeout(resolve, 25))

  assert.deepEqual(h.archived, [])
})

test('0.3.0 团队退员：归档失败只记 degraded，不影响 subagent/end 记账', async (t) => {
  const h = mount(t, {
    config: { teamArchiveOnRetire: true, archiveOnComplete: false },
    archiveImpl: async () => {
      throw new Error('archive boom')
    },
  })
  h.handlers.get('session/event')({ id: 'root-fail' }, { type: 'team/mode', data: { enabled: true } })
  h.handlers.get('subagent/start')({ runId: 'r-fail', id: 'child-fail', parentSessionId: 'root-fail' })
  h.handlers.get('subagent/end')({
    runId: 'r-fail',
    id: 'child-fail',
    parentSessionId: 'root-fail',
    stopReason: 'completed',
  })
  await new Promise((resolve) => setTimeout(resolve, 25))

  const rows = h.runtime.readAudit()
  assert.ok(rows.some((row) => row.event === 'subagent-end' && row.id === 'child-fail'))
  assert.ok(rows.some((row) => row.event === 'team-retire' && row.target === 'child-fail'))
  assert.ok(rows.some((row) => row.event === 'degraded' && row.where === 'archive'))
  assert.equal(h.runtime.status('root-fail', true).activeCount, 0)
})

test('F6 pre-execute 异常不调用 next（fail-open allow）', async (t) => {
  const h = mount(t, { config: { routeGate: 'enforce' } })
  const gate = h.handlers.get('tools/pre-execute')
  const args = {}
  Object.defineProperty(args, 'prompt', {
    get() {
      throw new Error('boom')
    },
  })

  let nextCalls = 0
  const decision = await gate(
    { name: 'subagent', arguments: args, agent: { id: 'root-1' } },
    async () => {
      nextCalls += 1
      return { kind: 'allow' }
    },
  )
  assert.deepEqual(decision, { kind: 'allow' })
  assert.equal(nextCalls, 0)
  assert.ok(h.runtime.readAudit().some((row) => row.event === 'degraded' && row.where === 'pre-execute'))
})

test('status 行展示活跃子代理数（插件软限额已废）', async (t) => {
  const h = mount(t)
  const before = (await run(h, 'status', { id: 'root-1' })).text
  assert.match(before, /活跃子代理：0/)

  const gate = h.handlers.get('tools/pre-execute')
  await gate(
    { name: 'subagent', arguments: { prompt: routePrompt('src/a/') }, agent: { id: 'root-1' } },
    allowNext,
  )
  const after = (await run(h, 'status', { id: 'root-1' })).text
  assert.match(after, /活跃子代理：0/)
})

test('routeModelCheck=audit：声明与实际不一致只记账，不阻断', async (t) => {
  const h = mount(t) // routeGate=audit、routeModelCheck=audit 均为默认
  const gate = h.handlers.get('tools/pre-execute')
  let nextCalls = 0
  const decision = await gate(
    dispatchExec(modelPrompt({ model: 'deepseek/v4', effort: 'high' }), {
      provider: 'openai',
      model: 'gpt-4o',
      reasoning_effort: 'LOW',
    }),
    async () => {
      nextCalls += 1
      return { kind: 'allow' }
    },
  )
  assert.deepEqual(decision, { kind: 'allow' })
  assert.equal(nextCalls, 1)

  const row = h.runtime.readAudit().find((entry) => entry.event === 'dispatch')
  assert.ok(row)
  assert.deepEqual(row.declared, { model: 'deepseek/v4', effort: 'high' })
  assert.deepEqual(row.actual, { provider: 'openai', model: 'openai/gpt-4o', effort: 'LOW' })
  assert.deepEqual(row.mismatches.map((item) => item.field), ['model', 'effort'])
})

test('routeModelCheck=audit：provider/model 全写、纯 model、大小写变体都能对上', async (t) => {
  const h = mount(t)
  const gate = h.handlers.get('tools/pre-execute')
  const next = async () => ({ kind: 'allow' })

  const full = await gate(
    dispatchExec(modelPrompt({ model: 'OpenAI/GPT-4o', effort: 'HIGH' }), {
      provider: 'openai',
      model: 'gpt-4o',
      reasoning_effort: 'high',
    }),
    next,
  )
  assert.deepEqual(full, { kind: 'allow' })

  const bare = await gate(
    dispatchExec(modelPrompt({ model: 'GPT-4o' }), { provider: 'openai', model: 'gpt-4o' }),
    next,
  )
  assert.deepEqual(bare, { kind: 'allow' })

  const rows = h.runtime.readAudit().filter((entry) => entry.event === 'dispatch')
  assert.equal(rows.length, 2)
  for (const row of rows) assert.deepEqual(row.mismatches, [])
  assert.deepEqual(rows[0].declared, { model: 'OpenAI/GPT-4o', effort: 'high' })
  assert.deepEqual(rows[0].actual, { provider: 'openai', model: 'openai/gpt-4o', effort: 'high' })
})

test('routeModelCheck=enforce：不一致 deny、不调 next（routeGate=audit 也拦）', async (t) => {
  const h = mount(t, { config: { routeGate: 'audit', routeModelCheck: 'enforce' } })
  const gate = h.handlers.get('tools/pre-execute')
  let nextCalls = 0
  const decision = await gate(
    dispatchExec(modelPrompt({ model: 'deepseek/v4', effort: 'high' }), {
      provider: 'openai',
      model: 'gpt-4o',
      reasoning_effort: 'low',
    }),
    async () => {
      nextCalls += 1
      return { kind: 'allow' }
    },
  )
  assert.equal(decision.kind, 'deny')
  assert.match(decision.reason, /不一致/)
  assert.match(decision.reason, /routeModelCheck=enforce/)
  assert.match(decision.reason, /model 声明 deepseek\/v4/)
  assert.equal(nextCalls, 0)
  assert.equal(h.runtime.stats().deniedCount, 1)

  const row = h.runtime.readAudit().find((entry) => entry.event === 'dispatch')
  assert.ok(row)
  assert.equal(row.ok, false)
  assert.equal(row.denied, true)
  assert.equal(row.mismatches.length, 2)
})

test('routeModelCheck=enforce：对上就放行；未声明不算错', async (t) => {
  const h = mount(t, { config: { routeGate: 'enforce', routeModelCheck: 'enforce' } })
  const gate = h.handlers.get('tools/pre-execute')
  let nextCalls = 0
  const next = async () => {
    nextCalls += 1
    return { kind: 'allow' }
  }

  const matched = await gate(
    dispatchExec(modelPrompt({ model: 'openai/gpt-4o', effort: 'xhigh', scope: 'src/model/a/' }), {
      provider: 'openai',
      model: 'gpt-4o',
      reasoning_effort: 'xhigh',
    }),
    next,
  )
  assert.deepEqual(matched, { kind: 'allow' })

  const undeclared = await gate(
    dispatchExec(modelPrompt({ scope: 'src/model/b/' }), {
      provider: 'openai',
      model: 'gpt-4o',
      reasoning_effort: 'low',
    }),
    next,
  )
  assert.deepEqual(undeclared, { kind: 'allow' })
  assert.equal(nextCalls, 2)
  assert.equal(h.runtime.stats().deniedCount, 0)
})

test('routeModelCheck=enforce：声明了但实际参数缺失也 deny', async (t) => {
  const h = mount(t, { config: { routeModelCheck: 'enforce' } })
  const gate = h.handlers.get('tools/pre-execute')
  let nextCalls = 0
  const decision = await gate(
    dispatchExec(modelPrompt({ model: 'gpt-4o', effort: 'high' })),
    async () => {
      nextCalls += 1
      return { kind: 'allow' }
    },
  )
  assert.equal(decision.kind, 'deny')
  assert.match(decision.reason, /实际 缺失/)
  assert.equal(nextCalls, 0)

  const row = h.runtime.readAudit().find((entry) => entry.event === 'dispatch')
  assert.deepEqual(row.actual, { provider: null, model: null, effort: null })
  assert.deepEqual(row.mismatches.map((item) => item.field), ['model', 'effort'])
})

test('routeModelCheck=off：不核对 model/effort，dispatch 事件不带新字段', async (t) => {
  const h = mount(t, { config: { routeModelCheck: 'off' } })
  const gate = h.handlers.get('tools/pre-execute')
  let nextCalls = 0
  const decision = await gate(
    dispatchExec(modelPrompt({ model: 'deepseek/v4', effort: 'high' }), {
      provider: 'openai',
      model: 'gpt-4o',
      reasoning_effort: 'low',
    }),
    async () => {
      nextCalls += 1
      return { kind: 'allow' }
    },
  )
  assert.deepEqual(decision, { kind: 'allow' })
  assert.equal(nextCalls, 1)

  const row = h.runtime.readAudit().find((entry) => entry.event === 'dispatch')
  assert.ok(row)
  assert.equal('declared' in row, false)
  assert.equal('actual' in row, false)
  assert.equal('mismatches' in row, false)
})

test('未知子命令返回 error；close 无参数等于 close --idle', async (t) => {
  const h = mount(t)
  const unknown = await run(h, 'bogus', { id: 'root-1' })
  assert.equal(unknown.kind, 'error')
  assert.match(unknown.text, /未知子命令/)

  const idle = await run(h, 'close', { id: 'root-1' })
  assert.equal(idle.kind, 'success')
  assert.match(idle.text, /已归档空闲子代理 0 个/)
})

test('selfExecReadRun=enforce：deny 理由带窗口余量（当前窗口 X/Y、距释放约 N 分钟）', async (t) => {
  tempHome(t)
  let now = 1_000_000
  const runtime = createLeaderRuntime({
    now: () => now,
    config: { enabled: true, selfExecCheck: 'off', selfExecReadRun: 'enforce' },
  })
  t.after(() => runtime.dispose())

  const next = async () => ({ kind: 'allow' })
  const bash = (command) => ({ name: 'ops_bash', arguments: { command }, agent: { id: 'root-1' } })

  assert.deepEqual(await runtime.preExecute(bash('npm test'), next), { kind: 'allow' })
  now += 2 * 60_000 // 第二次在 2 分钟后
  assert.deepEqual(await runtime.preExecute(bash('npm run lint'), next), { kind: 'allow' })

  const denied = await runtime.preExecute(bash('npm run build'), next)
  assert.equal(denied.kind, 'deny')
  // 判定文案保持原样，追加窗口余量
  assert.match(denied.reason, /10 分钟窗口内自己跑 ≥3 个 run 动作/)
  assert.match(denied.reason, /当前窗口 2\/3 次已放行/)
  assert.match(denied.reason, /距释放约 8 分钟/)
  assert.equal(runtime.stats().deniesByGate['self-execution'], 1)
  assert.equal(runtime.stats().deniedCount, 1)

  // 被拒的调用不计数：重试余量不缩水
  const retried = await runtime.preExecute(bash('npm run build'), next)
  assert.equal(retried.kind, 'deny')
  assert.match(retried.reason, /当前窗口 2\/3 次已放行/)
  assert.match(retried.reason, /距释放约 8 分钟/)
  assert.equal(runtime.selfExecStats('root-1').runInWindow, 2)

  // 最早一次滑出窗口（2 + 8 = 10 分钟）后自动恢复
  now += 8 * 60_000
  assert.deepEqual(await runtime.preExecute(bash('npm run docs'), next), { kind: 'allow' })
})

test('OFF 总闸收窄（M12）：生命周期照记、审计行与自动归档仍静默', async (t) => {
  const h = mount(t, { config: { enabled: false, archiveOnComplete: true, reuseWindowMinutes: 0 } })
  h.handlers.get('subagent/start')({ runId: 'r-off', id: 'child-off', parentSessionId: 'root-off' })
  assert.equal(h.runtime.selfExecStats('root-off').exempt, true, 'OFF 期 start 照记派活豁免（重 ON 后不误拒）')
  h.handlers.get('subagent/end')({
    runId: 'r-off',
    id: 'child-off',
    parentSessionId: 'root-off',
    stopReason: 'completed',
  })
  h.handlers.get('session/disposed')({ id: 'root-off' })
  await new Promise((resolve) => setTimeout(resolve, 30))

  const events = h.runtime.readAudit().map((row) => row.event)
  for (const silent of ['subagent-start', 'subagent-end', 'session-disposed', 'archive']) {
    assert.equal(events.filter((name) => name === silent).length, 0, 'OFF 不写 ' + silent + ' 审计')
  }
  assert.equal(h.runtime.stats().activeCount, 0, 'start/end 配对后活跃计数收平')
  assert.equal(h.runtime.stats().totalActiveCount, 0)
  assert.equal(h.runtime.stats().trackedRuns, 1, 'M12：run 台账照记（end 后保留，等归档窗口）')
  assert.equal(h.runtime.stats().archivedCount, 0)
  assert.deepEqual(h.archived, [], 'OFF 不归档')
})

test('OFF 总闸：startup 自动扫描不归档；重新打开后同一台账仍会归档', async (t) => {
  const home = tempHome(t)
  mkdirSync(join(home, 'dsh-leader'), { recursive: true })
  writeFileSync(join(home, 'dsh-leader', 'runs.json'), JSON.stringify({
    version: 1,
    runs: [{
      id: 'stale-off',
      runId: 'r-stale-off',
      parentSessionId: 'root-1',
      lastActiveAt: Date.now() - 30 * 60_000,
    }],
  }))
  const calls = []
  const runtime = createLeaderRuntime({
    config: { enabled: false, archiveOnComplete: true, reuseWindowMinutes: 15 },
  })
  t.after(() => runtime.dispose())
  runtime.setWorkspaceRegistry({
    archiveSession: async (id) => {
      calls.push(id)
    },
  })

  const offScan = await runtime.waitForStartupScan()
  assert.deepEqual(calls, [], 'OFF 启动扫描不得调用 archiveSession')
  assert.equal(offScan.archived, 0)
  assert.equal(runtime.readAudit().filter((row) => row.event === 'archive').length, 0)

  runtime.patchConfig({ enabled: true })
  const onScan = await runtime.archiveIdle('startup', { persistedOnly: true, automatic: true })
  assert.deepEqual(calls, ['stale-off'], '重新打开后同一台账仍会归档')
  assert.equal(onScan.archived, 1)
})

test('OFF 总闸：/leader close --idle 是显式命令，仍会归档', async (t) => {
  const h = mount(t, { config: { archiveOnComplete: false, reuseWindowMinutes: 0 } })
  h.handlers.get('subagent/start')({ runId: 'r-cmd', id: 'child-cmd', parentSessionId: 'root-1' })
  h.handlers.get('subagent/end')({
    runId: 'r-cmd',
    id: 'child-cmd',
    parentSessionId: 'root-1',
    stopReason: 'completed',
  })
  h.runtime.patchConfig({ enabled: false })
  const result = await run(h, 'close --idle', { id: 'root-1' })
  assert.equal(result.kind, 'success')
  assert.deepEqual(h.archived, ['child-cmd'], '显式命令不受 OFF 总闸控制')
})

test('OFF 总闸：ON→OFF 后到达的 subagent/end 只清计数，不写审计、不归档', async (t) => {
  const h = mount(t, { config: { archiveOnComplete: true, reuseWindowMinutes: 0 } })
  h.handlers.get('subagent/start')({ runId: 'r-late', id: 'child-late', parentSessionId: 'root-late' })
  assert.equal(h.runtime.status('root-late', false).activeCount, 1, 'ON 时 start 正常记账')

  h.runtime.patchConfig({ enabled: false })
  h.handlers.get('subagent/end')({
    runId: 'r-late',
    id: 'child-late',
    parentSessionId: 'root-late',
    stopReason: 'completed',
  })
  await new Promise((resolve) => setTimeout(resolve, 30))

  const events = h.runtime.readAudit().map((row) => row.event)
  assert.equal(events.filter((name) => name === 'subagent-end').length, 0, 'OFF 期间不写 subagent-end')
  assert.equal(h.runtime.stats().activeCount, 0, '开关切换前已开始的 run 必须清掉 activeCount')
  assert.equal(h.runtime.stats().totalActiveCount, 0)
  assert.equal(h.runtime.stats().subagentEnds, 0, 'OFF 期间到达的 end 不计入统计')
  assert.deepEqual(h.archived, [], 'OFF 期间不自动归档')
})

test('OFF 总闸：timer 到点前关开关，自动归档二次判定取消', async (t) => {
  const h = mount(t, { config: { archiveOnComplete: true, reuseWindowMinutes: 0 } })
  h.handlers.get('subagent/start')({ runId: 'r-timer', id: 'child-timer', parentSessionId: 'root-timer' })
  h.handlers.get('subagent/end')({
    runId: 'r-timer',
    id: 'child-timer',
    parentSessionId: 'root-timer',
    stopReason: 'completed',
  })
  // timer 已挂上；在它到点前关掉开关，回调里的第二次 autoPathEnabled 应拦住归档。
  h.runtime.patchConfig({ enabled: false })
  await new Promise((resolve) => setTimeout(resolve, 30))

  assert.deepEqual(h.archived, [], 'timer 到点二次判定 OFF 不得归档')
  assert.equal(
    h.runtime.readAudit().filter((row) => row.event === 'archive').length,
    0,
    '取消的自动归档不写 archive 审计',
  )
})

test('OFF 总闸：team-retire 观察者不记审计、不自动归档', async (t) => {
  const h = mount(t, { config: { teamArchiveOnRetire: true } })
  h.handlers.get('session/event')({ id: 'lead-1' }, {
    type: 'team/member',
    data: { member: { name: 'worker-off', id: 'child-team-off' } },
  })
  h.runtime.patchConfig({ enabled: false })

  const post = h.handlers.get('tools/post-execute')
  const decision = await post(
    { name: 'agent_teams_remove_member', arguments: { name: 'worker-off' }, agent: { id: 'root-off' } },
    { isError: false },
    async () => ({ kind: 'accept' }),
  )
  await new Promise((resolve) => setTimeout(resolve, 25))

  assert.deepEqual(decision, { kind: 'accept' })
  assert.equal(h.runtime.readAudit().filter((row) => row.event === 'team-retire').length, 0)
  assert.deepEqual(h.archived, [], 'OFF 期间不自动归档退役成员')
})

test('M6 集成：从未开关的 OFF 会话（factory OFF + enforce）续派三通道全软拒', async (t) => {
  const h = mount(t, { config: { enabled: false, selfMode: 'enforce' } })
  const rootExec = (name, args) => ({ name, arguments: args, agent: { id: 's-off', session: { header: {} } } })
  const allowNext = async () => ({ kind: 'allow' })
  // 与 p8 探针 p1-p4 同口径：factory OFF 会话（无会话状态条目）也进 self 模式
  assert.equal((await h.runtime.preExecute(rootExec('subagent', { prompt: 'x' }), allowNext)).kind, 'deny')
  assert.equal((await h.runtime.preExecute(rootExec('send_message', { agent: 'a', message: '继续' }), allowNext)).kind, 'deny')
  assert.equal((await h.runtime.preExecute(rootExec('team_task_update', { task_id: 't', owner: 'm2' }), allowNext)).kind, 'deny')
  assert.equal((await h.runtime.preExecute(rootExec('run_code', { code: 'await tools.send_message({ agent: "a", message: "go" })' }), allowNext)).kind, 'deny')
  // 与 agent_teams_send_message 口径对齐：旧名同样拦
  assert.equal((await h.runtime.preExecute(rootExec('agent_teams_send_message', { agent: 'a' }), allowNext)).kind, 'deny')
})
