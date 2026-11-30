import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply, inject } from '../index.js'

/** 等一轮宏任务：镜像写入被延后到当前 append 发布结束后执行。 */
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
  return { handlers, section, runtime, injections, agentsService, dir }
}

/** 官方 team/mode 事件：true / false 两个方向走同一个 handler。 */
const modeOf = (enabled, sessionId = 'root-1') => [
  { id: sessionId },
  { type: 'team/mode', data: { enabled } },
]
const rootContext = () => ({
  agent: { id: 'root-1', session: { id: 'root-1' } },
  scope: { session: { id: 'root-1' } },
})
const sessionStateFile = (dir) => JSON.parse(readFileSync(join(dir, 'dsh-leader', 'session-state.json'), 'utf8'))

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

/* —— 四个方向 —— */

test('方向① 插件 ON ⇒ 官方 ON：根会话首次拼装即推 ON（幂等，已 ON 不再推）', async (t) => {
  const agent = { id: 'root-1' }
  let official = false
  const calls = []
  const service = {
    isEnabled: () => official,
    setEnabled: (a, enabled) => {
      calls.push([a, enabled])
      official = enabled === true
      return { ok: true }
    },
  }
  const h = mount(t, { agent, service })
  assert.equal(calls.length, 0, '没有任何 session/event，初始不应有动作')
  h.section.text(rootContext())
  assert.deepEqual(calls, [[rootContext().agent, true]])
  assert.ok(h.runtime.readAudit().some((row) => row.event === 'team-mode-synced' && row.source === 'text' && row.enabled === true))
  h.section.text(rootContext())
  assert.equal(calls.length, 1, '官方已 ON 时重复拼装不得再推')
})

test('方向② 插件 OFF ⇒ 官方 OFF：会话写入立刻推 setEnabled(false)', async (t) => {
  const agent = { id: 'root-1' }
  const calls = []
  const service = {
    isEnabled: () => true,
    setEnabled: (a, enabled) => { calls.push([a, enabled]); return { ok: true } },
  }
  const h = mount(t, { agent, service })
  assert.equal(h.runtime.sessionEnabled('root-1'), true)
  const written = h.runtime.setSessionState('root-1', false)
  assert.deepEqual(written, { ok: true })
  assert.deepEqual(calls, [[agent, false]], '插件关 → 官方关（旧实现这里根本不会发生）')
  assert.equal(h.runtime.sessionEnabled('root-1'), false)
  assert.ok(h.runtime.readAudit().some(
    (row) => row.event === 'team-mode-synced' && row.source === 'session' && row.enabled === false,
  ))
})

test('方向③ 官方 ON ⇒ 插件 ON：镜像写回会话状态，且绝不反推官方', async (t) => {
  const calls = []
  const h = mount(t, {
    agent: { id: 'root-1' },
    service: { setEnabled: (...args) => calls.push(args) },
  })
  // 先把插件关掉（插件 → 官方方向会推一次 false，记完清空）
  h.runtime.setSessionState('root-1', false)
  assert.equal(h.runtime.sessionEnabled('root-1'), false)
  calls.length = 0

  h.handlers.get('session/event')(...modeOf(true))
  await tick()
  assert.equal(h.runtime.sessionEnabled('root-1'), true, '官方开 → 插件开')
  assert.equal(calls.length, 0, '镜像写入不得再调 setEnabled（否则又成锁）')
  assert.ok(h.runtime.readAudit().some(
    (row) => row.event === 'team-mode-mirrored' && row.enabled === true && row.source === 'team/mode',
  ))
})

