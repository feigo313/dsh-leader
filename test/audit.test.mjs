import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createAuditLog } from '../lib/audit.js'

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
