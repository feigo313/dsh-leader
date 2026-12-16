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
    const MIN_REUSE_MINUTES = 1
    const MAX_REUSE_MINUTES = 120
    const MODES = ["off", "audit", "enforce"]

    const m = (zh, en) => ({ zh: zh, en: en })
    const MESSAGES = {
      "mode.off": m("off · 不介入", "off · no gate"),
      "mode.audit": m("audit · 只记录", "audit · record"),
      "mode.enforce": m("enforce · 拦截", "enforce · block"),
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
        "只控制输入栏星芒按钮是否显示，不影响插件启停；点击那个按钮仍是会话级插件开关。",
        "Only controls whether the star toggle in the input bar is shown; it does not affect plugin on/off — clicking that button still toggles the plugin for the session."),
      "ui.toggle": m("显示输入栏开关", "Show input-bar toggle"),

      /* Composer hint — the plugin never writes the official switch, so turning
         the plugin ON while it is off has to be reported to the user instead. */
      "teamHint.title": m("团队协作未开启", "Teamwork is off"),
      "teamHint.body": m(
        "开启官方「启用智能体团队协作」，获得完整权限。",
        "Turn on the official “Enable agent teamwork” switch for full permissions."),
      "teamHintClose": m("关闭提示", "Dismiss"),

      /* Input-bar star toggle — short, plain copy; explanation lives in the overlay. */
      "toggle.onTitle": m("多智能体模式：开 · 点击关闭", "Multi-agent mode: on · click to turn off"),
      "toggle.offTitle": m("主智能体模式 · 点击开启多智能体", "Lead-agent mode · click to turn on multi-agent"),
      "overlay.on.title": m("多智能体模式", "Multi-agent mode"),
      "overlay.on.sub": m("主智能体统筹 · 子智能体并行", "The lead orchestrates · Subagents run in parallel"),
      "overlay.off.title": m("主智能体模式", "Lead-agent mode"),
      "overlay.off.sub": m("仅主智能体运行 · 不派发子智能体", "Only the lead agent runs · no subagents"),
      "overlay.note": m(
        "还需开启官方「智能体团队协作」，才能获得完整权限",
        "Also enable the official “Agent teamwork” switch for full permissions"),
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
      accent: "#2F62F0",
      accentSoft: "rgba(47,98,240,0.08)",
      accentFill: "rgba(47,98,240,0.10)",
      accentWash: "var(--dsw-alias-bg-accent-subtle, rgba(47,98,240,0.12))",
      danger: "var(--dsw-alias-state-error-primary, #C0392B)",
      success: "var(--dsw-alias-state-success-primary, #2EA043)",
    }
    const MONO = "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"

    const S = {
      page: { boxSizing: "border-box", display: "flex", flexDirection: "column", gap: 16, width: "100%", minWidth: 0, flex: "0 0 auto", padding: "0 0 16px", color: C.text, fontSize: 13, lineHeight: 1.55 },
      card: { boxSizing: "border-box", display: "flex", flexDirection: "column", gap: 0, width: "100%", minWidth: 0, flex: "0 0 auto", padding: 16, border: "1px solid " + C.border, borderRadius: 10, background: C.panel },
      headerRule: { height: 1, background: C.border, margin: "12px 0", flex: "0 0 auto" },
      headerBlock: { display: "flex", flexDirection: "column", gap: 0, width: "100%", minWidth: 0, flex: "0 0 auto" },
      cardTitle: { margin: 0, fontSize: 15, fontWeight: 600, lineHeight: 1.4 },
      titleRow: { display: "flex", flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap", minWidth: 0, flex: "0 0 auto" },
      error: { margin: 0, padding: "8px 10px", border: "1px solid " + C.danger, borderRadius: 6, color: C.danger, background: "rgba(192,57,43,0.08)", fontSize: 12, lineHeight: 1.55, whiteSpace: "pre-wrap" },
      tagOn: { display: "inline-flex", alignItems: "center", boxSizing: "border-box", height: 20, padding: "0 8px", borderRadius: 999, border: "1px solid " + C.border, background: C.layer1, color: C.text, fontSize: 12, lineHeight: "18px", whiteSpace: "nowrap" },
      tagOff: { display: "inline-flex", alignItems: "center", boxSizing: "border-box", height: 20, padding: "0 8px", borderRadius: 999, border: "1px solid " + C.border, background: "transparent", color: C.faint, fontSize: 12, lineHeight: "18px", whiteSpace: "nowrap" },
      tagWarn: { display: "inline-flex", alignItems: "center", boxSizing: "border-box", height: 20, padding: "0 8px", borderRadius: 999, border: "1px solid " + C.danger, background: "rgba(192,57,43,0.08)", color: C.danger, fontSize: 12, lineHeight: "18px", whiteSpace: "nowrap" },
      tagInfo: { display: "inline-flex", alignItems: "center", boxSizing: "border-box", height: 20, padding: "0 8px", borderRadius: 999, border: "1px solid " + C.accent, background: C.accentSoft, color: C.accent, fontSize: 12, lineHeight: "18px", whiteSpace: "nowrap" },
      pluginSection: { boxSizing: "border-box", display: "flex", flexDirection: "column", width: "100%", minWidth: 0 },
      cardDesc: { margin: "4px 0 0", fontSize: 12, lineHeight: 1.55, color: C.sub },
      noteSpaced: { margin: "8px 0 0", fontSize: 12, lineHeight: 1.55, color: C.faint },
      cardBody: { display: "flex", flexDirection: "column", width: "100%", minWidth: 0, flex: "0 0 auto" },
      controlRowDivider: { display: "flex", flexDirection: "row", alignItems: "center", gap: 12, boxSizing: "border-box", minHeight: 32, padding: "4px 0", width: "100%", minWidth: 0, flexWrap: "wrap", borderTop: "1px solid " + C.border },
      controlLabel: { flex: "0 0 auto", minWidth: 132, color: C.sub, fontSize: 12.5, whiteSpace: "nowrap" },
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
      inputToggle: { position: "relative", display: "inline-flex", alignItems: "center", justifyContent: "center", boxSizing: "border-box", width: 28, height: 28, padding: 0, border: "none", background: "none", color: C.faint, fontFamily: "inherit", lineHeight: 1, cursor: "pointer" },
      inputToggleOn: { position: "relative", display: "inline-flex", alignItems: "center", justifyContent: "center", boxSizing: "border-box", width: 28, height: 28, padding: 0, border: "none", borderRadius: 7, background: C.accentWash, color: C.accent, fontFamily: "inherit", lineHeight: 1, cursor: "pointer" },
      toggleWrap: { position: "relative", display: "inline-flex", flex: "0 0 auto" },
      teamHint: { position: "absolute", left: "50%", transform: "translateX(-50%)", bottom: "calc(100% + 12px)", zIndex: 20, display: "flex", alignItems: "flex-start", gap: 8, boxSizing: "border-box", width: "max-content", maxWidth: "min(268px, 70vw)", padding: "9px 10px 9px 11px", border: "1px solid " + C.border, borderRadius: 11, background: "var(--dsw-alias-bg-base, #FFFFFF)", boxShadow: "0 10px 26px rgba(0,0,0,0.16)", color: C.text, fontSize: 12, lineHeight: 1.55, textAlign: "left", whiteSpace: "normal" },
      teamHintCaret: { position: "absolute", left: "50%", bottom: -5, width: 9, height: 9, marginLeft: -4.5, boxSizing: "border-box", background: "var(--dsw-alias-bg-base, #FFFFFF)", borderRight: "1px solid " + C.border, borderBottom: "1px solid " + C.border, transform: "rotate(45deg)", pointerEvents: "none" },
      teamHintText: { display: "flex", flexDirection: "column", gap: 2, width: "100%", minWidth: 0 },
      teamHintTitleRow: { display: "flex", alignItems: "center", gap: 6, minWidth: 0 },
      teamHintMark: { width: 6, height: 6, borderRadius: "50%", background: "var(--dsw-alias-state-warn-primary, #E08A2D)", flex: "0 0 auto" },
      teamHintTitle: { fontSize: 12, fontWeight: 600, lineHeight: 1.4, color: "var(--dsw-alias-state-warn-label, var(--dsw-alias-state-warn-primary, #B45309))" },
      teamHintBody: { paddingLeft: 12, fontSize: 12, lineHeight: 1.55, color: C.sub, whiteSpace: "pre-line" },
      teamHintClose: { flex: "0 0 auto", marginLeft: "auto", width: 18, height: 18, padding: 0, border: "none", borderRadius: 5, background: "transparent", color: C.sub, fontFamily: "inherit", fontSize: 14, lineHeight: "18px", cursor: "pointer" },
      teamDot: { position: "absolute", top: 1, right: 1, width: 7, height: 7, borderRadius: "50%", background: "var(--dsw-alias-state-warn-primary, #E08A2D)", boxShadow: "0 0 0 1.5px var(--dsw-alias-bg-base, #FFFFFF)", pointerEvents: "none" },
      secondary: { display: "inline-flex", alignItems: "center", justifyContent: "center", boxSizing: "border-box", height: 24, padding: "0 10px", flex: "0 0 auto", border: "1px solid " + C.border, borderRadius: 6, background: "transparent", color: C.text, fontFamily: "inherit", fontSize: 12, lineHeight: "20px", cursor: "pointer", whiteSpace: "nowrap" },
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

    const modeTone = (mode) => (mode === "enforce" ? "warn" : mode === "audit" ? "info" : "off")

    /* Composer toggle: session-scoped slots receive sessionId as a standard
       prop from ui-session. State comes from /session; a failed read hides the
       button and a failed write rolls the optimistic state back, so composer
       input never breaks because this switch broke. */
    /* ===== Input-bar star toggle: overlay burst + two trigger sounds =====
       Self-contained on purpose: every painted attribute is inline on the
       element, the overlay carries its own <style> and is removed with it, and
       all DOM/Audio calls are guarded so a missing API can never break the
       toggle. Sound always plays with the overlay (no extra setting). */
    const OVERLAY_CSS = `
.dlb{position:fixed;inset:0;z-index:60;pointer-events:none;display:flex;flex-direction:column;align-items:center;justify-content:center;overflow:hidden;font-family:"Segoe UI",system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;animation:dlbRoot var(--dlb-dur,2.2s) ease both}
@keyframes dlbRoot{0%{opacity:0}8%{opacity:1}80%{opacity:1}100%{opacity:0}}
.dlb-veil{position:absolute;inset:0;background:radial-gradient(ellipse at 50% 44%,rgba(42,29,11,.80) 0%,rgba(19,13,6,.90) 52%,rgba(9,6,3,.96) 100%)}
.dlb-glow{position:absolute;width:820px;height:820px;border-radius:50%;background:radial-gradient(circle,rgba(255,196,84,.36) 0%,rgba(255,170,40,.13) 34%,transparent 66%);animation:dlbGlow 1.8s ease-out both}
@keyframes dlbGlow{0%{opacity:0;transform:scale(.3)}25%{opacity:1}100%{opacity:.65;transform:scale(1.08)}}
.dlb-rings{position:absolute;inset:0;display:grid;place-items:center;transform:translateY(-52px)}
.dlb-ring{grid-area:1/1;width:210px;height:210px;border-radius:50%;border:2px solid rgba(255,211,106,.62);animation:dlbRing 1.15s cubic-bezier(.16,.9,.3,1) both}
.dlb-ring:nth-child(2){animation-delay:.12s;border-color:rgba(255,211,106,.42)}
.dlb-ring:nth-child(3){animation-delay:.24s;border-color:rgba(255,211,106,.26)}
@keyframes dlbRing{0%{opacity:.85;transform:scale(.12)}100%{opacity:0;transform:scale(4.2)}}
.dlb-sparks{position:absolute;inset:0;display:grid;place-items:center;transform:translateY(-52px);pointer-events:none}
.dlb-sp{grid-area:1/1;width:2.5px;height:26px;border-radius:2px;background:linear-gradient(180deg,rgba(255,236,170,.98),rgba(255,180,40,0));rotate:var(--a);transform-origin:50% 50%;animation:dlbSpark .95s ease-out both;animation-delay:calc(var(--i) * 14ms)}
@keyframes dlbSpark{0%{opacity:0;transform:translateY(-30px) scaleY(.3)}18%{opacity:1}100%{opacity:0;transform:translateY(-240px) scaleY(1.15)}}
.dlb-stage{position:relative;display:flex;flex-direction:column;align-items:center}
.dlb-svg{width:230px;height:230px;display:block;margin-bottom:-8px;overflow:visible}
.dlb-main{transform-box:fill-box;transform-origin:center;animation:dlbMain .72s cubic-bezier(.16,1.5,.3,1) both,dlbTwinkle .8s ease-in-out .72s 1}
@keyframes dlbMain{0%{opacity:0;transform:scale(.12) rotate(-110deg)}55%{opacity:1;transform:scale(1.12) rotate(8deg)}75%{transform:scale(.96) rotate(-3deg)}100%{transform:scale(1) rotate(0)}}
@keyframes dlbTwinkle{0%,100%{opacity:1}50%{opacity:.82}}
.dlb-wl{transform-box:fill-box;transform-origin:center;opacity:0;animation:dlbWingL .68s cubic-bezier(.3,1.5,.5,1) .16s both}
.dlb-wr{transform-box:fill-box;transform-origin:center;opacity:0;animation:dlbWingR .68s cubic-bezier(.3,1.5,.5,1) .22s both}
@keyframes dlbWingL{0%{opacity:0;transform:translate(36px,-28px) scale(.12) rotate(-90deg)}55%{opacity:1}100%{opacity:1;transform:translate(0,0) scale(1) rotate(0)}}
@keyframes dlbWingR{0%{opacity:0;transform:translate(-36px,-28px) scale(.12) rotate(90deg)}55%{opacity:1}100%{opacity:1;transform:translate(0,0) scale(1) rotate(0)}}
.dlb-title{font-size:clamp(34px,5vw,54px);font-weight:800;letter-spacing:.14em;padding-left:.14em;background:linear-gradient(180deg,#fff8e2 0%,#ffd978 52%,#e2a334 100%);-webkit-background-clip:text;background-clip:text;-webkit-text-fill-color:transparent;color:#ffe9b0;text-align:center;white-space:nowrap;filter:drop-shadow(0 0 24px rgba(255,190,70,.48));animation:dlbTitle .56s cubic-bezier(.16,1.4,.3,1) .34s both}
.dlb-title.en{letter-spacing:.06em;padding-left:.06em;font-size:clamp(32px,4.4vw,50px)}
@keyframes dlbTitle{0%{opacity:0;transform:scale(1.55) translateY(14px);filter:blur(10px) drop-shadow(0 0 24px rgba(255,190,70,.48))}55%{opacity:1;transform:scale(.96) translateY(0);filter:blur(0) drop-shadow(0 0 24px rgba(255,190,70,.48))}78%{transform:scale(1.025)}100%{opacity:1;transform:scale(1);filter:blur(0) drop-shadow(0 0 24px rgba(255,190,70,.48))}}
.dlb-sub{margin-top:6px;font-size:14px;letter-spacing:.16em;color:#e6cfa2;white-space:nowrap;text-align:center;animation:dlbSub .5s ease .6s both}
.dlb-note{margin-top:12px;padding:5px 14px;border:1px solid rgba(255,138,61,.55);border-radius:999px;background:rgba(255,138,61,.13);font-size:12.5px;letter-spacing:.03em;color:#ffbe8c;text-align:center;animation:dlbSub .5s ease .8s both}
@keyframes dlbSub{0%{opacity:0;transform:translateY(10px)}100%{opacity:1;transform:translateY(0)}}
@media (prefers-reduced-motion:reduce){
  .dlb{animation:dlbRootR 1.1s ease both}
  @keyframes dlbRootR{0%{opacity:0}15%{opacity:1}80%{opacity:1}100%{opacity:0}}
  .dlb-main,.dlb-wl,.dlb-wr,.dlb-ring,.dlb-sp,.dlb-title,.dlb-sub,.dlb-note,.dlb-glow{animation:none!important}
  .dlb-ring,.dlb-sp{display:none}
  .dlb-wl,.dlb-wr{opacity:1;transform:none}
  .dlb-title,.dlb-sub,.dlb-note{opacity:1}
}
.dlo{position:fixed;inset:0;z-index:60;pointer-events:none;display:flex;flex-direction:column;align-items:center;justify-content:center;overflow:hidden;font-family:"Segoe UI",system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;animation:dloRoot 1.5s ease both}
@keyframes dloRoot{0%{opacity:0}10%{opacity:1}75%{opacity:1}100%{opacity:0}}
.dlo-veil{position:absolute;inset:0;background:radial-gradient(ellipse at 50% 44%,rgba(16,22,36,.64) 0%,rgba(7,10,17,.84) 55%,rgba(4,5,9,.92) 100%)}
.dlo-ring{position:absolute;left:50%;top:46%;width:220px;height:220px;margin:-110px 0 0 -110px;border:2px solid rgba(214,226,248,.55);border-radius:50%;animation:dloRing 1.1s cubic-bezier(.3,.7,.3,1) both}
@keyframes dloRing{0%{opacity:.8;transform:scale(2.2)}100%{opacity:0;transform:scale(.08)}}
.dlo-stage{position:relative;display:flex;flex-direction:column;align-items:center}
.dlo-svg{width:170px;height:170px;display:block;margin-bottom:-2px;overflow:visible}
.dlo-main{transform-box:fill-box;transform-origin:center;animation:dloStar 1.3s cubic-bezier(.4,0,.2,1) both}
@keyframes dloStar{0%{opacity:0;transform:scale(1.25) rotate(40deg)}18%{opacity:1}70%{opacity:1;transform:scale(.62) rotate(-10deg)}100%{opacity:0;transform:scale(.12) rotate(-40deg)}}
.dlo-title{font-size:clamp(30px,4.2vw,46px);font-weight:800;letter-spacing:.14em;padding-left:.14em;color:#e9eef9;text-align:center;white-space:nowrap;filter:drop-shadow(0 0 18px rgba(206,220,248,.3));animation:dloText 1.15s ease both}
.dlo-title.en{letter-spacing:.06em;padding-left:.06em;font-size:clamp(28px,3.8vw,42px)}
@keyframes dloText{0%{opacity:0;transform:translateY(10px)}22%{opacity:1;transform:translateY(0)}68%{opacity:1}100%{opacity:0}}
.dlo-sub{margin-top:6px;font-size:14px;letter-spacing:.14em;color:#aeb9cf;text-align:center;animation:dloText 1.15s ease .08s both}
@media (prefers-reduced-motion:reduce){
  .dlo{animation:dloRootR 1.2s ease both}
  @keyframes dloRootR{0%{opacity:0}15%{opacity:1}80%{opacity:1}100%{opacity:0}}
  .dlo-main,.dlo-ring,.dlo-title,.dlo-sub{animation:none!important}
  .dlo-ring{display:none}
  .dlo-main,.dlo-title,.dlo-sub{opacity:1}
}`

    let overlayRoot = null
    let overlayStyle = null
    let overlayTimer = 0
    let audioCtx = null

    function prefersReducedMotion() {
      try {
        return !!(window && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches)
      } catch { return false }
    }

    function stopLeaderOverlay() {
      if (overlayTimer) { try { clearTimeout(overlayTimer) } catch {} overlayTimer = 0 }
      try { if (overlayRoot && overlayRoot.parentNode) overlayRoot.parentNode.removeChild(overlayRoot) } catch {}
      try { if (overlayStyle && overlayStyle.parentNode) overlayStyle.parentNode.removeChild(overlayStyle) } catch {}
      overlayRoot = null
      overlayStyle = null
    }

    function playLeaderOverlay(kind, copy) {
      try {
        if (typeof document === "undefined" || !document || !document.body || typeof document.body.appendChild !== "function" || typeof document.createElement !== "function") return
        stopLeaderOverlay()
        const reduced = prefersReducedMotion()
        overlayStyle = document.createElement("style")
        overlayStyle.setAttribute("data-dsh-leader-burst", kind)
        overlayStyle.textContent = OVERLAY_CSS
        if (document.head && typeof document.head.appendChild === "function") document.head.appendChild(overlayStyle)
        overlayRoot = document.createElement("div")
        overlayRoot.className = kind === "on" ? "dlb" : "dlo"
        overlayRoot.setAttribute("role", "presentation")
        overlayRoot.setAttribute("aria-hidden", "true")
        overlayRoot.setAttribute("data-dsh-leader-burst-root", kind)
        if (kind === "on") {
          if (reduced && overlayRoot.style && typeof overlayRoot.style.setProperty === "function") overlayRoot.style.setProperty("--dlb-dur", "1.1s")
          let sparks = ""
          for (let i = 0; i < 16; i++) sparks += '<i class="dlb-sp" style="--a:' + (i * 22.5) + 'deg;--i:' + i + '"></i>'
          overlayRoot.innerHTML =
            '<div class="dlb-veil"></div>' +
            '<div class="dlb-glow"></div>' +
            '<div class="dlb-rings"><span class="dlb-ring"></span><span class="dlb-ring"></span><span class="dlb-ring"></span></div>' +
            '<div class="dlb-sparks">' + sparks + '</div>' +
            '<div class="dlb-stage">' +
              '<svg class="dlb-svg" viewBox="0 0 120 120" aria-hidden="true" focusable="false">' +
                '<defs><linearGradient id="dlbGrad" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff6d8"/><stop offset=".55" stop-color="#ffd36a"/><stop offset="1" stop-color="#c98a1b"/></linearGradient></defs>' +
                '<g class="dlb-main"><path d="M60 8 Q67.5 48.6 100 58 Q67.5 67.4 60 108 Q52.5 67.4 20 58 Q52.5 48.6 60 8 Z" fill="url(#dlbGrad)"/></g>' +
                '<g transform="translate(24 86)"><g class="dlb-wl"><path d="M0 -17 Q2.4 -3.2 13.5 0 Q2.4 3.2 0 17 Q-2.4 3.2 -13.5 0 Q-2.4 -3.2 0 -17 Z" fill="#f2c869"/></g></g>' +
                '<g transform="translate(96 86)"><g class="dlb-wr"><path d="M0 -17 Q2.4 -3.2 13.5 0 Q2.4 3.2 0 17 Q-2.4 3.2 -13.5 0 Q-2.4 -3.2 0 -17 Z" fill="#f2c869"/></g></g>' +
              '</svg>' +
              '<div class="dlb-title' + (/[\u4e00-\u9fff]/.test(String(copy.title || "")) ? "" : " en") + '">' + copy.title + '</div>' +
              '<div class="dlb-sub">' + copy.sub + '</div>' +
              (copy.note ? '<div class="dlb-note">' + copy.note + '</div>' : '') +
            '</div>'
          document.body.appendChild(overlayRoot)
          overlayTimer = setTimeout(stopLeaderOverlay, reduced ? 1150 : 2250)
        } else {
          overlayRoot.innerHTML =
            '<div class="dlo-veil"></div><span class="dlo-ring"></span>' +
            '<div class="dlo-stage">' +
              '<svg class="dlo-svg" viewBox="0 0 120 120" aria-hidden="true" focusable="false">' +
                '<defs><linearGradient id="dloGrad" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset=".6" stop-color="#dbe6ff"/><stop offset="1" stop-color="#9fb3d9"/></linearGradient></defs>' +
                '<g class="dlo-main"><path d="M60 8 Q67.5 48.6 100 58 Q67.5 67.4 60 108 Q52.5 67.4 20 58 Q52.5 48.6 60 8 Z" fill="url(#dloGrad)"/></g>' +
              '</svg>' +
              '<div class="dlo-title' + (/[\u4e00-\u9fff]/.test(String(copy.title || "")) ? "" : " en") + '">' + copy.title + '</div>' +
              '<div class="dlo-sub">' + copy.sub + '</div>' +
            '</div>'
          document.body.appendChild(overlayRoot)
          overlayTimer = setTimeout(stopLeaderOverlay, reduced ? 1250 : 1550)
        }
      } catch { stopLeaderOverlay() }
    }

    /* ---- sound: ON = crown chime (gamelan metalophone × celesta), OFF = single singing-bowl strike ---- */
    function primeAudio() {
      try {
        const AC = window && (window.AudioContext || window.webkitAudioContext)
        if (!AC) return
        if (!audioCtx) audioCtx = new AC()
        if (audioCtx.state === "suspended" && typeof audioCtx.resume === "function") {
          try { const pending = audioCtx.resume(); if (pending && typeof pending.catch === "function") pending.catch(() => {}) } catch {}
        }
      } catch { audioCtx = null }
    }
    function makeNoise(ctx, seconds) {
      const len = Math.floor(ctx.sampleRate * seconds)
      const buf = ctx.createBuffer(1, len, ctx.sampleRate)
      const data = buf.getChannelData(0)
      for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * 0.6
      return buf
    }
    function makeReverb(ctx, seconds) {
      try {
        const len = Math.floor(ctx.sampleRate * seconds)
        const buf = ctx.createBuffer(2, len, ctx.sampleRate)
        for (let ch = 0; ch < 2; ch++) {
          const data = buf.getChannelData(ch)
          for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2.6)
        }
        const conv = ctx.createConvolver()
        conv.buffer = buf
        return conv
      } catch { return null }
    }
    function mallet(ctx, bus, t0, peak) {
      try {
        const src = ctx.createBufferSource(); src.buffer = makeNoise(ctx, 0.16)
        const flt = ctx.createBiquadFilter(); flt.type = "lowpass"
        flt.frequency.setValueAtTime(660, t0); flt.frequency.exponentialRampToValueAtTime(180, t0 + 0.14)
        const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t0)
        g.gain.exponentialRampToValueAtTime(peak, t0 + 0.012); g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.16)
        src.connect(flt); flt.connect(g); g.connect(bus); src.start(t0); src.stop(t0 + 0.2)
      } catch {}
    }
    function airSweep(ctx, bus, t0, dur, peak, fFrom, fTo) {
      try {
        const src = ctx.createBufferSource(); src.buffer = makeNoise(ctx, dur + 0.1)
        const flt = ctx.createBiquadFilter(); flt.type = "bandpass"; flt.Q.value = 0.8
        flt.frequency.setValueAtTime(fFrom, t0); flt.frequency.exponentialRampToValueAtTime(fTo, t0 + dur)
        const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t0)
        g.gain.exponentialRampToValueAtTime(peak, t0 + dur * 0.35); g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur)
        src.connect(flt); flt.connect(g); g.connect(bus); src.start(t0); src.stop(t0 + dur + 0.05)
      } catch {}
    }
    function crownChime(ctx, bus, root, t0, peak, decay, bright, centsFrom) {
      const partials = [
        [1.0, 1.0, 1.0, 1.4, 0.7], [0.5, 0.16, 1.02, 1.1, 0.5], [2.0, 0.36, 0.7, 2.1, 0.6],
        [2.76, 0.14, 0.46, 3.1, 0.5], [3.0, 0.18, 0.52, 2.6, 0.55], [4.0, 0.11, 0.4, 3.0, 0.48],
        [5.4, 0.075, 0.32, 3.8, 0.44], [6.0, 0.04, 0.24, 4.2, 0.4], [8.0, 0.026, 0.19, 4.8, 0.35],
      ]
      const bf = Math.min(1.5, 0.45 + (bright || 0.8) * 0.7)
      for (let i = 0; i < partials.length; i++) {
        const ratio = partials[i][0]
        const amp = peak * partials[i][1] * (i === 0 ? 1 : bf)
        const d = decay * partials[i][2]
        const atk = i === 0 ? 0.006 : Math.max(0.004, 0.006 / (1 + i * 0.25))
        for (let q = 0; q < 2; q++) {
          const o = ctx.createOscillator(), g = ctx.createGain()
          o.type = "sine"
          const f = root * ratio + (q === 1 ? partials[i][3] : 0)
          if (centsFrom) {
            o.frequency.setValueAtTime(f * Math.pow(2, centsFrom / 1200), t0)
            o.frequency.exponentialRampToValueAtTime(f, t0 + 0.12)
          } else o.frequency.value = f
          const a2 = (q === 1 ? partials[i][4] : 1) * amp
          g.gain.setValueAtTime(0.0001, t0)
          g.gain.exponentialRampToValueAtTime(Math.max(a2, 0.0002), t0 + atk)
          g.gain.exponentialRampToValueAtTime(0.0001, t0 + atk + d)
          o.connect(g); g.connect(bus); o.start(t0); o.stop(t0 + atk + d + 0.05)
        }
      }
    }
    function bowlStrike(ctx, bus, root, t0, peak, decay, bright, centsFrom) {
      const partials = [
        [0.5, 0.46, 1.05, 1.1, 0.55], [1.0, 1.0, 1.0, 1.7, 0.72], [2.74, 0.34, 0.72, 2.4, 0.6],
        [5.2, 0.17, 0.48, 2.9, 0.5], [8.3, 0.07, 0.3, 3.3, 0.42], [12.4, 0.03, 0.2, 3.8, 0.4],
      ]
      const bf = Math.min(1.5, 0.5 + (bright || 0.8) * 0.65)
      for (let i = 0; i < partials.length; i++) {
        const ratio = partials[i][0]
        const amp = peak * partials[i][1] * (i === 0 ? 0.9 : bf)
        const d = decay * partials[i][2]
        const atk = i === 0 ? 0.026 : Math.max(0.008, 0.02 / (1 + i * 0.35))
        for (let q = 0; q < 2; q++) {
          const o = ctx.createOscillator(), g = ctx.createGain()
          o.type = "sine"
          const f = root * ratio + (q === 1 ? partials[i][3] : 0)
          if (centsFrom) {
            o.frequency.setValueAtTime(f * Math.pow(2, centsFrom / 1200), t0)
            o.frequency.exponentialRampToValueAtTime(f, t0 + 0.15)
          } else o.frequency.value = f
          const a2 = (q === 1 ? partials[i][4] : 1) * amp
          g.gain.setValueAtTime(0.0001, t0)
          g.gain.exponentialRampToValueAtTime(Math.max(a2, 0.0002), t0 + atk)
          g.gain.exponentialRampToValueAtTime(0.0001, t0 + atk + d)
          o.connect(g); g.connect(bus); o.start(t0); o.stop(t0 + atk + d + 0.05)
        }
      }
    }
    function playToggleSound(kind) {
      if (!audioCtx) primeAudio()
      const ctx = audioCtx
      if (!ctx) return
      if (ctx.state === "suspended" && typeof ctx.resume === "function") { try { const pending = ctx.resume(); if (pending && typeof pending.catch === "function") pending.catch(() => {}) } catch {} }
      try {
        const t0 = ctx.currentTime + 0.02
        const master = ctx.createGain(); master.gain.value = 0.95
        master.gain.setValueAtTime(0.95, t0 + (kind === "on" ? 0.82 : 0.70))
        master.gain.exponentialRampToValueAtTime(0.0001, t0 + (kind === "on" ? 0.97 : 0.88))
        const lp = ctx.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = kind === "on" ? 5200 : 3000; lp.Q.value = 0.45
        master.connect(lp)
        const dry = ctx.createGain(); dry.gain.value = 0.84; lp.connect(dry); dry.connect(ctx.destination)
        try {
          const rev = makeReverb(ctx, kind === "on" ? 0.72 : 0.52)
          if (rev) { const wet = ctx.createGain(); wet.gain.value = 0.44; lp.connect(rev); rev.connect(wet); wet.connect(ctx.destination) }
        } catch {}
        const bells = ctx.createGain(); bells.gain.value = 1; bells.connect(master)
        if (kind === "on") {
          airSweep(ctx, bells, t0, 0.05, 0.026, 3200, 1200)
          crownChime(ctx, bells, 659.25, t0, 0.24, 0.7, 1.08, -16)
        } else {
          mallet(ctx, bells, t0, 0.028)
          bowlStrike(ctx, bells, 220.0, t0, 0.26, 0.68, 0.72, 18)
        }
      } catch {}
    }

    /* ---- star icon: ON = 将星 with two wing stars, OFF = one star; all inline ---- */
    const MAIN_STAR_D = "M12 2.6 Q13.05 8.95 19.4 12 Q13.05 15.05 12 21.4 Q10.95 15.05 4.6 12 Q10.95 8.95 12 2.6 Z"
    const MINI_STAR_D = "M0 -4.8 Q.7 -.9 3.9 0 Q.7 .9 0 4.8 Q-.7 .9 -3.9 0 Q-.7 -.9 0 -4.8 Z"
    function starWingStyle(enabled, dx, dy, rot, onDelay, offDelay) {
      return {
        opacity: enabled ? 1 : 0,
        transform: enabled ? "translate(0px, 0px) scale(1) rotate(0deg)" : "translate(" + dx + "px, " + dy + "px) scale(.12) rotate(" + rot + "deg)",
        transition: "opacity .18s ease, transform .55s cubic-bezier(.3,1.55,.5,1)",
        transitionDelay: enabled ? onDelay : offDelay,
        transformBox: "fill-box",
        transformOrigin: "center",
      }
    }
    function starToggleIcon(enabled) {
      return h("svg", { viewBox: "0 0 24 24", width: 18, height: 18, "aria-hidden": "true", focusable: "false", "data-dsh-leader-toggle-icon": "stars", style: { display: "block", overflow: "visible" } },
        h("g", { transform: "translate(5.1 16.9)" },
          h("g", { style: starWingStyle(enabled, 6.9, -8.3, -70, "80ms", "150ms") }, h("path", { d: MINI_STAR_D, fill: "currentColor", opacity: 1 }))),
        h("g", { transform: "translate(18.9 16.9)" },
          h("g", { style: starWingStyle(enabled, -6.9, -8.3, 70, "150ms", "100ms") }, h("path", { d: MINI_STAR_D, fill: "currentColor", opacity: 1 }))),
        h("g", { style: { transform: enabled ? "translateY(-3.4px) scale(.66)" : "none", transition: "transform .5s cubic-bezier(.34,1.55,.5,1)", transformBox: "view-box", transformOrigin: "12px 12px" } },
          h("path", { d: MAIN_STAR_D, fill: "currentColor", opacity: 1 })))
    }

    function SessionOrchestrationToggle(props) {
      const t = props.t
      const sessionId = props.sessionId
      const validSession = typeof sessionId === "string" && sessionId.trim().length > 0
      const [enabled, setEnabled] = useState(null)
      const [readFailed, setReadFailed] = useState(false)
      const [showToggle, setShowToggle] = useState(true)
      const [teamHint, setTeamHint] = useState(false)
      /* The official teamwork switch is read-only for this plugin. When it is
         off, the star carries a persistent amber dot so the state survives a
         dismissed hint. */
      const [teamMode, setTeamMode] = useState(null)
      /* 显式关闭后的 self 模式：不再出现在可见文案里，data-dsh-leader-self-mode 属性照旧保留。 */
      const [selfMode, setSelfMode] = useState(false)
      const seq = useRef(0)
      const tRef = useRef(t)
      tRef.current = t

      /* Leaving the composer clears any overlay / timer this toggle started. */
      useEffect(() => () => { stopLeaderOverlay() }, [])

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
            setSelfMode(body.selfMode === true)
            setTeamMode(body.teamMode === true ? true : body.teamMode === false ? false : null)
          } catch (error) {
            if (live && own === seq.current) setReadFailed(true)
          }
        })()
        return () => { live = false }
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

      /* The official teamwork switch is host state this plugin never writes.
         Re-read it when the tab regains visibility and on a slow timer while
         the plugin is on, so the amber dot (and the hint) clears as soon as
         the user enables the official switch. */
      useEffect(() => {
        if (!validSession || enabled !== true) return undefined
        let live = true
        const syncTeamMode = async () => {
          try {
            const body = await requestJson("/session?sessionId=" + encodeURIComponent(sessionId), undefined, tRef.current)
            if (!live) return
            const next = body.teamMode === true ? true : body.teamMode === false ? false : null
            setTeamMode(next)
            if (next === true) setTeamHint(false)
          } catch (error) {
            /* Advisory state only: a failed read keeps the last known value. */
          }
        }
        const onVisible = () => {
          if (typeof document !== "undefined" && document.visibilityState === "hidden") return
          syncTeamMode()
        }
        const win = typeof window !== "undefined" && typeof window.addEventListener === "function" ? window : null
        if (win) win.addEventListener("focus", onVisible)
        if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
          document.addEventListener("visibilitychange", onVisible)
          /* Clicking the official switch moves focus to it; sync right away
             instead of waiting for the fallback timer. */
          document.addEventListener("focusin", onVisible)
        }
        const timer = setInterval(syncTeamMode, 5000)
        if (timer && typeof timer.unref === "function") timer.unref()
        return () => {
          live = false
          if (win) win.removeEventListener("focus", onVisible)
          if (typeof document !== "undefined" && typeof document.removeEventListener === "function") {
            document.removeEventListener("visibilitychange", onVisible)
            document.removeEventListener("focusin", onVisible)
          }
          clearInterval(timer)
        }
      }, [validSession, enabled, sessionId])

      if (!validSession || readFailed || enabled === null || showToggle !== true) return null

      const toggle = async () => {
        const next = !enabled
        const own = ++seq.current
        setEnabled(next)
        primeAudio()
        try {
          const body = await requestJson("/session", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ sessionId: sessionId, enabled: next }),
          }, t)
          if (own !== seq.current) return
          if (typeof body.enabled === "boolean") setEnabled(body.enabled)
          setSelfMode(body.selfMode === true)
          setTeamMode(body.teamMode === true ? true : body.teamMode === false ? false : null)
          /* The official switch is never written by this plugin. If the server
             reports it off after an OFF -> ON click, show the one actionable
             hint (and clear it when the user switches back off). */
          if (next === true && body.teamMode === false) setTeamHint(true)
          if (next === true && body.teamMode === true) setTeamHint(false)
          if (next === false) setTeamHint(false)
          /* Overlay + trigger sound only after the server confirmed the switch. */
          if (next === true && body.enabled === true) {
            playLeaderOverlay("on", {
              title: t("overlay.on.title"),
              sub: t("overlay.on.sub"),
              note: body.teamMode === false ? t("overlay.note") : "",
            })
            playToggleSound("on")
          } else if (next === false && body.enabled === false) {
            playLeaderOverlay("off", {
              title: t("overlay.off.title"),
              sub: t("overlay.off.sub"),
            })
            playToggleSound("off")
          }
        } catch (error) {
          if (own === seq.current) setEnabled(!next)
        }
      }

      const title = enabled ? t("toggle.onTitle") : t("toggle.offTitle")
      const hint = teamHint === true
        ? h("div", {
            style: S.teamHint,
            role: "status",
            "aria-live": "polite",
            "data-dsh-leader-team-hint": "1",
          },
          h("span", { style: S.teamHintCaret, "aria-hidden": "true", "data-dsh-leader-team-hint-caret": "1" }),
          h("div", { style: S.teamHintText },
            h("div", { style: S.teamHintTitleRow },
              h("span", { style: S.teamHintMark, "aria-hidden": "true" }),
              h("span", { style: S.teamHintTitle }, t("teamHint.title")),
              h("button", {
                type: "button",
                "data-dsh-leader-team-hint-close": "1",
                title: t("teamHintClose"),
                "aria-label": t("teamHintClose"),
                style: S.teamHintClose,
                onClick: () => { setTeamHint(false) },
              }, "\u00d7")),
            h("span", { style: S.teamHintBody }, t("teamHint.body"))))
        : null
      return h("div", { style: S.toggleWrap, "data-dsh-leader-toggle-wrap": "1" },
        hint,
        h("button", {
          type: "button",
          "data-dsh-leader-input": "orchestration",
          "data-dsh-leader-toggle-state": enabled ? "on" : "off",
          "data-dsh-leader-self-mode": selfMode ? "on" : "off",
          title: title,
          "aria-label": title,
          "aria-pressed": enabled ? "true" : "false",
          style: enabled ? S.inputToggleOn : S.inputToggle,
          onClick: () => { toggle() },
        },
        starToggleIcon(enabled),
        enabled === true && teamMode === false
          ? h("span", { style: S.teamDot, "data-dsh-leader-team-dot": "1", "aria-hidden": "true" })
          : null))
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
       focus-visible states. Every selector is prefixed with
       [data-dsh-leader-settings]; no :root and no global element selectors.
       Selected states are React-driven inline. */
    const STYLE_ID = "dsh-leader-styles"
    const STYLE_CSS = [
      '[data-dsh-leader-settings] [data-dsh-leader-ctl]:hover:not(:disabled):not([aria-disabled="true"]) { background: var(--dsw-alias-bg-layer-3, rgba(127,127,127,0.16)); }',
      '[data-dsh-leader-settings] [data-dsh-leader-ctl]:focus-visible { outline: 2px solid ' + C.accent + '; outline-offset: 1px; }',
      '[data-dsh-leader-settings] [data-dsh-leader-seg] label:focus-within { outline: 2px solid ' + C.accent + '; outline-offset: 1px; }',
      '[data-dsh-leader-settings] [data-dsh-leader-archive="switch"]:focus-within [data-dsh-leader-switch-track="track"] { outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary)); outline-offset: 2px; }',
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
      /* No official-service dependency: this client never reads or writes the
         host's agent-team switch. The server reports its state as a read-only
         teamMode field on /session for the one-off hint. */
      inject: ["slots", "locale", "pluginNavigation", "layout"],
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

        const BoundSessionToggle = LocaleBound(SessionOrchestrationToggle, {})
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
