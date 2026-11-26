# dsh-leader

给 DeepSeek Harness 的根会话主代理注入一份「Leader 合同」：主代理只做大管家（统筹/派活/验收），复杂任务必须开子代理；子代理与嵌套会话不注入，避免套娃。

## 通道

唯一通道是 `systemPrompt.section`，不碰工具权限、不 append 消息、不做 pre-step 拦截。

## 文本来源

1. `$DSH_HOME/dsh-leader/protocol.md`（用户覆盖，推荐改这份）
2. 包内 `protocol.default.md`（出厂兜底）

两份都按 mtime+size 缓存，改完下一轮生效，不用重启。

## 配置（cordis.patch.yml）

- `enabled`：默认 true
- `order`：默认 8000（排在 dsh-structured 9900 之前）

## 开发

```sh
npm test
```