test('方向④ 官方 OFF ⇒ 插件 OFF：不再强制弹回 ON，后续拼装也不推', async (t) => {
  const calls = []
  const h = mount(t, {
    agent: { id: 'root-1' },
    service: { isEnabled: () => false, setEnabled: (...args) => calls.push(args) },
  })
  assert.equal(h.runtime.sessionEnabled('root-1'), true)
  h.handlers.get('session/event')(...modeOf(false))
  await tick()
  assert.equal(h.runtime.sessionEnabled('root-1'), false, '官方关 → 插件关')
  assert.equal(calls.length, 0, '旧 keep-on 会 setEnabled(true) 弹回；现在一次都不许推')

  // 插件已 OFF：下一次 systemPrompt 拼装不得把官方推回 ON
  assert.equal(h.section.text(rootContext()), '')
  await tick()
  assert.equal(calls.length, 0, '关掉后保持 OFF，不弹回')
  assert.equal(sessionStateFile(h.dir).sessions['root-1'].enabled, false, '镜像必须落盘')
})

test('官方关掉与同轮 systemPrompt 拼装竞争：先落锚点，不得把官方推回 ON', async (t) => {
  const calls = []
  const h = mount(t, {
    agent: { id: 'root-1' },
    service: { isEnabled: () => false, setEnabled: (...args) => calls.push(args) },
  })
  h.handlers.get('session/event')(...modeOf(false))
  // 同一 tick、镜像写入（afterAppend）之前拼装：此刻插件状态还是 ON，旧实现会在这里推 ON
  h.section.text(rootContext())
  await tick()
  assert.equal(calls.length, 0, '冷却锚点挡住同轮回声')
  assert.equal(h.runtime.sessionEnabled('root-1'), false)
})

test('不无限回环：setEnabled 回放 team/mode 事件也只推一次', async (t) => {
  const calls = []
  let handler = null
  const agent = { id: 'root-1' }
  const service = {
    isEnabled: () => true,
    setEnabled: (a, enabled) => {
      calls.push([a, enabled])
      // 模拟宿主把这次写入当作 team/mode 事件回放（最坏情况）
      if (handler) handler({ id: 'root-1' }, { type: 'team/mode', data: { enabled } })
      return { ok: true }
    },
  }
  const h = mount(t, { agent, service })
  handler = h.handlers.get('session/event')
  h.runtime.setSessionState('root-1', false)
  await tick()
  await tick()
  assert.deepEqual(calls, [[agent, false]], '每次状态变化只推一次，不回声成环')
  assert.equal(h.runtime.sessionEnabled('root-1'), false)
})

test('用户主动操作不受镜像冷却限制：官方刚关，插件仍能立刻推 ON', async (t) => {
  const agent = { id: 'root-1' }
  const calls = []
  const h = mount(t, {
    agent,
    service: { isEnabled: () => false, setEnabled: (a, enabled) => { calls.push([a, enabled]); return { ok: true } } },
  })
  h.handlers.get('session/event')(...modeOf(false))
  await tick()
  assert.equal(h.runtime.sessionEnabled('root-1'), false)
  calls.length = 0
  // 冷却窗口内用户点机器人开：必须照推（respectMirror:false）
  h.runtime.setSessionState('root-1', true)
  assert.deepEqual(calls, [[agent, true]])
})

/* —— 边界与失败路径 —— */

test('官方 → 插件方向零 setEnabled：ON/OFF 来回都只写状态', async (t) => {
  const calls = []
  const h = mount(t, {
    agent: { id: 'root-1' },
    service: { setEnabled: (...args) => calls.push(args) },
  })
  const handler = h.handlers.get('session/event')
  handler(...modeOf(false))
  await tick()
  assert.equal(h.runtime.sessionEnabled('root-1'), false)
  handler(...modeOf(true))
  await tick()
  assert.equal(h.runtime.sessionEnabled('root-1'), true)
  handler(...modeOf(false))
  await tick()
  assert.equal(h.runtime.sessionEnabled('root-1'), false)
  assert.equal(calls.length, 0, '三个方向变化一次 setEnabled 都不许调')
  assert.equal(h.runtime.readAudit().filter((row) => row.event === 'team-mode-mirrored').length, 3)
})

