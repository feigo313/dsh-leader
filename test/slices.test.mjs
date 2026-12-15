import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_SCOPE_TTL_MS,
  isPlaceholderScope,
  normalizeScope,
  overlaps,
  createScopeRegistry,
  PUBLIC_FILES,
} from '../lib/slices.js'

test('normalizeScope：Windows/Unix 统一、去尾斜杠、小写、去 ./、解析 ..', () => {
  assert.equal(normalizeScope('Src\\A\\'), 'src/a')
  assert.equal(normalizeScope('src/a///'), 'src/a')
  assert.equal(normalizeScope('./src/a'), 'src/a')
  assert.equal(normalizeScope('  SRC/A  '), 'src/a')
  assert.equal(normalizeScope('src/./a'), 'src/a')
  assert.equal(normalizeScope('src/../a'), 'a')
  assert.equal(normalizeScope('src/**'), 'src')
})

test('normalizeScope：根形态与无效输入', () => {
  for (const root of ['.', './', '*', '**', '/', '\\']) assert.equal(normalizeScope(root), '.')
  assert.equal(normalizeScope('src/'), 'src')
  assert.equal(normalizeScope('src'), 'src')
  assert.equal(normalizeScope(''), '')
  assert.equal(normalizeScope('   '), '')
  assert.equal(normalizeScope(null), '')
  assert.equal(normalizeScope(undefined), '')
  assert.equal(normalizeScope(42), '')
})

test('overlaps：真前缀 / 相等 / 同名前缀陷阱 / 根', () => {
  assert.equal(overlaps('src/a', 'src/a'), true)
  assert.equal(overlaps('src/a/', 'SRC\\A\\b.js'), true)
  assert.equal(overlaps('src/a/b', 'src/a'), true)
  assert.equal(overlaps('docs', 'docs/x/y/z'), true)
  // 前缀必须落在路径分隔符上，src/a 不能吃 src/ab
  assert.equal(overlaps('src/a', 'src/ab'), false)
  assert.equal(overlaps('src/a', 'src/b'), false)
  assert.equal(overlaps('.', 'src/any'), true)
  assert.equal(overlaps('src/a', '.'), true)
  // 无效 scope 不参与相交
  assert.equal(overlaps('', 'src/a'), false)
})

test('registry：第二位 owner 的相交范围被拒，且冲突不落库', () => {
  const reg = createScopeRegistry({ now: () => 1000 })
  const first = reg.tryRegister({ owner: 'worker-a', scopes: ['src/a/'], sessionId: 's1', turn: 1 })
  assert.equal(first.ok, true)
  assert.deepEqual(first.conflicts, [])

  const blocked = reg.tryRegister({ owner: 'worker-b', scopes: ['src/a/index.js'], sessionId: 's1', turn: 1 })
  assert.equal(blocked.ok, false)
  assert.equal(blocked.conflicts.length, 1)
  const [conflict] = blocked.conflicts
  assert.equal(conflict.kind, 'scope-overlap')
  assert.equal(conflict.owner, 'worker-b')
  assert.equal(conflict.heldBy, 'worker-a')
  assert.equal(conflict.scope, 'src/a/index.js')
  assert.equal(conflict.registeredScope, 'src/a')
  assert.equal(conflict.turn, 1)

  const after = reg.tryRegister({ owner: 'worker-b', scopes: ['src/b/'], sessionId: 's1', turn: 1 })
  assert.equal(after.ok, true)
  const snapshot = reg.snapshot()
  assert.equal(snapshot.sessions.length, 1)
  assert.deepEqual(snapshot.sessions[0].entries.map((e) => e.owner), ['worker-a', 'worker-b'])
  assert.deepEqual(snapshot.sessions[0].entries[0], {
    owner: 'worker-a',
    scopes: ['src/a'],
    sessionId: 's1',
    turn: 1,
    at: 1000,
  })
})

test('registry：非相交范围并行放行；同名前缀陷阱不误判', () => {
  const reg = createScopeRegistry()
  assert.equal(reg.tryRegister({ owner: 'a', scopes: ['src/a'], sessionId: 's1', turn: 1 }).ok, true)
  assert.equal(reg.tryRegister({ owner: 'b', scopes: ['src/ab'], sessionId: 's1', turn: 1 }).ok, true)
  assert.equal(reg.tryRegister({ owner: 'c', scopes: ['docs'], sessionId: 's1', turn: 1 }).ok, true)
  assert.equal(reg.snapshot().sessions[0].entries.length, 3)
})

