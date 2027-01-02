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
  archiveOnComplete: true,
  showInputToggle: true,
  reuseWindowMinutes: 15,
  activeCount: 2,
  auditCounts: { entries: 7 },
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
  const makeNode = (tag) => ({
    tagName: String(tag || "").toUpperCase(),
    children: [],
    parentNode: null,
    attrs: {},
    style: { setProperty(key, value) { this[key] = value } },
    setAttribute(key, value) { this.attrs[key] = String(value) },
    getAttribute(key) { return key in this.attrs ? this.attrs[key] : null },
    appendChild(child) { child.parentNode = this; this.children.push(child); return child },
    removeChild(child) {
      const index = this.children.indexOf(child)
      if (index >= 0) this.children.splice(index, 1)
      child.parentNode = null
      return child
    },
  })
  const document = {
    injected: [],
    visibilityState: "visible",
    listeners: new Map(),
    body: makeNode("body"),
    createElement: (tag) => makeNode(tag),
    getElementById: () => null,
    addEventListener: (type, fn) => { document.listeners.set(type, fn) },
    removeEventListener: (type) => { document.listeners.delete(type) },
  }
  document.head = makeNode("head")
  document.head.appendChild = (node) => {
    node.parentNode = document.head
    document.head.children.push(node)
    document.injected.push(node)
    return node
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
  let modelsValue = "models" in options ? options.models : MODELS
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
        const next = "sessionPost" in options ? options.sessionPost : { ok: true, sessionId: body.sessionId, enabled: body.enabled, overridden: true, teamMode: null }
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
    setModels: (value) => { modelsValue = value },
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
  const client = setupClient(t, { locale: options.locale, pluginNavigation: options.pluginNavigation, navigation: options.navigation, windowExtra: options.windowExtra })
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
  assert.match(textOf(oneAttr(guide, "data-dsh-leader-guide", "desc")), /Subagent depth, concurrency and subagent models stay in DSH's official "Subagent" page; pick the default subagent thinking level here/)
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
  assert.match(textOf(button), /Official model settings/)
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

test("引导卡：0.4 的 pluginNavigation.openItem 优先，不再触碰内部插件页 store", async (t) => {
  const calls = []
  const navigation = {
    entries: () => [{ options: { key: "plugins" }, store: { create: () => ({ actions: {
      setTab: (tab) => calls.push(["setTab", tab]),
      setView: (view) => calls.push(["setView", view]),
    } }) } }],
    layout: { selectPanel: (id) => calls.push(["selectPanel", id]) },
  }
  const mounted = await mount(t, {
    pluginNavigation: {
      openItem: (id) => calls.push(["openItem", id]),
      openList: () => calls.push(["openList"]),
    },
    navigation,
  })
  const button = oneAttr(cardOf(mounted.tree, "guide"), "data-dsh-leader-guide", "open")
  assert.equal(button.type, "button")
  await button.props.onClick()
  assert.deepEqual(calls, [["openItem", "subagent"]], "public openItem alone drives the jump")
})

test("引导卡：只有 openItem（旧宿主没有 openList）也能显示并直达子智能体页", async (t) => {
  const calls = []
  const mounted = await mount(t, {
    pluginNavigation: { openItem: (id) => calls.push(["openItem", id]) },
  })
  const button = oneAttr(cardOf(mounted.tree, "guide"), "data-dsh-leader-guide", "open")
  assert.equal(button.type, "button")
  await button.props.onClick()
  assert.deepEqual(calls, [["openItem", "subagent"]])
})

test("引导卡：openItem 抛错时退回内部导航，内部导航也不可用时退回 openList", async (t) => {
  const internalCalls = []
  const openListCalls = []
  const navigation = {
    entries: (name) => (name === "main"
      ? [{ options: { key: "plugins" }, store: { create: () => ({ actions: {
        setTab: (tab) => internalCalls.push(["setTab", tab]),
        setView: (view) => internalCalls.push(["setView", view]),
      } }) } }]
      : []),
    layout: { selectPanel: (id) => internalCalls.push(["selectPanel", id]) },
  }
  const withInternal = await mount(t, {
    pluginNavigation: {
      openItem: () => { throw new Error("stale navigation") },
      openList: () => { throw new Error("must not be called when internal navigation succeeds") },
    },
    navigation,
  })
  await oneAttr(cardOf(withInternal.tree, "guide"), "data-dsh-leader-guide", "open").props.onClick()
  assert.deepEqual(internalCalls, [
    ["setTab", "installed"],
    ["setView", { kind: "item", id: "subagent" }],
    ["selectPanel", "plugins"],
  ])

  const withoutInternal = await mount(t, {
    pluginNavigation: {
      openItem: () => { throw new Error("stale navigation") },
      openList: () => { openListCalls.push(["openList"]) },
    },
  })
  await oneAttr(cardOf(withoutInternal.tree, "guide"), "data-dsh-leader-guide", "open").props.onClick()
  assert.deepEqual(openListCalls, [["openList"]], "last resort is still the public plugins list")
})

/* —— 引导卡：子智能体默认思考等级（0.7.2） —— */

const effortOptionOf = (card, value) => oneAttr(card, "data-dsh-leader-effort-option", value)

test("引导卡：思考等级只列官方默认子代理模型在宿主声明的档位，默认不覆盖", async (t) => {
  const mounted = await mount(t)
  const guide = cardOf(mounted.tree, "guide")
  assert.match(textOf(guide), /Subagent thinking level/)
  assert.match(textOf(oneAttr(guide, "data-dsh-leader-effort-model", "1")), /provider-a\/model-x/)
  const choices = ["default", "low", "high"].map((value) => effortOptionOf(guide, value))
  assert.deepEqual(choices.map((label) => !!label), [true, true, true])
  assert.equal(findAll(guide, (node) => node.props && node.props["data-dsh-leader-effort-option"] === "medium").length, 0, "undeclared efforts are never offered")
  assert.equal(radioOf(effortOptionOf(guide, "default")).props.checked, true)
  assert.equal(radioOf(effortOptionOf(guide, "high")).props.checked, false)
  assert.match(textOf(guide), /Choices come from the efforts the host declares/)
  assert.equal(mounted.server.configCalls().length, 0, "mount never writes")
})

test("引导卡：选择思考等级 PATCH subagentReasoningEffort 并回显；失败回滚并报错", async (t) => {
  const mounted = await mount(t, { state: Object.assign({}, STATE, { subagentReasoningEffort: "" }) })
  let tree = await mounted.render()
  mounted.server.enqueueConfig({ ok: true, config: { subagentReasoningEffort: "high" } })
  await radioOf(effortOptionOf(cardOf(tree, "guide"), "high")).props.onChange()
  await flush()
  tree = await mounted.render()
  let calls = mounted.server.configCalls()
  assert.equal(calls.length, 1)
  assert.equal(calls[0].init.method, "PATCH")
  assert.deepEqual(JSON.parse(calls[0].init.body), { subagentReasoningEffort: "high" })
  assert.equal(radioOf(effortOptionOf(cardOf(tree, "guide"), "high")).props.checked, true)

  mounted.server.enqueueConfig(new Error("disk full"))
  await radioOf(effortOptionOf(cardOf(tree, "guide"), "low")).props.onChange()
  await flush()
  tree = await mounted.render()
  const guide = cardOf(tree, "guide")
  assert.equal(radioOf(effortOptionOf(guide, "high")).props.checked, true, "failed write rolls back to high")
  assert.ok(oneAttr(tree, "data-dsh-leader-save-error", "effort"))
  assert.match(textOf(oneAttr(tree, "data-dsh-leader-save-error", "effort")), /disk full/)
})

test("引导卡：已存档位不在声明内时仍显示并标出未声明；读不到档位时只给不覆盖", async (t) => {
  const stored = await mount(t, { state: Object.assign({}, STATE, { subagentReasoningEffort: "max" }) })
  let guide = cardOf(stored.tree, "guide")
  assert.match(textOf(effortOptionOf(guide, "max")), /not declared by this model/)
  assert.equal(radioOf(effortOptionOf(guide, "max")).props.checked, true)
  assert.match(textOf(oneAttr(guide, "data-dsh-leader-effort-note", "1")), /declares no usable thinking levels/)

  const unavailable = await mount(t, { models: { models: [], source: "unavailable", degraded: true, effortSource: "unavailable" } })
  guide = cardOf(unavailable.tree, "guide")
  assert.equal(findAll(guide, (node) => node.props && node.props["data-dsh-leader-effort-option"] === "high").length, 0)
  assert.ok(effortOptionOf(guide, "default"))
  assert.match(textOf(oneAttr(guide, "data-dsh-leader-effort-note", "1")), /thinking levels are unavailable right now/)
  assert.match(textOf(oneAttr(guide, "data-dsh-leader-effort-model", "1")), /unavailable/)
})

test("引导卡：官方默认子代理模型换成 glm5.3 后，档位选项跟着新模型刷新；旧档位不声明时标出且不静默改写", async (t) => {
  const events = windowEvents()
  const mounted = await mount(t, {
    windowExtra: events,
    state: Object.assign({}, STATE, { subagentReasoningEffort: "none" }),
  })
  let guide = cardOf(mounted.tree, "guide")
  assert.match(textOf(oneAttr(guide, "data-dsh-leader-effort-model", "1")), /provider-a\/model-x/)
  assert.ok(effortOptionOf(guide, "low"))
  assert.ok(effortOptionOf(guide, "high"))
  const before = mounted.server.modelCalls().length

  mounted.server.setModels({
    models: [
      { provider: "provider-b", model: "glm5.3", id: "provider-b/glm5.3", efforts: ["medium", "high", "max"], declared: true },
      { provider: "provider-a", model: "model-x", id: "provider-a/model-x", efforts: ["low", "high"], declared: true },
    ],
    defaultModel: "provider-b/glm5.3",
    enabled: true,
    selectionDisabled: false,
    source: "host-service",
  })
  events.dispatchEvent({ type: "focus" })
  await flush()
  const tree = await mounted.render()
  guide = cardOf(tree, "guide")
  assert.ok(mounted.server.modelCalls().length > before, "focus re-reads /models")
  const modelLine = textOf(oneAttr(guide, "data-dsh-leader-effort-model", "1"))
  assert.match(modelLine, /provider-b\/glm5\.3/)
  for (const value of ["medium", "high", "max"]) assert.ok(effortOptionOf(guide, value), value + " follows the new model")
  assert.equal(findAll(guide, (node) => node.props && node.props["data-dsh-leader-effort-option"] === "low").length, 0, "old model-only levels disappear")
  assert.match(textOf(effortOptionOf(guide, "none")), /not declared by this model/, "stale saved level is flagged, not silently rewritten")
  assert.equal(radioOf(effortOptionOf(guide, "none")).props.checked, true)
  assert.match(textOf(oneAttr(guide, "data-dsh-leader-effort-note", "1")), /declares no usable thinking levels/)
  assert.equal(mounted.server.configCalls().length, 0, "following the model never writes config by itself")

  events.dispatchEvent({ type: "focus" })
  await flush()
  assert.equal(mounted.server.modelCalls().length, before + 2, "polling still reads /models; UI state is signature-deduped")
})

const INHERITED_MODELS = {
  models: [
    { provider: "provider-x", model: "parent-flash", id: "provider-x/parent-flash", efforts: ["none", "high"], declared: true },
  ],
  defaultModel: null,
  defaultInherited: true,
  enabled: false,
  selectionDisabled: true,
  source: "host-service",
  degraded: false,
  effortSource: "host-llm",
}

test("引导卡：官方默认模型跟随父 Agent 时显示继承，只保留不覆盖，不回退列表首项档位", async (t) => {
  const mounted = await mount(t, { models: INHERITED_MODELS })
  const guide = cardOf(mounted.tree, "guide")
  const modelLine = textOf(oneAttr(guide, "data-dsh-leader-effort-model", "1"))
  assert.match(modelLine, /Same as parent Agent/)
  assert.doesNotMatch(modelLine, /provider-x\/parent-flash/, "不得把允许列表首项显示成官方默认模型")
  assert.ok(effortOptionOf(guide, "default"))
  assert.equal(radioOf(effortOptionOf(guide, "default")).props.checked, true)
  assert.equal(findAll(guide, (node) => node.props && node.props["data-dsh-leader-effort-option"] === "high").length, 0, "列表首项模型的档位不得出现")
  assert.equal(findAll(guide, (node) => node.props && node.props["data-dsh-leader-effort-option"] === "none").length, 0)
  assert.match(textOf(oneAttr(guide, "data-dsh-leader-effort-note", "1")), /Official default subagent model setting is Same as parent Agent/)
  assert.doesNotMatch(textOf(oneAttr(guide, "data-dsh-leader-effort-note", "1")), /keep Don't override to inherit the parent setting|levels follow the parent model|follows parent/)
  assert.equal(mounted.server.configCalls().length, 0)
})

test("引导卡：继承态下已存档位仍显示且不标当前模型未声明，note 说明按父模型生效", async (t) => {
  const mounted = await mount(t, {
    models: INHERITED_MODELS,
    state: Object.assign({}, STATE, { subagentReasoningEffort: "max" }),
  })
  const guide = cardOf(mounted.tree, "guide")
  const stored = effortOptionOf(guide, "max")
  assert.ok(stored, "已存覆盖档位不得被继承态吞掉")
  assert.doesNotMatch(textOf(stored), /not declared by this model/)
  assert.equal(radioOf(stored).props.checked, true)
  assert.match(textOf(oneAttr(guide, "data-dsh-leader-effort-note", "1")), /saved override applies only when the parent model declares it/)
  assert.doesNotMatch(textOf(oneAttr(guide, "data-dsh-leader-effort-note", "1")), /follows the parent Agent/)
  for (const value of ["none", "high"]) {
    assert.equal(findAll(guide, (node) => node.props && node.props["data-dsh-leader-effort-option"] === value).length, 0)
  }
})

test("引导卡：官方设置从固定默认模型切到跟随父 Agent 后，焦点刷新立即反映继承态", async (t) => {
  const events = windowEvents()
  const mounted = await mount(t, { windowExtra: events })
  let guide = cardOf(mounted.tree, "guide")
  assert.match(textOf(oneAttr(guide, "data-dsh-leader-effort-model", "1")), /provider-a\/model-x/)
  assert.ok(effortOptionOf(guide, "high"))
  const before = mounted.server.modelCalls().length

  mounted.server.setModels(INHERITED_MODELS)
  events.dispatchEvent({ type: "focus" })
  await flush()
  guide = cardOf(await mounted.render(), "guide")
  assert.ok(mounted.server.modelCalls().length > before, "focus re-reads /models")
  assert.match(textOf(oneAttr(guide, "data-dsh-leader-effort-model", "1")), /Same as parent Agent/)
  assert.ok(effortOptionOf(guide, "default"))
  assert.equal(findAll(guide, (node) => node.props && node.props["data-dsh-leader-effort-option"] === "high").length, 0)
  assert.match(textOf(oneAttr(guide, "data-dsh-leader-effort-note", "1")), /Official default subagent model setting is Same as parent Agent/)
})

test("引导卡：中文 locale 继承态显示与父 Agent 相同并只保留不覆盖", async (t) => {
  const mounted = await mount(t, { locale: "zh-CN", models: INHERITED_MODELS })
  const guide = cardOf(mounted.tree, "guide")
  assert.match(textOf(oneAttr(guide, "data-dsh-leader-effort-model", "1")), /官方默认模型设置：与父 Agent 相同/)
  assert.doesNotMatch(textOf(oneAttr(guide, "data-dsh-leader-effort-model", "1")), /跟随父代理/)
  assert.match(textOf(oneAttr(guide, "data-dsh-leader-effort-note", "1")), /官方默认模型设置为与父 Agent 相同/)
  assert.doesNotMatch(textOf(oneAttr(guide, "data-dsh-leader-effort-note", "1")), /档位随父代理模型而定|保持「不覆盖」即可继承父代理设置|跟随父 Agent/)
  assert.ok(effortOptionOf(guide, "default"))
  assert.equal(findAll(guide, (node) => node.props && node.props["data-dsh-leader-effort-option"] === "high").length, 0)
})

const STATIC_PINNED_MODELS = Object.assign({}, INHERITED_MODELS, {
  effectiveRoutePinned: true,
  staticAgentOptions: { provider: "dsh-opencode-go", model: "hy4-flash", reasoningEffort: "high" },
})

test("引导卡：继承态且 preset 静态 agentOptions 固定路由时提示静态优先，不再宣称跟随父代理", async (t) => {
  const mounted = await mount(t, { models: STATIC_PINNED_MODELS })
  const guide = cardOf(mounted.tree, "guide")
  const modelLine = textOf(oneAttr(guide, "data-dsh-leader-effort-model", "1"))
  assert.match(modelLine, /Official default subagent model setting: Same as parent Agent/)
  assert.doesNotMatch(modelLine, /follows parent/)
  const note = textOf(oneAttr(guide, "data-dsh-leader-effort-note", "1"))
  assert.match(note, /dsh-opencode-go\/hy4-flash\/high/)
  assert.match(note, /static agentOptions/)
  assert.match(note, /priority/)
  assert.match(note, /remove the static agentOptions/)
  assert.doesNotMatch(note, /keep Don't override to inherit the parent setting|levels follow the parent model/)
  assert.ok(effortOptionOf(guide, "default"))
  assert.equal(findAll(guide, (node) => node.props && node.props["data-dsh-leader-effort-option"] === "high").length, 0)
  assert.equal(findAll(guide, (node) => node.props && node.props["data-dsh-leader-effort-option"] === "none").length, 0)
  assert.equal(mounted.server.configCalls().length, 0)
})

test("引导卡：中文 locale 静态固定继承态提示静态 agentOptions 优先并指向 agent preset", async (t) => {
  const mounted = await mount(t, { locale: "zh-CN", models: STATIC_PINNED_MODELS })
  const guide = cardOf(mounted.tree, "guide")
  const modelLine = textOf(oneAttr(guide, "data-dsh-leader-effort-model", "1"))
  assert.match(modelLine, /官方默认模型设置：与父 Agent 相同/)
  assert.doesNotMatch(modelLine, /跟随父代理/)
  const note = textOf(oneAttr(guide, "data-dsh-leader-effort-note", "1"))
  assert.match(note, /dsh-opencode-go\/hy4-flash\/high/)
  assert.match(note, /静态/)
  assert.match(note, /优先/)
  assert.match(note, /移除 tool-subagent 的静态 agentOptions/)
  assert.doesNotMatch(note, /保持「不覆盖」即可继承父代理设置|档位随父代理模型而定/)
  assert.equal(findAll(guide, (node) => node.props && node.props["data-dsh-leader-effort-option"] === "high").length, 0)
  assert.equal(mounted.server.configCalls().length, 0)
})

test("引导卡：继承态与静态固定态、固定默认模型间切换时焦点刷新立即反映", async (t) => {
  const events = windowEvents()
  const mounted = await mount(t, { windowExtra: events })
  let guide = cardOf(mounted.tree, "guide")
  assert.match(textOf(oneAttr(guide, "data-dsh-leader-effort-model", "1")), /provider-a\/model-x/)
  const before = mounted.server.modelCalls().length

  mounted.server.setModels(INHERITED_MODELS)
  events.dispatchEvent({ type: "focus" })
  await flush()
  guide = cardOf(await mounted.render(), "guide")
  assert.match(textOf(oneAttr(guide, "data-dsh-leader-effort-note", "1")), /official default subagent model setting is Same as parent Agent/i)

  mounted.server.setModels(STATIC_PINNED_MODELS)
  events.dispatchEvent({ type: "focus" })
  await flush()
  guide = cardOf(await mounted.render(), "guide")
  assert.match(textOf(oneAttr(guide, "data-dsh-leader-effort-note", "1")), /dsh-opencode-go\/hy4-flash\/high/)
  assert.equal(findAll(guide, (node) => node.props && node.props["data-dsh-leader-effort-option"] === "high").length, 0)

  mounted.server.setModels({
    models: [
      { provider: "provider-b", model: "glm5.3", id: "provider-b/glm5.3", efforts: ["medium", "high", "max"], declared: true },
      { provider: "provider-a", model: "model-x", id: "provider-a/model-x", efforts: ["low", "high"], declared: true },
    ],
    defaultModel: "provider-b/glm5.3",
    enabled: true,
    selectionDisabled: false,
    source: "host-service",
  })
  events.dispatchEvent({ type: "focus" })
  await flush()
  guide = cardOf(await mounted.render(), "guide")
  assert.ok(mounted.server.modelCalls().length >= before + 3, "each signature change triggers a fresh read")
  assert.match(textOf(oneAttr(guide, "data-dsh-leader-effort-model", "1")), /provider-b\/glm5\.3/)
  assert.ok(effortOptionOf(guide, "high"))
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
  assert.equal(desc.props["data-dsh-leader-archive-desc-mode"], "on")
})

test("卡3：关闭开关 → PATCH archiveOnComplete，窗口置灰且说明改为关闭态", async (t) => {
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
  const offDesc = oneAttr(card, "data-dsh-leader-archive-desc", "desc")
  assert.equal(offDesc.props["data-dsh-leader-archive-desc-mode"], "off")
  assert.match(textOf(offDesc), /Auto-archive is off — the window does not apply\. Turn Subagent archive back on/)
  assert.equal(attrCount(card, "data-dsh-leader-archive-hint", "off"), 0)

  mounted.server.enqueueConfig({ ok: true, config: { archiveOnComplete: true }, errors: [] })
  await switchInputOf(card).props.onChange()
  await flush()
  tree = await mounted.render()
  const again = cardOf(tree, "archive")
  assert.equal(switchInputOf(again).props.checked, true)
  assert.equal(windowInputOf(again).props.disabled, false)
})

test("卡3：归档卡常显英文子智能体通讯说明，关掉归档后文本不变且不写配置", async (t) => {
  const mounted = await mount(t)
  const card = cardOf(mounted.tree, "archive")
  const comms = oneAttr(card, "data-dsh-leader-archive-note", "comms")
  const enText = textOf(comms)
  for (const re of [
    /Subagent messaging/,
    /send_message/,
    /list_agents/,
    /same root subagent tree/,
    /in-process spawn\/fork/,
    /form=omp/,
    /no messaging channel or switch/,
  ]) assert.match(enText, re)
  const enTitle = oneAttr(comms, "data-dsh-leader-archive-note-title", "comms")
  const enBody = oneAttr(comms, "data-dsh-leader-archive-note-body", "comms")
  assert.equal(enTitle.type, "h4")
  assert.equal(enTitle.props.style.fontSize, 13)
  assert.equal(enTitle.props.style.fontWeight, 600)
  assert.equal(enBody.props.style.fontSize, 12)
  assert.ok(enTitle.props.style.fontSize > enBody.props.style.fontSize, "说明标题字号大于正文")
  assert.equal(enBody.props.style.color, oneAttr(card, "data-dsh-leader-archive-desc", "desc").props.style.color,
    "the note uses the visible sub color, not faint")
  assert.match(textOf(oneAttr(card, "data-dsh-leader-row", "reuse")), /Subagent reuse window/, "label names the subagent window")
  assert.equal(oneAttr(card, "data-dsh-leader-window", "input").props["aria-label"], "Subagent reuse window, 1 to 120 minutes")

  mounted.server.enqueueConfig({ ok: true, config: { archiveOnComplete: false }, errors: [] })
  await switchInputOf(cardOf(await mounted.render(), "archive")).props.onChange()
  await flush()
  const offCard = cardOf(await mounted.render(), "archive")
  assert.equal(textOf(oneAttr(offCard, "data-dsh-leader-archive-note", "comms")), enText)
  assert.equal(mounted.server.configCalls().length, 1)
  assert.deepEqual(JSON.parse(mounted.server.configCalls()[0].init.body), { archiveOnComplete: false })
})

test("卡3：中文 locale 归档卡常显子智能体相互通讯说明", async (t) => {
  const mounted = await mount(t, { locale: "zh-CN" })
  const card = cardOf(mounted.tree, "archive")
  const zhText = textOf(oneAttr(card, "data-dsh-leader-archive-note", "comms"))
  for (const re of [
    /子智能体相互通讯/,
    /同一 root 子智能体树内/,
    /send_message 与 list_agents/,
    /in-process spawn\/fork/,
    /form=omp/,
    /不新增通讯通道或开关/,
  ]) assert.match(zhText, re)
  assert.match(textOf(oneAttr(card, "data-dsh-leader-row", "reuse")), /子智能体窗口复用时间/, "中文标签明确归属子智能体窗口")
  assert.equal(oneAttr(card, "data-dsh-leader-window", "input").props["aria-label"], "子智能体窗口复用时间，1–120 分钟")
  assert.equal(oneAttr(card, "data-dsh-leader-archive-note-title", "comms").props.style.fontSize, 13)
  assert.equal(oneAttr(card, "data-dsh-leader-archive-note-body", "comms").props.style.fontSize, 12)

  windowInputOf(card).props.onChange({ target: { value: "30" } })
  const zhDraft = cardOf(await mounted.render(), "archive")
  assert.match(textOf(oneAttr(zhDraft, "data-dsh-leader-archive-desc", "desc")), /保留 30 分钟/, "中文说明的分钟数随输入实时更新")

  mounted.server.enqueueConfig({ ok: true, config: { archiveOnComplete: false }, errors: [] })
  await switchInputOf(zhDraft).props.onChange()
  await flush()
  const zhOff = cardOf(await mounted.render(), "archive")
  assert.match(textOf(oneAttr(zhOff, "data-dsh-leader-archive-desc", "desc")), /自动归档已关闭，窗口时间暂不生效；重新开启「子代理归档」/)
})

test("卡3：归档开关与窗口时间合并一行，通讯说明前只留一条分隔线", async (t) => {
  const mounted = await mount(t)
  const card = cardOf(mounted.tree, "archive")
  const titleRow = titleRowOf(card, "archive")
  const row = oneAttr(titleRow, "data-dsh-leader-row", "reuse")
  assert.ok(titleRow.children.includes(row), "归档开关与窗口复用时间同处标题行")
  assert.equal(findAll(titleRow, (node) => node.props && node.props["data-dsh-leader-archive"] === "switch").length, 1)
  assert.equal(findAll(titleRow, (node) => node.props && node.props["data-dsh-leader-window"] === "input").length, 1)
  assert.equal(attrCount(card, "data-dsh-leader-rule", "archive"), 1, "卡片只保留一条分隔线")
  assert.equal(attrCount(card, "data-dsh-leader-rule", "archive-comms"), 0)
  const keyOf = (node) => node.props["data-dsh-leader-row"] || node.props["data-dsh-leader-archive-note"] || node.type
  const body = card.children[2]
  assert.deepEqual(body.children.map(keyOf), ["comms"], "分隔线后只有通讯说明，不再叠加第二条线")

  mounted.server.enqueueConfig({ ok: true, config: { archiveOnComplete: false }, errors: [] })
  await switchInputOf(card).props.onChange()
  await flush()
  const offCard = cardOf(await mounted.render(), "archive")
  const offRow = oneAttr(offCard, "data-dsh-leader-row", "reuse")
  assert.equal(offRow.props.style.opacity, 0.5)
  assert.ok(titleRowOf(offCard, "archive").children.includes(offRow), "关闭归档后窗口仍在同一标题行")
  const offDesc = oneAttr(offCard, "data-dsh-leader-archive-desc", "desc")
  assert.equal(offDesc.props["data-dsh-leader-archive-desc-mode"], "off")
  assert.ok(offCard.children[0].children.includes(offDesc), "关闭态说明位于上半区")
  assert.equal(attrCount(offCard, "data-dsh-leader-archive-hint", "off"), 0)
  assert.equal(attrCount(offCard, "data-dsh-leader-rule", "archive"), 1)
  assert.equal(attrCount(offCard, "data-dsh-leader-rule", "archive-comms"), 0)
  assert.deepEqual(offCard.children[2].children.map(keyOf), ["comms"])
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
  assert.match(textOf(card), /Only controls whether the star in the input bar is shown/)
  assert.match(textOf(card), /clicking the star still toggles the plugin/)
  assert.equal(uiSwitchOf(card).props.checked, true)
  assert.equal(findAll(titleRowOf(card, "ui"), (node) => node.props && node.props["data-dsh-leader-ui"] === "switch").length, 1, "ui switch sits in the title row")
  assert.equal(attrCount(card, "data-dsh-leader-row", "ui"), 0, "no separate control row in the body")
  assert.equal(attrCount(card, "data-dsh-leader-rule", "ui"), 1, "divider separates the header from the theme region")
  assert.equal(findAll(card, (node) => node.props && node.props["data-dsh-leader-theme-card"]).length, 4, "four theme cards")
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

test("刷新入口已移除：挂载只读 /state 与 /models 各一次，无手动刷新", async (t) => {
  const mounted = await mount(t)
  assert.equal(mounted.server.stateCalls().length, 1, "mount reads /state once")
  assert.equal(mounted.server.modelCalls().length, 1, "the subagent effort control reads declared levels once")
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
  assert.match(style.textContent, /@container \(max-width: 620px\)/, "theme grid collapses by container width")
  assert.match(style.textContent, /@media \(prefers-reduced-motion: reduce\)/, "reduced-motion disables icon transitions")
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
  assert.match(textOf(oneAttr(guide, "data-dsh-leader-guide", "desc")), /子代理递归深度、并行数量与子代理模型仍由 DSH 官方「子智能体」页管理；子智能体默认思考等级在这里选，保存后对之后启动的子代理生效。/)
  assert.match(textOf(oneAttr(guide, "data-dsh-leader-guide", "risk")), /用本插件并行派活可以更快完成任务，但也会更快消耗 token 或套餐额度/)
  assert.match(textOf(gov), /门禁强度/)
  assert.deepEqual(["loose", "standard", "strict"].map((tier) => textOf(tierLabelOf(gov, tier))), ["宽松", "标准", "严格"])
  assert.match(textOf(gov), /映射的门禁键/)
  assert.match(textOf(archive), /子代理归档/)
  assert.match(textOf(oneAttr(archive, "data-dsh-leader-archive-desc", "desc")), /保留 15 分钟/)
  assert.equal(tagTextOf(archive), "开")
  assert.match(textOf(ui), /输入栏星标/)
  assert.match(textOf(oneAttr(ui, "data-dsh-leader-ui", "desc")), /只控制输入栏星标显不显示，不影响插件启停/)
  assert.match(textOf(ui), /坍缩/)
  assert.match(textOf(ui), /黑客/)
  assert.doesNotMatch(textOf(ui), /圣临|Advent/)
  assert.match(textOf(ui), /超频/)
  assert.match(textOf(ui), /使用中/)
  assert.equal(uiSwitchOf(ui).props.checked, true)
  assert.doesNotMatch(textOf(tree), /Subagent Settings|Governance Strength|Gate Strictness|Subagent Archive|Input-bar Toggle Visibility|Input-bar Star/)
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

function windowEvents() {
  const listeners = new Map()
  return {
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set())
      listeners.get(type).add(fn)
    },
    removeEventListener(type, fn) {
      if (listeners.has(type)) listeners.get(type).delete(fn)
    },
    dispatchEvent(event) {
      for (const fn of listeners.get(event.type) || []) fn(event)
      return true
    },
    count(type) { return listeners.has(type) ? listeners.get(type).size : 0 },
  }
}

async function mountInput(t, options = {}) {
  const server = serveApi(t, options)
  const client = setupClient(t, { locale: options.locale, agentTeams: options.agentTeams, windowExtra: options.windowExtra, pluginNavigation: options.pluginNavigation, navigation: options.navigation })
  const props = "sessionId" in options ? { sessionId: options.sessionId } : {}
  const render = (override) => client.runtime.render(client.slots["conversation.input.left"], override || props)
  return { server, client, render, tree: await render() }
}
const toggleOf = (tree) => oneAttr(tree, "data-dsh-leader-input", "orchestration")

test("输入栏开关：注册在 conversation.input.left，id/order 正确且带星标图标", async (t) => {
  const mounted = await mountInput(t, { sessionId: "s-1", session: { enabled: false, overridden: false } })
  assert.ok(mounted.client.slots["conversation.input.left"], "composer slot is registered")
  assert.equal(mounted.client.metas["conversation.input.left"].id, "dsh-leader-toggle")
  assert.equal(mounted.client.metas["conversation.input.left"].order, 10, "first occupant after the permission slot")
  assert.equal(mounted.client.metas["plugins.detail.section"].id, "dsh-leader", "detail page registration untouched")
  const button = toggleOf(mounted.tree)
  assert.equal(button.type, "button")
  assert.match(button.props.className, /dsl-star-btn/, "theme-styled star button")
  assert.equal(button.props["data-dsh-leader-theme"], "collapse", "default theme is collapse")
  const icon = oneAttr(button, "data-dsh-leader-toggle-icon", "collapse")
  assert.equal(icon.type, "span")
  assert.match(icon.props.dangerouslySetInnerHTML.__html, /dsl-ico-off"><svg class="dsl-svg" viewBox="0 0 24 24"/, "OFF renders only the single-colour star glyph")
  assert.doesNotMatch(icon.props.dangerouslySetInnerHTML.__html, /dsl-ico-on|dsl-on-img|data:image|mask-image|url\(#|nova-btn-clip/, "no ON artwork is mounted while the button is OFF")
  assert.equal(button.props["aria-pressed"], "false")
})

test("输入栏开关：三套主题按钮由 data 属性驱动，OFF 渲染单色线稿、ON 渲染彩色徽章，状态不同图标必然不同", async (t) => {
  const mounted = await mountInput(t, { sessionId: "s-on", session: { enabled: true, overridden: true } })
  const onButton = toggleOf(mounted.tree)
  mounted.server.enqueueSession({ enabled: false, overridden: false })
  const offButton = toggleOf(await mounted.render({ sessionId: "s-off" }))
  assert.equal(onButton.props["data-dsh-leader-toggle-state"], "on")
  assert.equal(offButton.props["data-dsh-leader-toggle-state"], "off")
  assert.match(onButton.props.className, /dsl-star-btn is-on/)
  assert.equal(offButton.props.className, "dsl-star-btn")
  assert.equal(onButton.props.style, undefined, "button visuals now live in the scoped theme stylesheet")
  assert.equal(offButton.props.style, undefined)
  assert.equal(onButton.props["data-dsh-leader-theme"], "collapse")
  assert.equal(offButton.props["data-dsh-leader-theme"], "collapse")
  const onIcon = oneAttr(onButton, "data-dsh-leader-toggle-icon", "collapse")
  const offIcon = oneAttr(offButton, "data-dsh-leader-toggle-icon", "collapse")
  assert.equal(onIcon.type, "span")
  assert.equal(offIcon.type, "span")
  assert.match(onIcon.props.dangerouslySetInnerHTML.__html, /^<span class="dsl-ico-layer dsl-ico-on"><img class="dsl-on-img" alt="" draggable="false" src="data:image\/png;base64,/, "ON renders the coloured badge image")
  assert.match(offIcon.props.dangerouslySetInnerHTML.__html, /^<span class="dsl-ico-layer dsl-ico-off"><svg class="dsl-svg" viewBox="0 0 24 24"/, "OFF renders the single-colour glyph")
  assert.notEqual(onIcon.props.dangerouslySetInnerHTML.__html, offIcon.props.dangerouslySetInnerHTML.__html, "ON and OFF markup differ so the icon always changes with state")
  const css = mounted.client.injected[0].textContent
  assert.match(css, /\.dsl-star-btn \{ position: relative; width: 36px; height: 36px; border-radius: 9px;/, "36×36 rounded button base shared by all themes")
  assert.match(css, /\.dsl-star-btn\.is-on,\n\.dsl-star-btn\.is-on:hover \{ color: #F1F5F9; background: var\(--dsw-alias-bg-accent-subtle, rgba\(47,98,240,\.12\)\); box-shadow: none; \}/, "all three themes share the previous translucent blue frame when ON")
  assert.match(css, /\.dsl-star-btn\.is-on \.dsl-ico-on \{ opacity: 1; transform: none; \}/, "the ON layer rule stays available for the shared button styling")
  assert.match(css, /\.dsl-mono-mask \{ display: block; background-color: currentColor;/, "mask layers paint only in the neutral ink colour")
  assert.match(css, /\.dsl-star-btn\.is-on,\n\.dsl-star-btn\.is-on:hover \{ color: #F1F5F9;/, "ON glyph uses neutral light ink on a dark host")
  assert.match(css, /\.dsl-star-btn\.is-on\[data-dsh-leader-host-tone="light"\],\n\.dsl-star-btn\.is-on\[data-dsh-leader-host-tone="light"\]:hover \{ color: #1F2937; \}/, "ON glyph uses neutral dark ink on a light host")
  assert.doesNotMatch(css, /dsl-star-hole|dsl-star-ring|nova-btn/, "the temporary redesign glyphs are gone; original artwork stays")
  assert.match(css, /\.dsl-theme-card\.is-selected \.dsl-preview-box,\n\[data-dsh-leader-settings\] \.dsl-theme-card\.is-selected:hover \.dsl-preview-box \{ background: var\(--dsw-alias-bg-accent-subtle, rgba\(47,98,240,\.12\)\); box-shadow: none; \}/, "the selected big preview box also uses the previous translucent blue")
  assert.match(css, /\.dsl-preview-box \{ width: 92px; height: 92px; border-radius: 20px;/, "theme choices are big buttons with a large icon slot")
  assert.doesNotMatch(css, /#19345b|#fff6e4|rgba\(231,183,104,\.10\)/, "per-theme coloured ON frames are gone")
  assert.match(css, /\.dsl-star-btn \.dsl-on-img \{ width: 26px; height: 26px; display: block; object-fit: contain;/, "coloured ON emblems fit the 36px input-bar button")
  assert.match(css, /\.dsl-preview-box \.dsl-card-on-img \{ width: 74px; height: 74px; object-fit: contain; \}/, "settings ON preview shows the large coloured theme emblem")
  assert.doesNotMatch(css, /dsl-prompt-svg|dsl-hackmask-svg \{ width:/, "keyboard prompt and monochrome ON-mask preview rules are gone")
  assert.doesNotMatch(css, /dsl-sigil-on|dsl-angel-on|#ffecbe|#f0c982|c48a45|asc-backplate/i, "no archangel/Advent disc or backplate rules remain")
  assert.doesNotMatch(css, /:root/, "no global theme variables are modified")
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
  assert.equal(toggleOf(tree).props.title, "Multi-agent mode: on · click to turn off")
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
  assert.equal(toggleOf(tree).props.title, "Multi-agent mode: on · click to turn off")
})

test("输入栏开关：默认坍缩 OFF 为 24px 同源矢量、ON 为彩色徽章，按钮 36×36", async (t) => {
  const mounted = await mountInput(t, { sessionId: "s-icon", session: { enabled: false, overridden: false } })
  const button = toggleOf(mounted.tree)
  const icon = oneAttr(button, "data-dsh-leader-toggle-icon", "collapse")
  const html = icon.props.dangerouslySetInnerHTML.__html
  assert.match(html, /^<span class="dsl-ico-layer dsl-ico-off"><svg class="dsl-svg" viewBox="0 0 24 24"/)
  assert.doesNotMatch(html, /dsl-ico-on|dsl-on-img/, "OFF state mounts only the monochrome glyph")
  mounted.server.enqueueSession({ enabled: true, overridden: true })
  const onTree = await mounted.render({ sessionId: "s-icon-on" })
  const onHtml = oneAttr(toggleOf(onTree), "data-dsh-leader-toggle-icon", "collapse").props.dangerouslySetInnerHTML.__html
  assert.match(onHtml, /^<span class="dsl-ico-layer dsl-ico-on"><img class="dsl-on-img"[^>]*src="data:image\/png;base64,/, "ON state renders the coloured supernova artwork image")
  assert.doesNotMatch(onHtml, /dsl-ico-off/, "the monochrome OFF glyph is not mounted while ON")
  const css = mounted.client.injected[0].textContent
  assert.match(css, /\.dsl-star-btn \{ position: relative; width: 36px; height: 36px;/, "input-bar button is 36×36")
  assert.match(css, /\.dsl-star-btn \.dsl-icon \{ width: 24px; height: 24px;/, "icon slot is 24×24")
  assert.match(css, /\.dsl-star-btn \.dsl-svg \{ width: 24px; height: 24px; display: block; overflow: visible; \}/)
})

test("输入栏开关：中文 hover 提示随开关切换", async (t) => {
  const mounted = await mountInput(t, { locale: "zh-CN", sessionId: "s-zh-on", session: { enabled: true, overridden: false } })
  assert.equal(toggleOf(mounted.tree).props.title, "多智能体模式：开 · 点击关闭")
  assert.equal(toggleOf(mounted.tree).props["aria-label"], "多智能体模式：开 · 点击关闭")
  mounted.server.enqueueSession({ enabled: false, overridden: true })
  const tree = await mounted.render({ sessionId: "s-zh-off" })
  assert.equal(toggleOf(tree).props.title, "主智能体模式 · 点击开启多智能体")
  assert.equal(toggleOf(tree).props["aria-label"], "主智能体模式 · 点击开启多智能体")
})

test("输入栏开关：英文 hover 提示随开关切换", async (t) => {
  const mounted = await mountInput(t, { sessionId: "s-en-on", session: { enabled: true, overridden: false } })
  assert.equal(toggleOf(mounted.tree).props.title, "Multi-agent mode: on · click to turn off")
  mounted.server.enqueueSession({ enabled: false, overridden: true })
  const tree = await mounted.render({ sessionId: "s-en-off" })
  assert.equal(toggleOf(tree).props.title, "Lead-agent mode · click to turn on multi-agent")
})

test("输入栏开关：显式关闭的 self 模式可见文案与普通关闭一致，data 属性保留", async (t) => {
  const mounted = await mountInput(t, {
    sessionId: "s-self",
    session: { enabled: false, overridden: true, selfMode: true },
  })
  const button = toggleOf(mounted.tree)
  assert.equal(button.props.title, "Lead-agent mode · click to turn on multi-agent")
  assert.equal(button.props["aria-label"], "Lead-agent mode · click to turn on multi-agent")
  assert.doesNotMatch(button.props.title, /self mode|Leader ON|Leader OFF/)
  assert.equal(button.props["data-dsh-leader-self-mode"], "on")
  assert.equal(button.props["data-dsh-leader-toggle-state"], "off")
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

test("输入栏开关：客户端不再注入 remote —— 不读也不写官方团队开关", async (t) => {
  const mounted = await mountInput(t, { sessionId: "s-inject", session: { enabled: false, overridden: false } })
  assert.equal(mounted.client.inject.includes("remote"), false,
    "the client has no official-team dependency any more")
  assert.equal(mounted.client.inject.includes("remote.agentTeams"), false)
})

test("输入栏开关：OFF→ON 且官方开关关着 → 弹可关闭提示", async (t) => {
  const mounted = await mountInput(t, {
    sessionId: "s-hint-off",
    session: { enabled: false, overridden: false },
    sessionPost: { ok: true, sessionId: "s-hint-off", enabled: true, overridden: true, teamMode: false },
  })
  assert.equal(attrCount(mounted.tree, "data-dsh-leader-team-hint", "1"), 0, "load never shows the hint")
  await toggleOf(mounted.tree).props.onClick()
  await flush()
  const tree = await mounted.render()
  const hint = oneAttr(tree, "data-dsh-leader-team-hint", "1")
  assert.match(textOf(hint), /Teamwork is off/)
  assert.match(textOf(hint), /Enable agent teamwork/)
  assert.match(textOf(hint), /full permissions/)
  assert.equal(hint.props.style.left, "50%", "hint is centered on the robot button")
  assert.equal(hint.props.style.transform, "translateX(-50%)")
  assert.equal(hint.props.role, "status", "hint is announced, not a static note")
  assert.equal(attrCount(hint, "data-dsh-leader-team-hint-caret", "1"), 1, "hint carries a pointer caret")
  assert.equal(attrCount(mounted.tree, "data-dsh-leader-team-dot", "1"), 0, "dot only appears after an ON click")
  assert.equal(attrCount(tree, "data-dsh-leader-team-dot", "1"), 1, "team-mode dot marks the off official switch")
  assert.equal(toggleOf(tree).props["data-dsh-leader-toggle-state"], "on")

  await oneAttr(tree, "data-dsh-leader-team-hint-close", "1").props.onClick()
  await flush()
  const closed = await mounted.render()
  assert.equal(attrCount(closed, "data-dsh-leader-team-hint", "1"), 0, "the hint is dismissible")
  assert.equal(attrCount(closed, "data-dsh-leader-team-dot", "1"), 1, "dismissing the hint keeps the state dot")
  assert.equal(toggleOf(closed).props["data-dsh-leader-toggle-state"], "on",
    "dismissing the hint does not roll back our own state")
})

test("输入栏开关：官方协作开关打开后琥珀点自动消失", async (t) => {
  const mounted = await mountInput(t, {
    sessionId: "s-dot-sync",
    session: { enabled: false, overridden: false },
    sessionPost: { ok: true, sessionId: "s-dot-sync", enabled: true, overridden: true, teamMode: false },
  })
  await toggleOf(mounted.tree).props.onClick()
  await flush()
  let tree = await mounted.render()
  assert.equal(attrCount(tree, "data-dsh-leader-team-dot", "1"), 1, "dot marks the off official switch")

  mounted.server.enqueueSession({ ok: true, sessionId: "s-dot-sync", enabled: true, overridden: true, teamMode: true })
  const onVisible = globalThis.document.listeners.get("visibilitychange")
  assert.equal(typeof onVisible, "function", "the card watches for a return to the tab")
  onVisible()
  await flush()
  tree = await mounted.render()
  assert.equal(attrCount(tree, "data-dsh-leader-team-dot", "1"), 0, "dot clears once the official switch is on")
  assert.equal(attrCount(tree, "data-dsh-leader-team-hint", "1"), 0, "hint clears too")

  mounted.server.enqueueSession({ ok: true, sessionId: "s-dot-sync", enabled: true, overridden: true, teamMode: false })
  onVisible()
  await flush()
  tree = await mounted.render()
  assert.equal(attrCount(tree, "data-dsh-leader-team-dot", "1"), 1, "dot returns when the official switch turns off again")
})

test("输入栏开关：中文环境提示文案为中文", async (t) => {
  const mounted = await mountInput(t, {
    locale: "zh-CN",
    sessionId: "s-hint-zh",
    session: { enabled: false, overridden: false },
    sessionPost: { ok: true, sessionId: "s-hint-zh", enabled: true, overridden: true, teamMode: false },
  })
  await toggleOf(mounted.tree).props.onClick()
  await flush()
  const hint = oneAttr(await mounted.render(), "data-dsh-leader-team-hint", "1")
  assert.match(textOf(hint), /启用智能体团队协作/)
  assert.match(textOf(hint), /完整权限/)
})

test("输入栏开关：官方开关 true / null / 缺失时不弹提示", async (t) => {
  const cases = [
    { name: "true", post: { ok: true, enabled: true, overridden: true, teamMode: true } },
    { name: "null", post: { ok: true, enabled: true, overridden: true, teamMode: null } },
    { name: "absent", post: { ok: true, enabled: true, overridden: true } },
  ]
  for (const item of cases) {
    const sessionId = "s-hint-" + item.name
    const mounted = await mountInput(t, {
      sessionId,
      session: { enabled: false, overridden: false },
      sessionPost: Object.assign({ sessionId }, item.post),
    })
    await toggleOf(mounted.tree).props.onClick()
    await flush()
    const tree = await mounted.render()
    assert.equal(attrCount(tree, "data-dsh-leader-team-hint", "1"), 0, item.name + ": no hint")
    assert.equal(toggleOf(tree).props["data-dsh-leader-toggle-state"], "on")
  }
})

test("输入栏开关：ON→OFF 时不弹提示", async (t) => {
  const mounted = await mountInput(t, {
    sessionId: "s-hint-offclick",
    session: { enabled: true, overridden: false },
    sessionPost: { ok: true, sessionId: "s-hint-offclick", enabled: false, overridden: true, teamMode: false },
  })
  await toggleOf(mounted.tree).props.onClick()
  await flush()
  const tree = await mounted.render()
  assert.equal(attrCount(tree, "data-dsh-leader-team-hint", "1"), 0,
    "turning the plugin off never asks for the official switch")
  assert.equal(toggleOf(tree).props["data-dsh-leader-toggle-state"], "off")
})

/* —— 输入栏星标主题：设置页三选一、实机换皮、主题过场与音效（2026-12-20） —— */

test("主题设置卡：默认坍缩，四张同组单选；点选只写 starTheme 并即时广播", async (t) => {
  const events = windowEvents()
  const mounted = await mount(t, { windowExtra: events })
  const themeCardOf = (tree, id) => oneAttr(tree, "data-dsh-leader-theme-card", id)
  let ui = cardOf(mounted.tree, "ui")
  assert.equal(findAll(ui, (node) => node.props && node.props.role === "radiogroup").length, 1, "one theme radio group")
  assert.match(textOf(ui), /Collapse/)
  assert.match(textOf(ui), /Hacker/)
  assert.doesNotMatch(textOf(ui), /Advent|圣临/)
  assert.match(textOf(ui), /Overclock/)
  assert.doesNotMatch(textOf(ui), /牌王|Card King/)
  assert.match(textOf(ui), /Sovereign/)
  let cards = ["collapse", "advent", "overclock", "king"].map((id) => themeCardOf(mounted.tree, id))
  assert.deepEqual(cards.map((card) => radioOf(card).props.checked), [true, false, false, false], "default is Collapse")
  assert.deepEqual(cards.map((card) => radioOf(card).props.name), ["dsh-leader-star-theme", "dsh-leader-star-theme", "dsh-leader-star-theme", "dsh-leader-star-theme"])
  assert.equal(radioOf(cards[0]).props["aria-label"], "Collapse — In use")
  assert.equal(radioOf(cards[1]).props["aria-label"], "Hacker")
  assert.equal(attrCount(ui, "data-dsh-leader-theme-badge", "collapse"), 1)
  assert.equal(attrCount(ui, "data-dsh-leader-theme-badge", "advent"), 0)
  const previewsOf = (sourceTree, id) => findAll(themeCardOf(sourceTree, id), (node) => node.props && node.props["data-dsh-leader-theme-preview"])
  const previewHtmlOf = (sourceTree, id) => previewsOf(sourceTree, id)[0].props.dangerouslySetInnerHTML.__html
  // Each button shows exactly one state at a time: selected = ON preview, unselected = OFF.
  assert.equal(previewsOf(mounted.tree, "collapse").length, 1)
  assert.equal(previewsOf(mounted.tree, "collapse")[0].props["data-preview-state"], "on")
  assert.match(previewsOf(mounted.tree, "collapse")[0].props.className, /dsl-preview-box is-on/)
  assert.match(previewHtmlOf(mounted.tree, "collapse"), /^<img class="dsl-card-on-img"[^>]*src="data:image\/png;base64,/, "selected Collapse previews its coloured ON emblem")
  assert.doesNotMatch(previewHtmlOf(mounted.tree, "collapse"), /<svg/, "the OFF star is not shown next to the ON icon")
  assert.equal(previewsOf(mounted.tree, "advent").length, 1)
  assert.equal(previewsOf(mounted.tree, "advent")[0].props["data-preview-state"], "off")
  assert.match(previewHtmlOf(mounted.tree, "advent"), /^<svg class="dsl-card-svg dsl-hackglyph" viewBox="0 0 24 24" fill="none"[\s\S]*fill="currentColor" fill-rule="evenodd" d="M12 1\.7[\s\S]*class="ghost-pupils"[\s\S]*<circle cx="11\.55" cy="11\.15" r="1\.35"\/>/, "unselected Hacker shows only its minimal single-colour ghost glyph with cut-out eyes and currentColor pupils")
  assert.doesNotMatch(previewHtmlOf(mounted.tree, "advent"), /dsl-card-on-img/, "the coloured ON emblem is not shown at the same time")
  assert.doesNotMatch(previewHtmlOf(mounted.tree, "advent"), /dsl-hackmask-svg|dsl-prompt-svg|linearGradient|data:image|dsl-shield|shield/i, "the ghost OFF glyph is pure single-colour vector: no gradients, raster art, keyboard prompt or shield")
  assert.equal(previewsOf(mounted.tree, "overclock")[0].props["data-preview-state"], "off")
  assert.match(previewHtmlOf(mounted.tree, "overclock"), /dslBotMask|dsl-card-svg/, "unselected Overclock shows only its OFF blob")
  assert.doesNotMatch(previewHtmlOf(mounted.tree, "overclock"), /dsl-card-mask/)
  assert.equal(previewsOf(mounted.tree, "king").length, 1)
  assert.equal(previewsOf(mounted.tree, "king")[0].props["data-preview-state"], "off")
  assert.match(previewHtmlOf(mounted.tree, "king"), /^<svg class="dsl-card-svg dsl-kingglyph" viewBox="0 0 24 24" fill="none"[\s\S]*<path fill="currentColor" d="M12 3\.1[\s\S]*\/><\/svg>$/, "unselected Spade King shows only its minimal monochrome spade pip")
  assert.doesNotMatch(previewHtmlOf(mounted.tree, "king"), /<text|stroke="currentColor"|king-ace|letter/i, "the OFF spade carries no A letter or corner index")
  assert.doesNotMatch(previewHtmlOf(mounted.tree, "king"), /dsl-card-on-img|linearGradient|data:image/, "the coloured King badge is not shown next to the OFF glyph")
  const heard = []
  events.addEventListener("dsh-leader-star-theme", (event) => heard.push(event.detail.theme))

  mounted.server.enqueueConfig({ ok: true, config: { starTheme: "advent" }, errors: [] })
  await radioOf(cards[1]).props.onChange()
  await flush()
  let tree = await mounted.render()
  const calls = mounted.server.configCalls()
  assert.equal(calls.length, 1)
  assert.deepEqual(JSON.parse(calls[0].init.body), { starTheme: "advent" }, "theme save writes starTheme only")
  assert.equal(mounted.server.postSessionCalls().length, 0, "choosing a theme never writes /session")
  assert.deepEqual(heard, ["advent", "advent"], "optimistic broadcast, then reconciled broadcast from the saved config")
  assert.deepEqual(["collapse", "advent", "overclock", "king"].map((id) => radioOf(themeCardOf(tree, id)).props.checked), [false, true, false, false])
  assert.equal(attrCount(tree, "data-dsh-leader-theme-badge", "advent"), 1)
  assert.equal(attrCount(tree, "data-dsh-leader-theme-badge", "collapse"), 0)
  // After clicking Hacker, that button becomes the ON preview; the other two fall back to OFF only.
  assert.equal(previewsOf(tree, "advent")[0].props["data-preview-state"], "on")
  assert.match(previewsOf(tree, "advent")[0].props.className, /dsl-preview-box is-on/)
  assert.match(previewHtmlOf(tree, "advent"), /^<img class="dsl-card-on-img"[^>]*src="data:image\/png;base64,/, "clicking Hacker previews the coloured hooded-hacker emblem in the blue frame")
  assert.doesNotMatch(previewHtmlOf(tree, "advent"), /dsl-hackglyph|dsl-hackmask-svg|dsl-prompt-svg/, "its OFF minimal glyph is not mounted while the ON state is previewed")
  assert.equal(previewsOf(tree, "collapse")[0].props["data-preview-state"], "off")
  assert.match(previewHtmlOf(tree, "collapse"), /^<svg/, "Collapse returns to its OFF star once unselected")
  assert.doesNotMatch(previewHtmlOf(tree, "collapse"), /dsl-card-mask/)
  assert.equal(previewsOf(tree, "overclock")[0].props["data-preview-state"], "off")
  assert.doesNotMatch(previewHtmlOf(tree, "overclock"), /dsl-card-mask/)
  assert.equal(previewsOf(tree, "king")[0].props["data-preview-state"], "off")
  assert.match(previewHtmlOf(tree, "king"), /dsl-kingglyph/)

  mounted.server.enqueueConfig(new Error("nope"))
  await radioOf(themeCardOf(tree, "overclock")).props.onChange()
  await flush()
  tree = await mounted.render()
  assert.equal(radioOf(themeCardOf(tree, "advent")).props.checked, true, "failed save rolls back to the previous theme")
  assert.deepEqual(heard.slice(-2), ["overclock", "advent"], "rollback broadcasts the restored theme")
  assert.equal(oneAttr(tree, "data-dsh-leader-save-error", "ui").props.role, "alert")
  assert.equal(mounted.server.postSessionCalls().length, 0)
})

test("主题设置卡：点击预览开启图标时播放该主题的 ON 音效，一次点击只响一次", async (t) => {
  const fake = makeFakeAudio()
  const mounted = await mount(t, { windowExtra: { AudioContext: fake.FakeAudioContext } })
  const card = oneAttr(mounted.tree, "data-dsh-leader-theme-card", "overclock")
  const radio = radioOf(card)
  assert.equal(typeof radio.props.onClick, "function", "theme radio has a click handler for the preview sound")
  const before = fake.stats.oscillators
  radio.props.onClick()
  const afterClick = fake.stats.oscillators
  assert.ok(afterClick > before, "mouse click starts the Overclock ON voice immediately")
  mounted.server.enqueueConfig({ ok: true, config: { starTheme: "overclock" }, errors: [] })
  await radio.props.onChange()
  await flush()
  assert.equal(fake.stats.oscillators, afterClick, "the change event paired with that same click does not start a second voice")
  let tree = await mounted.render()
  assert.equal(oneAttr(tree, "data-dsh-leader-theme-preview", "overclock").props["data-preview-state"], "on", "clicked theme now previews its ON state")
  const callsBefore = mounted.server.configCalls().length
  const radioAgain = radioOf(oneAttr(tree, "data-dsh-leader-theme-card", "overclock"))
  const beforeAgain = fake.stats.oscillators
  radioAgain.props.onClick()
  assert.ok(fake.stats.oscillators > beforeAgain, "clicking the already selected theme replays its preview sound")
  assert.equal(mounted.server.configCalls().length, callsBefore, "replaying the sound never writes config again")
})

test("输入栏星标：/state.starTheme 决定实机主题，四套主题使用各自的图标与过场", async (t) => {
  for (const spec of [
    { theme: "advent", off: /^<span class="dsl-ico-layer dsl-ico-off"><svg class="dsl-svg dsl-hackglyph"/, on: /^<span class="dsl-ico-layer dsl-ico-on"><img class="dsl-on-img"[^>]*src="data:image\/png;base64,/, overlay: /class="dlb-svg"[\s\S]*class="dlb-main"[\s\S]*id="dlb-hood"/ },
    { theme: "overclock", off: /^<span class="dsl-ico-layer dsl-ico-off"><svg class="dsl-svg"/, on: /^<span class="dsl-ico-layer dsl-ico-on"><img class="dsl-on-img"[^>]*src="data:image\/png;base64,/, overlay: /dlb-strikes/ },
    { theme: "king", off: /^<span class="dsl-ico-layer dsl-ico-off"><svg class="dsl-svg dsl-kingglyph" viewBox="0 0 24 24" fill="none"/, on: /^<span class="dsl-ico-layer dsl-ico-on"><img class="dsl-on-img"[^>]*src="data:image\/png;base64,/, overlay: /class="dlb-svg"[\s\S]*class="dlb-main"[\s\S]*id="dlb-medal"[\s\S]*id="dlb-ruby"/ },
  ]) {
    const fake = makeFakeAudio()
    const mounted = await mountInput(t, {
      sessionId: "s-theme-" + spec.theme,
      state: Object.assign({}, STATE, { starTheme: spec.theme }),
      session: { enabled: false, overridden: false },
      sessionPost: { ok: true, sessionId: "s-theme-" + spec.theme, enabled: true, overridden: true, teamMode: true },
      windowExtra: { AudioContext: fake.FakeAudioContext },
    })
    const button = toggleOf(mounted.tree)
    assert.equal(button.props["data-dsh-leader-theme"], spec.theme)
    const icon = oneAttr(button, "data-dsh-leader-toggle-icon", spec.theme)
    const html = icon.props.dangerouslySetInnerHTML.__html
    assert.match(html, spec.off, spec.theme + " OFF artwork is present in the button")
    assert.doesNotMatch(html, /dsl-on-img|<img/, spec.theme + " ON artwork is not mounted while the button is OFF")
    if (spec.theme === "advent") {
      assert.match(html, /dsl-hackglyph" viewBox="0 0 24 24" fill="none"[\s\S]*fill="currentColor" fill-rule="evenodd" d="M12 1\.7[\s\S]*class="ghost-pupils"[\s\S]*<circle cx="11\.55" cy="11\.15" r="1\.35"\/>/, "Hacker OFF is the minimal single-colour ghost glyph with cut-out eyes and currentColor pupils")
      assert.doesNotMatch(html, /data:image|linearGradient|dsl-hackmask-svg|dsl-prompt-svg|M4\.6 6\.3 L10\.9 12/, "the OFF glyph is pure vector: no raster, gradient, keyboard prompt or old mask")
      assert.doesNotMatch(html, /dsl-angel-on|dsl-angel-off|dsl-sigil|#ffecbe|#f0c982|c48a45|dsl-shield|shield-base/i, "no archangel, gold disc or shield base remains in the Hacker icons")
    } else if (spec.theme === "overclock") {
      assert.doesNotMatch(html, /dsl-mono-mask|mask-image|dsl-on-img/, "no coloured ON image or monochrome mask is mounted while Overclock is OFF")
    } else {
      assert.match(html, /^<span class="dsl-ico-layer dsl-ico-off"><svg class="dsl-svg dsl-kingglyph" viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false"><path fill="currentColor" d="M12 3\.1[\s\S]*\/><\/svg><\/span>$/, "Spade King OFF is one solid single-colour spade pip with no lettering")
      assert.doesNotMatch(html, /<text|<g|stroke=|data:image|linearGradient|dsl-card-on-img|<img/, "the OFF glyph is pure single-path vector and never shows the coloured King badge or an A letter")
    }
    const before = fake.stats.oscillators
    await button.props.onClick()
    await flush()
    const doc = globalThis.document
    assert.equal(doc.body.children.length, 1, spec.theme + " mounts one overlay")
    const root = doc.body.children[0]
    assert.equal(root.className, "dlb")
    assert.equal(root.getAttribute("data-dsh-leader-theme"), spec.theme)
    assert.match(root.innerHTML, spec.overlay)
    assert.match(root.innerHTML, /<div class="dlb-title en">Multi-agent mode<\/div>/)
    const styles = doc.injected.filter((node) => node.getAttribute && node.getAttribute("data-dsh-leader-burst") === "on")
    assert.equal(styles.length, 1, spec.theme + " overlay style is self-contained")
    assert.equal(styles[0].getAttribute("data-dsh-leader-theme"), spec.theme)
    assert.match(styles[0].textContent, /prefers-reduced-motion/)
    if (spec.theme === "advent") {
      assert.match(root.innerHTML, /class="dlb-svg"[\s\S]*class="dlb-main"[\s\S]*id="dlb-ring"[\s\S]*id="dlb-hood"[\s\S]*id="dlb-face"/, "Hacker ON draws the hooded hacker inline: broken neon halo, indigo hood and void face")
      assert.match(root.innerHTML, /id="dlb-ice"[\s\S]*id="dlb-shield"/, "the ice laptop and its warning shield gradients ship inline")
      assert.match(root.innerHTML, /class="hk-bar hk-barL"[\s\S]*class="hk-bar hk-barR"/, "glitch bars carry slide-in classes for the reveal")
      assert.match(root.innerHTML, /class="dlb-sparks">[\s\S]*class="dlb-sp"/, "16 radial sparks surround the emblem like the other two themes")
      assert.match(root.innerHTML, /class="dlb-rings"[\s\S]*class="dlb-scan"/, "expanding rings and one scan sweep ship with the Hacker animation")
      assert.doesNotMatch(root.innerHTML, /data:image|<img|hk-col|dlb-matrix|dlb-prompt|hk-wing|hk-core|hk-angel|archangel|sword|dlb-strikes|dlb-hackmask/i, "no raster art, code rain, terminal prompt, wings or archangel imagery in the Hacker overlay")
      assert.match(styles[0].textContent, /background:radial-gradient\(ellipse at 50% 44%,rgba\(26,20,74,\.86\) 0%,rgba\(10,12,42,\.94\) 52%,rgba\(3,5,16,\.97\) 100%\)/, "Hacker ON veil is a translucent indigo-to-midnight radial wash")
      assert.match(styles[0].textContent, /@keyframes dlbMain\{[\s\S]*scale\(\.04\) rotate\(-18deg\)[\s\S]*scale\(1\.12\) rotate\(2deg\)/, "emblem charges up from a spark and bursts with overshoot")
      assert.match(styles[0].textContent, /@keyframes dlbRing\{[\s\S]*scale\(\.12\)[\s\S]*scale\(4\.2\)/, "three concentric rings expand outward")
      assert.match(styles[0].textContent, /@keyframes dlbJitter/, "a brief digital jitter accents the reveal")
      assert.match(styles[0].textContent, /@keyframes dlbSpark\{[\s\S]*translateY\(-240px\)/, "radial sparks fly outward")
      assert.match(styles[0].textContent, /@keyframes hkBarL\{[\s\S]*translateX\(-70px\)[\s\S]*@keyframes hkBarR\{[\s\S]*translateX\(70px\)/, "glitch bars slide in from both sides during the burst")
      assert.doesNotMatch(styles[0].textContent, /hkRain|hkEmblemIn|dlb-matrix|hkGlitch|asc-backplate|asc-disc|#19345b|rgba\(89,56,27|hkWing|hkCoreIn/, "terminal code rain and old gold/archangel/wing styling are gone")
    } else if (spec.theme === "king") {
      assert.match(root.innerHTML, /id="dlb-gold"[\s\S]*id="dlb-red"[\s\S]*id="dlb-skin"[\s\S]*id="dlb-ruby"/, "Spade King ON draws the royal court badge inline with gold, crimson, skin and ruby gradients")
      assert.match(root.innerHTML, /id="dlb-ring"[\s\S]*class="dlb-shine"/, "royal seal ring and crown-shine sweep ship with the King animation")
      assert.match(root.innerHTML, /class="dlb-sparks">[\s\S]*class="dlb-sp"/, "16 radial sparks surround the King badge")
      assert.doesNotMatch(root.innerHTML, /data:image|<img|hk-col|dlb-matrix|dlb-prompt|asc-backplate|dlb-strikes|archangel|angel/i, "no raster art, code rain, terminal prompt, archangel or previous knight-helmet imagery in the King overlay")
      assert.match(styles[0].textContent, /background:radial-gradient\(ellipse at 50% 44%,rgba\(60,20,72,\.88\) 0%,rgba\(30,10,44,\.95\) 52%,rgba\(10,4,18,\.98\) 100%\)/, "King ON veil is a translucent royal plum-to-night radial wash")
      assert.match(styles[0].textContent, /@keyframes dlbMain\{[\s\S]*scale\(\.04\) rotate\(-10deg\)[\s\S]*scale\(1\.12\) rotate\(1\.5deg\)/, "King emblem charges up from a spark and bursts with a regal overshoot")
      assert.match(styles[0].textContent, /@keyframes dlbRing\{[\s\S]*scale\(\.12\)[\s\S]*scale\(4\.3\)/, "three concentric royal rings expand outward")
      assert.match(styles[0].textContent, /@keyframes dlbShine\{[\s\S]*translateX\(-190px\)[\s\S]*translateX\(190px\)/, "a crown-shine sweep crosses the badge during the burst")
      assert.match(styles[0].textContent, /@keyframes dlbSpark\{[\s\S]*translateY\(-250px\)/, "radial sparks fly outward")
    }
    const veilRules = styles[0].textContent.match(/\.(?:dlb|dlo)-veil\{[^}]+\}/g) || []
    assert.ok(veilRules.length >= 1, spec.theme + " veil rule ships with the overlay")
    for (const rule of veilRules) assert.match(rule, /rgba\(/, spec.theme + " full-screen veil keeps translucency")
    assert.doesNotMatch(styles[0].textContent, /backdrop-filter|brightness\(\.6\)/, spec.theme + " full-screen background transparency is left untouched")
    assert.ok(fake.stats.oscillators > before, spec.theme + " sound builds real Web Audio oscillators")
    const tree = await mounted.render()
    assert.equal(toggleOf(tree).props["data-dsh-leader-toggle-state"], "on")
    assert.equal(toggleOf(tree).props["data-dsh-leader-theme"], spec.theme)
    const onHtml = oneAttr(toggleOf(tree), "data-dsh-leader-toggle-icon", spec.theme).props.dangerouslySetInnerHTML.__html
    assert.match(onHtml, spec.on, spec.theme + " ON renders its coloured badge image after the state flips")
    assert.notEqual(onHtml, html, spec.theme + " ON and OFF icons must not be identical")
    assert.doesNotMatch(onHtml, /dsl-ico-off/, spec.theme + " OFF glyph is gone from the DOM after switching ON")
    mounted.client.runtime.unmount()
    assert.equal(globalThis.document.body.children.length, 0, "unmount clears the theme overlay")
  }
})

test("黑客关闭过场：冷灰蓝单色幽灵去饱和内收缩没，不是终端绿或故障切片", async (t) => {
  const mounted = await mountInput(t, {
    sessionId: "s-hacker-off",
    locale: "zh-CN",
    state: Object.assign({}, STATE, { starTheme: "advent" }),
    session: { enabled: true, overridden: true },
    sessionPost: { ok: true, sessionId: "s-hacker-off", enabled: false, overridden: true, teamMode: true },
  })
  await toggleOf(mounted.tree).props.onClick()
  await flush()
  const doc = globalThis.document
  assert.equal(doc.body.children.length, 1)
  const root = doc.body.children[0]
  assert.equal(root.className, "dlo")
  assert.equal(root.getAttribute("data-dsh-leader-theme"), "advent")
  assert.match(root.innerHTML, /class="dlo-svg"[\s\S]*class="dlo-main"[\s\S]*fill="currentColor" fill-rule="evenodd" d="M12 1\.7[\s\S]*class="ghost-pupils"[\s\S]*<circle cx="11\.55" cy="11\.15" r="1\.35"\/>/, "OFF shows the simplified single-colour ghost with cut-out eyes and currentColor pupils")
  assert.match(root.innerHTML, /<div class="dlo-title">主智能体模式<\/div>/)
  assert.match(root.innerHTML, /仅主智能体运行 · 不派发子智能体/)
  assert.doesNotMatch(root.innerHTML, /<img|data:image|dlo-prompt|dlo-chev|dlo-cursor|dlb-matrix|hk-col|dlb-note/i, "OFF overlay is pure vector with no raster art, terminal prompt, code rain or note pill")
  const styles = doc.injected.filter((node) => node.getAttribute && node.getAttribute("data-dsh-leader-burst") === "off")
  assert.equal(styles.length, 1)
  const css = styles[0].textContent
  assert.match(css, /\.dlo-veil\{[^}]*background:radial-gradient\(ellipse at 50% 44%,rgba\(15,20,34,\.66\) 0%,rgba\(7,10,19,\.86\) 55%,rgba\(3,5,10,\.93\) 100%\)/, "OFF veil is neutral cold ink, not theme-colour neon")
  assert.match(css, /\.dlo-svg\{[^}]*color:#94A3B8/, "OFF glyph uses the same desaturated slate-blue as the other two OFF overlays")
  assert.match(css, /@keyframes dloGhost\{[\s\S]*scale\(1\.22\)[\s\S]*scale\(\.62\)[\s\S]*scale\(\.12\)/, "ghost appears, looks around, then contracts inward and vanishes")
  assert.match(css, /@keyframes ghostLook\{[\s\S]*translateX\(-\.65px\)[\s\S]*translateX\(\.75px\)/, "pupils glance left and right before the collapse")
  assert.match(css, /@keyframes dloRing\{[\s\S]*scale\(2\.2\)[\s\S]*scale\(\.08\)/, "outer ring contracts inward in step with the glyph")
  assert.doesNotMatch(css, /hkRain|dlb-matrix|dlo-prompt|dlo-chev|dlo-cursor|dloGlyph|rgba\(8,40,30|rgba\(8,44,32/, "old terminal-green scanline/glitch and previous hood OFF styling are gone")
})

test("输入栏星标：设置页广播主题后立即换皮，不重写会话状态，非法主题被忽略", async (t) => {
  const events = windowEvents()
  const mounted = await mountInput(t, {
    sessionId: "s-live-theme",
    state: Object.assign({}, STATE, { starTheme: "collapse" }),
    session: { enabled: true, overridden: true },
    windowExtra: events,
  })
  let button = toggleOf(mounted.tree)
  assert.equal(button.props["data-dsh-leader-theme"], "collapse")
  events.dispatchEvent({ type: "dsh-leader-star-theme", detail: { theme: "advent" } })
  button = toggleOf(await mounted.render())
  assert.equal(button.props["data-dsh-leader-theme"], "advent")
  assert.equal(button.props["data-dsh-leader-toggle-state"], "on", "ON/OFF state is untouched by the theme change")
  const adventHtml = oneAttr(button, "data-dsh-leader-toggle-icon", "advent").props.dangerouslySetInnerHTML.__html
  assert.match(adventHtml, /^<span class="dsl-ico-layer dsl-ico-on"><img class="dsl-on-img"[^>]*src="data:image\/png;base64,/, "Hacker ON renders the coloured hooded-hacker badge image")
  assert.doesNotMatch(adventHtml, /dsl-ico-off|dsl-hackglyph/, "the OFF glyph is not mounted while the button is ON")
  events.dispatchEvent({ type: "dsh-leader-star-theme", detail: { theme: "overclock" } })
  button = toggleOf(await mounted.render())
  assert.equal(button.props["data-dsh-leader-theme"], "overclock")
  assert.match(oneAttr(button, "data-dsh-leader-toggle-icon", "overclock").props.dangerouslySetInnerHTML.__html, /dsl-ico-on"><img class="dsl-on-img"[^>]*src="data:image\/png;base64,/)
  events.dispatchEvent({ type: "dsh-leader-star-theme", detail: { theme: "king" } })
  button = toggleOf(await mounted.render())
  assert.equal(button.props["data-dsh-leader-theme"], "king")
  assert.match(oneAttr(button, "data-dsh-leader-toggle-icon", "king").props.dangerouslySetInnerHTML.__html, /dsl-ico-on"><img class="dsl-on-img"[^>]*src="data:image\/png;base64,/, "Spade King ON renders the coloured King badge image")
  events.dispatchEvent({ type: "dsh-leader-star-theme", detail: { theme: "bogus" } })
  button = toggleOf(await mounted.render())
  assert.equal(button.props["data-dsh-leader-theme"], "king", "invalid theme names are ignored")
  assert.equal(mounted.server.postSessionCalls().length, 0, "theme switching never writes /session")
  assert.equal(mounted.server.configCalls().length, 0)
})

/* —— 输入栏交互重构：全屏过场与双触发音（2026-12-16） —— */

test("主题更新提示：版本变化后显示一次，文案说明新增四套主题，点击跳转设置页并记录已读版本", async (t) => {
  const calls = []
  const navigation = {
    entries: (name) => (name === "main" ? [{
      options: { key: "plugins" },
      store: { create: () => ({ actions: {
        setTab: (tab) => calls.push(["setTab", tab]),
        setView: (view) => calls.push(["setView", view]),
      } }) },
    }] : []),
    layout: { selectPanel: (id) => calls.push(["selectPanel", id]) },
  }
  const pluginNavigation = { openList: () => calls.push(["openList"]) }
  const mounted = await mountInput(t, {
    sessionId: "s-theme-notice",
    state: Object.assign({}, STATE, { pluginVersion: "0.6.3", themeNoticeVersion: "0.6.2" }),
    session: { enabled: false, overridden: false },
    pluginNavigation,
    navigation,
  })
  let tree = mounted.tree
  let notice = oneAttr(tree, "data-dsh-leader-theme-notice", "1")
  assert.ok(notice, "a newer plugin version shows the update notice")
  assert.equal(notice.props.role, "status")
  assert.match(textOf(notice), /Theme update/)
  assert.match(textOf(notice), /Four themes are now available — set them up in one place on the settings page\./)
  assert.match(textOf(notice), /Open settings/)
  const action = oneAttr(notice, "data-dsh-leader-theme-notice-action", "1")
  assert.equal(typeof action.props.onClick, "function", "notice action is a real button")
  mounted.server.enqueueConfig({ ok: true, config: { themeNoticeVersion: "0.6.3" }, errors: [] })
  action.props.onClick()
  assert.deepEqual(calls, [["setTab", "installed"], ["setView", { kind: "package", name: "dsh-leader" }], ["selectPanel", "plugins"]], "without openBundle, clicking the notice falls back to the dsh-leader package detail page")
  await flush()
  assert.equal(mounted.server.configCalls().length, 1, "seen version is written back through config")
  assert.deepEqual(JSON.parse(mounted.server.configCalls()[0].init.body), { themeNoticeVersion: "0.6.3" })
  tree = await mounted.render()
  assert.equal(attrCount(tree, "data-dsh-leader-theme-notice", "1"), 0, "notice disappears after the action")
  mounted.client.runtime.unmount()

  const again = await mountInput(t, {
    sessionId: "s-theme-notice-2",
    state: Object.assign({}, STATE, { pluginVersion: "0.6.3", themeNoticeVersion: "0.6.3" }),
    session: { enabled: false, overridden: false },
  })
  assert.equal(attrCount(again.tree, "data-dsh-leader-theme-notice", "1"), 0, "same version: once seen it never shows again")

  const nextRelease = await mountInput(t, {
    sessionId: "s-theme-notice-3",
    state: Object.assign({}, STATE, { pluginVersion: "0.6.4", themeNoticeVersion: "0.6.3" }),
    session: { enabled: false, overridden: false },
  })
  assert.equal(attrCount(nextRelease.tree, "data-dsh-leader-theme-notice", "1"), 1, "a later version bump shows the notice again")
})

test("主题更新提示：宿主提供 pluginNavigation.openBundle 时优先走公开接口直达 dsh-leader 详情页", async (t) => {
  const calls = []
  const mounted = await mountInput(t, {
    sessionId: "s-theme-notice-openbundle",
    state: Object.assign({}, STATE, { pluginVersion: "0.6.3", themeNoticeVersion: "" }),
    session: { enabled: false, overridden: false },
    pluginNavigation: {
      openList: () => calls.push(["openList"]),
      openBundle: (name) => calls.push(["openBundle", name]),
    },
  })
  const notice = oneAttr(mounted.tree, "data-dsh-leader-theme-notice", "1")
  const action = oneAttr(notice, "data-dsh-leader-theme-notice-action", "1")
  mounted.server.enqueueConfig({ ok: true, config: { themeNoticeVersion: "0.6.3" }, errors: [] })
  action.props.onClick()
  await flush()
  assert.deepEqual(calls, [["openBundle", "dsh-leader"]], "clicking the notice opens the dsh-leader bundle detail page through the documented pluginNavigation API")
})

test("主题更新提示：点关闭也记为已读，不影响插件开关与配置", async (t) => {
  const mounted = await mountInput(t, {
    sessionId: "s-theme-notice-close",
    state: Object.assign({}, STATE, { pluginVersion: "0.6.3", themeNoticeVersion: "" }),
    session: { enabled: false, overridden: false },
  })
  const notice = oneAttr(mounted.tree, "data-dsh-leader-theme-notice", "1")
  const close = oneAttr(notice, "data-dsh-leader-theme-notice-close", "1")
  mounted.server.enqueueConfig({ ok: true, config: { themeNoticeVersion: "0.6.3" }, errors: [] })
  close.props.onClick()
  await flush()
  const tree = await mounted.render()
  assert.equal(attrCount(tree, "data-dsh-leader-theme-notice", "1"), 0)
  assert.equal(mounted.server.configCalls().length, 1)
  assert.deepEqual(JSON.parse(mounted.server.configCalls()[0].init.body), { themeNoticeVersion: "0.6.3" })
  assert.equal(mounted.server.postSessionCalls().length, 0, "dismissing the notice never touches plugin state")
})

test("坍缩开启过场：黑洞核心是明亮能量漩涡，含径向爆发、双螺旋吸积臂与紧凑事件视界", async (t) => {
  const mounted = await mountInput(t, {
    sessionId: "s-collapse-energy",
    session: { enabled: false, overridden: false },
    sessionPost: { ok: true, sessionId: "s-collapse-energy", enabled: true, overridden: true, teamMode: true },
  })
  await toggleOf(mounted.tree).props.onClick()
  await flush()
  const root = globalThis.document.body.children[0]
  assert.equal(root.getAttribute("data-dsh-leader-theme"), "collapse")
  const html = root.innerHTML
  assert.match(html, /id="nova-dlb-coreClip"/, "core burst is clipped to the event heart")
  assert.match(html, /id="nova-dlb-flare"/, "white-hot plasma flare gradient ships inside the core")
  assert.match(html, /id="nova-dlb-armGold"[\s\S]*id="nova-dlb-armCyan"/, "gold and cyan accretion arms are defined")
  assert.match(html, /stroke="url\(#nova-dlb-armGold\)"[\s\S]*stroke="url\(#nova-dlb-armCyan\)"/, "both spiral arms are drawn around the horizon")
  assert.match(html, /r="16" fill="#05021C" stroke="#8FF6FF" stroke-width="4\.2"/, "a compact dark event horizon keeps the black-hole read")
  assert.ok((html.match(/opacity="\.96"\/>/g) || []).length >= 14, "radial energy spikes burst from the hot centre")
  assert.match(html, /fill="#FFD84A" opacity="\.96"\/>/, "burst spikes use warm gold")
  assert.match(html, /fill="#FFF2A6" opacity="\.96"\/>/, "burst spikes use pale gold highlights")
  assert.doesNotMatch(html, /fill="#C8FCFF" opacity="\.96"/, "burst spikes never use cyan/blue")
  mounted.client.runtime.unmount()
})

test("主题更新提示：新装用户没有已读字段、老用户带着旧版本已读值，升级到新版本后都会提示一次", async (t) => {
  // 新装：配置里从未写过 themeNoticeVersion（/state 里该字段缺失或为空）
  const fresh = await mountInput(t, {
    sessionId: "s-theme-notice-fresh",
    state: Object.assign({}, STATE, { pluginVersion: "0.7.0", themeNoticeVersion: "" }),
    session: { enabled: false, overridden: false },
  })
  const freshNotice = oneAttr(fresh.tree, "data-dsh-leader-theme-notice", "1")
  assert.ok(freshNotice, "fresh install shows the update notice once")
  assert.match(textOf(freshNotice), /Theme update/)
  fresh.server.enqueueConfig({ ok: true, config: { themeNoticeVersion: "0.7.0" }, errors: [] })
  oneAttr(freshNotice, "data-dsh-leader-theme-notice-close", "1").props.onClick()
  await flush()
  assert.deepEqual(JSON.parse(fresh.server.configCalls()[0].init.body), { themeNoticeVersion: "0.7.0" })
  assert.equal(attrCount(await fresh.render(), "data-dsh-leader-theme-notice", "1"), 0, "fresh install never sees it again for the same version")

  // 升级：老用户之前已读过旧版本，新版本号一到就再提示一次
  const upgraded = await mountInput(t, {
    sessionId: "s-theme-notice-upgrade",
    state: Object.assign({}, STATE, { pluginVersion: "0.7.0", themeNoticeVersion: "0.6.2" }),
    session: { enabled: true, overridden: true },
  })
  const upNotice = oneAttr(upgraded.tree, "data-dsh-leader-theme-notice", "1")
  assert.ok(upNotice, "upgrading users see the notice for the new version")
  upgraded.server.enqueueConfig({ ok: true, config: { themeNoticeVersion: "0.7.0" }, errors: [] })
  oneAttr(upNotice, "data-dsh-leader-theme-notice-close", "1").props.onClick()
  await flush()
  assert.deepEqual(JSON.parse(upgraded.server.configCalls()[0].init.body), { themeNoticeVersion: "0.7.0" })
  assert.equal(attrCount(await upgraded.render(), "data-dsh-leader-theme-notice", "1"), 0, "after reading 0.7.0 the same version stays quiet")
})

function makeFakeAudio() {
  const stats = { oscillators: 0, buffers: 0, contexts: 0, panners: 0, compressors: 0, convolvers: 0 }
  const param = () => new Proxy({ value: 0 }, {
    get(target, key) {
      if (key in target) return target[key]
      return () => {}
    },
    set(target, key, value) { target[key] = value; return true },
  })
  const node = () => {
    const target = { connect() {}, disconnect() {}, start() {}, stop() {}, type: "", buffer: null }
    return new Proxy(target, {
      get(t, key) { if (key in t) return t[key]; return param() },
      set(t, key, value) { t[key] = value; return true },
    })
  }
  class FakeAudioContext {
    constructor() { stats.contexts++; this.currentTime = 0; this.sampleRate = 8000; this.state = "running"; this.destination = {} }
    createOscillator() { stats.oscillators++; return node() }
    createGain() { return node() }
    createBiquadFilter() { return node() }
    createConvolver() { stats.convolvers++; return node() }
    createStereoPanner() { stats.panners++; return node() }
    createDynamicsCompressor() { stats.compressors++; return node() }
    createBuffer(channels, length) {
      const data = Array.from({ length: channels }, () => new Float32Array(length))
      return { getChannelData: (channel) => data[channel] }
    }
    createBufferSource() { stats.buffers++; return node() }
    resume() { return Promise.resolve() }
  }
  return { FakeAudioContext, stats }
}

test("过场：开启成功后才挂全屏过场与自包含样式，卸载时清干净", async (t) => {
  const mounted = await mountInput(t, {
    sessionId: "s-burst",
    session: { enabled: false, overridden: false },
    sessionPost: { ok: true, sessionId: "s-burst", enabled: true, overridden: true, teamMode: false },
  })
  const doc = globalThis.document
  assert.equal(doc.body.children.length, 0, "no overlay before a click")
  await toggleOf(mounted.tree).props.onClick()
  await flush()
  assert.equal(doc.body.children.length, 1, "one overlay root on confirmed ON")
  const root = doc.body.children[0]
  assert.equal(root.className, "dlb")
  assert.equal(root.getAttribute("aria-hidden"), "true")
  assert.equal(root.getAttribute("role"), "presentation")
  assert.equal(root.getAttribute("data-dsh-leader-burst-root"), "on")
  assert.match(root.innerHTML, /<div class="dlb-title en">Multi-agent mode<\/div>/, "EN title inside the gold overlay")
  assert.match(root.innerHTML, /The lead orchestrates · Subagents run in parallel/)
  assert.match(root.innerHTML, /Also enable the official “Agent teamwork” switch for full permissions/)
  const burstStyles = doc.injected.filter((node) => node.getAttribute && node.getAttribute("data-dsh-leader-burst") === "on")
  assert.equal(burstStyles.length, 1, "overlay style carries the same marker")
  assert.ok(burstStyles[0].textContent.includes(".dlb-title"), "overlay CSS ships with the overlay")
  assert.ok(burstStyles[0].textContent.includes("prefers-reduced-motion"))
  const tree = await mounted.render()
  assert.equal(attrCount(tree, "data-dsh-leader-team-hint", "1"), 1, "team hint still shows when official teamwork is off")
  mounted.client.runtime.unmount()
  assert.equal(doc.body.children.length, 0, "unmount removes the overlay root")
  assert.equal(burstStyles[0].parentNode, null, "unmount removes the overlay style")
})

test("过场：切换失败回滚时不挂过场也不安排音频节点", async (t) => {
  const fake = makeFakeAudio()
  const mounted = await mountInput(t, {
    sessionId: "s-burst-fail",
    session: { enabled: false, overridden: false },
    sessionPost: new Error("network down"),
    windowExtra: { AudioContext: fake.FakeAudioContext },
  })
  await toggleOf(mounted.tree).props.onClick()
  await flush()
  assert.equal(globalThis.document.body.children.length, 0)
  assert.equal(globalThis.document.injected.filter((node) => node.getAttribute && node.getAttribute("data-dsh-leader-burst")).length, 0)
  assert.equal(fake.stats.oscillators, 0, "failed toggle never schedules sound oscillators")
  assert.equal(toggleOf(await mounted.render()).props["data-dsh-leader-toggle-state"], "off")
})

test("过场：关闭成功走银星收束样式，不带团队提醒条", async (t) => {
  const mounted = await mountInput(t, {
    sessionId: "s-burst-off",
    locale: "zh-CN",
    session: { enabled: true, overridden: false },
    sessionPost: { ok: true, sessionId: "s-burst-off", enabled: false, overridden: true, teamMode: false },
  })
  await toggleOf(mounted.tree).props.onClick()
  await flush()
  const doc = globalThis.document
  assert.equal(doc.body.children.length, 1)
  const root = doc.body.children[0]
  assert.equal(root.className, "dlo")
  assert.equal(root.getAttribute("data-dsh-leader-burst-root"), "off")
  assert.match(root.innerHTML, /<div class="dlo-title">主智能体模式<\/div>/)
  assert.match(root.innerHTML, /仅主智能体运行 · 不派发子智能体/)
  assert.doesNotMatch(root.innerHTML, /dlb-note/)
  const styles = doc.injected.filter((node) => node.getAttribute && node.getAttribute("data-dsh-leader-burst") === "off")
  assert.equal(styles.length, 1)
  const tree = await mounted.render()
  assert.equal(attrCount(tree, "data-dsh-leader-team-hint", "1"), 0)
})

test("音效：默认坍缩主题的 ON / OFF 由 Cosmic 音效模块真实起音", async (t) => {
  const fake = makeFakeAudio()
  const mountedOn = await mountInput(t, {
    sessionId: "s-sound-on",
    session: { enabled: false, overridden: false },
    windowExtra: { AudioContext: fake.FakeAudioContext },
  })
  await toggleOf(mountedOn.tree).props.onClick()
  await flush()
  const onOsc = fake.stats.oscillators
  assert.ok(onOsc > 50, "Collapse ON builds its full bell/pad/drone oscillator graph (got " + onOsc + ")")
  assert.ok(fake.stats.buffers > 0, "ON uses noise buffers / sources")
  assert.ok(fake.stats.panners > 0, "ON uses stereo panners")
  const mountedOff = await mountInput(t, {
    sessionId: "s-sound-off",
    session: { enabled: true, overridden: false },
    windowExtra: { AudioContext: fake.FakeAudioContext },
  })
  await toggleOf(mountedOff.tree).props.onClick()
  await flush()
  assert.ok(fake.stats.oscillators - onOsc >= 30, "Collapse OFF builds its multi-note falling bells, pads and drone (got " + (fake.stats.oscillators - onOsc) + ")")
})

test("团队提示气泡：颜色跟随宿主主题令牌，不留写死的暗底暗字", async (t) => {
  const mounted = await mountInput(t, {
    sessionId: "s-hint-theme",
    session: { enabled: false, overridden: false },
    sessionPost: { ok: true, sessionId: "s-hint-theme", enabled: true, overridden: true, teamMode: false },
  })
  await toggleOf(mounted.tree).props.onClick()
  await flush()
  const tree = await mounted.render()
  const hint = oneAttr(tree, "data-dsh-leader-team-hint", "1")
  const caret = oneAttr(hint, "data-dsh-leader-team-hint-caret", "1")
  assert.equal(hint.props.style.background, "var(--dsw-alias-bg-base, #FFFFFF)", "bubble background follows the host surface token")
  assert.equal(hint.props.style.color, "var(--dsw-alias-label-primary, inherit)")
  assert.equal(caret.props.style.background, "var(--dsw-alias-bg-base, #FFFFFF)", "caret uses the same surface as the bubble")
  assert.equal(caret.props.style.borderRight, "1px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.35))")
  const styles = [hint.props.style].concat(findAll(hint, (node) => node.props && node.props.style).map((node) => node.props.style))
  const flat = JSON.stringify(styles)
  assert.match(flat, /--dsw-alias-state-warn-label/, "title uses the warn label token")
  assert.match(flat, /--dsw-alias-state-warn-primary/, "marker uses the warn primary token")
  assert.doesNotMatch(flat, /#1C1713|#6B4426|#CFC2B2|#FFB07A|#E6E9F0|#8E97A8/, "no hard-coded dark-theme bubble palette remains")
  const dot = oneAttr(tree, "data-dsh-leader-team-dot", "1")
  assert.equal(dot.props.style.background, "var(--dsw-alias-state-warn-primary, #E08A2D)")
})
