/**
 * lib/slices.js — 切片写入范围的归一与冲突判定（纯函数，无 IO）。
 *
 * 只按「声明」判定路径前缀相交，不读磁盘（PLAN §4.4）。
 * 规范形：小写、正斜杠、去尾斜杠与 ./、词法解析 ..；根（. / * / ** / /）覆盖一切。
 * 公共文件（README / package.json / 入口 index.js / 锁文件）在会话内默认单 owner。
 */

/** 公共文件白名单（根目录名，已小写）。默认单 owner。 */
export const PUBLIC_FILES = Object.freeze([
  'readme.md',
  'readme',
  'package.json',
  'index.js',
  'pnpm-lock.yaml',
  'package-lock.json',
])

const ROOT_FORMS = new Set(['.', './', '*', '**', '**/*', './**', '/', '\\'])
const DEFAULT_SESSION = '(default)'

const typeName = (value) => (value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value)

/** 归一为比较用的规范形；非字符串/空串返回 ''（无效，不参与相交）。 */
export function normalizeScope(raw) {
  if (typeof raw !== 'string') return ''
  const text = raw.trim().replace(/\\/g, '/').toLowerCase()
  if (!text) return ''
  if (ROOT_FORMS.has(text)) return '.'

  const parts = text.split('/').filter((part) => part && part !== '.')
  while (parts.length > 0 && (parts[parts.length - 1] === '**' || parts[parts.length - 1] === '*')) {
    parts.pop()
  }
  const out = []
  for (const part of parts) {
    if (part === '..') out.pop()
    else out.push(part)
  }
  return out.length > 0 ? out.join('/') : '.'
}

/** 前缀相交：相等、a 是 b 的真前缀或反之；根覆盖一切；任一无效则不相交。 */
export function overlaps(a, b) {
  const left = normalizeScope(a)
  const right = normalizeScope(b)
  if (!left || !right) return false
  if (left === '.' || right === '.') return true
  return left === right || left.startsWith(right + '/') || right.startsWith(left + '/')
}

/**
 * 会话级 scope 登记表。
 * - 同一 scope 只允许一个 owner：新 owner 与已登记 scope 相交即冲突。
 * - 同一 owner 再登记（追加范围 / 重试）不算冲突，范围合并进同一条 entry。
 * - 公共文件：不同 owner 第二次登记即冲突；同一 owner 重登幂等（单 owner 语义不变）。
 * - 一次调用全有或全无：任一 scope 冲突整条拒绝，不留半登记状态。
 * @param {{ now?: () => number, publicFiles?: string[] }} [options] now 可注入时钟（测试用）
 */
