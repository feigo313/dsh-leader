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

  function rotate() {
    // file.2 先丢掉，再逐级后移，最后把当前文件挪成 file.1；随后 append 会新建当前文件。
    try {
      rmSync(archivePath(AUDIT_ARCHIVE_COPIES), { force: true })
    } catch {
      // 删不掉就让下面的 rename 决定成败
    }
    for (let n = AUDIT_ARCHIVE_COPIES - 1; n >= 1; n -= 1) {
      const from = archivePath(n)
      if (!existsSync(from)) continue
      try {
        renameSync(from, archivePath(n + 1))
      } catch {
        // 单级失败不影响追加；下一轮还会再试
      }
    }
    if (existsSync(file)) {
      try {
        renameSync(file, archivePath(1))
      } catch {
        // 保留现场，继续向当前文件追加（宁可超限也不丢记录）
      }
    }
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
