import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../index.js'

/**
 * 最小宿主桩。agents 只经 ctx.get('agents', false) 暴露；agentsGetterThrows 用来复现
 * cordis 「未 inject 时读 ctx.agents 直接抛」的真实故障。section 捕获后可模拟首次拼装。
 */
function mount(t, { config = {}, service, agent, agentsService, agentsMissing = false, agentsGetterThrows = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-leader-team-mode-'))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = dir
  t.after(() => {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    rmSync(dir, { recursive: true, force: true })
  })

  const handlers = new Map()
  let section = null
  if (!agentsMissing && agentsService === undefined) {
    agentsService = { get: (sessionId) => agent ?? { id: sessionId } }
  }
  const ctx = {
    effect: (fn) => {
      const disposer = fn()
      return typeof disposer === 'function' ? disposer : () => {}
    },
    on: (event, handler) => {
      handlers.set(event, handler)
      return () => {}
    },
    get: (name) => {
      if (name === 'agentTeams') return service
      if (name === 'agents') return agentsService
      return undefined
    },
    systemPrompt: { section: (definition) => { section = definition; return () => {} } },
    webServer: { register: () => () => {} },
    inject: () => () => {},
  }
  if (agentsGetterThrows) {
    Object.defineProperty(ctx, 'agents', {
      configurable: true,
      get() { throw new Error('cannot get property "agents" without inject') },
    })
  }

  const runtime = apply(ctx, config)
  t.after(() => runtime.dispose())
  return { handlers, section, runtime }
}

const modeOff = (sessionId = 'root-1') => [
  { id: sessionId },
  { type: 'team/mode', data: { enabled: false } },
]
const rootContext = () => ({
  agent: { id: 'root-1', session: { id: 'root-1' } },
  scope: { session: { id: 'root-1' } },
})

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

test('ctx.agents 未 inject 抛错时仍经 ctx.get("agents") 拿到 agent 并纠正', (t) => {
  const calls = []
  const agent = { id: 'root-1' }
  const h = mount(t, {
    agent,
    agentsGetterThrows: true,
    service: {
      isEnabled: () => false,
      setEnabled: (a, enabled) => { calls.push([a, enabled]); return { ok: true } },
    },
  })
  assert.doesNotThrow(() => h.handlers.get('session/event')(...modeOff()))
  assert.deepEqual(calls, [[agent, true]])
  assert.equal(h.runtime.readAudit().some(
    (row) => row.event === 'degraded' && row.where === 'team-mode-keep-on',
  ), false)
})

test('初始态无 team/mode 事件：根会话首次拼装 system prompt 即推 ON（幂等）', (t) => {
  const agent = { id: 'root-1' }
  let official = false
  const makeCalls = []
  const service = {
    isEnabled: () => official,
    setEnabled: (a, enabled) => {
      makeCalls.push([a, enabled])
      official = enabled === true
      return { ok: true }
    },
  }
  const h = mount(t, { agent, service })
  assert.equal(makeCalls.length, 0, '没有任何 session/event，初始不应有动作')
  assert.equal(typeof h.section?.text, 'function')
  h.section.text(rootContext())
  assert.deepEqual(makeCalls, [[agent, true]])
  h.section.text(rootContext())
  assert.equal(makeCalls.length, 1, '官方已 ON 时重复拼装不得再推')

  const offCalls = []
  const off = mount(t, {
    config: { enabled: false },
    agent,
    service: {
      isEnabled: () => false,
      setEnabled: (...args) => { offCalls.push(args); return { ok: true } },
    },
  })
  off.section.text(rootContext())
  assert.equal(offCalls.length, 0, '插件 OFF 时初始态不干预')
})
