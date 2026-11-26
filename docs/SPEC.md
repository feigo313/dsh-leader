# SPEC · dsh-leader

## 1. Boss 原始口径（2026-11-26）

> 每个工作区新建 session 的主 agent = leader；leader 负责统筹全局、制定计划、审计、编排，只扮演项目大管家；所有我发布的任务命令，leader 要开本 session 的子 agent 去做（agent teams 或 agent 编队）；简单问题可以自己直接处理，复杂问题一定是拉子 agent 而不是自己。目的是上下文窗口与子 agent 复用。

口径里明确承认「角色/职责比较笼统」，因此下面 2 节是我补的定义，必须经 Boss 确认才算数。

## 2. 已实现功能（v0.1.0）

| 功能 | 实现 |
| --- | --- |
| 根会话注入 | systemPrompt.section，order 8000 |
| 子代理跳过 | 按 header.origin / delegationDepth / parentSession(Id) 判定 |
| 文本外置 | $DSH_HOME/dsh-leader/protocol.md，改完即生效 |
| 出厂兜底 | 包内 protocol.default.md |
| 开关/顺序 | config.enabled / config.order |
| fail-open | 读文件或求值异常一律返回空串 |

## 3. 我补的、Boss 没定义的（待确认）

1. **复杂度门槛**：≥2 文件 / ≥3 次工具调用 / 可并行分支 / >200 行 / 交付物>1；否则自己做。
2. **派活形态映射**：单点→subagent；并行→一条消息多 subagent；长任务/复用→agent teams；继承上下文→subagent_fork。
3. **派活必填五项**：目标、输入、产出格式与路径、验收标准、写入范围（不重叠）。
4. **复用纪律**：优先 send_message 追加给已有子代理，稳定命名，不重复新建。
5. **上下文纪律**：子代理只回结论+证据，不回过程。
6. **验收分离**：实现者不给自己签字，另起 reviewer 或主代理复核。
7. **例外条款**：紧急止血 / 独占上下文 / 子代理不可用 / 派活成本更高 → 可直接做，但需一句说明。
8. **反绕过**：不许「先做完再总结」。
9. **不向子代理注入**：防止子代理继续套娃。

## 4. 未做（v0.2 候选）

- UI 设置页（开关 / 门槛 / 文案）
- /leader 命令（本会话开关、查看当前文本）
- 每工作区覆盖（workspace 级 protocol）
- 门槛可配置化（目前写在文本里，模型自己判断）

## 5. 验收

- 单元测试：根会话注入、子代理/嵌套跳过、开关、order。
- 集成：宿主加载后，根会话 system prompt 应出现「Leader 合同」；子代理不应出现。