test('registry：同 owner 追加范围合并为一条，且不与自己冲突', () => {
  const reg = createScopeRegistry({ now: () => 7 })
  reg.tryRegister({ owner: 'w', scopes: ['src/a'], sessionId: 's1', turn: 1 })
  const again = reg.tryRegister({ owner: 'w', scopes: ['src/a/b', 'docs'], sessionId: 's1', turn: 2 })
  assert.equal(again.ok, true)
  const entries = reg.snapshot().sessions[0].entries
  assert.equal(entries.length, 1)
  assert.deepEqual(entries[0].scopes, ['src/a', 'docs'])
  assert.equal(entries[0].turn, 2)
})

test('registry：公共文件单 owner，跨 owner 第二次登记即冲突', () => {
  const reg = createScopeRegistry()
  assert.equal(reg.tryRegister({ owner: 'a', scopes: [PUBLIC_FILES[0]], sessionId: 's1', turn: 1 }).ok, true)
  const blocked = reg.tryRegister({ owner: 'b', scopes: ['README.md'], sessionId: 's1', turn: 2 })
  assert.equal(blocked.ok, false)
  assert.equal(blocked.conflicts.length, 1)
  assert.equal(blocked.conflicts[0].kind, 'public-file')
  assert.equal(blocked.conflicts[0].scope, 'readme.md')
  assert.equal(blocked.conflicts[0].heldBy, 'a')
})

test('registry：锁文件 / 入口 / package.json 同样走白名单', () => {
  const reg = createScopeRegistry()
  assert.equal(reg.tryRegister({ owner: 'a', scopes: ['package.json', 'pnpm-lock.yaml', 'index.js'], sessionId: 's1', turn: 1 }).ok, true)
  const blocked = reg.tryRegister({ owner: 'b', scopes: ['PNPM-LOCK.YAML'], sessionId: 's1', turn: 1 })
  assert.equal(blocked.ok, false)
  assert.equal(blocked.conflicts[0].kind, 'public-file')
})

test('registry：同 owner 重登公共文件是幂等的（单 owner 语义不变）', () => {
  const reg = createScopeRegistry()
  assert.equal(reg.tryRegister({ owner: 'a', scopes: ['package.json'], sessionId: 's1', turn: 1 }).ok, true)
  assert.equal(reg.tryRegister({ owner: 'a', scopes: ['PACKAGE.JSON'], sessionId: 's1', turn: 2 }).ok, true)
  const snapshot = reg.snapshot()
  assert.deepEqual(snapshot.sessions[0].publicOwners, { 'package.json': 'a' })
  assert.equal(snapshot.sessions[0].entries.length, 1)
})

test('registry：会话隔离，clearSession 只清指定会话', () => {
  const reg = createScopeRegistry()
  reg.tryRegister({ owner: 'a', scopes: ['src/a'], sessionId: 's1', turn: 1 })
  assert.equal(reg.tryRegister({ owner: 'b', scopes: ['src/a'], sessionId: 's2', turn: 1 }).ok, true)
  assert.equal(reg.clearSession('s1'), 1)
  assert.deepEqual(reg.snapshot().sessions.map((s) => s.sessionId), ['s2'])
  assert.equal(reg.clearSession(), 1)
  assert.deepEqual(reg.snapshot().sessions, [])
})

test('registry：非法入参一律拒绝且不落库', () => {
  const reg = createScopeRegistry()
  const noOwner = reg.tryRegister({ owner: '  ', scopes: ['src/a'], sessionId: 's1' })
  assert.equal(noOwner.ok, false)
  assert.equal(noOwner.conflicts[0].kind, 'invalid-owner')

  // 单字符串 scopes 也接受
  assert.equal(reg.tryRegister({ owner: 'a', scopes: 'src/a', sessionId: 's1' }).ok, true)

  const emptyScope = reg.tryRegister({ owner: 'b', scopes: [''], sessionId: 's1' })
  assert.equal(emptyScope.ok, false)
  assert.equal(emptyScope.conflicts[0].kind, 'invalid-scope')

  const noScopes = reg.tryRegister({ owner: 'b', scopes: [], sessionId: 's1' })
  assert.equal(noScopes.ok, false)
  assert.equal(noScopes.conflicts[0].kind, 'no-scopes')

  const wrongType = reg.tryRegister({ owner: 'b', scopes: 42, sessionId: 's1' })
  assert.equal(wrongType.ok, false)
  assert.equal(wrongType.conflicts[0].kind, 'invalid-scopes')

  assert.deepEqual(reg.snapshot().sessions[0].entries.map((e) => e.owner), ['a'])
})

