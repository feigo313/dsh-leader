import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createAuditLog, getAuditWriteFailures } from '../lib/audit.js'

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-leader-audit-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('append 自动补 ts 并一行一条 JSON', (t) => {
  const dir = tempDir(t)
  const file = join(dir, 'nested', 'audit.jsonl')
  const log = createAuditLog({
    filePath: file,
    maxMB: 5,
    now: () => Date.parse('2026-03-04T05:06:07.000Z'),
  })

  const written = log.append({ session: 's1', turn: 2, form: 'subagent' })
  assert.deepEqual(written, {
    ts: '2026-03-04T05:06:07.000Z',
    session: 's1',
    turn: 2,
    form: 'subagent',
  })

  const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean)
  assert.equal(lines.length, 1)
  assert.deepEqual(JSON.parse(lines[0]), written)
  assert.deepEqual(log.readAll(), [written])
})

test('record 自带 ts 时以 record 为准', (t) => {
  const dir = tempDir(t)
  const log = createAuditLog({
    filePath: join(dir, 'audit.jsonl'),
    now: () => Date.parse('2026-03-04T05:06:07.000Z'),
  })
  const written = log.append({ ts: '2020-01-01T00:00:00.000Z', x: 1 })
  assert.equal(written.ts, '2020-01-01T00:00:00.000Z')
  assert.equal(log.readAll()[0].ts, '2020-01-01T00:00:00.000Z')
})

test('readAll 保持追加顺序，文件缺失返回空数组', (t) => {
  const dir = tempDir(t)
  const log = createAuditLog({ filePath: join(dir, 'audit.jsonl') })
  assert.deepEqual(log.readAll(), [])

  log.append({ seq: 1 })
  log.append({ seq: 2 })
  log.append({ seq: 3 })
  assert.deepEqual(log.readAll().map((r) => r.seq), [1, 2, 3])
})

test('坏行被跳过，其它记录照读', (t) => {
  const dir = tempDir(t)
  const file = join(dir, 'audit.jsonl')
  const log = createAuditLog({ filePath: file })
  log.append({ seq: 1 })
  // 半行写入（无换行）会和后续追加拼成一行；这里按真实坏行构造：带换行且不是 JSON
  writeFileSync(file, readFileSync(file, 'utf8') + '{"half":\n', 'utf8')
  log.append({ seq: 2 })

  const records = log.readAll()
  assert.deepEqual(records.map((r) => r.seq), [1, 2])
})

test('超过 maxMB 轮转为 file.1，当前文件继续重建', (t) => {
  const dir = tempDir(t)
  const file = join(dir, 'audit.jsonl')
  const log = createAuditLog({ filePath: file, maxMB: 0.0005 }) // 524 字节

  let i = 0
  while (!existsSync(file + '.1') && i < 50) {
    log.append({ i, pad: 'x'.repeat(120) })
    i += 1
  }
  assert.equal(existsSync(file + '.1'), true, '应发生第一次轮转')
  assert.equal(existsSync(file), true, '轮转后当前文件应可继续追加')

  const archived = readFileSync(file + '.1', 'utf8').split('\n').filter(Boolean)
  assert.ok(archived.length >= 1)
  for (const line of archived) JSON.parse(line)

  log.append({ after: 'rotation' })
  assert.equal(log.readAll().at(-1).after, 'rotation')
})

test('最多保留 3 份（当前 + file.1 + file.2），不产生 file.3', (t) => {
  const dir = tempDir(t)
  const file = join(dir, 'audit.jsonl')
  const log = createAuditLog({ filePath: file, maxMB: 0.0002 }) // 209 字节

  let i = 0
  while (!existsSync(file + '.2') && i < 200) {
    log.append({ i, pad: 'y'.repeat(120) })
    i += 1
  }
  assert.equal(existsSync(file + '.2'), true, '应发生第二次轮转')

  for (let n = 0; n < 60; n += 1) log.append({ n, pad: 'z'.repeat(120) })

  assert.equal(existsSync(file + '.3'), false)
  assert.equal(existsSync(file + '.4'), false)

  const files = readdirSync(dir).filter((name) => /^audit\.jsonl(\.\d+)?$/.test(name))
  assert.equal(files.length, 3)
  assert.ok(statSync(file).size > 0)
})

test('目录不存在时自动创建，maxMB 缺省取 5', (t) => {
  const dir = tempDir(t)
  const file = join(dir, 'a', 'b', 'c', 'audit.jsonl')
  const log = createAuditLog({ filePath: file })
  assert.equal(log.maxMB, 5)
  log.append({ ok: true })
  assert.equal(existsSync(file), true)
})

