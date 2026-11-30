# dsh-leader 竞品调研（2026-11-26）

> **已被取代 / SUPERSEDED (2026-11-30)：** 本文的结论已被 [`docs/COMPETITORS-REDO.md`](COMPETITORS-REDO.md) 取代（2026-11-29 重做，纠正了按功能数量横比与未核实名单）。保留本文仅作取证历史，不要据此下结论。

> 范围：DSH（DeepSeek Harness）插件生态中与 dsh-leader 同质或近邻的插件；只读调研，未安装任何包。
> 口径：能取到证据的写结论并附来源；取不到的写「未验证」，不编。

## 0. 方法与取证边界

| 数据源 | 实际取到什么 | 取不到什么 |
| --- | --- | --- |
| 本机 dshmarket 插件 | 插件代码、目录拉取逻辑、本机缓存文件清单、用户配置 state.json | **没有本地 catalog 快照**（安装包内无 data/ 目录，~/.dsh 下也没有 plugins.json；目录每次在线拉取） |
| 远端目录 | 官方目录 https://awesome-dsh-plugin.com/plugins.json 直连 30s 超时；改走其 npm 兜底包 **dsh-plugin-catalog@2026.1126.27880**（13,281 条，18.8MB），拿到与市场同源的全量目录 | 官网直连未验证（超时） |
| npm registry | 通过 registry.npmjs.org/-/v1/search 跑了 4 组查询，并逐个拉取包元数据 / README | 部分包 README 很长，只读了前 1–2 屏 |
| GitHub | platform_search 返回的仓库列表 + GitHub REST API 单仓核对 | 未做 topic 全量翻页，star 数为抓取时刻 |
| 已安装插件 | profiles/desktop/node_modules 清单 + 各包 package.json | 只读了 manifest 与描述，未逐行走读源码 |

未验证清单（后文对应处也会标注）：① awesome-dsh-plugin 官网直连内容；② 部分竞品的「会话级开关 / 审计」细节仅凭 README，未读源码；③ 目录里 downloads 为空表示该字段未采集，不等于 0；④ 我们的仓库 https://github.com/feigo313/dsh-leader 当前 GitHub API 返回 **404**（未公开或不存在），npm 上 dsh-leader 包名也 **404**（未发布）。

## 1. 结论先行

**部分直接竞品（是，但不是同一个东西）。**

一句话：**没有第二个插件做「只给根会话注入一份可编辑的 Leader 合同 + 调用级派活审计 + 子代理回收」这一薄层**；但生态里已有三类强重叠、且普遍更「重」的替代品——**leader/worker 编排套件**（dsh-leader-agent）、**硬门禁 leader preset**（dsh-outsourcing-expert）、**宿主级每轮编排注入 + 工具硬门**（dsh-agent-team-auto-orchestrator），以及全功能编排器（@sshirkit/dsh-orchestrator）和团队运行时（@nanmicoder/dsh-agent-teams）。

真正需要正视的威胁排序：

1. **dsh-agent-team-auto-orchestrator**：同样是「宿主侧提示词注入 + 工具层门禁」，且做法更硬（计数式三档门禁、必须同一步发满 N 路、成员复用强制）。覆盖了 dsh-leader 的「注入 + 派活规则」两条主通道，只是没有切片登记、审计台账与回收。
2. **@sshirkit/dsh-orchestrator**：能力面远超我们（硬收工具、worktree 隔离、后台巡检纠偏、批量/流水线、重启对账、调度面板），已发布到 npm。
3. **dsh-leader-agent**：名字与心智最接近（Leader/worker、看板、评审），33 stars / 2,283 下载/月，且已上市场目录。它不是同一个机制（跨会话 worker，不是根会话合同注入），但用户搜「leader」会先看到它。

## 2. 市场盘点

### 2.1 本机插件市场（dshmarket 1.84.2）

