/**
 * lib/slices.js — 切片写入范围的归一与冲突判定（纯函数，无 IO）。
 *
 * 只按「声明」判定路径前缀相交，不读磁盘（PLAN §4.4）。
 * 规范形：小写、正斜杠、去尾斜杠与 ./、词法解析 ..；根（. / * / ** / /）覆盖一切。
 * 公共文件（README / package.json / 入口 index.js / 锁文件）在会话内默认单 owner。
 *
 * B1 生命周期（0.5.0）：登记不再永久占位——
 * - owner 释放：releaseOwner / releaseOwners 只删指定 owner，幂等，不动其它 owner；
 * - TTL：entry 带 expiresAt，过期条目不再参与冲突判定（第二道保险）；
 * - 占位符：none（只读）/ - / 无 / n/a 这类写法不是真实路径，归一为 ''，不登记。
 *
 * 0.5.1：同 owner 追加更大范围走「祖先折叠」（foldScopeInto）——先 src/a 后 . 会升级成 ['.']，
 * 不再把大范围吞在旧小范围后面；词法越界的两点段（../x.js）归一为 ''（无效 scope，登记时拒绝）。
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

/** 登记默认 TTL（毫秒）：owner 没等到 subagent/end 时，过期即不再占位（10 分钟）。 */
export const DEFAULT_SCOPE_TTL_MS = 10 * 60_000

/**
 * 占位符黑名单：写入范围写成「只读 / 无产出」时的常见说法，不是真实路径。
 * 允许尾随括注（全角/半角）：none（只读）、无(read-only) 剥掉括注后再判。
 * M8：只按「整值精确匹配」判定——带子路径的真实目录（todo/sub）不在黑名单里，
 * 绝不因首段像占位符被吞。
 */
const PLACEHOLDER_FORMS = new Set([
  '-', '--', '—', '–', '_',
  'n/a', 'na', 'n.a.', 'none', 'nil', 'null', 'undefined',
  'tbd', 'todo', '待定', '不适用', '只读', 'read-only', 'readonly',
  '无', '無', '没有', '沒有', '暂无', '暫無', '无。', '無。',
])
const TRAILING_NOTE_RE = /\s*[（(][^（()）]*[)）]\s*$/u

const typeName = (value) => (value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value)

/** 去掉尾随括注（只用于占位符判定，不参与路径归一）。 */
function stripTrailingNote(text) {
  let current = text
  for (let depth = 0; depth < 3; depth += 1) {
    const next = current.replace(TRAILING_NOTE_RE, '').trim()
    if (next === current) break
    current = next
  }
  return current
}

/** 是否占位符：'none（只读）' / '-' / '无' / 'n/a' 这类归一后不应登记为路径。 */
export function isPlaceholderScope(raw) {
  if (typeof raw !== 'string') return false
  // M8：占位符只按「整值精确匹配」判定——剥尾随括注后整值命中黑名单才算占位。
  // 含路径分隔符的值只有整值命中（n/a、n.a.）才作占位；'todo/sub' 这类带子路径的
  // 真实目录不在黑名单里，绝不因首段像占位符被吞，一律按真实 scope 登记。
  let text = raw.trim().replace(/\\/g, '/').toLowerCase()
  if (!text) return false
  for (let depth = 0; depth < 3; depth += 1) {
    if (PLACEHOLDER_FORMS.has(text)) return true
    const stripped = stripTrailingNote(text)
    if (!stripped) return true
    if (stripped === text) return false
    text = stripped
  }
  return PLACEHOLDER_FORMS.has(text)
}

