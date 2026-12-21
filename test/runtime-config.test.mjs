import test from 'node:test'
import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  CONFIG_FILE_VERSION,
  createRuntimeConfig,
  runtimeConfigPath,
} from '../lib/runtime-config.js'
import { DEFAULT_CONFIG, normalizeConfig } from '../lib/config.js'

/** 每个用例独立目录；返回 dsh-leader/config.json 的完整路径。 */
function tempConfigFile(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-leader-rc-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return join(dir, 'dsh-leader', 'config.json')
}

/** 直写补丁层，并把 mtime 推到未来，避免「同毫秒同尺寸」命中旧缓存。 */
function writeLayer(file, layer) {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify({ version: 1, config: layer }, null, 2) + '\n', 'utf8')
  const future = new Date(Date.now() + 1_000 + Math.floor(Math.random() * 500_000))
  utimesSync(file, future, future)
}

test('无文件时回落到 cordis 配置 + 出厂默认', (t) => {
  const file = tempConfigFile(t)
  const store = createRuntimeConfig({ baseConfig: { order: 9000 }, filePath: file })
  const cfg = store.get()
  assert.equal(cfg.order, 9000)
  assert.equal(cfg.routeGate, 'audit')
  assert.equal(cfg.enabled, false) // 出厂默认 OFF：开启由用户点击触发
  assert.equal(store.overridden(), false)
  assert.deepEqual(normalizeConfig({ order: 9000 }), cfg)
})

test('优先级：文件 > cordis 配置 > 默认', (t) => {
  const file = tempConfigFile(t)
  writeLayer(file, { order: 1200, enabled: false })
  const store = createRuntimeConfig({
    baseConfig: { order: 9000, routeGate: 'enforce' },
    filePath: file,
  })
  const cfg = store.get()
  assert.equal(cfg.order, 1200) // 文件赢
  assert.equal(cfg.enabled, false) // 文件赢
  assert.equal(cfg.routeGate, 'enforce') // 文件没写，回到 cordis 配置
  assert.equal(store.overridden(), true)
})

test('热读：文件变化后 get() 立即看到新值（mtime+size 缓存失效）', (t) => {
  const file = tempConfigFile(t)
  writeLayer(file, { order: 1111 })
  const store = createRuntimeConfig({ baseConfig: {}, filePath: file })
  assert.equal(store.get().order, 1111)

  writeLayer(file, { order: 2222, reuseWindowMinutes: 20 })
  const next = store.get()
  assert.equal(next.order, 2222)
  assert.equal(next.reuseWindowMinutes, 20)
})

test('坏 JSON / 坏形状 fail-open 回落到 cordis 配置，且之后能正常重写', (t) => {
  const file = tempConfigFile(t)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, '{ not json', 'utf8')
  const store = createRuntimeConfig({ baseConfig: { order: 7000 }, filePath: file })
  assert.equal(store.get().order, 7000)
  assert.equal(store.overridden(), false)

  writeFileSync(file, JSON.stringify([1, 2, 3]), 'utf8')
  utimesSync(file, new Date(Date.now() + 5000), new Date(Date.now() + 5000))
  assert.equal(store.get().order, 7000)

  const result = store.patch({ order: 7100 })
  assert.equal(result.ok, true)
  assert.equal(store.get().order, 7100)
})

test('patch：原子写（tmp + rename），落盘结构与读回一致', (t) => {
  const file = tempConfigFile(t)
  const fixed = 1_800_000_000_000
  const store = createRuntimeConfig({
    baseConfig: { order: 8000 },
    filePath: file,
    now: () => fixed,
  })
  const result = store.patch({ order: 7777, reuseWindowMinutes: 20 })
  assert.equal(result.ok, true)
  assert.deepEqual(result.errors, [])
  assert.equal(result.config.order, 7777)
  assert.equal(result.config.reuseWindowMinutes, 20)

  // 目录里只剩正式文件：没有残留 tmp
  assert.deepEqual(readdirSync(dirname(file)), ['config.json'])

  const parsed = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(parsed.version, CONFIG_FILE_VERSION)
  assert.equal(parsed.updatedAt, new Date(fixed).toISOString())
  assert.equal(parsed.config.order, 7777)
  assert.equal(parsed.config.reuseWindowMinutes, 20)

  // 新实例（无缓存）读回一致
  const reloaded = createRuntimeConfig({ baseConfig: { order: 8000 }, filePath: file })
  assert.equal(reloaded.get().order, 7777)
  assert.equal(reloaded.get().reuseWindowMinutes, 20)
})

