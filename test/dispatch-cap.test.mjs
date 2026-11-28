import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply, createLeaderRuntime } from '../index.js'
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

test('enforce：设置软限额 8 后第 9 个新建派活被拒，理由给出复用/关闭出路', async (t) => {
  const h = harness(t, { concurrencyLimit: CAP })
  for (let n = 1; n <= CAP; n += 1) start(h, n)

  const { decision, nextCalls } = await gate(h)
  assert.equal(decision.kind, 'deny')
  assert.equal(nextCalls, 0, '被拒时不得继续派发')
  assert.match(decision.reason, /软限额 8/)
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

test('不设置（null）：活跃再多也不拦，走原版 dsh', async (t) => {
  const h = harness(t, { concurrencyLimit: null })
  for (let n = 1; n <= 32; n += 1) start(h, n)
  const { decision, nextCalls } = await gate(h)
  assert.deepEqual(decision, { kind: 'allow' })
  assert.equal(nextCalls, 1)
  assert.equal(h.runtime.stats().deniedCount, 0)
  assert.equal(h.runtime.readAudit().filter((e) => e.event === 'dispatch-cap').length, 0)
})

test('audit：达到上限只记账、照常放行', async (t) => {
  const h = harness(t, { dispatchCapMode: 'audit', concurrencyLimit: CAP })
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
  const h = harness(t, { concurrencyLimit: CAP })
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
  const h = harness(t, { concurrencyLimit: CAP })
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
  const h = harness(t, { concurrencyLimit: CAP })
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

/** 直连运行期（可注入假时钟）：W3 的 5s 重探与 concurrencyLimit 的 clamp 都要可控时间。 */
function runtimeHarness(t, { settings, config = {}, now } = {}) {
  tempHome(t)
  const ctx = { get: (name) => (name === 'settings' ? settings : undefined) }
  const runtime = createLeaderRuntime({
    ctx,
    config: { routeGate: 'off', selfExecCheck: 'off', selfExecReadRun: 'off', archiveOnComplete: false, ...config },
    now,
  })
  t.after(() => runtime.dispose())
  return runtime
}

/** 直连 pre-execute 门禁。 */
async function gateRuntime(runtime, args = { prompt: '干活' }) {
  let nextCalls = 0
  const decision = await runtime.preExecute(
    { name: 'subagent', arguments: args, agent: { id: ROOT } },
    async () => {
      nextCalls += 1
      return { kind: 'allow' }
    },
  )
  return { decision, nextCalls }
}

test('W3：宿主上限 5 秒内复用、超过 5 秒重探并跟随新值', (t) => {
  let stamp = 1_800_000_000_000
  let value = 8
  const settings = { describe: () => [{ ns: 'subagent', value: { maxActiveSubagents: value } }] }
  const runtime = runtimeHarness(t, { settings, now: () => stamp })
  assert.deepEqual(runtime.dispatchCapInfo(), { limit: 8, source: 'host-settings', configured: 8 })

  value = 4
  stamp += 4_000
  assert.equal(runtime.dispatchCapInfo().limit, 8, '5s 内沿用上一次结果')
  stamp += 1_500
  assert.equal(runtime.dispatchCapInfo().limit, 4, '超过 5s 重探，跟随宿主新值')
  assert.equal(runtime.dispatchCapInfo().source, 'host-settings')
})

test('W3：宿主值由可读变读不到 → 回退 config 镜像并只记一次 degraded', (t) => {
  let stamp = 1_800_000_000_000
  let readable = true
  const settings = {
    describe: () => {
      if (!readable) throw new Error('gone')
      return [{ ns: 'subagent', value: { maxActiveSubagents: 4 } }]
    },
  }
  const runtime = runtimeHarness(t, { settings, now: () => stamp })
  assert.equal(runtime.dispatchCapInfo().limit, 4)

  readable = false
  stamp += 6_000
  assert.deepEqual(runtime.dispatchCapInfo(), { limit: 8, source: 'config', configured: 8 })
  stamp += 6_000
  assert.equal(runtime.dispatchCapInfo().source, 'config', '持续读不到就一直回退镜像值')

  const rows = () => runtime.readAudit()
    .filter((row) => row.event === 'degraded' && row.where === 'dispatch-cap-host')
  assert.equal(rows().length, 1, '同一段「丢失」只记一次 degraded')

  readable = true
  stamp += 6_000
  assert.equal(runtime.dispatchCapInfo().limit, 4, '恢复后重新采用宿主真值')
  assert.equal(runtime.dispatchCapInfo().source, 'host-settings')
})

test('W3：宿主 settings 一直读不到不算降级（不刷 degraded）', (t) => {
  const runtime = runtimeHarness(t, { settings: undefined, now: () => 1_800_000_000_000 })
  assert.deepEqual(runtime.dispatchCapInfo(), { limit: 8, source: 'config', configured: 8 })
  assert.equal(runtime.readAudit().filter((row) => row.where === 'dispatch-cap-host').length, 0,
    '从未读到过就不是「降级」')
})

test('concurrencyLimit：设置值直接作为软限额，不按宿主上限 clamp', async (t) => {
  const settings = { describe: () => [{ ns: 'subagent', value: { maxActiveSubagents: 8 } }] }
  const runtime = runtimeHarness(t, { settings, config: { concurrencyLimit: 3 } })
  assert.deepEqual(runtime.dispatchCapInfo(), { limit: 3, source: 'host-settings', configured: 8 })
  assert.equal(runtime.dispatchCapDetail().pluginLimit, 3)
  assert.equal(runtime.dispatchCapDetail().hostLimit, 8)
  assert.equal(runtime.dispatchCapDetail().clamped, false)
  assert.equal(runtime.dispatchCapDetail().soft, true)

  for (let n = 1; n <= 3; n += 1) {
    runtime.onSubagentStart({ runId: 'run-' + n, id: 'child-' + n, parentSessionId: ROOT })
  }
  const { decision, nextCalls } = await gateRuntime(runtime)
  assert.equal(decision.kind, 'deny')
  assert.equal(nextCalls, 0)
  assert.match(decision.reason, /软限额 3/)
})

test('concurrencyLimit：高于宿主上限不 clamp，宿主上限只作提示', async (t) => {
  const settings = { describe: () => [{ ns: 'subagent', value: { maxActiveSubagents: 4 } }] }
  const runtime = runtimeHarness(t, { settings, config: { concurrencyLimit: 32 } })
  const detail = runtime.dispatchCapDetail()
  assert.equal(detail.hostLimit, 4)
  assert.equal(detail.pluginLimit, 32)
  assert.equal(detail.effective, 32, '不按宿主上限封顶')
  assert.equal(detail.clamped, false)
  assert.deepEqual(runtime.dispatchCapInfo(), { limit: 32, source: 'host-settings', configured: 8 })

  // 8 个活跃低于插件限额 32 → 不拦（宿主会拦，但插件不重复拦）。
  for (let n = 1; n <= 8; n += 1) {
    runtime.onSubagentStart({ runId: 'run-' + n, id: 'child-' + n, parentSessionId: ROOT })
  }
  assert.deepEqual((await gateRuntime(runtime)).decision, { kind: 'allow' })
})

test('concurrencyLimit：宿主上限变化不影响插件软限额', (t) => {
  let stamp = 1_800_000_000_000
  let value = 8
  const settings = { describe: () => [{ ns: 'subagent', value: { maxActiveSubagents: value } }] }
  const runtime = runtimeHarness(t, { settings, config: { concurrencyLimit: 3 }, now: () => stamp })
  assert.equal(runtime.dispatchCapInfo().limit, 3)

  value = 2
  stamp += 6_000
  assert.equal(runtime.dispatchCapInfo().limit, 3, '宿主降到 2 → 插件软限额仍是 3')
  assert.equal(runtime.dispatchCapDetail().hostLimit, 2)
  assert.equal(runtime.dispatchCapDetail().clamped, false)

  value = 32
  stamp += 6_000
  assert.equal(runtime.dispatchCapInfo().limit, 3, '宿主调大 → 仍受插件限额 3 约束')
  assert.equal(runtime.dispatchCapDetail().clamped, false)
})

test('concurrencyLimit：默认 null = 不设置（不拦）；非法值回落 null', () => {
  assert.equal(DEFAULT_CONFIG.concurrencyLimit, null)
  assert.equal(normalizeConfig({}).concurrencyLimit, null)
  assert.equal(normalizeConfig({ concurrencyLimit: 6 }).concurrencyLimit, 6)
  for (const bad of [0, -1, 1.5, '4', 4097, true]) {
    assert.equal(normalizeConfig({ concurrencyLimit: bad }).concurrencyLimit, null, String(bad))
  }
  assert.equal(normalizeConfig({ concurrencyLimit: 4096 }).concurrencyLimit, 4096)
})

test('运行期配置热生效：PATCH 上限 2 + audit 记账，再切 enforce 即拒', async (t) => {
  const h = harness(t)
  const patched = h.runtime.patchConfig({ concurrencyLimit: 2, dispatchCapMode: 'audit' })
  assert.equal(patched.ok, true)
  assert.equal(patched.config.concurrencyLimit, 2)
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
  assert.match(result.text, /派活上限：8（audit：只记账；来源：配置文件；插件不设限）/)
})

test('宿主 settings 可读但不设插件限额：不拦；设置软限额 4 则按 4 拦', async (t) => {
  const settings = { describe: () => [{ ns: 'subagent', value: { maxActiveSubagents: 4 } }] }
  const h = harness(t, { concurrencyLimit: 4 }, { settings })
  assert.deepEqual(h.runtime.dispatchCapInfo(), { limit: 4, source: 'host-settings', configured: 8 })

  for (let n = 1; n <= 4; n += 1) start(h, n)
  const denied = await gate(h)
  assert.equal(denied.decision.kind, 'deny')
  assert.match(denied.decision.reason, /软限额 4/)
  const row = h.runtime.readAudit().find((entry) => entry.event === 'dispatch-cap')
  assert.equal(row.limit, 4)
  assert.equal(row.capSource, 'host-settings')
  assert.equal(row.configuredLimit, 8)
})

test('插件软限额独立于宿主上限：宿主值变化不影响门禁', async (t) => {
  const h = harness(t, { concurrencyLimit: 2 }, {
    settings: { describe: () => [{ ns: 'subagent', value: { maxActiveSubagents: 4 } }] },
  })
  assert.equal(h.runtime.patchConfig({ maxActiveSubagents: 1 }).ok, true)
  assert.equal(h.runtime.dispatchCapInfo().limit, 2)
  for (let n = 1; n <= 2; n += 1) start(h, n)
  assert.equal((await gate(h)).decision.kind, 'deny')
})

test('宿主 settings 读不到 / 非法：展示回退 config 镜像；不设插件限额则不拦', async (t) => {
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
    assert.equal((await gate(h)).decision.kind, 'allow')
  }
})
