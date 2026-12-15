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

test('M10：原型链危险键 set 返回 false，不落盘、读回不污染', (t) => {
  const dir = tempDir(t)
  const file = join(dir, 'session-state.json')
  const store = createSessionStore({ filePath: file, now: () => 0 })
  assert.equal(store.set('__proto__', true), false, '__proto__ 必须拒绝')
  assert.equal(store.set('constructor', true), false, 'constructor 必须拒绝')
  assert.equal(store.set('prototype', true), false, 'prototype 必须拒绝')
  assert.equal(existsSync(file), false, '危险键不得触发落盘')
  assert.equal(store.get('__proto__', false), false)
  assert.equal(store.entry('__proto__'), null)
  assert.deepEqual(store.list(), [])
  // 原型未被污染
  assert.equal(({}).enabled, undefined)
})

test('M10：手编文件里的 __proto__ own 键安全落表，不污染原型', (t) => {
  const dir = tempDir(t)
  const file = join(dir, 'session-state.json')
  // JSON.parse 会把 "__proto__" 建成 own 属性；修复前普通对象承接会走 setter 吞条目
  const sessions = JSON.parse('{"__proto__": {"enabled": true}}')
  writeFileSync(file, JSON.stringify({ version: 1, sessions }), 'utf8')
  const store = createSessionStore({ filePath: file })
  assert.equal(store.get('__proto__', false), true, '条目安全读回（键安全落盘分支）')
  assert.equal(store.list().length, 1)
  assert.equal({}.polluted, undefined, 'Object.prototype 未被污染')
  // 危险键依旧不能通过 set 写入
  assert.equal(store.set('__proto__', false), false)
})

test('M9：永久性写失败（目录被文件挡死）返回 false 且 lastError 有明确信号', (t) => {
  const dir = tempDir(t)
  const blocker = join(dir, 'blocked')
  writeFileSync(blocker, 'not a directory', 'utf8')
  const store = createSessionStore({ filePath: join(blocker, 'nested', 'session-state.json') })
  assert.equal(store.set('s1', true), false, '写失败必须返回 false（不许静默）')
  const err = store.lastError()
  assert.ok(err !== null, 'lastError 应有失败信号')
  assert.match(err.message, /ENOTDIR|EPERM|EACCES/)
  assert.equal(err.attempts, 1, '非瞬时错误不重试')

  // 排障后重写成功：lastError 清空
  rmSync(blocker, { force: true })
  assert.equal(store.set('s1', true), true)
  assert.equal(store.lastError(), null, '成功写入后失败信号清空')
})

test('M9：两实例交替写同一文件全部成功，tmp 无残留', (t) => {
  const dir = tempDir(t)
  const file = join(dir, 'session-state.json')
  const storeA = createSessionStore({ filePath: file, now: () => 0 })
  const storeB = createSessionStore({ filePath: file, now: () => 0 })
  for (let i = 0; i < 40; i += 1) {
    assert.equal(storeA.set('a' + i, true), true)
    assert.equal(storeB.set('b' + i, false), true)
  }
  assert.equal(storeA.lastError(), null)
  assert.equal(storeB.lastError(), null)
  assert.equal(storeA.list().length, 80, '读写一致：80 条都在')
  const names = readdirSync(dir).filter((name) => name.endsWith('.tmp'))
  assert.deepEqual(names, [], '重试路径不得残留 tmp')
})
test('M10 set 层拒绝原型危险键：返回 false、不落盘、无条目', (t) => {
  const dir = tempDir(t)
  const file = join(dir, 'session-state.json')
  const store = createSessionStore({ filePath: file })
  for (const key of ['__proto__', 'constructor', 'prototype']) {
    assert.equal(store.set(key, true), false, key)
  }
  assert.equal(existsSync(file), false) // 拒绝即不落盘
  assert.equal(store.get('__proto__', 'GD'), 'GD')
  assert.equal(store.entry('__proto__'), null)
  assert.deepEqual(store.list(), [])
})

test('M10 纵深防御：手编文件里的 __proto__/constructor 键安全落表可读、不被 setter 吞掉', (t) => {
  const dir = tempDir(t)
  const file = join(dir, 'session-state.json')
  // 必须用原始字符串写盘：对象字面量的 __proto__: 会触发原型 setter，根本写不进 JSON
  writeFileSync(file, '{"version":1,"sessions":{"__proto__":{"enabled":true,"updatedAt":"t0"},"constructor":{"enabled":false},"real":{"enabled":true}}}', 'utf8')
  const store = createSessionStore({ filePath: file })
  assert.deepEqual(store.list().map((row) => row.sessionId).sort(), ['__proto__', 'constructor', 'real'])
  assert.equal(store.get('__proto__', false), true)
  assert.equal(store.get('constructor', true), false)
  // 正常 set 不破坏既有危险键条目（无原型表承接）
  assert.equal(store.set('real', false), true)
  assert.deepEqual(store.list().map((row) => row.sessionId).sort(), ['__proto__', 'constructor', 'real'])
})

test('M9 写失败有明确信号：set 返回 false + lastError() 可读（ENOTDIR 不空转重试）', (t) => {
  const dir = tempDir(t)
  const blocked = join(dir, 'blocked-home')
  writeFileSync(blocked, 'x', 'utf8') // 用文件挡住目录创建 → ENOTDIR，重试无意义
  const store = createSessionStore({ filePath: join(blocked, 'dsh-leader', 'session-state.json') })
  assert.equal(store.set('sess', true), false)
  const err = store.lastError()
  assert.ok(err, '写失败必须留下明信号，不许静默')
  assert.equal(err.code, 'ENOTDIR')
  assert.equal(err.attempts, 1) // 非瞬时错误：1 次尝试即如实失败
  assert.equal(typeof err.at, 'string')
  assert.match(err.message, /ENOTDIR/)
})

test('M9 瞬时错误走指数退避重试（rename 撞目录）', (t) => {
  const dir = tempDir(t)
  const target = join(dir, 'state.json')
  mkdirSync(target) // 目标位置是个目录：rename 必败
  const store = createSessionStore({ filePath: target })
  assert.equal(store.set('x', true), false)
  const err = store.lastError()
  assert.ok(err)
  if (process.platform === 'win32') {
    // Windows：rename 撞目录报 EPERM（瞬时集合内）→ 1 次首发 + 3 次退避重试
    assert.ok(['EPERM', 'EBUSY'].includes(err.code), `code=${err.code}`)
    assert.equal(err.attempts, 4)
  } else {
    // POSIX：rename 撞目录报 EISDIR，不在瞬时集合 → 1 次尝试直接失败
    assert.equal(err.code, 'EISDIR')
    assert.equal(err.attempts, 1)
  }
})

test('M9 写成功后 lastError() 清空；初始无失败', (t) => {
  const dir = tempDir(t)
  const file = join(dir, 'session-state.json')
  const store = createSessionStore({ filePath: file })
  assert.equal(store.lastError(), null)
  assert.equal(store.set('a', true), true)
  assert.equal(store.lastError(), null)
})
