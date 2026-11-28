import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { apply } from '../index.js'

function mount(config = {}) {
  let section = null
  const ctx = {
    effect: (fn) => { fn(); return () => {} },
    systemPrompt: { section: (s) => { section = s; return () => {} } },
  }
  apply(ctx, config)
  return section
}

const subagent = { agent: { session: { header: { origin: 'subagent' } } } }
const nested = { scope: { session: { header: { delegationDepth: 1 } } } }
const child = { agent: { session: { header: { parentSessionId: 's1' } } } }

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

test('enabled=false 时不注入', () => {
  const s = mount({ enabled: false })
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
