import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { DEFAULT_CONFIG } from "../lib/config.js"

const CLIENT = fileURLToPath(new URL("../client.js", import.meta.url))

/* /state 的基线：四门禁恰好落在 Standard 档（routeGate / routeModelCheck 为
   audit，其余两键 enforce），归档开着、复用窗口 15 分钟。 */
const STATE = {
  enabled: true,
  globalOverride: false,
  source: "override",
  lines: 42,
  selfExecCheck: "enforce",
  selfExecReadRun: "enforce",
  routeGate: "audit",
  routeModelCheck: "audit",
  dispatchModel: null,
  dispatchEffort: null,
  archiveOnComplete: true,
  showInputToggle: true,
  reuseWindowMinutes: 15,
  activeCount: 2,
  auditCounts: { entries: 7 },
  version: "0.3.0",
}

/* 固定契约：{ provider, model, id, efforts?, declared?, multiplier? }。
   provider-b/model-z 未声明档位，provider-a/model-x 带成本倍率。 */
const MODELS = {
  models: [
    { provider: "provider-a", model: "model-x", id: "provider-a/model-x", efforts: ["low", "high"], declared: true, multiplier: 0.28 },
    { provider: "provider-b", model: "model-y", id: "provider-b/model-y", efforts: ["medium"], declared: true },
    { provider: "provider-b", model: "model-z", id: "provider-b/model-z", declared: false },
  ],
  enabled: true,
  selectionDisabled: false,
  source: "host-service",
}

/* /state 的并发字段：宿主的硬上限只认 hostMaxActiveSubagents。 */
const HOST_STATE = Object.assign({}, STATE, {
  hostMaxActiveSubagents: 8,
  concurrencyLimit: null,
  effectiveMaxActiveSubagents: 8,
})

/* Minimal React stand-in: enough to mount the real client bundle in Node with
   no DOM. createElement builds plain nodes; the renderer below runs function
   components, keeps one hook store per component path and re-renders until the
   state stops moving. */
function createRuntime() {
  const instances = new Map()
  let effects = []
  let current = null
  let dirty = false
  let cleanups = []

  const same = (a, b) => {
    if (!Array.isArray(a) || !Array.isArray(b)) return a === b
    return a.length === b.length && a.every((value, index) => Object.is(value, b[index]))
  }

  const instance = (path) => {
    if (!instances.has(path)) instances.set(path, { hooks: [], cursor: 0, effects: [] })
    const host = instances.get(path)
    host.cursor = 0
    host.effects = []
    return host
  }

  const slot = (index, create) => {
    const host = current
    if (!(index in host.hooks)) host.hooks[index] = create()
    return host.hooks[index]
  }

  const React = {
    createElement(type, props, ...children) {
      const flat = []
      const push = (child) => {
        if (child === null || child === undefined || child === false || child === true) return
        if (Array.isArray(child)) { child.forEach(push); return }
        flat.push(child)
      }
      children.forEach(push)
      const merged = Object.assign({}, props || {})
      if (flat.length > 0) merged.children = flat.length === 1 ? flat[0] : flat
      return { type, props: merged, children: flat }
    },
    useState(initial) {
      const index = current.cursor++
      const cell = slot(index, () => ({ value: typeof initial === "function" ? initial() : initial }))
      const setValue = (next) => {
        const value = typeof next === "function" ? next(cell.value) : next
        if (Object.is(value, cell.value)) return
        cell.value = value
        dirty = true
      }
      return [cell.value, setValue]
    },
    useRef(initial) {
      const index = current.cursor++
      return slot(index, () => ({ current: initial }))
    },
    useCallback(fn, deps) {
      const index = current.cursor++
      const cell = slot(index, () => ({ fn, deps }))
      if (!same(cell.deps, deps)) {
        cell.fn = fn
        cell.deps = deps
      }
      return cell.fn
    },
    useEffect(fn, deps) {
      const index = current.cursor++
      const cell = slot(index, () => ({ deps: undefined }))
      if (!same(cell.deps, deps)) {
        cell.deps = deps
        current.effects.push(fn)
      }
    },
  }

  const expand = (node, path) => {
    if (node === null || node === undefined || node === false || node === true) return null
    if (typeof node === "string" || typeof node === "number") {
      return { type: "#text", text: String(node), props: {}, children: [] }
    }
    if (typeof node === "function") return expand(React.createElement(node, {}), path)
    if (typeof node.type === "function") {
      const host = instance(path)
      const previous = current
      current = host
      let out
      try {
        out = node.type(node.props || {})
      } finally {
        effects = effects.concat(host.effects)
        current = previous
      }
      return expand(out, path + "/")
    }
    const children = (node.children || [])
      .map((child, index) => expand(child, path + "/" + index))
      .filter((child) => child !== null)
    return { type: node.type, props: node.props || {}, children }
  }

  async function render(Component, props) {
    for (let round = 0; round < 100; round++) {
      effects = []
      dirty = false
      const tree = expand({ type: Component, props: props || {}, children: [] }, "root")
      const ranEffects = effects.length > 0
      const results = effects.map((fn) => fn())
      for (const result of results) {
        if (typeof result === "function") cleanups.push(result)
      }
      await Promise.all(results.map((value) => (value && typeof value.then === "function" ? value : null)))
      await new Promise((resolve) => setImmediate(resolve))
      if (!dirty && !ranEffects) return tree
    }
    throw new Error("render did not settle")
  }

  /* React runs an effect's returned cleanup on unmount; the cards invalidate a
     read still in flight there. */
  function unmount() {
    const pending = cleanups.splice(0).reverse()
    for (const fn of pending) fn()
  }

  return { React, render, unmount }
}

/* A DOM stub the bundle can really use: the host sheet injection path needs
   head/appendChild/createElement/getElementById. */
function createDocumentStub() {
  const document = {
    injected: [],
    visibilityState: "visible",
    listeners: new Map(),
    head: { appendChild: (node) => { document.injected.push(node) } },
    createElement: () => ({}),
    getElementById: () => null,
    addEventListener: (type, fn) => { document.listeners.set(type, fn) },
    removeEventListener: (type) => { document.listeners.delete(type) },
  }
  return document
}

function loadClient(document, locale = "en", pluginNavigation, navigation, agentTeams, windowExtra) {
  const source = readFileSync(CLIENT, "utf8")
  let captured = null
  const windowStub = Object.assign(
    { __ModuleLoader__: { load: (module) => { captured = module } } },
    windowExtra || {},
  )
  new Function("window", source)(windowStub)
  assert.equal(captured && captured.id, "dsh-leader", "client bundle registers itself")

  const runtime = createRuntime()
  const module = captured.factory((name) => {
    if (name === "react") return runtime.React
    throw new Error("unexpected require: " + name)
  })
  const slots = {}
  const metas = {}
  module.apply({
    locale: {
      getSnapshot: () => ({ active: locale, locales: ["en", locale], revision: 1 }),
      subscribe: () => () => {},
    },
    slots: {
      inject: (name, callback) => {
        const registered = callback()
        slots[name] = registered.component
        metas[name] = registered.meta
      },
      register: (meta, component) => ({ meta, component }),
      entries: (name) => (navigation && typeof navigation.entries === "function" ? navigation.entries(name) : []),
    },
    pluginNavigation: pluginNavigation,
    layout: navigation ? navigation.layout : undefined,
    remote: { agentTeams: agentTeams },
  })
  return { runtime, slots, metas, inject: module.inject || [], injected: document.injected }
}

function setupClient(t, options = {}) {
  const document = createDocumentStub()
  const previousDocument = globalThis.document
  globalThis.document = document
  let client
  try {
    client = loadClient(document, options.locale, options.pluginNavigation, options.navigation, options.agentTeams, options.windowExtra)
  } catch (error) {
    globalThis.document = previousDocument
    throw error
  }
  t.after(() => {
    client.runtime.unmount()
    globalThis.document = previousDocument
  })
  return client
}

