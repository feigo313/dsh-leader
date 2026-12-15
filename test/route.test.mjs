import test from 'node:test'
import assert from 'node:assert/strict'
import {
  parseDispatchHeader,
  normalizeRouteForm,
  MAX_PROMPT_CHARS,
  PARSE_REASON,
} from '../lib/route.js'

const good = [
  '[ROUTE] 形态=subagent｜理由=单点实现｜写入范围=src/a/｜验收=npm test 全绿',
  '[SLICE-1] owner=worker-a｜scope=src/a/｜产出=src/a/index.js｜验收=npm test',
  '',
  '任务正文：只改 src/a，不要碰 index.js。',
].join('\n')

test('正常头：全角分隔符，ROUTE 与切片字段全部解析', () => {
  const r = parseDispatchHeader(good)
  assert.equal(r.ok, true)
  assert.deepEqual(r.errors, [])
  assert.equal(r.route.form, 'subagent')
  assert.equal(r.route.formRaw, 'subagent')
  assert.equal(r.route.reason, '单点实现')
  assert.equal(r.route.writeScope, 'src/a/')
  assert.equal(r.route.acceptance, 'npm test 全绿')
  assert.equal(r.slices.length, 1)
  const slice = r.slices[0]
  assert.equal(slice.id, 1)
  assert.equal(slice.owner, 'worker-a')
  assert.equal(slice.scope, 'src/a/')
  assert.equal(slice.deliverable, 'src/a/index.js')
  assert.equal(slice.acceptance, 'npm test')
  assert.deepEqual(slice.errors, [])
})

test('半角 | 与 = 同样接受；形态别名 subagent_fork 归一为 fork', () => {
  const r = parseDispatchHeader(
    '[ROUTE] 形态=subagent_fork | 理由=x | 写入范围=src/ | 验收=ok\n[SLICE-1] owner=w1 | scope=src/ | 产出=f | 验收=ok',
  )
  assert.equal(r.ok, true)
  assert.equal(r.route.form, 'fork')
  assert.equal(r.route.formRaw, 'subagent_fork')
})

test('normalizeRouteForm：合法值、大小写、别名、未知', () => {
  assert.equal(normalizeRouteForm(' SUBAGENT '), 'subagent')
  assert.equal(normalizeRouteForm('subagent_omp'), 'omp')
  assert.equal(normalizeRouteForm('parallel_slices'), 'parallel-slices')
  assert.equal(normalizeRouteForm('teams'), 'teams')
  assert.equal(normalizeRouteForm('solo'), null)
  assert.equal(normalizeRouteForm(undefined), null)
})

test('缺 ROUTE 必填字段：逐条报错，仍回填已解析的形态', () => {
  const r = parseDispatchHeader('[ROUTE] 形态=subagent｜理由=x')
  assert.equal(r.ok, false)
  assert.equal(r.route.form, 'subagent')
  assert.equal(r.route.writeScope, null)
  assert.ok(r.errors.some((e) => e.includes('缺字段「写入范围」')), r.errors.join(' / '))
  assert.ok(r.errors.some((e) => e.includes('缺字段「验收」')), r.errors.join(' / '))
})

test('形态不在枚举内：报错并列出全部合法值', () => {
  const r = parseDispatchHeader('[ROUTE] 形态=solo｜理由=x｜写入范围=src/｜验收=ok')
  assert.equal(r.ok, false)
  assert.equal(r.route.form, null)
  const error = r.errors.find((e) => e.includes('solo'))
  assert.ok(error)
  assert.ok(error.includes('parallel-slices'))
})

test('缺 SLICE 字段：按切片编号定位，好切片不受牵连', () => {
  const r = parseDispatchHeader(
    [
      '[ROUTE] 形态=parallel-slices｜理由=x｜写入范围=src/｜验收=ok',
      '[SLICE-1] owner=w1｜scope=src/a/',
      '[SLICE-2] owner=w2｜scope=src/b/｜产出=f｜验收=ok',
    ].join('\n'),
  )
  assert.equal(r.ok, false)
  assert.ok(r.errors.some((e) => e.startsWith('[SLICE-1]') && e.includes('产出')), r.errors.join(' / '))
  assert.ok(r.errors.some((e) => e.startsWith('[SLICE-1]') && e.includes('验收')), r.errors.join(' / '))
  assert.equal(r.slices.length, 2)
  assert.equal(r.slices[1].owner, 'w2')
  assert.deepEqual(r.slices[1].errors, [])
})

test('坏分隔符（逗号）：点名坏分隔符，同时报出被吞掉的字段', () => {
  const r = parseDispatchHeader('[ROUTE] 形态=subagent，理由=x｜写入范围=src/｜验收=ok')
  assert.equal(r.ok, false)
  assert.ok(r.errors.some((e) => e.includes('坏分隔符')), r.errors.join(' / '))
  assert.ok(r.errors.some((e) => e.includes('理由')), r.errors.join(' / '))
})