test('registry：快照是深拷贝，改它不影响内部状态', () => {
  const reg = createScopeRegistry()
  reg.tryRegister({ owner: 'a', scopes: ['src/a'], sessionId: 's1', turn: 1 })
  const snapshot = reg.snapshot()
  snapshot.sessions[0].entries[0].scopes.push('src/z')
  snapshot.sessions[0].entries.push({ owner: 'x' })
  snapshot.sessions[0].publicOwners['index.js'] = 'x'
  const fresh = reg.snapshot()
  assert.deepEqual(fresh.sessions[0].entries.map((e) => e.owner), ['a'])
  assert.deepEqual(fresh.sessions[0].entries[0].scopes, ['src/a'])
  assert.deepEqual(fresh.sessions[0].publicOwners, {})
})

test('registry：未给 sessionId 时落到默认会话，不与具名会话串号', () => {
  const reg = createScopeRegistry()
  assert.equal(reg.tryRegister({ owner: 'a', scopes: ['src/a'], turn: 1 }).ok, true)
  assert.equal(reg.tryRegister({ owner: 'b', scopes: ['src/a'], sessionId: 's1', turn: 1 }).ok, true)
  assert.deepEqual(reg.snapshot().sessions.map((s) => s.sessionId), ['(default)', 's1'])
})

test('占位符：none（只读）/-/无/n/a 归一为空、不登记', () => {
  const placeholders = [
    'none（只读）', 'NONE（只读）', 'none(read-only)', 'none',
    '-', '—', '无', '无（只读）', 'N/A', 'n/a', 'n.a.', '待定', '只读',
  ]
  for (const raw of placeholders) {
    assert.equal(isPlaceholderScope(raw), true, raw)
    assert.equal(normalizeScope(raw), '', raw)
  }
  // 非占位符不受影响：带括注的真实路径保留原样（不静默剥括注）
  assert.equal(isPlaceholderScope('src/a'), false)
  assert.equal(normalizeScope('src/a（旧路径）'), 'src/a（旧路径）')

  const reg = createScopeRegistry({ now: () => 0 })
  const all = reg.tryRegister({ owner: 'a', scopes: placeholders, sessionId: 's1' })
  assert.equal(all.ok, true)
  assert.deepEqual(all.scopes, [])
  assert.deepEqual(reg.snapshot().sessions, [])
})

test('registry：TTL 到期后不再参与冲突判定，重登会续期', () => {
  let now = 0
  const reg = createScopeRegistry({ now: () => now, ttlMs: 1000 })
  assert.equal(reg.tryRegister({ owner: 'a', scopes: ['src/a'], sessionId: 's1' }).ok, true)

  now = 800
  // 同 owner 重登续期：expiresAt 从 1000 推到 1800
  assert.equal(reg.tryRegister({ owner: 'a', scopes: ['src/a'], sessionId: 's1' }).ok, true)
  now = 999
  assert.equal(reg.tryRegister({ owner: 'b', scopes: ['src/a'], sessionId: 's1' }).ok, false)
  now = 1799
  assert.equal(reg.tryRegister({ owner: 'b', scopes: ['src/a'], sessionId: 's1' }).ok, false)

  // 到期后登记被惰性清掉：新 owner 可登记，快照里不再有旧 owner
  now = 1800
  assert.equal(reg.tryRegister({ owner: 'b', scopes: ['src/a'], sessionId: 's1' }).ok, true)
  assert.deepEqual(reg.snapshot().sessions[0].entries.map((entry) => entry.owner), ['b'])
})

