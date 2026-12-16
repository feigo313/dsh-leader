#!/usr/bin/env node
/**
 * scripts/compat-check.mjs - dsh-leader 宿主兼容性回归台
 *
 * 用途：在任意一份 DSH 源码树上，逐项探测 dsh-leader 依赖的宿主接口是否还在。
 * 官方每发新版，先跑这个脚本；任何 MISSING 都意味着插件可能失效，再按
 * docs/COMPAT-0.2.3-ALPHA.md 的依赖面表逐项核对。
 *
 * 用法：
 *   node scripts/compat-check.mjs                # 默认探测 G:\dsh-harness（或 DSH_COMPAT_ROOT）
 *   node scripts/compat-check.mjs --dsh <path>   # 指定 DSH 源码 checkout / 解包目录
 *
 * 退出码：0 = 全部 OK；1 = 有 MISSING；2 = 找不到可探测的 DSH 树。
 */
import { readdirSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'

const EXTS = ['.ts', '.js', '.mjs', '.cjs']
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'coverage', 'locale', 'types'])

function parseArgs(argv) {
  const out = { dsh: process.env.DSH_COMPAT_ROOT || null }
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--dsh' && argv[i + 1]) { out.dsh = argv[i + 1]; i += 1 }
  }
  return out
}

function collectPackageDirs(root) {
  const found = new Map()
  const tryDir = (dir) => {
    const manifest = join(dir, 'package.json')
    if (!existsSync(manifest)) return
    try {
      const pkg = JSON.parse(readFileSync(manifest, 'utf8'))
      if (typeof pkg.name === 'string' && pkg.name.startsWith('@deepseek-ai/')) found.set(pkg.name, dir)
    } catch { /* 坏 manifest 跳过 */ }
  }
  // 源码 checkout 是 packages/<域>/<包>/package.json（也有 <域>/<包>/<子包>），所以递归找 manifest。
  const packagesDir = join(root, 'packages')
  if (existsSync(packagesDir)) {
    const queue = [packagesDir]
    while (queue.length > 0) {
      const dir = queue.shift()
      tryDir(dir)
      let entries = []
      try { entries = readdirSync(dir, { withFileTypes: true }) } catch { continue }
      for (const entry of entries) {
        if (!entry.isDirectory()) continue
        if (entry.name === 'node_modules' || entry.name === 'src' || entry.name === 'tests' || entry.name === 'test') continue
        queue.push(join(dir, entry.name))
      }
    }
  }
  const scopeDir = join(root, 'node_modules', '@deepseek-ai')
  if (existsSync(scopeDir)) {
    for (const entry of readdirSync(scopeDir, { withFileTypes: true })) {
      if (entry.isDirectory()) tryDir(join(scopeDir, entry.name))
    }
  }
  return found
}

function walkFiles(dir, out, budget) {
  if (out.length >= budget) return
  let entries = []
  try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return }
  for (const entry of entries) {
    if (out.length >= budget) return
    const full = join(dir, entry.name)
    if (entry.isDirectory()) { if (!SKIP_DIRS.has(entry.name)) walkFiles(full, out, budget); continue }
    if (!entry.isFile() || entry.name.endsWith('.map')) continue
    if (EXTS.some((ext) => entry.name.endsWith(ext))) out.push(full)
  }
}

function findInPackage(dir, needle) {
  const files = []
  walkFiles(dir, files, 600)
  for (const file of files) {
    try {
      if (readFileSync(file, 'utf8').includes(needle)) return file.slice(dir.length + 1)
    } catch { /* 读不了跳过 */ }
  }
  return null
}

