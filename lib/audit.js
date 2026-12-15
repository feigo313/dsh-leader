/**
 * lib/audit.js — append-only 审计日志（PLAN §4.8）。
 *
 * 一行一条 JSON，自动补 ts（record 自带 ts 时以 record 为准）。
 * 文件超过 maxMB 时轮转：file → file.1 → file.2，最多保留 3 份（当前 + 2 份归档）。
 * 目录不存在自动创建；坏行在 readAll 时跳过，不抛错。
 */
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { DEFAULT_CONFIG } from './config.js'

/** 归档份数：file.1、file.2，连同当前文件合计 3 份。 */
export const AUDIT_ARCHIVE_COPIES = 2

/**
 * M7 安全阀：发现「不是本实例轮出来的」归档链时先跳过轮转（宁可超限也不丢记录）；
 * 连续跳过这么多次仍无人认领（典型：原写者进程已退出），就接管归档链恢复轮转，
 * 避免审计文件无限增长。
 */
const FOREIGN_ARCHIVE_ADOPT_AFTER = 16

// 进程内累计所有审计追加失败；失败时只更新此计数，不再写回审计 sink。
let auditWriteFailures = 0

export function getAuditWriteFailures() {
  return auditWriteFailures
}

/** $DSH_HOME 优先，否则 ~/.dsh。 */
export function dshHome() {
  return process.env.DSH_HOME || join(homedir(), '.dsh')
}

/** 审计日志默认路径。 */
export function auditLogPath(home = dshHome()) {
  return join(home, 'dsh-leader', 'audit.jsonl')
}

const isPlainObject = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

/**
 * 创建审计日志。maxMB 缺省取 DEFAULT_CONFIG.auditLogMaxMB；
 * now 可注入（返回毫秒时间戳或 Date），用于测试固定时钟。
 */
export function createAuditLog({ filePath, maxMB, now = Date.now } = {}) {
  const file = filePath || auditLogPath()
  const clock = typeof now === 'function' ? now : Date.now
  const limitMB =
    typeof maxMB === 'number' && Number.isFinite(maxMB) && maxMB > 0
      ? maxMB
      : DEFAULT_CONFIG.auditLogMaxMB
  const limitBytes = Math.max(1, Math.floor(limitMB * 1024 * 1024))

  const archivePath = (n) => `${file}.${n}`

  /** 归档指纹：mtime+size+ino 足以区分「同一条归档」与「他写者刚换上的新文件」。 */
  function statOf(target) {
    try {
      const stat = statSync(target)
      return { mtimeMs: stat.mtimeMs, size: stat.size, ino: stat.ino }
    } catch {
      return null
    }
  }

  // 「双双不存在」是同一状态（这份归档还没轮出来），不算失配——否则单写者首次
  // 轮转后（.2 尚不存在）下一轮就会被误判为他写者，轮转从此停摆、失败计数空转。
  const sameStamp = (a, b) => {
    if (a === null || b === null) return a === null && b === null
    return a.mtimeMs === b.mtimeMs && a.size === b.size && a.ino === b.ino
  }

  // 本实例最近一次亲手轮转后看到的归档链（null = 本实例还没轮转过）。
  let ownedArchives = null
  let foreignDetected = false
  let foreignSkips = 0

  function rotate() {
    // M7：轮转改「读-改-写」。先重读 file.1/file.2 的现状，只有能证明归档链是
    // 本实例自己轮出来的（指纹一致）才逐级后移与淘汰；否则说明有第二个写者
    // （多挂载共享 $DSH_HOME）刚轮转过——盲目 rm/rename 会把他写者刚归档的
    // 记录整条覆盖。此时不轮转：当前文件超限继续追加（宁可超限也不丢记录），
    // 并把这次被挡下的轮转计入 auditWriteFailures 留报警，绝不静默。
    const fresh = { a1: statOf(archivePath(1)), a2: statOf(archivePath(2)) }
    if (ownedArchives === null) {
      // 本实例还没轮转过：目录里已有归档 = 他写者（或上一进程）的产物。
      foreignDetected = fresh.a1 !== null || fresh.a2 !== null
    } else if (!sameStamp(fresh.a1, ownedArchives.a1) || !sameStamp(fresh.a2, ownedArchives.a2)) {
      // 与本实例上次轮转后的指纹不一致：他写者动过归档链。
      foreignDetected = true
    }
    if (foreignDetected && foreignSkips < FOREIGN_ARCHIVE_ADOPT_AFTER) {
      foreignSkips += 1
      auditWriteFailures += 1
      ownedArchives = fresh
      return false
    }
    // 安全阀接管：连续 FOREIGN_ARCHIVE_ADOPT_AFTER 次无人认领，按普通单写者链恢复轮转。
    foreignSkips = 0
    foreignDetected = false
    let anomalies = 0
    // file.2 先丢掉，再逐级后移，最后把当前文件挪成 file.1；随后 append 会新建当前文件。
    try {
      rmSync(archivePath(AUDIT_ARCHIVE_COPIES), { force: true })
    } catch {
      anomalies += 1 // 删不掉就让下面的 rename 决定成败
    }
    for (let n = AUDIT_ARCHIVE_COPIES - 1; n >= 1; n -= 1) {
      const from = archivePath(n)
      if (!existsSync(from)) continue
      try {
        renameSync(from, archivePath(n + 1))
      } catch {
        anomalies += 1 // 单级失败不影响追加；下一轮还会再试
      }
    }
    let moved = false
    if (existsSync(file)) {
      try {
        renameSync(file, archivePath(1))
        moved = true
      } catch {
        anomalies += 1 // 保留现场，继续向当前文件追加（宁可超限也不丢记录）
      }
    }
    ownedArchives = moved
      ? { a1: statOf(archivePath(1)), a2: statOf(archivePath(2)) }
      : fresh
    if (anomalies > 0) auditWriteFailures += anomalies
    return moved
  }

  function sizeOf(target) {
    try {
      return statSync(target).size
    } catch {
      return 0
    }
  }

  return {
    filePath: file,
    maxMB: limitMB,

    /** 进程内累计的审计追加失败数；只增不减。 */
    get auditWriteFailures() {
      return auditWriteFailures
    },

    /** 追加一条记录，返回真正写入的内容（含 ts）。 */
    append(record) {
      try {
        const base = isPlainObject(record) ? { ...record } : { value: record ?? null }
        const written = { ts: toISO(clock()), ...base }
        mkdirSync(dirname(file), { recursive: true })
        if (sizeOf(file) >= limitBytes) rotate()
        appendFileSync(file, JSON.stringify(written) + '\n', 'utf8')
        return written
      } catch (error) {
        // 不调用 audit sink 记录这次失败，避免写失败时递归。
        auditWriteFailures += 1
        throw error
      }
    },

    /** 读取当前文件全部记录；坏行/空行跳过。归档文件不在此列。 */
    readAll() {
      let text
      try {
        text = readFileSync(file, 'utf8')
      } catch {
        return []
      }
      const records = []
      for (const line of text.split('\n')) {
        if (!line.trim()) continue
        try {
          records.push(JSON.parse(line))
        } catch {
          // 半行写入或人为破坏：跳过这一行，其它记录照读
        }
      }
      return records
    },
  }
}

function toISO(value) {
  const date = value instanceof Date ? value : new Date(value)
  return Number.isFinite(date.getTime()) ? date.toISOString() : new Date().toISOString()
}
