# dsh-leader 项目约定

## 文档国际化（Boss 2026-11-27 定，项目级硬规则）

- **英文为主**：所有对外文档以英文为主版本，中文为对照版本。
- **三端一致**：GitHub 仓库、npm 包、插件市场条目的文案同一口径，英文优先。
- **双语文件对**：
  - `README.md`（英文，npm 默认展示）↔ `README.zh.md`（中文），两文件顶部互相切换。
  - `CHANGELOG.md`（英文）↔ `CHANGELOG.zh.md`（中文）。
  - 市场条目 `description.en` / `description.zh` 同时给。
- **更新日志**：每个版本英文条目写 `CHANGELOG.md`，同一提交内补 `CHANGELOG.zh.md`；两版条目一一对应，不各写各的。
- 新增/修改文档时，双语必须同一次提交完成，禁止只更新其中一版。
- 代码注释可以中文，但用户可见字符串（设置页、错误提示、README 示例）英文优先，并按宿主语言提供中文。

## 文档同步纪律（Boss 2026-11-30 定）

- 改 `README.md` / `README.zh.md` 后，必须在**同一提交**内用 node 脚本重写 `package.json` 的 `readme` 字段（JSON 正确转义）；否则 npmjs 页仍是旧文。
- 默认值或门控行为改动，必须同一提交内同步三处：`README.md` + `README.zh.md`、市场条目 `docs/market-entry.yml`、双语 `CHANGELOG.md` + `CHANGELOG.zh.md`。

## 项目现状

- 接手、发版或改门禁前先读 `.context/CONTEXT.md`：当前版本与三端发布状态、0.5.3–0.5.7 变化、宿主兼容口径、本机运行态与已知遗留。该文件随版本更新，本文件只保留长期规则。

## 工程纪律

- 仓库 `G:\dsh-leader`；只动本项目文件；`npm test` 必须绿。
- 不 push / tag / publish，除非 Boss 明确授权。
- 改 `protocol.default.md` 或配置要重启；`$DSH_HOME/dsh-leader/protocol.md` 热更新。
