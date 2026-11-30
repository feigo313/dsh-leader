/**
 * dsh-leader — Client half.
 *
 * One surface: the plugin detail section (plugins.detail.section). It holds
 * one guide card plus three writable cards: Gate Strictness, Subagent Archive
 * and Input-bar Toggle Visibility. Reads happen once on mount.
 *
 * Every write goes through the host HTTP API under /dsh-leader/api; no JSX, no
 * imports, no build. Styling is inline on the host's --dsw-alias-* tokens plus
 * one scoped <style> block for the states inline styles cannot express
 * (:hover / :focus-visible). The whole block is scoped to
 * [data-dsh-leader-settings] and never touches :root.
 *
 * Language follows the DSH GUI locale (ctx.locale snapshot "active"): zh* shows
 * Chinese, every other locale shows English. No copy is mixed in one screen.
 */
window.__ModuleLoader__.load({
  id: "dsh-leader",
  factory: (require) => {
    const React = require("react")
    const h = React.createElement
    const { useCallback, useEffect, useRef, useState } = React

    const API_BASE = "/dsh-leader/api"

    /* The four gate keys behind the single Gate Strictness knob. */
    const GATE_KEYS = ["routeGate", "routeModelCheck", "selfExecCheck", "selfExecReadRun"]
    const TIER_ORDER = ["loose", "standard", "strict"]
    /* Loose / Strict write the four keys in one PATCH; Standard deletes the
       four overrides (POST /config/reset) so the factory defaults apply again. */
    const TIER_VALUES = {
      loose: {
        routeGate: "audit",
        routeModelCheck: "audit",
        selfExecCheck: "audit",
        selfExecReadRun: "audit",
      },
      standard: {
        routeGate: "audit",
        routeModelCheck: "audit",
        selfExecCheck: "enforce",
        selfExecReadRun: "enforce",
      },
      strict: {
        routeGate: "enforce",
        routeModelCheck: "enforce",
        selfExecCheck: "enforce",
        selfExecReadRun: "enforce",
      },
    }
    const GATE_LABELS = {
      routeGate: "gate.routeGate",
      routeModelCheck: "gate.routeModelCheck",
      selfExecCheck: "gate.selfExecCheck",
      selfExecReadRun: "gate.selfExecReadRun",
    }
    const DEFAULT_REUSE_MINUTES = 15
    /* Official team switch → robot icon refresh cadence. The client slot has no
       session/event channel; the server mirrors team/mode into the same session
       state read below, so re-reading /session is enough to follow the switch. */
    const OFFICIAL_SYNC_POLL_MS = 1500
    const MIN_REUSE_MINUTES = 1
    const MAX_REUSE_MINUTES = 120
    const MODES = ["off", "audit", "enforce"]

    const m = (zh, en) => ({ zh: zh, en: en })
    const MESSAGES = {
      "nav.label": m("Leader 合同", "Leader Contract"),
      "page.desc": m(
        "只读状态：本插件这一轮接管了什么、各道门禁在哪一档，数据来自 GET /state。子代理递归深度、并行数量与模型在 DSH 官方「子智能体」页设置；下方两张卡通过本地 API 写入。",
        "Read-only status: what this plugin takes over this turn and where each gate sits, from GET /state. Subagent depth, concurrency and models are configured in DSH's official \"Subagent\" page; the two cards below write through the local API."),
      "section.loading": m("读取中…", "Loading…"),
      "summary.on": m("生效中", "Active"),
      "summary.off": m("已关闭", "Off"),
      "summary.runtimeOverride": m("运行期覆盖", "runtime override"),
      "group.contract": m("合同注入", "Contract injection"),
      "group.selfExec": m("自我执行门禁", "Self-execution gate"),
      "group.dispatch": m("派活门禁", "Dispatch gate"),
      "group.runtime": m("运行", "Runtime"),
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
      /* Guide card — the official Subagent page is the single source of truth
         for depth, concurrency and model selection. */
      "guide.title": m("子智能体设置", "Subagent Settings"),
      "guide.desc": m(
        "子代理递归深度、并行数量、子代理模型都在 DSH 官方「子智能体」页设置；设置一次，全工作区生效。",
        "Subagent depth, concurrency limit and subagent models are configured in DSH's official \"Subagent\" page — set once, applies workspace-wide."),
      "guide.risk": m(
        "用本插件并行派活可以更快完成任务，但也会更快消耗 token 或套餐额度；并行数量请到官方「子智能体」页按需设置。",
        "Delegating in parallel with this plugin finishes work faster, but also consumes your token quota / subscription plan faster — set the concurrency on DSH's official \"Subagent\" page to suit your needs."),
      "guide.open": m("打开插件页", "Open Plugins"),

      /* Card 3 — Governance Strength. */
      "gov.title": m("门禁强度", "Gate Strictness"),
      "gov.desc": m(
        "一个旋钮控制四个门禁键：选档后下方映射随之变化。",
        "One knob, four gate keys. Pick a strength tier and the mapping below follows."),
      "gov.loose": m("宽松", "Loose"),
      "gov.standard": m("标准", "Standard"),
      "gov.strict": m("严格", "Strict"),
      "gov.loose.desc": m("只记账少拦", "Record only, block rarely"),
      "gov.standard.desc": m("出厂默认 audit 起步", "Factory defaults, audit first"),
      "gov.strict.desc": m("全 enforce 按合同执法", "Every gate enforces the contract"),
      "gov.custom": m("自定义组合：选一档统一四个键。", "Custom mix: pick a tier to normalize all four keys."),
      "gov.mapped": m("映射的门禁键", "Mapped gate keys"),
      "gov.note": m(
        "高级阈值（selfExecRunThreshold / selfExecRunWindowMinutes 等）在 config.json，此处不给控件。",
        "Fine-grained overrides (selfExecRunThreshold, selfExecRunWindowMinutes, …) live in config.json — no controls here."),
      "gate.routeGate": m("路由门禁", "Route gate"),
      "gate.routeModelCheck": m("模型/等级核对", "Model & effort check"),
      "gate.selfExecCheck": m("自行变更门禁", "Self-change gate"),
      "gate.selfExecReadRun": m("连读运行门禁", "Read & run gate"),

      /* Card 4 — Archive. */
      "archive.title": m("子代理归档", "Subagent Archive"),
      "archive.desc": m(
        "已完成的子代理保留 %s 分钟后自动归档，归档前可复用。",
        "Keeps completed subagents for %s min before auto-archive; still reusable until then."),
      "archive.toggle": m("完成即归档", "Archive on complete"),
      "archive.window": m("复用窗口", "Reuse window"),
      "archive.windowAria": m("复用窗口，1–120 分钟", "Reuse window, 1 to 120 minutes"),
      "archive.unit": m("分钟", "min"),
      "archive.on": m("开", "On"),
      "archive.off": m("关", "Off"),
      "archive.offHint": m(
        "重新打开「完成即归档」后此窗口才生效。",
        "Turn Archive on complete back on to apply this window."),

      /* Card 4 — input-bar button visibility (UI only, never plugin on/off). */
      "ui.title": m("输入栏开关显示", "Input-bar Toggle Visibility"),
      "ui.desc": m(
        "只控制输入栏机器人按钮是否显示，不影响插件启停；点击那个按钮仍是会话级插件开关。",
        "Only controls whether the robot button in the input bar is shown; it does not affect plugin on/off — clicking that button still toggles the plugin for the session."),
      "ui.toggle": m("显示输入栏开关", "Show input-bar toggle"),
      "ui.shown": m("显示", "Shown"),
      "ui.hidden": m("隐藏", "Hidden"),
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
    const fillCopy = (template, value) => {
      const marker = template.indexOf("%s")
      return marker < 0 ? template + " " + String(value) : template.slice(0, marker) + String(value) + template.slice(marker + 2)
    }
    const fillAll = (template, values) => {
      let out = template
      for (const value of values) {
        const marker = out.indexOf("%s")
        if (marker < 0) break
        out = out.slice(0, marker) + String(value) + out.slice(marker + 2)
      }
      return out
    }

    const isPlainObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value)
    const textOrNull = (value) => {
      if (typeof value !== "string") return null
      const text = value.trim()
      return text.length > 0 ? text : null
    }
    const numberOrNull = (value) => (typeof value === "number" && Number.isFinite(value) ? value : null)
    const positiveIntOrNull = (value) => {
      const number = numberOrNull(value)
      if (number === null) return null
      const integer = Math.floor(number)
      return integer >= 1 ? integer : null
    }

    /* Host theme tokens with neutral fallbacks; every style stays inline. */
    const C = {
      text: "var(--dsw-alias-label-primary, inherit)",
      sub: "var(--dsw-alias-label-secondary, rgba(127,127,127,0.95))",
      faint: "var(--dsw-alias-label-tertiary, rgba(127,127,127,0.8))",
      border: "var(--dsw-alias-border-l2, rgba(127,127,127,0.35))",
      panel: "var(--dsw-alias-bg-layer-2, rgba(127,127,127,0.06))",
      layer1: "var(--dsw-alias-bg-layer-1, rgba(127,127,127,0.12))",
      surface: "var(--dsw-alias-bg-layer-3, rgba(127,127,127,0.16))",
      knob: "var(--dsw-alias-label-primary, rgba(255,255,255,0.92))",
      accent: "#2F62F0",
      accentSoft: "rgba(47,98,240,0.08)",
      accentFill: "rgba(47,98,240,0.10)",
      accentWash: "var(--dsw-alias-bg-accent-subtle, rgba(47,98,240,0.12))",
      danger: "var(--dsw-alias-state-error-primary, #C0392B)",
      success: "var(--dsw-alias-state-success-primary, #2EA043)",
    }
    const MONO = "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"

    const STAT_ROW = {
      display: "flex",
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      gap: 8,
      minHeight: 28,
      padding: "4px 0",
      boxSizing: "border-box",
      fontSize: 12.5,
      lineHeight: 1.5,
      minWidth: 0,
    }

    const S = {
      page: { boxSizing: "border-box", display: "flex", flexDirection: "column", gap: 16, width: "100%", minWidth: 0, flex: "0 0 auto", padding: "0 0 16px", color: C.text, fontSize: 13, lineHeight: 1.55 },
      card: { boxSizing: "border-box", display: "flex", flexDirection: "column", gap: 0, width: "100%", minWidth: 0, flex: "0 0 auto", padding: 16, border: "1px solid " + C.border, borderRadius: 10, background: C.panel },
      headerRule: { height: 1, background: C.border, margin: "12px 0", flex: "0 0 auto" },
      headerBlock: { display: "flex", flexDirection: "column", gap: 0, width: "100%", minWidth: 0, flex: "0 0 auto" },
      title: { margin: 0, fontSize: 16, fontWeight: 600, lineHeight: 1.4 },
      cardTitle: { margin: 0, fontSize: 15, fontWeight: 600, lineHeight: 1.4 },
      heading: { margin: 0, fontSize: 13, fontWeight: 600, lineHeight: 1.5 },
      desc: { margin: "4px 0 0", fontSize: 12, lineHeight: 1.55, color: C.sub },
      titleRow: { display: "flex", flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap", minWidth: 0, flex: "0 0 auto" },
      error: { margin: 0, padding: "8px 10px", border: "1px solid " + C.danger, borderRadius: 6, color: C.danger, background: "rgba(192,57,43,0.08)", fontSize: 12, lineHeight: 1.55, whiteSpace: "pre-wrap" },
      muted: { margin: 0, fontSize: 12, color: C.faint },
      summary: { display: "flex", alignItems: "center", gap: 8, flexWrap: "nowrap", minWidth: 0, flex: "0 0 auto", fontSize: 13, lineHeight: 1.5 },
      dotOn: { width: 8, height: 8, borderRadius: 999, background: C.success, flex: "0 0 auto" },
      dotOff: { width: 8, height: 8, borderRadius: 999, background: C.faint, flex: "0 0 auto" },
      tagOn: { display: "inline-flex", alignItems: "center", boxSizing: "border-box", height: 20, padding: "0 8px", borderRadius: 999, border: "1px solid " + C.border, background: C.layer1, color: C.text, fontSize: 12, lineHeight: "18px", whiteSpace: "nowrap" },
      tagOff: { display: "inline-flex", alignItems: "center", boxSizing: "border-box", height: 20, padding: "0 8px", borderRadius: 999, border: "1px solid " + C.border, background: "transparent", color: C.faint, fontSize: 12, lineHeight: "18px", whiteSpace: "nowrap" },
      tagWarn: { display: "inline-flex", alignItems: "center", boxSizing: "border-box", height: 20, padding: "0 8px", borderRadius: 999, border: "1px solid " + C.danger, background: "rgba(192,57,43,0.08)", color: C.danger, fontSize: 12, lineHeight: "18px", whiteSpace: "nowrap" },
      tagInfo: { display: "inline-flex", alignItems: "center", boxSizing: "border-box", height: 20, padding: "0 8px", borderRadius: 999, border: "1px solid " + C.accent, background: C.accentSoft, color: C.accent, fontSize: 12, lineHeight: "18px", whiteSpace: "nowrap" },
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
      noteSpaced: { margin: "8px 0 0", fontSize: 12, lineHeight: 1.55, color: C.faint },
      cardBody: { display: "flex", flexDirection: "column", width: "100%", minWidth: 0, flex: "0 0 auto" },
      tip: { display: "flex", flexDirection: "row", alignItems: "flex-start", gap: 10, boxSizing: "border-box", margin: "12px 0 0", padding: "10px 12px", border: "1px solid " + C.accent, borderLeft: "3px solid " + C.accent, borderRadius: 6, background: C.accentSoft, color: C.text, fontSize: 12.5, lineHeight: 1.6 },
      tipIcon: { flex: "0 0 auto", lineHeight: "20px" },
      controlRow: { display: "flex", flexDirection: "row", alignItems: "center", gap: 12, boxSizing: "border-box", minHeight: 32, padding: "4px 0", width: "100%", minWidth: 0, flexWrap: "wrap" },
      controlRowDivider: { display: "flex", flexDirection: "row", alignItems: "center", gap: 12, boxSizing: "border-box", minHeight: 32, padding: "4px 0", width: "100%", minWidth: 0, flexWrap: "wrap", borderTop: "1px solid " + C.border },
      controlLabel: { flex: "0 0 auto", minWidth: 132, color: C.sub, fontSize: 12.5, whiteSpace: "nowrap" },
      controlValue: { flex: "1 1 auto", minWidth: 0, color: C.text, fontSize: 12.5 },
      seg: { display: "inline-flex", alignItems: "stretch", flexWrap: "wrap", gap: 2, padding: 2, border: "1px solid " + C.border, borderRadius: 8, background: C.layer1, maxWidth: "100%", flex: "1 1 auto", minWidth: 0, boxSizing: "border-box" },
      segRow: { display: "flex", flexDirection: "row", alignItems: "center", gap: 12, flexWrap: "wrap", width: "100%", minWidth: 0 },
      segItem: { position: "relative", display: "inline-flex", alignItems: "center", gap: 6, boxSizing: "border-box", minHeight: 26, padding: "3px 12px", borderRadius: 6, border: "1px solid transparent", background: "transparent", color: C.sub, fontSize: 12.5, lineHeight: 1.5, cursor: "pointer", whiteSpace: "nowrap" },
      segItemActive: { position: "relative", display: "inline-flex", alignItems: "center", gap: 6, boxSizing: "border-box", minHeight: 26, padding: "3px 12px", borderRadius: 6, border: "1px solid " + C.accent, background: C.accentFill, color: C.text, fontSize: 12.5, fontWeight: 600, lineHeight: 1.5, cursor: "pointer", whiteSpace: "nowrap" },
      segItemDisabled: { position: "relative", display: "inline-flex", alignItems: "center", gap: 6, boxSizing: "border-box", minHeight: 26, padding: "3px 12px", borderRadius: 6, border: "1px solid transparent", background: "transparent", color: C.faint, fontSize: 12.5, lineHeight: 1.5, cursor: "default", whiteSpace: "nowrap", opacity: 0.65 },
      segInput: { position: "absolute", inset: 0, width: "100%", height: "100%", opacity: 0, margin: 0, cursor: "inherit" },
      govDesc: { margin: "8px 0 0", fontSize: 12.5, lineHeight: 1.55, color: C.sub },
      mapHead: { margin: "12px 0 2px", fontSize: 13, fontWeight: 600, lineHeight: 1.5 },
      gateList: { display: "flex", flexDirection: "column", width: "100%", minWidth: 0 },
      gateRow: { display: "flex", flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, minHeight: 30, padding: "4px 0", boxSizing: "border-box", fontSize: 12.5, lineHeight: 1.5, minWidth: 0 },
      gateRowDivider: { display: "flex", flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, minHeight: 30, padding: "4px 0", boxSizing: "border-box", fontSize: 12.5, lineHeight: 1.5, minWidth: 0, borderTop: "1px solid " + C.border },
      gateKey: { display: "flex", alignItems: "center", gap: 8, minWidth: 0, flexWrap: "wrap" },
      code: { fontFamily: MONO, fontSize: 12, background: C.layer1, borderRadius: 4, padding: "1px 6px", color: C.text },
      gateGloss: { fontSize: 12, color: C.faint },
      rowDim: { opacity: 0.5 },
      switch: { position: "relative", display: "inline-flex", width: 36, height: 20, padding: 2, flex: "0 0 auto", boxSizing: "border-box" },
      switchInput: { position: "absolute", inset: 0, width: "100%", height: "100%", opacity: 0, margin: 0, cursor: "pointer", zIndex: 1 },
      switchTrack: { position: "absolute", inset: 0, boxSizing: "border-box", borderRadius: 999, background: "var(--dsw-alias-border-l3, rgba(127,127,127,0.16))", border: 0, pointerEvents: "none", transition: "background .15s, border-color .15s" },
      switchTrackOn: { position: "absolute", inset: 0, boxSizing: "border-box", borderRadius: 999, background: "var(--dsw-alias-brand-primary, #0F1115)", border: 0, pointerEvents: "none", transition: "background .15s, border-color .15s" },
      switchKnob: { position: "absolute", top: 2, left: 2, width: 16, height: 16, boxSizing: "border-box", borderRadius: "50%", background: "var(--dsw-alias-switch-thumb, #ADB2B8)", border: 0, pointerEvents: "none", transition: "transform .15s, border-color .15s" },
      switchKnobOn: { position: "absolute", top: 2, left: 2, width: 16, height: 16, boxSizing: "border-box", borderRadius: "50%", background: "var(--dsw-alias-label-primary-foreground, #FFFFFF)", border: 0, pointerEvents: "none", transform: "translateX(16px)", transition: "transform .15s, border-color .15s" },
      numInput: { width: 76, height: 28, padding: "0 8px", border: "1px solid " + C.border, borderRadius: 6, background: C.layer1, color: C.text, fontFamily: "inherit", fontSize: 12.5, fontVariantNumeric: "tabular-nums", boxSizing: "border-box" },
      numInputDisabled: { width: 76, height: 28, padding: "0 8px", border: "1px solid " + C.border, borderRadius: 6, background: C.layer1, color: C.faint, fontFamily: "inherit", fontSize: 12.5, fontVariantNumeric: "tabular-nums", boxSizing: "border-box", cursor: "not-allowed", opacity: 0.65 },
      unit: { fontSize: 12, color: C.faint },
      inputToggle: { display: "inline-flex", alignItems: "center", justifyContent: "center", boxSizing: "border-box", width: 28, height: 28, padding: 0, border: "none", background: "none", color: C.faint, fontFamily: "inherit", lineHeight: 1, cursor: "pointer" },
      inputToggleOn: { display: "inline-flex", alignItems: "center", justifyContent: "center", boxSizing: "border-box", width: 28, height: 28, padding: 0, border: "none", borderRadius: 7, background: C.accentWash, color: C.accent, fontFamily: "inherit", lineHeight: 1, cursor: "pointer" },
      secondary: { display: "inline-flex", alignItems: "center", justifyContent: "center", boxSizing: "border-box", height: 24, padding: "0 10px", flex: "0 0 auto", border: "1px solid " + C.border, borderRadius: 6, background: "transparent", color: C.text, fontFamily: "inherit", fontSize: 12, lineHeight: "20px", cursor: "pointer", whiteSpace: "nowrap" },
      secondaryBusy: { display: "inline-flex", alignItems: "center", justifyContent: "center", boxSizing: "border-box", height: 24, padding: "0 10px", flex: "0 0 auto", border: "1px solid " + C.border, borderRadius: 6, background: "transparent", color: C.faint, fontFamily: "inherit", fontSize: 12, lineHeight: "20px", cursor: "default", opacity: 0.65, whiteSpace: "nowrap" },
    }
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

    function Tag({ tone, title, children }) {
      const style = tone === "on" ? S.tagOn : tone === "warn" ? S.tagWarn : tone === "info" ? S.tagInfo : S.tagOff
      return h("span", { style: style, title: typeof title === "string" ? title : undefined }, children)
    }

    function ModeTag({ mode, t }) {
      if (typeof mode !== "string" || mode.length === 0) return h(Tag, { tone: "off" }, "—")
      if (!MODES.includes(mode)) return h(Tag, { tone: "info" }, mode)
      return h(Tag, { tone: mode === "enforce" ? "warn" : mode === "audit" ? "info" : "off" }, t("mode." + mode))
    }

    function Stat({ label, children, divider }) {
      const full = typeof children === "string" || typeof children === "number" ? String(children) : undefined
      return h("div", { style: divider ? S.statRowDivider : S.statRow },
        h("span", { style: S.statLabel, title: typeof label === "string" ? label : undefined }, label),
        h("span", { style: S.statValue, title: full }, children))
    }

    function StatGroup({ title, children }) {
      const rows = (Array.isArray(children) ? children : [children])
        .filter((row) => row !== null && row !== undefined && row !== false)
      return h("div", { style: S.statGroup },
        h("h3", { style: S.heading }, title),
        h("div", { style: S.statList }, rows.map((row, index) => (
          index === 0 ? row : h(Stat, { label: row.props.label, divider: true }, row.props.children)
        ))))
    }

    const modeTone = (mode) => (mode === "enforce" ? "warn" : mode === "audit" ? "info" : "off")

    /* Composer toggle: session-scoped slots receive sessionId as a standard
       prop from ui-session. State comes from /session; a failed read hides the
       button and a failed write rolls the optimistic state back, so composer
       input never breaks because this switch broke. */
    function SessionOrchestrationToggle(props) {
      const t = props.t
      const sessionId = props.sessionId
      const syncOfficialTeam = props.syncOfficialTeam
      const validSession = typeof sessionId === "string" && sessionId.trim().length > 0
      const [enabled, setEnabled] = useState(null)
      const [readFailed, setReadFailed] = useState(false)
      const [showToggle, setShowToggle] = useState(true)
      const seq = useRef(0)

      useEffect(() => {
        if (!validSession) return undefined
        const own = ++seq.current
        let live = true
        setReadFailed(false)
        ;(async () => {
          try {
            const body = await requestJson("/session?sessionId=" + encodeURIComponent(sessionId), undefined, t)
            if (!live || own !== seq.current) return
            setEnabled(body.enabled === true)
            /* Close the default-state gap at load: our plugin defaults ON while
               the official "Enable agent teamwork" switch defaults OFF. Mirror
               the freshly loaded state once so both sides start in sync. Null
               enabled means no authoritative state, so do not mirror it. A
               failed mirror is logged inside syncOfficialTeam and never blocks
               the button from rendering or rolls back our own state. */
            if (typeof body.enabled === "boolean" && typeof syncOfficialTeam === "function") {
              try { syncOfficialTeam(sessionId, body.enabled === true) } catch (error) { /* best effort only */ }
            }
          } catch (error) {
            if (live && own === seq.current) setReadFailed(true)
          }
        })()
        return () => { live = false }
      }, [sessionId, validSession, t, syncOfficialTeam])

      /* Official switch → robot icon: the server half mirrors the host's
         team/mode event into the per-session state read above, so a periodic
         re-read keeps the icon in step when the official switch is turned off
         (or on) from the host UI. This path never calls syncOfficialTeam —
         mirror-driven state is already authoritative on both sides, and
         pushing it back would fight the user's last click. Poll only while the
         tab is visible; focus/visibility refresh covers the switch-tab case.
         Environments without window/document events (the Node render harness)
         skip the effect entirely. */
      useEffect(() => {
        if (!validSession) return undefined
        if (typeof window === "undefined" || typeof document === "undefined") return undefined
        if (typeof window.addEventListener !== "function") return undefined
        if (typeof document.addEventListener !== "function") return undefined
        let live = true
        const refresh = async () => {
          if (!live) return
          const own = seq.current
          try {
            const body = await requestJson("/session?sessionId=" + encodeURIComponent(sessionId), undefined, t)
            if (!live || own !== seq.current) return
            if (typeof body.enabled === "boolean") setEnabled(body.enabled === true)
          } catch (error) {
            /* Keep the last known state; the next tick retries. */
          }
        }
        const onVisibility = () => {
          if (typeof document.visibilityState === "string" && document.visibilityState === "hidden") return
          refresh()
        }
        const timer = setInterval(() => {
          if (document.visibilityState === "hidden") return
          refresh()
        }, OFFICIAL_SYNC_POLL_MS)
        window.addEventListener("focus", refresh)
        document.addEventListener("visibilitychange", onVisibility)
        return () => {
          live = false
          clearInterval(timer)
          window.removeEventListener("focus", refresh)
          document.removeEventListener("visibilitychange", onVisibility)
        }
      }, [sessionId, validSession, t])

      /* Visibility is UI-only: /state.showInputToggle (default true) decides
         whether this button renders at all. It never reads or writes the
         session/plugin enabled state — that stays in /session below. */
      useEffect(() => {
        if (!validSession) return undefined
        let live = true
        ;(async () => {
          try {
            const body = await requestJson("/state", undefined, t)
            if (live && typeof body.showInputToggle === "boolean") setShowToggle(body.showInputToggle)
          } catch (error) {
            /* A failed visibility read keeps the button visible (factory default). */
          }
        })()
        return () => { live = false }
      }, [validSession, t])

      if (!validSession || readFailed || enabled === null || showToggle !== true) return null

      const toggle = async () => {
        const next = !enabled
        const own = ++seq.current
        setEnabled(next)
        try {
          const body = await requestJson("/session", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ sessionId: sessionId, enabled: next }),
          }, t)
          if (own !== seq.current) return
          if (typeof body.enabled === "boolean") setEnabled(body.enabled)
          /* Two-way best effort: our toggle and the host's "Enable agent
             teamwork" switch move together when that remote is available.
             A failed mirror never rolls back our /session write. */
          if (typeof syncOfficialTeam === "function") {
            try { syncOfficialTeam(sessionId, next) } catch (error) { /* best effort only */ }
          }
        } catch (error) {
          if (own === seq.current) setEnabled(!next)
        }
      }

      const title = enabled ? "Leader ON" : "Leader OFF"
      return h("button", {
        type: "button",
        "data-dsh-leader-input": "orchestration",
        "data-dsh-leader-toggle-state": enabled ? "on" : "off",
        title: title,
        "aria-label": title,
        "aria-pressed": enabled ? "true" : "false",
        style: enabled ? S.inputToggleOn : S.inputToggle,
        onClick: () => { toggle() },
      },
      h("svg", { viewBox: "0 0 16 16", width: 18, height: 18, "aria-hidden": "true", focusable: "false", "data-dsh-leader-toggle-icon": "robot" },
        h("path", { d: "M8 1.5v2.2M4.6 3.2 5.6 5", fill: "none", stroke: "currentColor", strokeWidth: 1.4, strokeLinecap: "round" }),
        h("rect", { x: 3.2, y: 5, width: 9.6, height: 7.3, rx: 2.2, fill: "none", stroke: "currentColor", strokeWidth: 1.4 }),
        h("circle", { cx: 6, cy: 8.6, r: 0.9, fill: "currentColor" }),
        h("circle", { cx: 10, cy: 8.6, r: 0.9, fill: "currentColor" })))
    }

    function LeaderPluginPage(props) {
      const t = props.t
      const [stateData, setStateData] = useState(null)
      const [stateError, setStateError] = useState("")
      const [stateLoading, setStateLoading] = useState(true)
      const stateSeq = useRef(0)
      const hasData = useRef(false)

      /* /state feeds the writable cards; they keep optimistic picks in
         archive/window and reconcile them from the PATCH response. */
      const [archiveOn, setArchiveOn] = useState(null)
      const [showInputToggle, setShowInputToggle] = useState(null)
      const [windowMinutes, setWindowMinutes] = useState(DEFAULT_REUSE_MINUTES)
      const [windowDraft, setWindowDraft] = useState(String(DEFAULT_REUSE_MINUTES))
      const [saving, setSaving] = useState(null)
      const [saveError, setSaveError] = useState(null)
      const savingRef = useRef(null)
      const saveSeq = useRef({ governance: 0, archive: 0, window: 0, ui: 0 })

      const loadState = useCallback(async () => {
        const seq = ++stateSeq.current
        setStateLoading(true)
        try {
          const data = await requestJson("/state", undefined, t)
          if (seq !== stateSeq.current) return
          hasData.current = true
          setStateError("")
          setStateData(data)
          /* 回填可写值；正在保存的字段不回填，免得刷新把刚改的值顶回服务端旧值。 */
          if (savingRef.current !== "archive" && typeof data.archiveOnComplete === "boolean") {
            setArchiveOn(data.archiveOnComplete)
          }
          if (savingRef.current !== "ui" && typeof data.showInputToggle === "boolean") {
            setShowInputToggle(data.showInputToggle)
          }
          if (savingRef.current !== "window") {
            const minutes = typeof data.reuseWindowMinutes === "number" && Number.isFinite(data.reuseWindowMinutes)
              ? data.reuseWindowMinutes
              : DEFAULT_REUSE_MINUTES
            setWindowMinutes(minutes)
            setWindowDraft(String(minutes))
          }
        } catch (error) {
          if (seq !== stateSeq.current) return
          if (!hasData.current) setStateError(messageOf(error, t))
        } finally {
          if (seq === stateSeq.current) setStateLoading(false)
        }
      }, [t])

      useEffect(() => {
        loadState()
        return () => { stateSeq.current += 1 }
      }, [loadState])

      const beginSave = (field) => {
        const seq = (saveSeq.current[field] += 1)
        savingRef.current = field
        setSaving(field)
        setSaveError(null)
        return seq
      }
      const endSave = (field, seq) => {
        if (seq === saveSeq.current[field]) {
          savingRef.current = null
          setSaving((current) => (current === field ? null : current))
        }
      }
      const configOf = (body) => (body && isPlainObject(body.config) ? body.config : null)

      /* Card 2: one tier = one write. Loose/Strict PATCH four keys at once;
         Standard POSTs /config/reset with the four keys. */
      const saveTier = async (tier) => {
        const preset = TIER_VALUES[tier]
        if (!preset) return
        const field = "governance"
        const seq = beginSave(field)
        try {
          const body = tier === "standard"
            ? await requestJson("/config/reset", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ keys: GATE_KEYS.slice() }),
            }, t)
            : await requestJson("/config", {
              method: "PATCH",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(preset),
            }, t)
          if (seq !== saveSeq.current[field]) return
          const config = configOf(body)
          const resolved = {}
          for (const key of GATE_KEYS) {
            resolved[key] = config !== null && typeof config[key] === "string" ? config[key] : preset[key]
          }
          setStateData((previous) => {
            if (previous === null) return previous
            return Object.assign({}, previous, resolved)
          })
        } catch (error) {
          if (seq === saveSeq.current[field]) setSaveError({ field: field, message: messageOf(error, t) })
        } finally {
          endSave(field, seq)
        }
      }

      /* Card 3: the switch and the window write their own key. */
      const saveArchiveToggle = async () => {
        if (archiveOn === null) return
        const field = "archive"
        const seq = beginSave(field)
        const previous = archiveOn
        const next = !previous
        setArchiveOn(next)
        try {
          const body = await requestJson("/config", {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ archiveOnComplete: next }),
          }, t)
          if (seq !== saveSeq.current[field]) return
          const config = configOf(body)
          if (config !== null && typeof config.archiveOnComplete === "boolean") {
            setArchiveOn(config.archiveOnComplete)
          }
        } catch (error) {
          if (seq === saveSeq.current[field]) {
            setArchiveOn(previous)
            setSaveError({ field: field, message: messageOf(error, t) })
          }
        } finally {
          endSave(field, seq)
        }
      }

      /* Card 4: visibility only — PATCH showInputToggle, never /session. */
      const saveShowInputToggle = async () => {
        if (showInputToggle === null) return
        const field = "ui"
        const seq = beginSave(field)
        const previous = showInputToggle
        const next = !previous
        setShowInputToggle(next)
        try {
          const body = await requestJson("/config", {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ showInputToggle: next }),
          }, t)
          if (seq !== saveSeq.current[field]) return
          const config = configOf(body)
          if (config !== null && typeof config.showInputToggle === "boolean") {
            setShowInputToggle(config.showInputToggle)
          }
        } catch (error) {
          if (seq === saveSeq.current[field]) {
            setShowInputToggle(previous)
            setSaveError({ field: field, message: messageOf(error, t) })
          }
        } finally {
          endSave(field, seq)
        }
      }

      const commitWindow = async (raw) => {
        /* The window only applies while auto-archive is on: a disabled input
           never writes, even if a stray blur event reaches the handler. */
        if (archiveOn !== true) {
          setWindowDraft(String(windowMinutes))
          return
        }
        const parsed = Number.parseInt(String(raw), 10)
        if (!Number.isFinite(parsed)) {
          setWindowDraft(String(windowMinutes))
          return
        }
        const clamped = Math.min(MAX_REUSE_MINUTES, Math.max(MIN_REUSE_MINUTES, parsed))
        setWindowDraft(String(clamped))
        if (clamped === windowMinutes) return
        const field = "window"
        const seq = beginSave(field)
        try {
          const body = await requestJson("/config", {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ reuseWindowMinutes: clamped }),
          }, t)
          if (seq !== saveSeq.current[field]) return
          const config = configOf(body)
          const value = config !== null && typeof config.reuseWindowMinutes === "number" && Number.isFinite(config.reuseWindowMinutes)
            ? config.reuseWindowMinutes
            : clamped
          setWindowMinutes(value)
          setWindowDraft(String(value))
        } catch (error) {
          if (seq === saveSeq.current[field]) {
            setWindowDraft(String(windowMinutes))
            setSaveError({ field: field, message: messageOf(error, t) })
          }
        } finally {
          endSave(field, seq)
        }
      }

      const data = stateData
      const DASH = "—"
      const controlsBusy = saving !== null

      /* ---------- Card 2: Governance Strength ---------- */
      let currentTier = null
      if (data !== null) {
        for (const tier of TIER_ORDER) {
          let same = true
          for (const key of GATE_KEYS) {
            if (data[key] !== TIER_VALUES[tier][key]) { same = false; break }
          }
          if (same) { currentTier = tier; break }
        }
      }
      const tierDescription = currentTier === null ? t("gov.custom") : t("gov." + currentTier + ".desc")
      const tierControl = h("div", {
        style: S.seg,
        role: "radiogroup",
        "aria-label": t("gov.title"),
        "data-dsh-leader-seg": "tiers",
      }, TIER_ORDER.map((tier) => {
        const active = currentTier === tier
        const disabled = controlsBusy || data === null
        return h("label", {
          key: tier,
          "data-dsh-leader-tier": tier,
          style: disabled ? S.segItemDisabled : active ? S.segItemActive : S.segItem,
        },
        h("input", {
          type: "radio",
          name: "dsh-leader-gov-tier",
          value: tier,
          checked: active,
          disabled: disabled,
          style: S.segInput,
          onChange: () => { saveTier(tier) },
        }),
        t("gov." + tier))
      }))

      const gateRows = GATE_KEYS.map((key, index) => {
        const value = data !== null && typeof data[key] === "string" ? data[key] : ""
        const title = MODES.includes(value) ? t("mode." + value) : undefined
        return h("div", {
          key: key,
          style: index === 0 ? S.gateRow : S.gateRowDivider,
          "data-dsh-leader-gate": key,
        },
        h("span", { style: S.gateKey },
          h("code", { style: S.code }, key),
          h("span", { style: S.gateGloss }, t(GATE_LABELS[key]))),
        value === "" ? h(Tag, { tone: "off" }, DASH) : h(Tag, { tone: modeTone(value), title: title }, value))
      })
      const govAlert = saveError !== null && saveError.field === "governance"
        ? h("div", { role: "alert", style: S.cardAlert, "data-dsh-leader-save-error": "governance" }, saveError.message)
        : null

      const govCard = h("div", { style: S.card, "data-dsh-leader-card": "governance" },
        h("div", { style: S.headerBlock },
          h("h3", { style: S.cardTitle }, t("gov.title")),
          h("p", { style: S.cardDesc }, t("gov.desc")),
          govAlert),
        h("div", { style: S.headerRule, "aria-hidden": "true", "data-dsh-leader-rule": "governance" }),
        h("div", { style: S.cardBody, "aria-busy": controlsBusy ? "true" : undefined },
          h("div", { style: S.segRow }, tierControl),
          h("p", { style: S.govDesc, "data-dsh-leader-tier-desc": "current" }, tierDescription),
          h("h4", { style: S.mapHead }, t("gov.mapped")),
          h("div", { style: S.gateList, "data-dsh-leader-gates": "list" }, gateRows),
          h("p", { style: S.noteSpaced }, t("gov.note"))))

      /* ---------- Card 3: Archive ---------- */
      const archiveKnown = archiveOn !== null
      const archiveEnabled = archiveOn === true
      const draftNumber = Number.parseInt(String(windowDraft), 10)
      const displayWindow = Number.isFinite(draftNumber) ? draftNumber : windowMinutes
      const archiveTemplate = t("archive.desc")
      const archiveParts = archiveTemplate.split("%s")
      const archiveDescription = h("p", { style: S.cardDesc, "data-dsh-leader-archive-desc": "desc" },
        archiveParts[0] || "",
        h("strong", { key: "minutes" }, String(displayWindow)),
        archiveParts.length > 1 ? archiveParts[1] : "")

      const archiveSwitch = h("span", { style: S.switch, "data-dsh-leader-archive": "switch" },
        h("input", {
          type: "checkbox",
          role: "switch",
          checked: archiveEnabled,
          disabled: controlsBusy || !archiveKnown,
          "aria-label": t("archive.toggle"),
          style: S.switchInput,
          onChange: () => { saveArchiveToggle() },
        }),
        h("span", { style: archiveEnabled ? S.switchTrackOn : S.switchTrack, "aria-hidden": "true", "data-dsh-leader-switch-track": "track" }),
        h("span", { style: archiveEnabled ? S.switchKnobOn : S.switchKnob, "aria-hidden": "true" }))

      const archiveTag = archiveKnown
        ? h(Tag, { tone: archiveEnabled ? "on" : "off" }, archiveEnabled ? t("archive.on") : t("archive.off"))
        : h(Tag, { tone: "off" }, DASH)

      const windowDisabled = controlsBusy || !archiveEnabled
      const windowRow = h("div", {
        style: archiveEnabled ? S.controlRowDivider : Object.assign({}, S.controlRowDivider, S.rowDim),
        "data-dsh-leader-row": "reuse",
        "data-dsh-leader-reuse-disabled": archiveEnabled ? undefined : "true",
      },
      h("span", { style: S.controlLabel }, t("archive.window")),
      h("input", {
        type: "number",
        min: MIN_REUSE_MINUTES,
        max: MAX_REUSE_MINUTES,
        step: 1,
        value: windowDraft,
        disabled: windowDisabled,
        "aria-label": t("archive.windowAria"),
        "data-dsh-leader-window": "input",
        "data-dsh-leader-ctl": "number",
        style: windowDisabled ? S.numInputDisabled : S.numInput,
        onChange: (event) => { setWindowDraft(event && event.target ? String(event.target.value) : "") },
        onBlur: () => { commitWindow(windowDraft) },
        onKeyDown: (event) => {
          if (event && event.key === "Enter") {
            event.preventDefault()
            commitWindow(windowDraft)
          }
        },
      }),
      h("span", { style: S.unit }, t("archive.unit")))

      const archiveHint = archiveKnown && !archiveEnabled
        ? h("p", { style: S.noteSpaced, "data-dsh-leader-archive-hint": "off" }, t("archive.offHint"))
        : null
      const archiveAlert = saveError !== null && (saveError.field === "archive" || saveError.field === "window")
        ? h("div", { role: "alert", style: S.cardAlert, "data-dsh-leader-save-error": saveError.field }, saveError.message)
        : null

      const archiveCard = h("div", { style: S.card, "data-dsh-leader-card": "archive" },
        h("div", { style: S.headerBlock },
          h("div", { style: S.titleRow, "data-dsh-leader-archive": "title-row" },
            h("h3", { style: S.cardTitle }, t("archive.title")),
            archiveSwitch,
            archiveTag),
          archiveDescription,
          archiveAlert),
        h("div", { style: S.headerRule, "aria-hidden": "true", "data-dsh-leader-rule": "archive" }),
        h("div", { style: S.cardBody, "aria-busy": controlsBusy ? "true" : undefined },
          windowRow,
          archiveHint))

      const openSubagent = props.openSubagent
      const guideCard = h("div", { style: S.card, "data-dsh-leader-card": "guide" },
        h("div", { style: S.headerBlock },
          h("div", { style: S.titleRow },
            h("h3", { style: S.cardTitle }, t("guide.title")),
            typeof openSubagent === "function"
              ? h("button", {
                type: "button",
                "data-dsh-leader-guide": "open",
                style: S.secondary,
                onClick: () => { openSubagent() },
              }, t("guide.open"))
              : null),
          h("p", { style: S.cardDesc, "data-dsh-leader-guide": "desc" }, t("guide.desc")),
          h("p", { style: S.noteSpaced, "data-dsh-leader-guide": "risk" }, t("guide.risk"))))

      /* ---------- Card 4: Input-bar toggle visibility ---------- */
      const uiKnown = showInputToggle !== null
      const uiOn = showInputToggle === true
      const uiSwitch = h("span", { style: S.switch, "data-dsh-leader-ui": "switch" },
        h("input", {
          type: "checkbox",
          role: "switch",
          checked: uiOn,
          disabled: controlsBusy || !uiKnown,
          "aria-label": t("ui.toggle"),
          "data-dsh-leader-ui-toggle": "input",
          style: S.switchInput,
          onChange: () => { saveShowInputToggle() },
        }),
        h("span", { style: uiOn ? S.switchTrackOn : S.switchTrack, "aria-hidden": "true", "data-dsh-leader-switch-track": "track" }),
        h("span", { style: uiOn ? S.switchKnobOn : S.switchKnob, "aria-hidden": "true" }))

      const uiAlert = saveError !== null && saveError.field === "ui"
        ? h("div", { role: "alert", style: S.cardAlert, "data-dsh-leader-save-error": "ui" }, saveError.message)
        : null
      const uiCard = h("div", { style: S.card, "data-dsh-leader-card": "ui" },
        h("div", { style: S.headerBlock },
          h("div", { style: S.titleRow, "data-dsh-leader-ui": "title-row" },
            h("h3", { style: S.cardTitle }, t("ui.title")),
            uiSwitch),
          h("p", { style: S.cardDesc, "data-dsh-leader-ui": "desc" }, t("ui.desc")),
          uiAlert))

      return h("section", {
        style: S.page,
        "data-dsh-leader-page": "plugins-detail",
        "data-dsh-leader-settings": "settings",
      },
      guideCard,
      uiCard,
      govCard,
      archiveCard)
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
        h(LeaderPluginPage, props))
    }

    /* One scoped sheet for what inline styles cannot express: hover and
       focus-visible states, plus the status grid's two breakpoints. Every
       selector is prefixed with [data-dsh-leader-settings]; no :root and no
       global element selectors. Selected states are React-driven inline. */
    const STYLE_ID = "dsh-leader-styles"
    const STYLE_CSS = [
      '[data-dsh-leader-settings] [data-dsh-leader-ctl]:hover:not(:disabled):not([aria-disabled="true"]) { background: var(--dsw-alias-bg-layer-3, rgba(127,127,127,0.16)); }',
      '[data-dsh-leader-settings] [data-dsh-leader-ctl]:focus-visible { outline: 2px solid ' + C.accent + '; outline-offset: 1px; }',
      '[data-dsh-leader-settings] [data-dsh-leader-seg] label:focus-within { outline: 2px solid ' + C.accent + '; outline-offset: 1px; }',
      '[data-dsh-leader-settings] [data-dsh-leader-archive="switch"]:focus-within [data-dsh-leader-switch-track="track"] { outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary)); outline-offset: 2px; }',
      '@media (max-width: 759.98px) { [data-dsh-leader-settings] [data-dsh-leader-groups="grid"] { grid-template-columns: repeat(2, minmax(0, 1fr)) !important; } }',
      '@media (max-width: 419.98px) { [data-dsh-leader-settings] [data-dsh-leader-groups="grid"] { grid-template-columns: minmax(0, 1fr) !important; } }',
    ].join("\n")

    function ensureStyles(doc) {
      if (!doc || !doc.head || typeof doc.createElement !== "function") return
      if (doc.getElementById(STYLE_ID)) return
      const style = doc.createElement("style")
      style.id = STYLE_ID
      style.textContent = STYLE_CSS
      doc.head.appendChild(style)
    }

    return {
      /* "remote" is a baseline host service. "remote.agentTeams" is
         deliberately NOT declared here: injecting a missing namespace would
         stop apply() from running when the team plugin is off. The button
         reads it guarded at click time instead. */
      inject: ["slots", "locale", "pluginNavigation", "layout", "remote"],
      apply(ctx) {
        if (typeof document !== "undefined") ensureStyles(document)
        const readLocale = () => {
          try {
            const snapshot = ctx.locale.getSnapshot()
            return snapshot && typeof snapshot === "object" ? snapshot : { active: "en", locales: [], revision: 0 }
          } catch (err) {
            return { active: "en", locales: [], revision: 0 }
          }
        }
        const currentLang = () => (isZh(readLocale()) ? "zh" : "en")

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

        const openList = ctx.pluginNavigation && typeof ctx.pluginNavigation.openList === "function"
          ? () => ctx.pluginNavigation.openList()
          : undefined
        /* Undocumented internal coupling with ui-plugin-manager: the official
           pluginNavigation only has openList/openBundle and cannot open an item.
           Reach the page's live navigation store through the 'main' slot; any
           upstream change to the key, store shape or view union may break this,
           so every step is guarded and silently degrades to openList(). */
        const openSubagent = openList === undefined ? undefined : () => {
          try {
            const entries = ctx.slots && typeof ctx.slots.entries === "function"
              ? ctx.slots.entries("main") : []
            const entry = Array.isArray(entries)
              ? entries.find((candidate) => candidate && candidate.options && candidate.options.key === "plugins")
              : undefined
            const store = entry && entry.store
            const navigation = store && typeof store.create === "function" ? store.create() : undefined
            const actions = navigation && navigation.actions
            const layout = ctx.layout
            if (!actions || typeof actions.setTab !== "function" || typeof actions.setView !== "function"
              || !layout || typeof layout.selectPanel !== "function") throw new Error("plugins navigation unavailable")
            actions.setTab("installed")
            actions.setView({ kind: "item", id: "subagent" })
            layout.selectPanel("plugins")
            return
          } catch (err) {
            /* Silent by design: fall through to the documented half-step. */
          }
          try { openList() } catch (err) { /* Nothing left; never break the page. */ }
        }
        const BoundPluginSection = LocaleBound(LeaderPluginSection, { openSubagent: openSubagent })

        /* Best-effort two-way mirror of the official "Enable agent teamwork"
           switch. remote.agentTeams is optional (the team plugin may be off),
           the setter only accepts root sessions, and any failure — a missing
           service, a thrown call, response.ok === false — is logged and
           swallowed. It must never roll back our own /session write. */
        const syncOfficialTeam = (sessionId, enabled) => {
          let call
          try {
            const agentTeams = ctx.remote && ctx.remote.agentTeams
            if (!agentTeams || typeof agentTeams.setEnabled !== "function") return
            call = agentTeams.setEnabled(sessionId, enabled)
          } catch (error) {
            console.info("[dsh-leader] official agent-team switch unavailable: " + messageOf(error, () => "unknown error"))
            return
          }
          Promise.resolve(call).then((response) => {
            if (response && response.ok === true) return
            const detail = response && response.error && response.error.message
            console.info("[dsh-leader] official agent-team switch could not be mirrored: " + (detail || "request failed"))
          }, (error) => {
            console.info("[dsh-leader] official agent-team switch unavailable: " + messageOf(error, () => "unknown error"))
          })
        }

        const BoundSessionToggle = LocaleBound(SessionOrchestrationToggle, { syncOfficialTeam })
        ctx.slots.inject("conversation.input.left", () => ctx.slots.register({
          name: "conversation.input.left",
          id: "dsh-leader-toggle",
          order: 10,
        }, BoundSessionToggle))

        ctx.slots.inject("plugins.detail.section", () => ctx.slots.register({
          name: "plugins.detail.section",
          id: "dsh-leader",
          order: 40,
        }, BoundPluginSection))
      },
    }
  },
})
