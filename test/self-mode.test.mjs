import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  SELF_MODE_LINE,
  isSelfModeDispatchTool,
  selfModeDenyReason,
  selfModeEnabled,
} from '../lib/self-mode.js'
import { createLeaderRuntime } from '../index.js'

const rootCtx = (id) => ({ agent: { id, session: { header: {} } } })
const execOf = (name, args, id) => ({ name, arguments: args ?? {}, agent: { id, session: { header: {} } } })
const allow = async () => ({ kind: 'allow' })

async function withHome(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-leader-selfmode-'))
  const prev = process.env.DSH_HOME
  process.env.DSH_HOME = dir
  try {
    await mkdir(join(dir, 'dsh-leader'), { recursive: true })
    return await fn(dir)
  } finally {
    if (prev === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prev
    await rm(dir, { recursive: true, force: true })
  }
}

test('self 模式常量 / 工具集合 / 归一', () => {
  assert.match(SELF_MODE_LINE, /^Leader mode is OFF for this session/)
  assert.match(SELF_MODE_LINE, /do the work yourself/)
  assert.equal(selfModeEnabled('advisory'), true)
  assert.equal(selfModeEnabled('enforce'), true)
  assert.equal(selfModeEnabled('silent'), false)
  for (const name of ['subagent', 'subagent_fork', 'subagent_omp',
    'team_task_create', 'agent_teams_create', 'agent_teams_send_message',
    'spawn_teammate', 'ralph']) {
    assert.equal(isSelfModeDispatchTool(name), true, name)
  }
  for (const name of ['read', 'grep', 'team_task_list', 'agent_teams_status', '', null, 42]) {
    assert.equal(isSelfModeDispatchTool(name), false, String(name))
  }
  const reason = selfModeDenyReason('subagent')
  assert.match(reason, /self 模式/)
  assert.match(reason, /subagent/)
  assert.match(reason, /不是物理限制/)
})

test('出厂 OFF 的新会话同样进入 self 模式（关＝真关），派活被软拒、非派活放行', async () => {
  await withHome(async () => {
    const runtime = createLeaderRuntime({ ctx: {}, config: { selfMode: 'enforce' } })
    assert.match(runtime.text(rootCtx('root-fresh')), /Leader mode is OFF for this session/)
    const result = await runtime.preExecute(execOf('subagent', { prompt: 'x' }, 'root-fresh'), allow)
    assert.equal(result.kind, 'deny')
    assert.equal(runtime.status('root-fresh', true).selfMode, true)
    const read = await runtime.preExecute(execOf('read', { file_path: 'a.js' }, 'root-fresh'), allow)
    assert.equal(read.kind, 'allow')
  })
})

test('全局 ON 的会话不进 self 模式，派活放行', async () => {
  await withHome(async () => {
    const runtime = createLeaderRuntime({ ctx: {}, config: { enabled: true, selfMode: 'enforce' } })
    assert.equal(runtime.status('root-on', true).selfMode, false)
    assert.doesNotMatch(runtime.text(rootCtx('root-on')), /Leader mode is OFF/)
    const result = await runtime.preExecute(execOf('subagent', { prompt: 'x' }, 'root-on'), allow)
    assert.equal(result.kind, 'allow')
  })
})

test('显式关闭 + enforce：注入 self 指令，派活被软拒，非派活放行', async () => {
  await withHome(async () => {
    const runtime = createLeaderRuntime({ ctx: {}, config: { selfMode: 'enforce' } })
    assert.equal(runtime.setSessionState('root-x', false).ok, true)

    const text = runtime.text(rootCtx('root-x'))
    assert.match(text, /Leader mode is OFF for this session/)
    const status = runtime.status('root-x', true)
    assert.equal(status.enabled, false)
    assert.equal(status.selfMode, true)
    assert.equal(status.lines, 1)

    const denied = await runtime.preExecute(execOf('subagent', { prompt: 'x' }, 'root-x'), allow)
    assert.equal(denied.kind, 'deny')
    assert.match(denied.reason, /self 模式/)

    const team = await runtime.preExecute(execOf('team_task_create', {}, 'root-x'), allow)
    assert.equal(team.kind, 'deny')

    // legacy 团队派活名同样在 deny 名单里
    const legacyTeam = await runtime.preExecute(execOf('spawn_teammate', {}, 'root-x'), allow)
    assert.equal(legacyTeam.kind, 'deny')

    const read = await runtime.preExecute(execOf('read', { file_path: 'a.js' }, 'root-x'), allow)
    assert.equal(read.kind, 'allow')

    // 代码载荷里的字面派活同样被拦
    const payload = await runtime.preExecute(
      execOf('run_code', { code: "await tools.subagent({ prompt: 'x' })" }, 'root-x'),
      allow,
    )
    assert.equal(payload.kind, 'deny')

    // 重新打开 → 合同恢复，self 模式退出
    assert.equal(runtime.setSessionState('root-x', true).ok, true)
    assert.match(runtime.text(rootCtx('root-x')), /Leader (?:合同|Contract)/)
    assert.equal(runtime.status('root-x', true).selfMode, false)
    assert.equal((await runtime.preExecute(execOf('subagent', { prompt: 'x' }, 'root-x'), allow)).kind, 'allow')
  })
})

test('显式关闭 + enforce：软拒不写审计行', async () => {
  await withHome(async (dir) => {
    const runtime = createLeaderRuntime({ ctx: {}, config: { selfMode: 'enforce' } })
    assert.equal(runtime.setSessionState('root-audit', false).ok, true)
    const denied = await runtime.preExecute(execOf('subagent', { prompt: 'x' }, 'root-audit'), allow)
    assert.equal(denied.kind, 'deny')
    const entries = await readdir(join(dir, 'dsh-leader'))
    assert.equal(entries.includes('audit.jsonl'), false, 'self-mode deny must not write an audit row')
  })
})

test('显式关闭 + advisory：只注入不拦；silent：旧行为完全静默', async () => {
  await withHome(async () => {
    const advisory = createLeaderRuntime({ ctx: {}, config: { selfMode: 'advisory' } })
    assert.equal(advisory.setSessionState('root-a', false).ok, true)
    assert.match(advisory.text(rootCtx('root-a')), /Leader mode is OFF for this session/)
    assert.equal(advisory.status('root-a', true).selfMode, true)
    assert.equal((await advisory.preExecute(execOf('subagent', { prompt: 'x' }, 'root-a'), allow)).kind, 'allow')

    const silent = createLeaderRuntime({ ctx: {}, config: { selfMode: 'silent' } })
    assert.equal(silent.setSessionState('root-s', false).ok, true)
    assert.equal(silent.text(rootCtx('root-s')), '')
    assert.equal(silent.status('root-s', true).selfMode, false)
    assert.equal((await silent.preExecute(execOf('subagent', { prompt: 'x' }, 'root-s'), allow)).kind, 'allow')
  })
})

test('M6（2026-12-15）：续派通道 send_message / team_task_update 同入软拒名单（直调 + run_code 载荷）', async () => {
  await withHome(async () => {
    const runtime = createLeaderRuntime({ ctx: {}, config: { selfMode: 'enforce' } })
    assert.equal(runtime.setSessionState('root-m6', false).ok, true)

    // 直调：send_message（对存活子代理续派消息）
    const message = await runtime.preExecute(
      execOf('send_message', { agent: 'child-1', message: '继续' }, 'root-m6'), allow)
    assert.equal(message.kind, 'deny', 'send_message 直调必须被软拒（OFF＝派活总闸）')

    // 直调：team_task_update（重派 / 改派任务）
    const taskUpdate = await runtime.preExecute(
      execOf('team_task_update', { task_id: 't1', owner: 'm2' }, 'root-m6'), allow)
    assert.equal(taskUpdate.kind, 'deny')

    // 与既有 agent_teams_send_message 口径一致：新旧名都拦
    const legacyMessage = await runtime.preExecute(
      execOf('agent_teams_send_message', { agent: 'child-1' }, 'root-m6'), allow)
    assert.equal(legacyMessage.kind, 'deny')

    // run_code 载荷：tools.send_message / tools.team_task_update 字面调用
    const payloadMessage = await runtime.preExecute(
      execOf('run_code', { code: 'await tools.send_message({ agent: "a", message: "go" })' }, 'root-m6'), allow)
    assert.equal(payloadMessage.kind, 'deny')
    const payloadTask = await runtime.preExecute(
      execOf('run_code', { code: 'await tools.team_task_update({ task_id: "t", owner: "m2" })' }, 'root-m6'), allow)
    assert.equal(payloadTask.kind, 'deny')

    // 只读类不拦：team_task_get / team_task_list（与 agent_teams_status 口径一致）
    const readTask = await runtime.preExecute(execOf('team_task_get', { task_id: 't1' }, 'root-m6'), allow)
    assert.equal(readTask.kind, 'allow')
    const listTask = await runtime.preExecute(execOf('team_task_list', {}, 'root-m6'), allow)
    assert.equal(listTask.kind, 'allow')
  })
})