test('非字符串 prompt：ok=false 并说明收到的类型', () => {
  for (const bad of [null, undefined, 42, { prompt: 'x' }, ['[ROUTE]']]) {
    const r = parseDispatchHeader(bad)
    assert.equal(r.ok, false)
    assert.equal(r.route, null)
    assert.deepEqual(r.slices, [])
    assert.ok(r.errors[0].includes('字符串'), r.errors[0])
  }
})

test('超长 prompt：按长度先拒，reason 专用，不与缺头混淆', () => {
  const r = parseDispatchHeader('x'.repeat(MAX_PROMPT_CHARS + 1))
  assert.equal(r.ok, false)
  assert.equal(r.reason, PARSE_REASON.PROMPT_TOO_LONG)
  assert.equal(r.reason, 'prompt-too-long')
  assert.equal(r.route, null)
  assert.deepEqual(r.slices, [])
  assert.ok(r.errors[0].includes('派活正文超长'), r.errors[0])
  assert.ok(r.errors[0].includes(String(MAX_PROMPT_CHARS + 1)), r.errors[0])
  assert.ok(r.errors[0].includes(String(MAX_PROMPT_CHARS)), r.errors[0])
  assert.ok(r.errors[0].includes('请先拆小'), r.errors[0])
  assert.ok(r.errors[0].includes('不是缺 [ROUTE] 头'), r.errors[0])
})

test('长度边界：恰好 20000 字符的合法派活头通过，20001 被拒', () => {
  const head = '[ROUTE] 形态=subagent｜理由=边界｜写入范围=src/｜验收=ok\n'
  const exact = head + 'x'.repeat(MAX_PROMPT_CHARS - head.length)
  assert.equal(exact.length, MAX_PROMPT_CHARS)
  const edge = parseDispatchHeader(exact)
  assert.equal(edge.ok, true, edge.errors.join(' / '))
  assert.equal(edge.reason, null)

  const over = parseDispatchHeader(exact + 'x')
  assert.equal(over.ok, false)
  assert.equal(over.reason, PARSE_REASON.PROMPT_TOO_LONG)
})

test('空 prompt / 首行不是 ROUTE / ROUTE 不在第一行', () => {
  const empty = parseDispatchHeader('   \n\n')
  assert.equal(empty.ok, false)
  assert.equal(empty.reason, PARSE_REASON.PROMPT_EMPTY)
  assert.ok(empty.errors[0].includes('[ROUTE]'), empty.errors[0])

  // [ROUTE] 只在行中间出现（不是头）→ 按「首行不是头」报，不误判成位置错误
  const noHead = parseDispatchHeader('先做点别的\n再写 [ROUTE]')
  assert.equal(noHead.ok, false)
  assert.equal(noHead.reason, PARSE_REASON.ROUTE_HEADER_MISSING)
  assert.ok(noHead.errors[0].includes('首行不是 [ROUTE] 头'), noHead.errors[0])

  const misplaced = parseDispatchHeader('任务标题\n[ROUTE] 形态=subagent｜理由=x｜写入范围=s｜验收=ok')
  assert.equal(misplaced.ok, false)
  assert.ok(misplaced.errors[0].includes('第 2 行'), misplaced.errors[0])
})

test('ROUTE 前的空行与头之间的正文行都不影响解析', () => {
  const r = parseDispatchHeader(
    [
      '',
      '',
      '[ROUTE] 形态=teams｜理由=x｜写入范围=src/｜验收=ok',
      '正文一句',
      '[SLICE-1] owner=w1｜scope=src/｜产出=f｜验收=ok',
      '再一句正文',
    ].join('\n'),
  )
  assert.equal(r.ok, true)
  assert.equal(r.route.form, 'teams')
  assert.equal(r.slices.length, 1)
  assert.equal(r.slices[0].scope, 'src/')
})

test('切片编号重复 / 坏切片头都要报错', () => {
  const r = parseDispatchHeader(
    [
      '[ROUTE] 形态=parallel-slices｜理由=x｜写入范围=src/｜验收=ok',
      '[SLICE-1] owner=a｜scope=src/a｜产出=f｜验收=ok',
      '[SLICE-1] owner=b｜scope=src/b｜产出=f｜验收=ok',
      '[SLICE-x] owner=c｜scope=src/c｜产出=f｜验收=ok',
    ].join('\n'),
  )
  assert.equal(r.ok, false)
  assert.ok(r.errors.some((e) => e.includes('编号重复')), r.errors.join(' / '))
  assert.ok(r.errors.some((e) => e.includes('坏切片头')), r.errors.join(' / '))
})

