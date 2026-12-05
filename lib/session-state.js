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

function sanitizeTable(rawMap) {
  const table = {}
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

  function readTable() {
    try {
      const text = readFileSync(file, 'utf8')
      if (!text.trim()) return {}
      const parsed = JSON.parse(text)
      if (!isPlainObject(parsed)) return {}
      const map = isPlainObject(parsed.sessions) ? parsed.sessions : parsed
      return sanitizeTable(map)
    } catch {
      // 文件不存在、坏 JSON、形状不对：一律当空表，绝不让调用方失败。
      return {}
    }
  }

  function writeTable(table) {
    const dir = dirname(file)
    mkdirSync(dir, { recursive: true })
    const body = JSON.stringify({ version: 1, sessions: table }, null, 2) + '\n'
    const tmp = `${file}.${process.pid}.${seq++}.tmp`
    try {
      writeFileSync(tmp, body, 'utf8')
      renameSync(tmp, file) // 同目录 rename：读者只会看到旧文件或新文件
      return true
    } catch {
      try {
        rmSync(tmp, { force: true })
      } catch {
        // 清理失败不影响返回值
      }
      return false
    }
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
  }
}

function toISO(value) {
  const date = value instanceof Date ? value : new Date(value)
  return Number.isFinite(date.getTime()) ? date.toISOString() : new Date().toISOString()
}