export function createScopeRegistry(options = {}) {
  const now = typeof options.now === 'function' ? options.now : Date.now
  const publicFiles = new Set(
    (Array.isArray(options.publicFiles) ? options.publicFiles : PUBLIC_FILES).map((file) => normalizeScope(file)),
  )
  const sessions = new Map()

  const sessionKey = (sessionId) =>
    typeof sessionId === 'string' && sessionId.length > 0 ? sessionId : DEFAULT_SESSION

  function bucketOf(key) {
    let bucket = sessions.get(key)
    if (!bucket) {
      bucket = { entries: [], publicOwners: new Map() }
      sessions.set(key, bucket)
    }
    return bucket
  }

  function tryRegister({ owner, scopes, sessionId, turn } = {}) {
    const key = sessionKey(sessionId)
    if (typeof owner !== 'string' || !owner.trim()) {
      return {
        ok: false,
        conflicts: [
          { kind: 'invalid-owner', reason: 'owner 必须是非空字符串', scope: null, owner: null, heldBy: null, registeredScope: null },
        ],
        owner: null,
        scopes: [],
        sessionId: key,
      }
    }
    const who = owner.trim()

    const rawList = typeof scopes === 'string' ? [scopes] : Array.isArray(scopes) ? scopes : null
    const conflicts = []
    const normalized = []
    if (rawList === null) {
      conflicts.push({
        kind: 'invalid-scopes',
        reason: 'scopes 必须是字符串或字符串数组',
        scope: null,
        owner: who,
        heldBy: null,
        registeredScope: null,
      })
    } else {
      for (const raw of rawList) {
        if (typeof raw !== 'string' || !raw.trim()) {
          conflicts.push({
            kind: 'invalid-scope',
            reason: `scope 必须是非空字符串（收到 ${typeName(raw)}）`,
            scope: null,
            owner: who,
            heldBy: null,
            registeredScope: null,
          })
          continue
        }
        const scope = normalizeScope(raw)
        if (!scope) {
          conflicts.push({
            kind: 'invalid-scope',
            reason: `scope「${raw}」归一后为空`,
            scope: null,
            owner: who,
            heldBy: null,
            registeredScope: null,
          })
          continue
        }
        if (!normalized.includes(scope)) normalized.push(scope)
      }
    }
    if (conflicts.length === 0 && normalized.length === 0) {
      conflicts.push({ kind: 'no-scopes', reason: '没有可登记的 scope', scope: null, owner: who, heldBy: null, registeredScope: null })
    }
    if (conflicts.length > 0) {
      return { ok: false, conflicts, owner: who, scopes: normalized, sessionId: key }
    }

    const bucket = bucketOf(key)
    for (const scope of normalized) {
      // 公共文件先判：命中就只报这一条，避免与通用相交重复报同一对
      if (publicFiles.has(scope)) {
        const heldBy = bucket.publicOwners.get(scope)
        if (heldBy && heldBy !== who) {
          conflicts.push({
            kind: 'public-file',
            reason: `公共文件「${scope}」本会话已由 ${heldBy} 独占`,
            scope,
            owner: who,
            heldBy,
            registeredScope: scope,
            turn: null,
          })
          continue
        }
      }
      for (const entry of bucket.entries) {
        if (entry.owner === who) continue
        for (const held of entry.scopes) {
          if (!overlaps(scope, held)) continue
          conflicts.push({
            kind: 'scope-overlap',
            reason: `scope「${scope}」与 ${entry.owner} 已登记的「${held}」相交`,
            scope,
            owner: who,
            heldBy: entry.owner,
            registeredScope: held,
            turn: entry.turn,
          })
        }
      }
    }
    if (conflicts.length > 0) {
      return { ok: false, conflicts, owner: who, scopes: normalized, sessionId: key }
    }

    const at = now()
    const turnValue = turn ?? null
    let entry = bucket.entries.find((item) => item.owner === who)
    if (entry) {
      for (const scope of normalized) {
        if (!entry.scopes.some((held) => overlaps(held, scope))) entry.scopes.push(scope)
      }
      entry.turn = turnValue
      entry.at = at
    } else {
      entry = { owner: who, scopes: [...normalized], sessionId: key, turn: turnValue, at }
      bucket.entries.push(entry)
    }
    for (const scope of normalized) {
      if (publicFiles.has(scope)) bucket.publicOwners.set(scope, who)
    }

    return { ok: true, conflicts: [], owner: who, scopes: normalized, sessionId: key }
  }

  /** 清一个会话的登记；不传 sessionId 清空全部。返回清掉的会话数。 */
  function clearSession(sessionId) {
    if (sessionId === undefined || sessionId === null) {
      const count = sessions.size
      sessions.clear()
      return count
    }
    return sessions.delete(sessionKey(sessionId)) ? 1 : 0
  }

  /** 只读快照（深拷贝）：给 /leader status 与测试断言用。 */
  function snapshot() {
    const rows = []
    for (const [sessionId, bucket] of sessions) {
      rows.push({
        sessionId,
        entries: bucket.entries.map((entry) => ({
          owner: entry.owner,
          scopes: [...entry.scopes],
          sessionId: entry.sessionId,
          turn: entry.turn,
          at: entry.at,
        })),
        publicOwners: Object.fromEntries(bucket.publicOwners),
      })
    }
    rows.sort((a, b) => (a.sessionId < b.sessionId ? -1 : a.sessionId > b.sessionId ? 1 : 0))
    return { sessions: rows }
  }

  return { tryRegister, clearSession, snapshot }
}
