import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const CLIENT = fileURLToPath(new URL("../client.js", import.meta.url))

/* /state 的基线：五门禁恰好落在 Standard 档（routeGate / routeModelCheck 为
   audit，其余三键 enforce），归档开着、复用窗口 15 分钟。 */
const STATE = {
  enabled: true,
  globalOverride: false,
  source: "override",
  lines: 42,
  selfExecCheck: "enforce",
  selfExecReadRun: "enforce",
  routeGate: "audit",
  routeModelCheck: "audit",
  dispatchCapMode: "enforce",
  dispatchModel: null,
  dispatchEffort: null,
  archiveOnComplete: true,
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
    head: { appendChild: (node) => { document.injected.push(node) } },
    createElement: () => ({}),
    getElementById: () => null,
  }
  return document
}

function loadClient(document, locale = "en") {
  const source = readFileSync(CLIENT, "utf8")
  let captured = null
  const windowStub = { __ModuleLoader__: { load: (module) => { captured = module } } }
  new Function("window", source)(windowStub)
  assert.equal(captured && captured.id, "dsh-leader", "client bundle registers itself")

  const runtime = createRuntime()
  const module = captured.factory((name) => {
    if (name === "react") return runtime.React
    throw new Error("unexpected require: " + name)
  })
  const slots = {}
  module.apply({
    locale: {
      getSnapshot: () => ({ active: locale, locales: ["en", locale], revision: 1 }),
      subscribe: () => () => {},
    },
    slots: {
      inject: (name, callback) => {
        const registered = callback()
        slots[name] = registered.component
      },
      register: (meta, component) => ({ meta, component }),
    },
  })
  return { runtime, slots, injected: document.injected }
}

