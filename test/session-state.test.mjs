import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSessionStore, sessionStatePath } from '../lib/session-state.js'

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-leader-ss-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('默认路径 $DSH_HOME/dsh-leader/session-state.json（DSH_HOME 优先）', (t) => {
  const dir = tempDir(t)
  const prev = process.env.DSH_HOME
  process.env.DSH_HOME = dir
  try {
    assert.equal(sessionStatePath(), join(dir, 'dsh-leader', 'session-state.json'))
    const store = createSessionStore()
    assert.equal(store.filePath, join(dir, 'dsh-leader', 'session-state.json'))
  } finally {
    if (prev === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prev
  }
})

test('文件不存在 / sessionId 缺失时返回 globalDefault', (t) => {
  const dir = tempDir(t)
  const store = createSessionStore({ filePath: join(dir, 'nested', 'session-state.json') })
  assert.equal(store.get('s1', true), true)
  assert.equal(store.get('s1', false), false)
  assert.equal(store.get(undefined, true), true)
  assert.equal(store.get('', false), false)
  assert.equal(store.get(null, 'fallback'), 'fallback')
  assert.deepEqual(store.list(), [])
})

test('set 覆盖本会话，list 带 updatedAt（注入时钟）', (t) => {
  const dir = tempDir(t)
  const store = createSessionStore({
    filePath: join(dir, 'nested', 'deep', 'session-state.json'),
    now: () => Date.parse('2026-01-02T03:04:05.000Z'),
  })
  assert.equal(store.set('s1', true), true)
  assert.equal(store.get('s1', false), true)
  assert.equal(store.set('s2', false), true)
  assert.equal(store.get('s2', true), false)
  assert.equal(store.get('s3', true), true)

  const entries = store.list()
  assert.equal(entries.length, 2)
  assert.deepEqual(
    entries.find((e) => e.sessionId === 's1'),
    { sessionId: 's1', enabled: true, updatedAt: '2026-01-02T03:04:05.000Z' },
  )
  assert.deepEqual(
    entries.find((e) => e.sessionId === 's2'),
    { sessionId: 's2', enabled: false, updatedAt: '2026-01-02T03:04:05.000Z' },
  )
})

test('entry：显式条目返回 enabled/updatedAt，无条目或非法 id 返回 null', (t) => {
  const dir = tempDir(t)
  const store = createSessionStore({
    filePath: join(dir, 'session-state.json'),
    now: () => Date.parse('2026-01-02T03:04:05.000Z'),
  })
  assert.equal(store.entry('missing'), null)
  assert.equal(store.entry(undefined), null)
  assert.equal(store.entry(''), null)
  assert.equal(store.set('s-on', true), true)
  assert.deepEqual(store.entry('s-on'), { enabled: true, updatedAt: '2026-01-02T03:04:05.000Z' })
  assert.equal(store.set('s-off', false), true)
  assert.deepEqual(store.entry('s-off'), { enabled: false, updatedAt: '2026-01-02T03:04:05.000Z' })
})

test('updatedAt 跟随每次写入，clear 后回退 globalDefault', (t) => {
  const dir = tempDir(t)
  let clock = Date.parse('2026-02-03T00:00:00.000Z')
  const store = createSessionStore({ filePath: join(dir, 'state.json'), now: () => clock })

  store.set('s1', true)
  clock += 60_000
  store.set('s1', false)
  assert.equal(store.list()[0].updatedAt, '2026-02-03T00:01:00.000Z')

  assert.equal(store.clear('s1'), true)
  assert.equal(store.get('s1', true), true)
  assert.deepEqual(store.list(), [])
  assert.equal(store.clear('s1'), false)
  assert.equal(store.clear(''), false)
})

test('原子写：tmp 不残留，落盘结构与读回一致', (t) => {
  const dir = tempDir(t)
  const file = join(dir, 'dsh-leader', 'session-state.json')
  const store = createSessionStore({ filePath: file })
  store.set('persisted', true)

  const names = readdirSync(join(dir, 'dsh-leader'))
  assert.deepEqual(names, ['session-state.json'])
  assert.equal(existsSync(file + '.tmp'), false)

  const parsed = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(parsed.version, 1)
  assert.equal(parsed.sessions.persisted.enabled, true)

  const reopened = createSessionStore({ filePath: file })
  assert.equal(reopened.get('persisted', false), true)
  assert.equal(reopened.list().length, 1)
})

test('坏 JSON 回退空表不抛错，之后可正常重写', (t) => {
  const dir = tempDir(t)
  const file = join(dir, 'session-state.json')
  mkdirSync(dir, { recursive: true })
  writeFileSync(file, '{ this is not json', 'utf8')

  const store = createSessionStore({ filePath: file })
  assert.equal(store.get('any', true), true)
  assert.deepEqual(store.list(), [])

  assert.equal(store.set('any', false), true)
  assert.equal(store.get('any', true), false)
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).sessions.any.enabled, false)
})

test('坏形状（数组 / 非对象条目）被忽略，不抛错', (t) => {
  const dir = tempDir(t)
  const file = join(dir, 'session-state.json')
  writeFileSync(file, '[1,2,3]', 'utf8')
  let store = createSessionStore({ filePath: file })
  assert.deepEqual(store.list(), [])

  writeFileSync(file, JSON.stringify({ sessions: { s1: { enabled: 'yes' }, s2: { enabled: true } } }), 'utf8')
  store = createSessionStore({ filePath: file })
  assert.deepEqual(store.list(), [{ sessionId: 's2', enabled: true, updatedAt: null }])
  assert.equal(store.get('s1', false), false)
  assert.equal(store.get('s2', false), true)
})

test('sessionId 非法时 set 不落盘也不抛错', (t) => {
  const dir = tempDir(t)
  const file = join(dir, 'session-state.json')
  const store = createSessionStore({ filePath: file })
  assert.equal(store.set(undefined, true), false)
  assert.equal(store.set('', true), false)
  assert.equal(existsSync(file), false)
})