test('patch：非法值/未知键不落盘，合法键照常生效（ok=false + errors）', (t) => {
  const file = tempConfigFile(t)
  const store = createRuntimeConfig({ baseConfig: {}, filePath: file })
  const result = store.patch({ order: 4321, auditLogMaxMB: 0 })
  assert.equal(result.ok, false)
  assert.equal(result.config.order, 4321) // 合法值生效
  assert.equal(result.config.auditLogMaxMB, DEFAULT_CONFIG.auditLogMaxMB) // 非法值回落
  assert.equal(result.errors.length, 1)
  assert.match(result.errors[0], /auditLogMaxMB/)

  const parsed = JSON.parse(readFileSync(file, 'utf8'))
  assert.deepEqual(parsed.config, { order: 4321 }) // 非法值没有写进文件
})

test('patch：各键逐一校验（布尔/数字/枚举/未知键）', (t) => {
  const file = tempConfigFile(t)
  const store = createRuntimeConfig({ baseConfig: {}, filePath: file })
  const bad = store.patch({
    enabled: 'no',
    order: Number.NaN,
    routeGate: 'bogus',
    showInputToggle: 'yes',
    teamNotice: 'bogus',
    selfMode: 'bogus',
    starTheme: 'bogus',
    reuseWindowMinutes: -1,
    auditLogMaxMB: 0,
    unknownKey: true,
  })
  assert.equal(bad.ok, false)
  assert.equal(bad.errors.length, 10)
  for (const name of ['enabled', 'order', 'routeGate', 'showInputToggle',
    'teamNotice', 'selfMode', 'starTheme', 'reuseWindowMinutes', 'auditLogMaxMB', 'unknownKey']) {
    assert.ok(bad.errors.some((message) => message.includes(name)), '应报错：' + name)
  }
  // 全部非法 ⇒ 不写文件
  assert.equal(store.overridden(), false)
})

test('patch：routeGate 归一化（trim + 小写）', (t) => {
  const file = tempConfigFile(t)
  const store = createRuntimeConfig({ baseConfig: {}, filePath: file })
  assert.equal(store.patch({ routeGate: ' ENFORCE ' }).ok, true)
  assert.equal(store.get().routeGate, 'enforce')
  assert.equal(store.patch({ routeGate: 'OFF' }).config.routeGate, 'off')
})

test('patch：routeModelCheck 归一化（trim + 小写），非法值报错', (t) => {
  const file = tempConfigFile(t)
  const store = createRuntimeConfig({ baseConfig: {}, filePath: file })
  const ok = store.patch({ routeModelCheck: ' AUDIT ' })
  assert.equal(ok.ok, true)
  assert.equal(ok.config.routeModelCheck, 'audit')
  assert.equal(store.patch({ routeModelCheck: 'ENFORCE' }).config.routeModelCheck, 'enforce')

  const bad = store.patch({ routeModelCheck: 'bogus' })
  assert.equal(bad.ok, false)
  assert.ok(bad.errors.some((message) => message.includes('routeModelCheck')))
  assert.equal(store.get().routeModelCheck, 'enforce') // 非法值不落盘
})

test('patch：空补丁 ok=true 且不创建文件', (t) => {
  const file = tempConfigFile(t)
  const store = createRuntimeConfig({ baseConfig: {}, filePath: file })
  const result = store.patch({})
  assert.equal(result.ok, true)
  assert.deepEqual(result.errors, [])
  assert.equal(store.overridden(), false)
  assert.equal(store.get().order, DEFAULT_CONFIG.order)
})

test('patch 非对象直接报错，不抛', (t) => {
  const file = tempConfigFile(t)
  const store = createRuntimeConfig({ baseConfig: {}, filePath: file })
  const result = store.patch(null)
  assert.equal(result.ok, false)
  assert.equal(result.errors.length, 1)
  assert.equal(result.config.order, DEFAULT_CONFIG.order)
})

test('reset：删除补丁层，回到 cordis 配置', (t) => {
  const file = tempConfigFile(t)
  writeLayer(file, { order: 1234 })
  const store = createRuntimeConfig({ baseConfig: { order: 9000 }, filePath: file })
  assert.equal(store.get().order, 1234)

  const result = store.reset()
  assert.equal(result.ok, true)
  assert.equal(result.removed, true)
  assert.equal(store.get().order, 9000)
  assert.equal(store.overridden(), false)

  const again = store.reset()
  assert.equal(again.ok, true)
  assert.equal(again.removed, false)
})

