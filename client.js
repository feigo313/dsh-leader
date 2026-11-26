/**
 * dsh-leader — Client half.
 *
 * One settings page ("Leader 合同" / "Leader Contract") for the beta2 host HTTP
 * API under /dsh-leader/api: state, runtime config, protocol text. Every write
 * goes through the host API; no JSX, no imports, no build, inline styles only.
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
    const GATES = ["off", "audit", "enforce"]
    const CHECKS = ["off", "audit", "enforce"]
    const NUMBER_FIELDS = {
      reuseWindowMinutes: { labelKey: "field.reuse", unitKey: "unit.minutes", integer: false, min: 0, hintKey: "hint.reuse" },
      sliceGroupSize: { labelKey: "field.slice", unitKey: "unit.slices", integer: true, min: 1, hintKey: "hint.slice" },
      silentMinutes: { labelKey: "field.silent", unitKey: "unit.minutes", integer: false, min: 0, hintKey: "hint.silent" },
    }

    /* All user-visible copy. zh follows the DSH locale when it starts with "zh";
       every other active locale uses en. */
    const m = (zh, en) => ({ zh: zh, en: en })
    const MESSAGES = {
      "nav.label": m("Leader 合同", "Leader Contract"),
      "page.desc": m(
        "只对根会话注入系统提示；不摘工具、不改参数、不冒充物理限制。子代理与嵌套会话不注入。",
        "Injects a system prompt into root sessions only. It does not remove tools, rewrite arguments, or pretend to be a hard limit. Subagents and nested sessions are never injected."),
      "page.openPlugin": m("插件详情", "Plugin page"),
      "section.current": m("当前状态", "Current status"),
      "section.currentDesc": m("这一轮注入了什么、读的是哪份文本（GET /dsh-leader/api/state）。", "What this session receives and which text is read (GET /dsh-leader/api/state)."),
      "section.refresh": m("刷新", "Refresh"),
      "section.refreshing": m("刷新中…", "Refreshing…"),
      "section.retry": m("重试", "Retry"),
      "section.loading": m("读取中…", "Loading…"),
      "section.runtime": m("运行期配置", "Runtime configuration"),
      "section.runtimeDesc": m(
        "PATCH /dsh-leader/api/config：写入 $DSH_HOME/dsh-leader/config.json（UI 补丁层），下一轮热生效。",
        "PATCH /dsh-leader/api/config writes $DSH_HOME/dsh-leader/config.json (UI patch layer); it takes effect on the next turn."),
      "section.protocol": m("合同文本", "Contract text"),
      "section.protocolDesc": m(
        "优先读用户覆盖；没有就用出厂文本。改完下一轮生效，宿主保存前自动写 .bak 备份。",
        "The user override wins; without one the bundled text is used. Edits apply on the next turn and the host writes a .bak copy before saving."),
      "section.models": m("子代理模型", "Subagent models"),
      "section.modelsDesc": m(
        "跟随官方设置：关闭 allowlist＝继承父 Agent；开启＝从已定义模型列表投影。",
        "Follows the official setting: allowlist off inherits the parent agent; on projects the defined model list."),
      "section.modelsNote": m("本插件不另存配置，也不提供写入入口。", "This plugin stores no model configuration and offers no write path."),
      "status.enabled": m("总开关", "Master switch"),
      "status.enabledOn": m("开 · 根会话注入", "On · injected into root sessions"),
      "status.enabledOff": m("关 · 根会话不注入", "Off · root sessions not injected"),
      "status.source": m("协议来源", "Protocol source"),
      "status.sourceOverride": m("用户覆盖 protocol.md", "User override protocol.md"),
      "status.sourceDefault": m("出厂默认 protocol.default.md", "Bundled protocol.default.md"),
      "status.lines": m("协议行数", "Protocol lines"),
      "status.order": m("注入顺序 order", "Injection order"),
      "status.sessionScoped": m("会话级开关", "Session switch"),
      "status.sessionScopedYes": m("可用（session-state.json）", "Available (session-state.json)"),
      "status.sessionScopedNo": m("不可用（写入会如实报错）", "Unavailable (writes report an error)"),
      "status.active": m("活动子代理", "Active subagents"),
      "status.gate": m("路由门禁", "Route gate"),
      "status.modelCheck": m("模型/推理等级核对", "Model / effort check"),
      "status.selfExec": m("自身执行核对", "Self-execution check"),
      "status.selfExecUnavailable": m("— · 宿主未加载", "— · not loaded by this host"),
      "status.parallel": m("并行优先", "Parallel first"),
      "status.parallelOn": m("开 · 更快，更费 token", "On · faster, more tokens"),
      "status.parallelOff": m("关", "Off"),
      "status.reuse": m("复用窗口", "Reuse window"),
      "status.slice": m("切片组大小", "Slice group size"),
      "status.maxActive": m("最大活动子代理", "Max active subagents"),
      "status.audit": m("审计计数", "Audit counts"),
      "status.auditEntries": m(" 条", " entries"),
      "unit.minutes": m("分钟", "min"),
      "unit.slices": m("片", "slices"),
      "row.enabledTitle": m("总开关", "Master switch"),
      "row.enabledSub": m(
        "关掉后根会话不再注入 Leader 合同；子代理与嵌套会话本来就不注入。",
        "When off, root sessions stop receiving the Leader contract; subagents and nested sessions never receive it."),
      "row.gateTitle": m("路由门禁", "Route gate"),
      "row.gateSub": m(
        "off 不介入；audit 只把缺 [ROUTE] 的派活记进审计；enforce 另外软拒这一次调用——工具仍可见，参数也改不了。",
        "off does nothing; audit records dispatches without a [ROUTE] header; enforce additionally soft-rejects that one call. The tool stays visible and its arguments are not rewritten."),
      "row.modelTitle": m("模型/推理等级核对", "Model / effort check"),
      "row.modelSub": m(
        "核对 [ROUTE] 里的 model/effort 与实际派发参数是否一致；off 不核对，audit 只记录，enforce 不一致就软拒这一次调用。",
        "Compares the [ROUTE] model/effort with the actual dispatch arguments; off skips, audit records, enforce soft-rejects this call on a mismatch."),
      "row.selfExecTitle": m("自身执行核对", "Self-execution check"),
      "row.selfExecSub": m(
        "核对主代理有没有亲自执行本该派给子代理的派活工具；off 不核对，audit 只记录，enforce 软拒这一次调用。",
        "Checks whether the root agent ran a dispatch tool itself instead of delegating; off skips, audit records, enforce soft-rejects this call."),
      "row.selfExecUnsupported": m("当前运行的宿主还没加载这个字段；宿主重启后生效。", "The running host has not loaded this field yet; restart the host to enable it."),
      "row.parallelTitle": m("并行优先", "Parallel first"),
      "row.parallelSub": m("更快，但 token 消耗上升；默认关。", "Faster, at a higher token cost; off by default."),
      "field.reuse": m("复用窗口", "Reuse window"),
      "field.slice": m("切片组大小", "Slice group size"),
      "field.silent": m("Watchdog 静默阈值", "Watchdog silence threshold"),
      "hint.reuse": m("同一路由在窗口内复用；0 表示不按时间复用。", "Reuses the same route inside the window; 0 disables time-based reuse."),
      "hint.slice": m("每波最多切几片（正整数），受宿主并发上限约束。", "Maximum slices per wave (positive integer), bounded by the host concurrency limit."),
      "hint.silent": m("活动子代理超过该时长无事件时提醒；0 表示不提醒。", "Warns when an active subagent has no event for this long; 0 disables the warning."),
      "actions.save": m("保存数值", "Save values"),
      "actions.saving": m("保存中…", "Saving…"),
      "actions.saveHint": m("失焦会提交单项；「保存数值」一次提交所有改动。", "Blur submits one field; Save values submits every change at once."),
      "actions.saved": m("已保存，并已刷新状态", "Saved and status refreshed"),
      "actions.noChange": m("数值没有变化", "No numeric changes"),
      "editor.edit": m("编辑", "Edit"),
      "editor.save": m("保存", "Save"),
      "editor.cancel": m("取消", "Cancel"),
      "editor.restore": m("恢复出厂", "Restore default"),
      "editor.restoreTitle": m("删除覆盖文件，回到出厂文本", "Delete the override and restore the bundled text"),
      "editor.alreadyDefault": m("当前已是出厂文本", "Already using the bundled text"),
      "editor.ariaEdit": m("编辑 Leader 合同文本", "Edit the Leader contract text"),
      "editor.ariaPreview": m("Leader 合同文本预览", "Leader contract text preview"),
      "editor.source": m("来源：", "Source: "),
      "editor.sourceOverride": m("用户覆盖（protocol.md）", "User override (protocol.md)"),
      "editor.sourceDefault": m("出厂默认（protocol.default.md）", "Bundled (protocol.default.md)"),
      "editor.lines": m("行数：", "Lines: "),
      "editor.confirm": m("确认恢复出厂？将删除用户覆盖文件，回到包内 protocol.default.md。", "Restore the bundled text? This deletes the user override and returns to protocol.default.md."),
      "editor.confirmAction": m("确认恢复", "Restore"),
      "editor.working": m("处理中…", "Working…"),
      "editor.empty": m("协议文本不能为空", "The contract text cannot be empty"),
      "gate.off": m("off · 不介入", "off · no intervention"),
      "gate.audit": m("audit · 只审计", "audit · record only"),
      "gate.enforce": m("enforce · 软拒（只拒这一次调用）", "enforce · soft-reject this call"),
      "check.off": m("off · 不核对", "off · no check"),
      "check.audit": m("audit · 只记录", "audit · record only"),
      "check.enforce": m("enforce · 不一致就拒", "enforce · reject on mismatch"),
      "validate.required": m("不能为空", "Required"),
      "validate.number": m("必须是数字", "Must be a number"),
      "validate.integer": m("必须是整数", "Must be an integer"),
      "validate.min": m("不能小于 ", "Must be at least "),
      "err.connect": m("无法连接 Leader 接口 ", "Cannot reach the Leader API "),
      "err.read": m("读取接口响应失败：", "Failed to read the API response: "),
      "err.http": m("HTTP ", "HTTP "),
      "err.request": m("请求失败", "Request failed"),
      "err.json": m("接口返回不是合法 JSON（HTTP ", "The API did not return valid JSON (HTTP "),
      "err.unknown": m("未知错误", "Unknown error"),
      "plugin.title": m("Leader 合同", "Leader Contract"),
      "plugin.note": m("完整页面在「设置 → Leader 合同」；下面可直接改常用项。", "The full page lives in Settings → Leader Contract; the common controls are available below."),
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
    const pick = (lang, zh, en) => (lang === "zh" ? zh : en)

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

    const S = {
      page: { boxSizing: "border-box", display: "flex", flexDirection: "column", width: "100%", maxWidth: 760, padding: "2px 2px 32px", color: C.text, fontSize: 13, lineHeight: 1.55 },
      section: { display: "flex", flexDirection: "column", gap: 10 },
      head: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 },
      title: { margin: 0, fontSize: 16, fontWeight: 600, lineHeight: 1.4 },
      heading: { margin: 0, fontSize: 13, fontWeight: 600, lineHeight: 1.5 },
      desc: { margin: 0, fontSize: 12, lineHeight: 1.55, color: C.sub },
      divider: { height: 1, background: C.border, margin: "12px 0" },
      row: { display: "flex", alignItems: "center", gap: 12, justifyContent: "space-between", flexWrap: "wrap" },
      rowText: { display: "flex", flexDirection: "column", gap: 2, flex: "1 1 260px", minWidth: 0 },
      rowTitle: { fontSize: 13, color: C.text },
      rowSub: { fontSize: 12, lineHeight: 1.5, color: C.faint },
      control: { display: "flex", alignItems: "center", gap: 6, flex: "0 0 auto" },
      panel: { boxSizing: "border-box", padding: "10px 12px", border: "1px solid " + C.border, borderRadius: 8, background: C.panel },
      grid: { display: "grid", gridTemplateColumns: "minmax(120px, 190px) minmax(0, 1fr)", gap: "6px 12px", fontSize: 12 },
      key: { color: C.sub },
      value: { color: C.text, fontVariantNumeric: "tabular-nums", overflowWrap: "anywhere" },
      input: { boxSizing: "border-box", width: 96, height: 30, padding: "0 8px", border: "1px solid " + C.border, borderRadius: 6, background: "transparent", color: C.text, font: "inherit", fontSize: 13, fontVariantNumeric: "tabular-nums" },
      select: { boxSizing: "border-box", height: 30, padding: "0 8px", border: "1px solid " + C.border, borderRadius: 6, background: "transparent", color: C.text, font: "inherit", fontSize: 13 },
      error: { margin: 0, padding: "8px 10px", border: "1px solid " + C.danger, borderRadius: 6, color: C.danger, background: "rgba(192,57,43,0.08)", fontSize: 12, lineHeight: 1.55, whiteSpace: "pre-wrap" },
      notice: { margin: 0, fontSize: 12, color: C.success },
      muted: { margin: 0, fontSize: 12, color: C.faint },
      editor: { boxSizing: "border-box", width: "100%", height: 200, padding: 10, border: "1px solid " + C.border, borderRadius: 8, background: "transparent", color: C.text, fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace", fontSize: 12, lineHeight: 1.55, resize: "vertical" },
      meta: { margin: 0, fontSize: 12, color: C.sub, display: "flex", flexWrap: "wrap", gap: 10 },
      buttonRow: { display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" },
      pluginSection: { boxSizing: "border-box", display: "flex", flexDirection: "column", gap: 10, marginTop: 8, paddingTop: 12, borderTop: "1px solid " + C.border },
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

    function formFromState(data) {
      const watchdog = data && typeof data.watchdog === "object" ? data.watchdog : {}
      return {
        enabled: !data || data.enabled === true,
        routeGate: data && GATES.includes(data.routeGate) ? data.routeGate : "audit",
        routeModelCheck: data && CHECKS.includes(data.routeModelCheck) ? data.routeModelCheck : "audit",
        selfExecCheck: data && CHECKS.includes(data.selfExecCheck) ? data.selfExecCheck : "audit",
        parallelFirst: Boolean(data && data.parallelFirst === true),
        reuseWindowMinutes: data && typeof data.reuseWindowMinutes === "number" ? String(data.reuseWindowMinutes) : "15",
        sliceGroupSize: data && typeof data.sliceGroupSize === "number" ? String(data.sliceGroupSize) : "5",
        silentMinutes: typeof watchdog.silentMinutes === "number" ? String(watchdog.silentMinutes) : "10",
      }
    }

    function stateNumber(data, field) {
      if (!data || typeof data !== "object") return null
      const raw = field === "silentMinutes" ? (data.watchdog && data.watchdog.silentMinutes) : data[field]
      return typeof raw === "number" ? raw : null
    }

    function parseNumberValue(raw, meta, t) {
      const text = String(raw == null ? "" : raw).trim()
      if (!text) return { ok: false, error: t("validate.required") }
      const value = Number(text)
      if (!Number.isFinite(value)) return { ok: false, error: t("validate.number") }
      if (meta.integer && !Number.isInteger(value)) return { ok: false, error: t("validate.integer") }
      if (value < meta.min) return { ok: false, error: t("validate.min") + meta.min }
      return { ok: true, value: value }
    }

    function formatGate(gate, t) {
      return t("gate." + (GATES.includes(gate) ? gate : "audit"))
    }

    function formatCheck(mode, t) {
      return t("check." + (CHECKS.includes(mode) ? mode : "audit"))
    }

    function auditText(counts, t, lang) {
      const entries = counts && typeof counts.entries === "number" ? counts.entries : 0
      const byEvent = counts && counts.byEvent && typeof counts.byEvent === "object" ? counts.byEvent : {}
      const names = Object.keys(byEvent).sort()
      const parts = names.slice(0, 6).map((name) => name + " " + byEvent[name])
      if (names.length > 6) parts.push("…")
      const open = pick(lang, "（", " (")
      const close = pick(lang, "）", ")")
      return entries + t("status.auditEntries") + (parts.length ? open + parts.join(" · ") + close : "")
    }

    const Divider = () => h("div", { style: S.divider, role: "separator" })

    function Button({ children, onClick, disabled, primary, danger, title }) {
      const off = disabled === true
      const style = {
        appearance: "none", font: "inherit", fontSize: 12, lineHeight: "20px", padding: "3px 10px", borderRadius: 6,
        border: "1px solid " + (primary ? C.accent : danger ? C.danger : C.border),
        background: primary ? C.accent : danger ? "rgba(192,57,43,0.10)" : "transparent",
        color: primary ? "#FFFFFF" : danger ? C.danger : C.text,
        cursor: off ? "not-allowed" : "pointer", opacity: off ? 0.45 : 1, whiteSpace: "nowrap",
      }
      return h("button", { type: "button", title, disabled: off, onClick: off ? undefined : onClick, style }, children)
    }

    function Switch({ checked, disabled, label, onChange }) {
      const off = disabled === true
      return h("button", {
        type: "button", role: "switch", "aria-checked": checked === true, "aria-label": label, disabled: off,
        onClick: off ? undefined : () => onChange(!checked),
        style: {
          position: "relative", flex: "0 0 auto", width: 38, height: 22, padding: 0, borderRadius: 999,
          border: "1px solid " + (checked ? C.accent : C.border), background: checked ? C.accent : "transparent",
          cursor: off ? "not-allowed" : "pointer", opacity: off ? 0.45 : 1, transition: "background 120ms ease, border-color 120ms ease",
        },
      }, h("span", {
        "aria-hidden": "true",
        style: { position: "absolute", top: 2, left: checked ? 18 : 2, width: 16, height: 16, borderRadius: "50%", background: "#FFFFFF", boxShadow: "0 1px 2px rgba(0,0,0,0.3)", transition: "left 120ms ease" },
      }))
    }

    function Row({ title, sub, control }) {
      return h("div", { style: S.row },
        h("div", { style: S.rowText }, h("div", { style: S.rowTitle }, title), sub ? h("div", { style: S.rowSub }, sub) : null),
        h("div", { style: S.control }, control))
    }

    function NumberRow({ field, form, setForm, onCommit, busy, t }) {
      const meta = NUMBER_FIELDS[field]
      const label = t(meta.labelKey)
      return h(Row, {
        title: label,
        sub: t(meta.hintKey),
        control: h("span", { style: S.control },
          h("input", {
            type: "number", inputMode: meta.integer ? "numeric" : "decimal", min: meta.min, step: meta.integer ? 1 : "any",
            value: form[field], disabled: busy, "aria-label": label, style: S.input,
            onChange: (event) => setForm((prev) => Object.assign({}, prev, { [field]: event.target.value })),
            onBlur: () => onCommit(field),
            onKeyDown: (event) => { if (event.key === "Enter") event.currentTarget.blur() },
          }),
          h("span", { style: S.muted }, t(meta.unitKey))),
      })
    }

    function LeaderSettingsPage(props) {
      const t = props.t
      const lang = props.lang
      const embedded = props.embedded === true
      const [stateData, setStateData] = useState(null)
      const [stateError, setStateError] = useState("")
      const [stateLoading, setStateLoading] = useState(true)
      const [form, setForm] = useState(formFromState(null))
      const [busy, setBusy] = useState(false)
      const [configError, setConfigError] = useState("")
      const [configNotice, setConfigNotice] = useState("")
      const [protocolData, setProtocolData] = useState(null)
      const [protocolError, setProtocolError] = useState("")
      const [protocolLoading, setProtocolLoading] = useState(true)
      const [editing, setEditing] = useState(false)
      const [draft, setDraft] = useState("")
      const [protocolBusy, setProtocolBusy] = useState(false)
      const [resetArmed, setResetArmed] = useState(false)
      const stateSeq = useRef(0)
      const protocolSeq = useRef(0)
      const busyRef = useRef(false)

      const loadState = useCallback(async (options) => {
        const silent = options && options.silent === true
        const seq = ++stateSeq.current
        if (!silent) setStateLoading(true)
        try {
          const data = await requestJson("/state", undefined, t)
          if (seq !== stateSeq.current) return
          setStateError("")
          setStateData(data)
          if (!options || options.syncForm !== false) setForm(formFromState(data))
        } catch (error) {
          if (seq === stateSeq.current) setStateError(messageOf(error, t))
        } finally {
          if (seq === stateSeq.current && !silent) setStateLoading(false)
        }
      }, [t])

      const loadProtocol = useCallback(async (options) => {
        const silent = options && options.silent === true
        const seq = ++protocolSeq.current
        if (!silent) setProtocolLoading(true)
        try {
          const data = await requestJson("/protocol", undefined, t)
          if (seq !== protocolSeq.current) return
          setProtocolError("")
          setProtocolData({ text: typeof data.text === "string" ? data.text : "", source: data.source === "override" ? "override" : "default" })
          setDraft(typeof data.text === "string" ? data.text : "")
        } catch (error) {
          if (seq === protocolSeq.current) setProtocolError(messageOf(error, t))
        } finally {
          if (seq === protocolSeq.current && !silent) setProtocolLoading(false)
        }
      }, [t])

      useEffect(() => { loadState(); loadProtocol() }, [loadState, loadProtocol])

      function applyConfig(config, keys) {
        if (!config || typeof config !== "object" || !Array.isArray(keys)) return
        setForm((prev) => {
          const next = Object.assign({}, prev)
          for (const key of keys) {
            if (key === "enabled" || key === "parallelFirst") next[key] = config[key] === true
            else if (key === "routeGate") next.routeGate = GATES.includes(config.routeGate) ? config.routeGate : "audit"
            else if (key === "routeModelCheck") next.routeModelCheck = CHECKS.includes(config.routeModelCheck) ? config.routeModelCheck : "audit"
            else if (key === "selfExecCheck") next.selfExecCheck = CHECKS.includes(config.selfExecCheck) ? config.selfExecCheck : "audit"
            else if (key === "silentMinutes") {
              if (config.watchdog && typeof config.watchdog.silentMinutes === "number") next.silentMinutes = String(config.watchdog.silentMinutes)
            } else if (typeof config[key] === "number") next[key] = String(config[key])
          }
          return next
        })
      }

      async function patchConfig(partial, keys) {
        if (busyRef.current) return false
        busyRef.current = true
        setBusy(true)
        setConfigError("")
        setConfigNotice("")
        try {
          const result = await requestJson("/config", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(partial) }, t)
          applyConfig(result.config, keys)
          const errors = Array.isArray(result.errors) ? result.errors : []
          if (errors.length) setConfigError(errors.join(pick(lang, "；", "; ")))
          else setConfigNotice(t("actions.saved"))
          await loadState({ silent: true, syncForm: false })
          return errors.length === 0
        } catch (error) {
          const body = error && typeof error === "object" ? error.body : null
          applyConfig(body && body.config, keys)
          const errors = body && Array.isArray(body.errors) ? body.errors : []
          setConfigError(errors.length ? errors.join(pick(lang, "；", "; ")) : messageOf(error, t))
          await loadState({ silent: true, syncForm: false })
          return false
        } finally {
          busyRef.current = false
          setBusy(false)
        }
      }

      function commitNumber(field) {
        if (busyRef.current) return
        const meta = NUMBER_FIELDS[field]
        const parsed = parseNumberValue(form[field], meta, t)
        if (!parsed.ok) { setConfigError(t(meta.labelKey) + pick(lang, "：", ": ") + parsed.error); setConfigNotice(""); return }
        if (stateNumber(stateData, field) === parsed.value) { setConfigError(""); return }
        patchConfig(field === "silentMinutes" ? { watchdog: { silentMinutes: parsed.value } } : { [field]: parsed.value }, [field])
      }

      function saveNumbers() {
        if (busyRef.current) return
        const partial = {}
        const errors = []
        for (const field of Object.keys(NUMBER_FIELDS)) {
          const meta = NUMBER_FIELDS[field]
          const parsed = parseNumberValue(form[field], meta, t)
          if (!parsed.ok) { errors.push(t(meta.labelKey) + pick(lang, "：", ": ") + parsed.error); continue }
          if (stateNumber(stateData, field) === parsed.value) continue
          if (field === "silentMinutes") partial.watchdog = { silentMinutes: parsed.value }
          else partial[field] = parsed.value
        }
        if (errors.length) { setConfigError(errors.join(pick(lang, "；", "; "))); setConfigNotice(""); return }
        if (!Object.keys(partial).length) { setConfigError(""); setConfigNotice(t("actions.noChange")); return }
        patchConfig(partial, Object.keys(NUMBER_FIELDS))
      }

      function beginEdit() { setEditing(true); setDraft(protocolData ? protocolData.text : ""); setProtocolError(""); setResetArmed(false) }
      function cancelEdit() { setEditing(false); setDraft(protocolData ? protocolData.text : ""); setProtocolError("") }

      async function saveProtocol() {
        if (protocolBusy) return
        const text = draft.trim()
        if (!text) { setProtocolError(t("editor.empty")); return }
        if (protocolData && text === protocolData.text) { cancelEdit(); return }
        setProtocolBusy(true)
        setProtocolError("")
        try {
          await requestJson("/protocol", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }) }, t)
          setEditing(false)
          await loadProtocol({ silent: true })
          await loadState({ silent: true, syncForm: false })
        } catch (error) {
          setProtocolError(messageOf(error, t))
        } finally {
          setProtocolBusy(false)
        }
      }

      async function resetProtocol() {
        if (protocolBusy) return
        setProtocolBusy(true)
        setProtocolError("")
        try {
          await requestJson("/protocol", { method: "DELETE" }, t)
          setResetArmed(false)
          setEditing(false)
          await loadProtocol({ silent: true })
          await loadState({ silent: true, syncForm: false })
        } catch (error) {
          setProtocolError(messageOf(error, t))
        } finally {
          setProtocolBusy(false)
        }
      }

      const data = stateData
      const selfExecSupported = data ? typeof data.selfExecCheck === "string" : false
      const statusRows = data ? [
        [t("status.enabled"), data.enabled === true ? t("status.enabledOn") : t("status.enabledOff")],
        [t("status.source"), data.source === "override" ? t("status.sourceOverride") : t("status.sourceDefault")],
        [t("status.lines"), (typeof data.lines === "number" ? data.lines : 0) + pick(lang, " 行", " lines")],
        [t("status.order"), String(data.order == null ? "—" : data.order)],
        [t("status.sessionScoped"), data.sessionScoped === true ? t("status.sessionScopedYes") : t("status.sessionScopedNo")],
        [t("status.active"), String(data.activeCount == null ? 0 : data.activeCount)],
        [t("status.gate"), formatGate(data.routeGate, t)],
        [t("status.modelCheck"), formatCheck(data.routeModelCheck, t)],
        [t("status.selfExec"), selfExecSupported ? formatCheck(data.selfExecCheck, t) : t("status.selfExecUnavailable")],
        [t("status.parallel"), data.parallelFirst === true ? t("status.parallelOn") : t("status.parallelOff")],
        [t("status.reuse"), (typeof data.reuseWindowMinutes === "number" ? data.reuseWindowMinutes : "—") + " " + t("unit.minutes")],
        [t("status.slice"), String(data.sliceGroupSize == null ? "—" : data.sliceGroupSize)],
        [t("status.maxActive"), String(data.maxActiveSubagents == null ? "—" : data.maxActiveSubagents)],
        [t("status.audit"), auditText(data.auditCounts, t, lang)],
      ] : []

      const statusSection = h("div", { style: S.section },
        h("div", { style: S.head },
          h("div", { style: S.rowText }, h("h3", { style: S.heading }, t("section.current")), h("p", { style: S.desc }, t("section.currentDesc"))),
          h(Button, { onClick: () => loadState(), disabled: stateLoading }, stateLoading ? t("section.refreshing") : t("section.refresh"))),
        stateError ? h("div", { role: "alert", style: S.error }, stateError, h("div", { style: { marginTop: 6 } }, h(Button, { danger: true, onClick: () => loadState() }, t("section.retry")))) : null,
        data ? h("div", { style: S.panel }, h("div", { style: S.grid }, statusRows.map((row) => h(React.Fragment, { key: row[0] }, h("div", { style: S.key }, row[0]), h("div", { style: S.value }, row[1]))))) : stateLoading ? h("p", { style: S.muted }, t("section.loading")) : null)

      const controlsSection = h("div", { style: S.section },
        h("div", { style: S.rowText }, h("h3", { style: S.heading }, t("section.runtime")), h("p", { style: S.desc }, t("section.runtimeDesc"))),
        h(Row, { title: t("row.enabledTitle"), sub: t("row.enabledSub"), control: h(Switch, { checked: form.enabled, disabled: busy, label: t("row.enabledTitle"), onChange: (next) => patchConfig({ enabled: next }, ["enabled"]) }) }),
        h(Row, { title: t("row.gateTitle"), sub: t("row.gateSub"), control: h("select", { value: form.routeGate, disabled: busy, "aria-label": t("row.gateTitle"), style: S.select, onChange: (event) => patchConfig({ routeGate: event.target.value }, ["routeGate"]) }, GATES.map((gate) => h("option", { key: gate, value: gate }, t("gate." + gate)))) }),
        h(Row, { title: t("row.modelTitle"), sub: t("row.modelSub"), control: h("select", { value: form.routeModelCheck, disabled: busy, "aria-label": t("row.modelTitle"), style: S.select, onChange: (event) => patchConfig({ routeModelCheck: event.target.value }, ["routeModelCheck"]) }, CHECKS.map((mode) => h("option", { key: mode, value: mode }, t("check." + mode)))) }),
        h(Row, { title: t("row.selfExecTitle"), sub: selfExecSupported ? t("row.selfExecSub") : t("row.selfExecUnsupported"), control: h("select", { value: form.selfExecCheck, disabled: busy || !selfExecSupported, "aria-label": t("row.selfExecTitle"), style: S.select, onChange: (event) => patchConfig({ selfExecCheck: event.target.value }, ["selfExecCheck"]) }, CHECKS.map((mode) => h("option", { key: mode, value: mode }, t("check." + mode)))) }),
        h(Row, { title: t("row.parallelTitle"), sub: t("row.parallelSub"), control: h(Switch, { checked: form.parallelFirst, disabled: busy, label: t("row.parallelTitle"), onChange: (next) => patchConfig({ parallelFirst: next }, ["parallelFirst"]) }) }),
        ["reuseWindowMinutes", "sliceGroupSize", "silentMinutes"].map((field) => h(NumberRow, { key: field, field: field, form: form, setForm: setForm, onCommit: commitNumber, busy: busy, t: t })),
        h("div", { style: S.buttonRow }, h(Button, { primary: true, onClick: saveNumbers, disabled: busy }, busy ? t("actions.saving") : t("actions.save")), h("span", { style: S.muted }, t("actions.saveHint"))),
        configError ? h("div", { role: "alert", style: S.error }, configError) : null,
        configNotice ? h("p", { role: "status", style: S.notice }, configNotice) : null)

      const protocolText = protocolData ? protocolData.text : ""
      const protocolLines = protocolText ? protocolText.split("\n").length : 0
      const protocolSource = protocolData && protocolData.source === "override" ? t("editor.sourceOverride") : t("editor.sourceDefault")
      const protocolButtons = editing ? [
        h(Button, { key: "save", primary: true, onClick: saveProtocol, disabled: protocolBusy || !draft.trim() }, protocolBusy ? t("actions.saving") : t("editor.save")),
        h(Button, { key: "cancel", onClick: cancelEdit, disabled: protocolBusy }, t("editor.cancel")),
      ] : [
        h(Button, { key: "edit", onClick: beginEdit, disabled: protocolBusy || protocolLoading || !protocolData }, t("editor.edit")),
        h(Button, { key: "reset", danger: true, onClick: () => setResetArmed(true), disabled: protocolBusy || protocolLoading || !protocolData || protocolData.source !== "override", title: protocolData && protocolData.source === "override" ? t("editor.restoreTitle") : t("editor.alreadyDefault") }, t("editor.restore")),
      ]
      const protocolSection = h("div", { style: S.section },
        h("div", { style: S.head }, h("div", { style: S.rowText }, h("h3", { style: S.heading }, t("section.protocol")), h("p", { style: S.desc }, t("section.protocolDesc"))), h("div", { style: S.buttonRow }, protocolButtons)),
        protocolData ? h("p", { style: S.meta }, h("span", null, t("editor.source") + protocolSource), h("span", null, t("editor.lines") + protocolLines + pick(lang, " 行", " lines"))) : null,
        protocolError ? h("div", { role: "alert", style: S.error }, protocolError, protocolData ? null : h("div", { style: { marginTop: 6 } }, h(Button, { danger: true, onClick: () => loadProtocol() }, t("section.retry")))) : null,
        protocolLoading && !protocolData ? h("p", { style: S.muted }, t("section.loading")) : h("textarea", { value: editing ? draft : protocolText, readOnly: !editing, spellCheck: false, "aria-label": editing ? t("editor.ariaEdit") : t("editor.ariaPreview"), style: S.editor, onChange: editing ? (event) => setDraft(event.target.value) : undefined }),
        resetArmed ? h("div", { style: S.panel }, h("p", { style: S.desc }, t("editor.confirm")), h("div", { style: Object.assign({}, S.buttonRow, { marginTop: 8 }) }, h(Button, { danger: true, onClick: resetProtocol, disabled: protocolBusy }, protocolBusy ? t("editor.working") : t("editor.confirmAction")), h(Button, { onClick: () => setResetArmed(false), disabled: protocolBusy }, t("editor.cancel")))) : null)

      const modelSection = h("div", { style: S.section },
        h("h3", { style: S.heading }, t("section.models")),
        h("p", { style: S.desc }, t("section.modelsDesc")),
        h("p", { style: S.muted }, t("section.modelsNote")))

      const header = embedded ? null : h("div", { style: S.section },
        h("div", { style: S.head },
          h("div", { style: S.rowText }, h("h2", { style: S.title }, t("nav.label")), h("p", { style: S.desc }, t("page.desc"))),
          typeof props.onOpenPluginPage === "function" ? h(Button, { onClick: props.onOpenPluginPage }, t("page.openPlugin")) : null))

      return h("section", { style: S.page },
        header,
        header ? h(Divider) : null,
        statusSection, h(Divider), controlsSection, h(Divider), protocolSection, h(Divider), modelSection)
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
        h("div", { style: S.head },
          h("div", { style: S.rowText }, h("h3", { style: S.heading }, props.t("plugin.title")), h("p", { style: S.desc }, props.t("plugin.note")))),
        h(LeaderSettingsPage, Object.assign({}, props, { embedded: true })))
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

        const openPluginPage = () => {
          try {
            const navigation = ctx.get("pluginNavigation")
            if (navigation && typeof navigation.openBundle === "function") navigation.openBundle("dsh-leader")
          } catch (err) {
            /* browsing is optional: the Plugins page may not be available */
          }
        }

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

        const BoundSettingsPage = LocaleBound(LeaderSettingsPage, { onOpenPluginPage: openPluginPage })
        const BoundPluginSection = LocaleBound(LeaderPluginSection, { onOpenPluginPage: openPluginPage })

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
