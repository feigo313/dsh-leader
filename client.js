/**
 * dsh-leader — Client half.
 *
 * One surface: the plugin detail section (plugins.detail.section). It holds
 * the read-only status card with its single manual refresh, then the agent
 * count slider, Subagent Model, Governance Strength and Archive.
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

    /* The five gate keys behind the single Governance Strength knob. */
    const GATE_KEYS = ["routeGate", "routeModelCheck", "selfExecCheck", "selfExecReadRun", "dispatchCapMode"]
    const TIER_ORDER = ["loose", "standard", "strict"]
    /* Loose / Strict write the five keys in one PATCH; Standard deletes the
       five overrides (POST /config/reset) so the factory defaults apply again. */
    const TIER_VALUES = {
      loose: {
        routeGate: "audit",
        routeModelCheck: "audit",
        selfExecCheck: "audit",
        selfExecReadRun: "audit",
        dispatchCapMode: "audit",
      },
      standard: {
        routeGate: "audit",
        routeModelCheck: "audit",
        selfExecCheck: "enforce",
        selfExecReadRun: "enforce",
        dispatchCapMode: "enforce",
      },
      strict: {
        routeGate: "enforce",
        routeModelCheck: "enforce",
        selfExecCheck: "enforce",
        selfExecReadRun: "enforce",
        dispatchCapMode: "enforce",
      },
    }
    const GATE_LABELS = {
      routeGate: "gate.routeGate",
      routeModelCheck: "gate.routeModelCheck",
      selfExecCheck: "gate.selfExecCheck",
      selfExecReadRun: "gate.selfExecReadRun",
      dispatchCapMode: "gate.dispatchCapMode",
    }
    const DEFAULT_REUSE_MINUTES = 15
    /* Native range cannot express "unlimited": 1..32 ticks plus an explicit
       "not set" option (null, selected by default). 32 is a scale, not a cap. */
    const CONCURRENCY_SLIDER_MAX = 32
    const MIN_REUSE_MINUTES = 1
    const MAX_REUSE_MINUTES = 120
    const MODES = ["off", "audit", "enforce"]

    const m = (zh, en) => ({ zh: zh, en: en })
    const MESSAGES = {
      "nav.label": m("Leader 合同", "Leader Contract"),
      "page.desc": m(
        "只读状态：本插件这一轮接管了什么、各道门禁在哪一档，数据来自 GET /state。下方四张卡通过本地 API 写入。",
        "Read-only status: what this plugin takes over this turn and where each gate sits, from GET /state. The four cards below write through the local API."),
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
      "action.refresh": m("刷新", "Refresh"),
      "action.refreshing": m("刷新中", "Refreshing"),

      /* Card 2 — Agent count slider (above Subagent Model). */
      "model.title": m("子代理模型", "Subagent Model"),
      "model.tag": m("默认继承", "Inherited by default"),
      "model.tip.lead": m(
        "并行子代理提速的同时，token／额度也在同样快地消耗。划算的配法：",
        "Parallel subagents finish faster — and burn tokens and credits just as fast. The split that pays: "),
      "model.tip.leader": m("贵模型留给规划与验收的 Leader", "expensive model for the leader"),
      "model.tip.mid": m("，", " who plans and verifies, "),
      "model.tip.sub": m("便宜模型给干活的子代理", "cheap model for the subagents"),
      "model.tip.tail": m("，下方两行即可配置。", " who type. Set both below."),
      "model.field.model": m("默认模型", "Default model"),
      "model.field.effort": m("思考等级", "Reasoning effort"),
      "model.inheritLeader": m("继承主模型", "Inherit leader"),
      "model.inheritEffort": m("继承主模型等级", "Inherit leader effort"),
      "model.followLeader": m("跟随主模型当前等级", "Follow the leader's current effort level"),
      "model.storedUnverified": m("已存值（随主模型生效）", "stored (applies to the leader's model)"),
      "model.storedNote": m(
        "已存等级 “%s” 不在所选模型的声明内：按实显示，不会自动清掉。",
        "Stored effort “%s” is not declared by the selected model: it is shown as-is and never cleared silently."),
      "models.none": m(
        "宿主没有可用子代理模型：请到官方设置「允许 Agent 为子智能体选择模型」里添加。",
        "No subagent models are available: add them in the official setting “Allow the agent to choose models for subagents”."),
      "models.other": m("其它", "Other"),
      "model.sourceHost": m("来源：DSH 官方允许列表（GET /models）", "Source: DSH official allow-list (GET /models)"),
      "model.sourceFallback": m("来源：本地兜底模型列表（官方设置未就绪）", "Source: local fallback list (official setting unavailable)"),
      "model.note": m(
        "选项（以及宿主提供时的成本倍率）来自 DSH 官方设置「允许 Agent 为子智能体选择模型」的允许列表，经 GET /models 读取；该列表不随主模型切换联动，切换后请点状态卡「刷新」重新拉取。allow-list 为空或关闭时此行隐藏，不渲染死控件。思考等级按所选模型自己的声明渲染，未声明则隐藏等级行，不写死枚举。每次选择只写一个键（dispatchModel / dispatchEffort），走 PATCH /config。",
        "Options — and cost multipliers when the host supplies them — come from DSH's official allow-list (“Allow the agent to choose models for subagents”), read via GET /models. The list follows the official allow-list, not the leader model; click Refresh in the status card after switching leader models to re-read it. When the allow-list is empty or off, this row hides instead of rendering a dead control. Effort levels render from the selected model's own declaration — models without one hide the effort row; nothing is hard-coded. Each choice writes exactly one key (dispatchModel / dispatchEffort) via PATCH /config."),

      /* Card 3 — Governance Strength. */
      "gov.title": m("治理强度", "Governance Strength"),
      "gov.desc": m(
        "一个旋钮控制五个门禁键：选档后下方映射随之变化。",
        "One knob, five gate keys. Pick a strength tier and the mapping below follows."),
      "gov.loose": m("宽松", "Loose"),
      "gov.standard": m("标准", "Standard"),
      "gov.strict": m("严格", "Strict"),
      "gov.loose.desc": m("只记账少拦", "Record only, block rarely"),
      "gov.standard.desc": m("出厂默认 audit 起步", "Factory defaults, audit first"),
      "gov.strict.desc": m("全 enforce 按合同执法", "Every gate enforces the contract"),
      "gov.custom": m("自定义组合：选一档统一五个键。", "Custom mix: pick a tier to normalize all five keys."),
      "gov.mapped": m("映射的门禁键", "Mapped gate keys"),
      "gov.note": m(
        "高级阈值（selfExecRunThreshold / selfExecRunWindowMinutes 等）在 config.json，此处不给控件；agent 数量软限额见「同时开启的 agent 数量」卡。",
        "Fine-grained overrides (selfExecRunThreshold, selfExecRunWindowMinutes, …) live in config.json — no controls here. The agent count soft limit lives in the Agent Count Limit card."),
      "gate.routeGate": m("路由门禁", "Route gate"),
      "gate.routeModelCheck": m("模型/等级核对", "Model & effort check"),
      "gate.selfExecCheck": m("自行变更门禁", "Self-change gate"),
      "gate.selfExecReadRun": m("连读运行门禁", "Read & run gate"),
      "gate.dispatchCapMode": m("派活上限模式", "Dispatch cap mode"),

      /* Card 4 — Archive. */
      "archive.title": m("归档", "Archive"),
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

      /* Card 1 — Agent count soft limit (rendered above Model). */
      "conc.title": m("同时开启的 agent 数量", "Agent Count Limit"),
      "conc.desc": m(
        "用多少由你决定：1 到 %s，或选「不设置」。设一个上限可让闲置 agent 被复用。",
        "You decide how many: 1 to %s, or choose “Not set”. A cap lets idle agents get reused."),
      "conc.label": m("同时开启的 agent", "Simultaneous agents"),
      "conc.aria": m("同时开启的 agent 数量，1 到 %s；不设置则不拦", "Simultaneous agents, 1 to %s; not set means no plugin block"),
      "conc.readout": m("插件软限额 %s；宿主上限 %s（仅供参考）", "Plugin soft limit %s; host cap %s (reference only)"),
      "conc.unset": m("不设置", "Not set"),
      "conc.followHost": m("不设置（不拦）", "Not set (no block)"),
      "conc.note": m(
        "不设上限＝插件不拦截，但也不会复用已有子代理；每次派活都新拉一个 agent，任务一多就容易无限堆积、造成卡顿。建议设一个上限，让闲置 agent 被复用。",
        "No limit: the plugin won't block or reuse existing subagents — every dispatch spawns a fresh agent, so busy stretches pile up and lag. Set a cap so idle agents get reused."),
      "conc.scaleNote": m(
        "滑块刻度 1..%s 只是常用范围；设到 %s 时若宿主上限更低，由宿主先拦。",
        "The 1..%s scale is just a convenient range; if the host cap is lower, the host blocks first."),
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

    /* One /models entry -> one dropdown row. The contract is
       { provider, model, id, efforts?, declared?, multiplier? }; plain
       provider/model strings stay accepted for older hosts. */
    function modelEntryOf(item) {
      if (typeof item === "string") {
        const text = item.trim()
        if (text.length === 0) return null
        return { value: text, label: text, provider: null, efforts: [], declared: false, multiplier: null }
      }
      if (!isPlainObject(item)) return null
      const provider = textOrNull(item.provider)
      const model = textOrNull(item.model)
      const bare = textOrNull(item.id) || model || textOrNull(item.value) || textOrNull(item.name)
      let value = bare
      if (value === null) return null
      if (provider !== null && value.indexOf(provider + "/") !== 0) value = provider + "/" + value
      const label = model || textOrNull(item.name) || textOrNull(item.label) || value
      const efforts = []
      if (Array.isArray(item.efforts)) {
        for (const effort of item.efforts) {
          const name = textOrNull(effort)
          if (name === null || efforts.indexOf(name) >= 0) continue
          efforts.push(name)
        }
      }
      return {
        value: value,
        label: label,
        provider: provider,
        efforts: efforts,
        declared: typeof item.declared === "boolean" ? item.declared : undefined,
        multiplier: numberOrNull(item.multiplier),
      }
    }

    /* /models is authoritative only while the official switch is on:
       enabled === false or selectionDisabled === true means "no selectable
       models", so the whole row hides instead of rendering a dead control.
       enabled === null (env fallback, not the official switch) lets the list
       through. allowedModels stays accepted as an alias. */
    function modelListOf(info) {
      if (!isPlainObject(info)) return []
      if (info.enabled === false || info.selectionDisabled === true) return []
      const list = Array.isArray(info.models)
        ? info.models
        : (Array.isArray(info.allowedModels) ? info.allowedModels : [])
      const options = []
      for (const item of list) {
        const entry = modelEntryOf(item)
        if (entry === null) continue
        if (options.some((row) => row.value === entry.value)) continue
        options.push(entry)
      }
      return options
    }

    const unknownModelOption = (value) => ({
      value: value,
      label: value,
      provider: null,
      efforts: [],
      declared: false,
      multiplier: null,
    })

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
      danger: "var(--dsw-alias-state-error-primary, #C0392B)",
      success: "var(--dsw-alias-state-success-primary, #2EA043)",
    }
    const MONO = "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"

    /* The status card still owns exactly one control: a read-only refresh. */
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
      desc: { margin: "4px 0 0", fontSize: 12, lineHeight: 1.55, color: C.sub, maxWidth: 760 },
      titleRow: { display: "flex", flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap", minWidth: 0, flex: "0 0 auto" },
      error: { margin: 0, padding: "8px 10px", border: "1px solid " + C.danger, borderRadius: 6, color: C.danger, background: "rgba(192,57,43,0.08)", fontSize: 12, lineHeight: 1.55, whiteSpace: "pre-wrap" },
      muted: { margin: 0, fontSize: 12, color: C.faint },
      summary: { display: "flex", alignItems: "center", gap: 8, flexWrap: "nowrap", minWidth: 0, flex: "0 0 auto", fontSize: 13, lineHeight: 1.5 },
      dotOn: { width: 8, height: 8, borderRadius: 999, background: C.success, flex: "0 0 auto" },
      dotOff: { width: 8, height: 8, borderRadius: 999, background: C.faint, flex: "0 0 auto" },
      tagOn: { display: "inline-flex", alignItems: "center", boxSizing: "border-box", height: 20, padding: "0 8px", borderRadius: 999, border: "1px solid " + C.success, background: "rgba(46,160,67,0.10)", color: C.success, fontSize: 12, lineHeight: "18px", whiteSpace: "nowrap" },
      tagOff: { display: "inline-flex", alignItems: "center", boxSizing: "border-box", height: 20, padding: "0 8px", borderRadius: 999, border: "1px solid " + C.border, background: "transparent", color: C.faint, fontSize: 12, lineHeight: "18px", whiteSpace: "nowrap" },
      tagWarn: { display: "inline-flex", alignItems: "center", boxSizing: "border-box", height: 20, padding: "0 8px", borderRadius: 999, border: "1px solid " + C.danger, background: "rgba(192,57,43,0.08)", color: C.danger, fontSize: 12, lineHeight: "18px", whiteSpace: "nowrap" },
      tagInfo: { display: "inline-flex", alignItems: "center", boxSizing: "border-box", height: 20, padding: "0 8px", borderRadius: 999, border: "1px solid " + C.accent, background: C.accentSoft, color: C.accent, fontSize: 12, lineHeight: "18px", whiteSpace: "nowrap" },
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
      cardDesc: { margin: "4px 0 0", fontSize: 12, lineHeight: 1.55, color: C.sub, maxWidth: 760 },
      note: { margin: 0, fontSize: 12, lineHeight: 1.55, color: C.faint, maxWidth: 760 },
      noteSpaced: { margin: "8px 0 0", fontSize: 12, lineHeight: 1.55, color: C.faint, maxWidth: 760 },
      cardBody: { display: "flex", flexDirection: "column", width: "100%", minWidth: 0, flex: "0 0 auto" },
      tip: { display: "flex", flexDirection: "row", alignItems: "flex-start", gap: 10, boxSizing: "border-box", margin: "12px 0 0", padding: "10px 12px", border: "1px solid " + C.accent, borderLeft: "3px solid " + C.accent, borderRadius: 6, background: C.accentSoft, color: C.text, fontSize: 12.5, lineHeight: 1.6, maxWidth: 760 },
      tipIcon: { flex: "0 0 auto", lineHeight: "20px" },
      controlRow: { display: "flex", flexDirection: "row", alignItems: "center", gap: 12, boxSizing: "border-box", minHeight: 32, padding: "4px 0", width: "100%", minWidth: 0, flexWrap: "wrap" },
      controlRowDivider: { display: "flex", flexDirection: "row", alignItems: "center", gap: 12, boxSizing: "border-box", minHeight: 32, padding: "4px 0", width: "100%", minWidth: 0, flexWrap: "wrap", borderTop: "1px solid " + C.border },
      controlLabel: { flex: "0 0 auto", minWidth: 132, color: C.sub, fontSize: 12.5, whiteSpace: "nowrap" },
      controlValue: { flex: "1 1 auto", minWidth: 0, color: C.text, fontSize: 12.5 },
      select: { flex: "1 1 220px", minWidth: 160, boxSizing: "border-box", height: 28, padding: "0 8px", border: "1px solid " + C.border, borderRadius: 6, background: C.layer1, color: C.text, fontFamily: "inherit", fontSize: 12.5, lineHeight: "20px", cursor: "pointer" },
      selectBusy: { flex: "1 1 220px", minWidth: 160, boxSizing: "border-box", height: 28, padding: "0 8px", border: "1px solid " + C.border, borderRadius: 6, background: C.layer1, color: C.faint, fontFamily: "inherit", fontSize: 12.5, lineHeight: "20px", cursor: "default", opacity: 0.65 },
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
      switch: { position: "relative", display: "inline-flex", width: 40, height: 24, flex: "0 0 auto", boxSizing: "border-box" },
      switchInput: { position: "absolute", inset: 0, width: "100%", height: "100%", opacity: 0, margin: 0, cursor: "pointer", zIndex: 1 },
      switchTrack: { position: "absolute", inset: 0, boxSizing: "border-box", borderRadius: 999, background: C.layer1, border: "1px solid " + C.border, pointerEvents: "none", transition: "background .15s, border-color .15s" },
      switchTrackOn: { position: "absolute", inset: 0, boxSizing: "border-box", borderRadius: 999, background: C.success, border: "1px solid " + C.success, pointerEvents: "none", transition: "background .15s, border-color .15s" },
      switchKnob: { position: "absolute", top: 2, left: 2, width: 18, height: 18, boxSizing: "border-box", borderRadius: 999, background: C.knob, border: "1px solid " + C.border, pointerEvents: "none", transition: "transform .15s, border-color .15s" },
      switchKnobOn: { position: "absolute", top: 2, left: 2, width: 18, height: 18, boxSizing: "border-box", borderRadius: 999, background: C.knob, border: "1px solid " + C.success, pointerEvents: "none", transform: "translateX(16px)", transition: "transform .15s, border-color .15s" },
      numInput: { width: 76, height: 28, padding: "0 8px", border: "1px solid " + C.border, borderRadius: 6, background: C.layer1, color: C.text, fontFamily: "inherit", fontSize: 12.5, fontVariantNumeric: "tabular-nums", boxSizing: "border-box" },
      numInputDisabled: { width: 76, height: 28, padding: "0 8px", border: "1px solid " + C.border, borderRadius: 6, background: C.layer1, color: C.faint, fontFamily: "inherit", fontSize: 12.5, fontVariantNumeric: "tabular-nums", boxSizing: "border-box", cursor: "not-allowed", opacity: 0.65 },
      unit: { fontSize: 12, color: C.faint },
      range: { flex: "1 1 200px", minWidth: 120, height: 24, margin: 0, accentColor: C.accent, cursor: "pointer" },
      rangeDisabled: { flex: "1 1 200px", minWidth: 120, height: 24, margin: 0, accentColor: C.accent, cursor: "default", opacity: 0.65 },
      valueBadge: { fontFamily: MONO, fontSize: 12.5, fontVariantNumeric: "tabular-nums", color: C.text, minWidth: 24, textAlign: "right" },
      readout: { fontSize: 12.5, color: C.sub, fontVariantNumeric: "tabular-nums", lineHeight: 1.5 },
      metaRow: { display: "flex", flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap", width: "100%", minWidth: 0, margin: "8px 0 0" },
      secondary: Object.assign({}, REFRESH_BASE, { marginLeft: 0, minWidth: 0, padding: "0 10px" }),
      secondaryBusy: Object.assign({}, REFRESH_BASE, { marginLeft: 0, minWidth: 0, padding: "0 10px", color: C.faint, cursor: "default", opacity: 0.65 }),
    }
    S.cardAlert = Object.assign({}, S.error, { margin: "8px 0 0" })
    /* Concurrency helper: reads as a second tier below the slider + readout. */
    S.helperLead = Object.assign({}, S.note, { margin: "10px 0 0", paddingTop: "8px", borderTop: "1px solid " + C.border })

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

    function LeaderPluginPage(props) {
      const t = props.t
      const [stateData, setStateData] = useState(null)
      const [stateError, setStateError] = useState("")
      const [stateLoading, setStateLoading] = useState(true)
      const [refreshing, setRefreshing] = useState(false)
      const stateSeq = useRef(0)
      const hasData = useRef(false)
      const busy = stateLoading || refreshing

      /* /models feeds the model row; /state feeds every current value. The
         four writable cards keep optimistic picks in form/archive/window/
         concurrency and reconcile them from the PATCH response. */
      const [modelsInfo, setModelsInfo] = useState(undefined)
      const [form, setForm] = useState({ model: null, effort: null })
      const [archiveOn, setArchiveOn] = useState(null)
      const [windowMinutes, setWindowMinutes] = useState(DEFAULT_REUSE_MINUTES)
      const [windowDraft, setWindowDraft] = useState(String(DEFAULT_REUSE_MINUTES))
      const [concurrencyLimit, setConcurrencyLimit] = useState(null)
      // "unset" = 不设置（null，默认选中）；numeric string = 1..32 刻度值。
      const [concurrencyDraft, setConcurrencyDraft] = useState("unset")
      const [effectiveMax, setEffectiveMax] = useState(null)
      const [saving, setSaving] = useState(null)
      const [saveError, setSaveError] = useState(null)
      const modelsSeq = useRef(0)
      const savingRef = useRef(null)
      const saveSeq = useRef({ model: 0, effort: 0, governance: 0, archive: 0, window: 0, concurrency: 0 })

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
          /* 回填可写值；正在保存的字段不回填，免得静默刷新把刚选的值顶回服务端旧值。 */
          setForm((previous) => ({
            model: savingRef.current === "model" ? previous.model : textOrNull(data.dispatchModel),
            effort: savingRef.current === "effort" ? previous.effort : textOrNull(data.dispatchEffort),
          }))
          if (savingRef.current !== "archive" && typeof data.archiveOnComplete === "boolean") {
            setArchiveOn(data.archiveOnComplete)
          }
          if (savingRef.current !== "window") {
            const minutes = typeof data.reuseWindowMinutes === "number" && Number.isFinite(data.reuseWindowMinutes)
              ? data.reuseWindowMinutes
              : DEFAULT_REUSE_MINUTES
            setWindowMinutes(minutes)
            setWindowDraft(String(minutes))
          }
          /* 并发软限额：null = 不设置（默认）；设置值按 1..32 刻度展示，超出刻度仍如实显示数值。 */
          if (savingRef.current !== "concurrency") {
            const hostMax = positiveIntOrNull(data.hostMaxActiveSubagents)
            const limit = positiveIntOrNull(data.concurrencyLimit)
            setConcurrencyLimit(limit)
            setEffectiveMax(numberOrNull(data.effectiveMaxActiveSubagents))
            setConcurrencyDraft(limit === null ? "unset" : String(Math.min(CONCURRENCY_SLIDER_MAX, limit)))
          }
        } catch (error) {
          if (seq !== stateSeq.current) return
          if (!silent || !hasData.current) setStateError(messageOf(error, t))
        } finally {
          if (seq === stateSeq.current && !silent) setStateLoading(false)
          if (manual) setRefreshing(false)
        }
      }, [t])

      const loadModels = useCallback(async () => {
        const seq = ++modelsSeq.current
        try {
          const info = await requestJson("/models", undefined, t)
          if (seq !== modelsSeq.current) return
          setModelsInfo(isPlainObject(info) ? info : {})
        } catch {
          if (seq !== modelsSeq.current) return
          setModelsInfo(null)
        }
      }, [t])

      const onRefresh = useCallback(() => {
        if (busy) return
        loadState(true, true)
        /* Re-read /models as well: the host's official allow-list can change. */
        loadModels()
      }, [busy, loadState, loadModels])

      useEffect(() => {
        loadState(false)
        return () => { stateSeq.current += 1 }
      }, [loadState])

      useEffect(() => {
        loadModels()
        return () => { modelsSeq.current += 1 }
      }, [loadModels])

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

      /* Card 1: one PATCH = one key. */
      const saveModel = async (value) => {
        const field = "model"
        const seq = beginSave(field)
        const next = textOrNull(value)
        setForm((previous) => Object.assign({}, previous, { model: next }))
        try {
          const body = await requestJson("/config", {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ dispatchModel: next }),
          }, t)
          if (seq !== saveSeq.current[field]) return
          const config = configOf(body)
          if (config !== null && Object.prototype.hasOwnProperty.call(config, "dispatchModel")) {
            setForm((previous) => Object.assign({}, previous, { model: textOrNull(config.dispatchModel) }))
          }
        } catch (error) {
          if (seq === saveSeq.current[field]) setSaveError({ field: field, message: messageOf(error, t) })
        } finally {
          endSave(field, seq)
        }
      }

      const saveEffort = async (value) => {
        const field = "effort"
        const seq = beginSave(field)
        const next = textOrNull(value)
        setForm((previous) => Object.assign({}, previous, { effort: next }))
        try {
          const body = await requestJson("/config", {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ dispatchEffort: next }),
          }, t)
          if (seq !== saveSeq.current[field]) return
          const config = configOf(body)
          if (config !== null && Object.prototype.hasOwnProperty.call(config, "dispatchEffort")) {
            setForm((previous) => Object.assign({}, previous, { effort: textOrNull(config.dispatchEffort) }))
          }
        } catch (error) {
          if (seq === saveSeq.current[field]) setSaveError({ field: field, message: messageOf(error, t) })
        } finally {
          endSave(field, seq)
        }
      }

      /* Card 2: one tier = one write. Loose/Strict PATCH five keys at once;
         Standard POSTs /config/reset with the five keys. */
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

      /* Card 1: the slider scale is 1..32 (a scale, not a cap); "unset" writes null.
         Host cap is reference only — the plugin never clamps the user's choice. */
      const saveConcurrency = async (raw) => {
        if (savingRef.current !== null) return
        const parsed = Number.parseInt(String(raw), 10)
        const next = Number.isFinite(parsed) ? Math.min(CONCURRENCY_SLIDER_MAX, Math.max(1, parsed)) : null
        const fallback = concurrencyLimit === null ? "unset" : String(Math.min(CONCURRENCY_SLIDER_MAX, concurrencyLimit))
        setConcurrencyDraft(next === null ? "unset" : String(next))
        if (concurrencyLimit === next) return
        const field = "concurrency"
        const seq = beginSave(field)
        try {
          const body = await requestJson("/config", {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ concurrencyLimit: next }),
          }, t)
          if (seq !== saveSeq.current[field]) return
          const config = configOf(body)
          const stored = config !== null ? positiveIntOrNull(config.concurrencyLimit) : null
          setConcurrencyLimit(stored)
          setConcurrencyDraft(stored === null ? "unset" : String(Math.min(CONCURRENCY_SLIDER_MAX, stored)))
          if (stored !== null) setEffectiveMax(stored)
        } catch (error) {
          if (seq === saveSeq.current[field]) {
            setConcurrencyDraft(fallback)
            setSaveError({ field: field, message: messageOf(error, t) })
          }
        } finally {
          endSave(field, seq)
        }
      }

      const unsetConcurrency = async () => {
        if (savingRef.current !== null || concurrencyLimit === null) return
        const field = "concurrency"
        const seq = beginSave(field)
        try {
          await requestJson("/config", {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ concurrencyLimit: null }),
          }, t)
          if (seq !== saveSeq.current[field]) return
          setConcurrencyLimit(null)
          setConcurrencyDraft("unset")
        } catch (error) {
          if (seq === saveSeq.current[field]) setSaveError({ field: field, message: messageOf(error, t) })
        } finally {
          endSave(field, seq)
        }
      }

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
          h(StatGroup, { title: t("group.runtime") },
            h(Stat, { label: t("stat.active") }, amount(data.activeCount, null)),
            h(Stat, { label: t("stat.audit") }, amount(data.auditCounts && data.auditCounts.entries, t("unit.entries"))),
            typeof data.version === "string" && data.version.length > 0
              ? h(Stat, { label: t("stat.version") }, data.version)
              : null))
        : null

      const stateAlert = stateError ? h("div", { role: "alert", style: S.error }, stateError) : null

      const statusCard = h("div", { style: S.card, "data-dsh-leader-card": "card", "data-dsh-leader-status": "readonly" },
        h("div", { style: S.headerBlock },
          h("div", { style: S.titleRow }, h("h2", { style: S.title }, t("nav.label")), status, refreshButton),
          h("p", { style: S.desc }, t("page.desc")),
          stateAlert),
        h("div", { style: S.headerRule, role: "separator", "data-dsh-leader-rule": "header" }),
        statusList)

      /* ---------- Card 1: Subagent Model ---------- */
      const controlsBusy = saving !== null
      const hostModels = modelListOf(modelsInfo)
      const modelChoices = hostModels.length === 0
        ? []
        : (form.model !== null && !hostModels.some((option) => option.value === form.model)
          ? [unknownModelOption(form.model)].concat(hostModels)
          : hostModels)
      let selectedModel = null
      for (const option of modelChoices) {
        if (option.value === form.model) { selectedModel = option; break }
      }
      const declaredEfforts = selectedModel !== null && selectedModel.declared !== false ? selectedModel.efforts : []
      const showEffortRow = form.model === null || declaredEfforts.length > 0
      const effortValues = declaredEfforts.length === 0 ? [] : [""].concat(declaredEfforts)
      if (declaredEfforts.length > 0 && form.effort !== null && effortValues.indexOf(form.effort) < 0) {
        effortValues.splice(1, 0, form.effort)
      }
      const effortUndeclared = form.model !== null && declaredEfforts.length > 0
        && form.effort !== null && declaredEfforts.indexOf(form.effort) < 0

      const modelGroups = []
      for (const option of modelChoices) {
        let group = null
        for (const row of modelGroups) {
          if (row.provider === option.provider) { group = row; break }
        }
        if (group === null) {
          group = {
            provider: option.provider,
            label: option.provider === null ? t("models.other") : option.provider,
            options: [],
          }
          modelGroups.push(group)
        }
        group.options.push(option)
      }
      const modelOptionLabel = (option) => option.multiplier === null
        ? option.label
        : option.label + " · " + option.multiplier + "×"

      const modelSelect = h("select", {
        "data-dsh-leader-model": "select",
        "data-dsh-leader-ctl": "select",
        "aria-label": t("model.field.model"),
        value: form.model === null ? "" : form.model,
        disabled: controlsBusy,
        style: controlsBusy ? S.selectBusy : S.select,
        onChange: (event) => { saveModel(event && event.target ? event.target.value : "") },
      }, [h("option", { key: "inherit", value: "" }, t("model.inheritLeader"))].concat(
        modelGroups.map((group) => h("optgroup", { key: "group-" + (group.provider === null ? "other" : group.provider), label: group.label },
          group.options.map((option) => h("option", { key: option.value, value: option.value }, modelOptionLabel(option)))))))

      const effortNode = form.model === null
        ? h("span", { style: S.controlValue, "data-dsh-leader-effort-state": "inherit" },
          form.effort === null
            ? t("model.followLeader")
            : form.effort + " · " + t("model.storedUnverified"))
        : h("div", { style: S.seg, role: "radiogroup", "aria-label": t("model.field.effort"), "data-dsh-leader-effort": "seg" },
          effortValues.map((value) => {
            const active = form.effort === (value === "" ? null : value)
            return h("label", {
              key: value === "" ? "inherit" : value,
              "data-dsh-leader-effort-option": value === "" ? "inherit" : value,
              style: controlsBusy ? S.segItemDisabled : active ? S.segItemActive : S.segItem,
            },
            h("input", {
              type: "radio",
              name: "dsh-leader-effort",
              value: value,
              checked: active,
              disabled: controlsBusy,
              style: S.segInput,
              onChange: () => { saveEffort(value) },
            }),
            value === "" ? t("model.inheritEffort") : value)
          }))

      const modelsNote = modelChoices.length === 0 && modelsInfo !== undefined
        ? h("p", { style: S.note, "data-dsh-leader-model-note": "models" }, t("models.none"))
        : null
      const modelRow = modelChoices.length === 0 ? null : h("div", { style: S.controlRow, "data-dsh-leader-row": "model" },
        h("span", { style: S.controlLabel, title: t("model.field.model") }, t("model.field.model")),
        modelSelect)
      const effortRow = showEffortRow ? h("div", { style: modelRow === null ? S.controlRow : S.controlRowDivider, "data-dsh-leader-row": "effort" },
        h("span", { style: S.controlLabel, title: t("model.field.effort") }, t("model.field.effort")),
        effortNode) : null
      const effortNote = effortUndeclared
        ? h("p", { style: S.noteSpaced, "data-dsh-leader-effort-note": "stored" }, fillCopy(t("model.storedNote"), form.effort))
        : null
      const modelAlert = saveError !== null && (saveError.field === "model" || saveError.field === "effort")
        ? h("div", { role: "alert", style: S.cardAlert, "data-dsh-leader-save-error": saveError.field }, saveError.message)
        : null
      const modelTip = h("div", { style: S.tip, "data-dsh-leader-tip": "model" },
        h("span", { style: S.tipIcon, "aria-hidden": "true" }, "💡"),
        h("span", null,
          t("model.tip.lead"),
          h("strong", { key: "leader" }, t("model.tip.leader")),
          t("model.tip.mid"),
          h("strong", { key: "sub" }, t("model.tip.sub")),
          t("model.tip.tail")))

      const modelCard = h("div", { style: S.card, "data-dsh-leader-card": "model" },
        h("div", { style: S.headerBlock },
          h("div", { style: S.titleRow },
            h("h3", { style: S.cardTitle }, t("model.title")),
            h(Tag, { tone: "info" }, t("model.tag"))),
          modelTip,
          modelAlert),
        h("div", { style: S.headerRule, "aria-hidden": "true", "data-dsh-leader-rule": "model" }),
        h("div", { style: S.cardBody, "aria-busy": controlsBusy ? "true" : undefined },
          modelsNote,
          modelRow,
          effortRow,
          effortNote,
          h("p", { style: S.noteSpaced }, t("model.note")),
          hostModels.length > 0
            ? h("p", { style: S.note, "data-dsh-leader-model-note": "source" },
              modelsInfo && modelsInfo.source === "host-service"
                ? t("model.sourceHost")
                : t("model.sourceFallback"))
            : null))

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
          h("h3", { style: S.cardTitle }, t("archive.title")),
          archiveDescription,
          archiveAlert),
        h("div", { style: S.headerRule, "aria-hidden": "true", "data-dsh-leader-rule": "archive" }),
        h("div", { style: S.cardBody, "aria-busy": controlsBusy ? "true" : undefined },
          h("div", { style: S.controlRow, "data-dsh-leader-row": "archive" },
            h("span", { style: S.controlLabel }, t("archive.toggle")),
            archiveSwitch,
            archiveTag),
          windowRow,
          archiveHint))

      /* ---------- Card 1: Agent count soft limit (above Subagent Model) ---------- */
      const hostMax = positiveIntOrNull(data && data.hostMaxActiveSubagents)
      const unset = concurrencyLimit === null
      const shownValue = unset ? "" : String(Math.min(CONCURRENCY_SLIDER_MAX, concurrencyLimit))
      const effectiveValue = numberOrNull(effectiveMax)
        ?? (unset ? hostMax : concurrencyLimit)
      const unsetDisabled = controlsBusy || unset
      const concurrencyAlert = saveError !== null && saveError.field === "concurrency"
        ? h("div", { role: "alert", style: S.cardAlert, "data-dsh-leader-save-error": "concurrency" }, saveError.message)
        : null
      // "unset" is an independent option above the range; when selected the slider sits at its minimum tick.
      const sliderValue = concurrencyDraft === "unset" ? "1" : concurrencyDraft
      const concurrencyControl = h("div", { style: S.controlRow, "data-dsh-leader-row": "concurrency" },
        h("span", { style: S.controlLabel }, t("conc.label")),
        h("input", {
          type: "range",
          min: 1,
          max: CONCURRENCY_SLIDER_MAX,
          step: 1,
          value: sliderValue,
          disabled: controlsBusy,
          "aria-label": fillCopy(t("conc.aria"), CONCURRENCY_SLIDER_MAX),
          "data-dsh-leader-concurrency": "range",
          "data-dsh-leader-ctl": "range",
          style: controlsBusy ? S.rangeDisabled : S.range,
          onChange: (event) => {
            const raw = Number.parseInt(String(event && event.target ? event.target.value : ""), 10)
            if (!Number.isFinite(raw)) return
            setConcurrencyDraft(String(Math.min(CONCURRENCY_SLIDER_MAX, Math.max(1, raw))))
          },
          onPointerUp: () => { saveConcurrency(concurrencyDraft) },
          onKeyUp: () => { saveConcurrency(concurrencyDraft) },
          onBlur: () => { saveConcurrency(concurrencyDraft) },
        }),
        h("span", { style: S.valueBadge, "data-dsh-leader-concurrency-value": "value" },
          concurrencyDraft === "unset" ? t("conc.unset") : concurrencyDraft))
      const concurrencyMeta = h("div", { style: S.metaRow },
        h("button", {
          type: "button",
          "data-dsh-leader-concurrency": "unset",
          disabled: unsetDisabled,
          style: unsetDisabled ? S.secondaryBusy : S.secondary,
          onClick: () => { unsetConcurrency() },
        }, t("conc.followHost")),
        h("span", { style: S.readout, "data-dsh-leader-concurrency-readout": "readout" },
          fillAll(t("conc.readout"), [unset ? t("conc.unset") : (effectiveValue ?? shownValue), hostMax === null ? DASH : hostMax])))

      const concurrencyCard = h("div", { style: S.card, "data-dsh-leader-card": "concurrency" },
        h("div", { style: S.headerBlock },
          h("h3", { style: S.cardTitle }, t("conc.title")),
          h("p", { style: S.cardDesc }, fillCopy(t("conc.desc"), CONCURRENCY_SLIDER_MAX)),
          concurrencyAlert),
        h("div", { style: S.headerRule, "aria-hidden": "true", "data-dsh-leader-rule": "concurrency" }),
        h("div", { style: S.cardBody, "aria-busy": controlsBusy ? "true" : undefined },
          concurrencyControl,
          concurrencyMeta,
          h("p", { style: S.helperLead, "data-dsh-leader-concurrency-note": "helper" }, t("conc.note")),
          h("p", { style: S.note, "data-dsh-leader-concurrency-note": "scale" }, fillCopy(t("conc.scaleNote"), CONCURRENCY_SLIDER_MAX))))

      return h("section", {
        style: S.page,
        "data-dsh-leader-page": "plugins-detail",
        "data-dsh-leader-settings": "settings",
      },
      statusCard,
      concurrencyCard,
      modelCard,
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
      '[data-dsh-leader-settings] [data-dsh-leader-archive="switch"]:focus-within [data-dsh-leader-switch-track="track"] { outline: 2px solid ' + C.accent + '; outline-offset: 2px; }',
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
      inject: ["slots", "locale"],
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

        const BoundPluginSection = LocaleBound(LeaderPluginSection)

        ctx.slots.inject("plugins.detail.section", () => ctx.slots.register({
          name: "plugins.detail.section",
          id: "dsh-leader",
          order: 40,
        }, BoundPluginSection))
      },
    }
  },
})