test('unset：删单键回到 cordis 配置，其余补丁键保留', (t) => {
  const file = tempConfigFile(t)
  writeLayer(file, { order: 1234, reuseWindowMinutes: 20 })
  const store = createRuntimeConfig({ baseConfig: { order: 9000 }, filePath: file })
  assert.equal(store.get().order, 1234)

  const result = store.unset(['order'])
  assert.equal(result.ok, true)
  assert.deepEqual(result.errors, [])
  assert.deepEqual(result.removed, ['order'])
  assert.equal(result.fileRemoved, false)
  assert.equal(store.get().order, 9000) // 回到 cordis 配置
  assert.equal(store.get().reuseWindowMinutes, 20) // 没删的键还在
  assert.equal(store.overridden(), true)

  const parsed = JSON.parse(readFileSync(file, 'utf8'))
  assert.deepEqual(parsed.config, { reuseWindowMinutes: 20 })
})

test('unset：删多键删到空层 → 连文件一起删（fileRemoved）', (t) => {
  const file = tempConfigFile(t)
  writeLayer(file, { order: 1234, reuseWindowMinutes: 20 })
  const store = createRuntimeConfig({ baseConfig: {}, filePath: file })

  const result = store.unset(['order', 'reuseWindowMinutes'])
  assert.equal(result.ok, true)
  assert.deepEqual(result.removed, ['order', 'reuseWindowMinutes'])
  assert.equal(result.fileRemoved, true)
  assert.equal(existsSync(file), false)
  assert.equal(store.overridden(), false)
  assert.equal(store.get().order, DEFAULT_CONFIG.order)
})

test('unset：键不存在也算成功（幂等），不写盘', (t) => {
  const file = tempConfigFile(t)
  writeLayer(file, { order: 1234 })
  const store = createRuntimeConfig({ baseConfig: {}, filePath: file })
  const result = store.unset(['reuseWindowMinutes'])
  assert.equal(result.ok, true)
  assert.deepEqual(result.removed, [])
  assert.equal(result.fileRemoved, false)
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).config, { order: 1234 })
})

test('unset：未知键 / 非数组 / 空键整次不写盘', (t) => {
  const file = tempConfigFile(t)
  writeLayer(file, { order: 1234 })
  const store = createRuntimeConfig({ baseConfig: {}, filePath: file })

  const unknown = store.unset(['order', 'bogusKey'])
  assert.equal(unknown.ok, false)
  assert.equal(unknown.removed.length, 0)
  assert.ok(unknown.errors.some((message) => message.includes('bogusKey')))
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).config, { order: 1234 }, '一个都不删')

  const notArray = store.unset('order')
  assert.equal(notArray.ok, false)
  assert.equal(notArray.errors.length, 1)

  const emptyKey = store.unset([''])
  assert.equal(emptyKey.ok, false)
  assert.ok(emptyKey.errors.some((message) => message.includes('空键')))
})

test('unset：订阅者收到删除后的配置', (t) => {
  const file = tempConfigFile(t)
  writeLayer(file, { order: 1234 })
  const store = createRuntimeConfig({ baseConfig: { order: 9000 }, filePath: file })
  const seen = []
  store.subscribe((cfg) => seen.push(cfg.order))
  store.unset(['order'])
  assert.deepEqual(seen, [9000])
})

test('subscribe：patch/reset 通知，取消后不再通知', (t) => {
  const file = tempConfigFile(t)
  const store = createRuntimeConfig({ baseConfig: {}, filePath: file })
  const seen = []
  const unsubscribe = store.subscribe((cfg) => seen.push(cfg.order))
  store.patch({ order: 3000 })
  store.reset()
  assert.deepEqual(seen, [3000, DEFAULT_CONFIG.order])

  unsubscribe()
  store.patch({ order: 4000 })
  assert.deepEqual(seen, [3000, DEFAULT_CONFIG.order])
})

test('监听器抛错不影响 patch 结果', (t) => {
  const file = tempConfigFile(t)
  const store = createRuntimeConfig({ baseConfig: {}, filePath: file })
  store.subscribe(() => {
    throw new Error('boom')
  })
  const result = store.patch({ order: 5000 })
  assert.equal(result.ok, true)
  assert.equal(store.get().order, 5000)
})

test('get() 返回全新对象，改它不污染下一次读取', (t) => {
  const file = tempConfigFile(t)
  const store = createRuntimeConfig({ baseConfig: {}, filePath: file })
  const first = store.get()
  first.order = -1
  const second = store.get()
  assert.equal(second.order, DEFAULT_CONFIG.order)
})

test('patch：showInputToggle 只写可见性键，不影响 enabled', (t) => {
  const file = tempConfigFile(t)
  const store = createRuntimeConfig({ baseConfig: { enabled: true }, filePath: file })
  const result = store.patch({ showInputToggle: false })
  assert.equal(result.ok, true)
  assert.equal(result.config.showInputToggle, false)
  assert.equal(result.config.enabled, true, '可见性开关不改插件启停')
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).config, { showInputToggle: false })
  const bad = store.patch({ showInputToggle: 'no' })
  assert.equal(bad.ok, false)
  assert.ok(bad.errors.some((message) => message.includes('showInputToggle')))
  assert.equal(store.get().showInputToggle, false, '非法值不落盘')
  assert.equal(store.unset(['showInputToggle']).config.showInputToggle, DEFAULT_CONFIG.showInputToggle)
})

