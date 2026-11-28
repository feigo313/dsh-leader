import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const CLIENT = fileURLToPath(new URL("../client.js", import.meta.url))
const STATE = {
  enabled: true,
  globalOverride: false,
  source: "override",
  lines: 42,
  selfExecCheck: "enforce",
  selfExecReadRun: "audit",
  routeGate: "enforce",
  routeModelCheck: "audit",
  archiveOnComplete: true,
  reuseWindowMinutes: 15,
  activeCount: 2,
  auditCounts: { entries: 7 },
  version: "0.2.11",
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

  /* React runs an effect's returned cleanup on unmount; the card invalidates a
     read still in flight there. */
  function unmount() {
    const pending = cleanups.splice(0).reverse()
    for (const fn of pending) fn()
  }

  return { React, render, unmount }
}

/* A DOM stub the bundle can really use: the host sheet injection path needs
   head/appendChild/createElement/getElementById. The card adds no listener. */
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

/* Mount the bundle with the DOM stubs installed. The after hook unmounts the
   card first (invalidating any read in flight), then restores the globals. */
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

/* /models 的回包：选项来自官方「允许 Agent 为子智能体选择模型」的勾选结果。
   真实宿主给 { provider, model, id } 对象（enabled / selectionDisabled 同时给），
   客户端也认 allowedModels 别名与纯 provider/model 字符串。 */
const MODELS = {
  models: [
    { provider: "provider-a", model: "model-x", id: "provider-a/model-x", name: "Model X" },
    { provider: "provider-b", model: "model-y", id: "provider-b/model-y" },
  ],
  enabled: true,
  selectionDisabled: false,
  source: "host-service",
  defaultModel: "provider-a/model-x",
  note: null,
  degraded: false,
}

/* 页面上三种请求各走各的路：/state 可排队、/models 给一个固定值或错误、
   /config 可排队。每次调用都记录 url + init，断言从这里读。传
   `models: null` 或 Error 表示宿主读不到允许列表。 */
function serveApi(t, options = {}) {
  const previous = globalThis.fetch
  const calls = []
  const stateQueue = []
  const configQueue = []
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
    /* Hold the next /state read until release() is called, so the test can see
       the button while its read is still in flight. */
    deferNext: () => {
      const gate = {}
      gate.promise = new Promise((resolve) => { gate.release = resolve })
      gates.push(gate)
      return () => gate.release()
    },
    stateCalls: () => calls.filter((call) => call.url.endsWith("/state")),
    modelCalls: () => calls.filter((call) => call.url.endsWith("/models")),
    configCalls: () => calls.filter((call) => call.url.endsWith("/config")),
  }
}

/* The card has no poll, so it must never schedule a timer. This spy records
   any setTimeout call and swallows the callback, so a regression both fails the
   assertion and cannot keep Node alive. */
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
const headingTexts = (node) => findAll(node, (item) => item.type === "h2" || item.type === "h3").map(textOf)
const cardOf = (tree) => {
  const cards = findAll(tree, (node) => node.props && node.props["data-dsh-leader-card"] === "card")
  assert.equal(cards.length, 1, "exactly one status card")
  return cards[0]
}
const gridOf = (card) => {
  const grids = findAll(card, (node) => node.props && node.props["data-dsh-leader-groups"] === "grid")
  assert.equal(grids.length, 1, "one status grid inside the card")
  return grids[0]
}
const groupsOf = (card) => gridOf(card).children.filter((node) => node.type === "div")
const statRowsOf = (group) => findAll(group, (node) => {
  const style = node.props && node.props.style
  return Boolean(style && style.display === "flex" && style.flexDirection === "row")
})

