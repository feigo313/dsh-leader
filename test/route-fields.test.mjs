import test from 'node:test'
import assert from 'node:assert/strict'
import { parseDispatchHeader } from '../lib/route.js'

// 英文合同 protocol.default.md §3/§4 的写法，必须与中文写法都能过门禁。
const enRoute = (extra = '') =>
  '[ROUTE] form=subagent｜reason=single point fix｜write-scope=lib/route.js｜acceptance=npm test green' + extra
const zhRoute = (extra = '') =>
  '[ROUTE] 形态=subagent｜理由=单点实现｜写入范围=lib/route.js｜验收=npm test 全绿' + extra

test('纯英文 [ROUTE]：form/reason/write-scope/acceptance + model/effort 全部回填', () => {
  const r = parseDispatchHeader(enRoute('｜model=DeepSeek/V4.1｜effort=HIGH'))
  assert.equal(r.ok, true, r.errors.join(' / '))
  assert.deepEqual(r.errors, [])
  assert.equal(r.route.form, 'subagent')
  assert.equal(r.route.formRaw, 'subagent')
  assert.equal(r.route.reason, 'single point fix')
  assert.equal(r.route.writeScope, 'lib/route.js')
  assert.equal(r.route.acceptance, 'npm test green')
  assert.equal(r.route.model, 'DeepSeek/V4.1')
  assert.equal(r.route.effort, 'high')
})

test('纯中文 [ROUTE]：原有写法不回归', () => {
  const r = parseDispatchHeader(zhRoute())
  assert.equal(r.ok, true, r.errors.join(' / '))
  assert.deepEqual(r.errors, [])
  assert.equal(r.route.form, 'subagent')
  assert.equal(r.route.reason, '单点实现')
  assert.equal(r.route.writeScope, 'lib/route.js')
  assert.equal(r.route.acceptance, 'npm test 全绿')
})

test('中英混用 [ROUTE]：同一头里两种字段名并存也能过', () => {
  const r = parseDispatchHeader('[ROUTE] form=fork｜理由=混用｜write-scope=src/｜验收=ok｜Model=gpt-4o｜Effort=xhigh')
  assert.equal(r.ok, true, r.errors.join(' / '))
  assert.deepEqual(r.errors, [])
  assert.equal(r.route.form, 'fork')
  assert.equal(r.route.reason, '混用')
  assert.equal(r.route.writeScope, 'src/')
  assert.equal(r.route.acceptance, 'ok')
  assert.equal(r.route.model, 'gpt-4o')
  assert.equal(r.route.effort, 'xhigh')
})

test('英文字段名大小写不敏感：readFields 已 lower-case key，别名也要跟得上', () => {
  const r = parseDispatchHeader('[ROUTE] FORM=teams｜REASON=case｜WRITE-SCOPE=src/｜ACCEPTANCE=ok')
  assert.equal(r.ok, true, r.errors.join(' / '))
  assert.equal(r.route.form, 'teams')
  assert.equal(r.route.reason, 'case')
  assert.equal(r.route.writeScope, 'src/')
  assert.equal(r.route.acceptance, 'ok')
})

test('英文 [SLICE-n]：owner/scope/output/acceptance 回填 deliverable/acceptance', () => {
  const r = parseDispatchHeader(
    [
      enRoute(),
      '[SLICE-1] owner=worker-a｜scope=src/a/｜output=src/a/index.js｜acceptance=npm test',
    ].join('\n'),
  )
  assert.equal(r.ok, true, r.errors.join(' / '))
  assert.deepEqual(r.errors, [])
  assert.equal(r.slices.length, 1)
  assert.equal(r.slices[0].owner, 'worker-a')
  assert.equal(r.slices[0].scope, 'src/a/')
  assert.equal(r.slices[0].deliverable, 'src/a/index.js')
  assert.equal(r.slices[0].acceptance, 'npm test')
  assert.deepEqual(r.slices[0].errors, [])
})

test('中文 [SLICE-n]：原有写法不回归', () => {
  const r = parseDispatchHeader(
    [
      zhRoute(),
      '[SLICE-1] owner=w1｜scope=src/｜产出=f｜验收=ok',
    ].join('\n'),
  )
  assert.equal(r.ok, true, r.errors.join(' / '))
  assert.equal(r.slices[0].deliverable, 'f')
  assert.equal(r.slices[0].acceptance, 'ok')
})

test('缺字段仍要报错：加别名不能放松必填校验（英文头 + 英文切片）', () => {
  const route = parseDispatchHeader('[ROUTE] form=subagent｜reason=x')
  assert.equal(route.ok, false)
  assert.ok(route.errors.some((e) => e.includes('缺字段「写入范围」')), route.errors.join(' / '))
  assert.ok(route.errors.some((e) => e.includes('缺字段「验收」')), route.errors.join(' / '))

  const slice = parseDispatchHeader(
    [enRoute(), '[SLICE-1] owner=w1｜scope=src/'].join('\n'),
  )
  assert.equal(slice.ok, false)
  assert.ok(slice.errors.some((e) => e.includes('产出')), slice.errors.join(' / '))
  assert.ok(slice.errors.some((e) => e.includes('验收')), slice.errors.join(' / '))
})