test('全局总开关关着：官方 ON 也不复活插件（master switch wins）', async (t) => {
  const h = mount(t, {
    config: { enabled: false },
    agent: { id: 'root-1' },
    service: { setEnabled: () => { throw new Error('should not be reached') } },
  })
  h.handlers.get('session/event')(...modeOf(true))
  await tick()
  assert.equal(h.runtime.sessionEnabled('root-1'), false)
})

test('插件 OFF（config）时初始拼装不干预官方', async (t) => {
  const calls = []
  const off = mount(t, {
    config: { enabled: false },
    agent: { id: 'root-1' },
    service: { isEnabled: () => false, setEnabled: (...args) => { calls.push(args); return { ok: true } } },
  })
  assert.equal(off.section.text(rootContext()), '')
  await tick()
  assert.equal(calls.length, 0)
})

test('team/mode 之外的会话、子会话、缺 sessionId → 不镜像', async (t) => {
  const h = mount(t, { agent: { id: 'root-1' }, service: { setEnabled: () => assert.fail('must not push') } })
  const handler = h.handlers.get('session/event')
  handler({ id: 'root-1' }, { type: 'team/member', data: { member: { name: 'a', id: 'c' } } })
  handler({ id: 'root-1' }, { type: 'team/mode', data: {} })
  handler({ id: 'root-1' }, { type: 'team/mode', data: { enabled: 'no' } })
  handler({ id: 'child', header: { id: 'child', origin: 'subagent' } }, { type: 'team/mode', data: { enabled: false } })
  handler({ header: { id: 'nested', parentSessionId: 'root-1' } }, { type: 'team/mode', data: { enabled: false } })
  handler({}, { type: 'team/mode', data: { enabled: false } })
  await tick()
  assert.equal(h.runtime.sessionEnabled('root-1'), true, '根会话状态没被这些事件动过')
  assert.equal(h.runtime.readAudit().some((row) => row.event === 'team-mode-mirrored'), false)
})

test('服务缺失 / 无 agents / setEnabled 抛错 → 吞掉降级不崩', async (t) => {
  const missing = mount(t, { agent: { id: 'root-1' } })
  assert.doesNotThrow(() => missing.handlers.get('session/event')(...modeOf(false)))
  await tick()
  assert.equal(missing.runtime.sessionEnabled('root-1'), false, '没有官方服务也能镜像插件状态')

  const noAgent = mount(t, {
    agentsMissing: true,
    service: { setEnabled: () => { throw new Error('should not be reached') } },
  })
  assert.doesNotThrow(() => noAgent.runtime.setSessionState('root-1', false))
  await tick()

  const boom = mount(t, {
    agent: { id: 'root-1' },
    service: { isEnabled: () => false, setEnabled: () => { throw new Error('TEAM_LEAD_REQUIRED') } },
  })
  assert.doesNotThrow(() => boom.section.text(rootContext()))
  assert.ok(boom.runtime.readAudit().some(
    (row) => row.event === 'degraded' && row.where === 'team-mode-mirror',
  ))
})

test('ctx.agents 未 inject 抛错时仍经缓存/ctx.get("agents") 拿到 agent 并推', async (t) => {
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
  h.section.text(rootContext())
  assert.deepEqual(calls, [[rootContext().agent, true]])
  assert.equal(h.runtime.readAudit().some(
    (row) => row.event === 'degraded' && row.where === 'team-mode-mirror',
  ), false)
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

test('/leader off：会话级关闭也把官方开关推 OFF', async (t) => {
  const calls = []
  const agent = { id: 'root-1' }
  const h = mount(t, {
    agent,
    service: { isEnabled: () => true, setEnabled: (a, enabled) => { calls.push([a, enabled]); return { ok: true } } },
  })
  const result = await h.runtime.runCommand({
    agent: { id: 'root-1', session: { id: 'root-1', header: { id: 'root-1' } } },
    session: { id: 'root-1', header: { id: 'root-1' } },
    rawInput: 'off',
  })
  assert.equal(result.kind, 'success')
  assert.equal(h.runtime.sessionEnabled('root-1'), false)
  assert.deepEqual(calls, [[agent, false]])
})