const px = (value) => (typeof value === "number" ? value : Number.parseFloat(String(value)) || 0)
const marginTopOf = (style) => (typeof style.marginTop === "number" ? style.marginTop : px(String(style.margin || "0").split(" ")[0]))
const lineHeightOf = (style) => px(style.fontSize) * (typeof style.lineHeight === "number" ? style.lineHeight : 1.5)
const estimateHeader = (heading) => {
  const titleRow = heading.children[0]
  const title = findAll(titleRow, (node) => node.type === "h2" || node.type === "h3")[0]
  const badges = findAll(titleRow, (node) => node.type === "span" && node.props.style && typeof node.props.style.height === "number")
  const badge = badges.length > 0 ? Math.max(...badges.map((node) => node.props.style.height)) : 0
  const desc = heading.children[1]
  return Math.max(lineHeightOf(title.props.style), badge) + marginTopOf(desc.props.style) + lineHeightOf(desc.props.style)
}
const estimateGrid = (grid) => {
  const groupHeight = (group) => {
    const heading = findAll(group, (node) => node.type === "h3")[0]
    const rows = statRowsOf(group)
    return lineHeightOf(heading.props.style) + px(group.props.style.gap) + rows.reduce((sum, row) => sum + px(row.props.style.minHeight), 0)
  }
  return Math.max(...grid.children.filter((node) => node.type === "div").map(groupHeight))
}
const estimateCard = (card) => {
  const style = card.props.style
  const [heading, rule, grid] = card.children
  const ruleSpan = px(rule.props.style.height) + 12 + 12
  return px(style.padding) * 2 + 2 + estimateHeader(heading) + ruleSpan + estimateGrid(grid)
}


