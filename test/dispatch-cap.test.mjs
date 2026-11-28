import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../index.js'
import { DEFAULT_CONFIG, normalizeConfig } from '../lib/config.js'

const ROOT = 'root-1'
const CAP = 8

/** 每个用例独立 $DSH_HOME，避免 audit / 会话状态串档。 */
function tempHome(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-leader-cap-'))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = dir
  t.after(() => {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

/** 最小 stub ctx；默认关掉 routeGate / 自执行两条线，只留派活上限这一道门。 */
function harness(t, config = {}, extras = {}) {
  tempHome(t)
  const handlers = new Map()
  const commands = []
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
    commands: { register: (definition) => {
      commands.push(definition)
      return () => {}
    } },
  }
  ctx.inject = (deps, callback) => {
    if (deps.every((dep) => ctx[dep] !== undefined && ctx[dep] !== null)) callback(ctx)
    return () => {}
  }
  if (extras.settings) {
    ctx.get = (name) => (name === 'settings' ? extras.settings : undefined)
  }
  const runtime = apply(ctx, {
    routeGate: 'off',
    selfExecCheck: 'off',
    selfExecReadRun: 'off',
    archiveOnComplete: false,
    ...config,
  })
  t.after(() => runtime.dispose())
  return { handlers, commands, runtime }
}

const start = (h, n, parent = ROOT) =>
  h.handlers.get('subagent/start')({ runId: 'run-' + n, id: 'child-' + n, parentSessionId: parent })

const end = (h, n, parent = ROOT) =>
  h.handlers.get('subagent/end')({
    runId: 'run-' + n,
    id: 'child-' + n,
    parentSessionId: parent,
    stopReason: 'completed',
  })

/** 走真实 pre-execute 入口；返回决定与 next 调用次数。 */
async function gate(h, { tool = 'subagent', session = ROOT, args = { prompt: '干活' } } = {}) {
  const handler = h.handlers.get('tools/pre-execute')
  assert.equal(typeof handler, 'function', 'pre-execute 应已注册')
  let nextCalls = 0
  const decision = await handler(
    { name: tool, arguments: args, agent: { id: session } },
    async () => {
      nextCalls += 1
      return { kind: 'allow' }
    },
  )
  return { decision, nextCalls }
}

test('默认上限 8（镜像宿主）、dispatchCapMode=enforce，非法值回落', () => {
  assert.equal(DEFAULT_CONFIG.maxActiveSubagents, 8)
  assert.equal(DEFAULT_CONFIG.dispatchCapMode, 'enforce')
  const cfg = normalizeConfig({})
  assert.equal(cfg.maxActiveSubagents, 8)
  assert.equal(cfg.dispatchCapMode, 'enforce')
  assert.equal(normalizeConfig({ dispatchCapMode: ' AUDIT ' }).dispatchCapMode, 'audit')
  assert.equal(normalizeConfig({ dispatchCapMode: 'Enforce' }).dispatchCapMode, 'enforce')
  for (const bad of ['off', 'bogus', '', 1, null, true, ['audit']]) {
    assert.equal(normalizeConfig({ dispatchCapMode: bad }).dispatchCapMode, 'enforce', String(bad))
  }
})

test('enforce：达到上限后第 9 个新建派活被拒，理由给出复用/关闭出路', async (t) => {
  const h = harness(t)
  for (let n = 1; n <= CAP; n += 1) start(h, n)

  const { decision, nextCalls } = await gate(h)
  assert.equal(decision.kind, 'deny')
  assert.equal(nextCalls, 0, '被拒时不得继续派发')
  assert.match(decision.reason, /已达上限 8/)
  assert.match(decision.reason, /send_message/)
  assert.match(decision.reason, /\/leader close/)
  assert.match(decision.reason, /\/leader reset 不适用此门/)
  assert.equal(h.runtime.stats().deniedCount, 1)

  const row = h.runtime.readAudit().find((entry) => entry.event === 'dispatch-cap')
  assert.ok(row, '应记 dispatch-cap 事件')
  assert.equal(row.gate, 'enforce')
  assert.equal(row.denied, true)
  assert.equal(row.active, 8)
  assert.equal(row.limit, 8)
  assert.equal(row.session, ROOT)
  assert.equal(row.tool, 'subagent')
})

test('audit：达到上限只记账、照常放行', async (t) => {
  const h = harness(t, { dispatchCapMode: 'audit' })
  for (let n = 1; n <= CAP; n += 1) start(h, n)

  const { decision, nextCalls } = await gate(h, { tool: 'subagent_fork' })
  assert.deepEqual(decision, { kind: 'allow' })
  assert.equal(nextCalls, 1)
  assert.equal(h.runtime.stats().deniedCount, 0)

  const row = h.runtime.readAudit().find((entry) => entry.event === 'dispatch-cap')
  assert.ok(row)
  assert.equal(row.gate, 'audit')
  assert.equal(row.denied, false)
  assert.equal(row.ok, true)
  assert.equal(row.tool, 'subagent_fork')
})

test('三个派活工具都在门内，send_message 复用不受限', async (t) => {
  const h = harness(t)
  for (let n = 1; n <= CAP; n += 1) start(h, n)

  for (const tool of ['subagent', 'subagent_fork', 'subagent_omp']) {
    const { decision } = await gate(h, { tool })
    assert.equal(decision.kind, 'deny', tool + ' 应被拦')
  }

  const reused = await gate(h, { tool: 'send_message', args: { to: 'worker-1', content: '继续' } })
  assert.deepEqual(reused.decision, { kind: 'allow' })
  assert.equal(reused.nextCalls, 1)
  const capRows = h.runtime.readAudit().filter((entry) => entry.event === 'dispatch-cap')
  assert.equal(capRows.length, 3, 'send_message 不应产生 dispatch-cap 事件')
})

test('subagent/end 释放名额；重复 end 不会多放一个', async (t) => {
  const h = harness(t)
  for (let n = 1; n <= CAP; n += 1) start(h, n)
  assert.equal((await gate(h)).decision.kind, 'deny')

  end(h, 1)
  const freed = await gate(h)
  assert.deepEqual(freed.decision, { kind: 'allow' })
  assert.equal(freed.nextCalls, 1)

  start(h, 9) // 放行后真实派活补回第 8 个
  end(h, 1) // 重复 end：不计、不重复释放
  assert.equal(h.runtime.status(ROOT, true).activeCount, 8)
  assert.equal((await gate(h)).decision.kind, 'deny')
})

test('活跃计数按 parentSessionId 过滤：别的会话不占本会话名额', async (t) => {
  const h = harness(t)
  for (let n = 1; n <= CAP; n += 1) start(h, n, 'other-root')

  const mine = await gate(h)
  assert.deepEqual(mine.decision, { kind: 'allow' }, 'other-root 的活跃不该计入 root-1')
  assert.equal(mine.nextCalls, 1)
  assert.equal(h.runtime.status(ROOT, true).activeCount, 0)
  assert.equal(h.runtime.status('other-root', true).activeCount, 8)

  for (let n = 100; n < 100 + CAP; n += 1) start(h, n, ROOT)
  assert.equal((await gate(h)).decision.kind, 'deny')
})

test('宿主未带 parentSessionId 的 start 不占任何会话名额（已知依赖）', async (t) => {
  const h = harness(t)
  for (let n = 1; n <= CAP + 1; n += 1) {
    h.handlers.get('subagent/start')({ runId: 'anon-' + n, id: 'anon-child-' + n })
  }
  // 口径依赖宿主事件里的 parentSessionId；缺失时无法归属，门禁不会误拦。
  assert.deepEqual((await gate(h)).decision, { kind: 'allow' })
})

test('运行期配置热生效：PATCH 上限 2 + audit 记账，再切 enforce 即拒', async (t) => {
  const h = harness(t)
  const patched = h.runtime.patchConfig({ maxActiveSubagents: 2, dispatchCapMode: 'audit' })
  assert.equal(patched.ok, true)
  assert.equal(patched.config.maxActiveSubagents, 2)
  assert.equal(patched.config.dispatchCapMode, 'audit')

  start(h, 1)
  start(h, 2)
  const audited = await gate(h)
  assert.deepEqual(audited.decision, { kind: 'allow' })
  assert.equal(audited.nextCalls, 1)
  assert.equal(h.runtime.readAudit().find((entry) => entry.event === 'dispatch-cap').gate, 'audit')

  assert.equal(h.runtime.patchConfig({ dispatchCapMode: 'enforce' }).ok, true)
  assert.equal((await gate(h)).decision.kind, 'deny')
})

test('/leader status 显示派活上限与当前模式', async (t) => {
  const h = harness(t, { dispatchCapMode: 'audit' })
  start(h, 1)
  const definition = h.commands[0]
  const result = await definition.handler({
    rawInput: 'status',
    agent: { id: ROOT },
    signal: new AbortController().signal,
  })
  assert.equal(result.kind, 'success')
  assert.match(result.text, /派活上限：8（audit：只记账；来源：配置文件）/)
})

test('宿主 settings 可读：生效上限用宿主值 4（优先于 config 8）', async (t) => {
  const h = harness(t, {}, {
    settings: { describe: () => [{ ns: 'subagent', value: { maxActiveSubagents: 4 } }] },
  })
  assert.deepEqual(h.runtime.dispatchCapInfo(), { limit: 4, source: 'host-settings', configured: 8 })

  for (let n = 1; n <= 4; n += 1) start(h, n)
  const denied = await gate(h)
  assert.equal(denied.decision.kind, 'deny')
  assert.match(denied.decision.reason, /已达上限 4/)
  assert.match(denied.decision.reason, /宿主设置/)
  const row = h.runtime.readAudit().find((entry) => entry.event === 'dispatch-cap')
  assert.equal(row.limit, 4)
  assert.equal(row.capSource, 'host-settings')
  assert.equal(row.configuredLimit, 8)
})

test('宿主值优先于 config 补丁：PATCH 到 2 也不改变生效上限', async (t) => {
  const h = harness(t, {}, {
    settings: { describe: () => [{ ns: 'subagent', value: { maxActiveSubagents: 4 } }] },
  })
  assert.equal(h.runtime.patchConfig({ maxActiveSubagents: 2 }).ok, true)
  assert.equal(h.runtime.dispatchCapInfo().limit, 4)
  for (let n = 1; n <= 3; n += 1) start(h, n)
  assert.equal((await gate(h)).decision.kind, 'allow')
  start(h, 4)
  assert.equal((await gate(h)).decision.kind, 'deny')
})

test('宿主 settings 读不到 / 非法：回退 config.maxActiveSubagents（默认 8）', async (t) => {
  const cases = [
    undefined,
    { describe: () => { throw new Error('boom') } },
    { describe: () => 'not-an-array' },
    { describe: () => [{ ns: 'other', value: { maxActiveSubagents: 4 } }] },
    { describe: () => [{ ns: 'subagent', value: { maxActiveSubagents: 0 } }] },
    { describe: () => [{ ns: 'subagent', value: { maxActiveSubagents: '4' } }] },
    { describe: () => [{ ns: 'subagent', value: {} }] },
  ]
  for (const settings of cases) {
    const h = harness(t, {}, { settings })
    assert.equal(h.runtime.dispatchCapInfo().source, 'config')
    assert.equal(h.runtime.dispatchCapInfo().limit, 8)
    for (let n = 1; n <= 8; n += 1) start(h, n)
    assert.equal((await gate(h)).decision.kind, 'deny')
  }
})
