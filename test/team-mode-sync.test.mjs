import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../index.js'

/** 最小宿主桩：默认配置下 session/event 只有 keep-on 监听注册；agentTeams/agents 按需注入。 */
function mount(t, { config = {}, service, agent, agentsMissing = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-leader-team-mode-'))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = dir
  t.after(() => {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    rmSync(dir, { recursive: true, force: true })
  })

  const handlers = new Map()
  const ctx = {
    effect: (fn) => {
      const disposer = fn()
      return typeof disposer === 'function' ? disposer : () => {}
    },
    on: (event, handler) => {
      handlers.set(event, handler)
      return () => {}
    },
    get: (name) => (name === 'agentTeams' ? service : undefined),
    systemPrompt: { section: () => () => {} },
    webServer: { register: () => () => {} },
    inject: () => () => {},
  }
  if (!agentsMissing) ctx.agents = { get: (sessionId) => agent ?? { id: sessionId } }

  const runtime = apply(ctx, config)
  t.after(() => runtime.dispose())
  return { handlers, runtime }
}

const modeOff = (sessionId = 'root-1') => [
  { id: sessionId },
  { type: 'team/mode', data: { enabled: false } },
]

test('team/mode false + 插件 ON → setEnabled(根 agent, true)', (t) => {
  const calls = []
  const agent = { id: 'root-1' }
  const h = mount(t, {
    agent,
    service: { setEnabled: (a, enabled) => { calls.push([a, enabled]); return { ok: true } } },
  })
  assert.equal(h.runtime.sessionEnabled('root-1'), true)
  const handler = h.handlers.get('session/event')
  assert.equal(typeof handler, 'function')
  handler(...modeOff())
  assert.deepEqual(calls, [[agent, true]])
})

test('插件 OFF → 不调用 setEnabled', (t) => {
  const calls = []
  const h = mount(t, {
    config: { enabled: false },
    agent: { id: 'root-1' },
    service: { setEnabled: (...args) => calls.push(args) },
  })
  assert.equal(h.runtime.sessionEnabled('root-1'), false)
  h.handlers.get('session/event')(...modeOff())
  assert.equal(calls.length, 0)
})

test('team/mode true 与其它事件 → 不调用 setEnabled（不自激）', (t) => {
  const calls = []
  const h = mount(t, {
    agent: { id: 'root-1' },
    service: { setEnabled: (...args) => calls.push(args) },
  })
  const handler = h.handlers.get('session/event')
  handler({ id: 'root-1' }, { type: 'team/mode', data: { enabled: true } })
  handler({ id: 'root-1' }, { type: 'team/member', data: { member: { name: 'a', id: 'c' } } })
  assert.equal(calls.length, 0)
})

test('服务缺失 / 无 agents / setEnabled 抛错 → 吞掉降级不崩', (t) => {
  const missing = mount(t, { agent: { id: 'root-1' } })
  assert.doesNotThrow(() => missing.handlers.get('session/event')(...modeOff()))

  const noAgent = mount(t, {
    agentsMissing: true,
    service: { setEnabled: () => { throw new Error('should not be reached') } },
  })
  assert.doesNotThrow(() => noAgent.handlers.get('session/event')(...modeOff()))

  const boom = mount(t, {
    agent: { id: 'root-1' },
    service: { setEnabled: () => { throw new Error('TEAM_LEAD_REQUIRED') } },
  })
  assert.doesNotThrow(() => boom.handlers.get('session/event')(...modeOff()))
  assert.ok(boom.runtime.readAudit().some(
    (row) => row.event === 'degraded' && row.where === 'team-mode-keep-on',
  ))
})
