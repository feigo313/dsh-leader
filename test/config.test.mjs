import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_CONFIG,
  ROUTE_GATES,
  ROUTE_MODEL_CHECKS,
  normalizeConfig,
} from '../lib/config.js'

test('默认值与 PLAN §4.1 表格一致', () => {
  assert.deepEqual(normalizeConfig({}), {
    enabled: true,
    order: 8000,
    routeGate: 'audit',
    routeModelCheck: 'audit',
    selfExecCheck: 'enforce',
    selfExecReadRun: 'enforce',
    selfExecRunThreshold: 3,
    selfExecRunWindowMinutes: 10,
    dispatchModel: null,
    dispatchEffort: null,
    dispatchModelRequired: 'off',
    parallelFirst: false,
    sliceGroupSize: 5,
    maxActiveSubagents: 8,
    concurrencyLimit: null,
    dispatchCapMode: 'enforce',
    routeHeaderRequired: true,
    archiveOnComplete: true,
    reuseWindowMinutes: 15,
    teamArchiveOnRetire: false,
    teamNotice: 'auto',
    watchdog: { enabled: true, silentMinutes: 10 },
    auditLogMaxMB: 5,
  })
  assert.deepEqual([...ROUTE_GATES], ['off', 'audit', 'enforce'])
})

test('合法值原样保留（含小数与 0 边界）', () => {
  const cfg = normalizeConfig({
    enabled: false,
    order: 9000,
    routeGate: 'enforce',
    routeModelCheck: 'enforce',
    selfExecCheck: 'enforce',
    selfExecReadRun: 'enforce',
    selfExecRunThreshold: 5,
    selfExecRunWindowMinutes: 2.5,
    dispatchModel: 'openai/gpt-4o',
    dispatchEffort: 'high',
    dispatchModelRequired: 'enforce',
    parallelFirst: true,
    sliceGroupSize: 3,
    maxActiveSubagents: 2,
    concurrencyLimit: 4,
    routeHeaderRequired: false,
    archiveOnComplete: true,
    reuseWindowMinutes: 0,
    teamArchiveOnRetire: true,
    dispatchCapMode: ' AUDIT ',
    watchdog: { enabled: false, silentMinutes: 0 },
    auditLogMaxMB: 0.25,
  })
  assert.deepEqual(cfg, {
    enabled: false,
    order: 9000,
    routeGate: 'enforce',
    routeModelCheck: 'enforce',
    selfExecCheck: 'enforce',
    selfExecReadRun: 'enforce',
    selfExecRunThreshold: 5,
    selfExecRunWindowMinutes: 2.5,
    dispatchModel: 'openai/gpt-4o',
    dispatchEffort: 'high',
    dispatchModelRequired: 'enforce',
    parallelFirst: true,
    sliceGroupSize: 3,
    maxActiveSubagents: 2,
    concurrencyLimit: 4,
    routeHeaderRequired: false,
    archiveOnComplete: true,
    reuseWindowMinutes: 0,
    teamArchiveOnRetire: true,
    teamNotice: 'auto',
    dispatchCapMode: 'audit',
    watchdog: { enabled: false, silentMinutes: 0 },
    auditLogMaxMB: 0.25,
  })

  const frac = normalizeConfig({ reuseWindowMinutes: 2.5, auditLogMaxMB: 1.5 })
  assert.equal(frac.reuseWindowMinutes, 2.5)
  assert.equal(frac.auditLogMaxMB, 1.5)
})

test('selfExecRunThreshold / selfExecRunWindowMinutes：默认值与非法回落', () => {
  assert.equal(normalizeConfig({}).selfExecRunThreshold, 3)
  assert.equal(normalizeConfig({}).selfExecRunWindowMinutes, 10)
  assert.equal(normalizeConfig({ selfExecRunThreshold: 7 }).selfExecRunThreshold, 7)
  assert.equal(normalizeConfig({ selfExecRunWindowMinutes: 2.5 }).selfExecRunWindowMinutes, 2.5)
  for (const bad of [0, -1, 2.5, '5', NaN, Infinity, null, true, {}]) {
    assert.equal(normalizeConfig({ selfExecRunThreshold: bad }).selfExecRunThreshold, 3, String(bad))
  }
  for (const bad of [0, -1, '10', NaN, Infinity, null, true, {}]) {
    assert.equal(normalizeConfig({ selfExecRunWindowMinutes: bad }).selfExecRunWindowMinutes, 10, String(bad))
  }
})

test('routeGate 只接受 off/audit/enforce，其它回落 audit', () => {
  assert.equal(normalizeConfig({}).routeGate, 'audit')
  assert.equal(normalizeConfig({ routeGate: 'off' }).routeGate, 'off')
  assert.equal(normalizeConfig({ routeGate: ' AUDIT ' }).routeGate, 'audit')
  assert.equal(normalizeConfig({ routeGate: 'ENFORCE' }).routeGate, 'enforce')
  for (const bad of ['bogus', '', 1, null, true, ['enforce'], { gate: 'off' }]) {
    assert.equal(normalizeConfig({ routeGate: bad }).routeGate, 'audit', String(bad))
  }
})

test('routeModelCheck 只接受 off/audit/enforce，其它回落 audit', () => {
  assert.equal(normalizeConfig({}).routeModelCheck, 'audit')
  assert.equal(normalizeConfig({ routeModelCheck: 'off' }).routeModelCheck, 'off')
  assert.equal(normalizeConfig({ routeModelCheck: ' AUDIT ' }).routeModelCheck, 'audit')
  assert.equal(normalizeConfig({ routeModelCheck: 'Enforce' }).routeModelCheck, 'enforce')
  for (const bad of ['bogus', '', 1, null, true, ['audit'], { mode: 'off' }]) {
    assert.equal(normalizeConfig({ routeModelCheck: bad }).routeModelCheck, 'audit', String(bad))
  }
  assert.deepEqual([...ROUTE_MODEL_CHECKS], ['off', 'audit', 'enforce'])
})

