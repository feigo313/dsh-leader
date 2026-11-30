import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply, inject } from '../index.js'

/** 等一轮宏任务：setEnabled 被延后到当前 append 发布结束后执行。 */
const tick = () => new Promise((resolve) => setImmediate(resolve))

/**
 * 最小宿主桩。agents/agentTeams 默认经 ctx.get 暴露；inject 回调可显式注入缓存实例。
 * noGetServices=true 模拟 cordis 未 inject 时 ctx.get 取不到服务。
 */
function mount(t, { config = {}, service, agent, agentsService, agentsMissing = false, agentsGetterThrows = false, rootCtx = false, noGetServices = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-leader-team-mode-'))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = dir
  t.after(() => {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    rmSync(dir, { recursive: true, force: true })
  })

  const handlers = new Map()
  const injections = new Map()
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
      if (noGetServices) return undefined
      if (name === 'agentTeams') return service
      if (name === 'agents') return agentsService
      return undefined
    },
    systemPrompt: { section: (definition) => { section = definition; return () => {} } },
    webServer: { register: () => () => {} },
    inject: (names, cb) => {
      if (Array.isArray(names) && typeof cb === 'function') injections.set(names.join(','), cb)
      return () => {}
    },
  }
  if (rootCtx) {
    ctx.agent = { id: 'root-1', session: { id: 'root-1', header: { id: 'root-1' } } }
  }
  if (agentsGetterThrows) {
    Object.defineProperty(ctx, 'agents', {
      configurable: true,
      get() { throw new Error('cannot get property "agents" without inject') },
    })
  }

  const runtime = apply(ctx, config)
  t.after(() => runtime.dispose())
  return { handlers, section, runtime, injections, agentsService }
}

const modeOff = (sessionId = 'root-1') => [
  { id: sessionId },
  { type: 'team/mode', data: { enabled: false } },
]
const rootContext = () => ({
  agent: { id: 'root-1', session: { id: 'root-1' } },
  scope: { session: { id: 'root-1' } },
})

test('inject 只声明必需项，可选服务不得写入 inject', () => {
  assert.ok(Array.isArray(inject), 'inject 必须是数组（cordis 4.x 的 Inject 联合类型）')
  assert.ok(inject.includes('systemPrompt'), 'systemPrompt 是插件运行的必需服务')
  assert.deepEqual(
    inject.filter((name) => typeof name === 'string' && name.includes('?')),
    [],
    'cordis 不支持 service? 可选后缀：带 ? 的名字会被当作字面服务名，插件将永远等待依赖',
  )
  assert.ok(!inject.includes('agentTeams'), 'agentTeams 是可选依赖，走 ctx.inject 回调，不得写进 inject')
  assert.ok(!inject.includes('agents'), 'agents 是可选依赖，走 ctx.inject 回调，不得写进 inject')
})

test('team/mode false + 插件 ON → 延后调用 setEnabled(根 agent, true) 并记成功审计', async (t) => {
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
  assert.equal(calls.length, 0, '同步回调期间不得调用 setEnabled（append 重入会被拒）')
  await tick()
  assert.deepEqual(calls, [[agent, true]])
  assert.ok(h.runtime.readAudit().some(
    (row) => row.event === 'team-mode-synced' && row.source === 'team/mode',
  ), '成功纠正应落一条 team-mode-synced')
})

test('append 发布中 setEnabled 会被拒 → 延后执行后不再触发 degraded', async (t) => {
  let publishing = false
  const calls = []
  const agent = { id: 'root-1' }
  const service = {
    isEnabled: () => false,
    setEnabled: (a, enabled) => {
      if (publishing) {
        throw new Error('session append cannot reenter while another append is being published')
      }
      calls.push([a, enabled])
      return { ok: true }
    },
  }
  const h = mount(t, { agent, service })
  const handler = h.handlers.get('session/event')
  publishing = true
  try {
    handler(...modeOff()) // 模拟 session/event 正在 append 发布链里
    assert.equal(calls.length, 0, '发布中不得调用 setEnabled')
  } finally {
    publishing = false // append 发布结束
  }
  await tick()
  assert.deepEqual(calls, [[agent, true]])
  assert.equal(h.runtime.readAudit().some((row) => row.event === 'degraded'), false)
  assert.ok(h.runtime.readAudit().some((row) => row.event === 'team-mode-synced'))
})

