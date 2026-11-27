/**
 * dsh-leader — Client half.
 *
 * One settings page ("Leader 合同" / "Leader Contract") for the beta2 host HTTP
 * API under /dsh-leader/api: state and runtime config. The contract text is
 * file-only ($DSH_HOME/dsh-leader/protocol.md, else the bundled
 * protocol.default.md) and is never rendered here. Every write goes through the
 * host API; no JSX, no imports, no build, inline styles only.
 *
 * Language follows the DSH GUI locale (ctx.locale snapshot "active"): zh* shows
 * Chinese, every other locale shows English. No dictionary registration is
 * needed because the copy lives in this bundle.
 *
 * The same card is also contributed to the Plugins page detail sections
 * (plugins.detail.section), so the controls are reachable from "插件" as well.
 */
window.__ModuleLoader__.load({
  id: "dsh-leader",
  factory: (require) => {
    const React = require("react")
    const h = React.createElement
    const { useCallback, useEffect, useRef, useState } = React

    const API_BASE = "/dsh-leader/api"

    /* All user-visible copy. zh follows the DSH locale when it starts with "zh";
       every other active locale uses en. */
    const m = (zh, en) => ({ zh: zh, en: en })
    const MODES = ["off", "audit", "enforce"]
    const MESSAGES = {
      "nav.label": m("Leader 合同", "Leader Contract"),
      "page.desc": m(
        "只读状态：本插件这一轮接管了什么、各道门禁在哪一档。数据来自 GET /dsh-leader/api/state，本页没有任何可写控件。",
        "Read-only status: what this plugin takes over this turn and where each gate sits. Data comes from GET /dsh-leader/api/state; this page has no writable control."),
      "section.loading": m("读取中…", "Loading…"),
      "summary.on": m("生效中", "Active"),
      "summary.off": m("已关闭", "Off"),
      "summary.runtimeOverride": m("运行期覆盖", "runtime override"),
      "group.contract": m("合同注入", "Contract injection"),
      "group.selfExec": m("自我执行门禁", "Self-execution gate"),
      "group.dispatch": m("派活门禁", "Dispatch gate"),
      "group.runtime": m("运行", "Runtime"),
      "group.version": m("版本", "Version"),
      "stat.source": m("文本来源", "Text source"),
      "stat.lines": m("协议行数", "Protocol lines"),
      "stat.selfExecWrite": m("变更调用", "Mutating calls"),
      "stat.selfExecRead": m("连读调用", "Read & run calls"),
      "stat.routeGate": m("路由门禁", "Route gate"),
      "stat.modelCheck": m("模型/等级核对", "Model & effort check"),
      "stat.active": m("活跃子代理", "Active subagents"),
      "stat.audit": m("审计事件", "Audit events"),
      "stat.version": m("版本号", "Version"),
      "mode.off": m("off · 不介入", "off · no gate"),
      "mode.audit": m("audit · 只记录", "audit · record"),
      "mode.enforce": m("enforce · 拦截", "enforce · block"),
      "status.sourceOverride": m("用户覆盖 protocol.md", "User override protocol.md"),
      "status.sourceDefault": m("出厂默认 protocol.default.md", "Bundled protocol.default.md"),
      "unit.lines": m("行", "lines"),
      "unit.entries": m("条", "entries"),
      "err.connect": m("无法连接 Leader 接口 ", "Cannot reach the Leader API "),
      "err.read": m("读取接口响应失败：", "Failed to read the API response: "),
      "err.http": m("HTTP ", "HTTP "),
      "err.request": m("请求失败", "Request failed"),
      "err.json": m("接口返回不是合法 JSON（HTTP ", "The API did not return valid JSON (HTTP "),
      "err.unknown": m("未知错误", "Unknown error"),
      "plugin.title": m("Leader 合同", "Leader Contract"),
      "plugin.note": m("完整页面在「设置 → Leader 合同」；只读状态，改配置走配置文件与 HTTP API。", "The full page lives in Settings → Leader Contract; it shows read-only status, and configuration changes go through the config file and HTTP API."),
    }

    const isZh = (snapshot) => {
      const active = snapshot && typeof snapshot.active === "string" ? snapshot.active : ""
      return /^zh/i.test(active)
    }
    const message = (lang, key) => {
      const entry = MESSAGES[key]
      if (!entry) return key
      return lang === "zh" ? entry.zh : entry.en
    }

    /* Host theme tokens with neutral fallbacks; every style stays inline. */
    const C = {
      text: "var(--dsw-alias-label-primary, inherit)",
      sub: "var(--dsw-alias-label-secondary, rgba(127,127,127,0.95))",
      faint: "var(--dsw-alias-label-tertiary, rgba(127,127,127,0.8))",
      border: "var(--dsw-alias-border-l2, rgba(127,127,127,0.35))",
      panel: "var(--dsw-alias-bg-layer-2, rgba(127,127,127,0.06))",
      accent: "#2F62F0",
      danger: "var(--dsw-alias-state-error-primary, #C0392B)",
      success: "var(--dsw-alias-state-success-primary, #2EA043)",
    }

    /* One stat row is the same box either way; the divider variant only adds
       its hairline, so rows stay 28-30px tall and never shift between groups. */
    const STAT_ROW = { display: "flex", flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, minHeight: 28, padding: "4px 0", boxSizing: "border-box", fontSize: 12.5, lineHeight: 1.5, minWidth: 0 }

    const S = {
      /* The page keeps only the card; 16px separates it from the blocks the
         host renders around this section, and no divider of ours sits outside
         the card. The card owns its width instead of trusting the host axis:
         width:100% + minWidth:0 fills either slot, and there is no max-width,
         align-self, height:100% or flex-grow to shrink or stretch it. */
      page: { boxSizing: "border-box", display: "flex", flexDirection: "column", gap: 16, width: "100%", minWidth: 0, flex: "0 0 auto", padding: "0 0 16px", color: C.text, fontSize: 13, lineHeight: 1.55 },
      /* One bordered card holds the heading, the summary badge, the rule and
         the four groups; the header rule and the row rules are the only
         hairlines on the page. */
      card: { boxSizing: "border-box", display: "flex", flexDirection: "column", gap: 0, width: "100%", minWidth: 0, flex: "0 0 auto", padding: 16, border: "1px solid " + C.border, borderRadius: 10, background: C.panel },
      headerRule: { height: 1, background: C.border, margin: "12px 0", flex: "0 0 auto" },
      /* Fixed rhythm inside the card: title 0, description 4px below the title,
         badge 8px below the description, then the rule and the grid. Every
         block is flex:0 0 auto so a stretching host cannot pull them apart. */
      headerBlock: { display: "flex", flexDirection: "column", gap: 0, width: "100%", minWidth: 0, flex: "0 0 auto" },
      title: { margin: 0, fontSize: 16, fontWeight: 600, lineHeight: 1.4 },
      heading: { margin: 0, fontSize: 13, fontWeight: 600, lineHeight: 1.5 },
      /* Running copy (not the card) keeps a readable measure on wide pages. */
      desc: { margin: "4px 0 0", fontSize: 12, lineHeight: 1.55, color: C.sub, maxWidth: 760 },
      /* Title line: the heading and the summary badge share one row; the copy
         follows underneath. Nothing here grows, so the card stays content-sized. */
      titleRow: { display: "flex", flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "nowrap", minWidth: 0, flex: "0 0 auto" },
      error: { margin: 0, padding: "8px 10px", border: "1px solid " + C.danger, borderRadius: 6, color: C.danger, background: "rgba(192,57,43,0.08)", fontSize: 12, lineHeight: 1.55, whiteSpace: "pre-wrap" },
      muted: { margin: 0, fontSize: 12, color: C.faint },
      summary: { display: "flex", alignItems: "center", gap: 8, flexWrap: "nowrap", minWidth: 0, flex: "0 0 auto", fontSize: 13, lineHeight: 1.5 },
      dotOn: { width: 8, height: 8, borderRadius: 999, background: C.success, flex: "0 0 auto" },
      dotOff: { width: 8, height: 8, borderRadius: 999, background: C.faint, flex: "0 0 auto" },
      tagOn: { display: "inline-flex", alignItems: "center", boxSizing: "border-box", height: 20, padding: "0 8px", borderRadius: 999, border: "1px solid " + C.success, background: "rgba(46,160,67,0.10)", color: C.success, fontSize: 12, lineHeight: "18px", whiteSpace: "nowrap" },
      tagOff: { display: "inline-flex", alignItems: "center", boxSizing: "border-box", height: 20, padding: "0 8px", borderRadius: 999, border: "1px solid " + C.border, background: "transparent", color: C.faint, fontSize: 12, lineHeight: "18px", whiteSpace: "nowrap" },
      tagWarn: { display: "inline-flex", alignItems: "center", boxSizing: "border-box", height: 20, padding: "0 8px", borderRadius: 999, border: "1px solid " + C.danger, background: "rgba(192,57,43,0.08)", color: C.danger, fontSize: 12, lineHeight: "18px", whiteSpace: "nowrap" },
      tagInfo: { display: "inline-flex", alignItems: "center", boxSizing: "border-box", height: 20, padding: "0 8px", borderRadius: 999, border: "1px solid " + C.accent, background: "rgba(47,98,240,0.08)", color: C.accent, fontSize: 12, lineHeight: "18px", whiteSpace: "nowrap" },
      groupList: { display: "grid", gridTemplateColumns: "repeat(4, minmax(0, 1fr))", gap: 16, width: "100%", minWidth: 0, flex: "0 0 auto", alignItems: "start" },
      statGroup: { display: "flex", flexDirection: "column", gap: 4, width: "100%", minWidth: 0 },
      statList: { display: "flex", flexDirection: "column", width: "100%", minWidth: 0 },
      statRow: STAT_ROW,
      statRowDivider: Object.assign({}, STAT_ROW, { borderTop: "1px solid " + C.border }),
      statLabel: { flex: "0 0 auto", color: C.sub, whiteSpace: "nowrap" },
      statValue: { flex: "1 1 auto", minWidth: 0, color: C.text, fontVariantNumeric: "tabular-nums", textAlign: "right", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" },
      pluginSection: { boxSizing: "border-box", display: "flex", flexDirection: "column", width: "100%", minWidth: 0 },
    }

    const messageOf = (error, t) => (error instanceof Error && error.message ? error.message : t("err.unknown"))

    async function requestJson(path, init, t) {
      let response
      try {
        response = await fetch(API_BASE + path, init)
      } catch (error) {
        throw new Error(t("err.connect") + API_BASE + path + ": " + messageOf(error, t))
      }
      let raw = ""
      try {
        raw = await response.text()
      } catch (error) {
        throw new Error(t("err.read") + messageOf(error, t))
      }
      let body = null
      if (raw.trim().length > 0) {
        try { body = JSON.parse(raw) } catch { body = null }
      }
      if (!response.ok) {
        const detail = (body && body.error && body.error.message)
          || (body && Array.isArray(body.errors) && body.errors.length > 0 ? body.errors.join("; ") : "")
          || raw.trim().slice(0, 300) || response.statusText || t("err.request")
        const failure = new Error(t("err.http") + response.status + ": " + detail)
        failure.body = body
        throw failure
      }
      if (!body || typeof body !== "object") throw new Error(t("err.json") + response.status + ")")
      return body
    }

    /* Read-only renderers: a badge, a gate-mode badge, and one label/value row.
       Nothing here takes an event handler. */
    function Tag({ tone, children }) {
      const style = tone === "on" ? S.tagOn : tone === "warn" ? S.tagWarn : tone === "info" ? S.tagInfo : S.tagOff
      return h("span", { style: style }, children)
    }

    function ModeTag({ mode, t }) {
      if (typeof mode !== "string" || mode.length === 0) return h(Tag, { tone: "off" }, "—")
      if (!MODES.includes(mode)) return h(Tag, { tone: "info" }, mode)
      return h(Tag, { tone: mode === "enforce" ? "warn" : mode === "audit" ? "info" : "off" }, t("mode." + mode))
    }

    function Stat({ label, children, divider }) {
      /* Values stay on the label line; anything too long is ellipsized, and the
         spans carry the full text in title so the cut copy stays reachable. */
      const full = typeof children === "string" || typeof children === "number" ? String(children) : undefined
      return h("div", { style: divider ? S.statRowDivider : S.statRow },
        h("span", { style: S.statLabel, title: typeof label === "string" ? label : undefined }, label),
        h("span", { style: S.statValue, title: full }, children))
    }

    function StatGroup({ title, children }) {
      /* Every row but the first carries a hairline; the last row never does. */
      const rows = (Array.isArray(children) ? children : [children])
        .filter((row) => row !== null && row !== undefined && row !== false)
      return h("div", { style: S.statGroup },
        h("h3", { style: S.heading }, title),
        h("div", { style: S.statList }, rows.map((row, index) => (
          index === 0 ? row : h(Stat, { label: row.props.label, divider: true }, row.props.children)
        ))))
    }

    function LeaderSettingsPage(props) {
      const t = props.t
      const embedded = props.embedded === true
      const [stateData, setStateData] = useState(null)
      const [stateError, setStateError] = useState("")
      const [stateLoading, setStateLoading] = useState(true)
      const stateSeq = useRef(0)

      /* Read-only page: one GET /state on mount. No refresh control, no PATCH,
         no input of any kind — every value below is display only. */
      const loadState = useCallback(async () => {
        const seq = ++stateSeq.current
        setStateLoading(true)
        try {
          const data = await requestJson("/state", undefined, t)
          if (seq !== stateSeq.current) return
          setStateError("")
          setStateData(data)
        } catch (error) {
          if (seq === stateSeq.current) setStateError(messageOf(error, t))
        } finally {
          if (seq === stateSeq.current) setStateLoading(false)
        }
      }, [t])

      useEffect(() => { loadState() }, [loadState])

      const data = stateData
      const DASH = "—"
      const amount = (value, unit) => {
        if (typeof value !== "number" || !Number.isFinite(value)) return DASH
        return unit ? value + " " + unit : String(value)
      }
      const choice = (value, key) => {
        if (typeof value !== "string" || value.length === 0) return DASH
        return t(key)
      }

      /* /state.enabled is the effective global switch; globalOverride only says
         that value came from a runtime /leader on|off override, so it must never
         flip the state shown here (F6, docs/VERIFY-0.2.3.md). */
      const status = data
        ? h("div", { style: S.summary },
          h("span", { style: data.enabled === true ? S.dotOn : S.dotOff, "aria-hidden": true }),
          h(Tag, { tone: data.enabled === true ? "on" : "off" }, data.enabled === true ? t("summary.on") : t("summary.off")),
          data.globalOverride === true ? h(Tag, { tone: "info" }, t("summary.runtimeOverride")) : null)
        : h("p", { style: S.muted }, stateLoading ? t("section.loading") : "")

      const statusList = data
        ? h("div", { style: S.groupList, "data-dsh-leader-groups": "grid" },
          h(StatGroup, { title: t("group.contract") },
            h(Stat, { label: t("stat.source") }, choice(data.source, data.source === "override" ? "status.sourceOverride" : "status.sourceDefault")),
            h(Stat, { label: t("stat.lines") }, amount(data.lines, t("unit.lines")))),
          h(StatGroup, { title: t("group.selfExec") },
            h(Stat, { label: t("stat.selfExecWrite") }, h(ModeTag, { mode: data.selfExecCheck, t: t })),
            h(Stat, { label: t("stat.selfExecRead") }, h(ModeTag, { mode: data.selfExecReadRun, t: t }))),
          h(StatGroup, { title: t("group.dispatch") },
            h(Stat, { label: t("stat.routeGate") }, h(ModeTag, { mode: data.routeGate, t: t })),
            h(Stat, { label: t("stat.modelCheck") }, h(ModeTag, { mode: data.routeModelCheck, t: t }))),
          h(StatGroup, { title: t("group.runtime") },
            h(Stat, { label: t("stat.active") }, amount(data.activeCount, null)),
            h(Stat, { label: t("stat.audit") }, amount(data.auditCounts && data.auditCounts.entries, t("unit.entries"))),
            typeof data.version === "string" && data.version.length > 0
              ? h(Stat, { label: t("stat.version") }, data.version)
              : null))
        : null

      const stateAlert = stateError ? h("div", { role: "alert", style: S.error }, stateError) : null

      /* The whole status area lives in one card: heading, copy and badge on
         top, then the rule, then the four groups. */
      /* Badge rides the title line; the description keeps its own row and the
         alert (when there is one) follows below. */
      const heading = embedded
        ? h("div", { style: S.headerBlock },
          h("div", { style: S.titleRow }, h("h3", { style: S.heading }, t("plugin.title")), status),
          h("p", { style: S.desc }, t("plugin.note")),
          stateAlert)
        : h("div", { style: S.headerBlock },
          h("div", { style: S.titleRow }, h("h2", { style: S.title }, t("nav.label")), status),
          h("p", { style: S.desc }, t("page.desc")),
          stateAlert)

      return h("section", { style: S.page, "data-dsh-leader-status": "readonly" },
        h("div", { style: S.card, "data-dsh-leader-card": "card" },
          heading,
          h("div", { style: S.headerRule, role: "separator", "data-dsh-leader-rule": "header" }),
          statusList))
    }

    function isLeaderSubject(subject) {
      if (!subject || typeof subject !== "object") return false
      if (subject.kind === "bundle" && subject.pkg && subject.pkg.name === "dsh-leader") return true
      if (subject.kind === "row" && subject.pkg && subject.pkg.name === "dsh-leader") return true
      if (subject.kind === "row" && subject.row && subject.row.moduleName === "dsh-leader") return true
      if (subject.kind === "item" && subject.id === "dsh-leader") return true
      return false
    }

    function LeaderPluginSection(props) {
      if (!isLeaderSubject(props.subject)) return null
      return h("section", { style: S.pluginSection, "data-dsh-leader-section": "plugin" },
        h(LeaderSettingsPage, Object.assign({}, props, { embedded: true })))
    }

    /* Wide layout lives in the inline style so the grid is correct even before
       this sheet lands; the media block narrows it below 760px and 420px, and
       !important is what lets a sheet rule beat the inline declaration. */
    const GRID_STYLE_ID = "dsh-leader-status-grid"
    const GRID_CSS = [
      '@media (max-width: 759.98px) { [data-dsh-leader-groups="grid"] { grid-template-columns: repeat(2, minmax(0, 1fr)) !important; } }',
      '@media (max-width: 419.98px) { [data-dsh-leader-groups="grid"] { grid-template-columns: minmax(0, 1fr) !important; } }',
    ].join("\n")

    function ensureGridStyles(doc) {
      if (!doc || !doc.head || typeof doc.createElement !== "function") return
      if (doc.getElementById(GRID_STYLE_ID)) return
      const style = doc.createElement("style")
      style.id = GRID_STYLE_ID
      style.textContent = GRID_CSS
      doc.head.appendChild(style)
    }

    function LeaderIcon({ size }) {
      const edge = typeof size === "number" && size > 0 ? size : 16
      return h("svg", { viewBox: "0 0 16 16", width: edge, height: edge, "aria-hidden": "true", fill: "none", stroke: "currentColor", strokeWidth: 1.3, strokeLinecap: "round", strokeLinejoin: "round" },
        h("path", { d: "M3.6 1.9h5.1l3.7 3.7v8.5H3.6z" }),
        h("path", { d: "M8.7 2v3.6h3.7" }),
        h("path", { d: "M5.9 8.4h4.2M5.9 10.7h4.2" }))
    }

    return {
      inject: ["slots", "locale"],
      apply(ctx) {
        if (typeof document !== "undefined") ensureGridStyles(document)
        const readLocale = () => {
          try {
            const snapshot = ctx.locale.getSnapshot()
            return snapshot && typeof snapshot === "object" ? snapshot : { active: "en", locales: [], revision: 0 }
          } catch (err) {
            return { active: "en", locales: [], revision: 0 }
          }
        }
        const currentLang = () => (isZh(readLocale()) ? "zh" : "en")
        const navLabel = () => message(currentLang(), "nav.label")


        function LocaleBound(Component, extra) {
          return function LocaleBoundComponent(props) {
            const [snapshot, setSnapshot] = useState(() => readLocale())
            const lang = isZh(snapshot) ? "zh" : "en"
            const langRef = useRef(lang)
            langRef.current = lang
            const t = useCallback((key) => message(langRef.current, key), [])
            useEffect(() => {
              const update = () => setSnapshot(readLocale())
              update()
              return ctx.locale.subscribe(update)
            }, [])
            return h(Component, Object.assign({}, props, extra, { t: t, lang: lang }))
          }
        }

        const BoundSettingsPage = LocaleBound(LeaderSettingsPage)
        const BoundPluginSection = LocaleBound(LeaderPluginSection)

        ctx.slots.inject("settings.section", () => ctx.slots.register({
          name: "settings.section",
          id: "dsh-leader",
          order: 5,
          label: navLabel,
        }, BoundSettingsPage))

        ctx.slots.inject("settings.section.icon", () => ctx.slots.register({
          name: "settings.section.icon",
          id: "dsh-leader",
          order: 5,
        }, LeaderIcon))

        ctx.slots.inject("plugins.detail.section", () => ctx.slots.register({
          name: "plugins.detail.section",
          id: "dsh-leader",
          order: 40,
        }, BoundPluginSection))
      },
    }
  },
})
