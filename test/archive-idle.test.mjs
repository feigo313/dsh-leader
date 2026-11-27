import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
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

/** 假 registry：只记录调用，便于断言次数与参数。 */
function fakeRegistry(calls) {
  return {
    archiveSession: async (id, options) => {
      calls.push({ id, stopActivity: options?.stopActivity === true })
    },
  }
}

function makeRuntime(t, clock) {
  const runtime = createLeaderRuntime({
    now: clock.now,
    config: { archiveOnComplete: false, reuseWindowMinutes: 15 },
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