test("设置页：单卡片包裹标题/说明/徽标/四组，卡内分隔线正确", async (t) => {
  serveApi(t)
  const { runtime, slots, injected } = setupClient(t)
  const tree = await runtime.render(slots["settings.section"], {})

  assert.equal(tree.type, "section")
  assert.equal(tree.props["data-dsh-leader-page"], "settings", "the page marker sits on the section")

  const card = cardOf(tree)
  assert.equal(card.props["data-dsh-leader-status"], "readonly", "the status card is the read-only one")
  const cardStyle = card.props.style
  assert.match(cardStyle.border, /^1px solid /, "card has a 1px border")
  assert.equal(cardStyle.borderRadius, 10, "card radius is 10")
  assert.equal(cardStyle.padding, 16, "card padding is 16")
  assert.equal(typeof cardStyle.background, "string", "card uses the theme card background")
  assert.equal(card.children.length, 3, "card holds heading, rule, grid")
  for (const child of card.children) {
    const style = child.props.style || {}
    assert.equal(style.flex, "0 0 auto", "card children never grow")
    assert.equal(style.flexGrow, undefined, "no flexGrow on a card child")
    assert.notEqual(style.height, "100%", "no full-height card child")
    assert.ok(!(typeof style.minHeight === "number" && style.minHeight > 40), "no tall fixed minHeight on a card child")
  }

  const heading = card.children[0]
  assert.deepEqual(headingTexts(heading), ["Leader Contract"], "title lives inside the card")
  assert.match(textOf(heading), /Read-only status/, "description lives inside the card")
  assert.match(textOf(heading), /Active/, "summary badge lives inside the card")

  const titleRow = heading.children[0]
  assert.equal(titleRow.props.style.flex, "0 0 auto", "title row is not a growing flex item")
  assert.equal(titleRow.props.style.display, "flex")
  assert.equal(titleRow.props.style.flexDirection, "row", "badge shares the title line")
  assert.equal(titleRow.props.style.alignItems, "center", "title and badge are vertically centred")
  assert.equal(titleRow.props.style.gap, 8, "8px between title and badge")
  assert.equal(titleRow.children.length, 3, "title line holds the heading, the badge and the refresh button")
  assert.equal(titleRow.children[0].type, "h2")
  assert.equal(findAll(titleRow, (node) => node.type === "h2")[0].props.style.margin, 0, "title carries no margin")
  assert.equal(textOf(titleRow.children[1]), "Active", "badge follows the title")
  assert.equal(titleRow.children[2].type, "button", "refresh button closes the title line")
  assert.equal(textOf(titleRow.children[2]), "Refresh", "refresh label in English")
  assert.equal(titleRow.children[2].props.style.marginLeft, "auto", "button rides the top-right corner")
  assert.equal(titleRow.children[2].props.disabled, false, "button is enabled once the first read settles")
  const titleLine = lineHeightOf(titleRow.children[0].props.style)
  assert.ok(titleLine >= 22 && titleLine <= 24, "title line height stays 22-24px")
  const desc = heading.children[1]
  assert.equal(desc.type, "p", "description keeps its own row")
  assert.equal(marginTopOf(desc.props.style), 4, "4px below the title row")

  const rule = card.children[1]
  assert.equal(rule.props["data-dsh-leader-rule"], "header")
  assert.equal(rule.props.role, "separator")
  assert.equal(rule.props.style.height, 1)
  assert.equal(rule.props.style.margin, "12px 0", "12px above and below the header rule")
  assert.equal(findAll(tree, (node) => node.props && node.props.role === "separator").length, 1, "only the header rule separates")

  const grid = gridOf(card)
  assert.equal(grid.props.style.display, "grid")
  assert.equal(grid.props.style.gridTemplateColumns, "repeat(4, minmax(0, 1fr))")
  assert.equal(grid.props.style.gap, 16)

  const groups = groupsOf(card)
  assert.equal(groups.length, 4, "four groups inside the card")
  assert.deepEqual(groups.map((group) => textOf(findAll(group, (node) => node.type === "h3")[0])),
    ["Contract injection", "Self-execution gate", "Dispatch gate", "Runtime"])

  for (const group of groups) {
    const rows = statRowsOf(group)
    assert.ok(rows.length >= 2, "each group keeps its stats")
    rows.forEach((row, index) => {
      const style = row.props.style
      assert.equal(style.display, "flex")
      assert.equal(style.flexDirection, "row", "label and value share one row")
      assert.equal(style.justifyContent, "space-between", "label left, value right")
      assert.equal(style.alignItems, "center")
      assert.equal(style.boxSizing, "border-box")
      assert.ok(style.minHeight >= 28 && style.minHeight <= 30, "row height stays 28-30px")
      assert.equal(row.children.length, 2, "one label span and one value span")
      const [label, value] = row.children
      assert.equal(label.props.style.whiteSpace, "nowrap", "label stays on one line")
      assert.equal(value.props.style.whiteSpace, "nowrap", "value stays on one line")
      assert.equal(value.props.style.overflow, "hidden")
      assert.equal(value.props.style.textOverflow, "ellipsis")
      assert.equal(value.props.style.textAlign, "right")
      if (index === 0) assert.equal(style.borderTop, undefined, "first row has no rule")
      else assert.match(style.borderTop, /^1px solid /, "later rows carry the hairline")
    })
    assert.equal(rows.filter((row) => row.props.style.borderTop).length, rows.length - 1, "row dividers = rows - 1")
  }

  assert.equal(findAll(tree, (node) => node.props && node.props.style && node.props.style.display === "grid").length, 1, "single grid")

  assert.equal(injected.length, 1, "one layout sheet injected")
  const css = injected[0].textContent
  assert.match(css, /max-width: 759\.98px/, "two-column breakpoint below 760px")
  assert.match(css, /repeat\(2, minmax\(0, 1fr\)\) \!important/)
  assert.match(css, /max-width: 419\.98px/, "single-column breakpoint below 420px")
})

test("插件详情页：同一张卡片、无顶部空块、标题在卡内", async (t) => {
  serveApi(t)
  const { runtime, slots } = setupClient(t)
  const tree = await runtime.render(slots["plugins.detail.section"], { subject: { kind: "item", id: "dsh-leader" } })

  assert.equal(tree.type, "section")
  assert.equal(tree.props["data-dsh-leader-section"], "plugin")
  assert.equal(tree.props.style.borderTop, undefined, "plugin wrapper keeps no top rule")
  assert.equal(tree.props.style.marginTop, undefined)
  assert.equal(tree.props.style.paddingTop, undefined)

  const card = cardOf(tree)
  assert.equal(card.props.style.marginTop, undefined, "card starts flush in the detail section")
  assert.equal(card.props.style.paddingTop, undefined, "card keeps no extra top padding")

  assert.deepEqual(headingTexts(card), ["Leader Contract", "Contract injection", "Self-execution gate", "Dispatch gate", "Runtime"])
  assert.ok(!/Archiving|Archive on completion|Reuse window/.test(textOf(card)), "archiving copy is gone from the detail card")
  assert.equal(groupsOf(card).length, 4)
  assert.equal(findAll(card, (node) => node.props && node.props.role === "separator").length, 1, "one header rule inside the card")
})

