/**
 * dsh-leader — Client half.
 *
 * One settings page ("Leader 合同") for the beta2 host HTTP API under
 * /dsh-leader/api: state, runtime config, protocol text. Every write goes
 * through the host API; no JSX, no imports, no build, inline styles only.
 */
window.__ModuleLoader__.load({
  id: "dsh-leader",
  factory: (require) => {
    const React = require("react")
    const h = React.createElement
    const { useCallback, useEffect, useRef, useState } = React

    const API_BASE = "/dsh-leader/api"
    const GATES = ["off", "audit", "enforce"]
    const GATE_LABELS = { off: "off · 不介入", audit: "audit · 只审计", enforce: "enforce · 软拒" }
    const MODEL_CHECKS = ["off", "audit", "enforce"]
    const MODEL_CHECK_LABELS = { off: "off · 不核对", audit: "audit · 只记录", enforce: "enforce · 不一致就拒" }
    const NUMBER_FIELDS = {
      reuseWindowMinutes: { label: "复用窗口", unit: "分钟", integer: false, min: 0 },
      sliceGroupSize: { label: "切片组大小", unit: "片", integer: true, min: 1 },
      silentMinutes: { label: "Watchdog 静默阈值", unit: "分钟", integer: false, min: 0 },
    }
    const FIELD_HINTS = {
      reuseWindowMinutes: "同一路由在窗口内复用；0 表示不按时间复用。",
      sliceGroupSize: "每波最多切几片（正整数），受宿主并发上限约束。",
      silentMinutes: "活动子代理超过该时长无事件时提醒；0 表示不提醒。",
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
    }

    const messageOf = (error) => (error instanceof Error && error.message ? error.message : String(error == null ? "未知错误" : error))

    async function requestJson(path, init) {
      let response
      try {
        response = await fetch(API_BASE + path, init)
      } catch (error) {
        throw new Error("无法连接 Leader 接口 " + API_BASE + path + "：" + messageOf(error))
      }
      let raw = ""
      try {
        raw = await response.text()
      } catch (error) {
        throw new Error("读取接口响应失败：" + messageOf(error))
      }
      let body = null
      if (raw.trim().length > 0) {
        try { body = JSON.parse(raw) } catch { body = null }
      }
      if (!response.ok) {
        const detail = (body && body.error && body.error.message)
          || (body && Array.isArray(body.errors) && body.errors.length > 0 ? body.errors.join("；") : "")
          || raw.trim().slice(0, 300) || response.statusText || "请求失败"
        const failure = new Error("HTTP " + response.status + "：" + detail)
        failure.body = body
        throw failure
      }
      if (!body || typeof body !== "object") throw new Error("接口返回不是合法 JSON（HTTP " + response.status + "）")
      return body
    }

    function formFromState(data) {
      const watchdog = data && typeof data.watchdog === "object" ? data.watchdog : {}
      return {
        enabled: !data || data.enabled === true,
        routeGate: data && GATES.includes(data.routeGate) ? data.routeGate : "audit",
        routeModelCheck: data && MODEL_CHECKS.includes(data.routeModelCheck) ? data.routeModelCheck : "audit",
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

    function parseNumberValue(raw, meta) {
      const text = String(raw == null ? "" : raw).trim()
      if (!text) return { ok: false, error: "不能为空" }
      const value = Number(text)
      if (!Number.isFinite(value)) return { ok: false, error: "必须是数字" }
      if (meta.integer && !Number.isInteger(value)) return { ok: false, error: "必须是整数" }
      if (value < meta.min) return { ok: false, error: "不能小于 " + meta.min }
      return { ok: true, value: value }
    }

    function formatGate(gate) {
      if (gate === "off") return "off · 不介入"
      if (gate === "enforce") return "enforce · 软拒（只拒这一次调用）"
      return "audit · 只审计"
    }

    function formatModelCheck(mode) {
      if (mode === "off") return "off · 不核对"
      if (mode === "enforce") return "enforce · 不一致就拒"
      return "audit · 只记录"
    }

    function auditText(counts) {
      const entries = counts && typeof counts.entries === "number" ? counts.entries : 0
      const byEvent = counts && counts.byEvent && typeof counts.byEvent === "object" ? counts.byEvent : {}
      const names = Object.keys(byEvent).sort()
      const parts = names.slice(0, 6).map((name) => name + " " + byEvent[name])
      if (names.length > 6) parts.push("…")
      return entries + " 条" + (parts.length ? "（" + parts.join(" · ") + "）" : "")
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

    function NumberRow({ field, form, setForm, onCommit, busy }) {
      const meta = NUMBER_FIELDS[field]
      return h(Row, {
        title: meta.label,
        sub: FIELD_HINTS[field],
        control: h("span", { style: S.control },
          h("input", {
            type: "number", inputMode: meta.integer ? "numeric" : "decimal", min: meta.min, step: meta.integer ? 1 : "any",
            value: form[field], disabled: busy, "aria-label": meta.label, style: S.input,
            onChange: (event) => setForm((prev) => Object.assign({}, prev, { [field]: event.target.value })),
            onBlur: () => onCommit(field),
            onKeyDown: (event) => { if (event.key === "Enter") event.currentTarget.blur() },
          }),
          h("span", { style: S.muted }, meta.unit)),
      })
    }

    function LeaderSettingsPage() {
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
          const data = await requestJson("/state")
          if (seq !== stateSeq.current) return
          setStateError("")
          setStateData(data)
          if (!options || options.syncForm !== false) setForm(formFromState(data))
        } catch (error) {
          if (seq === stateSeq.current) setStateError(messageOf(error))
        } finally {
          if (seq === stateSeq.current && !silent) setStateLoading(false)
        }
      }, [])

      const loadProtocol = useCallback(async (options) => {
        const silent = options && options.silent === true
        const seq = ++protocolSeq.current
        if (!silent) setProtocolLoading(true)
        try {
          const data = await requestJson("/protocol")
          if (seq !== protocolSeq.current) return
          setProtocolError("")
          setProtocolData({ text: typeof data.text === "string" ? data.text : "", source: data.source === "override" ? "override" : "default" })
          setDraft(typeof data.text === "string" ? data.text : "")
        } catch (error) {
          if (seq === protocolSeq.current) setProtocolError(messageOf(error))
        } finally {
          if (seq === protocolSeq.current && !silent) setProtocolLoading(false)
        }
      }, [])

      useEffect(() => { loadState(); loadProtocol() }, [loadState, loadProtocol])

      function applyConfig(config, keys) {
        if (!config || typeof config !== "object" || !Array.isArray(keys)) return
        setForm((prev) => {
          const next = Object.assign({}, prev)
          for (const key of keys) {
            if (key === "enabled" || key === "parallelFirst") next[key] = config[key] === true
            else if (key === "routeGate") next.routeGate = GATES.includes(config.routeGate) ? config.routeGate : "audit"
            else if (key === "routeModelCheck") next.routeModelCheck = MODEL_CHECKS.includes(config.routeModelCheck) ? config.routeModelCheck : "audit"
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
          const result = await requestJson("/config", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(partial) })
          applyConfig(result.config, keys)
          const errors = Array.isArray(result.errors) ? result.errors : []
          if (errors.length) setConfigError(errors.join("；"))
          else setConfigNotice("已保存，并已刷新状态")
          await loadState({ silent: true, syncForm: false })
          return errors.length === 0
        } catch (error) {
          const body = error && typeof error === "object" ? error.body : null
          applyConfig(body && body.config, keys)
          const errors = body && Array.isArray(body.errors) ? body.errors : []
          setConfigError(errors.length ? errors.join("；") : messageOf(error))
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
        const parsed = parseNumberValue(form[field], meta)
        if (!parsed.ok) { setConfigError(meta.label + "：" + parsed.error); setConfigNotice(""); return }
        if (stateNumber(stateData, field) === parsed.value) { setConfigError(""); return }
        patchConfig(field === "silentMinutes" ? { watchdog: { silentMinutes: parsed.value } } : { [field]: parsed.value }, [field])
      }

      function saveNumbers() {
        if (busyRef.current) return
        const partial = {}
        const errors = []
        for (const field of Object.keys(NUMBER_FIELDS)) {
          const meta = NUMBER_FIELDS[field]
          const parsed = parseNumberValue(form[field], meta)
          if (!parsed.ok) { errors.push(meta.label + "：" + parsed.error); continue }
          if (stateNumber(stateData, field) === parsed.value) continue
          if (field === "silentMinutes") partial.watchdog = { silentMinutes: parsed.value }
          else partial[field] = parsed.value
        }
        if (errors.length) { setConfigError(errors.join("；")); setConfigNotice(""); return }
        if (!Object.keys(partial).length) { setConfigError(""); setConfigNotice("数值没有变化"); return }
        patchConfig(partial, Object.keys(NUMBER_FIELDS))
      }

      function beginEdit() { setEditing(true); setDraft(protocolData ? protocolData.text : ""); setProtocolError(""); setResetArmed(false) }
      function cancelEdit() { setEditing(false); setDraft(protocolData ? protocolData.text : ""); setProtocolError("") }

      async function saveProtocol() {
        if (protocolBusy) return
        const text = draft.trim()
        if (!text) { setProtocolError("协议文本不能为空"); return }
        if (protocolData && text === protocolData.text) { cancelEdit(); return }
        setProtocolBusy(true)
        setProtocolError("")
        try {
          await requestJson("/protocol", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }) })
          setEditing(false)
          await loadProtocol({ silent: true })
          await loadState({ silent: true, syncForm: false })
        } catch (error) {
          setProtocolError(messageOf(error))
        } finally {
          setProtocolBusy(false)
        }
      }

      async function resetProtocol() {
        if (protocolBusy) return
        setProtocolBusy(true)
        setProtocolError("")
        try {
          await requestJson("/protocol", { method: "DELETE" })
          setResetArmed(false)
          setEditing(false)
          await loadProtocol({ silent: true })
          await loadState({ silent: true, syncForm: false })
        } catch (error) {
          setProtocolError(messageOf(error))
        } finally {
          setProtocolBusy(false)
        }
      }

      const data = stateData
      const statusRows = data ? [
        ["总开关", data.enabled === true ? "开 · 根会话注入" : "关 · 根会话不注入"],
        ["协议来源", data.source === "override" ? "用户覆盖 protocol.md" : "出厂默认 protocol.default.md"],
        ["协议行数", (typeof data.lines === "number" ? data.lines : 0) + " 行"],
        ["注入顺序 order", String(data.order == null ? "—" : data.order)],
        ["会话级开关", data.sessionScoped === true ? "可用（session-state.json）" : "不可用（写入会如实报错）"],
        ["活动子代理", String(data.activeCount == null ? 0 : data.activeCount)],
        ["路由门禁", formatGate(data.routeGate)],
        ["模型/推理等级核对", formatModelCheck(data.routeModelCheck)],
        ["并行优先", data.parallelFirst === true ? "开 · 更快，更费 token" : "关"],
        ["复用窗口", (typeof data.reuseWindowMinutes === "number" ? data.reuseWindowMinutes : "—") + " 分钟"],
        ["切片组大小", String(data.sliceGroupSize == null ? "—" : data.sliceGroupSize)],
        ["最大活动子代理", String(data.maxActiveSubagents == null ? "—" : data.maxActiveSubagents)],
        ["审计计数", auditText(data.auditCounts)],
      ] : []

      const statusSection = h("div", { style: S.section },
        h("div", { style: S.head },
          h("div", { style: S.rowText }, h("h3", { style: S.heading }, "当前状态"), h("p", { style: S.desc }, "这一轮注入了什么、读的是哪份文本（GET /dsh-leader/api/state）。")),
          h(Button, { onClick: () => loadState(), disabled: stateLoading }, stateLoading ? "刷新中…" : "刷新")),
        stateError ? h("div", { role: "alert", style: S.error }, stateError, h("div", { style: { marginTop: 6 } }, h(Button, { danger: true, onClick: () => loadState() }, "重试"))) : null,
        data ? h("div", { style: S.panel }, h("div", { style: S.grid }, statusRows.map((row) => h(React.Fragment, { key: row[0] }, h("div", { style: S.key }, row[0]), h("div", { style: S.value }, row[1]))))) : stateLoading ? h("p", { style: S.muted }, "读取中…") : null)

      const controlsSection = h("div", { style: S.section },
        h("div", { style: S.rowText }, h("h3", { style: S.heading }, "运行期配置"), h("p", { style: S.desc }, "PATCH /dsh-leader/api/config：写入 $DSH_HOME/dsh-leader/config.json（UI 补丁层），下一轮热生效。")),
        h(Row, { title: "总开关", sub: "关掉后根会话不再注入 Leader 合同；子代理与嵌套会话本来就不注入。", control: h(Switch, { checked: form.enabled, disabled: busy, label: "总开关", onChange: (next) => patchConfig({ enabled: next }, ["enabled"]) }) }),
        h(Row, { title: "路由门禁", sub: "off 不介入；audit 只把缺 [ROUTE] 的派活记进审计；enforce 另外软拒这一次调用——工具仍可见，参数也改不了。", control: h("select", { value: form.routeGate, disabled: busy, "aria-label": "路由门禁", style: S.select, onChange: (event) => patchConfig({ routeGate: event.target.value }, ["routeGate"]) }, GATES.map((gate) => h("option", { key: gate, value: gate }, GATE_LABELS[gate]))) }),
        h(Row, { title: "模型/推理等级核对", sub: "核对 [ROUTE] 里的 model/effort 与实际派发参数是否一致；off 不核对，audit 只记录，enforce 不一致就软拒这一次调用。", control: h("select", { value: form.routeModelCheck, disabled: busy, "aria-label": "模型/推理等级核对", style: S.select, onChange: (event) => patchConfig({ routeModelCheck: event.target.value }, ["routeModelCheck"]) }, MODEL_CHECKS.map((mode) => h("option", { key: mode, value: mode }, MODEL_CHECK_LABELS[mode]))) }),
        h(Row, { title: "并行优先", sub: "更快，但 token 消耗上升；默认关。", control: h(Switch, { checked: form.parallelFirst, disabled: busy, label: "并行优先", onChange: (next) => patchConfig({ parallelFirst: next }, ["parallelFirst"]) }) }),
        ["reuseWindowMinutes", "sliceGroupSize", "silentMinutes"].map((field) => h(NumberRow, { key: field, field: field, form: form, setForm: setForm, onCommit: commitNumber, busy: busy })),
        h("div", { style: S.buttonRow }, h(Button, { primary: true, onClick: saveNumbers, disabled: busy }, busy ? "保存中…" : "保存数值"), h("span", { style: S.muted }, "失焦会提交单项；「保存数值」一次提交所有改动。")),
        configError ? h("div", { role: "alert", style: S.error }, configError) : null,
        configNotice ? h("p", { role: "status", style: S.notice }, configNotice) : null)

      const protocolText = protocolData ? protocolData.text : ""
      const protocolLines = protocolText ? protocolText.split("\n").length : 0
      const protocolSource = protocolData && protocolData.source === "override" ? "用户覆盖（protocol.md）" : "出厂默认（protocol.default.md）"
      const protocolButtons = editing ? [
        h(Button, { key: "save", primary: true, onClick: saveProtocol, disabled: protocolBusy || !draft.trim() }, protocolBusy ? "保存中…" : "保存"),
        h(Button, { key: "cancel", onClick: cancelEdit, disabled: protocolBusy }, "取消"),
      ] : [
        h(Button, { key: "edit", onClick: beginEdit, disabled: protocolBusy || protocolLoading || !protocolData }, "编辑"),
        h(Button, { key: "reset", danger: true, onClick: () => setResetArmed(true), disabled: protocolBusy || protocolLoading || !protocolData || protocolData.source !== "override", title: protocolData && protocolData.source === "override" ? "删除覆盖文件，回到出厂文本" : "当前已是出厂文本" }, "恢复出厂"),
      ]
      const protocolSection = h("div", { style: S.section },
        h("div", { style: S.head }, h("div", { style: S.rowText }, h("h3", { style: S.heading }, "合同文本"), h("p", { style: S.desc }, "优先读用户覆盖；没有就用出厂文本。改完下一轮生效，宿主保存前自动写 .bak 备份。")), h("div", { style: S.buttonRow }, protocolButtons)),
        protocolData ? h("p", { style: S.meta }, h("span", null, "来源：" + protocolSource), h("span", null, "行数：" + protocolLines + " 行")) : null,
        protocolError ? h("div", { role: "alert", style: S.error }, protocolError, protocolData ? null : h("div", { style: { marginTop: 6 } }, h(Button, { danger: true, onClick: () => loadProtocol() }, "重试"))) : null,
        protocolLoading && !protocolData ? h("p", { style: S.muted }, "读取中…") : h("textarea", { value: editing ? draft : protocolText, readOnly: !editing, spellCheck: false, "aria-label": editing ? "编辑 Leader 合同文本" : "Leader 合同文本预览", style: S.editor, onChange: editing ? (event) => setDraft(event.target.value) : undefined }),
        resetArmed ? h("div", { style: S.panel }, h("p", { style: S.desc }, "确认恢复出厂？将删除用户覆盖文件，回到包内 protocol.default.md。"), h("div", { style: Object.assign({}, S.buttonRow, { marginTop: 8 }) }, h(Button, { danger: true, onClick: resetProtocol, disabled: protocolBusy }, protocolBusy ? "处理中…" : "确认恢复"), h(Button, { onClick: () => setResetArmed(false), disabled: protocolBusy }, "取消"))) : null)

      const modelSection = h("div", { style: S.section },
        h("h3", { style: S.heading }, "子代理模型"),
        h("p", { style: S.desc }, "跟随官方设置：关闭 allowlist＝继承父 Agent；开启＝从已定义模型列表投影。"),
        h("p", { style: S.muted }, "本插件不另存配置，也不提供写入入口。"))

      return h("section", { style: S.page },
        h("div", { style: S.section }, h("h2", { style: S.title }, "Leader 合同"), h("p", { style: S.desc }, "只对根会话注入系统提示；不摘工具、不改参数、不冒充物理限制。子代理与嵌套会话不注入。")),
        h(Divider), statusSection, h(Divider), controlsSection, h(Divider), protocolSection, h(Divider), modelSection)
    }

    return {
      inject: ["slots"],
      apply(ctx) {
        ctx.slots.inject("settings.section", () => ctx.slots.register({
          name: "settings.section",
          id: "dsh-leader",
          order: 40,
          label: () => "Leader 合同",
        }, LeaderSettingsPage))
      },
    }
  },
})