test('patch：starTheme 只接受四套主题枚举并归一化，非法值不落盘', (t) => {
  const file = tempConfigFile(t)
  const store = createRuntimeConfig({ baseConfig: { enabled: true }, filePath: file })
  const first = store.patch({ starTheme: ' ADVENT ' })
  assert.equal(first.ok, true)
  assert.equal(first.config.starTheme, 'advent')
  assert.equal(first.config.enabled, true, 'theme PATCH never touches plugin enabled')
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).config, { starTheme: 'advent' })
  const second = store.patch({ starTheme: 'overclock' })
  assert.equal(second.ok, true)
  assert.equal(store.get().starTheme, 'overclock')
  const third = store.patch({ starTheme: ' KING ' })
  assert.equal(third.ok, true)
  assert.equal(third.config.starTheme, 'king')
  assert.equal(store.get().starTheme, 'king')
  const bad = store.patch({ starTheme: 'bogus' })
  assert.equal(bad.ok, false)
  assert.ok(bad.errors.some((message) => message.includes('starTheme')))
  assert.equal(store.get().starTheme, 'king', 'invalid value is not written')
  assert.equal(store.unset(['starTheme']).config.starTheme, DEFAULT_CONFIG.starTheme)
})

test('runtimeConfigPath 跟随 DSH_HOME', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-leader-home-'))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = dir
  t.after(() => {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    rmSync(dir, { recursive: true, force: true })
  })
  assert.equal(runtimeConfigPath(), join(dir, 'dsh-leader', 'config.json'))
})
test('M24 极端阈值护栏：越界回落默认并产生可见告警（onWarning + warnings()）', (t) => {
  const file = tempConfigFile(t)
  const seen = []
  const config = createRuntimeConfig({
    baseConfig: { selfExecRunThreshold: 1e21, selfExecRunWindowMinutes: 1e-9, auditLogMaxMB: 1e-9 },
    filePath: file,
    onWarning: (error) => seen.push(error.message),
  })
  const got = config.get()
  assert.equal(got.selfExecRunThreshold, DEFAULT_CONFIG.selfExecRunThreshold)
  assert.equal(got.selfExecRunWindowMinutes, DEFAULT_CONFIG.selfExecRunWindowMinutes)
  assert.equal(got.auditLogMaxMB, DEFAULT_CONFIG.auditLogMaxMB)
  assert.equal(config.warnings().length, seen.length) // 告警通道一致、不静默吞
  assert.ok(config.warnings().some((w) => w.message.includes('selfExecRunThreshold')))
  assert.ok(config.warnings().some((w) => w.message.includes('selfExecRunWindowMinutes')))
  assert.ok(config.warnings().some((w) => w.message.includes('auditLogMaxMB')))
})

test('M24 正常阈值不受护栏影响；config.json 文件层的极端值同样回落+告警', (t) => {
  const file = tempConfigFile(t)
  const config = createRuntimeConfig({
    baseConfig: { selfExecRunThreshold: 3, selfExecRunWindowMinutes: 30, auditLogMaxMB: 5 },
    filePath: file,
  })
  assert.deepEqual(
    [config.get().selfExecRunThreshold, config.get().selfExecRunWindowMinutes, config.get().auditLogMaxMB],
    [3, 30, 5],
  )
  assert.deepEqual(config.warnings(), [])
  // 手编 config.json 直接塞 1e21（Number.isInteger(1e21)=true）：读取路径必须兜住
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify({ version: CONFIG_FILE_VERSION, config: { selfExecRunThreshold: 1e21 } }), 'utf8')
  assert.equal(config.get().selfExecRunThreshold, DEFAULT_CONFIG.selfExecRunThreshold)
  assert.ok(config.warnings().some((w) => w.message.includes('selfExecRunThreshold')))
})

test('M24 patch 通道拒绝越界阈值（部分生效口径不变）', (t) => {
  const file = tempConfigFile(t)
  const config = createRuntimeConfig({ baseConfig: {}, filePath: file })
  const result = config.patch({ selfExecRunThreshold: 1e21, auditLogMaxMB: 1e-9 })
  assert.equal(result.ok, false)
  assert.ok(result.errors.some((line) => line.includes('selfExecRunThreshold')))
  assert.ok(result.errors.some((line) => line.includes('auditLogMaxMB')))
})