test('正整数项：0/负数/小数/字符串/NaN 全部回落默认', () => {
  const bads = [0, -1, -8, 2.5, '5', NaN, Infinity, null, true, {}]
  for (const bad of bads) {
    assert.equal(normalizeConfig({ sliceGroupSize: bad }).sliceGroupSize, 5, String(bad))
    assert.equal(normalizeConfig({ maxActiveSubagents: bad }).maxActiveSubagents, 8, String(bad))
  }
  assert.equal(normalizeConfig({ sliceGroupSize: 1 }).sliceGroupSize, 1)
})

test('非负数窗口与正数上限的边界', () => {
  assert.equal(normalizeConfig({ reuseWindowMinutes: -1 }).reuseWindowMinutes, 15)
  assert.equal(normalizeConfig({ reuseWindowMinutes: '15' }).reuseWindowMinutes, 15)
  assert.equal(normalizeConfig({ reuseWindowMinutes: NaN }).reuseWindowMinutes, 15)
  assert.equal(normalizeConfig({ reuseWindowMinutes: 0 }).reuseWindowMinutes, 0)

  assert.equal(normalizeConfig({ auditLogMaxMB: 0 }).auditLogMaxMB, 5)
  assert.equal(normalizeConfig({ auditLogMaxMB: -2 }).auditLogMaxMB, 5)
  assert.equal(normalizeConfig({ auditLogMaxMB: '5' }).auditLogMaxMB, 5)
  assert.equal(normalizeConfig({ auditLogMaxMB: Infinity }).auditLogMaxMB, 5)
})

test('布尔项只认真布尔，字符串/数字不猜', () => {
  assert.equal(normalizeConfig({ enabled: 'false' }).enabled, true)
  assert.equal(normalizeConfig({ enabled: 0 }).enabled, true)
  assert.equal(normalizeConfig({ enabled: false }).enabled, false)
  assert.equal(normalizeConfig({ parallelFirst: 'yes' }).parallelFirst, false)
  assert.equal(normalizeConfig({ routeHeaderRequired: 0 }).routeHeaderRequired, true)
  assert.equal(normalizeConfig({ archiveOnComplete: 'true' }).archiveOnComplete, true)
  assert.equal(normalizeConfig({ teamArchiveOnRetire: 1 }).teamArchiveOnRetire, false)
})

test('order 要求有限数字', () => {
  assert.equal(normalizeConfig({ order: '8000' }).order, 8000)
  assert.equal(normalizeConfig({ order: NaN }).order, 8000)
  assert.equal(normalizeConfig({ order: Infinity }).order, 8000)
  assert.equal(normalizeConfig({ order: 0 }).order, 0)
  assert.equal(normalizeConfig({ order: -5 }).order, -5)
})

test('watchdog 子对象缺省补齐且保留未知子键', () => {
  assert.deepEqual(normalizeConfig({ watchdog: null }).watchdog, {
    enabled: true,
    silentMinutes: 10,
  })
  assert.deepEqual(normalizeConfig({ watchdog: 'nope' }).watchdog, {
    enabled: true,
    silentMinutes: 10,
  })
  assert.deepEqual(normalizeConfig({ watchdog: {} }).watchdog, {
    enabled: true,
    silentMinutes: 10,
  })
  assert.deepEqual(normalizeConfig({ watchdog: { enabled: 'yes' } }).watchdog, {
    enabled: true,
    silentMinutes: 10,
  })
  assert.deepEqual(normalizeConfig({ watchdog: { silentMinutes: -3 } }).watchdog, {
    enabled: true,
    silentMinutes: 10,
  })
  assert.deepEqual(normalizeConfig({ watchdog: { enabled: false, silentMinutes: 4 } }).watchdog, {
    enabled: false,
    silentMinutes: 4,
  })
  assert.deepEqual(normalizeConfig({ watchdog: { extra: 'keep', silentMinutes: 2 } }).watchdog, {
    extra: 'keep',
    enabled: true,
    silentMinutes: 2,
  })
})

test('未知键保留不报错', () => {
  const cfg = normalizeConfig({ futureFlag: 42, nestedUnknown: { a: 1 } })
  assert.equal(cfg.futureFlag, 42)
  assert.deepEqual(cfg.nestedUnknown, { a: 1 })
  assert.equal(cfg.routeGate, 'audit')
})

test('非法入参（null/数组/字符串）返回默认配置', () => {
  for (const raw of [null, undefined, [], 'config', 7, true]) {
    assert.deepEqual(normalizeConfig(raw), { ...DEFAULT_CONFIG, watchdog: { ...DEFAULT_CONFIG.watchdog } })
  }
})

test('不修改入参，也不共享默认对象', () => {
  const raw = { sliceGroupSize: 0, watchdog: { enabled: false } }
  const snapshot = JSON.stringify(raw)
  const cfg = normalizeConfig(raw)
  assert.equal(JSON.stringify(raw), snapshot)
  assert.notEqual(cfg.watchdog, DEFAULT_CONFIG.watchdog)
  assert.notEqual(cfg.watchdog, normalizeConfig({}).watchdog)
  cfg.watchdog.enabled = false
  assert.equal(DEFAULT_CONFIG.watchdog.enabled, true)
  assert.equal(normalizeConfig({}).watchdog.enabled, true)
})