test("stub 几何：每组行数、行分隔线数量与两栏结构", async (t) => {
  serveApi(t)
  const { runtime, slots } = setupClient(t)
  const tree = await runtime.render(slots["settings.section"], {})
  const card = cardOf(tree)
  const geometry = groupsOf(card).map((group) => {
    const rows = statRowsOf(group)
    return {
      group: textOf(findAll(group, (node) => node.type === "h3")[0]),
      rowCount: rows.length,
      dividerCount: rows.filter((row) => row.props.style.borderTop).length,
      rowMinHeight: rows[0] && rows[0].props.style.minHeight,
      rows: rows.map((row) => ({
        label: textOf(row.children[0]),
        value: textOf(row.children[1]),
        labelFlex: row.children[0].props.style.flex,
        valueFlex: row.children[1].props.style.flex,
      })),
    }
  })
  const cardEstimate = estimateCard(card)
  const headerOnly = estimateHeader(card.children[0])
  const dividerSpan = px(card.children[1].props.style.height) + 24
  const gridOnly = estimateGrid(card.children[2])
  assert.equal(cardEstimate, 16 * 2 + 2 + headerOnly + dividerSpan + gridOnly, "card height = padding + header + rule + grid")
  assert.ok(cardEstimate > 180 && cardEstimate < 300, "card keeps a content-sized height")
  if (process.env.DSH_LAYOUT_REPORT === "1") {
    console.log(JSON.stringify({
      columns: 4,
      gap: 16,
      card: { padding: 16, border: 2, header: headerOnly, divider: dividerSpan, grid: gridOnly, total: cardEstimate },
      groups: geometry,
    }, null, 2))
  }
  assert.deepEqual(geometry.map((entry) => entry.rowCount), [2, 2, 2, 3])
  assert.deepEqual(geometry.map((entry) => entry.dividerCount), [1, 1, 1, 2])
  assert.deepEqual(geometry.map((entry) => entry.rowMinHeight), [28, 28, 28, 28])
})

test("手动刷新：首次失败显示错误行，刷新失败静默保留旧值", async (t) => {
  const server = serveApi(t)
  const { runtime, slots } = setupClient(t)

  server.enqueueState(new Error("offline"))
  let tree = await runtime.render(slots["settings.section"], {})
  assert.match(textOf(tree), /Cannot reach the Leader API/, "the initial failure shows the error row")
  assert.equal(findAll(tree, (node) => node.props && node.props.role === "alert").length, 1, "one alert row")
  assert.doesNotMatch(textOf(tree), /\bActive\b/, "nothing stale to show yet")
  let button = findAll(tree, (node) => node.type === "button")[0]
  assert.equal(button.props.disabled, false, "refresh becomes available after the initial read settles")

  server.enqueueState(STATE)
  button.props.onClick()
  await flush()
  tree = await runtime.render(slots["settings.section"], {})
  assert.match(textOf(tree), /Active/, "the manual refresh recovers")
  assert.equal(findAll(tree, (node) => node.props && node.props.role === "alert").length, 0, "the error row clears")

  button = findAll(tree, (node) => node.type === "button")[0]
  server.enqueueState(new Error("still offline"))
  button.props.onClick()
  await flush()
  tree = await runtime.render(slots["settings.section"], {})
  assert.match(textOf(tree), /Active/, "a failed refresh keeps the previous data")
  assert.doesNotMatch(textOf(tree), /Cannot reach the Leader API/, "a failed refresh stays silent")
  assert.equal(findAll(tree, (node) => node.props && node.props.role === "alert").length, 0, "no alert on a silent failure")
})

