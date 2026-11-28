import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { classifySelfExec } from '../lib/self-exec.js'
import { SELF_EXEC_SAMPLE_CATEGORIES, selfExecSamples } from './fixtures/self-exec-samples.mjs'

/**
 * self-exec 分类器快照测试。
 *
 * 锁的是「一次调用的分类结果」：classification / pathsCount / reasonKind。
 * 故意不锁路径文本：分类器的路径归一策略可以变，只要分类、路径条数与 reason 类别不变。
 * golden 文件只允许这三个字段，出现路径串即测试失败。
 */

const HERE = dirname(fileURLToPath(import.meta.url))
const GOLDEN_PATH = join(HERE, 'fixtures', 'self-exec-golden.json')
const GOLDEN = JSON.parse(readFileSync(GOLDEN_PATH, 'utf8'))

const CLASSIFICATIONS = ['mutation', 'run', 'read', 'dispatch', 'other']
const MUTATION_REASONS = ['write-tool', 'shell-write', 'code-write', 'args-probe']
const GOLDEN_FIELDS = ['classification', 'pathsCount', 'reasonKind']

/** 覆盖度下限：样本被删或类别丢失时先在这里失败，而不是静默缩小快照。 */
const CATEGORY_MINIMUMS = Object.freeze({
  'file-tools': 6,
  'shell-write': 10,
  'code-fs': 8,
  dispatch: 4,
  boundaries: 7,
})

/** 一次样本在 golden 里的投影；classification 之外的类别 reasonKind 为 null。 */
function project(sample) {
  const result = classifySelfExec(sample.tool, sample.args)
  const { classification } = result
  if (classification === 'mutation') {
    const paths = result.mutation?.paths
    return {
      classification,
      pathsCount: Array.isArray(paths) ? paths.length : 0,
      reasonKind: result.mutation?.reason ?? null,
    }
  }
  return {
    classification,
    pathsCount: 0,
    reasonKind: classification === 'dispatch' ? 'dispatch' : null,
  }
}

function projectAll(samples) {
  const actual = {}
  for (const sample of samples) actual[sample.id] = project(sample)
  return actual
}

/** expected/actual 都是 { [id]: {classification, pathsCount, reasonKind} }。 */
function diffProjections(expected, actual) {
  const diffs = []
  const actualIds = new Set(Object.keys(actual))
  for (const id of Object.keys(expected)) {
    if (!actualIds.has(id)) {
      diffs.push({ id, field: '<sample>', expected: 'present', actual: 'missing' })
      continue
    }
    for (const field of GOLDEN_FIELDS) {
      if (expected[id][field] !== actual[id][field]) {
        diffs.push({ id, field, expected: expected[id][field], actual: actual[id][field] })
      }
    }
  }
  for (const id of actualIds) {
    if (!Object.prototype.hasOwnProperty.call(expected, id)) {
      diffs.push({ id, field: '<golden>', expected: 'entry', actual: 'missing' })
    }
  }
  return diffs
}

function cell(value) {
  if (value === null) return 'null'
  if (value === undefined) return '(undefined)'
  return String(value)
}

/** 失败时把漂移打成表：id / 字段 / golden / 实际。 */
function formatDiffs(diffs) {
  const header = ['id', 'field', 'golden', 'actual']
  const rows = diffs.map((diff) => [diff.id, diff.field, cell(diff.expected), cell(diff.actual)])
  const widths = header.map((name, index) => Math.max(name.length, ...rows.map((row) => row[index].length)))
  const render = (row) => row.map((text, index) => text.padEnd(widths[index])).join('  ')
  return [
    '自执行分类器快照漂移（' + diffs.length + ' 项）：',
    render(header),
    widths.map((width) => '-'.repeat(width)).join('  '),
    ...rows.map(render),
    '确认这是有意的口径变化后，更新 test/fixtures/self-exec-golden.json（只写 classification/pathsCount/reasonKind）。',
  ].join('\n')
}

test('快照样本：数量 ≥30，ID 唯一，类别覆盖达标', () => {
  assert.ok(selfExecSamples.length >= 30, '快照样本只有 ' + selfExecSamples.length + ' 条，少于 30 条下限')

  const ids = new Set()
  for (const sample of selfExecSamples) {
    assert.match(sample.id, /^[a-z0-9]+(?:-[a-z0-9]+)*$/, '样本 id 必须是 kebab-case: ' + sample.id)
    assert.equal(ids.has(sample.id), false, '样本 id 重复: ' + sample.id)
    ids.add(sample.id)
    assert.equal(typeof sample.tool, 'string', sample.id + ' 缺少工具名')
    assert.ok(sample.tool.trim().length > 0, sample.id + ' 工具名为空')
    assert.ok(
      sample.args !== null && typeof sample.args === 'object' && !Array.isArray(sample.args),
      sample.id + ' 的 args 必须是对象',
    )
    assert.equal(typeof sample.note, 'string', sample.id + ' 缺少 note')
    assert.ok(sample.note.trim().length > 0, sample.id + ' note 为空')
    assert.ok(SELF_EXEC_SAMPLE_CATEGORIES.includes(sample.category), sample.id + ' 类别非法: ' + sample.category)
  }

  const categories = [...new Set(selfExecSamples.map((sample) => sample.category))].sort()
  assert.deepEqual(categories, [...SELF_EXEC_SAMPLE_CATEGORIES].sort(), '样本类别必须覆盖全部必需类别')

  for (const [category, minimum] of Object.entries(CATEGORY_MINIMUMS)) {
    const count = selfExecSamples.filter((sample) => sample.category === category).length
    assert.ok(count >= minimum, category + ' 样本 ' + count + ' 条，少于下限 ' + minimum + ' 条')
  }
})

