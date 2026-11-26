/**
 * dsh-leader — 根会话主代理的 Leader 合同。
 *
 * 通道只有一条：systemPrompt.section。只对根会话注入；子代理与嵌套会话自动跳过。
 * 文本来源：$DSH_HOME/dsh-leader/protocol.md（用户覆盖）→ 包内 protocol.default.md（出厂）。
 * 两地都按 mtime+size 缓存，改完即生效，不需要重启。
 * fail-open 红线：任何异常只返回空串，绝不让回合失败。
 */
import { readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const name = 'dsh-leader'
export const inject = ['systemPrompt']
export const SECTION_NAME = 'dsh-leader:protocol'

const here = dirname(fileURLToPath(import.meta.url))
export const defaultProtocolPath = join(here, 'protocol.default.md')

/** 子代理会话判定：只认 origin / delegationDepth。 */
export function isSubagentContext(source) {
  const header = source?.agent?.session?.header ?? source?.scope?.session?.header
  if (!header || typeof header !== 'object') return false
  if (header.origin === 'subagent') return true
  return typeof header.delegationDepth === 'number' && header.delegationDepth > 0
}

/** 根会话判定：缺 header 时按根处理（宁可注入，不误伤主代理）。 */
export function isRootSessionContext(source) {
  const header = source?.agent?.session?.header ?? source?.scope?.session?.header
  if (!header || typeof header !== 'object') return true
  if (header.origin === 'subagent') return false
  if (typeof header.delegationDepth === 'number' && header.delegationDepth > 0) return false
  if (typeof header.parentSession === 'string' && header.parentSession.length > 0) return false
  if (typeof header.parentSessionId === 'string' && header.parentSessionId.length > 0) return false
  return true
}

export const homeDir = () => process.env.DSH_HOME || join(homedir(), '.dsh')
export const overridePath = () => join(homeDir(), 'dsh-leader', 'protocol.md')

const cache = new Map()
function readCached(file) {
  try {
    const st = statSync(file)
    const key = st.mtimeMs + ':' + st.size
    const hit = cache.get(file)
    if (hit && hit.key === key) return hit.text
    const text = readFileSync(file, 'utf8').trim()
    cache.set(file, { key, text })
    return text
  } catch {
    return ''
  }
}

/** 覆盖优先，出厂兜底；空文件视为未覆盖。 */
export function protocolText() {
  try {
    const override = readCached(overridePath())
    if (override) return override
    return readCached(defaultProtocolPath)
  } catch {
    return ''
  }
}

export function apply(ctx, config = {}) {
  const order = Number.isFinite(config?.order) ? config.order : 8000
  const enabled = config?.enabled !== false
  const text = (context) => {
    try {
      if (!enabled) return ''
      if (isSubagentContext(context)) return ''
      if (!isRootSessionContext(context)) return ''
      return protocolText()
    } catch {
      return ''
    }
  }
  try {
    ctx.effect(
      () => ctx.systemPrompt.section({ name: SECTION_NAME, order, interpolate: false, text }),
      'dsh-leader: root-session protocol section',
    )
  } catch {
    // 注册失败就静默降级：不注入，但不影响会话。
  }
}