test("刷新按钮：右上角、挂载 1 次、点击 +1、无定时器、状态卡唯一控件", async (t) => {
  const timers = spyTimers(t)
  const server = serveApi(t)
  const { runtime, slots } = setupClient(t)

  let tree = await runtime.render(slots["settings.section"], {})
  assert.equal(server.stateCalls().length, 1, "mount reads /state once")
  assert.equal(server.modelCalls().length, 1, "mount reads /models once")
  assert.deepEqual(timers.scheduled(), [], "mount schedules no timer")
  assert.match(textOf(tree), /Active/, "the mount read renders")

  const buttons = findAll(cardOf(tree), (node) => node.type === "button")
  assert.equal(buttons.length, 1, "exactly one refresh button on the status card")
  const refresh = buttons[0]
  assert.equal(refresh.props.type, "button", "plain button, no form submit")
  assert.equal(refresh.props["data-dsh-leader-refresh"], "refresh", "the button is the refresh affordance")
  assert.equal(refresh.props.disabled, false, "enabled after the first read")
  assert.equal(textOf(refresh), "Refresh")
  assert.equal(refresh.props.style.marginLeft, "auto", "sits in the top-right corner")
  assert.equal(refresh.props.style.cursor, "pointer")

  const titleRow = cardOf(tree).children[0].children[0]
  assert.equal(titleRow.children[titleRow.children.length - 1], refresh, "button closes the title row")

  const release = server.deferNext()
  server.enqueueState(STATE)
  refresh.props.onClick()
  tree = await runtime.render(slots["settings.section"], {})
  assert.equal(server.stateCalls().length, 2, "one click adds exactly one read")
  assert.equal(server.modelCalls().length, 1, "a refresh never re-reads /models")
  const busy = findAll(tree, (node) => node.type === "button")[0]
  assert.equal(busy.props.disabled, true, "button is disabled while its read is in flight")
  assert.equal(busy.props["aria-busy"], "true", "busy state is exposed")
  assert.equal(textOf(busy), "Refreshing", "label flips to refreshing")
  assert.deepEqual(timers.scheduled(), [], "the click schedules no timer")

  release()
  await flush()
  tree = await runtime.render(slots["settings.section"], {})
  const ready = findAll(tree, (node) => node.type === "button")[0]
  assert.equal(ready.props.disabled, false, "button re-enabled after the read settles")
  assert.equal(textOf(ready), "Refresh")

  await flush()
  assert.equal(server.stateCalls().length, 2, "no further read happens on its own")
  assert.deepEqual(timers.scheduled(), [], "no timer ever gets scheduled")

  for (const call of server.stateCalls()) {
    assert.equal(call.url, "/dsh-leader/api/state", "every state read targets the read-only route")
    assert.equal(call.init, undefined, "no method, body or header — never a write")
  }
  for (const call of server.modelCalls()) {
    assert.equal(call.url, "/dsh-leader/api/models", "the model list is its own GET")
    assert.equal(call.init, undefined, "the model list read is never a write")
  }
  const statusCard = cardOf(tree)
  assert.equal(findAll(statusCard, (node) => node.type === "input" || node.type === "select" || node.type === "textarea").length, 0, "no input, select or textarea in the read-only card")
  assert.equal(findAll(statusCard, (node) => node.type === "button").length, 1, "the refresh button is the status card's only control")
  assert.equal(findAll(tree, (node) => node.type === "button").length, 1, "and the only button on the page")
})

/* —— 子代理默认值卡（第二张卡） —— */

const dispatchCardOf = (tree) => {
  const cards = findAll(tree, (node) => node.props && node.props["data-dsh-leader-card"] === "dispatch")
  assert.equal(cards.length, 1, "exactly one subagent card")
  return cards[0]
}
const selectOf = (tree, attribute) => findAll(tree, (node) => node.props && node.props[attribute] === "select")[0]
const optionValuesOf = (select) => findAll(select, (node) => node.type === "option").map((node) => node.props.value)
const optionLabelsOf = (select) => findAll(select, (node) => node.type === "option").map(textOf)

