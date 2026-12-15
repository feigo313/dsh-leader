import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply, protocolText } from '../index.js'
import { DEFAULT_CONFIG, normalizeConfig } from '../lib/config.js'
import {
  LEGACY_TEAM_TOOL_NAMES,
  TEAM_FALLBACK_LINE,
  TEAM_OFF_LINE,
  appendTeamNotice,
  isTeamToolName,
  normalizeTeamNotice,
  probeTeamAvailability,
  resolveTeamService,
  teamNoticeText,
} from '../lib/team-availability.js'

/** 每个用例独立 $DSH_HOME，避免 audit / 会话状态 / 配置串档。 */
function tempHome(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-leader-team-'))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = dir
  t.after(() => {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

/**
 * 宿主桩：service 非空时 ctx.get('agentTeams') 返回它（模拟装了官方 agent-team 插件），
 * 为空时返回 undefined（模拟没装 / 服务不可用）。
 */
function harness(t, config = {}, service = null) {
  tempHome(t)
  const handlers = new Map()
  const sections = []
  const ctx = {
    effect: (fn) => {
      const disposer = fn()
      return typeof disposer === 'function' ? disposer : () => {}
    },
    get: (name) => (name === 'agentTeams' ? service ?? undefined : undefined),
    systemPrompt: {
      section: (section) => {
        sections.push(section)
        return () => {}
      },
    },
    on: (event, handler) => {
      handlers.set(event, handler)
      return () => {}
    },
    webServer: {
      register: () => () => {},
    },
    inject: (deps, callback) => {
      if (deps.every((dep) => ctx[dep] !== undefined && ctx[dep] !== null)) callback(ctx)
      return () => {}
    },
  }
  const runtime = apply(ctx, { enabled: true, ...config })
  t.after(() => runtime.dispose())
  return { ctx, handlers, sections, runtime }
}

const allowNext = async () => ({ kind: 'allow' })
const gate = (h) => h.handlers.get('tools/pre-execute')
const rootExec = (name, args = {}, id = 'root-1') => ({ name, arguments: args, agent: { id } })
const teamRows = (h) => h.runtime.readAudit().filter((row) => row.event === 'team-unavailable')

test('提示句逐字锁定（Boss 指定英文原文）', () => {
  assert.equal(
    TEAM_OFF_LINE,
    'Team tools are unavailable in this session (the agent-teams toggle is off). '
      + 'Use parallel subagents instead; do not claim a team was created.',
  )
  assert.equal(
    TEAM_FALLBACK_LINE,
    'If team tools are missing, fall back to parallel subagents and say so.',
  )
})

test('teamNotice 归一：非法值回落 auto', () => {
  assert.equal(DEFAULT_CONFIG.teamNotice, 'auto')
  assert.equal(normalizeConfig({}).teamNotice, 'auto')
  assert.equal(normalizeConfig({ teamNotice: 'OFF' }).teamNotice, 'off')
  assert.equal(normalizeConfig({ teamNotice: ' off ' }).teamNotice, 'off')
  assert.equal(normalizeConfig({ teamNotice: 'bogus' }).teamNotice, 'auto')
  assert.equal(normalizeConfig({ teamNotice: 42 }).teamNotice, 'auto')
  assert.equal(normalizeTeamNotice('auto'), 'auto')
  assert.equal(normalizeTeamNotice(undefined), 'auto')
})

test('probeTeamAvailability：服务优先，其次工具可见性，都没有就 unavailable', () => {
  const agent = { id: 'root-1' }
  assert.deepEqual(
    probeTeamAvailability({ context: { agent }, service: { isEnabled: () => true } }),
    { state: 'on', source: 'service' },
  )
  assert.deepEqual(
    probeTeamAvailability({ context: { agent }, service: { isEnabled: () => false } }),
    { state: 'off', source: 'service' },
  )
  assert.deepEqual(
    probeTeamAvailability({
      context: { agent },
      service: { isEnabled: () => { throw new Error('UNAUTHORIZED') } },
    }),
    { state: 'unknown', source: 'service-error' },
  )
  assert.deepEqual(
    probeTeamAvailability({ context: {}, service: { isEnabled: () => true } }),
    { state: 'skipped', source: 'no-agent' },
  )
  assert.deepEqual(probeTeamAvailability({}), { state: 'unknown', source: 'no-context' })
  assert.deepEqual(probeTeamAvailability({ context: { agent } }), { state: 'unavailable', source: 'absent' })
})

test('probeTeamAvailability：没有服务时看本步骤工具清单', () => {
  const agent = { id: 'root-1' }
  const withTeam = { view: () => new Map([['read', {}], ['team_task_create', {}]]) }
  const withoutTeam = { view: () => new Map([['read', {}]]) }
  assert.deepEqual(
    probeTeamAvailability({ context: { agent, toolSet: withTeam } }),
    { state: 'on', source: 'tools' },
  )
  assert.deepEqual(
    probeTeamAvailability({ context: { agent, toolSet: withoutTeam } }),
    { state: 'unavailable', source: 'tools' },
  )
  // 空视图 / 抛错 / 没有 view 方法都算读不到，不能误判成「关」
  assert.deepEqual(
    probeTeamAvailability({ context: { agent, toolSet: { view: () => new Map() } } }),
    { state: 'unavailable', source: 'absent' },
  )
  assert.deepEqual(
    probeTeamAvailability({ context: { agent, toolSet: { view: () => { throw new Error('nope') } } } }),
    { state: 'unavailable', source: 'absent' },
  )
})

test('teamNoticeText：关着注入指定行，读不到注入静态回退句，开着/跳过不注入', () => {
  assert.equal(teamNoticeText({ state: 'off' }, {}), TEAM_OFF_LINE)
  assert.equal(teamNoticeText({ state: 'unavailable' }, {}), TEAM_FALLBACK_LINE)
  assert.equal(teamNoticeText({ state: 'unknown' }, {}), TEAM_FALLBACK_LINE)
  assert.equal(teamNoticeText({ state: 'on' }, {}), '')
  assert.equal(teamNoticeText({ state: 'skipped' }, {}), '')
  assert.equal(teamNoticeText({ state: 'off' }, { teamNotice: 'off' }), '')
  assert.equal(teamNoticeText(null, {}), TEAM_FALLBACK_LINE)
})

test('appendTeamNotice：追加行为空时逐字不变；非空时空行分隔、不动原文', () => {
  assert.equal(appendTeamNotice('LEADER', { state: 'on' }, {}), 'LEADER')
  assert.equal(appendTeamNotice('LEADER', { state: 'off' }, { teamNotice: 'off' }), 'LEADER')
  assert.equal(appendTeamNotice('LEADER', { state: 'off' }, {}), 'LEADER\n\n' + TEAM_OFF_LINE)
  assert.equal(appendTeamNotice('LEADER  \n', { state: 'off' }, {}), 'LEADER\n\n' + TEAM_OFF_LINE)
  assert.equal(appendTeamNotice('', { state: 'off' }, {}), TEAM_OFF_LINE)
  assert.equal(appendTeamNotice(undefined, { state: 'off' }, {}), TEAM_OFF_LINE)
})

test('isTeamToolName：官方 team_task_* 与第三方 agent_teams_* 都算', () => {
  assert.equal(isTeamToolName('agent_teams_create'), true)
  assert.equal(isTeamToolName('agent_teams_remove_member'), true)
  assert.equal(isTeamToolName('team_task_get'), true)
  // legacy 官方名（0.2.1-rc.2 起被 subagent 取代）：旧宿主仍可能暴露，识别不能漏
  assert.equal(isTeamToolName('spawn_teammate'), true)
  assert.deepEqual([...LEGACY_TEAM_TOOL_NAMES], ['spawn_teammate'])
  assert.equal(isTeamToolName('subagent'), false)
  assert.equal(isTeamToolName('agent_teams'), false)
  assert.equal(isTeamToolName(''), false)
  assert.equal(isTeamToolName(null), false)
})

test('probeTeamAvailability：工具清单里只有 legacy spawn_teammate 也算团队可用', () => {
  const agent = { id: 'root-1' }
  const legacyOnly = { view: () => new Map([['read', {}], ['spawn_teammate', {}]]) }
  assert.deepEqual(
    probeTeamAvailability({ context: { agent, toolSet: legacyOnly } }),
    { state: 'on', source: 'tools' },
  )
})

test('resolveTeamService：没有 ctx.get / 服务形状不对时返回 null', () => {
  assert.equal(resolveTeamService(null), null)
  assert.equal(resolveTeamService({}), null)
  assert.equal(resolveTeamService({ get: () => ({}) }), null)
  const service = { isEnabled: () => true }
  assert.equal(resolveTeamService({ get: () => service }), service)
  assert.equal(resolveTeamService({ get: () => { throw new Error('boom') } }), null)
})

test('注入：开关开着逐字不变（含子代理 / 诊断态）', (t) => {
  const h = harness(t, {}, { isEnabled: () => true })
  assert.equal(h.runtime.text({ agent: { id: 'root-1' } }), protocolText())
  assert.equal(h.runtime.text({}), protocolText())
  assert.equal(h.runtime.text({ agent: { session: { header: { origin: 'subagent' } } } }), '')
  // 非默认配置下开关开着也逐字不变，不多加一行
  const d = harness(t, { routeGate: 'audit' }, { isEnabled: () => true })
  assert.equal(d.runtime.text({ agent: { id: 'root-1' } }), protocolText())
  assert.ok(!d.runtime.text({ agent: { id: 'root-1' } }).includes('Team tools are unavailable'))
})

test('注入：开关关着在合同末尾追加 1 行；teamNotice=off 回到逐字不变', (t) => {
  const h = harness(t, {}, { isEnabled: () => false })
  const injected = h.runtime.text({ agent: { id: 'root-1' } })
  assert.equal(injected, protocolText().replace(/\s+$/, '') + '\n\n' + TEAM_OFF_LINE)
  // 只多一行：追加行本身不含换行
  assert.equal(injected.split('\n').length, protocolText().trimEnd().split('\n').length + 2)

  let calls = 0
  const silent = harness(t, { teamNotice: 'off' }, { isEnabled: () => { calls += 1; return false } })
  assert.equal(silent.runtime.text({ agent: { id: 'root-1' } }), protocolText())
  assert.equal(calls, 0, 'teamNotice=off 必须完全不探测')
})

test('注入：没有 agentTeams 服务时注入静态回退句；只装了第三方工具则视为可用', (t) => {
  const h = harness(t)
  const text = h.runtime.text({ agent: { id: 'root-1' } })
  assert.equal(text, protocolText().replace(/\s+$/, '') + '\n\n' + TEAM_FALLBACK_LINE)
  assert.equal(h.runtime.text({}), protocolText())

  const viaTools = h.runtime.text({
    agent: { id: 'root-1' },
    toolSet: { view: () => new Map([['agent_teams_create', {}]]) },
  })
  assert.equal(viaTools, protocolText())
  const noTeamTool = h.runtime.text({
    agent: { id: 'root-1' },
    toolSet: { view: () => new Map([['read', {}]]) },
  })
  assert.equal(noTeamTool, protocolText().replace(/\s+$/, '') + '\n\n' + TEAM_FALLBACK_LINE)
})

test('pre-execute：开关确认关着时记 team-unavailable，但不 deny 且不重复记', async (t) => {
  const h = harness(t, {}, { isEnabled: () => false })
  const g = gate(h)
  const exec = rootExec('agent_teams_create', { prompt: '建队' })
  assert.deepEqual(await g(exec, allowNext), { kind: 'allow' })
  const row = teamRows(h).find((entry) => entry.tool === 'agent_teams_create')
  assert.ok(row, '必须记一条 team-unavailable')
  assert.equal(row.session, 'root-1')
  assert.equal(row.state, 'off')
  assert.equal(row.source, 'service')
  assert.equal(row.denied, false)

  await g(exec, allowNext)
  assert.equal(teamRows(h).length, 1, '同会话同工具只记一次')

  // 另一个团队工具另记一条
  await g(rootExec('agent_teams_approve'), allowNext)
  assert.equal(teamRows(h).length, 2)
})

test('pre-execute：不记的条件（开关开着 / 非团队工具 / 合同关闭）', async (t) => {
  const on = harness(t, {}, { isEnabled: () => true })
  await gate(on)(rootExec('agent_teams_create'), allowNext)
  assert.equal(teamRows(on).length, 0)

  const off = harness(t, {}, { isEnabled: () => false })
  await gate(off)(rootExec('read', { path: 'a.js' }), allowNext)
  assert.equal(teamRows(off).length, 0)

  const disabled = harness(t, { enabled: false }, { isEnabled: () => false })
  await gate(disabled)(rootExec('agent_teams_create'), allowNext)
  assert.equal(teamRows(disabled).length, 0)

  const silent = harness(t, { teamNotice: 'off' }, { isEnabled: () => false })
  await gate(silent)(rootExec('agent_teams_create'), allowNext)
  assert.equal(teamRows(silent).length, 0)
})

test('PATCH /config 通道：teamNotice 可写、非法值拒绝且不落盘', (t) => {
  const h = harness(t)
  const ok = h.runtime.patchConfig({ teamNotice: 'off' })
  assert.deepEqual(ok.errors, [])
  assert.equal(h.runtime.config.teamNotice, 'off')
  const bad = h.runtime.patchConfig({ teamNotice: 'bogus' })
  assert.equal(bad.ok, false)
  assert.ok(bad.errors[0].includes('teamNotice'))
  assert.equal(h.runtime.config.teamNotice, 'off')
})

test('inject 命中 agentTeams 时缓存实例（ctx.get 不可用也能判）', (t) => {
  tempHome(t)
  const service = { isEnabled: () => false }
  const ctx = {
    agentTeams: service,
    effect: (fn) => {
      const disposer = fn()
      return typeof disposer === 'function' ? disposer : () => {}
    },
    // 故意让 ctx.get 抛：证明走的是 inject 缓存，不是回退读取
    get: () => { throw new Error('ctx.get must not be used') },
    systemPrompt: { section: () => () => {} },
    on: () => () => {},
    webServer: { register: () => () => {} },
    inject: (deps, callback) => {
      if (deps.every((dep) => ctx[dep] !== undefined && ctx[dep] !== null)) callback(ctx)
      return () => {}
    },
  }
  const runtime = apply(ctx, { enabled: true })
  t.after(() => runtime.dispose())
  assert.deepEqual(runtime.teamAvailability({ agent: { id: 'root-1' } }), {
    state: 'off',
    source: 'service',
  })
  assert.ok(runtime.text({ agent: { id: 'root-1' } }).endsWith(TEAM_OFF_LINE))
})

test('teamAvailability：运行期对外可查（HTTP/测试共用）', (t) => {
  const h = harness(t, {}, { isEnabled: () => false })
  assert.deepEqual(h.runtime.teamAvailability({ agent: { id: 'root-1' } }), {
    state: 'off',
    source: 'service',
  })
  assert.deepEqual(h.runtime.teamAvailability({}), { state: 'skipped', source: 'no-agent' })
})

test('M25③：toolSet.view 缺 keys() 的异形视图判 unavailable，不 fail-open 成 on', () => {
  const weird = { size: 2, has: () => true }
  assert.deepEqual(
    probeTeamAvailability({ context: { agent: 'a' }, toolSet: { view: () => weird } }),
    { state: 'unavailable', source: 'tools' },
    '异形视图（有 size/has 无 keys）读不出可见性 → unavailable',
  )
  // 标准 Map 形状行为不变：无团队工具 → unavailable；含官方工具 → on
  assert.deepEqual(
    probeTeamAvailability({ context: { agent: 'a' }, toolSet: { view: () => new Map([['read', {}]]) } }),
    { state: 'unavailable', source: 'tools' },
  )
  assert.deepEqual(
    probeTeamAvailability({ context: { agent: 'a' }, toolSet: { view: () => new Map([['team_task_create', {}]]) } }),
    { state: 'on', source: 'tools' },
  )
})
