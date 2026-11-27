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
      const childProps = flat.length === 0 ? undefined : flat.length === 1 ? flat[0] : flat
      return { type, props: Object.assign({}, props || {}, { children: childProps }), children: flat }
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
  const injected = []
  const previousDocument = globalThis.document
  globalThis.document = {
    head: { appendChild: (node) => { injected.push(node) } },
    createElement: () => ({}),
    getElementById: () => null,
  }
  try {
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
  } finally {
    globalThis.document = previousDocument
  }
  return { runtime, slots, injected }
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
const groupsOf = (tree) => {
  const grid = findAll(tree, (node) => node.props && node.props["data-dsh-leader-groups"] === "grid")[0]
  assert.ok(grid, "status grid exists")
  return grid.children.filter((node) => node.type === "div")
}
const statRowsOf = (group) => findAll(group, (node) => node.props && node.props.style && node.props.style.display === "flex" && node.props.style.flexDirection === "row")

test("设置页：四组横排 grid、每行 label/value 同排、长值截断", async (t) => {
  serveState(t)
  const { runtime, slots, injected } = loadClient()
  const tree = await runtime.render(slots["settings.section"], {})

  assert.equal(tree.type, "section")
  assert.equal(tree.props["data-dsh-leader-status"], "readonly")
  assert.equal(findAll(tree, (node) => node.props && node.props.role === "separator").length, 0, "no standalone divider")

  const groups = groupsOf(tree)
  assert.equal(groups.length, 4, "four stat groups")
  assert.deepEqual(headingsOf(tree), ["Contract injection", "Self-execution gate", "Dispatch gate", "Runtime"])

  const gridStyle = findAll(tree, (node) => node.props && node.props["data-dsh-leader-groups"] === "grid")[0].props.style
  assert.equal(gridStyle.display, "grid")
  assert.equal(gridStyle.gridTemplateColumns, "repeat(4, minmax(0, 1fr))", "four equal columns")
  assert.match(gridStyle.gridTemplateColumns, /^repeat\(4, minmax\(0, 1fr\)\)$/, "four minmax tracks")
  assert.equal(gridStyle.gap, 16)

  for (const group of groups) {
    const rows = statRowsOf(group)
    assert.ok(rows.length >= 2, "each group keeps its stats")
    for (const row of rows) {
      const style = row.props.style
      assert.equal(style.display, "flex")
      assert.equal(style.flexDirection, "row", "label and value share one row")
      assert.equal(style.justifyContent, "space-between", "label left, value right")
      assert.equal(style.flexWrap, undefined, "rows never wrap")
      assert.equal(row.children.length, 2, "one label span and one value span")
      const [label, value] = row.children
      assert.equal(label.type, "span")
      assert.equal(value.type, "span")
      assert.equal(label.props.style.whiteSpace, "nowrap", "label stays on one line")
      assert.equal(value.props.style.whiteSpace, "nowrap", "value stays on one line")
      assert.equal(value.props.style.overflow, "hidden")
      assert.equal(value.props.style.textOverflow, "ellipsis")
      assert.equal(value.props.style.textAlign, "right")
      assert.equal(value.props.style.minWidth, 0)
    }
  }

  const contractRows = statRowsOf(groups[0])
  assert.deepEqual(contractRows.map((row) => textOf(row.children[0])), ["Text source", "Protocol lines"])
  const sourceRow = contractRows[0]
  assert.equal(textOf(sourceRow.children[1]), "User override protocol.md", "long value stays one line")
  assert.equal(sourceRow.children[1].props.title, "User override protocol.md", "full value kept in title")

  const runtimeRows = statRowsOf(groups[3])
  assert.deepEqual(runtimeRows.map((row) => textOf(row.children[0])), ["Active subagents", "Audit events", "Version"])
  assert.equal(runtimeRows[2].props.children.length, 2, "version folds into the runtime group")

  assert.equal(injected.length, 1, "one layout sheet injected")
  const css = injected[0].textContent
  assert.match(css, /max-width: 759\.98px/, "two-column breakpoint below 760px")
  assert.match(css, /repeat\(2, minmax\(0, 1fr\)\) \!important/)
  assert.match(css, /max-width: 419\.98px/, "single-column breakpoint below 420px")
  assert.match(css, /grid-template-columns: minmax\(0, 1fr\) \!important/)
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

  const groups = groupsOf(tree)
  assert.equal(groups.length, 4, "four stat groups")
  assert.deepEqual(headingsOf(tree), ["Leader Contract", "Contract injection", "Self-execution gate", "Dispatch gate", "Runtime"])
  assert.ok(!/Archiving|Archive on completion|Reuse window/.test(textOf(tree)), "archiving copy is gone from the detail card")
})

test("stub 几何：每组行数与行内两栏结构", async (t) => {
  serveState(t)
  const { runtime, slots } = loadClient()
  const tree = await runtime.render(slots["settings.section"], {})
  const geometry = groupsOf(tree).map((group) => {
    const rows = statRowsOf(group).map((row) => ({
      label: textOf(row.children[0]),
      value: textOf(row.children[1]),
      labelFlex: row.children[0].props.style.flex,
      valueFlex: row.children[1].props.style.flex,
      valueMinWidth: row.children[1].props.style.minWidth,
    }))
    return { group: textOf(findAll(group, (node) => node.type === "h3")[0]), rowCount: rows.length, rows }
  })
  if (process.env.DSH_LAYOUT_REPORT === "1") {
    console.log(JSON.stringify({ columns: 4, gap: 16, groups: geometry }, null, 2))
  }
  assert.deepEqual(geometry.map((entry) => entry.rowCount), [2, 2, 2, 3])
})