- 安装位置：C:/Users/MYCAIGC/.dsh/profiles/desktop/node_modules/dshmarket（package.json 版本 1.84.2）。
- **没有本地 catalog**：包内 files 只含 assets/locale/lib/client/UPDATE-API-V1.md/cordis.patch.yml/LICENSE，data/ 目录为空；~/.dsh 下也搜不到 plugins.json / registry-snapshot.json。
- 目录来源写死在代码里：dshmarket/lib/regions.js:84 → https://awesome-dsh-plugin.com/plugins.json；同一文件 :96 定义 npm 兜底包 CATALOG_PACKAGE = dsh-plugin-catalog（中国区先走 registry.npmmirror 的包，再回源）。
- 本机缓存是**兼容性索引**，不是插件目录：
  - C:/Users/MYCAIGC/.dsh/profiles/desktop/.dsh-market/discovery-compatibility-v1.json（1.70MB）+ .journal（1.99MB）
  - .../discovery-github-compatibility-v1.json（1.54MB）+ .journal（1.56MB）
  - .../state.json（1.5KB，用户收藏/区域/频道）、log.ndjson、pending-updates.json、snapshots/
- 市场有**宿主内部 HTTP API**（lib/routes.js、lib/http-api.js 一类路由实现），是市场前端的数据面，不对外提供「目录查询 API」。
- 本机市场状态：state.json 里 "region":"china"、"channel":"stable"，收藏含 dsh-context、dsh-better-sidebar、dsh-mnemon、dsh-free-search、dsh-mcp-connector 等。

结论：**dshmarket 是「远端目录 + 本机安装管理」，没有可供插件读取的本地目录缓存**；要做目录分析只能学我们这次——直接取 dsh-plugin-catalog npm 包或线上 plugins.json。

### 2.2 目录中与编排 / 子代理 / 上下文 / leader 相关的条目

目录快照：dsh-plugin-catalog@2026.1126.27880（13,281 条，https://www.npmjs.com/package/dsh-plugin-catalog）。按名称+中英描述做正则粗筛（一条可命中多桶）：

| 桶 | 命中数 | 代表条目（名称 · npm · downloads · stars） |
| --- | --- | --- |
| leader | 49（名称含 leader 的仅 2 条） | dsh-leader-agent · 2,283/mo · 29★；dsh-super-leader · 1,695/mo · 1★ |
| 编排 orchestration | 366 | dsh-ai-team · 44,525/mo；dsh-cabinet-mode · 7,830/mo；dsh-expert-orchestrator · 5,726/mo；dsh-lead-mode · 5,497/mo；@wjj865-code/dsh-orchestrator · 10,422/mo |
| 子代理 subagent | 497 | dsh-agency-agents · 60,127/mo；dsh-bili-subagent · 14,717/mo；dsh-code-review · 21,877/mo |
| 上下文 context | 1,104 | billion-context · 3,787,467/mo；dsh-context · 571,196/mo；dsh-context-compression-improved · 52,788/mo |
| 团队 team | 178 | @nanmicoder/dsh-agent-teams · 61,415/mo；dsh-agent-roster · 20,393/mo；dsh-team-control · 4,792/mo；@contexera/dsh-agent-team · 5,295/mo |

目录里 **没有**名为 dsh-leader 的条目；dsh-leader-agent 是唯一「leader 命名」的正式收录。另有两个 GitHub 同名仓（dyh203930-netizen/dsh-leader 0★、fu6868/dsh-leader-mode 1★）未进目录。

### 2.3 npm