test("设置页：状态卡在上、子代理卡在下，可写控件只在子代理卡里", async (t) => {
  serveApi(t)
  const { runtime, slots } = setupClient(t)
  const tree = await runtime.render(slots["settings.section"], {})

  assert.equal(tree.props["data-dsh-leader-page"], "settings", "the page marker sits on the section")
  const cards = findAll(tree, (node) => node.props && typeof node.props["data-dsh-leader-card"] === "string")
  assert.deepEqual(cards.map((card) => card.props["data-dsh-leader-card"]), ["card", "dispatch"], "status card first, subagent card below")
  assert.equal(cards[0].props["data-dsh-leader-status"], "readonly", "the status card is the read-only one")
  assert.equal(findAll(cards[0], (node) => node.type === "select").length, 0, "no writable control inside the read-only card")
  assert.equal(findAll(cards[1], (node) => node.type === "select").length, 2, "model and effort selects live in the subagent card")
  assert.deepEqual(headingTexts(cards[1]), ["Subagent model"])
  assert.match(textOf(cards[1]), /follow the main model/, "one line explains the default")
})

test("子代理默认值：允许列表 → 两个下拉，首项「跟随主模型」", async (t) => {
  const server = serveApi(t)
  const { runtime, slots } = setupClient(t)
  const tree = await runtime.render(slots["settings.section"], {})

  assert.equal(server.modelCalls().length, 1, "mount reads /models once")
  const card = dispatchCardOf(tree)
  const model = selectOf(card, "data-dsh-leader-dispatch-model")
  assert.ok(model, "the model select renders when the host allows models")
  assert.equal(model.type, "select")
  assert.deepEqual(optionValuesOf(model), ["", "provider-a/model-x", "provider-b/model-y"])
  assert.deepEqual(optionLabelsOf(model), ["Follow main model", "Model X", "provider-b/model-y"], "objects show their name, strings stand for themselves")
  assert.equal(model.props.value, "", "nothing is overridden by default")
  assert.equal(model.props.disabled, false)

  const effort = selectOf(card, "data-dsh-leader-dispatch-effort")
  assert.ok(effort, "the effort select is always there")
  assert.deepEqual(optionValuesOf(effort), ["", "low", "medium", "high", "xhigh", "none"])
  assert.deepEqual(optionLabelsOf(effort), ["Follow main model", "low", "medium", "high", "xhigh", "none"])
  assert.equal(effort.props.value, "")
  assert.equal(effort.props.disabled, false)
})

test("子代理默认值：allowedModels 别名与纯字符串条目同样认", async (t) => {
  serveApi(t, {
    models: {
      allowedModels: [
        { provider: "provider-a", model: "model-x" },
        "provider-b/model-y",
      ],
      enabled: true,
      source: "profile-patch",
      degraded: false,
    },
  })
  const { runtime, slots } = setupClient(t)
  const tree = await runtime.render(slots["settings.section"], {})
  const model = selectOf(dispatchCardOf(tree), "data-dsh-leader-dispatch-model")

  assert.deepEqual(optionValuesOf(model), ["", "provider-a/model-x", "provider-b/model-y"])
  assert.deepEqual(optionLabelsOf(model), ["Follow main model", "provider-a/model-x", "provider-b/model-y"], "no display name → the id is shown")
})

test("子代理默认值：官方开关关掉（enabled:false）→ 模型下拉隐藏", async (t) => {
  serveApi(t, {
    models: {
      models: [{ provider: "provider-a", model: "model-x", id: "provider-a/model-x" }],
      enabled: false,
      selectionDisabled: true,
      source: "profile-patch",
      degraded: false,
    },
  })
  const { runtime, slots } = setupClient(t)
  const tree = await runtime.render(slots["settings.section"], {})
  const card = dispatchCardOf(tree)

  assert.equal(selectOf(card, "data-dsh-leader-dispatch-model"), undefined, "a switched-off host setting gives no dropdown")
  assert.equal(findAll(card, (node) => node.props && node.props["data-dsh-leader-dispatch-note"] === "models").length, 1)
})