function setupClient(t, options = {}) {
  const document = createDocumentStub()
  const previousDocument = globalThis.document
  globalThis.document = document
  let client
  try {
    client = loadClient(document, options.locale)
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
const modelsSelectOf = (tree) => oneAttr(tree, "data-dsh-leader-model", "select")
const optsOf = (node) => findAll(node, (item) => item.type === "option")
const optgroupsOf = (node) => findAll(node, (item) => item.type === "optgroup")
const optionValuesOf = (node) => optsOf(node).map((item) => item.props.value)
const optionLabelsOf = (node) => optsOf(node).map(textOf)
const tagTextOf = (row) => {
  const tags = findAll(row, (node) => node.type === "span" && node.props.style && node.props.style.height === 20)
  return tags.length > 0 ? textOf(tags[0]) : ""
}
const gateOf = (card, key) => oneAttr(card, "data-dsh-leader-gate", key)
const tierLabelOf = (card, tier) => oneAttr(card, "data-dsh-leader-tier", tier)
const radioOf = (label) => findAll(label, (node) => node.type === "input" && node.props.type === "radio")[0]
const switchInputOf = (card) => findAll(oneAttr(card, "data-dsh-leader-archive", "switch"), (node) => node.type === "input")[0]
const windowInputOf = (card) => oneAttr(card, "data-dsh-leader-window", "input")

const DETAIL_PROPS = { subject: { kind: "item", id: "dsh-leader" } }

/* One mount + one server per test. render() re-renders with the same props. */
async function mount(t, options = {}) {
  const server = serveApi(t, options)
  const client = setupClient(t, { locale: options.locale })
  const render = () => client.runtime.render(client.slots["plugins.detail.section"], DETAIL_PROPS)
  const tree = await render()
  return { server, runtime: client.runtime, slots: client.slots, injected: client.injected, tree, render }
}

/* —— 页面注册与卡片顺序 —— */

test("插件详情页：只注册 plugins.detail.section，状态卡 + 四张配置卡按原型顺序", async (t) => {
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
    ["concurrency", "model", "governance", "archive"],
  )
  assert.equal(findAll(tree, (node) => node.props && node.props["data-dsh-leader-status"] === "readonly").length, 0, "readonly status card is gone")
  assert.equal(findAll(tree, (node) => node.props && node.props["data-dsh-leader-groups"] === "grid").length, 0, "no status group DOM")

  const cards = cardsOf(tree)
  assert.equal(cards.length, 4, "four writable control cards, no readonly status card")
  assert.equal(textOf(cardOf(tree, "model")).includes("Subagent Model"), true)
  assert.equal(textOf(cardOf(tree, "governance")).includes("Governance Strength"), true)
  assert.equal(textOf(cardOf(tree, "archive")).includes("Archive"), true)
  assert.equal(textOf(cardOf(tree, "concurrency")).includes("Agent Count Limit"), true)
  // Boss 定稿：滑杆卡必须在模型卡正上方。
  const cardNames = cardsOf(tree).map((card) => card.props["data-dsh-leader-card"])
  assert.ok(cardNames.indexOf("concurrency") < cardNames.indexOf("model"), "slider card sits above model card")
})

test("插件详情页：非 dsh-leader 主体不渲染任何内容", async (t) => {
  serveApi(t)
  const client = setupClient(t)
  const tree = await client.runtime.render(client.slots["plugins.detail.section"], {
    subject: { kind: "item", id: "another-plugin" },
  })
  assert.equal(tree, null)
})

test("状态卡：只读信息区整块移除，刷新入口仍在并发卡标题行", async (t) => {
  const mounted = await mount(t)
  assert.equal(attrCount(mounted.tree, "data-dsh-leader-groups", "grid"), 0, "no status groups")
  assert.equal(attrCount(mounted.tree, "data-dsh-leader-status", "readonly"), 0, "no status shell")
  assert.doesNotMatch(textOf(mounted.tree), /Leader Contract|Read-only status|Contract injection/)
  const refresh = oneAttr(mounted.tree, "data-dsh-leader-refresh", "refresh")
  assert.equal(refresh.type, "button")
  assert.equal(refresh.props.disabled, false)
  const conc = cardOf(mounted.tree, "concurrency")
  assert.equal(findAll(conc, (node) => node.props && node.props["data-dsh-leader-refresh"] === "refresh").length, 1, "refresh lives in the concurrency card")
})

/* —— 卡 1：子代理模型 —— */

test("卡1：提示横幅、Inherit 置顶、按 provider 分组、倍率仅宿主给时显示", async (t) => {
  const mounted = await mount(t)
  const card = cardOf(mounted.tree, "model")

  assert.match(textOf(card), /Parallel subagents finish faster/)
  assert.match(textOf(card), /expensive model for the leader/)
  assert.match(textOf(card), /cheap model for the subagents/)

  const select = modelsSelectOf(card)
  assert.equal(select.type, "select")
  assert.deepEqual(optionValuesOf(select), ["", "provider-a/model-x", "provider-b/model-y", "provider-b/model-z"])
  assert.equal(optionLabelsOf(select)[0], "Inherit leader", "Inherit leader is pinned first")
  assert.equal(select.props.value, "", "nothing is overridden by default")

  const groups = optgroupsOf(select)
  assert.deepEqual(groups.map((group) => group.props.label), ["provider-a", "provider-b"], "grouped by provider")
  assert.deepEqual(optsOf(groups[0]).map(textOf), ["model-x · 0.28×"], "multiplier rides the option when the host gives one")
  assert.deepEqual(optsOf(groups[1]).map(textOf), ["model-y", "model-z"], "no multiplier -> no rate")
})

test("卡1：模型继承时显示「跟随主模型当前等级」，没有档位控件", async (t) => {
  const mounted = await mount(t)
  const card = cardOf(mounted.tree, "model")
  assert.equal(attrCount(card, "data-dsh-leader-effort", "seg"), 0)
  const inherit = oneAttr(card, "data-dsh-leader-effort-state", "inherit")
  assert.match(textOf(inherit), /Follow the leader's current effort level/)
  assert.equal(findAll(card, (node) => node.type === "input").length, 0, "no control while inheriting")
})

test("卡1：选中模型按自己的声明渲染思考等级；未声明则隐藏该行", async (t) => {
  const declared = await mount(t, { state: Object.assign({}, STATE, { dispatchModel: "provider-a/model-x" }) })
  const card = cardOf(declared.tree, "model")
  const seg = oneAttr(card, "data-dsh-leader-effort", "seg")
  assert.deepEqual(
    findAll(seg, (node) => node.props && node.props["data-dsh-leader-effort-option"]).map(textOf),
    ["Inherit leader effort", "low", "high"],
    "options come from the model declaration, not a hard-coded list",
  )
  const checked = findAll(seg, (node) => node.type === "input" && node.props.checked)
  assert.equal(checked.length, 1)
  assert.equal(checked[0].props.value, "", "inherit is the stored default")

  const undeclared = await mount(t, { state: Object.assign({}, STATE, { dispatchModel: "provider-b/model-z" }) })
  const undeclaredCard = cardOf(undeclared.tree, "model")
  assert.equal(attrCount(undeclaredCard, "data-dsh-leader-row", "effort"), 0, "no effort row without a declaration")
  assert.equal(attrCount(undeclaredCard, "data-dsh-leader-effort", "seg"), 0)
})

test("卡1：声明存在但档位为空时同样隐藏思考等级行", async (t) => {
  const mounted = await mount(t, {
    models: {
      models: [{ provider: "p", model: "m", id: "p/m", efforts: [], declared: true }],
      enabled: true,
      selectionDisabled: false,
      source: "host-service",
    },
    state: Object.assign({}, STATE, { dispatchModel: "p/m" }),
  })
  const card = cardOf(mounted.tree, "model")
  assert.equal(attrCount(card, "data-dsh-leader-row", "effort"), 0)
})

test("卡1：已存等级不在声明内 → 如实显示该档 + 提示", async (t) => {
  const mounted = await mount(t, {
    state: Object.assign({}, STATE, { dispatchModel: "provider-a/model-x", dispatchEffort: "xhigh" }),
  })
  const card = cardOf(mounted.tree, "model")
  const seg = oneAttr(card, "data-dsh-leader-effort", "seg")
  assert.deepEqual(
    findAll(seg, (node) => node.props && node.props["data-dsh-leader-effort-option"]).map(textOf),
    ["Inherit leader effort", "xhigh", "low", "high"],
    "the stored level stays visible even when the model does not declare it",
  )
  const checked = findAll(seg, (node) => node.type === "input" && node.props.checked)
  assert.equal(checked.length, 1)
  assert.equal(checked[0].props.value, "xhigh")
  const note = oneAttr(card, "data-dsh-leader-effort-note", "stored")
  assert.match(textOf(note), /xhigh/)
  assert.match(textOf(note), /not declared by the selected model/)
})

test("卡1：选择模型只 PATCH dispatchModel 一个键", async (t) => {
  const mounted = await mount(t)
  const select = modelsSelectOf(cardOf(mounted.tree, "model"))

  mounted.server.enqueueConfig({ ok: true, config: { dispatchModel: "provider-b/model-y" }, errors: [] })
  await select.props.onChange({ target: { value: "provider-b/model-y" } })
  await flush()
  let tree = await mounted.render()
  let calls = mounted.server.configCalls()
  assert.equal(calls.length, 1, "one PATCH per choice")
  assert.equal(calls[0].url, "/dsh-leader/api/config")
  assert.equal(calls[0].init.method, "PATCH")
  assert.equal(calls[0].init.headers["content-type"], "application/json")
  assert.deepEqual(JSON.parse(calls[0].init.body), { dispatchModel: "provider-b/model-y" })
  assert.equal(modelsSelectOf(cardOf(tree, "model")).props.value, "provider-b/model-y")

  mounted.server.enqueueConfig({ ok: true, config: { dispatchModel: null }, errors: [] })
  await modelsSelectOf(cardOf(tree, "model")).props.onChange({ target: { value: "" } })
  await flush()
  tree = await mounted.render()
  calls = mounted.server.configCalls()
  assert.equal(calls.length, 2)
  assert.deepEqual(JSON.parse(calls[1].init.body), { dispatchModel: null }, "clearing writes null")
  assert.equal(modelsSelectOf(cardOf(tree, "model")).props.value, "")
})

test("卡1：选择思考等级只 PATCH dispatchEffort 一个键", async (t) => {
  const mounted = await mount(t, { state: Object.assign({}, STATE, { dispatchModel: "provider-a/model-x" }) })
  let tree = await mounted.render()
  mounted.server.enqueueConfig({ ok: true, config: { dispatchEffort: "high" }, errors: [] })
  const high = oneAttr(cardOf(tree, "model"), "data-dsh-leader-effort-option", "high")
  await radioOf(high).props.onChange()
  await flush()
  tree = await mounted.render()

  let calls = mounted.server.configCalls()
  assert.equal(calls.length, 1)
  assert.deepEqual(JSON.parse(calls[0].init.body), { dispatchEffort: "high" })
  assert.equal(findAll(cardOf(tree, "model"), (node) => node.type === "input" && node.props.checked)[0].props.value, "high")

  mounted.server.enqueueConfig({ ok: true, config: { dispatchEffort: null }, errors: [] })
  await radioOf(oneAttr(cardOf(tree, "model"), "data-dsh-leader-effort-option", "inherit")).props.onChange()
  await flush()
  tree = await mounted.render()
  calls = mounted.server.configCalls()
  assert.equal(calls.length, 2)
  assert.deepEqual(JSON.parse(calls[1].init.body), { dispatchEffort: null }, "inherit clears the key to null")
})

test("卡1：allow-list 为空 → 模型行隐藏，指向官方设置", async (t) => {
  const mounted = await mount(t, { models: { models: [], enabled: true, selectionDisabled: false, source: "host-service" } })
  const card = cardOf(mounted.tree, "model")
  assert.equal(attrCount(card, "data-dsh-leader-model", "select"), 0, "no dead model dropdown")
  const note = oneAttr(card, "data-dsh-leader-model-note", "models")
  assert.match(textOf(note), /Allow the agent to choose models for subagents/)
  assert.match(textOf(note), /official setting/)
  assert.equal(findAll(mounted.tree, (node) => node.props.role === "alert").length, 0, "a missing list is not an error")
})

test("卡1：官方开关关闭 → 模型行同样隐藏", async (t) => {
  const mounted = await mount(t, {
    models: {
      models: [{ provider: "provider-a", model: "model-x", id: "provider-a/model-x", efforts: ["low"], declared: true }],
      enabled: false,
      selectionDisabled: true,
      source: "profile-patch",
    },
  })
  const card = cardOf(mounted.tree, "model")
  assert.equal(attrCount(card, "data-dsh-leader-model", "select"), 0)
  assert.match(textOf(oneAttr(card, "data-dsh-leader-model-note", "models")), /Allow the agent to choose models for subagents/)
})

test("卡1：/models 不可用 → 同样没有死下拉，只有说明", async (t) => {
  const mounted = await mount(t, { models: new Error("offline") })
  const card = cardOf(mounted.tree, "model")
  assert.equal(attrCount(card, "data-dsh-leader-model", "select"), 0)
  assert.equal(attrCount(card, "data-dsh-leader-model-note", "models"), 1)
})

test("卡1：已配置但不在允许列表里的模型仍作为一项显示", async (t) => {
  const mounted = await mount(t, { state: Object.assign({}, STATE, { dispatchModel: "provider-c/model-z" }) })
  const select = modelsSelectOf(cardOf(mounted.tree, "model"))
  assert.deepEqual(optionValuesOf(select), ["", "provider-c/model-z", "provider-a/model-x", "provider-b/model-y", "provider-b/model-z"])
  assert.equal(select.props.value, "provider-c/model-z")
  assert.equal(optgroupsOf(select)[0].props.label, "Other", "an unknown model lands in the Other group")
})

/* —— 卡 2：治理强度 —— */

test("卡2：当前 Standard 档被选中，五键徽标来自 /state", async (t) => {
  const mounted = await mount(t)
  const card = cardOf(mounted.tree, "governance")
  assert.match(textOf(card), /One knob, five gate keys/)
  assert.equal(findAll(card, (node) => node.props && node.props["data-dsh-leader-gate"]).length, 5)
  assert.equal(gateOf(card, "routeGate").props.children.length >= 1, true)
  assert.equal(tagTextOf(gateOf(card, "routeGate")), "audit")
  assert.equal(tagTextOf(gateOf(card, "routeModelCheck")), "audit")
  assert.equal(tagTextOf(gateOf(card, "selfExecCheck")), "enforce")
  assert.equal(tagTextOf(gateOf(card, "selfExecReadRun")), "enforce")
  assert.equal(tagTextOf(gateOf(card, "dispatchCapMode")), "enforce")
  assert.equal(radioOf(tierLabelOf(card, "standard")).props.checked, true)
  assert.equal(radioOf(tierLabelOf(card, "loose")).props.checked, false)
  assert.equal(radioOf(tierLabelOf(card, "strict")).props.checked, false)
  assert.match(textOf(oneAttr(card, "data-dsh-leader-tier-desc", "current")), /Factory defaults/)
  assert.match(textOf(card), /config\.json/, "the fine-grained note is present")
})

test("卡2：Loose → 一次 PATCH 五个 audit 键", async (t) => {
  const mounted = await mount(t)
  let tree = await mounted.render()
  mounted.server.enqueueConfig({
    ok: true,
    config: {
      routeGate: "audit",
      routeModelCheck: "audit",
      selfExecCheck: "audit",
      selfExecReadRun: "audit",
      dispatchCapMode: "audit",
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
    dispatchCapMode: "audit",
  })
  const card = cardOf(tree, "governance")
  for (const key of ["routeGate", "routeModelCheck", "selfExecCheck", "selfExecReadRun", "dispatchCapMode"]) {
    assert.equal(tagTextOf(gateOf(card, key)), "audit", key + " follows the tier")
  }
  assert.equal(radioOf(tierLabelOf(card, "loose")).props.checked, true)
})

test("卡2：Strict → 一次 PATCH 五个 enforce 键", async (t) => {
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
    dispatchCapMode: "enforce",
  })
  const card = cardOf(tree, "governance")
  for (const key of ["routeGate", "routeModelCheck", "selfExecCheck", "selfExecReadRun", "dispatchCapMode"]) {
    assert.equal(tagTextOf(gateOf(card, key)), "enforce", key + " follows the tier")
  }
  assert.equal(radioOf(tierLabelOf(card, "strict")).props.checked, true)
})

test("卡2：Standard → POST /config/reset 五键（删除 override 回默认）", async (t) => {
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
    keys: ["routeGate", "routeModelCheck", "selfExecCheck", "selfExecReadRun", "dispatchCapMode"],
  })

  const card = cardOf(tree, "governance")
  assert.equal(tagTextOf(gateOf(card, "routeGate")), "audit", "factory values apply optimistically")
  assert.equal(tagTextOf(gateOf(card, "selfExecCheck")), "enforce")
  assert.equal(radioOf(tierLabelOf(card, "standard")).props.checked, true)
})