test('字段重复声明与坏字段段：头部残段（无 = 且无上一字段）报坏字段段，重复键照报', () => {
  const r = parseDispatchHeader('[ROUTE] 孤段｜形态=subagent｜理由=a｜理由=b｜写入范围=src/｜验收=ok')
  assert.equal(r.reason, PARSE_REASON.INVALID_DECLARATION)
  assert.equal(r.ok, false)
  assert.ok(r.errors.some((e) => e.includes('重复声明')), r.errors.join(' / '))
  assert.ok(r.errors.some((e) => e.includes('坏字段段')), r.errors.join(' / '))
})

test('M4 新语义：尾部无 = 段并入上一字段值，不再报坏字段段', () => {
  const r = parseDispatchHeader('[ROUTE] 形态=subagent｜理由=a｜理由=b｜写入范围=src/｜验收=ok｜孤段')
  assert.equal(r.ok, false) // 仍因「理由」重复声明失败
  assert.ok(r.errors.some((e) => e.includes('重复声明')), r.errors.join(' / '))
  assert.ok(!r.errors.some((e) => e.includes('坏字段段')), r.errors.join(' / '))
  assert.equal(r.route.acceptance, 'ok｜孤段')
})

test('M4：理由值含全角裸 ｜ 按续接并入，值完整保留（audit 报告原例）', () => {
  const r = parseDispatchHeader('[ROUTE] 形态=subagent｜理由=生成 JSON｜含竖线｜写入范围=lib/route.js｜验收=npm test 全绿')
  assert.equal(r.ok, true, r.errors.join(' / '))
  assert.deepEqual(r.errors, [])
  assert.equal(r.route.reason, '生成 JSON｜含竖线')
  assert.equal(r.route.writeScope, 'lib/route.js')
  assert.equal(r.route.acceptance, 'npm test 全绿')
})

test('M5：空格前缀的字段形子串按自由文本放行（中文别名同样收窄）', () => {
  const r = parseDispatchHeader('[ROUTE] 形态=subagent｜理由=参考 形态=teams 的写法｜写入范围=src/｜验收=ok')
  assert.equal(r.ok, true, r.errors.join(' / '))
  assert.deepEqual(r.errors, [])
  assert.equal(r.route.reason, '参考 形态=teams 的写法')
})

test('可选 model/effort：缺失为 null，provider/model 与纯 model 都接受', () => {
  const base = '[ROUTE] 形态=subagent｜理由=x｜写入范围=src/｜验收=ok'
  const none = parseDispatchHeader(base)
  assert.equal(none.ok, true)
  assert.equal(none.route.model, null)
  assert.equal(none.route.effort, null)

  const full = parseDispatchHeader(base + '｜model=DeepSeek/V4.1｜effort=HIGH')
  assert.equal(full.ok, true)
  assert.deepEqual(full.errors, [])
  assert.equal(full.route.model, 'DeepSeek/V4.1')
  assert.equal(full.route.effort, 'high')

  const bare = parseDispatchHeader(base + '｜Model=gpt-4o｜Effort=xhigh')
  assert.equal(bare.ok, true)
  assert.equal(bare.route.model, 'gpt-4o')
  assert.equal(bare.route.effort, 'xhigh')
})

test('可选字段不影响必填校验；空值视同未声明', () => {
  const empty = parseDispatchHeader(
    '[ROUTE] 形态=subagent｜理由=x｜写入范围=src/｜验收=ok｜model=｜effort=',
  )
  assert.equal(empty.ok, true)
  assert.equal(empty.route.model, null)
  assert.equal(empty.route.effort, null)

  const missing = parseDispatchHeader('[ROUTE] 形态=subagent｜理由=x｜model=a/b｜effort=high')
  assert.equal(missing.ok, false)
  assert.ok(missing.errors.some((e) => e.includes('写入范围')))
  assert.equal(missing.route.model, 'a/b')
  assert.equal(missing.route.effort, 'high')
})

test('effort 不硬校验枚举：未知值只 trim+小写，不报错', () => {
  const spaced = parseDispatchHeader(
    '[ROUTE] 形态=subagent｜理由=x｜写入范围=src/｜验收=ok｜effort=  超 级 高  ',
  )
  assert.equal(spaced.ok, true)
  assert.deepEqual(spaced.errors, [])
  assert.equal(spaced.route.effort, '超 级 高')

  const odd = parseDispatchHeader(
    '[ROUTE] 形态=subagent｜理由=x｜写入范围=src/｜验收=ok｜effort=HIGHEST',
  )
  assert.equal(odd.ok, true)
  assert.equal(odd.route.effort, 'highest')

  const blank = parseDispatchHeader(
    '[ROUTE] 形态=subagent｜理由=x｜写入范围=src/｜验收=ok｜effort=   ',
  )
  assert.equal(blank.ok, true)
  assert.equal(blank.route.effort, null)
})

test('空值字段视同缺字段', () => {
  const r = parseDispatchHeader('[ROUTE] 形态=subagent｜理由=｜写入范围=src/｜验收=ok')
  assert.equal(r.ok, false)
  assert.ok(r.errors.some((e) => e.includes('理由') && e.includes('空')), r.errors.join(' / '))
})