test("子代理默认值：允许列表为空 → 模型下拉隐藏，只剩等级下拉与官方设置提示", async (t) => {
  serveApi(t, { models: { allowedModels: [], source: "unavailable", degraded: true } })
  const { runtime, slots } = setupClient(t)
  const tree = await runtime.render(slots["settings.section"], {})
  const card = dispatchCardOf(tree)

  assert.equal(selectOf(card, "data-dsh-leader-dispatch-model"), undefined, "no dead model dropdown")
  assert.equal(findAll(card, (node) => node.type === "select").length, 1, "only the effort select remains")
  const note = findAll(card, (node) => node.props && node.props["data-dsh-leader-dispatch-note"] === "models")[0]
  assert.ok(note, "one line says why the dropdown is gone")
  assert.match(textOf(note), /official setting/)
  assert.match(textOf(note), /Allow the agent to choose models for subagents/)
  assert.equal(findAll(note, (node) => node.type === "select").length, 0, "the note is text, not a control")
  assert.equal(findAll(tree, (node) => node.props && node.props.role === "alert").length, 0, "a missing list is not an error")
})

test("子代理默认值：/models 不可用（网络失败）→ 无死下拉，只有说明", async (t) => {
  serveApi(t, { models: new Error("offline") })
  const { runtime, slots } = setupClient(t)
  const tree = await runtime.render(slots["settings.section"], {})
  const card = dispatchCardOf(tree)

  assert.equal(selectOf(card, "data-dsh-leader-dispatch-model"), undefined)
  assert.equal(findAll(card, (node) => node.props && node.props["data-dsh-leader-dispatch-note"] === "models").length, 1)
  assert.equal(findAll(card, (node) => node.type === "select").length, 1, "the effort select still works")
})

test("子代理默认值：/models 返回 HTTP 404 → 同样只剩说明", async (t) => {
  serveApi(t, { models: { httpStatus: 404, body: { error: { code: "not_found", message: "unknown route" } } } })
  const { runtime, slots } = setupClient(t)
  const tree = await runtime.render(slots["settings.section"], {})
  const card = dispatchCardOf(tree)

  assert.equal(selectOf(card, "data-dsh-leader-dispatch-model"), undefined, "no dropdown without a list")
  assert.equal(findAll(card, (node) => node.props && node.props["data-dsh-leader-dispatch-note"] === "models").length, 1)
})

test("子代理默认值：选择立即 PATCH 对应字段，清空写 null", async (t) => {
  const server = serveApi(t)
  const { runtime, slots } = setupClient(t)
  let tree = await runtime.render(slots["settings.section"], {})

  const modelPick = (value) => selectOf(tree, "data-dsh-leader-dispatch-model").props.onChange({ target: { value } })
  const effortPick = (value) => selectOf(tree, "data-dsh-leader-dispatch-effort").props.onChange({ target: { value } })

  server.enqueueConfig({ ok: true, config: { dispatchModel: "provider-a/model-x" }, errors: [] })
  await modelPick("provider-a/model-x")
  await flush()
  tree = await runtime.render(slots["settings.section"], {})

  let calls = server.configCalls()
  assert.equal(calls.length, 1, "one PATCH per change")
  assert.equal(calls[0].url, "/dsh-leader/api/config")
  assert.equal(calls[0].init.method, "PATCH")
  assert.equal(calls[0].init.headers["content-type"], "application/json")
  assert.deepEqual(JSON.parse(calls[0].init.body), { dispatchModel: "provider-a/model-x" })
  assert.equal(selectOf(tree, "data-dsh-leader-dispatch-model").props.value, "provider-a/model-x", "the choice stays after the write")

  server.enqueueConfig({ ok: true, config: { dispatchModel: null }, errors: [] })
  await modelPick("")
  await flush()
  tree = await runtime.render(slots["settings.section"], {})
  assert.deepEqual(JSON.parse(server.configCalls()[1].init.body), { dispatchModel: null }, "clearing writes null")
  assert.equal(selectOf(tree, "data-dsh-leader-dispatch-model").props.value, "")

  server.enqueueConfig({ ok: true, config: { dispatchEffort: "xhigh" }, errors: [] })
  await effortPick("xhigh")
  await flush()
  tree = await runtime.render(slots["settings.section"], {})
  assert.deepEqual(JSON.parse(server.configCalls()[2].init.body), { dispatchEffort: "xhigh" }, "effort writes its own key only")
  assert.equal(selectOf(tree, "data-dsh-leader-dispatch-effort").props.value, "xhigh")

  server.enqueueConfig({ ok: true, config: { dispatchEffort: null }, errors: [] })
  await effortPick("")
  await flush()
  tree = await runtime.render(slots["settings.section"], {})
  assert.deepEqual(JSON.parse(server.configCalls()[3].init.body), { dispatchEffort: null }, "effort clears to null too")
  assert.equal(selectOf(tree, "data-dsh-leader-dispatch-effort").props.value, "")
})