/* /state /models /config /config/reset 各走各的路；每次请求都记录 url + init，
   断言从这里读。reset 必须在 /config 之前判断（后缀不同，但顺序保持明确）。 */
function serveApi(t, options = {}) {
  const previous = globalThis.fetch
  const calls = []
  const stateQueue = []
  const configQueue = []
  const resetQueue = []
  const gates = []
  let sessionValue = "session" in options ? options.session : { enabled: true, overridden: false }
  let stateValue = "state" in options ? options.state : STATE
  const modelsValue = "models" in options ? options.models : MODELS
  const answer = (value) => {
    if (value instanceof Error) throw value
    if (value && Number.isInteger(value.httpStatus)) {
      return {
        ok: false,
        status: value.httpStatus,
        statusText: "Error",
        text: async () => JSON.stringify(value.body ?? {}),
      }
    }
    return { ok: true, status: 200, statusText: "OK", text: async () => JSON.stringify(value) }
  }
  globalThis.fetch = async (url, init) => {
    const target = String(url)
    calls.push({ url: target, init })
    if (target.endsWith("/config/reset")) {
      const next = resetQueue.length > 0 ? resetQueue.shift() : { ok: true, config: {}, errors: [] }
      return answer(next)
    }
    if (target.endsWith("/models")) return answer(modelsValue)
    if (target.endsWith("/config")) {
      const next = configQueue.length > 0 ? configQueue.shift() : { ok: true, config: {}, errors: [] }
      return answer(next)
    }
    if (target.indexOf("/session") !== -1) {
      if (target.endsWith("/session") && init && init.method === "POST") {
        const body = JSON.parse(init.body || "{}")
        const next = "sessionPost" in options ? options.sessionPost : { ok: true, sessionId: body.sessionId, enabled: body.enabled, overridden: true }
        return answer(typeof next === "function" ? next(body) : next)
      }
      return answer(sessionValue)
    }
    if (gates.length > 0) await gates.shift().promise
    if (stateQueue.length > 0) stateValue = stateQueue.shift()
    return answer(stateValue)
  }
  t.after(() => { globalThis.fetch = previous })
  return {
    calls,
    enqueueState: (value) => stateQueue.push(value),
    enqueueConfig: (value) => configQueue.push(value),
    enqueueReset: (value) => resetQueue.push(value),
    deferNext: () => {
      const gate = {}
      gate.promise = new Promise((resolve) => { gate.release = resolve })
      gates.push(gate)
      return () => gate.release()
    },
    sessionCalls: () => calls.filter((call) => call.url.indexOf("/session") !== -1),
    postSessionCalls: () => calls.filter((call) => call.url.endsWith("/session") && call.init && call.init.method === "POST"),
    enqueueSession: (value) => { sessionValue = value },
    stateCalls: () => calls.filter((call) => call.url.endsWith("/state")),
    modelCalls: () => calls.filter((call) => call.url.endsWith("/models")),
    configCalls: () => calls.filter((call) => call.url.endsWith("/config")),
    resetCalls: () => calls.filter((call) => call.url.endsWith("/config/reset")),
  }
}

/* The page has no poll, so it must never schedule a timer. */
function spyTimers(t) {
  const realSetTimeout = globalThis.setTimeout
  const realClearTimeout = globalThis.clearTimeout
  const scheduled = []
  globalThis.setTimeout = (fn, delay) => {
    scheduled.push(delay)
    return 0
  }
  globalThis.clearTimeout = () => {}
  t.after(() => {
    globalThis.setTimeout = realSetTimeout
    globalThis.clearTimeout = realClearTimeout
  })
  return { scheduled: () => scheduled }
}

const flush = () => new Promise((resolve) => setImmediate(resolve))

const textOf = (node) => {
  if (!node) return ""
  if (node.type === "#text") return node.text
  return (node.children || []).map(textOf).join("")
}
const findAll = (node, predicate) => {
  const found = []
  const walk = (current) => {
    if (!current) return
    if (predicate(current)) found.push(current)
    for (const child of current.children || []) walk(child)
  }
  walk(node)
  return found
}
const oneAttr = (tree, attribute, value) => {
  const found = findAll(tree, (node) => node.props && node.props[attribute] === value)
  assert.equal(found.length, 1, "one node " + attribute + "=" + value)
  return found[0]
}
const attrCount = (tree, attribute, value) => findAll(tree, (node) => node.props && node.props[attribute] === value).length
const cardsOf = (tree) => findAll(tree, (node) => node.props && typeof node.props["data-dsh-leader-card"] === "string")
const cardOf = (tree, name) => {
  const cards = cardsOf(tree).filter((card) => card.props["data-dsh-leader-card"] === name)
  assert.equal(cards.length, 1, "exactly one " + name + " card")
  return cards[0]
}
const statusTagOf = (row) => findAll(row, (node) => (
  node.type === "span" && node.props.style && node.props.style.height === 20 &&
  !node.props["data-dsh-leader-archive"] && !node.props["data-dsh-leader-ui"]
))[0]
const tagTextOf = (row) => {
  const tag = statusTagOf(row)
  return tag ? textOf(tag) : ""
}
const gateOf = (card, key) => oneAttr(card, "data-dsh-leader-gate", key)
const tierLabelOf = (card, tier) => oneAttr(card, "data-dsh-leader-tier", tier)
const radioOf = (label) => findAll(label, (node) => node.type === "input" && node.props.type === "radio")[0]
const switchInputOf = (card) => findAll(oneAttr(card, "data-dsh-leader-archive", "switch"), (node) => node.type === "input")[0]
const windowInputOf = (card) => oneAttr(card, "data-dsh-leader-window", "input")
const uiSwitchOf = (card) => findAll(oneAttr(card, "data-dsh-leader-ui", "switch"), (node) => node.type === "input")[0]
const titleRowOf = (card, scope) => oneAttr(card, "data-dsh-leader-" + scope, "title-row")

const DETAIL_PROPS = { subject: { kind: "item", id: "dsh-leader" } }

/* One mount + one server per test. render() re-renders with the same props. */
async function mount(t, options = {}) {
  const server = serveApi(t, options)
  const client = setupClient(t, { locale: options.locale, pluginNavigation: options.pluginNavigation, navigation: options.navigation })
  const render = () => client.runtime.render(client.slots["plugins.detail.section"], DETAIL_PROPS)
  const tree = await render()
  return { server, runtime: client.runtime, slots: client.slots, metas: client.metas, injected: client.injected, tree, render }
}

/* —— 页面注册与卡片顺序 —— */