test('golden 形状：只锁分类 / 路径数 / reason 类别，不锁路径文本', () => {
  assert.deepEqual(
    Object.keys(GOLDEN).sort(),
    selfExecSamples.map((sample) => sample.id).sort(),
    'golden 条目必须与样本 id 一一对应',
  )

  for (const [id, entry] of Object.entries(GOLDEN)) {
    assert.deepEqual(
      Object.keys(entry).sort(),
      [...GOLDEN_FIELDS].sort(),
      id + ' 的 golden 只允许 ' + GOLDEN_FIELDS.join(' / ') + ' 三个字段',
    )
    assert.ok(CLASSIFICATIONS.includes(entry.classification), id + ' classification 非法: ' + entry.classification)
    assert.ok(Number.isInteger(entry.pathsCount) && entry.pathsCount >= 0, id + ' pathsCount 必须是非负整数')
    if (entry.classification === 'mutation') {
      assert.ok(
        MUTATION_REASONS.includes(entry.reasonKind),
        id + ' mutation 的 reasonKind 非法: ' + entry.reasonKind,
      )
    } else if (entry.classification === 'dispatch') {
      assert.equal(entry.reasonKind, 'dispatch', id + ' dispatch 的 reasonKind 必须是 dispatch')
    } else {
      assert.equal(entry.reasonKind, null, id + ' 非 mutation/dispatch 的 reasonKind 必须是 null')
    }
  }

  const serialized = readFileSync(GOLDEN_PATH, 'utf8')
  assert.equal(/[\/]/.test(serialized), false, 'golden 不得包含路径分隔符：路径文本故意不锁')
})

test('分类结果与 golden 快照一致（漂移时打印 diff）', () => {
  const diffs = diffProjections(GOLDEN, projectAll(selfExecSamples))
  if (diffs.length > 0) assert.fail(formatDiffs(diffs))
})

test('快照比对能捕获回归：分类 / 路径数 / reason 任一项变化都会报错', () => {
  const actual = projectAll(selfExecSamples)
  const mutated = structuredClone(GOLDEN)

  const readSample = selfExecSamples.find((sample) => actual[sample.id].classification === 'read')
  assert.ok(readSample, '需要至少一条 read 样本用于回归自检')
  mutated[readSample.id].classification = 'run'
  mutated[readSample.id].reasonKind = null

  const multiPathSample = selfExecSamples.find((sample) => actual[sample.id].pathsCount >= 2)
  assert.ok(multiPathSample, '需要至少一条 pathsCount ≥2 的样本用于回归自检')
  mutated[multiPathSample.id].pathsCount += 1

  const shellReasonSample = selfExecSamples.find((sample) => actual[sample.id].reasonKind === 'shell-write')
  assert.ok(shellReasonSample, '需要至少一条 shell-write 样本用于回归自检')
  mutated[shellReasonSample.id].reasonKind = 'code-write'

  const diffs = diffProjections(mutated, actual)
  assert.ok(diffs.length >= 3, '注入 3 处变化后至少应报 3 项：\n' + formatDiffs(diffs))
  assert.ok(
    diffs.some((diff) => diff.id === readSample.id && diff.field === 'classification' && diff.actual === 'read'),
    '分类回归未被捕获',
  )
  assert.ok(
    diffs.some((diff) => diff.id === multiPathSample.id && diff.field === 'pathsCount'),
    '路径数回归未被捕获',
  )
  assert.ok(
    diffs.some((diff) => diff.id === shellReasonSample.id && diff.field === 'reasonKind'),
    'reason 回归未被捕获',
  )

  const dropped = structuredClone(GOLDEN)
  delete dropped[readSample.id]
  const missing = diffProjections(dropped, actual)
  assert.ok(
    missing.some((diff) => diff.id === readSample.id && diff.field === '<golden>'),
    '样本在 golden 里缺失时未被捕获',
  )
})

test('路径文本不参与快照：换路径但分类/条数不变时投影相同', () => {
  const first = project({ tool: 'write', args: { file_path: 'src/one.js' } })
  const second = project({ tool: 'write', args: { file_path: 'docs/two.md' } })
  assert.deepEqual(first, second, 'write 换路径文本不应改变投影（golden 不锁路径）')

  const codeA = project({ tool: 'run_code', args: { code: "fs.writeFileSync('a.txt', 'x')" } })
  const codeB = project({ tool: 'run_code', args: { code: "fs.writeFileSync('nested/b.json', 'x')" } })
  assert.deepEqual(codeA, codeB, 'run_code 换路径文本不应改变投影（golden 不锁路径）')
  assert.deepEqual(codeA, { classification: 'mutation', pathsCount: 1, reasonKind: 'code-write' })
})