test('registry：releaseOwner 幂等、只删指定 owner、不误删其它 owner', () => {
  const reg = createScopeRegistry({ now: () => 0 })
  assert.equal(reg.tryRegister({ owner: 'a', scopes: ['src/a', 'README.md'], sessionId: 's1' }).ok, true)
  assert.equal(reg.tryRegister({ owner: 'b', scopes: ['src/b'], sessionId: 's1' }).ok, true)

  assert.equal(reg.releaseOwner('s1', 'a'), 1)
  // 幂等：再释放同一 owner 返回 0，不影响 b
  assert.equal(reg.releaseOwner('s1', 'a'), 0)
  const snapshot = reg.snapshot()
  assert.deepEqual(snapshot.sessions[0].entries.map((entry) => entry.owner), ['b'])
  assert.deepEqual(snapshot.sessions[0].publicOwners, {})

  // 释放后 a 的 scope 可以重新登记；b 仍占位
  assert.equal(reg.tryRegister({ owner: 'c', scopes: ['src/a'], sessionId: 's1' }).ok, true)
  assert.equal(reg.tryRegister({ owner: 'd', scopes: ['src/b'], sessionId: 's1' }).ok, false)
  // 不存在的会话 / 空 owner 列表：安全返回 0
  assert.equal(reg.releaseOwner('missing', 'a'), 0)
  assert.equal(reg.releaseOwners('s1', []), 0)
})

test('registry：默认 TTL 是 10 分钟，过期条目不再参与判定', () => {
  assert.equal(DEFAULT_SCOPE_TTL_MS, 10 * 60_000)
  let now = 0
  const reg = createScopeRegistry({ now: () => now })
  reg.tryRegister({ owner: 'a', scopes: ['src/a'], sessionId: 's1' })
  now = DEFAULT_SCOPE_TTL_MS - 1
  assert.equal(reg.tryRegister({ owner: 'b', scopes: ['src/a'], sessionId: 's1' }).ok, false)
  now = DEFAULT_SCOPE_TTL_MS
  assert.equal(reg.tryRegister({ owner: 'b', scopes: ['src/a'], sessionId: 's1' }).ok, true)
})

test('registry：touchOwners 为存活 owner 续期，不新增登记', () => {
  let now = 0
  const reg = createScopeRegistry({ now: () => now, ttlMs: 1000 })
  assert.equal(reg.tryRegister({ owner: 'a', scopes: ['src/a'], sessionId: 's1' }).ok, true)

  now = 900
  assert.equal(reg.touchOwners('s1', ['a']), 1)
  // a 的到期时刻从 1000 续到 1900：到期判定不再误杀
  now = 1500
  assert.equal(reg.tryRegister({ owner: 'b', scopes: ['src/a'], sessionId: 's1' }).ok, false)

  // 不存在的会话 / 空 owner / 未登记 owner：安全返回 0，不新增条目
  assert.equal(reg.touchOwners('missing', ['a']), 0)
  assert.equal(reg.touchOwners('s1', []), 0)
  assert.equal(reg.touchOwners('s1', ['ghost']), 0)
  assert.deepEqual(reg.snapshot().sessions[0].entries.map((entry) => entry.owner), ['a'])
})

test('0.5.1 回归：同 owner 先小后大，登记必须升级（不再吞大范围）', () => {
  const reg = createScopeRegistry({ now: () => 0 })
  assert.equal(reg.tryRegister({ owner: 'a', scopes: ['src/a'], sessionId: 's1', turn: 1 }).ok, true)
  // a 扩到全仓：登记升级成覆盖 '.'，而不是被旧 src/a 吞掉
  assert.equal(reg.tryRegister({ owner: 'a', scopes: ['.'], sessionId: 's1', turn: 2 }).ok, true)
  const snap = reg.snapshot()
  assert.deepEqual(snap.sessions[0].entries[0].scopes, ['.'], '旧 src/a 应被根折叠掉')

  // 旧 bug 的实测漏检场景：B 派 src/b 必须被拒
  const blocked = reg.tryRegister({ owner: 'b', scopes: ['src/b'], sessionId: 's1', turn: 3 })
  assert.equal(blocked.ok, false)
  assert.equal(blocked.conflicts[0].kind, 'scope-overlap')
  assert.equal(blocked.conflicts[0].heldBy, 'a')
  assert.equal(blocked.conflicts[0].registeredScope, '.')
})

test('0.5.1：同 owner 向中间层级升级也会折叠子登记', () => {
  const reg = createScopeRegistry({ now: () => 0 })
  reg.tryRegister({ owner: 'a', scopes: ['src/a/x', 'src/a/y'], sessionId: 's1', turn: 1 })
  // a 扩到 src：两条子登记折叠成 src
  assert.equal(reg.tryRegister({ owner: 'a', scopes: ['src'], sessionId: 's1', turn: 2 }).ok, true)
  assert.deepEqual(reg.snapshot().sessions[0].entries[0].scopes, ['src'])
  // 幂等方向不变：被已有范围覆盖的新声明不新增条目
  assert.equal(reg.tryRegister({ owner: 'a', scopes: ['src/a/z'], sessionId: 's1', turn: 3 }).ok, true)
  assert.deepEqual(reg.snapshot().sessions[0].entries[0].scopes, ['src'])
})

