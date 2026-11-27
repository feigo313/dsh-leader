import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const CLIENT = fileURLToPath(new URL("../client.js", import.meta.url))
const STATE = {
  enabled: true,
  globalOverride: false,
  source: "default",
  lines: 42,
  selfExecCheck: "enforce",
  selfExecReadRun: "audit",
  routeGate: "enforce",
  routeModelCheck: "audit",
  archiveOnComplete: true,
  reuseWindowMinutes: 15,
  activeCount: 2,
  auditCounts: { entries: 7 },
  version: "0.2.10",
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
      return { type, props: Object.assign({}, props || {}, { children: flat }), children: flat }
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
      await Promise.all(results.map((value) => (value && typeof value.then === "function" ? value : null)))
      await new Promise((resolve) => setImmediate(resolve))
      if (!dirty && !ranEffects) return tree
    }
    throw new Error("render did not settle")
  }

  return { React, render }
}

function loadClient() {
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
      getSnapshot: () => ({ active: "en", locales: ["en"], revision: 1 }),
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
  return { runtime, slots }
}

function serveState(t) {
  const previous = globalThis.fetch
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    statusText: "OK",
    text: async () => JSON.stringify(STATE),
  })
  t.after(() => { globalThis.fetch = previous })
}

const isHost = (node) => typeof node.type === "string"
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
const headingsOf = (tree) => findAll(tree, (node) => node.type === "h3").map(textOf)

test("设置页：状态组横排成 grid，整行铺满，不再有分隔条", async (t) => {
  serveState(t)
  const { runtime, slots } = loadClient()
  const tree = await runtime.render(slots["settings.section"], {})

  assert.equal(tree.type, "section")
  assert.equal(tree.props["data-dsh-leader-status"], "readonly")
  assert.equal(findAll(tree, (node) => node.props && node.props.role === "separator").length, 0, "no standalone divider")

  const grids = findAll(tree, (node) => node.props && node.props["data-dsh-leader-groups"] === "grid")
  assert.equal(grids.length, 1, "one status grid")
  const style = grids[0].props.style
  assert.equal(style.display, "grid", "status list is a grid")
  assert.match(style.gridTemplateColumns, /repeat\(auto-fit, minmax\(220px, 1fr\)\)/, "auto-fit minmax columns")
  assert.equal(style.width, "100%", "grid spans the container")

  const groups = grids[0].children.filter(isHost)
  assert.equal(groups.length, 5, "five stat groups")
  assert.deepEqual(headingsOf(grids[0]), ["Contract injection", "Self-execution gate", "Dispatch gate", "Runtime", "Version"])
  assert.ok(!/Archiving|Archive on completion|Reuse window/.test(textOf(grids[0])), "archiving group is gone")
})

test("插件详情页：标题与状态卡之间没有空块或分隔线，状态组同样横排", async (t) => {
  serveState(t)
  const { runtime, slots } = loadClient()
  const tree = await runtime.render(slots["plugins.detail.section"], { subject: { kind: "item", id: "dsh-leader" } })

  assert.equal(tree.type, "section")
  assert.equal(tree.props["data-dsh-leader-section"], "plugin")
  assert.ok(!/borderTop|marginTop|paddingTop/.test(JSON.stringify(tree.props.style)), "plugin card keeps no top band")
  assert.equal(findAll(tree, (node) => node.props && node.props.role === "separator").length, 0, "no divider in the detail section")

  const banded = findAll(tree, (node) => {
    const style = node.props && node.props.style
    return Boolean(style && (style.borderTop || style.marginTop || style.paddingTop))
  })
  assert.equal(banded.length, 0, "no top banding between the version row and the status card")

  const grids = findAll(tree, (node) => node.props && node.props["data-dsh-leader-groups"] === "grid")
  assert.equal(grids.length, 1, "one status grid")
  assert.equal(grids[0].props.style.display, "grid")

  assert.deepEqual(headingsOf(tree), ["Leader Contract", "Contract injection", "Self-execution gate", "Dispatch gate", "Runtime", "Version"])
  assert.ok(!/Archiving|Archive on completion|Reuse window/.test(textOf(tree)), "archiving copy is gone from the detail card")
})