test('inject 回调缓存服务后，即便 ctx.get 取不到也能纠正', async (t) => {
  const calls = []
  const agent = { id: 'root-1' }
  const service = { isEnabled: () => false, setEnabled: (a, e) => { calls.push([a, e]); return { ok: true } } }
  const agentsService = { get: (id) => (id === 'root-1' ? agent : null) }
  const h = mount(t, { agent, service, agentsService, noGetServices: true })
  h.injections.get('agentTeams')?.({ agentTeams: service })
  h.injections.get('agents')?.({ agents: agentsService })
  h.handlers.get('session/event')(...modeOff())
  await tick()
  assert.deepEqual(calls, [[agent, true]])
  assert.equal(h.runtime.readAudit().some((row) => row.event === 'degraded'), false)
})

test('插件 OFF → 不调用 setEnabled', async (t) => {
  const calls = []
  const h = mount(t, {
    config: { enabled: false },
    agent: { id: 'root-1' },
    service: { setEnabled: (...args) => calls.push(args) },
  })
  assert.equal(h.runtime.sessionEnabled('root-1'), false)
  h.handlers.get('session/event')(...modeOff())
  await tick()
  assert.equal(calls.length, 0)
})

test('team/mode true、其它事件、子会话 → 不调用 setEnabled（不自激/不越界）', async (t) => {
  const calls = []
  const h = mount(t, {
    agent: { id: 'root-1' },
    service: { setEnabled: (...args) => calls.push(args) },
  })
  const handler = h.handlers.get('session/event')
  handler({ id: 'root-1' }, { type: 'team/mode', data: { enabled: true } })
  handler({ id: 'root-1' }, { type: 'team/member', data: { member: { name: 'a', id: 'c' } } })
  handler({ id: 'child', header: { id: 'child', origin: 'subagent' } },
    { type: 'team/mode', data: { enabled: false } })
  await tick()
  assert.equal(calls.length, 0)
})

test('服务缺失 / 无 agents / setEnabled 抛错 → 吞掉降级不崩', async (t) => {
  const missing = mount(t, { agent: { id: 'root-1' } })
  assert.doesNotThrow(() => missing.handlers.get('session/event')(...modeOff()))
  await tick()

  const noAgent = mount(t, {
    agentsMissing: true,
    service: { setEnabled: () => { throw new Error('should not be reached') } },
  })
  assert.doesNotThrow(() => noAgent.handlers.get('session/event')(...modeOff()))
  await tick()

  const boom = mount(t, {
    agent: { id: 'root-1' },
    service: { setEnabled: () => { throw new Error('TEAM_LEAD_REQUIRED') } },
  })
  assert.doesNotThrow(() => boom.handlers.get('session/event')(...modeOff()))
  await tick()
  assert.ok(boom.runtime.readAudit().some(
    (row) => row.event === 'degraded' && row.where === 'team-mode-keep-on',
  ))
})

test('ctx.agents 未 inject 抛错时仍经缓存/ctx.get("agents") 拿到 agent 并纠正', async (t) => {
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
  await tick()
  assert.deepEqual(calls, [[agent, true]])
  assert.equal(h.runtime.readAudit().some(
    (row) => row.event === 'degraded' && row.where === 'team-mode-keep-on',
  ), false)
})

test('初始态无 team/mode 事件：根会话首次拼装 system prompt 即推 ON（幂等）', async (t) => {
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
  const context = rootContext()
  h.section.text(context)
  // text() 优先用 context.agent（活根），它带 session 属性，不是桩 agent
  assert.deepEqual(makeCalls, [[context.agent, true]])
  assert.ok(h.runtime.readAudit().some((row) => row.event === 'team-mode-synced' && row.source === 'text'))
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
  await tick()
  assert.equal(offCalls.length, 0, '插件 OFF 时初始态不干预')
})

test('初始态可靠：apply 期已有根会话时自动推 ON，无需新消息', async (t) => {
  const calls = []
  const agent = { id: 'root-1' }
  const h = mount(t, {
    agent,
    rootCtx: true,
    service: {
      isEnabled: () => false,
      setEnabled: (a, enabled) => { calls.push([a, enabled]); return { ok: true } },
    },
  })
  await tick()
  assert.deepEqual(calls, [[agent, true]], '重启后没有新消息也应把官方开关推到 ON')
  assert.ok(h.runtime.readAudit().some((row) => row.event === 'team-mode-synced' && row.source === 'init'))
})

test('text() 优先用 AssembleContext 的活根 agent，不用按 id 反查的失效实例', async (t) => {
  const liveAgent = { id: 'root-1', live: true }
  const staleAgent = { id: 'root-1', stale: true }
  const calls = []
  const h = mount(t, {
    agent: staleAgent,
    service: {
      isEnabled: () => false,
      setEnabled: (a, enabled) => { calls.push([a, enabled]); return { ok: true } },
    },
  })
  const context = rootContext()
  context.agent = liveAgent
  h.section.text(context)
  assert.equal(calls.length, 1)
  assert.equal(calls[0][0], liveAgent, '必须用 context.agent（活根）')
  await tick()
})
