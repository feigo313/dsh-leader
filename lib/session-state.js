/**
 * lib/session-state.js — 会话级 Leader 合同开关状态（PLAN §4.7）。
 *
 * 唯一落盘点：$DSH_HOME/dsh-leader/session-state.json
 * 结构：{ "version": 1, "sessions": { "<sessionId>": { "enabled": true, "updatedAt": "<ISO>" } } }
 * 原子写（同目录 tmp + rename）；读坏文件/坏形状一律回退空表，不抛错（fail-open）。
 */
import {
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

/**
 * M9：这些错误码通常是多进程并发写时的瞬时冲突（Windows 上 rename 撞读者句柄等），
 * 值得短重试；其余（如 ENOTDIR：目录被文件挡死）重试无意义，直接如实失败。
 */
const TRANSIENT_WRITE_CODES = new Set(['EACCES', 'EPERM', 'EBUSY'])
/** 重试退避（毫秒）：≤3 次，指数退避；全部失败则如实返回 false，绝不静默。 */
const WRITE_RETRY_DELAYS_MS = [25, 50, 100]
/** M10：这些键在普通对象上赋值会走原型 setter（__proto__）或语义危险（constructor/prototype），一律拒绝作为 sessionId。 */
const DANGEROUS_SESSION_IDS = new Set(['__proto__', 'constructor', 'prototype'])

/** $DSH_HOME 优先，否则 ~/.dsh（与 index.js 的 homeDir 口径一致）。 */
export function dshHome() {
  return process.env.DSH_HOME || join(homedir(), '.dsh')
}

/** 会话状态默认文件路径。 */
export function sessionStatePath(home = dshHome()) {
  return join(home, 'dsh-leader', 'session-state.json')
}

const isPlainObject = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

/** 同步小睡（会话状态所有方法都是同步的）；Atomics.wait 在 Node 主线程可用，不支持时退化为忙等。 */
function sleepSync(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
  } catch {
    const start = Date.now()
    while (Date.now() - start < ms) {
      // spin：只影响退避精度，不影响正确性
    }
  }
}

function sanitizeTable(rawMap) {
  // M10 纵深防御：用无原型对象承接磁盘条目——手编文件里出现 "__proto__" 键时，
  // 普通对象赋值会走 setter 把条目吞掉，无原型对象则安全落表。
  const table = Object.create(null)
  if (!isPlainObject(rawMap)) return table
  for (const [sessionId, entry] of Object.entries(rawMap)) {
    if (typeof sessionId !== 'string' || sessionId.length === 0) continue
    if (!isPlainObject(entry) || typeof entry.enabled !== 'boolean') continue
    table[sessionId] = {
      enabled: entry.enabled,
      updatedAt: typeof entry.updatedAt === 'string' ? entry.updatedAt : null,
    }
  }
  return table
}

/**
 * 创建会话状态存储。所有方法都同步执行，便于命令处理器直接读写。
 * now 可注入（返回毫秒时间戳或 Date），用于测试固定时钟。
 */