test("插件详情页：只注册 plugins.detail.section，引导卡 + 三张配置卡按顺序", async (t) => {
  const mounted = await mount(t)
  assert.equal(mounted.slots["settings.section"], undefined, "the settings section is gone")
  assert.equal(mounted.slots["settings.section.icon"], undefined, "no settings nav icon is registered")

  const tree = mounted.tree
  assert.equal(tree.type, "section")
  assert.equal(tree.props["data-dsh-leader-section"], "plugin", "the host section wrapper")
  const page = oneAttr(tree, "data-dsh-leader-page", "plugins-detail")
  assert.equal(page.props["data-dsh-leader-settings"], "settings", "scoped style hook sits on the page")
  assert.deepEqual(
    cardsOf(tree).map((card) => card.props["data-dsh-leader-card"]),
    ["guide", "ui", "governance", "archive"],
  )
  assert.equal(attrCount(tree, "data-dsh-leader-card", "concurrency"), 0, "concurrency slider card is gone")
  assert.equal(attrCount(tree, "data-dsh-leader-card", "model"), 0, "model dropdown card is gone")
  assert.equal(attrCount(tree, "data-dsh-leader-model", "select"), 0, "no model select DOM")
  assert.equal(findAll(tree, (node) => node.type === "input" && node.props.type === "range").length, 0, "no range slider DOM")
  assert.equal(findAll(tree, (node) => node.props && node.props["data-dsh-leader-status"] === "readonly").length, 0, "readonly status card is gone")
  assert.equal(findAll(tree, (node) => node.props && node.props["data-dsh-leader-groups"] === "grid").length, 0, "no status group DOM")

  const guide = cardOf(tree, "guide")
  assert.match(textOf(guide), /Subagent Settings/)
  assert.match(textOf(oneAttr(guide, "data-dsh-leader-guide", "desc")), /configured in DSH's official "Subagent" page — set once, applies workspace-wide./)
  assert.match(textOf(oneAttr(guide, "data-dsh-leader-guide", "risk")), /consumes your token quota \/ subscription plan faster/)
  assert.match(textOf(cardOf(tree, "governance")), /Gate Strictness/)
  assert.match(textOf(cardOf(tree, "archive")), /Subagent Archive/)
})

test("插件详情页：非 dsh-leader 主体不渲染任何内容", async (t) => {
  serveApi(t)
  const client = setupClient(t)
  const tree = await client.runtime.render(client.slots["plugins.detail.section"], {
    subject: { kind: "item", id: "another-plugin" },
  })
  assert.equal(tree, null)
})

test("状态卡：只读信息区整块移除，无刷新按钮残留", async (t) => {
  const mounted = await mount(t)
  assert.equal(attrCount(mounted.tree, "data-dsh-leader-groups", "grid"), 0, "no status groups")
  assert.equal(attrCount(mounted.tree, "data-dsh-leader-status", "readonly"), 0, "no status shell")
  assert.doesNotMatch(textOf(mounted.tree), /Leader Contract|Read-only status|Contract injection/)
  assert.equal(attrCount(mounted.tree, "data-dsh-leader-refresh", "refresh"), 0, "refresh button is gone")
})

/* —— 引导卡：官方子智能体设置页 —— */

test("引导卡：无 pluginNavigation 服务时按钮隐藏，静态说明与提醒仍在，不抛错", async (t) => {
  const mounted = await mount(t)
  const guide = cardOf(mounted.tree, "guide")
  assert.equal(attrCount(guide, "data-dsh-leader-guide", "open"), 0, "no dead button when service is missing")
  assert.match(textOf(oneAttr(guide, "data-dsh-leader-guide", "desc")), /official "Subagent" page/)
  assert.match(textOf(oneAttr(guide, "data-dsh-leader-guide", "risk")), /token quota \/ subscription plan faster/)
})

test("引导卡：pluginNavigation.openList 存在时按钮可见且点击调用", async (t) => {
  let calls = 0
  const pluginNavigation = { openList: () => { calls += 1 } }
  const mounted = await mount(t, { pluginNavigation })
  const button = oneAttr(cardOf(mounted.tree, "guide"), "data-dsh-leader-guide", "open")
  assert.equal(button.type, "button")
  assert.match(textOf(button), /Open Plugins/)
  await button.props.onClick()
  assert.equal(calls, 1, "openList called exactly once")
})

test("引导卡：pluginNavigation 存在但无 openList 方法时按钮隐藏", async (t) => {
  const mounted = await mount(t, { pluginNavigation: {} })
  assert.equal(attrCount(cardOf(mounted.tree, "guide"), "data-dsh-leader-guide", "open"), 0)
  assert.match(textOf(cardOf(mounted.tree, "guide")), /Subagent Settings/)
})

test("引导卡：内部导航可用时一步直达子智能体详情（item/subagent + installed + plugins 面板）", async (t) => {
  const calls = []
  const navigation = {
    entries: (name) => (name === "main"
      ? [{ options: { key: "plugins" }, store: { create: () => ({
        actions: {
          setTab: (tab) => { calls.push(["setTab", tab]) },
          setView: (view) => { calls.push(["setView", view]) },
        },
      }) } }]
      : []),
    layout: { selectPanel: (id) => { calls.push(["selectPanel", id]) } },
  }
  let fallback = 0
  const mounted = await mount(t, {
    pluginNavigation: { openList: () => { fallback += 1 } },
    navigation,
  })
  const button = oneAttr(cardOf(mounted.tree, "guide"), "data-dsh-leader-guide", "open")
  await button.props.onClick()
  assert.deepEqual(calls, [
    ["setTab", "installed"],
    ["setView", { kind: "item", id: "subagent" }],
    ["selectPanel", "plugins"],
  ], "direct jump calls every navigation step")
  assert.equal(fallback, 0, "no fallback when the direct path succeeds")
})

test("引导卡：内部导航任一环节缺失时静默回退 openList，不抛错", async (t) => {
  const cases = [
    { name: "no slots entry", entries: () => [] },
    { name: "entry without store", entries: () => [{ options: { key: "plugins" } }] },
    { name: "store without create", entries: () => [{ options: { key: "plugins" }, store: {} }] },
    { name: "actions missing", entries: () => [{ options: { key: "plugins" }, store: { create: () => ({}) } }] },
    { name: "setView throws", entries: () => [{ options: { key: "plugins" }, store: { create: () => ({
      actions: { setTab() {}, setView() { throw new Error("boom") } },
    }) } }] },
    { name: "layout missing", entries: () => [{ options: { key: "plugins" }, store: { create: () => ({
      actions: { setTab() {}, setView() {} },
    }) } }], noLayout: true },
  ]
  for (const item of cases) {
    let calls = 0
    const navigation = {
      entries: item.entries,
      layout: item.noLayout ? undefined : { selectPanel: () => {} },
    }
    const mounted = await mount(t, {
      pluginNavigation: { openList: () => { calls += 1 } },
      navigation,
    })
    const button = oneAttr(cardOf(mounted.tree, "guide"), "data-dsh-leader-guide", "open")
    await button.props.onClick()
    assert.equal(calls, 1, item.name + ": openList called exactly once")
  }
})

test("引导卡：pluginNavigation 完全不可用时，即便内部导航可用按钮仍隐藏", async (t) => {
  const actions = { setTab: () => {}, setView: () => {} }
  const navigation = {
    entries: (name) => (name === "main"
      ? [{ options: { key: "plugins" }, store: { create: () => ({ actions }) } }]
      : []),
    layout: { selectPanel: () => {} },
  }
  const mounted = await mount(t, { navigation })
  assert.equal(attrCount(cardOf(mounted.tree, "guide"), "data-dsh-leader-guide", "open"), 0)
})

/* —— 卡 2：治理强度 —— */

test("卡2：当前 Standard 档被选中，四键徽标来自 /state", async (t) => {
  const mounted = await mount(t)
  const card = cardOf(mounted.tree, "governance")
  assert.match(textOf(card), /One knob, four gate keys/)
  assert.equal(findAll(card, (node) => node.props && node.props["data-dsh-leader-gate"]).length, 4)
  assert.equal(gateOf(card, "routeGate").props.children.length >= 1, true)
  assert.equal(tagTextOf(gateOf(card, "routeGate")), "audit")
  assert.equal(tagTextOf(gateOf(card, "routeModelCheck")), "audit")
  assert.equal(tagTextOf(gateOf(card, "selfExecCheck")), "enforce")
  assert.equal(tagTextOf(gateOf(card, "selfExecReadRun")), "enforce")
  assert.equal(radioOf(tierLabelOf(card, "standard")).props.checked, true)
  assert.equal(radioOf(tierLabelOf(card, "loose")).props.checked, false)
  assert.equal(radioOf(tierLabelOf(card, "strict")).props.checked, false)
  assert.match(textOf(oneAttr(card, "data-dsh-leader-tier-desc", "current")), /Factory defaults/)
  assert.match(textOf(card), /config\.json/, "the fine-grained note is present")
})

test("卡2：Loose → 一次 PATCH 四个 audit 键", async (t) => {
  const mounted = await mount(t)
  let tree = await mounted.render()
  mounted.server.enqueueConfig({
    ok: true,
    config: {
      routeGate: "audit",
      routeModelCheck: "audit",
      selfExecCheck: "audit",
      selfExecReadRun: "audit",
    },
    errors: [],
  })
  await radioOf(tierLabelOf(cardOf(tree, "governance"), "loose")).props.onChange()
  await flush()
  tree = await mounted.render()

  assert.equal(mounted.server.configCalls().length, 1, "one write for the whole tier")
  const body = JSON.parse(mounted.server.configCalls()[0].init.body)
  assert.deepEqual(body, {
    routeGate: "audit",
    routeModelCheck: "audit",
    selfExecCheck: "audit",
    selfExecReadRun: "audit",
  })
  const card = cardOf(tree, "governance")
  for (const key of ["routeGate", "routeModelCheck", "selfExecCheck", "selfExecReadRun"]) {
    assert.equal(tagTextOf(gateOf(card, key)), "audit", key + " follows the tier")
  }
  assert.equal(radioOf(tierLabelOf(card, "loose")).props.checked, true)
})

test("卡2：Strict → 一次 PATCH 四个 enforce 键", async (t) => {
  const mounted = await mount(t)
  let tree = await mounted.render()
  mounted.server.enqueueConfig({ ok: true, config: {}, errors: [] })
  await radioOf(tierLabelOf(cardOf(tree, "governance"), "strict")).props.onChange()
  await flush()
  tree = await mounted.render()

  const body = JSON.parse(mounted.server.configCalls()[0].init.body)
  assert.deepEqual(body, {
    routeGate: "enforce",
    routeModelCheck: "enforce",
    selfExecCheck: "enforce",
    selfExecReadRun: "enforce",
  })
  const card = cardOf(tree, "governance")
  for (const key of ["routeGate", "routeModelCheck", "selfExecCheck", "selfExecReadRun"]) {
    assert.equal(tagTextOf(gateOf(card, key)), "enforce", key + " follows the tier")
  }
  assert.equal(radioOf(tierLabelOf(card, "strict")).props.checked, true)
})

test("卡2：Standard → POST /config/reset 四键（删除 override 回默认）", async (t) => {
  const mounted = await mount(t, {
    state: Object.assign({}, STATE, {
      routeGate: "enforce",
      routeModelCheck: "enforce",
    }),
  })
  let tree = await mounted.render()
  assert.equal(radioOf(tierLabelOf(cardOf(tree, "governance"), "strict")).props.checked, true, "all-enforce state starts as Strict")

  mounted.server.enqueueReset({ ok: true, config: {}, errors: [] })
  await radioOf(tierLabelOf(cardOf(tree, "governance"), "standard")).props.onChange()
  await flush()
  tree = await mounted.render()

  assert.equal(mounted.server.configCalls().length, 0, "Standard never writes values back")
  assert.equal(mounted.server.resetCalls().length, 1)
  const call = mounted.server.resetCalls()[0]
  assert.equal(call.url, "/dsh-leader/api/config/reset")
  assert.equal(call.init.method, "POST")
  assert.equal(call.init.headers["content-type"], "application/json")
  assert.deepEqual(JSON.parse(call.init.body), {
    keys: ["routeGate", "routeModelCheck", "selfExecCheck", "selfExecReadRun"],
  })

  const card = cardOf(tree, "governance")
  assert.equal(tagTextOf(gateOf(card, "routeGate")), "audit", "factory values apply optimistically")
  assert.equal(tagTextOf(gateOf(card, "selfExecCheck")), "enforce")
  assert.equal(radioOf(tierLabelOf(card, "standard")).props.checked, true)
})

test("卡2：四键不是任何预设 → 不选中，并提示自定义组合", async (t) => {
  const mounted = await mount(t, {
    state: Object.assign({}, STATE, { routeGate: "off", selfExecCheck: "audit" }),
  })
  const card = cardOf(mounted.tree, "governance")
  for (const tier of ["loose", "standard", "strict"]) {
    assert.equal(radioOf(tierLabelOf(card, tier)).props.checked, false, tier + " is not checked")
  }
  assert.match(textOf(oneAttr(card, "data-dsh-leader-tier-desc", "current")), /Custom mix/)
})

/* —— 卡 3：归档 —— */

test("卡3：开关开、窗口可用，说明带当前分钟数", async (t) => {
  const mounted = await mount(t)
  const card = cardOf(mounted.tree, "archive")
  assert.equal(findAll(titleRowOf(card, "archive"), (node) => node.props && node.props["data-dsh-leader-archive"] === "switch").length, 1, "archive switch sits in the title row")
  assert.equal(attrCount(card, "data-dsh-leader-row", "archive"), 0, "no separate control row in the body")
  const desc = oneAttr(card, "data-dsh-leader-archive-desc", "desc")
  assert.match(textOf(desc), /Keeps completed subagents for 15 min/)
  const toggle = switchInputOf(card)
  assert.equal(toggle.type, "input")
  assert.equal(toggle.props.checked, true)
  assert.equal(toggle.props.disabled, false)
  const input = windowInputOf(card)
  assert.equal(input.props.type, "number")
  assert.equal(input.props.min, 1)
  assert.equal(input.props.max, 120)
  assert.equal(input.props.value, "15")
  assert.equal(input.props.disabled, false)
  assert.equal(tagTextOf(card), "On")
  assert.equal(attrCount(card, "data-dsh-leader-archive-hint", "off"), 0)
})

test("卡3：关闭开关 → PATCH archiveOnComplete，窗口置灰并给提示", async (t) => {
  const mounted = await mount(t)
  let tree = await mounted.render()
  mounted.server.enqueueConfig({ ok: true, config: { archiveOnComplete: false }, errors: [] })
  await switchInputOf(cardOf(tree, "archive")).props.onChange()
  await flush()
  tree = await mounted.render()

  const calls = mounted.server.configCalls()
  assert.equal(calls.length, 1)
  assert.deepEqual(JSON.parse(calls[0].init.body), { archiveOnComplete: false })
  const card = cardOf(tree, "archive")
  assert.equal(switchInputOf(card).props.checked, false)
  assert.equal(windowInputOf(card).props.disabled, true, "the window dims while archive is off")
  assert.equal(oneAttr(card, "data-dsh-leader-row", "reuse").props["data-dsh-leader-reuse-disabled"], "true")
  assert.equal(oneAttr(card, "data-dsh-leader-row", "reuse").props.style.opacity, 0.5)
  assert.equal(tagTextOf(card), "Off")
  assert.match(textOf(oneAttr(card, "data-dsh-leader-archive-hint", "off")), /Turn Archive on complete back on/)

  mounted.server.enqueueConfig({ ok: true, config: { archiveOnComplete: true }, errors: [] })
  await switchInputOf(card).props.onChange()
  await flush()
  tree = await mounted.render()
  const again = cardOf(tree, "archive")
  assert.equal(switchInputOf(again).props.checked, true)
  assert.equal(windowInputOf(again).props.disabled, false)
})

test("卡3：窗口输入只写 reuseWindowMinutes，说明随数值更新，1–120 夹取", async (t) => {
  const mounted = await mount(t)
  let tree = await mounted.render()

  let input = windowInputOf(cardOf(tree, "archive"))
  input.props.onChange({ target: { value: "30" } })
  tree = await mounted.render()
  assert.equal(mounted.server.configCalls().length, 0, "typing does not write")
  assert.match(textOf(oneAttr(cardOf(tree, "archive"), "data-dsh-leader-archive-desc", "desc")), /30 min/, "copy follows the draft")
  assert.equal(windowInputOf(cardOf(tree, "archive")).props.value, "30")

  mounted.server.enqueueConfig({ ok: true, config: { reuseWindowMinutes: 30 }, errors: [] })
  windowInputOf(cardOf(tree, "archive")).props.onBlur()
  await flush()
  tree = await mounted.render()
  assert.deepEqual(JSON.parse(mounted.server.configCalls()[0].init.body), { reuseWindowMinutes: 30 })
  assert.match(textOf(oneAttr(cardOf(tree, "archive"), "data-dsh-leader-archive-desc", "desc")), /30 min/)

  windowInputOf(cardOf(tree, "archive")).props.onChange({ target: { value: "999" } })
  tree = await mounted.render()
  mounted.server.enqueueConfig({ ok: true, config: { reuseWindowMinutes: 120 }, errors: [] })
  windowInputOf(cardOf(tree, "archive")).props.onBlur()
  await flush()
  tree = await mounted.render()
  assert.deepEqual(JSON.parse(mounted.server.configCalls()[1].init.body), { reuseWindowMinutes: 120 }, "clamped to 120")
  assert.equal(windowInputOf(cardOf(tree, "archive")).props.value, "120")

  windowInputOf(cardOf(tree, "archive")).props.onChange({ target: { value: "abc" } })
  tree = await mounted.render()
  windowInputOf(cardOf(tree, "archive")).props.onBlur()
  await flush()
  tree = await mounted.render()
  assert.equal(mounted.server.configCalls().length, 2, "an invalid draft writes nothing")
  assert.equal(windowInputOf(cardOf(tree, "archive")).props.value, "120", "the draft reverts to the saved value")
})

test("卡3：回车提交窗口，两个键各写各的", async (t) => {
  const mounted = await mount(t)
  let tree = await mounted.render()
  const input = windowInputOf(cardOf(tree, "archive"))
  input.props.onChange({ target: { value: "45" } })
  tree = await mounted.render()
  mounted.server.enqueueConfig({ ok: true, config: { reuseWindowMinutes: 45 }, errors: [] })
  let prevented = false
  windowInputOf(cardOf(tree, "archive")).props.onKeyDown({ key: "Enter", preventDefault: () => { prevented = true } })
  await flush()
  tree = await mounted.render()
  assert.equal(prevented, true)
  assert.deepEqual(JSON.parse(mounted.server.configCalls()[0].init.body), { reuseWindowMinutes: 45 })

  mounted.server.enqueueConfig({ ok: true, config: { archiveOnComplete: false }, errors: [] })
  await switchInputOf(cardOf(tree, "archive")).props.onChange()
  await flush()
  const bodies = mounted.server.configCalls().map((call) => JSON.parse(call.init.body))
  assert.deepEqual(bodies, [{ reuseWindowMinutes: 45 }, { archiveOnComplete: false }], "each control writes its own key")
})

/* —— 卡 4：并发 —— */

test("默认态：showInputToggle 出厂默认与 UI 开关均为开", async (t) => {
  assert.equal(DEFAULT_CONFIG.showInputToggle, true, "factory default is visible")
  const mounted = await mount(t)
  const card = cardOf(mounted.tree, "ui")
  assert.equal(uiSwitchOf(card).props.checked, true)
  assert.equal(uiSwitchOf(card).props.disabled, false)
})

test("卡4：显示输入栏开关默认开，关闭只写 showInputToggle 一个键", async (t) => {
  const mounted = await mount(t)
  let tree = await mounted.render()
  const card = cardOf(tree, "ui")
  assert.match(textOf(card), /Only controls whether the robot button in the input bar is shown/)
  assert.match(textOf(card), /clicking that button still toggles the plugin/)
  assert.equal(uiSwitchOf(card).props.checked, true)
  assert.equal(findAll(titleRowOf(card, "ui"), (node) => node.props && node.props["data-dsh-leader-ui"] === "switch").length, 1, "ui switch sits in the title row")
  assert.equal(attrCount(card, "data-dsh-leader-row", "ui"), 0, "no separate control row in the body")
  assert.equal(attrCount(card, "data-dsh-leader-rule", "ui"), 0, "no decorative divider under the ui switch")
  assert.equal(statusTagOf(card), undefined, "no decorative tag bar after the switch")

  mounted.server.enqueueConfig({ ok: true, config: { showInputToggle: false }, errors: [] })
  await uiSwitchOf(card).props.onChange()
  await flush()
  tree = await mounted.render()

  const calls = mounted.server.configCalls()
  assert.equal(calls.length, 1)
  assert.deepEqual(JSON.parse(calls[0].init.body), { showInputToggle: false })
  assert.equal(mounted.server.postSessionCalls().length, 0, "visibility setting never writes /session")
  const again = cardOf(tree, "ui")
  assert.equal(uiSwitchOf(again).props.checked, false)
  assert.equal(statusTagOf(again), undefined, "still no tag bar after the write")
})

/* —— 写失败、刷新、样式、双语 —— */

test("治理写失败：只出错误行，徽标不回退", async (t) => {
  const mounted = await mount(t)
  let tree = await mounted.render()
  mounted.server.enqueueConfig(new Error("nope"))
  await radioOf(tierLabelOf(cardOf(tree, "governance"), "loose")).props.onChange()
  await flush()
  tree = await mounted.render()
  const card = cardOf(tree, "governance")
  assert.equal(oneAttr(tree, "data-dsh-leader-save-error", "governance").props.role, "alert")
  assert.equal(tagTextOf(gateOf(card, "routeGate")), "audit", "state is unchanged after a failed write")
  assert.equal(radioOf(tierLabelOf(card, "standard")).props.checked, true)
})

test("刷新入口已移除：挂载只读 /state 一次，无 /models 请求、无手动刷新", async (t) => {
  const mounted = await mount(t)
  assert.equal(mounted.server.stateCalls().length, 1, "mount reads /state once")
  assert.equal(mounted.server.modelCalls().length, 0, "no /models request after removing the model card")
  assert.equal(attrCount(mounted.tree, "data-dsh-leader-refresh", "refresh"), 0)
  assert.equal(mounted.server.configCalls().length, 0, "mount never writes")
  assert.equal(tagTextOf(gateOf(cardOf(mounted.tree, "governance"), "routeGate")), "audit")
})

test("样式：注入一份 scoped sheet，只用 [data-dsh-leader-settings]，无 :root", async (t) => {
  const mounted = await mount(t)
  assert.equal(mounted.injected.length, 1)
  const style = mounted.injected[0]
  assert.equal(style.id, "dsh-leader-styles")
  assert.match(style.textContent, /\[data-dsh-leader-settings\]/)
  assert.match(style.textContent, /:hover/)
  assert.match(style.textContent, /:focus-visible/)
  assert.match(style.textContent, /\[data-dsh-leader-archive="switch"\]:focus-within \[data-dsh-leader-switch-track="track"\] \{ outline: 2px solid var\(--dsw-focus-ring-color, var\(--dsw-alias-state-business-primary\)\); outline-offset: 2px; \}/, "switch focus uses the host focus-ring token")
  assert.match(style.textContent, /@media/)
  assert.doesNotMatch(style.textContent, /:root/)
})

test("无定时器：页面不轮询", async (t) => {
  const timers = spyTimers(t)
  await mount(t)
  assert.deepEqual(timers.scheduled(), [])
})

test("中文 locale：引导卡、门禁、归档、输入栏显示卡全部中文", async (t) => {
  const mounted = await mount(t, { locale: "zh-CN" })
  const tree = mounted.tree
  const guide = cardOf(tree, "guide")
  const gov = cardOf(tree, "governance")
  const archive = cardOf(tree, "archive")
  const ui = cardOf(tree, "ui")

  assert.match(textOf(guide), /子智能体设置/)
  assert.match(textOf(oneAttr(guide, "data-dsh-leader-guide", "desc")), /子代理递归深度、并行数量、子代理模型都在 DSH 官方「子智能体」页设置；设置一次，全工作区生效。/)
  assert.match(textOf(oneAttr(guide, "data-dsh-leader-guide", "risk")), /用本插件并行派活可以更快完成任务，但也会更快消耗 token 或套餐额度/)
  assert.match(textOf(gov), /门禁强度/)
  assert.deepEqual(["loose", "standard", "strict"].map((tier) => textOf(tierLabelOf(gov, tier))), ["宽松", "标准", "严格"])
  assert.match(textOf(gov), /映射的门禁键/)
  assert.match(textOf(archive), /子代理归档/)
  assert.match(textOf(oneAttr(archive, "data-dsh-leader-archive-desc", "desc")), /保留 15 分钟/)
  assert.equal(tagTextOf(archive), "开")
  assert.match(textOf(ui), /输入栏开关显示/)
  assert.match(textOf(oneAttr(ui, "data-dsh-leader-ui", "desc")), /只控制输入栏机器人按钮是否显示，不影响插件启停/)
  assert.equal(uiSwitchOf(ui).props.checked, true)
  assert.doesNotMatch(textOf(tree), /Subagent Settings|Governance Strength|Gate Strictness|Subagent Archive|Input-bar Toggle Visibility/)
})

test("状态卡信息区已整块移除，门禁强度卡仍展示四键映射", async (t) => {
  const mounted = await mount(t)
  assert.equal(attrCount(mounted.tree, "data-dsh-leader-groups", "grid"), 0)
  assert.doesNotMatch(textOf(mounted.tree), /Contract injection|合同注入|Self-execution gate|自我执行门禁|Runtime|运行/)
  const gov = cardOf(mounted.tree, "governance")
  assert.equal(findAll(gov, (node) => node.props && node.props["data-dsh-leader-gate"]).length, 4)
})

test("归档开关：尺寸/配色对齐 DSH 原生 Switch，开态靠旋钮位移区分", async (t) => {
  const mounted = await mount(t)
  let card = cardOf(mounted.tree, "archive")
  const trackOf = (c) => oneAttr(c, "data-dsh-leader-switch-track", "track")
  const knobOf = (c) => findAll(oneAttr(c, "data-dsh-leader-archive", "switch"), (node) => (
    node.type === "span" && node.props.style && node.props.style.width === 16
  ))[0]
  const wrapper = oneAttr(card, "data-dsh-leader-archive", "switch")
  const onTrack = trackOf(card)
  const onKnob = knobOf(card)
  const tag = statusTagOf(card)
  const neutralBorder = "var(--dsw-alias-border-l2, rgba(127,127,127,0.35))"
  const neutralLayer = "var(--dsw-alias-bg-layer-1, rgba(127,127,127,0.12))"
  const neutralText = "var(--dsw-alias-label-primary, inherit)"
  const offTrackBg = "var(--dsw-alias-border-l3, rgba(127,127,127,0.16))"
  const onTrackBg = "var(--dsw-alias-brand-primary, #0F1115)"
  const offKnobBg = "var(--dsw-alias-switch-thumb, #ADB2B8)"
  const onKnobBg = "var(--dsw-alias-label-primary-foreground, #FFFFFF)"

  assert.equal(wrapper.props.style.width, 36, "native switch width 36")
  assert.equal(wrapper.props.style.height, 20, "native switch height 20")
  assert.equal(wrapper.props.style.padding, 2, "native switch padding 2")
  assert.equal(onTrack.props.style.background, onTrackBg, "on track uses brand-primary token")
  assert.equal(onTrack.props.style.border, 0, "track has no border")
  assert.equal(onKnob.props.style.width, 16, "native thumb width 16")
  assert.equal(onKnob.props.style.height, 16, "native thumb height 16")
  assert.equal(onKnob.props.style.borderRadius, "50%", "native thumb is a circle")
  assert.equal(onKnob.props.style.background, onKnobBg, "on thumb uses label-primary-foreground token")
  assert.equal(onKnob.props.style.border, 0, "thumb has no border")
  assert.equal(onKnob.props.style.transform, "translateX(16px)", "on state distinguished by knob position")
  assert.notEqual(onTrack.props.style.background, offTrackBg, "on track differs from off track")
  assert.notEqual(onKnob.props.style.background, offKnobBg, "on thumb differs from off thumb")
  assert.equal(tag.props.style.color, neutralText, "on-tag text neutral, no green")
  assert.equal(tag.props.style.background, neutralLayer, "on-tag background neutral, no green")
  assert.equal(tag.props.style.border, "1px solid " + neutralBorder)
  for (const value of Object.values(onTrack.props.style).concat(Object.values(onKnob.props.style), Object.values(tag.props.style))) {
    assert.doesNotMatch(String(value), /success|2EA043|46,160,67|green/i, "no green token in on-state")
  }

  mounted.server.enqueueConfig({ ok: true, config: { archiveOnComplete: false }, errors: [] })
  await switchInputOf(card).props.onChange()
  await flush()
  card = cardOf(await mounted.render(), "archive")
  assert.equal(trackOf(card).props.style.background, offTrackBg, "off track uses border-l3 token")
  assert.equal(knobOf(card).props.style.background, offKnobBg, "off thumb uses switch-thumb token")
  assert.equal(knobOf(card).props.style.transform, undefined, "off thumb stays at origin")
})
/* —— 输入栏一键启停（conversation.input.left） —— */

async function mountInput(t, options = {}) {
  const server = serveApi(t, options)
  const client = setupClient(t, { locale: options.locale, agentTeams: options.agentTeams, windowExtra: options.windowExtra })
  const props = "sessionId" in options ? { sessionId: options.sessionId } : {}
  const render = (override) => client.runtime.render(client.slots["conversation.input.left"], override || props)
  return { server, client, render, tree: await render() }
}
const toggleOf = (tree) => oneAttr(tree, "data-dsh-leader-input", "orchestration")

test("输入栏开关：注册在 conversation.input.left，id/order 正确且带机器人图标", async (t) => {
  const mounted = await mountInput(t, { sessionId: "s-1", session: { enabled: false, overridden: false } })
  assert.ok(mounted.client.slots["conversation.input.left"], "composer slot is registered")
  assert.equal(mounted.client.metas["conversation.input.left"].id, "dsh-leader-toggle")
  assert.equal(mounted.client.metas["conversation.input.left"].order, 10, "first occupant after the permission slot")
  assert.equal(mounted.client.metas["plugins.detail.section"].id, "dsh-leader", "detail page registration untouched")
  const button = toggleOf(mounted.tree)
  assert.equal(button.type, "button")
  assert.equal(findAll(button, (node) => node.type === "svg").length, 1, "one inline robot icon")
  assert.equal(button.props["aria-pressed"], "false")
})

test("输入栏开关：开态淡蓝圆角底无边框线，关态纯灰图标无背景", async (t) => {
  const mounted = await mountInput(t, { sessionId: "s-on", session: { enabled: true, overridden: true } })
  const onButton = toggleOf(mounted.tree)
  mounted.server.enqueueSession({ enabled: false, overridden: false })
  const offButton = toggleOf(await mounted.render({ sessionId: "s-off" }))
  assert.equal(onButton.props["data-dsh-leader-toggle-state"], "on")
  assert.equal(offButton.props["data-dsh-leader-toggle-state"], "off")
  assert.equal(onButton.props.style.color, "#2F62F0", "on icon uses the theme accent")
  assert.equal(offButton.props.style.color, "var(--dsw-alias-label-tertiary, rgba(127,127,127,0.8))", "off icon is grey")
  assert.equal(onButton.props.style.border, "none", "no border line on the on state")
  assert.equal(onButton.props.style.background, "var(--dsw-alias-bg-accent-subtle, rgba(47,98,240,0.12))", "on state uses a subtle theme-blue wash")
  assert.equal(onButton.props.style.borderRadius, 7, "the wash is rounded")
  assert.equal(offButton.props.style.border, "none", "no border on the off state")
  assert.equal(offButton.props.style.background, "none", "off state stays a bare grey icon")
  assert.notEqual(onButton.props.style.background, offButton.props.style.background)
  const onIcon = oneAttr(onButton, "data-dsh-leader-toggle-icon", "robot")
  const offIcon = oneAttr(offButton, "data-dsh-leader-toggle-icon", "robot")
  assert.equal(onIcon.type, "svg")
  assert.equal(offIcon.type, "svg")
  assert.equal(findAll(onIcon, (node) => node.props && node.props.stroke === "currentColor").length >= 2, true, "icon inherits the button color")
  assert.equal(onIcon.children.length, offIcon.children.length, "same robot icon in both states")
  for (const value of Object.values(onButton.props.style)) {
    assert.doesNotMatch(String(value), /success|2EA043|46,160,67|green/i, "on state never uses green")
  }
})

test("输入栏开关：点击 POST /session 并即时切换状态", async (t) => {
  const mounted = await mountInput(t, { sessionId: "s-click", session: { enabled: false, overridden: false } })
  await toggleOf(mounted.tree).props.onClick()
  await flush()
  const tree = await mounted.render()
  const posts = mounted.server.postSessionCalls()
  assert.equal(posts.length, 1, "one write per click")
  assert.equal(posts[0].url, "/dsh-leader/api/session")
  assert.equal(posts[0].init.method, "POST")
  assert.deepEqual(JSON.parse(posts[0].init.body), { sessionId: "s-click", enabled: true })
  assert.equal(mounted.server.configCalls().length, 0, "input button never writes visibility config")
  assert.equal(toggleOf(tree).props["data-dsh-leader-toggle-state"], "on")
  assert.equal(toggleOf(tree).props.title, "Leader ON")
})

test("输入栏开关：showInputToggle=false 时按钮不渲染，且不碰会话启停", async (t) => {
  const mounted = await mountInput(t, {
    sessionId: "s-hidden",
    state: Object.assign({}, STATE, { showInputToggle: false }),
    session: { enabled: true, overridden: false },
  })
  assert.equal(mounted.tree, null, "the input-bar button is not rendered")
  assert.equal(attrCount(mounted.tree, "data-dsh-leader-input", "orchestration"), 0)
  assert.equal(mounted.server.stateCalls().length, 1, "visibility is read from /state")
  assert.equal(mounted.server.sessionCalls().length, 1, "session state is still read normally")
  assert.equal(mounted.server.postSessionCalls().length, 0)
  assert.equal(mounted.server.configCalls().length, 0, "hiding the button writes nothing")
})

test("输入栏开关：showInputToggle=true 时照常渲染，点击仍走 POST /session", async (t) => {
  const mounted = await mountInput(t, {
    sessionId: "s-visible",
    state: Object.assign({}, STATE, { showInputToggle: true }),
    session: { enabled: false, overridden: false },
  })
  const button = toggleOf(mounted.tree)
  assert.equal(button.type, "button")
  await button.props.onClick()
  await flush()
  const tree = await mounted.render()
  const posts = mounted.server.postSessionCalls()
  assert.equal(posts.length, 1)
  assert.equal(posts[0].url, "/dsh-leader/api/session")
  assert.deepEqual(JSON.parse(posts[0].init.body), { sessionId: "s-visible", enabled: true })
  assert.equal(mounted.server.configCalls().length, 0, "the button never writes visibility config")
  assert.equal(toggleOf(tree).props.title, "Leader ON")
})

test("输入栏开关：机器人图标放大到 18×18，viewBox 仍为 0 0 16 16", async (t) => {
  const mounted = await mountInput(t, { sessionId: "s-icon", session: { enabled: true, overridden: false } })
  const button = toggleOf(mounted.tree)
  const icon = oneAttr(button, "data-dsh-leader-toggle-icon", "robot")
  assert.ok(icon.props.width >= 18, "icon width >= 18")
  assert.ok(icon.props.height >= 18, "icon height >= 18")
  assert.equal(icon.props.viewBox, "0 0 16 16")
  assert.equal(button.props.style.width, 28, "button grew to fit the icon")
  assert.equal(button.props.style.height, 28)
})

test("输入栏开关：中文 hover 提示随开关切换", async (t) => {
  const mounted = await mountInput(t, { locale: "zh-CN", sessionId: "s-zh-on", session: { enabled: true, overridden: false } })
  assert.equal(toggleOf(mounted.tree).props.title, "Leader ON")
  assert.equal(toggleOf(mounted.tree).props["aria-label"], "Leader ON")
  mounted.server.enqueueSession({ enabled: false, overridden: true })
  const tree = await mounted.render({ sessionId: "s-zh-off" })
  assert.equal(toggleOf(tree).props.title, "Leader OFF")
  assert.equal(toggleOf(tree).props["aria-label"], "Leader OFF")
})

test("输入栏开关：英文 hover 提示随开关切换", async (t) => {
  const mounted = await mountInput(t, { sessionId: "s-en-on", session: { enabled: true, overridden: false } })
  assert.equal(toggleOf(mounted.tree).props.title, "Leader ON")
  mounted.server.enqueueSession({ enabled: false, overridden: true })
  const tree = await mounted.render({ sessionId: "s-en-off" })
  assert.equal(toggleOf(tree).props.title, "Leader OFF")
})

test("输入栏开关：没有 sessionId 不渲染也不发请求", async (t) => {
  const mounted = await mountInput(t, {})
  assert.equal(mounted.tree, null)
  assert.equal(mounted.server.sessionCalls().length, 0)
})

test("输入栏开关：读取失败时隐藏按钮，不抛错也不污染设置页", async (t) => {
  const mounted = await mountInput(t, { sessionId: "s-read", session: new Error("nope") })
  assert.equal(mounted.tree, null, "hidden on a failed read")
  assert.equal(mounted.server.sessionCalls().length, 1)
})

test("输入栏开关：写入失败回滚到原状态，不抛错", async (t) => {
  const mounted = await mountInput(t, {
    sessionId: "s-write",
    session: { enabled: true, overridden: false },
    sessionPost: new Error("boom"),
  })
  await toggleOf(mounted.tree).props.onClick()
  await flush()
  const tree = await mounted.render()
  assert.equal(toggleOf(tree).props["data-dsh-leader-toggle-state"], "on", "failed write restores the previous state")
})

test("输入栏开关：客户端声明注入 remote，但不硬依赖 remote.agentTeams", async (t) => {
  const mounted = await mountInput(t, { sessionId: "s-inject", session: { enabled: false, overridden: false } })
  assert.ok(mounted.client.inject.includes("remote"), "remote is part of the client inject declaration")
  assert.equal(mounted.client.inject.includes("remote.agentTeams"), false,
    "the optional team namespace is not hard-injected — a missing service must not stop apply()")
})

test("输入栏开关：开启插件时一并打开官方智能体团队协作开关", async (t) => {
  const calls = []
  const agentTeams = {
    setEnabled: async (sessionId, enabled) => {
      calls.push([sessionId, enabled])
      return { ok: true, value: undefined }
    },
  }
  const mounted = await mountInput(t, {
    sessionId: "s-team-on", session: { enabled: false, overridden: false }, agentTeams,
  })
  await toggleOf(mounted.tree).props.onClick()
  await flush()
  assert.deepEqual(calls, [["s-team-on", false], ["s-team-on", true]],
    "load mirrors the plugin's OFF state, then the click mirrors ON")
  assert.equal(mounted.server.postSessionCalls().length, 1, "our /session write still happens")
  assert.equal(toggleOf(await mounted.render()).props["data-dsh-leader-toggle-state"], "on")
})

test("输入栏开关：官方开关失败只降级，插件保持 ON 且记录日志", async (t) => {
  const previousInfo = console.info
  const logs = []
  console.info = (message) => { logs.push(String(message)) }
  t.after(() => { console.info = previousInfo })
  const cases = [
    { name: "not-ok", setEnabled: async () => ({ ok: false, error: { message: "root only" } }) },
    { name: "rejected", setEnabled: async () => { throw new Error("offline") } },
  ]
  for (const item of cases) {
    const mounted = await mountInput(t, {
      sessionId: "s-team-" + item.name,
      session: { enabled: false, overridden: false },
      agentTeams: { setEnabled: item.setEnabled },
    })
    await toggleOf(mounted.tree).props.onClick()
    await flush()
    assert.equal(toggleOf(await mounted.render()).props["data-dsh-leader-toggle-state"], "on", item.name + ": our plugin stays on")
    assert.equal(mounted.server.postSessionCalls().length, 1, item.name + ": /session write completed")
  }
  assert.equal(logs.length, 4, "each official failure is logged once at load and once at click")
  assert.ok(logs[0].includes("root only"))
  assert.ok(logs[1].includes("root only"))
  assert.ok(logs[2].includes("offline"))
  assert.ok(logs[3].includes("offline"))
})

test("输入栏开关：关闭插件时同步关闭官方开关", async (t) => {
  const calls = []
  const agentTeams = {
    setEnabled: async (sessionId, enabled) => { calls.push([sessionId, enabled]); return { ok: true } },
  }
  const mounted = await mountInput(t, {
    sessionId: "s-team-off", session: { enabled: true, overridden: false }, agentTeams,
  })
  await toggleOf(mounted.tree).props.onClick()
  await flush()
  assert.deepEqual(calls, [["s-team-off", true], ["s-team-off", false]],
    "load mirrors the plugin's ON state, then the click mirrors OFF")
  assert.equal(mounted.server.postSessionCalls().length, 1, "our /session write still happens")
  assert.equal(toggleOf(await mounted.render()).props["data-dsh-leader-toggle-state"], "off")
})

test("输入栏开关：关闭官方开关失败也不阻断插件关闭", async (t) => {
  const previousInfo = console.info
  const logs = []
  console.info = (message) => { logs.push(String(message)) }
  t.after(() => { console.info = previousInfo })
  const cases = [
    { name: "not-ok", setEnabled: async () => ({ ok: false, error: { message: "root only" } }) },
    { name: "rejected", setEnabled: async () => { throw new Error("offline") } },
  ]
  for (const item of cases) {
    const mounted = await mountInput(t, {
      sessionId: "s-team-off-" + item.name,
      session: { enabled: true, overridden: false },
      agentTeams: { setEnabled: item.setEnabled },
    })
    await toggleOf(mounted.tree).props.onClick()
    await flush()
    assert.equal(toggleOf(await mounted.render()).props["data-dsh-leader-toggle-state"], "off", item.name + ": our plugin stays off")
    assert.equal(mounted.server.postSessionCalls().length, 1, item.name + ": /session write completed")
  }
  assert.equal(logs.length, 4, "each official failure is logged once at load and once at click")
  assert.ok(logs[0].includes("root only"))
  assert.ok(logs[1].includes("root only"))
  assert.ok(logs[2].includes("offline"))
  assert.ok(logs[3].includes("offline"))
})

test("输入栏开关：remote.agentTeams 缺失或无 setEnabled 时照常切换，不抛错", async (t) => {
  for (const agentTeams of [undefined, {}]) {
    const mounted = await mountInput(t, {
      sessionId: "s-no-team",
      session: { enabled: false, overridden: false },
      agentTeams,
    })
    await toggleOf(mounted.tree).props.onClick()
    await flush()
    assert.equal(toggleOf(await mounted.render()).props["data-dsh-leader-toggle-state"], "on")
    assert.equal(mounted.server.postSessionCalls().length, 1)
  }
})

test("输入栏开关：初始加载 enabled=true 时把官方开关同步为 ON", async (t) => {
  const calls = []
  const agentTeams = {
    setEnabled: async (sessionId, enabled) => { calls.push([sessionId, enabled]); return { ok: true } },
  }
  const mounted = await mountInput(t, {
    sessionId: "s-load-on", session: { enabled: true, overridden: false }, agentTeams,
  })
  assert.deepEqual(calls, [["s-load-on", true]], "load mirrors plugin ON into the official switch")
  assert.equal(mounted.server.sessionCalls().length, 1, "one /session read at load")
  assert.equal(mounted.server.postSessionCalls().length, 0, "load never writes our /session")
  assert.equal(toggleOf(mounted.tree).props["data-dsh-leader-toggle-state"], "on")
  await mounted.render()
  assert.deepEqual(calls, [["s-load-on", true]], "an unrelated rerender does not re-sync")
})

test("输入栏开关：初始加载 enabled=false 时把官方开关同步为 OFF", async (t) => {
  const calls = []
  const agentTeams = {
    setEnabled: async (sessionId, enabled) => { calls.push([sessionId, enabled]); return { ok: true } },
  }
  const mounted = await mountInput(t, {
    sessionId: "s-load-off", session: { enabled: false, overridden: false }, agentTeams,
  })
  assert.deepEqual(calls, [["s-load-off", false]], "load mirrors plugin OFF into the official switch")
  assert.equal(mounted.server.postSessionCalls().length, 0, "load never writes our /session")
  assert.equal(toggleOf(mounted.tree).props["data-dsh-leader-toggle-state"], "off")
})

test("输入栏开关：初始同步失败只降级，按钮照常渲染", async (t) => {
  const previousInfo = console.info
  const logs = []
  console.info = (message) => { logs.push(String(message)) }
  t.after(() => { console.info = previousInfo })
  const cases = [
    { name: "not-ok", setEnabled: async () => ({ ok: false, error: { message: "root only" } }) },
    { name: "rejected", setEnabled: async () => { throw new Error("offline") } },
  ]
  for (const item of cases) {
    const mounted = await mountInput(t, {
      sessionId: "s-load-" + item.name,
      session: { enabled: true, overridden: false },
      agentTeams: { setEnabled: item.setEnabled },
    })
    assert.equal(toggleOf(mounted.tree).props["data-dsh-leader-toggle-state"], "on", item.name + ": button still renders ON")
    assert.equal(mounted.server.postSessionCalls().length, 0, item.name + ": no /session write at load")
  }
  assert.equal(logs.length, 2, "each failed load mirror is logged once")
  assert.ok(logs[0].includes("root only"))
  assert.ok(logs[1].includes("offline"))
})

test("输入栏开关：初始 enabled 为 null 时不调用官方开关", async (t) => {
  const calls = []
  const agentTeams = {
    setEnabled: async (sessionId, enabled) => { calls.push([sessionId, enabled]); return { ok: true } },
  }
  const mounted = await mountInput(t, {
    sessionId: "s-load-null", session: { enabled: null, overridden: false }, agentTeams,
  })
  assert.deepEqual(calls, [], "null enabled is not authoritative, nothing mirrored")
  assert.equal(mounted.server.sessionCalls().length, 1, "session was still read")
})


test("输入栏开关：官方关掉后下一次 /session 读取让机器人跟 OFF，且不反推官方", async (t) => {
  const calls = []
  const focusHandlers = []
  const windowExtra = {
    addEventListener: (type, fn) => { if (type === "focus") focusHandlers.push(fn) },
    removeEventListener: (type) => { if (type === "focus") focusHandlers.length = 0 },
  }
  const agentTeams = {
    setEnabled: async (sessionId, enabled) => { calls.push([sessionId, enabled]); return { ok: true } },
  }
  const mounted = await mountInput(t, {
    sessionId: "s-official-off",
    session: { enabled: true, overridden: false },
    agentTeams,
    windowExtra,
  })
  assert.equal(toggleOf(mounted.tree).props["data-dsh-leader-toggle-state"], "on")
  assert.deepEqual(calls, [["s-official-off", true]], "load mirrors the plugin ON state once")
  assert.equal(focusHandlers.length, 1, "the refresh hook is registered on focus")

  // 官方开关被关：服务端镜像把它写进 /session，客户端下一次读取必须跟 OFF
  mounted.server.enqueueSession({ enabled: false, overridden: true })
  focusHandlers[0]()
  await flush()
  const tree = await mounted.render()
  assert.equal(toggleOf(tree).props["data-dsh-leader-toggle-state"], "off", "official OFF -> robot icon OFF")
  assert.deepEqual(calls, [["s-official-off", true]], "refresh only reads; it never pushes the official switch")
})