const PROBES = [
  { id: 'tools/pre-execute', pkg: '@deepseek-ai/dsh-tools', needle: 'tools/pre-execute' },
  { id: 'tools/post-execute', pkg: '@deepseek-ai/dsh-tools', needle: 'tools/post-execute' },
  { id: 'subagent/start', pkg: '@deepseek-ai/dsh-subagent', needle: 'subagent/start' },
  { id: 'subagent/end', pkg: '@deepseek-ai/dsh-subagent', needle: 'subagent/end' },
  { id: 'session/disposed', pkg: '@deepseek-ai/dsh-session', needle: 'session/disposed' },
  { id: 'session/event', pkg: '@deepseek-ai/dsh-session', needle: 'session/event' },
  { id: 'systemPrompt.section (PromptSection)', pkg: '@deepseek-ai/dsh-system-prompt', needle: 'PromptSection' },
  { id: 'agentTeams.isEnabled', pkg: '@deepseek-ai/dsh-agent-team', needle: 'isEnabled' },
  { id: 'workspaceRegistry.archiveSession', pkg: '@deepseek-ai/dsh-workspace', needle: 'archiveSession' },
  { id: 'commands.register', pkg: '@deepseek-ai/dsh-commands', needle: 'register' },
  { id: 'webServer.register', pkg: '@deepseek-ai/dsh-host-webserver', needle: 'register' },
  { id: 'llm.listModels', pkg: '@deepseek-ai/dsh-llm', needle: 'listModels' },
  { id: 'DSH_HOME', pkg: '@deepseek-ai/dsh-home-paths', needle: 'DSH_HOME' },
  { id: 'slot plugins.detail.section', pkg: '@deepseek-ai/dsh-client-ui-plugin-manager', needle: 'plugins.detail.section' },
  { id: 'slot conversation.input.left', pkg: '@deepseek-ai/dsh-cordis-client-runner', needle: 'conversation.input.left' },
  { id: 'service subagentModelSelection', pkg: '@deepseek-ai/dsh-tool-subagent', needle: 'subagentModelSelection' },
  { id: 'subagent settlement wake (idle=queue / running=steer)', pkg: '@deepseek-ai/dsh-subagent', needle: "parent.status === 'idle' ? 'queue' : 'steer'" },
  { id: 'wait_agent inbox semantics', pkg: '@deepseek-ai/dsh-tool-subagent-control', needle: 'agent/inbox/inserted' },
]

const API_NOTES = [
  { id: 'subagentModelSelection API', pkg: '@deepseek-ai/dsh-tool-subagent', legacy: 'current()', modern: 'allowedRoutes' },
]

const args = parseArgs(process.argv.slice(2))
const candidates = args.dsh ? [args.dsh] : ['G:\\dsh-harness']
let root = null
for (const candidate of candidates) {
  if (existsSync(join(candidate, 'packages')) || existsSync(join(candidate, 'node_modules'))) { root = candidate; break }
}
if (!root) {
  console.error('compat-check: 找不到 DSH 树，请用 --dsh <path> 指定（源码 checkout 或解包目录）')
  process.exit(2)
}
const packages = collectPackageDirs(root)
console.log('compat-check: root=' + root + ' packages=' + packages.size)
let missing = 0
for (const probe of PROBES) {
  const dir = packages.get(probe.pkg)
  if (!dir) {
    console.log('  MISSING  ' + probe.id + '  (package ' + probe.pkg + ' not found)')
    missing += 1
    continue
  }
  const hit = findInPackage(dir, probe.needle)
  if (hit) {
    console.log('  OK       ' + probe.id + '  (' + hit + ')')
  } else {
    console.log('  MISSING  ' + probe.id + '  (no "' + probe.needle + '" in ' + probe.pkg + ')')
    missing += 1
  }
}
for (const note of API_NOTES) {
  const dir = packages.get(note.pkg)
  if (!dir) continue
  const modern = findInPackage(dir, note.modern)
  const legacy = findInPackage(dir, note.legacy)
  console.log('  NOTE     ' + note.id + ': ' + (modern ? 'modern API present' : 'modern API absent') + (legacy ? ', legacy present' : ', legacy absent'))
}
console.log(missing === 0 ? 'compat-check: PASS' : 'compat-check: FAIL (' + missing + ' missing)')
process.exit(missing === 0 ? 0 : 1)