test("子代理默认值：PATCH 失败 → 错误行出现，选择保留", async (t) => {
  const server = serveApi(t)
  const { runtime, slots } = setupClient(t)
  let tree = await runtime.render(slots["settings.section"], {})

  server.enqueueConfig(new Error("write failed"))
  await selectOf(tree, "data-dsh-leader-dispatch-model").props.onChange({ target: { value: "provider-b/model-y" } })
  await flush()
  tree = await runtime.render(slots["settings.section"], {})

  const alert = findAll(tree, (node) => node.props && node.props["data-dsh-leader-save-error"] === "model")[0]
  assert.ok(alert, "the failure gets its own row")
  assert.equal(alert.props.role, "alert")
  assert.match(textOf(alert), /Cannot reach the Leader API/)
  assert.equal(selectOf(tree, "data-dsh-leader-dispatch-model").props.value, "provider-b/model-y", "the picked value stays on screen")
  assert.equal(selectOf(tree, "data-dsh-leader-dispatch-model").props.disabled, false, "the selects release after the failure")
})

test("子代理默认值：/state 回填两个下拉（列表外的值也保留）", async (t) => {
  serveApi(t, {
    state: Object.assign({}, STATE, { dispatchModel: "provider-c/model-z", dispatchEffort: "medium" }),
  })
  const { runtime, slots } = setupClient(t)
  const tree = await runtime.render(slots["settings.section"], {})
  const card = dispatchCardOf(tree)

  const model = selectOf(card, "data-dsh-leader-dispatch-model")
  assert.equal(model.props.value, "provider-c/model-z", "the configured model is selected")
  assert.deepEqual(optionValuesOf(model), ["", "provider-c/model-z", "provider-a/model-x", "provider-b/model-y"], "a value outside the allowed list stays visible")
  assert.equal(selectOf(card, "data-dsh-leader-dispatch-effort").props.value, "medium")
})

test("子代理默认值：中文 locale 使用中文文案与官方设置名", async (t) => {
  serveApi(t, { models: { allowedModels: [] } })
  const { runtime, slots } = setupClient(t, { locale: "zh-CN" })
  const tree = await runtime.render(slots["settings.section"], {})
  const card = dispatchCardOf(tree)

  assert.match(textOf(card), /子代理模型/)
  assert.match(textOf(card), /跟随主模型/)
  assert.match(textOf(card), /允许 Agent 为子智能体选择模型/)
  assert.match(textOf(card), /思考等级/)
  assert.doesNotMatch(textOf(card), /Follow main model/)
})

test("插件详情页：不出现可写卡片，界面保持只读", async (t) => {
  serveApi(t)
  const { runtime, slots } = setupClient(t)
  const tree = await runtime.render(slots["plugins.detail.section"], { subject: { kind: "item", id: "dsh-leader" } })

  assert.equal(findAll(tree, (node) => node.type === "select").length, 0, "no writable control in the plugins detail")
  assert.equal(findAll(tree, (node) => node.props && node.props["data-dsh-leader-card"] === "dispatch").length, 0, "the subagent card stays on the settings page")
})