test("卡2：五键不是任何预设 → 不选中，并提示自定义组合", async (t) => {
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

test("卡1：默认不设置（null）选中，滑杆 1..32 刻度，宿主上限仅供参考", async (t) => {
  const mounted = await mount(t, { state: HOST_STATE })
  const card = cardOf(mounted.tree, "concurrency")
  assert.match(textOf(card), /You decide how many/)
  const range = oneAttr(card, "data-dsh-leader-concurrency", "range")
  assert.equal(range.type, "input")
  assert.equal(range.props.type, "range")
  assert.equal(range.props.min, 1)
  assert.equal(range.props.max, 32, "scale is 1..32, not the host cap")
  assert.equal(range.props.step, 1)
  assert.equal(range.props.value, "1", "slider sits at minimum while 'Not set' is selected")
  assert.equal(range.props.disabled, false, "slider is the way to choose a cap")
  assert.equal(textOf(oneAttr(card, "data-dsh-leader-concurrency-value", "value")), "Not set")
  assert.match(textOf(oneAttr(card, "data-dsh-leader-concurrency-readout", "readout")), /Plugin soft limit Not set; host cap 8/)
  assert.equal(oneAttr(card, "data-dsh-leader-concurrency", "unset").props.disabled, true, "already unset")
  // Boss 定稿文案：中文/英文按 locale 单选，声明不设上限的后果与设上限的好处。
  const helper = findAll(card, (node) => node.props && node.props["data-dsh-leader-note"] !== undefined)
  assert.ok(textOf(card).includes("No limit: the plugin won't block or reuse existing subagents"), "final helper copy present")
  assert.ok(textOf(card).includes("Set a cap so idle agents get reused"), "final helper copy present")
  assert.doesNotMatch(textOf(card), /hard capacity/)
})

test("卡1：/state 的 concurrencyLimit 作为滑杆初值，25 等超过 8 不被 host 封顶", async (t) => {
  const mounted = await mount(t, {
    state: Object.assign({}, HOST_STATE, { concurrencyLimit: 25, effectiveMaxActiveSubagents: 25 }),
  })
  const card = cardOf(mounted.tree, "concurrency")
  assert.equal(oneAttr(card, "data-dsh-leader-concurrency", "range").props.value, "25")
  assert.match(textOf(oneAttr(card, "data-dsh-leader-concurrency-readout", "readout")), /Plugin soft limit 25; host cap 8/)
  assert.equal(oneAttr(card, "data-dsh-leader-concurrency", "unset").props.disabled, false)
})

test("卡1：拖动不写，松手 PATCH concurrencyLimit；不设置写 null", async (t) => {
  const mounted = await mount(t, { state: HOST_STATE })
  let tree = await mounted.render()

  // 从「不设置」点击范围滑杆：先选值，再松手写入。
  oneAttr(cardOf(tree, "concurrency"), "data-dsh-leader-concurrency", "range")
    .props.onChange({ target: { value: "3" } })
  tree = await mounted.render()
  assert.equal(mounted.server.configCalls().length, 0, "dragging alone writes nothing")
  assert.equal(textOf(oneAttr(cardOf(tree, "concurrency"), "data-dsh-leader-concurrency-value", "value")), "3")

  mounted.server.enqueueConfig({ ok: true, config: { concurrencyLimit: 3 }, errors: [] })
  oneAttr(cardOf(tree, "concurrency"), "data-dsh-leader-concurrency", "range").props.onPointerUp()
  await flush()
  tree = await mounted.render()
  assert.equal(mounted.server.configCalls().length, 1)
  assert.deepEqual(JSON.parse(mounted.server.configCalls()[0].init.body), { concurrencyLimit: 3 })
  assert.match(textOf(oneAttr(cardOf(tree, "concurrency"), "data-dsh-leader-concurrency-readout", "readout")), /Plugin soft limit 3; host cap 8/)
  assert.equal(oneAttr(cardOf(tree, "concurrency"), "data-dsh-leader-concurrency", "unset").props.disabled, false)

  mounted.server.enqueueConfig({ ok: true, config: { concurrencyLimit: null }, errors: [] })
  await oneAttr(cardOf(tree, "concurrency"), "data-dsh-leader-concurrency", "unset").props.onClick()
  await flush()
  tree = await mounted.render()
  assert.deepEqual(JSON.parse(mounted.server.configCalls()[1].init.body), { concurrencyLimit: null })
  assert.equal(textOf(oneAttr(cardOf(tree, "concurrency"), "data-dsh-leader-concurrency-value", "value")), "Not set")
  assert.match(textOf(oneAttr(cardOf(tree, "concurrency"), "data-dsh-leader-concurrency-readout", "readout")), /Plugin soft limit Not set; host cap 8/)
})

test("卡1：输入最多到 32 刻度；宿主上限缺失仍显示滑杆（不依赖 hostMaxActiveSubagents）", async (t) => {
  const mounted = await mount(t, { state: HOST_STATE })
  let tree = await mounted.render()
  oneAttr(cardOf(tree, "concurrency"), "data-dsh-leader-concurrency", "range")
    .props.onChange({ target: { value: "99" } })
  tree = await mounted.render()
  const range = oneAttr(cardOf(tree, "concurrency"), "data-dsh-leader-concurrency", "range")
  assert.equal(range.props.value, "32", "clamped to visible scale 32")
  assert.equal(range.props.max, 32)

  const noHost = await mount(t)
  const card = cardOf(noHost.tree, "concurrency")
  assert.equal(attrCount(card, "data-dsh-leader-concurrency", "range"), 1, "slider renders without host cap")
  assert.equal(findAll(noHost.tree, (node) => node.props.role === "alert").length, 0, "missing host cap is not an error")
})

/* —— 写失败、刷新、样式、双语 —— */

test("保存失败：错误行出现，选择保留、控件释放", async (t) => {
  const mounted = await mount(t)
  let tree = await mounted.render()
  mounted.server.enqueueConfig(new Error("write failed"))
  await modelsSelectOf(cardOf(tree, "model")).props.onChange({ target: { value: "provider-b/model-y" } })
  await flush()
  tree = await mounted.render()

  const alert = oneAttr(tree, "data-dsh-leader-save-error", "model")
  assert.equal(alert.props.role, "alert")
  assert.match(textOf(alert), /Cannot reach the Leader API/)
  assert.equal(modelsSelectOf(cardOf(tree, "model")).props.value, "provider-b/model-y", "the picked value stays")
  assert.equal(modelsSelectOf(cardOf(tree, "model")).props.disabled, false)
})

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

test("刷新按钮：一次只读 GET，不写；失败时静默保留旧数据", async (t) => {
  const mounted = await mount(t)
  assert.equal(mounted.server.stateCalls().length, 1, "mount reads /state once")
  assert.equal(mounted.server.modelCalls().length, 1, "mount reads /models once")
  const refresh = oneAttr(mounted.tree, "data-dsh-leader-refresh", "refresh")

  mounted.server.enqueueState(Object.assign({}, STATE, { routeGate: "enforce" }))
  await refresh.props.onClick()
  await flush()
  let tree = await mounted.render()
  assert.equal(mounted.server.stateCalls().length, 2)
  assert.equal(mounted.server.configCalls().length, 0, "refresh never writes")
  assert.equal(tagTextOf(gateOf(cardOf(tree, "governance"), "routeGate")), "enforce")

  mounted.server.enqueueState(new Error("offline"))
  await oneAttr(tree, "data-dsh-leader-refresh", "refresh").props.onClick()
  await flush()
  tree = await mounted.render()
  assert.equal(findAll(tree, (node) => node.props.role === "alert").length, 0, "a silent refresh failure does not take over the error row")
  assert.match(textOf(cardOf(tree, "governance")), /audit/, "old data stays on screen")
})

test("样式：注入一份 scoped sheet，只用 [data-dsh-leader-settings]，无 :root", async (t) => {
  const mounted = await mount(t)
  assert.equal(mounted.injected.length, 1)
  const style = mounted.injected[0]
  assert.equal(style.id, "dsh-leader-styles")
  assert.match(style.textContent, /\[data-dsh-leader-settings\]/)
  assert.match(style.textContent, /:hover/)
  assert.match(style.textContent, /:focus-visible/)
  assert.match(style.textContent, /@media/)
  assert.doesNotMatch(style.textContent, /:root/)
})

test("无定时器：页面不轮询", async (t) => {
  const timers = spyTimers(t)
  await mount(t)
  assert.deepEqual(timers.scheduled(), [])
})

test("中文 locale：三卡标题、档位、归档与跟随文案全部中文", async (t) => {
  const mounted = await mount(t, { locale: "zh-CN" })
  const tree = mounted.tree
  const model = cardOf(tree, "model")
  const gov = cardOf(tree, "governance")
  const archive = cardOf(tree, "archive")

  assert.match(textOf(model), /子代理模型/)
  assert.match(textOf(model), /并行子代理提速/)
  assert.match(textOf(model), /跟随主模型当前等级/)
  assert.equal(optionLabelsOf(modelsSelectOf(model))[0], "继承主模型")
  assert.match(textOf(gov), /治理强度/)
  assert.deepEqual(["loose", "standard", "strict"].map((tier) => textOf(tierLabelOf(gov, tier))), ["宽松", "标准", "严格"])
  assert.match(textOf(gov), /映射的门禁键/)
  assert.match(textOf(archive), /归档/)
  assert.match(textOf(oneAttr(archive, "data-dsh-leader-archive-desc", "desc")), /保留 15 分钟/)
  assert.equal(tagTextOf(archive), "开")
  assert.doesNotMatch(textOf(model), /Follow the leader/)

  const conc = cardOf(tree, "concurrency")
  assert.match(textOf(conc), /同时开启的 agent 数量/)
  assert.match(textOf(conc), /不设上限＝插件不拦截，但也不会复用已有子代理/, "Boss final Chinese helper copy")
  assert.match(textOf(conc), /建议设一个上限，让闲置 agent 被复用/, "Boss final Chinese helper copy")
  assert.doesNotMatch(textOf(conc), /No limit: the plugin won't block/, "no English mixed in Chinese locale")
})

test("状态卡信息区已整块移除，治理强度卡仍展示五键映射", async (t) => {
  const mounted = await mount(t)
  assert.equal(attrCount(mounted.tree, "data-dsh-leader-groups", "grid"), 0)
  assert.doesNotMatch(textOf(mounted.tree), /Contract injection|合同注入|Self-execution gate|自我执行门禁|Runtime|运行/)
  const gov = cardOf(mounted.tree, "governance")
  assert.equal(findAll(gov, (node) => node.props && node.props["data-dsh-leader-gate"]).length, 5)
})

test("并发卡：读数在滑杆下方一行，helper 分两级但文案逐字保留", async (t) => {
  const mounted = await mount(t)
  const card = cardOf(mounted.tree, "concurrency")
  const order = findAll(card, (node) => node.props && (
    node.props["data-dsh-leader-row"] === "concurrency"
    || node.props["data-dsh-leader-concurrency-readout"] === "readout"
    || node.props["data-dsh-leader-concurrency-note"] === "helper"
    || node.props["data-dsh-leader-concurrency-note"] === "scale"
  )).map((node) => node.props["data-dsh-leader-row"] || node.props["data-dsh-leader-concurrency-readout"] || node.props["data-dsh-leader-concurrency-note"])
  assert.deepEqual(order, ["concurrency", "readout", "helper", "scale"])
  const helper = oneAttr(card, "data-dsh-leader-concurrency-note", "helper")
  assert.equal(textOf(helper), "No limit: the plugin won't block or reuse existing subagents — every dispatch spawns a fresh agent, so busy stretches pile up and lag. Set a cap so idle agents get reused.")
  assert.equal(textOf(oneAttr(card, "data-dsh-leader-concurrency-note", "scale")), "The 1..32 scale is just a convenient range; if the host cap is lower, the host blocks first.")

  const zh = await mount(t, { locale: "zh-CN" })
  const zhCard = cardOf(zh.tree, "concurrency")
  assert.equal(textOf(oneAttr(zhCard, "data-dsh-leader-concurrency-note", "helper")), "不设上限＝插件不拦截，但也不会复用已有子代理；每次派活都新拉一个 agent，任务一多就容易无限堆积、造成卡顿。建议设一个上限，让闲置 agent 被复用。")
})

test("模型列表：刷新会重拉 /models，反映宿主官方允许列表的当前值", async (t) => {
  const mounted = await mount(t)
  assert.equal(mounted.server.modelCalls().length, 1)
  const refresh = oneAttr(mounted.tree, "data-dsh-leader-refresh", "refresh")
  await refresh.props.onClick()
  await flush()
  assert.equal(mounted.server.modelCalls().length, 2, "refresh re-reads /models from dsh-leader API")
  assert.equal(optionValuesOf(modelsSelectOf(cardOf(await mounted.render(), "model"))).length, 4)
})

test("归档开关：开态为中性深色，不含绿色 token，靠旋钮位置区分", async (t) => {
  const mounted = await mount(t)
  const card = cardOf(mounted.tree, "archive")
  const track = oneAttr(card, "data-dsh-leader-switch-track", "track")
  const knob = findAll(oneAttr(card, "data-dsh-leader-archive", "switch"), (node) => (
    node.type === "span" && node.props.style && node.props.style.transform === "translateX(16px)"
  ))[0]
  const tag = findAll(card, (node) => node.type === "span" && node.props.style && node.props.style.height === 20)[0]
  const neutralBorder = "var(--dsw-alias-border-l2, rgba(127,127,127,0.35))"
  const neutralLayer = "var(--dsw-alias-bg-layer-1, rgba(127,127,127,0.12))"
  const neutralText = "var(--dsw-alias-label-primary, inherit)"
  assert.equal(track.props.style.background, neutralLayer, "on track uses neutral layer, no green")
  assert.equal(track.props.style.border, "1px solid " + neutralBorder)
  assert.equal(knob.props.style.border, "1px solid " + neutralBorder, "knob border matches neutral token")
  assert.equal(knob.props.style.transform, "translateX(16px)", "on state distinguished by knob position")
  assert.equal(tag.props.style.color, neutralText, "on-tag text neutral, no green")
  assert.equal(tag.props.style.background, neutralLayer, "on-tag background neutral, no green")
  assert.equal(tag.props.style.border, "1px solid " + neutralBorder)
  for (const value of Object.values(track.props.style).concat(Object.values(knob.props.style), Object.values(tag.props.style))) {
    assert.doesNotMatch(String(value), /success|2EA043|46,160,67|green/i, "no green token in on-state")
  }
})

test("卡1：src=host-service 标注为 DSH 官方允许列表，并说明不随主模型联动", async (t) => {
  const mounted = await mount(t)
  const modelCard = cardOf(mounted.tree, "model")
  const note = oneAttr(modelCard, "data-dsh-leader-model-note", "source")
  assert.match(textOf(note), /Source: DSH official allow-list/)
  assert.match(textOf(modelCard), /The list follows the official allow-list, not the leader model/)
})
