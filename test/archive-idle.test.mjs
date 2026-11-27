import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLeaderRuntime } from '../index.js'

/** 每个用例独立 $DSH_HOME，避免 audit / runs.json 串档。 */
function tempHome(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-leader-archive-'))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = dir
  t.after(() => {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

/** 可控时钟：只影响 lastActiveAt 判定，真实 setTimeout 不动。 */
function clockAt(start = 1_000_000) {
  let now = start
  return {
    now: () => now,
    advance: (minutes) => {
      now += minutes * 60_000
    },
  }
}

/** 真实等待：自动归档 timer 用真实 setTimeout。 */
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** 假 registry：只记录调用，便于断言次数与参数。 */
function fakeRegistry(calls) {
  return {
    archiveSession: async (id, options) => {
      calls.push({ id, stopActivity: options?.stopActivity === true })
    },
  }
}

function makeRuntime(t, clock, config = {}) {
  const runtime = createLeaderRuntime({
    now: clock.now,
    config: { archiveOnComplete: false, reuseWindowMinutes: 15, ...config },
  })
  t.after(() => runtime.dispose())
  return runtime
}

test('close --idle：窗口内不归档，超窗归档一次，再跑幂等', async (t) => {
  tempHome(t)
  const clock = clockAt()
  const calls = []
  const runtime = makeRuntime(t, clock)
  runtime.setWorkspaceRegistry(fakeRegistry(calls))
  await runtime.waitForStartupScan()

  runtime.onSubagentStart({ runId: 'r1', id: 'child-1', parentSessionId: 'root-1' })
  runtime.onSubagentEnd({ runId: 'r1', id: 'child-1', stopReason: 'completed' })

  clock.advance(5)
  const fresh = await runtime.runCommand({ rawInput: 'close --idle', agent: { id: 'root-1' } })
  assert.equal(fresh.kind, 'success')
  assert.match(fresh.text, /已归档空闲子代理 0 个/)
  assert.equal(calls.length, 0)

  clock.advance(11)
  const idle = await runtime.runCommand({ rawInput: 'close --idle', agent: { id: 'root-1' } })
  assert.equal(idle.kind, 'success')
  assert.match(idle.text, /已归档空闲子代理 1 个/)
  assert.deepEqual(calls.map((call) => call.id), ['child-1'])
  assert.equal(calls[0].stopActivity, true, '归档必须带 stopActivity')

  // 裸 close 同义；已归档的记录不再重复调用
  const again = await runtime.runCommand({ rawInput: 'close', agent: { id: 'root-1' } })
  assert.equal(again.kind, 'success')
  assert.equal(calls.length, 1)
})

test('close --idle：运行中的子代理不归档', async (t) => {
  tempHome(t)
  const clock = clockAt()
  const calls = []
  const runtime = makeRuntime(t, clock)
  runtime.setWorkspaceRegistry(fakeRegistry(calls))
  await runtime.waitForStartupScan()

  runtime.onSubagentStart({ runId: 'r-live', id: 'child-live', parentSessionId: 'root-1' })
  clock.advance(30)
  const result = await runtime.runCommand({ rawInput: 'close --idle', agent: { id: 'root-1' } })
  assert.match(result.text, /已归档空闲子代理 0 个/)
  assert.equal(calls.length, 0)
})

test('启动扫描：台账里超窗的归档、窗口内不动、缺 id 记 degraded 跳过', async (t) => {
  const home = tempHome(t)
  const clock = clockAt()
  mkdirSync(join(home, 'dsh-leader'), { recursive: true })
  writeFileSync(join(home, 'dsh-leader', 'runs.json'), JSON.stringify({
    version: 1,
    runs: [
      { id: 'stale-1', runId: 'r-old', lastActiveAt: clock.now() - 20 * 60_000 },
      { id: 'fresh-1', runId: 'r-new', lastActiveAt: clock.now() - 2 * 60_000 },
      { id: null, runId: 'r-noid', lastActiveAt: clock.now() - 30 * 60_000 },
    ],
  }))

  const calls = []
  const runtime = makeRuntime(t, clock)
  runtime.setWorkspaceRegistry(fakeRegistry(calls))
  const result = await runtime.waitForStartupScan()

  assert.deepEqual(calls.map((call) => call.id), ['stale-1'])
  assert.equal(calls[0].stopActivity, true)
  assert.equal(result.archived, 1)
  assert.equal(result.unresolved, 1)
  const degraded = runtime.readAudit()
    .filter((row) => row.event === 'degraded' && row.where === 'archive-idle-unresolved')
  assert.equal(degraded.length, 1, '缺 session id 必须记 degraded 而不是猜')

  // 已归档的 stale-1 从台账移除：再扫一次不重复调用
  await runtime.archiveIdle('startup-again')
  assert.equal(calls.length, 1)
  // 窗口内的 fresh-1 仍在内存里，等超窗后才归档
  clock.advance(14)
  await runtime.archiveIdle('startup-later')
  assert.deepEqual(calls.map((call) => call.id), ['stale-1', 'fresh-1'])
})

test('registry 缺失：close --idle 不抛，如实报失败并记 degraded', async (t) => {
  tempHome(t)
  const clock = clockAt()
  const runtime = makeRuntime(t, clock)

  runtime.onSubagentStart({ runId: 'r1', id: 'child-1', parentSessionId: 'root-1' })
  runtime.onSubagentEnd({ runId: 'r1', id: 'child-1', stopReason: 'completed' })
  clock.advance(20)

  const result = await runtime.runCommand({ rawInput: 'close --idle', agent: { id: 'root-1' } })
  assert.equal(result.kind, 'success')
  assert.match(result.text, /已归档空闲子代理 0 个/)
  assert.match(result.text, /失败 1 个/)
  assert.ok(runtime.readAudit()
    .some((row) => row.event === 'degraded' && row.where === 'archive-unavailable'))
})

test('F2 自动归档后再 close --idle 不重复调用（统计不虚高）', async (t) => {
  tempHome(t)
  const clock = clockAt()
  const calls = []
  const runtime = makeRuntime(t, clock, { archiveOnComplete: true, reuseWindowMinutes: 0 })
  runtime.setWorkspaceRegistry(fakeRegistry(calls))
  await runtime.waitForStartupScan()

  runtime.onSubagentStart({ runId: 'r-auto', id: 'child-auto', parentSessionId: 'root-1' })
  runtime.onSubagentEnd({ runId: 'r-auto', id: 'child-auto', stopReason: 'completed' })
  await wait(40)
  assert.deepEqual(calls.map((call) => call.id), ['child-auto'], '自动 timer 只归档一次')

  const idle = await runtime.runCommand({ rawInput: 'close --idle', agent: { id: 'root-1' } })
  assert.equal(idle.kind, 'success')
  assert.match(idle.text, /已归档空闲子代理 0 个/)
  assert.deepEqual(
    calls.map((call) => call.id),
    ['child-auto'],
    '自动归档后 close --idle 不能再调 archiveSession',
  )
  assert.equal(runtime.stats().archivedCount, 1, 'archivedCount 只算真实新归档')
  assert.equal(runtime.readAudit().filter((row) => row.event === 'archive').length, 1)
})

test('F2 手动 close 撤销已挂 timer：窗口到点不二次归档', async (t) => {
  tempHome(t)
  const clock = clockAt()
  const calls = []
  // 0.01 分钟 = 600ms：留出足够宽裕的「手动 close → 原 timer 到点」真实等待窗口，避免慢机抖动。
  const runtime = makeRuntime(t, clock, { archiveOnComplete: true, reuseWindowMinutes: 0.01 })
  runtime.setWorkspaceRegistry(fakeRegistry(calls))
  await runtime.waitForStartupScan()

  runtime.onSubagentStart({ runId: 'r-manual', id: 'child-manual', parentSessionId: 'root-1' })
  runtime.onSubagentEnd({ runId: 'r-manual', id: 'child-manual', stopReason: 'completed' })

  await wait(10)
  const manual = await runtime.runCommand({ rawInput: 'close child-manual', agent: { id: 'root-1' } })
  assert.equal(manual.kind, 'success')
  assert.deepEqual(calls.map((call) => call.id), ['child-manual'])

  await wait(650)
  assert.deepEqual(
    calls.map((call) => call.id),
    ['child-manual'],
    '手动 close 后原 timer 必须已被 clearTimeout',
  )
  assert.equal(runtime.stats().archivedCount, 1)
  const archives = runtime.readAudit().filter((row) => row.event === 'archive' && row.childId === 'child-manual')
  assert.equal(archives.length, 1)
  assert.equal(archives[0].trigger, 'command')
})

test('F2 启动扫描与已归档集合不重复：再 close / 再扫都不打宿主', async (t) => {
  const home = tempHome(t)
  const clock = clockAt()
  mkdirSync(join(home, 'dsh-leader'), { recursive: true })
  writeFileSync(join(home, 'dsh-leader', 'runs.json'), JSON.stringify({
    version: 1,
    runs: [
      { id: 'stale-a', runId: 'r-old-a', lastActiveAt: clock.now() - 20 * 60_000 },
      { id: 'stale-b', runId: 'r-old-b', lastActiveAt: clock.now() - 20 * 60_000 },
    ],
  }))

  const calls = []
  const runtime = makeRuntime(t, clock)
  runtime.setWorkspaceRegistry(fakeRegistry(calls))
  const scan = await runtime.waitForStartupScan()
  assert.equal(scan.archived, 2)
  assert.deepEqual(calls.map((call) => call.id).sort(), ['stale-a', 'stale-b'])

  // 已归档集合命中：手动再 close 同 id 只返回 deduped，不再调宿主
  const deduped = await runtime.archiveChild('stale-a', 'probe')
  assert.equal(deduped.ok, true)
  assert.equal(deduped.deduped, true)
  assert.equal(calls.length, 2)

  // 再扫一遍（persistedOnly）不重复归档
  const second = await runtime.archiveIdle('startup-again', { persistedOnly: true })
  assert.equal(second.archived, 0)
  assert.equal(calls.length, 2)

  // 归档成功的行已从 runs.json 清掉：下次进程启动扫描不会再碰到
  const persisted = JSON.parse(readFileSync(join(home, 'dsh-leader', 'runs.json'), 'utf8'))
  assert.deepEqual(persisted.runs, [])
})

test('F2 并发归档撞车：同一 childId 只调一次 archiveSession', async (t) => {
  tempHome(t)
  const clock = clockAt()
  const calls = []
  let release = () => {}
  const gate = new Promise((resolve) => {
    release = resolve
  })
  const runtime = makeRuntime(t, clock)
  runtime.setWorkspaceRegistry({
    archiveSession: async (id) => {
      calls.push(id)
      await gate
    },
  })
  await runtime.waitForStartupScan()

  const first = runtime.archiveChild('child-race', 'auto')
  const second = runtime.archiveChild('child-race', 'command')
  await wait(10)
  assert.deepEqual(calls, ['child-race'], '并发归档必须收敛为一次宿主调用')
  release()
  const [a, b] = await Promise.all([first, second])
  assert.equal(a.ok, true)
  assert.equal(b.ok, true)
  assert.equal(b.deduped, true)
  assert.equal(runtime.stats().archivedCount, 1)
  assert.equal(runtime.readAudit().filter((row) => row.event === 'archive').length, 1)
})
