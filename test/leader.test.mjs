import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply, createLeaderRuntime } from '../index.js'

function mount(config = {}) {
  let section = null
  const ctx = {
    effect: (fn) => { fn(); return () => {} },
    systemPrompt: { section: (s) => { section = s; return () => {} } },
  }
  apply(ctx, { enabled: true, ...config })
  return section
}

const subagent = { agent: { session: { header: { origin: 'subagent' } } } }
const nested = { scope: { session: { header: { delegationDepth: 1 } } } }
const child = { agent: { session: { header: { parentSessionId: 's1' } } } }

/** runtime 级用例独立 $DSH_HOME（audit / 会话状态 / config 落盘互不串档）。 */
async function withHome(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-leader-leader-'))
  const prev = process.env.DSH_HOME
  process.env.DSH_HOME = dir
  try {
    return await fn(dir)
  } finally {
    if (prev === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prev
    rmSync(dir, { recursive: true, force: true })
  }
}

test('根会话注入出厂协议', () => {
  const s = mount()
  const text = s.text({})
  assert.match(text, /Leader (?:合同|Contract)/)
  assert.equal(s.order, 8000)
  assert.equal(s.interpolate, false)
})

test('子代理 / 嵌套 / 有父会话一律不注入', () => {
  const s = mount()
  assert.equal(s.text(subagent), '')
  assert.equal(s.text(nested), '')
  assert.equal(s.text(child), '')
})

test('enabled=false 时注入 self 模式指令（关＝真关）', () => {
  const s = mount({ enabled: false })
  assert.match(s.text({}), /^Leader mode is OFF for this session/)
})

test('enabled=false + selfMode=silent 时不注入', () => {
  const s = mount({ enabled: false, selfMode: 'silent' })
  assert.equal(s.text({}), '')
})

test('order 可配置', () => {
  const s = mount({ order: 9000 })
  assert.equal(s.order, 9000)
})

test('两种协议都规定自执行拒绝后的恢复与 v2.2 派活语义', async () => {
  const [english, chinese] = await Promise.all([
    readFile(new URL('../protocol.default.md', import.meta.url), 'utf8'),
    readFile(new URL('../protocol.zh.md', import.meta.url), 'utf8'),
  ])

  assert.match(english, /Recovery after a `selfExecRun` or `selfExecMutation` rejection: the gate blocks only that attempted action, not the task\./)
  assert.match(chinese, /拒绝后的恢复（收到 dsh-leader 的 `selfExecRun` 或 `selfExecMutation` 拒绝）：门禁只拦这次被拒动作，不拦任务继续推进。/)
  assert.match(english, /Do not retry the same run, wait for the window to expire, or ask the user to reset the gate\./)
  assert.match(chinese, /不要重试同一个 run、等待窗口过期，或让用户 reset 门禁。/)
  assert.match(english, /immediately execute a real delegation through a subagent or agent-teams tool/)
  assert.match(chinese, /立即执行真实的 subagent 或 agent-teams 派活/)
  assert.match(english, /Only a real `subagent\/start` event opens the exemption period\./)
  assert.match(chinese, /只有真实的 `subagent\/start` 事件才开启豁免期。/)
  assert.match(english, /actual literal call to a recognized dispatch tool is classified as `dispatch`, not `run`/)
  assert.match(chinese, /实际调用可识别的字面派活工具时，整次调用归类为 `dispatch`，不归为 `run`/)
})

test('两种协议都禁止 wait_agent 干等，并要求无可派切片时交还回合（0.6.2）', async () => {
  const [english, chinese] = await Promise.all([
    readFile(new URL('../protocol.default.md', import.meta.url), 'utf8'),
    readFile(new URL('../protocol.zh.md', import.meta.url), 'utf8'),
  ])
  assert.match(english, /After dispatching, end the turn and hand control back with a one-line status/)
  assert.match(english, /If no slice can be dispatched right now, end the turn and hand control back/)
  assert.match(english, /Never call wait_agent \(or any other blocking wait\) to wait for subagents, agent messages, or user replies\./)
  assert.match(english, /The host wakes an idle parent when a subagent settles; while you are still running, settlement notices arrive as steering input\./)
  assert.match(english, /Do not poll subagents with repeated list_agents or wait_agent calls\./)
  assert.doesNotMatch(english, /Dispatching is not the end of your turn|Only wait when the remaining work genuinely cannot be split/)
  assert.match(chinese, /派活之后，用一句话说明状态并结束本回合、交还控制权/)
  assert.match(chinese, /如果当前确实没有可立即派出的切片：结束本回合、交还控制权/)
  assert.match(chinese, /绝不调用 wait_agent（或任何其它阻塞等待）去等子代理、等 agent 消息、等用户回复。/)
  assert.match(chinese, /宿主会自动唤醒空闲的主代理；主代理还在运行时，结算通知会以插话输入送达。/)
  assert.match(chinese, /不得靠反复调用 list_agents 或 wait_agent 轮询子代理状态。/)
  assert.doesNotMatch(chinese, /派出去不等于这一轮结束|只有剩余工作确实切不开时才等/)
})

test('加载期 ctx 服务未就绪（属性访问抛）不会让运行期初始化失败', async () => {
  const { createLeaderRuntime } = await import('../index.js')
  const ctx = {}
  Object.defineProperty(ctx, 'agent', { get() { throw new Error('service not ready') } })
  const runtime = createLeaderRuntime({ ctx })
  assert.equal(runtime.config.enabled, false, '出厂默认必须是 OFF')
  assert.equal(runtime.status(null, true).enabled, false)
})


test('坏 runs.json 不会让运行期初始化失败（TDZ 回归）', async () => {
  const { mkdtemp, mkdir, writeFile, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = await mkdtemp(join(tmpdir(), 'dsh-leader-tdz-'))
  const prev = process.env.DSH_HOME
  try {
    await mkdir(join(dir, 'dsh-leader'), { recursive: true })
    await writeFile(join(dir, 'dsh-leader', 'runs.json'), '{not json', 'utf8')
    process.env.DSH_HOME = dir
    const { createLeaderRuntime } = await import('../index.js')
    const runtime = createLeaderRuntime({ ctx: {} })
    assert.equal(runtime.config.enabled, false, '出厂默认必须是 OFF')
    assert.equal(typeof runtime.status, 'function')
    assert.equal(runtime.status(null, true).enabled, false)
  } finally {
    if (prev === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prev
    await rm(dir, { recursive: true, force: true })
  }
})

test('M9：/leader on|off 会话状态写入失败显式报错，不静默升全局 override', async () => {
  await withHome(async (dir) => {
    // DSH_HOME 指向一个普通文件：session-state 的 mkdir/rename 持久失败（重试后仍抛）
    const blocker = join(dir, 'blocker')
    writeFileSync(blocker, 'not a directory', 'utf8')
    process.env.DSH_HOME = blocker
    const runtime = createLeaderRuntime({ ctx: {}, config: { enabled: true } })
    const result = await runtime.runCommand({ rawInput: 'off', agent: { id: 'root-m9' } })
    assert.equal(result.kind, 'error', '写失败必须显式报错，不静默回落全局')
    assert.match(result.text, /会话状态写入失败/)
    assert.match(result.text, /不回落全局开关/)
    // 全局运行期开关未被触碰：其它会话的 source 仍是 default（不是 override）
    assert.equal(runtime.status('other-session', true).source, 'default',
      '写失败不得静默把全局 override 点亮（波及其它会话）')
    assert.equal(runtime.status('other-session', true).enabled, true,
      'config enabled 未被覆盖，其它会话不受影响')
  })
})

test('M11：routeGate=off 时 routeModelCheck 独立生效（enforce 违规照拒、无头不误拒）', async () => {
  await withHome(async () => {
    const runtime = createLeaderRuntime({
      ctx: {},
      config: { enabled: true, routeGate: 'off', routeModelCheck: 'enforce' },
    })
    const rootExec = (args) => ({ name: 'subagent', arguments: args, agent: { id: 'root-m11' } })
    const allowNext = async () => ({ kind: 'allow' })
    // 无头派活：没有 [ROUTE] 声明可对账，不判违规（route-gate 已关，不拒无头）
    const headless = await runtime.preExecute(rootExec({ prompt: 'no header', model: 'other/model' }), allowNext)
    assert.equal(headless.kind, 'allow')
    // 有合法头 + model 声明与实际参数不符 → deny（model-check 独立于 routeGate）
    const bad = '[ROUTE] form=subagent｜reason=m｜write-scope=src/m｜acceptance=t｜model=declared/model'
    const denied = await runtime.preExecute(rootExec({ prompt: bad, model: 'actual/model' }), allowNext)
    assert.equal(denied.kind, 'deny', 'routeGate=off 不再连带跳过 model-check')
    assert.match(denied.reason, /model/)
    assert.equal(runtime.stats().deniesByGate['model-check'], 1)
    // 有合法头 + 对账一致 → 放行
    const good = '[ROUTE] form=subagent｜reason=m｜write-scope=src/m2｜acceptance=t｜model=actual/model'
    const ok = await runtime.preExecute(rootExec({ prompt: good, model: 'actual/model' }), allowNext)
    assert.equal(ok.kind, 'allow')
  })
})

test('M22：status 文案按来源分档（从未显式关闭=未启用；显式关闭=显式关闭）', async () => {
  await withHome(async () => {
    // 出厂 OFF（config enabled=false，从未写过会话状态）→「未启用」
    const factory = createLeaderRuntime({ ctx: {}, config: { enabled: false } })
    const text1 = (await factory.runCommand({
      rawInput: 'status', agent: { id: 'fresh-m22', session: { header: {} } },
    })).text
    assert.match(text1, /Self 模式：未启用（自执行模式生效）/)
    assert.doesNotMatch(text1, /显式关闭（自执行模式生效）/, '从未点过按钮不得称「显式关闭」')
    // 显式写过关闭状态 →「显式关闭」
    const explicit = createLeaderRuntime({ ctx: {}, config: { enabled: true } })
    assert.equal(explicit.setSessionState('off-m22', false).ok, true)
    const text2 = (await explicit.runCommand({
      rawInput: 'status', agent: { id: 'off-m22', session: { header: {} } },
    })).text
    assert.match(text2, /Self 模式：显式关闭（自执行模式生效）/)
    // ON 会话仍是「关」
    const text3 = (await explicit.runCommand({
      rawInput: 'status', agent: { id: 'on-m22', session: { header: {} } },
    })).text
    assert.match(text3, /Self 模式：关/)
  })
})

test('M23：status.source 按门控键覆盖判定（只改无关键=default；改门控键=override）', async () => {
  await withHome(async (dir) => {
    const configPath = join(dir, 'p-status.json')
    const runtime = createLeaderRuntime({ ctx: {}, config: { enabled: false }, configPath })
    runtime.patchConfig({ auditLogMaxMB: 2 })
    assert.equal(runtime.status('fresh-m23', true).source, 'default',
      'config 只改非门控键（auditLogMaxMB）不算 override')
    runtime.patchConfig({ routeGate: 'enforce' })
    assert.equal(runtime.status('fresh-m23', true).source, 'override',
      '门控键（routeGate）被覆盖算 override')
  })
})