test('append failure is counted once and later writes recover', (t) => {
  const dir = tempDir(t)
  const blocker = join(dir, 'blocked')
  const file = join(blocker, 'audit.jsonl')
  writeFileSync(blocker, 'not a directory')
  const log = createAuditLog({ filePath: file })
  const failuresBefore = log.auditWriteFailures

  assert.throws(() => log.append({ event: 'should-fail' }))
  assert.equal(log.auditWriteFailures, failuresBefore + 1)
  assert.deepEqual(log.readAll(), [])
  assert.equal(log.auditWriteFailures, failuresBefore + 1, 'read failure is not another write failure')

  rmSync(blocker)
  const recovered = log.append({ event: 'recovered' })
  assert.equal(log.auditWriteFailures, failuresBefore + 1)
  assert.deepEqual(log.readAll(), [recovered])
})

test('M7 双写者竞态：后写者不得覆盖先写者归档链，受阻轮转计入 auditWriteFailures', (t) => {
  const dir = tempDir(t)
  const file = join(dir, 'audit.jsonl')
  const failuresBefore = getAuditWriteFailures()
  const logA = createAuditLog({ filePath: file, maxMB: 1 / 1024 / 1024 / 1024, now: () => 4000 })
  const logB = createAuditLog({ filePath: file, maxMB: 1 / 1024 / 1024 / 1024, now: () => 4000 })
  for (let i = 1; i <= 4; i += 1) logA.append({ event: 'A' + i })
  for (let i = 1; i <= 4; i += 1) logB.append({ event: 'B' + i })

  const read = (target) => (existsSync(target)
    ? readFileSync(target, 'utf8').split('\n').filter(Boolean)
      .map((line) => { try { return JSON.parse(line).event } catch { return '<corrupt>' } })
    : [])
  const all = [...read(file), ...read(file + '.1'), ...read(file + '.2')]
  // 修复前：B 的轮转链逐级覆盖 A 的归档（只剩 B4/B3/B2 三条）且失败计数为 0。
  // 修复后：B 检出他写者归档链即停手（宁可超限不丢记录）；A1 由 A 自己的单写者
  // 轮转按 3 份上限正常淘汰——那是保留策略，不是竞态丢失。
  for (const event of ['A2', 'A3', 'A4', 'B1', 'B2', 'B3', 'B4']) {
    assert.ok(all.includes(event), '不应丢失 ' + event + '；存活=' + all.join(','))
  }
  assert.ok(getAuditWriteFailures() > failuresBefore, '跨写者轮转受阻必须计入 auditWriteFailures')
  // 受阻轮转不丢追加：B 的记录全部落在当前文件（超限容忍）
  const current = read(file)
  for (const event of ['B1', 'B2', 'B3', 'B4']) {
    assert.ok(current.includes(event), '当前文件应含 ' + event)
  }
})

test('M7 安全阀：他写者归档长期无人认领时接管，恢复轮转避免无限增长', (t) => {
  const dir = tempDir(t)
  const file = join(dir, 'audit.jsonl')
  const logA = createAuditLog({ filePath: file, maxMB: 5, now: () => 100 })
  logA.append({ event: 'seed' })
  // 模拟「上一进程留下的归档」：手工造 file.1
  writeFileSync(file + '.1', '{"event":"old-writer"}\n', 'utf8')

  const logB = createAuditLog({ filePath: file, maxMB: 1 / 1024 / 1024 / 1024, now: () => 200 })
  // 前 FOREIGN_ARCHIVE_ADOPT_AFTER(16) 次轮转受阻（宁超限不覆盖），之后接管恢复轮转
  for (let i = 1; i <= 17; i += 1) logB.append({ event: 'B' + i })
  assert.equal(existsSync(file + '.1'), true, '接管后当前文件应被归档为 .1')
  const archived = readFileSync(file + '.1', 'utf8').split('\n').filter(Boolean)
    .map((line) => { try { return JSON.parse(line).event } catch { return '<corrupt>' } })
  assert.ok(archived.includes('B1'), '受阻期间的追加记录随原文件一起归档，不丢')
  assert.ok(archived.includes('seed'), '原当前文件内容随 .1 一起归档')
  assert.equal(existsSync(file + '.2'), true, '旧归档链后移为 .2')
  const older = readFileSync(file + '.2', 'utf8').split('\n').filter(Boolean)
    .map((line) => { try { return JSON.parse(line).event } catch { return '<corrupt>' } })
  assert.ok(older.includes('old-writer'), '手工留下的旧归档整体后移，不覆盖')
  assert.equal(existsSync(file + '.3'), false, '仍保持当前+2 份上限')
})
test('M7 单写者连续轮转不被指纹误判停摆（null/null = 同一状态）', (t) => {
  const dir = tempDir(t)
  const file = join(dir, 'audit.jsonl')
  const log = createAuditLog({ filePath: file, maxMB: 1 / 1024 / 1024 / 1024, now: () => 1000 })
  const failuresBefore = log.auditWriteFailures
  for (let i = 1; i <= 6; i++) log.append({ event: 'e' + i })
  const read = (f) => (existsSync(f) ? readFileSync(f, 'utf8').trim().split('\n').map((l) => JSON.parse(l).event) : [])
  // current+2 不变量：最新在当前文件，旧记录逐级后移，.3 不残留
  assert.deepEqual(read(file), ['e6'])
  assert.deepEqual(read(file + '.1'), ['e5'])
  assert.deepEqual(read(file + '.2'), ['e4'])
  assert.equal(existsSync(file + '.3'), false)
  // 修复点：单写者不得因「.2 尚不存在」（null/null）被误判为他写者而停摆
  assert.equal(log.auditWriteFailures, failuresBefore)
})