/** 归一为比较用的规范形；非字符串/空串/占位符返回 ''（无效，不参与相交）。 */
export function normalizeScope(raw) {
  if (typeof raw !== 'string') return ''
  const text = raw.trim().replace(/\\/g, '/').toLowerCase()
  if (!text) return ''
  if (isPlaceholderScope(text)) return ''
  if (ROOT_FORMS.has(text)) return '.'

  // M15：保留根形态——UNC 前缀（//srv/share）与绝对根（/srv/x）不得与相对路径
  // 等价（假等价会造成跨共享/跨根假冲突或假放行）。盘符根（g:/）经冒号天然区分。
  const unc = text.startsWith('//')
  const absolute = !unc && text.startsWith('/')
  const body = unc ? text.slice(2) : absolute ? text.slice(1) : text

  const parts = body.split('/').filter((part) => part && part !== '.')
  while (parts.length > 0 && (parts[parts.length - 1] === '**' || parts[parts.length - 1] === '*')) {
    parts.pop()
  }
  const out = []
  for (const part of parts) {
    if (part === '..') {
      // 0.5.1：词法抵消到越界时保留 '..' 残留；归一为空（无效 scope），
      // 登记层按 invalid-scope 拒绝——绝不把越界声明吞成根目录占满全仓。
      if (out.length > 0 && out[out.length - 1] !== '..') out.pop()
      else out.push('..')
      continue
    }
    out.push(part)
  }
  if (out.includes('..')) return ''
  if (out.length === 0) return '.'
  const prefix = unc ? '//' : absolute ? '/' : ''
  return prefix + out.join('/')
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
 * 同 owner 追加 scope 的折叠登记（0.5.1）。
 * - 新 scope 被已有登记覆盖（相等 / 已有是它的祖先 / 已有是根）→ 冗余，跳过（幂等重登不变）；
 * - 新 scope 覆盖已有登记（它是它们的祖先 / 相等 / 是根）→ 移除被覆盖者再登记，登记随声明升级。
 * 修复前「相交即不 push」会把先 src/a 后 . 的追加吞掉，登记停在 src/a 上，
 * 后续其他 owner 派 src/b 查不到冲突。
 * @param {{ scopes: string[] }} entry 已有登记条目。
 * @param {string} scope 已归一的新 scope（非空、非占位符）。
 */
function foldScopeInto(entry, scope) {
  if (entry.scopes.some((held) => held === scope || held === '.' || scope.startsWith(held + '/'))) return
  entry.scopes = entry.scopes.filter((held) => !(scope === '.' || held === scope || held.startsWith(scope + '/')))
  entry.scopes.push(scope)
}

/**
 * 会话级 scope 登记表。
 * - 同一 scope 只允许一个 owner：新 owner 与已登记 scope 相交即冲突。
 * - 同一 owner 再登记（追加范围 / 重试）不算冲突，范围合并进同一条 entry。
 * - 公共文件：不同 owner 第二次登记即冲突；同一 owner 重登幂等（单 owner 语义不变）。
 * - 一次调用全有或全无：任一 scope 冲突整条拒绝，不留半登记状态。
 * @param {{ now?: () => number, publicFiles?: string[], ttlMs?: number|(() => number) }} [options]
 *   now 可注入时钟（测试用）；ttlMs 登记有效期（毫秒，数字或热取函数，默认 DEFAULT_SCOPE_TTL_MS）
 */
export function createScopeRegistry(options = {}) {
  const now = typeof options.now === 'function' ? options.now : Date.now
  const ttlOption = options.ttlMs
  /** TTL 每次判定时现取：运行期配置变了不必重建登记表；非法值回落默认。 */
  const ttlMs = () => {
    try {
      const value = typeof ttlOption === 'function' ? ttlOption() : ttlOption
      return Number.isFinite(value) && value > 0 ? value : DEFAULT_SCOPE_TTL_MS
    } catch {
      return DEFAULT_SCOPE_TTL_MS
    }
  }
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

  /** 惰性清理过期登记：TTL 到期的 entry 不再参与冲突判定，也不出现在快照里。 */
  function prune(bucket, at) {
    if (!bucket || bucket.entries.length === 0) return bucket
    bucket.entries = bucket.entries.filter((entry) => {
      const expiresAt = Number.isFinite(entry.expiresAt)
        ? entry.expiresAt
        : (Number.isFinite(entry.at) ? entry.at : at) + ttlMs()
      return at < expiresAt
    })
    if (bucket.entries.length === 0) {
      bucket.publicOwners.clear()
      return bucket
    }
    const owners = new Set(bucket.entries.map((entry) => entry.owner))
    for (const [scope, owner] of [...bucket.publicOwners]) {
      if (!owners.has(owner)) bucket.publicOwners.delete(scope)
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
    let skipped = 0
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
        // 占位符（none（只读）/ - / 无 / n/a）不是真实路径：静默跳过，不算错也不登记。
        if (isPlaceholderScope(raw)) {
          skipped += 1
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
      // 整条声明都是占位符（只读派活）不算错：什么都不登记，调用照常放行。
      if (skipped > 0) {
        return { ok: true, conflicts: [], owner: who, scopes: [], sessionId: key, skipped }
      }
      conflicts.push({ kind: 'no-scopes', reason: '没有可登记的 scope', scope: null, owner: who, heldBy: null, registeredScope: null })
    }
    if (conflicts.length > 0) {
      return { ok: false, conflicts, owner: who, scopes: normalized, sessionId: key }
    }

    const at = now()
    const bucket = bucketOf(key)
    // 惰性清掉过期登记：TTL 到期的 owner 不再参与冲突判定。
    prune(bucket, at)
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

    const turnValue = turn ?? null
    let entry = bucket.entries.find((item) => item.owner === who)
    if (entry) {
      // 0.5.1 修复：同 owner 追加更大范围（先 src/a 后 . 这类）必须升级登记。
      // 旧逻辑「相交即不 push」会让 entry 停留在旧的小范围上，后续其他 owner
      // 的子路径查不到冲突（实测：A 先 src/a 后 .，B 派 src/b 被放行）。
      // 折叠规则：新 scope 被已有 scope 覆盖 → 跳过（幂等重登不变）；
      // 新 scope 覆盖已有 scope（是它们的祖先/相等/根）→ 移除被覆盖者再登记。
      for (const scope of normalized) foldScopeInto(entry, scope)
      entry.turn = turnValue
      entry.at = at
      entry.expiresAt = at + ttlMs()
    } else {
      entry = { owner: who, scopes: [...normalized], sessionId: key, turn: turnValue, at, expiresAt: at + ttlMs() }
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

  /**
   * 释放指定 owner 的登记（幂等）：只删这些 owner 的 entry 和它们独占的公共文件，
   * 返回删掉的 entry 数。用于 subagent/end（含异常结束）与会话销毁，避免旧登记永久占位。
   */
  function releaseOwners(sessionId, owners) {
    const key = sessionKey(sessionId)
    const bucket = sessions.get(key)
    if (!bucket) return 0
    const list = Array.isArray(owners) ? owners : [owners]
    const wanted = new Set(
      list
        .filter((owner) => typeof owner === 'string' && owner.trim())
        .map((owner) => owner.trim()),
    )
    if (wanted.size === 0) return 0
    let removed = 0
    const kept = []
    for (const entry of bucket.entries) {
      if (wanted.has(entry.owner)) removed += 1
      else kept.push(entry)
    }
    bucket.entries = kept
    for (const [scope, owner] of [...bucket.publicOwners]) {
      if (wanted.has(owner)) bucket.publicOwners.delete(scope)
    }
    if (bucket.entries.length === 0 && bucket.publicOwners.size === 0) sessions.delete(key)
    return removed
  }

  /** 单个 owner 的 releaseOwners 便捷形式。 */
  function releaseOwner(sessionId, owner) {
    return releaseOwners(sessionId, [owner])
  }

  /**
   * 给仍存活的 owner 续期（滑动 TTL）：只刷新匹配 owner 的 expiresAt，不新增登记。
   * 调用方在每次派活前对「有活跃 run 的 owner」调用，TTL 便只会回收孤儿登记。
   */
  function touchOwners(sessionId, owners, at = now()) {
    const key = sessionKey(sessionId)
    const bucket = sessions.get(key)
    if (!bucket) return 0
    const list = Array.isArray(owners) ? owners : [owners]
    const wanted = new Set(
      list
        .filter((owner) => typeof owner === 'string' && owner.trim())
        .map((owner) => owner.trim()),
    )
    if (wanted.size === 0) return 0
    let touched = 0
    for (const entry of bucket.entries) {
      if (!wanted.has(entry.owner)) continue
      entry.at = at
      entry.expiresAt = at + ttlMs()
      touched += 1
    }
    return touched
  }

  /** 只读快照（深拷贝）：给 /leader status 与测试断言用；过期 entry 不出现。 */
  function snapshot() {
    const rows = []
    for (const [sessionId, bucket] of sessions) {
      prune(bucket, now())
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

  return { tryRegister, releaseOwner, releaseOwners, touchOwners, clearSession, snapshot }
}
