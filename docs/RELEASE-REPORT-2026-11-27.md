# 发布报告 · 2026-11-27 夜

## 一、结论

- **npm**：dsh-leader 已发 0.2.0 → 0.2.1 → 0.2.2，latest 指向 0.2.2；包名归 feigo313。
- **GitHub**：公开仓 https://github.com/feigo313/dsh-leader 已推 0.2.2（干净发布树，内部 docs 未公开），已带 dsh-plugin topic。
- **插件市场**：已提 PR https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/19151（只加 data/plugins/feigo313__dsh-leader.yml）。仓库年龄门 2026-11-28 00:01 (+08) 自动通过，之前 CI 会红，属预期。

## 二、本轮交付

| 版本 | 内容 |
| --- | --- |
| 0.2.1 | selfExecCheck（off/audit/enforce，默认 audit）宿主实现；合同新增第十一节；设置页排序前移+图标+插件详情页内嵌+自执行下拉+中英文案自适应；README 双语；180px 图标；CHANGELOG 补记 |
| 0.2.2 | README 事实修正（设置页确有开关、/leader status 示例 lines 29→73、文案语种自适应说明） |

## 三、证据

- 测试：npm test 160/160 全绿（0.2.0 基线 144，新增 16）；client.js node --check 通过。
- 独立验收：docs/VERIFY-SELFEXEC.md（结论 NEEDS_FIX → F1/F2/F3/F4/F7/F8 已修，160/160 复跑）。
- 客户端诊断：docs/CLIENT-DIAG.md（bundle 200/27KB、V8 code cache、localStorage 探针证明 apply/register/label 全通；根因是 settings.section order=40 排在滚动导航末尾）。
- 真机限制：当前宿主进程启动于 00:04，未加载 0.2.1 的 lib/*，所以设置页的 selfExecCheck 下拉会置灰并提示重启后生效；其余控件不受影响。

## 四、遗留与风险

1. **需重启一次**才加载 selfExecCheck 宿主半侧；重启后设置 →「Leader 合同」应排到第 2 位，插件详情页也有卡片。
2. **市场 PR 年龄门**：创建于 2026-11-26T16:01Z，阈值 1 天；CI 红约到 2026-11-28 00:01 (+08)，会自动重跑。
3. **GitHub 直连不稳定**：本轮 push 走 gh-proxy + gh token；直连 github.com 超时。
4. **误伤边界**：enforce 下连续读 3 个文件即拦（默认 audit 不拦）；已写进 design 文档。
5. **未真机点击验证**：设置页新顺序/图标/详情页卡片需重启后肉眼确认；不重启无法自证。

## 五、授权记录

- push：Boss 2026-11-26「你就可以先push」、2026-11-27「三端push只要你审计通过就直接推」。
- 市场投稿：Boss「三端push…直接推」；PR 已按此提交。