test('M7 双写者竞态：记录不静默丢，被挡轮转计入 auditWriteFailures', (t) => {
  const dir = tempDir(t)
  const file = join(dir, 'audit.jsonl')
  const logA = createAuditLog({ filePath: file, maxMB: 1 / 1024 / 1024 / 1024, now: () => 4000 })
  const logB = createAuditLog({ filePath: file, maxMB: 1 / 1024 / 1024 / 1024, now: () => 4000 })
  const failuresBefore = logA.auditWriteFailures
  for (let i = 1; i <= 4; i++) logA.append({ event: 'A' + i })
  for (let i = 1; i <= 4; i++) logB.append({ event: 'B' + i })
  const read = (f) => (existsSync(f)
    ? readFileSync(f, 'utf8').trim().split('\n').map((l) => {
      try { return JSON.parse(l).event } catch { return '<corrupt>' }
    })
    : [])
  const all = [...read(file), ...read(file + '.1'), ...read(file + '.2')]
  const alarmed = logA.auditWriteFailures > failuresBefore
  // 验收：8 条全存活，或失败计数 > 0 有报警——绝不「少记录且零报警」
  assert.ok(all.length >= 8 || alarmed, `存活=${all.length}，alarmed=${alarmed}`)
  // 修复核心：B 不覆盖 A 的归档链——A、B 双方记录都至少各剩一条
  assert.ok(all.filter((e) => String(e).startsWith('A')).length >= 1, 'A 方记录必须存活')
  assert.ok(all.filter((e) => String(e).startsWith('B')).length >= 1, 'B 方记录必须存活')
  assert.equal(all.length, all.filter((e) => e === '<corrupt>' || /^(A|B)\d$/.test(String(e))).length)
})

test('M7 接管安全阀：外来归档链连续 16 次无人认领后恢复轮转，不无限膨胀', (t) => {
  const dir = tempDir(t)
  const file = join(dir, 'audit.jsonl')
  // 模拟上一进程留下的归档链：本实例从未轮转过 → 判为外来，先跳过轮转
  writeFileSync(file + '.1', JSON.stringify({ ts: 't', event: 'foreign-1' }) + '\n', 'utf8')
  const log = createAuditLog({ filePath: file, maxMB: 1 / 1024 / 1024 / 1024, now: () => 7000 })
  const failuresBefore = log.auditWriteFailures
  for (let i = 1; i <= 40; i++) log.append({ event: 'e' + i })
  const failures = log.auditWriteFailures - failuresBefore
  assert.ok(failures >= 16, `被挡轮转应计入失败计数：${failures}`)
  // 接管后恢复轮转：本实例记录进入归档链，当前文件收敛（不再无限增长）
  const a1 = existsSync(file + '.1') ? readFileSync(file + '.1', 'utf8') : ''
  assert.match(a1, /"event":"e\d+"/)
  const currentLines = readFileSync(file, 'utf8').trim().split('\n').length
  assert.ok(currentLines < 40, `当前文件应收敛，实际 ${currentLines} 行`)
})
