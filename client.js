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

    /* The status card reads itself once when it mounts. The corner refresh
       button is the only way to ask for another read-only GET, and it is the
       only control on the card: no poll, no timer and no global listener. */

    /* All user-visible copy. zh follows the DSH locale when it starts with "zh";
       every other active locale uses en. */
    const m = (zh, en) => ({ zh: zh, en: en })
    const MODES = ["off", "audit", "enforce"]
    const MESSAGES = {
      "nav.label": m("Leader 合同", "Leader Contract"),
      "page.desc": m(
        "只读状态：本插件这一轮接管了什么、各道门禁在哪一档。数据来自 GET /dsh-leader/api/state；下方「子代理模型」卡片可改两个默认值。",
        "Read-only status: what this plugin takes over this turn and where each gate sits, from GET /dsh-leader/api/state. The Subagent model card below holds the two writable defaults."),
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
      "action.refresh": m("刷新", "Refresh"),
      "action.refreshing": m("刷新中", "Refreshing"),
      "group.subagent": m("子代理模型", "Subagent model"),
      "group.subagent.desc": m("默认跟随主模型：子代理沿用主模型与其默认思考等级。", "By default subagents follow the main model and its default reasoning effort."),
      "field.dispatchModel": m("默认模型", "Default model"),
      "field.dispatchEffort": m("思考等级", "Reasoning effort"),
      "option.followMain": m("跟随主模型", "Follow main model"),
      "models.none": m("宿主没有可用子代理模型：请到官方设置「允许 Agent 为子智能体选择模型」里添加。", "No subagent models are available: add them in the official setting “Allow the agent to choose models for subagents”."),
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

    /* 子代理默认值的思考等级：与 lib/config.js 的 DISPATCH_EFFORTS 同一口径。
       客户端包在浏览器里跑，不能 import lib，改动必须两边同步。 */
    const DISPATCH_EFFORTS = ["low", "medium", "high", "xhigh", "none"]

    const textOrNull = (value) => {
      if (typeof value !== "string") return null
      const text = value.trim()
      return text.length > 0 ? text : null
    }

    const effortOrNull = (value) => {
      const text = textOrNull(value)
      if (text === null) return null
      const effort = text.toLowerCase()
      return DISPATCH_EFFORTS.includes(effort) ? effort : null
    }

    /* 一个 /models 条目 → { value, label }。字符串按 provider/model 原样；
       对象优先 provider + model/id 组成 id，显示名优先 name/label。 */
    function modelOptionOf(item) {
      if (typeof item === "string") {
        const text = item.trim()
        return text.length > 0 ? { value: text, label: text } : null
      }
      if (item === null || typeof item !== "object" || Array.isArray(item)) return null
      const provider = textOrNull(item.provider)
      const bare = textOrNull(item.id) ?? textOrNull(item.model) ?? textOrNull(item.value)
      let value = bare
      if (provider !== null && value !== null && !value.startsWith(provider + "/")) value = provider + "/" + value
      value = value ?? textOrNull(item.name)
      if (value === null) return null
      const label = textOrNull(item.name) ?? textOrNull(item.label) ?? value
      return { value, label }
    }

    /* /models 的选项：宿主给 models（官方设置「允许 Agent 为子智能体选择模型」
       勾选结果的归一列表），也接受 allowedModels 别名；enabled === false（或
       selectionDisabled === true）表示官方开关关着，等同没有可选模型。enabled
       为 null（env 兜底，不是官方状态）时按列表本身放行。重复值只留第一条。 */
    function modelOptionsOf(info) {
      if (info === null || typeof info !== "object") return []
      /* enabled/selectionDisabled 是宿主官方开关：关掉时列表只作参考展示，
         子代理不能选，这里一律按「没有可选模型」处理。 */
      if (info.enabled === false || info.selectionDisabled === true) return []
      const list = Array.isArray(info.allowedModels)
        ? info.allowedModels
        : (Array.isArray(info.models) ? info.models : [])
      const options = []
      for (const item of list) {
        const option = modelOptionOf(item)
        if (option === null) continue
        if (options.some((row) => row.value === option.value)) continue
        options.push(option)
      }
      return options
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

    /* The single control on the card: a read-only refresh. It asks for one more
       GET /state and never writes, so the card stays read-only. marginLeft:auto
       parks it at the top-right corner of the title line, and minWidth keeps
       the label swap from resizing it. */
    const REFRESH_BASE = {
      display: "inline-flex",
      alignItems: "center",
      justifyContent: "center",
      boxSizing: "border-box",
      height: 24,
      minWidth: 64,
      padding: "0 10px",
      marginLeft: "auto",
      flex: "0 0 auto",
      border: "1px solid " + C.border,
      borderRadius: 6,
      background: "transparent",
      color: C.text,
      fontFamily: "inherit",
      fontSize: 12,
      lineHeight: "20px",
      cursor: "pointer",
      whiteSpace: "nowrap",
    }

    /* 子代理默认值卡：一行一个标签 + 原生下拉，行高与只读卡的状态行同档。
       下拉自己吃掉剩余宽度，窄屏也不会把标签挤到换行。 */
    const DISPATCH_ROW = { display: "flex", flexDirection: "row", alignItems: "center", gap: 12, minHeight: 32, padding: "4px 0", boxSizing: "border-box", width: "100%", minWidth: 0 }
    /* 原生下拉自己带一层底色：透明底在深色主题里会让展开列表与文字撞色，
       用宿主的 layer-1，取不到时退回半透明灰。 */
    const SELECT_BASE = { flex: "1 1 auto", minWidth: 0, boxSizing: "border-box", height: 28, padding: "0 8px", border: "1px solid " + C.border, borderRadius: 6, background: "var(--dsw-alias-bg-layer-1, rgba(127,127,127,0.12))", color: C.text, fontFamily: "inherit", fontSize: 12.5, lineHeight: "20px", cursor: "pointer" }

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
      refresh: REFRESH_BASE,
      refreshBusy: Object.assign({}, REFRESH_BASE, { color: C.faint, cursor: "default", opacity: 0.65 }),
      groupList: { display: "grid", gridTemplateColumns: "repeat(4, minmax(0, 1fr))", gap: 16, width: "100%", minWidth: 0, flex: "0 0 auto", alignItems: "start" },
      statGroup: { display: "flex", flexDirection: "column", gap: 4, width: "100%", minWidth: 0 },
      statList: { display: "flex", flexDirection: "column", width: "100%", minWidth: 0 },
      statRow: STAT_ROW,
      statRowDivider: Object.assign({}, STAT_ROW, { borderTop: "1px solid " + C.border }),
      statLabel: { flex: "0 0 auto", color: C.sub, whiteSpace: "nowrap" },
      statValue: { flex: "1 1 auto", minWidth: 0, color: C.text, fontVariantNumeric: "tabular-nums", textAlign: "right", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" },
      pluginSection: { boxSizing: "border-box", display: "flex", flexDirection: "column", width: "100%", minWidth: 0 },
      cardDesc: { margin: "4px 0 0", fontSize: 12, lineHeight: 1.55, color: C.sub },
      note: { margin: 0, fontSize: 12, lineHeight: 1.55, color: C.faint },
      dispatchBody: { display: "flex", flexDirection: "column", width: "100%", minWidth: 0, flex: "0 0 auto" },
      dispatchRow: DISPATCH_ROW,
      dispatchRowDivider: Object.assign({}, DISPATCH_ROW, { borderTop: "1px solid " + C.border }),
      dispatchLabel: { flex: "0 0 auto", minWidth: 96, color: C.sub, fontSize: 12.5, whiteSpace: "nowrap" },
      select: SELECT_BASE,
      selectBusy: Object.assign({}, SELECT_BASE, { color: C.faint, cursor: "default", opacity: 0.65 }),
    }

    /* 保存失败的提示行：与只读卡的错误行同一套配色，只补一点与说明文案的间距。 */
    S.cardAlert = Object.assign({}, S.error, { margin: "8px 0 0" })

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
      const [refreshing, setRefreshing] = useState(false)
      const stateSeq = useRef(0)
      const hasData = useRef(false)
      const busy = stateLoading || refreshing
      /* 第二张卡（子代理默认值）：models 来自 GET /models，两个下拉的当前值来自
         GET /state 的 dispatchModel / dispatchEffort。saving 既是「哪个字段正在
         PATCH」，也是「两个下拉此刻都置灰」的依据。 */
      const [modelsInfo, setModelsInfo] = useState(undefined)
      const [form, setForm] = useState({ model: null, effort: null })
      const [saving, setSaving] = useState(null)
      const [saveError, setSaveError] = useState(null)
      const modelsSeq = useRef(0)
      const savingRef = useRef(null)
      const saveSeq = useRef({ model: 0, effort: 0 })

      /* The status card is read-only: one GET /state on mount, and one more
         whenever the corner refresh button is pressed. It never sends a write;
         the only writable controls on the page live in the second card.

         The manual refresh is a silent read: a failure there must not interrupt
         the card, so the previous data stays on screen and the button simply
         releases. Only the initial read owns the error row and the loading
         copy; the manual refresh gets its own busy flag. */
      const loadState = useCallback(async (silent, manual) => {
        const seq = ++stateSeq.current
        if (!silent) setStateLoading(true)
        if (manual) setRefreshing(true)
        try {
          const data = await requestJson("/state", undefined, t)
          if (seq !== stateSeq.current) return
          hasData.current = true
          setStateError("")
          setStateData(data)
          /* 回填两个下拉；正在保存的字段不回填，免得一次静默刷新把用户刚选的
             值顶回服务端旧值（保存成功后自己会写回真实值）。 */
          setForm((previous) => ({
            model: savingRef.current === "model" ? previous.model : textOrNull(data.dispatchModel),
            effort: savingRef.current === "effort" ? previous.effort : effortOrNull(data.dispatchEffort),
          }))
        } catch (error) {
          if (seq !== stateSeq.current) return
          if (!silent || !hasData.current) setStateError(messageOf(error, t))
        } finally {
          if (seq === stateSeq.current && !silent) setStateLoading(false)
          /* A manual read must always release its button, even when a newer
             read has already superseded it. */
          if (manual) setRefreshing(false)
        }
      }, [t])

      /* /models 是第二张卡的数据源：一次挂载读一次，读不到就按「没有允许列表」
         处理（只留一行指向官方设置的说明）。失败不占错误行——状态卡的错误行
         只属于 /state。 */
      const loadModels = useCallback(async () => {
        const seq = ++modelsSeq.current
        try {
          const info = await requestJson("/models", undefined, t)
          if (seq !== modelsSeq.current) return
          setModelsInfo(info && typeof info === "object" ? info : {})
        } catch {
          if (seq !== modelsSeq.current) return
          setModelsInfo(null)
        }
      }, [t])

      /* The only control on the card: it asks for one more read-only GET. It
         never sends a write. */
      const onRefresh = useCallback(() => {
        if (busy) return
        loadState(true, true)
      }, [busy, loadState])

      /* 选一下就写一次：一次 PATCH 只带一个键，值就是下拉当前值（空 = null，
         即「跟随主模型」）。成功后按响应里的 config 回填真实值；失败留在原地，
         把原因写进卡片里的错误行，选择不丢。两个下拉在写入期间一起置灰，
         同一时刻只允许一个写。 */
      const saveField = useCallback(async (field, rawValue) => {
        const key = field === "model" ? "dispatchModel" : "dispatchEffort"
        const value = field === "model" ? textOrNull(rawValue) : effortOrNull(rawValue)
        const seq = (saveSeq.current[field] += 1)
        savingRef.current = field
        setForm((previous) => Object.assign({}, previous, field === "model" ? { model: value } : { effort: value }))
        setSaving(field)
        setSaveError(null)
        try {
          const body = await requestJson("/config", {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ [key]: value }),
          }, t)
          if (seq !== saveSeq.current[field]) return
          const config = body && typeof body.config === "object" && body.config !== null ? body.config : null
          /* 响应里没有这个键时保持乐观值：不拿残缺回包把选择清掉。 */
          if (config && Object.prototype.hasOwnProperty.call(config, key)) {
            setForm((previous) => Object.assign({}, previous, field === "model"
              ? { model: textOrNull(config.dispatchModel) }
              : { effort: effortOrNull(config.dispatchEffort) }))
          }
        } catch (error) {
          if (seq !== saveSeq.current[field]) return
          setSaveError({ field, message: messageOf(error, t) })
        } finally {
          if (seq === saveSeq.current[field]) {
            savingRef.current = null
            setSaving((current) => (current === field ? null : current))
          }
        }
      }, [t])

      /* Mount only: one read. There is no poll, no timer and no listener; the
         refresh button is the only way to read again. The cleanup invalidates a
         read still in flight so an unmounted card never updates state. */
      useEffect(() => {
        loadState(false)
        return () => { stateSeq.current += 1 }
      }, [loadState])

      /* The model list is its own read: one GET when the card mounts, and no
         retry timer. The cleanup invalidates a read still in flight. */
      useEffect(() => {
        loadModels()
        return () => { modelsSeq.current += 1 }
      }, [loadModels])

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

      const refreshButton = h("button", {
        type: "button",
        "data-dsh-leader-refresh": "refresh",
        disabled: busy,
        "aria-busy": busy ? "true" : undefined,
        style: busy ? S.refreshBusy : S.refresh,
        onClick: onRefresh,
      }, busy ? t("action.refreshing") : t("action.refresh"))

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
          h("div", { style: S.titleRow }, h("h3", { style: S.heading }, t("plugin.title")), status, refreshButton),
          h("p", { style: S.desc }, t("plugin.note")),
          stateAlert)
        : h("div", { style: S.headerBlock },
          h("div", { style: S.titleRow }, h("h2", { style: S.title }, t("nav.label")), status, refreshButton),
          h("p", { style: S.desc }, t("page.desc")),
          stateAlert)

      /* 第二张卡：子代理默认值。只出现在设置页；插件详情页保持只读（那里的
         plugin.note 承诺「只读状态」）。模型下拉只在宿主给出允许列表时渲染，
         否则整组隐藏、只留一行指向官方设置的说明，不给死控件。 */
      const hostModels = modelOptionsOf(modelsInfo)
      const modelChoices = hostModels.length === 0
        ? []
        : (form.model !== null && !hostModels.some((option) => option.value === form.model)
          /* /state 里配了但已不在允许列表里：仍把它作为一项显示，别让下拉
             静默跳回「跟随主模型」而看不出真实配置。 */
          ? [{ value: form.model, label: form.model }].concat(hostModels)
          : hostModels)
      const controlsBusy = saving !== null
      const optionNode = (value, label) => h("option", { key: value === "" ? "follow-main" : value, value: value }, label)
      const modelSelect = h("select", {
        "data-dsh-leader-dispatch-model": "select",
        "aria-label": t("field.dispatchModel"),
        value: form.model ?? "",
        disabled: controlsBusy,
        style: controlsBusy ? S.selectBusy : S.select,
        onChange: (event) => saveField("model", event && event.target ? event.target.value : ""),
      }, [optionNode("", t("option.followMain"))].concat(modelChoices.map((option) => optionNode(option.value, option.label))))
      const effortSelect = h("select", {
        "data-dsh-leader-dispatch-effort": "select",
        "aria-label": t("field.dispatchEffort"),
        value: form.effort ?? "",
        disabled: controlsBusy,
        style: controlsBusy ? S.selectBusy : S.select,
        onChange: (event) => saveField("effort", event && event.target ? event.target.value : ""),
      }, [optionNode("", t("option.followMain"))].concat(DISPATCH_EFFORTS.map((value) => optionNode(value, value))))
      const modelRow = modelChoices.length === 0 ? null : h("div", { style: S.dispatchRow, "data-dsh-leader-row": "dispatch-model" },
        h("span", { style: S.dispatchLabel }, t("field.dispatchModel")),
        modelSelect)
      const effortRow = h("div", { style: modelRow === null ? S.dispatchRow : S.dispatchRowDivider, "data-dsh-leader-row": "dispatch-effort" },
        h("span", { style: S.dispatchLabel }, t("field.dispatchEffort")),
        effortSelect)
      const modelsNote = modelRow === null && modelsInfo !== undefined
        ? h("p", { style: S.note, "data-dsh-leader-dispatch-note": "models" }, t("models.none"))
        : null
      const saveAlert = saveError === null
        ? null
        : h("div", { role: "alert", style: S.cardAlert, "data-dsh-leader-save-error": saveError.field }, saveError.message)
      const dispatchCard = embedded ? null : h("div", { style: S.card, "data-dsh-leader-card": "dispatch" },
        h("div", { style: S.headerBlock },
          h("h3", { style: S.heading }, t("group.subagent")),
          h("p", { style: S.cardDesc }, t("group.subagent.desc")),
          saveAlert),
        h("div", { style: S.headerRule, "aria-hidden": "true", "data-dsh-leader-rule": "dispatch" }),
        h("div", { style: S.dispatchBody, "aria-busy": controlsBusy ? "true" : undefined },
          modelsNote,
          modelRow,
          effortRow))

      return h("section", { style: S.page, "data-dsh-leader-page": embedded ? "plugins-detail" : "settings" },
        h("div", { style: S.card, "data-dsh-leader-card": "card", "data-dsh-leader-status": "readonly" },
          heading,
          h("div", { style: S.headerRule, role: "separator", "data-dsh-leader-rule": "header" }),
          statusList),
        dispatchCard)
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
