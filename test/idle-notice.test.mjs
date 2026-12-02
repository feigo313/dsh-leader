import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  IDLE_NOTICE_LINE,
  IDLE_NOTICE_WINDOW_MS,
  appendIdleNotice,
  idleNoticeState,
} from '../lib/idle-notice.js'
import { createLeaderRuntime } from '../index.js'

test('idleNoticeState：无活跃 + 宽限窗内刚结束 → 提醒', () => {
  const now = 1_000_000
  const state = { activeCount: 0, lastEndAt: now - 60_000 }
  const probe = idleNoticeState(state, { now })
  assert.equal(probe.idle, true)
  assert.equal(probe.active, false)
  assert.equal(probe.windowMs, IDLE_NOTICE_WINDOW_MS)
})

test('idleNoticeState：有活跃 / 窗已过 / 从未派活 → 静默', () => {
  const now = 1_000_000
  assert.equal(idleNoticeState({ activeCount: 2, lastEndAt: now - 1 }, { now }).idle, false)
  assert.equal(idleNoticeState({ activeCount: 0, lastEndAt: now - IDLE_NOTICE_WINDOW_MS - 1 }, { now }).idle, false)
  assert.equal(idleNoticeState({ activeCount: 0, lastEndAt: null }, { now }).idle, false)
  assert.equal(idleNoticeState(null, { now }).idle, false)
})

test('appendIdleNotice：不提醒逐字不变；提醒时空行分隔追加', () => {
  const base = 'contract body'
  assert.equal(appendIdleNotice(base, { activeCount: 1, lastEndAt: 0 }, { now: 60_000 }), base)
  assert.equal(appendIdleNotice(base, { activeCount: 0, lastEndAt: 30_000 }, { now: 60_000 }),
    base + '\n\n' + IDLE_NOTICE_LINE)
  // 空文本时提醒独立成文；宽限窗可注入
  assert.equal(appendIdleNotice('', { activeCount: 0, lastEndAt: 30_000 }, { now: 60_000 }), IDLE_NOTICE_LINE)
  assert.equal(appendIdleNotice(base, { activeCount: 0, lastEndAt: 0 }, { now: 30_000, windowMs: 10_000 }), base)
})

test('runtime：子代理回报唤醒的那一轮，合同尾部出现 idle 提醒；窗过期自动消失', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-leader-idle-'))
  const prev = process.env.DSH_HOME
  let now = 1_000_000
  process.env.DSH_HOME = dir
  try {
    await mkdir(join(dir, 'dsh-leader'), { recursive: true })
    const runtime = createLeaderRuntime({ ctx: {}, config: { enabled: true }, now: () => now })
    const context = { agent: { id: 'root-1', session: { header: {} } } }

    runtime.onSubagentStart({ id: 'child-1', parentSessionId: 'root-1', runId: 'r1' })
    const whileRunning = runtime.text(context)
    assert.doesNotMatch(whileRunning, /All lanes have ended/, '活跃期间不提醒')

    now += 5_000
    runtime.onSubagentEnd({ runId: 'r1', id: 'child-1', parentSessionId: 'root-1', stopReason: 'completed' })
    const afterEnd = runtime.text(context)
    assert.match(afterEnd, /All lanes have ended; re-examine the remaining work/, '刚收工那轮必须提醒')

    now += IDLE_NOTICE_WINDOW_MS + 1_000
    const later = runtime.text(context)
    assert.doesNotMatch(later, /All lanes have ended/, '宽限窗滑过后自动消失')
  } finally {
    if (prev === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prev
    await rm(dir, { recursive: true, force: true })
  }
})

test('runtime：从未派活的空闲会话永不提醒', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-leader-idle2-'))
  const prev = process.env.DSH_HOME
  process.env.DSH_HOME = dir
  try {
    await mkdir(join(dir, 'dsh-leader'), { recursive: true })
    const runtime = createLeaderRuntime({ ctx: {}, config: { enabled: true } })
    const text = runtime.text({ agent: { id: 'root-2', session: { header: {} } } })
    assert.doesNotMatch(text, /All lanes have ended/)
  } finally {
    if (prev === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prev
    await rm(dir, { recursive: true, force: true })
  }
})