| 查询 | 结果要点（包名 · 版本 · 下载/月 · 一句话） |
| --- | --- |
| dsh-plugin | dsh-plugin 2.4.4 · 52,428 · 社区插件市场（6000+ 收录）；dsh-plugin-catalog 48.7万 · 市场目录包；dsh-plugin-health 25,330 · 安装诊断 |
| dsh leader | **dsh-leader-agent 0.9.0 · 2,283 · leader 拆卡片 + 后台常驻 worker 会话 + 项目看板**；**dsh-super-leader 0.6.3 · 1,144 · 总管会话：跨会话派活 + 模型路由 + 台账**；dsh-outsourcing-expert 1.2.5 · 1,817 · 领导不亲自干活（非管理工具在 harness 边界拒绝）+ 模型能力表 |
| dsh orchestrator | @wjj865-code/dsh-orchestrator 0.36.1 · 9,648 · SQLite 台账 + 依赖/写域；dsh-expert-orchestrator 2.14.2 · 7,002 · 分诊→PM→专家 DAG + 独立评审；dsh-swarm-orchestrator 0.6.34 · 3,202 · 角色 DAG；@sshirkit/dsh-orchestrator 1.0.3 · 2,193 · 硬门禁 + worktree + 巡检；dsh-agent-team-auto-orchestrator 1.5.14 · 2,375 · 每轮注入 12 节方法论 + 计数式硬门 |
| dsh subagent | 官方 seam @deepseek-ai/dsh-subagent 380万/mo；生态件 dsh-subagent-hub 3,275、dsh-subagent-control 3,288、dsh-subagent-models 2,853、dsh-subagent-cost 2,091、dsh-subagent-library 2,372 等 |
| dsh agent team | 官方 @deepseek-ai/dsh-agent-team 35.4万/mo；@nanmicoder/dsh-agent-teams 6.29万/mo（本机已装）；dsh-agent-team-presets 4,380；dsh-agent-team-scheduler 1,104 |
| 精确 dsh-leader | **HTTP 404** → 包名未占用/未发布（https://registry.npmjs.org/dsh-leader） |
| deepseek harness plugin | 未单独跑（会命中大量 DSH 本体包）；以 dsh-plugin / 分领域查询替代 |

### 2.4 GitHub

| 仓库 | 星 | 说明 |
| --- | --- | --- |
| deepseek-ai/deepseek-harness | 287,472 | DSH 本体 |
| awesome-dsh-plugin/awesome-dsh-plugin | 25,690 | 官方精选目录（市场目录的上游） |
| fengshenx/dsh-leader-agent | 33 | 最接近的 leader/worker 套件（10-23 建仓，11-26 仍在推） |
| dyh203930-netizen/dsh-leader | 0 | 让 Codex/Claude Code 指挥多个 DSH 的 MCP 桥，非同类 |
| fu6868/dsh-leader-mode | 1 | 8 月的「领导模式」实验仓，未进目录 |
| feigo313/dsh-leader（我们的 repository 字段） | — | **API 404**：未公开/不存在，意味着当前没有任何公开分发入口 |

### 2.5 已安装的相近插件

| 包 | 版本 | 定位 | 与 dsh-leader 的关系 |
| --- | --- | --- | --- |
| @nanmicoder/dsh-agent-teams | 0.1.31 | AgentTeams：captain/members、任务 DAG、消息、Web 工作台、14 个协作工具 | **下游运行时**：dsh-leader 的「团队编制」可以交给它，不重复造 |
| dsh-context | 0.87.2 | 上下文洞察面板 + /context + Context 浏览器 | 观测层，不冲突 |
| billion-context | 0.1.216 | 上下文压缩（宣称省 5× token、单会话可跑数十亿 token） | 压缩层，与「省上下文」目标同向，可对接指标 |
| dsh-mnemon | 0.5.55 | 可组合的 view 式上下文 / 记忆源与策略 | 记忆层，不冲突 |
| dsh-structured | 1.2.1 | 结构化输出 + **per-session 开关** + style.md | 「会话级开关」的现成范式（与本插件开关同构） |

> 本机 profiles/desktop/cordis.patch.yml 里**没有** dsh-leader 的挂载行，node_modules 里也没有 dsh-leader——它是工作区里的开发中插件，未进本机 desktop profile。

## 3. 对比矩阵