test('别名归一后仍查重复：form 与 形态 同指一字段，写了两遍要报错', () => {
  const r = parseDispatchHeader('[ROUTE] form=a｜形态=b｜reason=x｜write-scope=s｜acceptance=ok')
  assert.equal(r.ok, false)
  assert.ok(r.errors.some((e) => e.includes('重复声明')), r.errors.join(' / '))
})

test('英文头坏分隔符（逗号）照样被抓，不能偏爱英文写法', () => {
  const r = parseDispatchHeader('[ROUTE] form=subagent,reason=x｜write-scope=s｜acceptance=ok')
  assert.equal(r.ok, false)
  assert.ok(r.errors.some((e) => e.includes('坏分隔符')), r.errors.join(' / '))
})

// ==== M4/M5（audit 2026-12-15 修复波次 1）：值内自由文本不再误伤，真坏分隔符仍拦 ====

test('M4：值含裸 |（半角）按续接并入上一字段，值完整保留', () => {
  const r = parseDispatchHeader('[ROUTE] form=subagent｜reason=fix A | B｜write-scope=src/｜acceptance=tests pass')
  assert.equal(r.ok, true, r.errors.join(' / '))
  assert.deepEqual(r.errors, [])
  assert.equal(r.route.reason, 'fix A | B')
  assert.equal(r.route.writeScope, 'src/')
  assert.equal(r.route.acceptance, 'tests pass')
})

test('M4：值含裸 | 时 write-scope 与 [SLICE-n] 联动解析不受牵连', () => {
  const r = parseDispatchHeader(
    [
      '[ROUTE] form=subagent｜reason=fix A | B｜write-scope=lib/route.js｜acceptance=npm test green',
      '[SLICE-1] owner=w1｜scope=src/a/｜output=src/a/index.js｜acceptance=npm test',
    ].join('\n'),
  )
  assert.equal(r.ok, true, r.errors.join(' / '))
  assert.equal(r.route.writeScope, 'lib/route.js')
  assert.equal(r.slices.length, 1)
  assert.equal(r.slices[0].scope, 'src/a/')
  assert.deepEqual(r.slices[0].errors, [])
})

test('M5 探针 r17：reason 值含 " output=" 不再误拒', () => {
  const r = parseDispatchHeader('[ROUTE] form=subagent｜reason=告诉 worker output=逐行 JSON｜write-scope=b｜acceptance=c')
  assert.equal(r.ok, true, r.errors.join(' / '))
  assert.equal(r.route.reason, '告诉 worker output=逐行 JSON')
})

test('M5 探针 r18：reason 值含 " form=" 不再误拒', () => {
  const r = parseDispatchHeader('[ROUTE] form=subagent｜reason=use form=omp for batch｜write-scope=b｜acceptance=c')
  assert.equal(r.ok, true, r.errors.join(' / '))
  assert.equal(r.route.reason, 'use form=omp for batch')
})

test('M5 探针 r19：acceptance 值含 " scope=" 不再误拒', () => {
  const r = parseDispatchHeader('[ROUTE] form=subagent｜reason=a｜write-scope=b｜acceptance=diff scope=src only')
  assert.equal(r.ok, true, r.errors.join(' / '))
  assert.equal(r.route.acceptance, 'diff scope=src only')
})

test('真坏分隔符：分号/顿号连接两个字段仍报错（收窄只放行空格前缀）', () => {
  const semicolon = parseDispatchHeader('[ROUTE] form=subagent；reason=x｜write-scope=s｜acceptance=ok')
  assert.equal(semicolon.ok, false)
  assert.ok(semicolon.errors.some((e) => e.includes('坏分隔符')), semicolon.errors.join(' / '))

  const dunhao = parseDispatchHeader('[ROUTE] form=subagent、reason=x｜write-scope=s｜acceptance=ok')
  assert.equal(dunhao.ok, false)
  assert.ok(dunhao.errors.some((e) => e.includes('坏分隔符')), dunhao.errors.join(' / '))
})

test('M4×M5 自洽：续接段（未知前缀并入上一字段）内的逗号坏分隔符仍被发现', () => {
  const r = parseDispatchHeader('[ROUTE] form=subagent｜reason=先说结论｜备注, acceptance=没写｜write-scope=s')
  assert.equal(r.ok, false)
  assert.ok(r.errors.some((e) => e.includes('坏分隔符')), r.errors.join(' / '))
})

test('未知前缀段并入上一字段值（whatever=y 进 reason，不开新字段）', () => {
  const r = parseDispatchHeader('[ROUTE] form=subagent｜reason=x|whatever=y｜write-scope=s｜acceptance=ok')
  assert.equal(r.ok, true, r.errors.join(' / '))
  assert.deepEqual(r.errors, [])
  assert.equal(r.route.reason, 'x|whatever=y')
})

test('无上一字段的开头残段仍报坏字段段：=x 缺字段名 / 未知键缺 =，两种文案保持', () => {
  const noName = parseDispatchHeader('[ROUTE] =x｜form=subagent｜reason=a｜write-scope=s｜acceptance=ok')
  assert.equal(noName.ok, false)
  assert.ok(noName.errors.some((e) => e.includes('坏字段段') && e.includes('缺少字段名')), noName.errors.join(' / '))

  const junk = parseDispatchHeader('[ROUTE] junk=x｜form=subagent｜reason=a｜write-scope=s｜acceptance=ok')
  assert.equal(junk.ok, false)
  assert.ok(junk.errors.some((e) => e.includes('坏字段段') && e.includes('应为 key=value')), junk.errors.join(' / '))
})