export function createSessionStore({ filePath, now = Date.now } = {}) {
  const file = filePath || sessionStatePath()
  const clock = typeof now === 'function' ? now : Date.now
  let seq = 0
  /** M9：最后一次写失败的明信号（成功写入后清空）；供上层如实上报，不许静默。 */
  let lastWriteError = null

  function readTable() {
    try {
      const text = readFileSync(file, 'utf8')
      if (!text.trim()) return Object.create(null)
      const parsed = JSON.parse(text)
      if (!isPlainObject(parsed)) return Object.create(null)
      const map = isPlainObject(parsed.sessions) ? parsed.sessions : parsed
      return sanitizeTable(map)
    } catch {
      // 文件不存在、坏 JSON、形状不对：一律当空表，绝不让调用方失败。
      return Object.create(null)
    }
  }

  function writeTable(table) {
    const body = JSON.stringify({ version: 1, sessions: table }, null, 2) + '\n'
    let lastError = null
    let attemptsMade = 0
    // M9：瞬时错误（EACCES/EPERM/EBUSY）短重试 ≤3 次、指数退避；跨进程并发写
    // 大多数失败是 rename 撞上读者句柄，重试即可收敛到 0。
    for (let attempt = 0; attempt <= WRITE_RETRY_DELAYS_MS.length; attempt += 1) {
      attemptsMade = attempt + 1
      if (attempt > 0) sleepSync(WRITE_RETRY_DELAYS_MS[attempt - 1])
      const tmp = `${file}.${process.pid}.${seq++}.tmp`
      try {
        mkdirSync(dirname(file), { recursive: true })
        writeFileSync(tmp, body, 'utf8')
        renameSync(tmp, file) // 同目录 rename：读者只会看到旧文件或新文件
        lastWriteError = null
        return true
      } catch (error) {
        lastError = error
        try {
          rmSync(tmp, { force: true })
        } catch {
          // 清理失败不影响重试判定
        }
        const code = error && typeof error.code === 'string' ? error.code : ''
        if (!TRANSIENT_WRITE_CODES.has(code)) break // 非瞬时错误：重试无意义
      }
    }
    // 写失败要有明确信号：返回 false + lastError() 可读；调用方（index.js）据此如实报错。
    lastWriteError = {
      message: lastError instanceof Error
        ? `${lastError.code ?? ''} ${lastError.message}`.trim()
        : String(lastError),
      code: lastError && typeof lastError.code === 'string' ? lastError.code : null,
      attempts: attemptsMade,
      at: toISO(clock()),
    }
    return false
  }

  return {
    filePath: file,

    /** 本会话显式状态优先；未设置时返回 globalDefault；sessionId 缺失时也返回 globalDefault。 */
    get(sessionId, globalDefault) {
      if (typeof sessionId !== 'string' || sessionId.length === 0) return globalDefault
      const entry = readTable()[sessionId]
      return entry && typeof entry.enabled === 'boolean' ? entry.enabled : globalDefault
    },

    /** 显式条目（含 enabled / updatedAt）；无条目或 sessionId 非法时返回 null。self 模式判定用。 */
    entry(sessionId) {
      if (typeof sessionId !== 'string' || sessionId.length === 0) return null
      const row = readTable()[sessionId]
      if (!row || typeof row.enabled !== 'boolean') return null
      return { enabled: row.enabled, updatedAt: row.updatedAt }
    },

    /** 写入本会话开关；返回是否落盘成功。sessionId 非法时不做任何事，返回 false。 */
    set(sessionId, enabled) {
      if (typeof sessionId !== 'string' || sessionId.length === 0) return false
      // M10：原型链危险键曾「返 true 但条目丢失」——直接拒绝写入，返回 false 不落盘。
      if (DANGEROUS_SESSION_IDS.has(sessionId)) return false
      const table = readTable()
      table[sessionId] = { enabled: enabled === true, updatedAt: toISO(clock()) }
      return writeTable(table)
    },

    /** 清除本会话覆盖；返回是否真的删掉了条目。 */
    clear(sessionId) {
      if (typeof sessionId !== 'string' || sessionId.length === 0) return false
      const table = readTable()
      if (!Object.prototype.hasOwnProperty.call(table, sessionId)) return false
      delete table[sessionId]
      return writeTable(table) // 落盘失败也返回 false：调用方看到的是「真的清掉了」
    },

    /** 列出所有会话覆盖，按文件插入顺序。 */
    list() {
      return Object.entries(readTable()).map(([sessionId, entry]) => ({
        sessionId,
        enabled: entry.enabled,
        updatedAt: entry.updatedAt,
      }))
    },

    /** M9：最后一次写失败的明信号（{ message, code, attempts, at }）；无失败时返回 null。 */
    lastError() {
      return lastWriteError === null ? null : { ...lastWriteError }
    },
  }
}

function toISO(value) {
  const date = value instanceof Date ? value : new Date(value)
  return Number.isFinite(date.getTime()) ? date.toISOString() : new Date().toISOString()
}
