import test from 'node:test'
import assert from 'node:assert/strict'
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