test('0.5.1 回归：词法越界的两点段归一为空，登记时拒绝', () => {
  // 越界不再被吞成根或同名子路径
  assert.equal(normalizeScope('..'), '')
  assert.equal(normalizeScope('../x.js'), '')
  assert.equal(normalizeScope('a/../../b'), '')
  // 正常词法抵消不受影响
  assert.equal(normalizeScope('src/../a'), 'a')
  assert.equal(normalizeScope('a/../b'), 'b')
  // 越界 scope 视为无效：不与任何范围相交，登记按 invalid-scope 拒绝
  assert.equal(overlaps('..', 'src/a'), false)
  const reg = createScopeRegistry()
  const bad = reg.tryRegister({ owner: 'a', scopes: ['../x.js'], sessionId: 's1' })
  assert.equal(bad.ok, false)
  assert.equal(bad.conflicts[0].kind, 'invalid-scope')
  assert.deepEqual(reg.snapshot().sessions, [], '越界声明不得留下半登记')
})
test('M8 占位符整值精确匹配：todo（整值）仍占位，todo/sub 不再被黑名单吞掉', () => {
  assert.equal(isPlaceholderScope('todo'), true)
  assert.equal(isPlaceholderScope('TODO'), true) // 大小写不敏感
  assert.equal(isPlaceholderScope('todo（只读）'), true) // 尾随括注剥掉后整值命中，语义不变
  assert.equal(isPlaceholderScope('-'), true)
  assert.equal(isPlaceholderScope('n/a'), true)
  // 带路径分隔符的值一律按真实 scope 处理
  assert.equal(isPlaceholderScope('todo/sub'), false)
  assert.equal(isPlaceholderScope('none/sub'), false)
  assert.equal(normalizeScope('todo/sub'), 'todo/sub')
  assert.equal(normalizeScope('TODO/SUB'), 'todo/sub')
})

test('M8 todo/sub 冲突可见：第二 owner 登记同路径必须报冲突；整值 todo 仍按占位符跳过', () => {
  const registry = createScopeRegistry({ now: () => 1_000 })
  const first = registry.tryRegister({ owner: 'w1', scopes: 'todo/sub', sessionId: 's' })
  assert.equal(first.ok, true)
  assert.deepEqual(first.scopes, ['todo/sub'])
  const second = registry.tryRegister({ owner: 'w2', scopes: 'todo/sub', sessionId: 's' })
  assert.equal(second.ok, false)
  assert.ok(second.conflicts.some((row) => row.kind === 'scope-overlap'))
  const third = registry.tryRegister({ owner: 'w3', scopes: 'todo', sessionId: 's' })
  assert.equal(third.ok, true)
  assert.deepEqual(third.scopes, [])
  assert.ok(third.skipped >= 1)
})

test('M15 normalizeScope 保留 UNC 前缀与绝对根，不再与相对路径假等价', () => {
  assert.equal(normalizeScope('\\\\srv\\share\\x'), '//srv/share/x')
  assert.equal(normalizeScope('srv/share/x'), 'srv/share/x')
  assert.notEqual(normalizeScope('\\\\srv\\share\\x'), normalizeScope('srv/share/x'))
  assert.equal(overlaps('\\\\srv\\share\\x', 'srv/share/x'), false)
  // 同一 UNC 共享内仍正常相交
  assert.equal(overlaps('\\\\srv\\share\\x', '\\\\srv\\share'), true)
  // 绝对根同理
  assert.equal(normalizeScope('/src/a'), '/src/a')
  assert.equal(overlaps('/src/a', 'src/a'), false)
  assert.equal(overlaps('/src/a', '/src'), true)
  // 盘符根：g:/ 罩得住 g:/x，罩不住同名相对目录
  assert.equal(normalizeScope('G:/'), 'g:')
  assert.equal(overlaps('G:/', 'G:/x'), true)
  assert.equal(overlaps('G:/', 'g'), false)
  // 根形态与越界语义不变
  assert.equal(normalizeScope('/'), '.')
  assert.equal(normalizeScope('*'), '.')
  assert.equal(normalizeScope('..'), '')
  assert.equal(normalizeScope('a/../b'), 'b')
})