> 证据短号：**S0** = 本仓 README.md / docs/SPEC.md / index.js / client.js；**S1** = [dsh-leader-agent](https://www.npmjs.com/package/dsh-leader-agent) · [repo](https://github.com/fengshenx/dsh-leader-agent)；**S2** = [dsh-super-leader](https://www.npmjs.com/package/dsh-super-leader) · [repo](https://github.com/RickT34/dsh-super-leader)；**S3** = [dsh-outsourcing-expert](https://www.npmjs.com/package/dsh-outsourcing-expert) · [repo](https://github.com/Funny1Potato/dsh-outsourcing-expert)；**S4** = [dsh-agent-team-auto-orchestrator](https://www.npmjs.com/package/dsh-agent-team-auto-orchestrator) · [repo](https://github.com/loyalchiiina/dsh-agent-team-auto-orchestrator)；**S5** = [@sshirkit/dsh-orchestrator](https://www.npmjs.com/package/@sshirkit/dsh-orchestrator) · [repo](https://github.com/SShiRkiT/dsh-orchestrator)；**S6** = [@nanmicoder/dsh-agent-teams](https://www.npmjs.com/package/@nanmicoder/dsh-agent-teams) · [repo](https://github.com/NanmiCoder/dsh-agent-teams)。

| 能力 | 我们（dsh-leader 0.2.0-beta.2） | dsh-leader-agent 0.9.0 | dsh-super-leader 0.6.3 | dsh-outsourcing-expert 1.2.5 | dsh-agent-team-auto-orchestrator 1.5.14 | @sshirkit/dsh-orchestrator 1.0.3 | @nanmicoder/dsh-agent-teams 0.1.31 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 根会话编排注入 | **有** · systemPrompt.section order 8000，子代理/嵌套一律空串（S0 README、SPEC §2/F1 实测 14 子代理全不含） | **无** · 走 worker 会话 + leader-mode skill，不改系统提示（S1） | **部分** · leader 预设自带提示 + MEMORY.md，仅该预设会话（S2） | **部分** · preset scope 内注入能力表；别的 preset 看不到（S3） | **有** · 宿主端**每轮**注入 12 节方法论，「任何预设、任何会话」（S4） | **部分** · 硬门禁 + 4 个编排工具；是否注入提示词**未验证**（S5） | **部分** · 团队协议 + 14 个工具，不是根会话合同（S6） |
| 路由/派活规则 | **有** · 合同要求每次派活带 [ROUTE]（目标/输入/产出/验收/写域），tools/pre-execute 解析（S0） | **有** · leader 拆卡片、派 worker、收口评审（S1） | **有** · 先澄清再派、四行简报、模型按难度路由（S2） | **有** · 强制按任务选 provider/model，缺了不给派（S3） | **有** · 两条判据 + N 路必须同一步发满（S4） | **有** · delegate 必填 writeScope，复用优先（S5） | **有** · 任务 DAG + 认领/交接（S6） |
| 切片并行 | **快照（本项已废）** · 0.2.0 时合同写切片与公共文件单 owner、容量 sliceGroupSize=5 / maxActiveSubagents=8、parallelFirst 默认关；这些键现已全部删除，并行由官方子智能体页管理（S0） | **有** · 一个 leader 并行跑多个 worker 会话（S1） | **部分** · 可并行派给多个会话，无切片/写域概念（S2） | **无** · 只做「外包」，不切并行（S3） | **有** · 标 N 路【并行】就必须发满 N 路（S4） | **有** · orchestrate 1–64 条 × 1–8 阶段，默认 4 并发（S5） | **有** · 调度器按 WIP 上限派 ready 任务（S6） |
| 审计 | **有** · audit.jsonl 10 类事件（dispatch / route-gate / slice-conflict / subagent-start 与 end / session-disposed / team-retire / archive / watchdog / degraded），5MB 轮转（S0） | **无** · 只有看板状态，无审计流（S1） | **部分** · 任务台账 ledger.json + 重启对账（S2） | **无** · 只缓存模型能力表（S3） | **部分** · 计数式工具门，是否落盘**未验证**（S4） | **部分** · worktree_manage 审阅 diff + 重启对账，非调用级审计（S5） | **有** · 完成时质量门禁/验收记录（S6） |
| 子代理回收 | **有** · /leader close 调 workspaceRegistry.archiveSession；reuseWindowMinutes 自动归档；团队退役归档；session/disposed 归档（S0） | **部分** · 卡片 done/archived 释放 executor 槽位（S1） | **无** · 会话常驻，不回收（S2） | **无**（S3） | **部分** · 派新活前强制复用 inactive 成员（S4） | **部分** · 优先复用 inactive；discard 后锁旧子代理（S5） | **有** · 成员/任务历史归档保留（S6） |
| 会话级开关 | **有** · /leader on / off 写 session-state.json（原子写）；拿不到 session id 写运行期全局并如实报 sessionScoped:false（S0） | **未验证** · 设置里只见 Task board 开关（S1） | **无**（S2） | **部分** · 靠 preset scope，不是开关（S3） | **无** · 常驻注入，无开关（S4） | **有** · 面板「仅当前会话」模型覆盖（S5） | **部分** · 官方 Team 会话级开关（宿主能力，非本插件） |
| 设置页 | **有** · settings.section「Leader 合同」+ loopback HTTP API（state/config/protocol/session）（S0；client.js:420） | **有** · Settings → Leader Agent → Task board（S1） | **部分** · 只能改 ledger.json 路径（S2） | **无**（S3） | **无** · 明确「纯宿主插件，无客户端 UI」（S4） | **有** · 调度面板（S5） | **有** · Web 工作台（成员/任务 DAG）（S6） |
| 缓存/上下文优化 | **无** · 只靠「子代理干活、根会话只收结论」间接省上下文，无压缩/缓存（S0） | **部分** · leader 不读代码/命令输出，只看摘要（S1） | **有** · 只读截断摘要 + 回报上限 reportMaxChars（S2） | **部分** · 能力表缓存进 models.json 并内联，不再重复调研（S3） | **无** · 每轮注入反而增 token（S4） | **部分** · 巡检不耗模型额度；compress 在放行清单（S5） | **部分** · 历史读取有界（0.1.31 release notes，S6） |
| 团队编制 | **部分** · 只有团队退役归档与容量镜像，无成员/任务板（S0） | **部分** · worker 会话池，不是团队编制（S1） | **部分** · 下属会话清单/路由，不是编制（S2） | **无**（S3） | **部分** · 成员复用 + 任务板纪律，无运行时（S4） | **部分** · 原生 team_task_* 放行（S5） | **有** · captain/members/mailbox/DAG/scheduler（S6） |
| 零依赖 | **有** · dependencies 为空，只用 Node 内置（S0 package.json） | **有** · dependencies: {}（S1） | **有** · dependencies: {}（S2） | **有** · dependencies: {}（S3） | **有** · dependencies: {}（S4） | **有** · 运行时依赖 {}，仅 peer（S5） | **有** · 运行时依赖 {}，peer 24 个宿主包（S6） |

> 矩阵读法：**「零依赖」已经是整个生态的基线，不构成差异化**；「有」也不是「更好」，而是「这条能力它做到了」。

## 4. 相同点（3–6 条）

1. **都是「提示词/工作法」层，不是新模型能力**：dsh-leader 注入合同（S0）；auto-orchestrator 注入 12 节方法论（S4）；outsourcing-expert 往 preset 注能力表（S3）；lead-mode 给 skill + 预设（[dsh-lead-mode](https://www.npmjs.com/package/dsh-lead-mode)）。差别只在注入口与硬度。
2. **都把「验收分离」写进方法**：我们的合同要求实现者不给自己签字（S0 SPEC §3.6）；leader-agent 有 leader 复核（S1）；expert-orchestrator 有独立评审门禁（[repo](https://github.com/mario841859784/dsh-expert-orchestrator)）；agent-teams 有 verification/review 质量门（S6）。
3. **都强调零运行时依赖**：见矩阵末行，六家全部 dependencies: {}。
4. **都支持/要求模型路由**：super-leader 按难度分模型（S2）、shirkit 面板 + 阶段覆盖（S5）、outsourcing 强制按任务选型（S3）、expert-orchestrator 专家名册（S6 同类）。
5. **都面向 DSH 0.2.x 新内核**（subagent 建成员、agent_teams、wait_agent），都在 2026-10~11 频繁发版。
6. **都在解决同一个真实痛点**：主模型聊着聊着亲自下场、上下文被工具输出撑爆、长任务没人盯。

## 5. 不同点（3–6 条）

1. **注入域不同**：我们只对**根会话**注入一次并跳过所有子代理/嵌套（S0）；auto-orchestrator 是**每轮、所有会话**（S4）；preset 类只在选定预设内生效（S2/S3）。前者省 token、防套娃；后者覆盖面更广、但每轮都付注入成本。
2. **执行边界不同**：我们明确「软拒 ≠ 沙箱、不摘工具、不改参数」（S0 边界节）；outsourcing-expert 在 harness 边界**硬拒**所有非管理工具（S3）；shirkit **硬收**读写/终端工具只放行 9 个管理动作（S5）。我们的边界更诚实，但也更「软」。
3. **合同可编辑性不同**：我们的合同文本外置 $DSH_HOME/dsh-leader/protocol.md，按 mtime+size 热读、改完下一轮生效；配置三层（cordis → config.json → 会话覆盖）（S0）；preset/skill 类要把话写进插件或 skill 文件，改完通常要重启。
4. **生命周期闭环不同**：唯一把「派活 → 审计 → 归档 → 可逆恢复 → 团队退役」串成一条线的是我们（S0）；多数竞品只管「派出去」，不管「收回来」。
5. **能力半径不同**：竞品是**编排套件 / 团队运行时**（worktree、巡检、看板、DAG、批量流水线）；我们是**合同 + 审计 + 回收的薄层**，不抢运行时。
6. **分发状态不同**：六家全部已上 npm、五家已进市场目录；我们 **npm 404、GitHub 404、目录无条目**——目前是「有设计、无分发」。

## 6. 人家有我们没有的

| # | 能力（谁有） | 是否值得吸收 | 优先级 | 实现代价 |
| --- | --- | --- | --- | --- |
| 1 | **模型路由随派活下发**（super-leader/shirkit/outsourcing：provider + model + reasoning_effort，按难度或阶段选型） | **值得，且最划算**：我们的 [ROUTE] 已经解析，只差把模型三件套变成合同必填并记账 | **P0** | 低：改 protocol.default.md + lib/route.js 解析 + audit 字段 + 设置页只读展示；1–2 天 |
| 2 | **硬工具门禁 / 工具可见性**（outsourcing 硬拒、shirkit 只放行 9 个工具） | **部分值得**：作为**可选 strict 模式**吸收，默认仍软拒；否则违背我们「不冒充物理限制」的定位 | **P1** | 中：接宿主工具可见性/拦截服务 + preset 兼容测试；3–5 天 |
| 3 | **后台巡检 + 纠偏**（shirkit：定时读子代理工作记录，卡壳时 send_message / interrupt_agent；0 模型额度） | **值得**：我们只有「静默计数」，没有「看它在干什么」 | **P1** | 中：读子代理会话事件 + 频控 + 摘要；3–4 天 |
| 4 | **持久任务板/台账**（leader-agent 看板、wjj SQLite、agent-teams DAG） | **值得但要做减法**：把 audit.jsonl 投影成只读看板即可，不引 SQLite | **P1** | 中：/leader board + 设置页表格 + 重启对账；2–3 天 |
| 5 | **重启对账**（shirkit：重启后核对工作树/委派/租约；super-leader 对照下属日志） | **值得**：我们状态文件简单，重启后 activeCount/中断 run 会失真 | **P1** | 低：启动时扫 audit + session-state，标记 interrupted；1 天 |
| 6 | **上下文收益量化**（billion-context 省 5×；super-leader 省 token 论证） | **值得**：我们宣称省上下文，却没有数字；接现成压缩器的指标即可 | **P1** | 低：读 session usage/cacheRead，/leader status 增 3 字段；1–2 天 |
| 7 | **Worktree 隔离 + 合并评审**（shirkit） | **不太值得自己做**：与「零依赖薄层」冲突，且宿主/其他插件已覆盖 | **P2** | 高：git 生命周期 + 冲突处理；≥1 周 |
| 8 | **批量/流水线 orchestrate**（shirkit 1–64×1–8） | **不值得**：这是编排器的活，不是合同层的活 | **P2** | 高：调度器 + 并发 + 重试 |
| 9 | **团队运行时**（agent-teams：roster/mailbox/DAG/scheduler/Web 工作台） | **不值得自造**：本机已装、官方也在做；我们只做只读接线 | **P2** | 极高 |
| 10 | **跨会话/跨项目 leader**（leader-agent 管多 session、super-leader 管所有会话） | **部分值得**：可以只做「只读索引 + 跳转」，不做派活 | **P2** | 高 |
| 11 | **分发：npm + 市场目录 + 英文 README/网站**（六家全有） | **必须吸收**：现在等于不存在 | **P0** | 低：发布 + 提交目录 + README 双语；1–2 天 |

## 7. 我们的差异化优势（3–5 条，均有证据）

1. **根会话单点注入 + 子代理/嵌套跳过**：不是「每轮对所有会话喊话」（S4），也不是「只在某个 preset 里生效」（S2/S3）。证据：README.md 行为节 + docs/SPEC.md §2/F1「根会话含合同，同工作区 14 个子代理会话全部不含」。
2. **合同文本外置、热更新、三层配置优先级**：$DSH_HOME/dsh-leader/protocol.md（mtime+size 缓存，改完下一轮生效）→ config.json（beta2 运行期层，原子写、优先于 cordis）→ 出厂兜底；/leader show 可随时打印当前生效文本。竞品把话写死在 preset/skill 里。
3. **调用级审计 + 诚实的软拒边界**：audit.jsonl 10 类事件、5MB×3 轮转；[ROUTE] 头缺失/切片冲突时 deny，但明说「不是沙箱、工具仍可见、模型可重试」。生态里要么不审计（S1/S3），要么直接硬收工具（S5）——**「可审计的软约束」是我们的生态位**。
4. **子代理回收闭环**：/leader close（archiveSession，可 unarchive）、reuseWindowMinutes 自动归档、teamArchiveOnRetire、session/disposed 归档；且参数解析不到时只记 degraded 不猜。竞品最多「释放槽位」（S1）或「复用 inactive」（S4/S5）。
5. **会话级开关 + 退化路径 + 设置页/HTTP API**：session-state.json 原子写；拿不到 session id 时写运行期全局并如实报 sessionScoped:false；设置页「Leader 合同」+ loopback API（方法白名单、64KB 限额）。这套「状态可解释」在竞品 README 里没有对应实现。

> 注意：**「零依赖」「提示词注入」「模型路由」都不是我们的独占优势**；独占的是「注入域 + 可编辑合同 + 可审计软拒 + 回收闭环」的组合。

## 8. 后续迭代建议（P0 → P2）

### P0-1 分发：先把「不存在」变成「可安装」
- **吸收什么**：六家的分发基本功（npm 包 + 市场目录 + 双语 README/截图）。
- **怎么落**：npm publish（当前 https://registry.npmjs.org/dsh-leader 404）；向 awesome-dsh-plugin 提目录（当前目录无条目）；README 补英文摘要与 3 张截图；repository 字段当前 404，需建公开仓或改指向。
- **验收信号**：npm view dsh-leader version 有值；dsh-plugin-catalog 下一版出现条目；dshmarket 能搜到并一键安装；README 首屏能看懂「只注入根会话」。

### P0-2 把 [ROUTE] 升级成「可路由的派活契约」
- **吸收什么**：super-leader/shirkit/outsourcing 的模型三件套（provider/model/effort）。
- **怎么落**：protocol.default.md 的 [ROUTE] 增加 model= 与 effort=；lib/route.js 解析并归一；audit.jsonl 的 dispatch 事件记三者；routeGate=enforce 下缺模型字段按配置决定是否 deny（默认只审计）。
- **验收信号**：单测覆盖「有/无 model」两条路径；真实会话 audit.jsonl 能看到 provider/model/effort；/leader status 汇总「本会话派活按模型分布」。

### P0-3 定位收紧：把「薄层」讲成卖点
- **吸收什么**：竞品的对比叙事（尤其 leader-agent 的「leader/worker」、auto-orchestrator 的「每轮注入」）。
- **怎么落**：README 增加一节「dsh-leader 不做什么」：不做 worktree、不做团队运行时、不做压缩、不硬收工具；并给一张与 leader-agent / auto-orchestrator / outsourcing-expert 的三行对比表。
- **验收信号**：新用户读 README 后能回答「它和 agent-teams 什么关系」；issue 里不再出现「能不能替代编排器」的重复提问。

### P1-1 Watchdog 升级为「活动摘要 + 建议」
- **吸收什么**：shirkit 的后台巡检（读子代理近况，卡壳时提示/纠偏，0 模型额度）。
- **怎么落**：subagent/start 与 end 已有，补「读子代理会话最近 N 条事件」的只读通道；超 silentMinutes 时在 audit.jsonl 记 watchdog，并在 /leader status 输出「疑似卡住 + 最后活动时间」；是否 send_message 纠偏保持人工/配置开关。
- **验收信号**：构造一个静默子代理，10 分钟内 status 出现告警；不新增模型调用（token 计数为 0）。

### P1-2 审计投影成看板 + 重启对账
- **吸收什么**：leader-agent 的项目看板、shirkit 的重启对账。
- **怎么落**：/leader board 从 audit.jsonl 聚合「派活/进行中/已回收/冲突」四列；启动时对比 session-state.json 与最后事件，标记 interrupted；设置页加只读表。
- **验收信号**：重启后 status.activeCount 不再包含已消失的子代理；board 能列出最近 20 条派活及其回收状态。

### P1-3 上下文收益量化
- **吸收什么**：billion-context 的「省 5×」叙事、super-leader 的「为什么省 token」。
- **怎么落**：从会话 usage 读 cacheRead/input/output，统计「根会话注入 token / 子代理回报 token / 压缩触发次数」；/leader status 增加 3 个字段；与已装 billion-context 共存，不重复造压缩。
- **验收信号**：一个含 3 个子代理的会话能报出「根会话占比」；数字与 dsh-context 面板对得上（误差可解释）。

### P2-1 严格模式（可选）
- **吸收什么**：outsourcing/shirkit 的硬门禁。
- **怎么落**：新增 strictTools 配置（默认关），开启后按会话隐藏写/终端工具，仅保留管理动作；文档明确「开启后不再是软约束」。
- **验收信号**：开启后根会话工具列表减少，关闭立即恢复；子代理不受影响。

### P2-2 团队编制只读接线
- **吸收什么**：agent-teams 的 roster/mailbox（不造运行时）。
- **怎么落**：只读 agent_teams_status / task board，投影到 /leader board 的「团队」页；退役归档继续走现有 teamArchiveOnRetire。
- **验收信号**：团队会话中 board 能看到成员与任务状态；不新增写操作。

## 9. 风险与未验证

| 项 | 状态 | 影响 |
| --- | --- | --- |
| https://github.com/feigo313/dsh-leader | GitHub API **404** | 无公开仓库 → 无法被搜索/收藏/提 issue，分发从零开始 |
| dsh-leader npm 包名 | **404（未占用）** | 好消息：名字还抢得到；坏消息：当前零安装量 |
| awesome-dsh-plugin 官网直连 | 30s 超时，未验证 | 目录内容以 npm 包 dsh-plugin-catalog@2026.1126.27880 为准 |
| 竞品「会话级开关/审计」细节 | 仅 README，**未读源码** | 矩阵中相关格已标「未验证/部分」，不当作确定结论 |
| 目录 downloads 字段 | 部分条目为 null | 不能把 null 当 0；本报告只在有值时引用 |
| docs/UI-SPEC.md 开头写「设置卡尚未实现」 | 与 client.js:420 已注册 settings.section 矛盾 | 内部文档漂移，建议本轮后修正（不在本次改动范围） |

---

### 附：一句话给决策者

> 这个赛道不缺「更重的编排器」，缺的是**可解释、可审计、可回收的根会话合同层**。dsh-leader 的差异化成立，但当前 **0 分发**；先把 npm/目录/README 做掉（P0），再把 [ROUTE] 变成模型路由契约（P0），最后用巡检摘要 + 审计看板 + 收益数字证明「薄层也有硬价值」（P1）。
