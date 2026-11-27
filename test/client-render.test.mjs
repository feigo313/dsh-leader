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
  serveState(t)
  const { runtime, slots, injected } = loadClient()
  const tree = await runtime.render(slots["settings.section"], {})

  assert.equal(tree.type, "section")
  assert.equal(tree.props["data-dsh-leader-status"], "readonly")

  const card = cardOf(tree)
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
  assert.equal(titleRow.children.length, 2, "title line holds only the heading and the badge")
  assert.equal(titleRow.children[0].type, "h2")
  assert.equal(findAll(titleRow, (node) => node.type === "h2")[0].props.style.margin, 0, "title carries no margin")
  assert.equal(textOf(titleRow.children[1]), "Active", "badge follows the title")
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
  serveState(t)
  const { runtime, slots } = loadClient()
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
  serveState(t)
  const { runtime, slots } = loadClient()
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
