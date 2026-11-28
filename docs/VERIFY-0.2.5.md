> **已作废 / OBSOLETE (2026-11-28):** Historical record describes removed default-model takeover / dispatch gates. Do not implement from it. 本文为历史记录，描述的是被删除的默认模型接管 / 派活门禁实现，勿据此实现。

# 独立验收：dsh-leader 0.2.5（HEAD c1d9a73）

- 验收人：verify-025（子代理，只读；唯一写入 = 本文件）。日期：2026-11-27。
- 基线：HEAD `c1d9a73`（0.2.5）。`git diff HEAD -- index.js lib package.json test` 为空——探针读到的逻辑与 HEAD 逐字相同（工作树另有 5 个未提交改动，见 N4）。
- 结论：**PASS**。三项修复逐条复现「修复前失败 / 修复后通过」，213 测试全绿，回归面无退化；新增 2 个低危观察项（N1/N2），均不构成闸门绕过。

## 1. 自跑证据

| 项 | 命令 | 结果 |
|---|---|---|
| 全量测试（工作树 ×2） | `npm test` | tests 213 / pass 213 / fail 0 / exit 0（925ms、924ms） |
| 全量测试（HEAD 隔离副本） | `git archive HEAD \| tar -x -C …/head && cd head && node --test test/*.test.mjs` | 213 / 213 pass / 0 fail（932ms） |
| 语法检查 | `node --check index.js`、`node --check client.js` | INDEX_OK、CLIENT_OK（HEAD 副本） |
| 旧版对照 | `git show HEAD~1:lib/self-exec.js > …/old-self-exec.mjs` | 1225 行；新旧两份同时 import 跑同一用例表 |

探针在 `C:/Users/MYCAIGC/tmp/verify-025/`（不入库）：`probe-{a,b,c,d,e}.mjs` 直接 import 真实 `index.js` / `lib/self-exec.js`；c/d 用真实 `createLeaderRuntime` + fake workspaceRegistry，不引用仓库测试代码。

## 2. a) Windows 写命令（F1）

`node probe-a.mjs` → 39 例 **0 失败**；同一份用例喂旧版 **24 例 MISS**，证明修复前确实漏判。
- 命中（新版 / 旧版）：`del|erase|copy|move|ren|rename|md|rd`（旧 MISS）、`-Path/-LiteralPath/-Destination/-NewName`（旧 MISS）、`del a b` 多目标（旧 MISS）、`cmd /c del|erase|copy|move|ren|md|rd`（旧 MISS）、`cmd /c del "a b.txt"`（旧 MISS）、`pwsh -Command "del …"`（旧 MISS）。
- 旧版已命中、不算新增：`rmdir`（旧走 POSIX all-target）、`cmd /c type … > f` 与 `cmd /c echo … > f`（重定向由 extractRedirects 处理）、`Copy-Item`/`Remove-Item` 全名。
- 只读豁免（新=旧=MISS）：`Get-Content` / `dir` / `type` / `Get-ChildItem` / `Get-Item` / `Test-Path` / `Select-String` / `echo hi` / `cmd /c type` / `cmd /c dir`。

## 3. b) 拼接成员（F3）

`node probe-b.mjs` → 15 例 0 失败；旧版 8 例 MISS（正好是全部拼接写方法）。
- 命中：`fs['write'+'File']`、`fs['wr'+'ite'+'FileSync']`、`fs["append"+"File"]`、`fs.promises['write'+'File']`、`fs['rm'+'Sync']`、`fs['open'+'Sync']('a','w')`、`fs['cre'+'ateWriteStream']`；路径取第一个字面量实参。
- 豁免：`fs['read'+'File']`、`fs['stat'+'Sync']`、`fs.readFile`、`fs.statSync`、`fs.existsSync`。
- 变量拼接：`fs['write'+suffix]('a.txt')` → 1 条 `a.txt`；目标也动态 → `paths=[]`，tracker 实测折算 **1 条「(未识别路径)」**、`distinctPaths` +1，不猜方法名。

## 4. c) 归档幂等（F2）

`node probe-c.mjs` → 4 组 28 断言全 PASS（真实 setTimeout；registry 只记调用）。
1. `reuseWindowMinutes=0` 自动归档 → host 1 次（`stopActivity:true`）；随后 `close --idle` → 仍 1 次、报「已归档空闲子代理 0 个」、`archivedCount=1`、audit archive 1 条；再 `close child-1` → 「已归档过」且不调 host；同 id 重新 start/end → 再归档 1 次（新一轮不误去重）。
2. 窗口 600ms：`close child-2` 后等 750ms，host 仍 1 次，audit 仅 1 条且 `trigger=command`（挂起 timer 已撤销）。
3. 启动扫描：预置 2 条 persisted runs → 扫 2 条；再 `archiveChild` → `deduped:true` 不调 host；再 persistedOnly 扫描 → 0；`runs.json` 变 `[]`。
4. 并发：两次 `archiveChild` 同时进入（host 被 gate 挂住）→ `archiveSession` 只 1 次；第二个 `deduped:true`；`archivedCount=1`；audit 1 条。

## 5. 回归面

`node probe-d.mjs`（0 失败）与 `node probe-e.mjs`（对抗用例 0 失败）。
- read-run enforce：read×2 allow → 第 3 次 deny（reason 指 selfExecReadRun=enforce）→ 第 4 次仍 deny；`header.origin=subagent` 4 次全 allow；派活放行后 4 次全 allow。
- dispatch 默认模型：声明+args 一致 allow；声明≠默认 deny；缺声明 deny；声明对而 args 缺 model/effort deny；`subagent_fork` 无 model 参数 allow；注入含「【派活默认模型】… model=iq3_s effort=high」。
- teamNotice：探测 unavailable → 静态回退句；service `isEnabled=false` → 指定英文行（无回退句）；true → 不注入；`teamNotice=off` → 不注入。
- 设置页（HEAD `client.js` 静态）：3 个内容块（summary / 总开关 / 子代理默认模型，HEAD client.js:546 / :500 / :503）+ settings header（:538）；`textarea`=0、`flexGrow`=0、`height:100%`=0、合同正文渲染=0；`page` 样式 :179 为 `alignSelf:"flex-start"` + `maxWidth:760`，无纵向拉伸。
- 0.2.5 的 CHANGELOG.md / CHANGELOG.zh.md 均有对应条目（项目双语规则满足）。

## 6. 新 bug / 观察项

- **N1（P3，低）** 别名只有开关、没有目标时算「1 条未知变更」（旧版 MISS）：`del /q`、`rd /s /q`、`md`、`del` → `mutating=true paths=[]`，tracker 计 1 条「(未识别路径)」。file `lib/self-exec.js:974-982`（别名分支无条件 return true）。复现：`node probe-e.mjs` 的 EDGE 行。实际这些命令必报错，闸门影响≈0；同口径的「解析不出路径 = 1 条」是 0.2.3 起的既定设计。修法（可选）：`declared` 与 `positionals` 都为空时 `return false`。
- **N2（P3，低；审计保真）** `Rename-Item -Path a -NewName b` 记录路径由旧版「源 a」变成「目的 b」；`move`/`ren` 两个版本都只记一个路径，源路径不记。file `lib/self-exec.js:956-968`。复现：`node probe-e.mjs` INFO 行（new=`["notes/b.txt"]` / old=`["notes/a.txt"]`）。mutation 路径只进计数与审计、不进 scope 冲突，故无闸门绕过。修法（可选）：move/rename 同时 push 源与目的地。
- **N3（信息）** 已归档集合上限 200（`index.js:201`、`:771-777`），超限淘汰最早；被淘汰的 id 再 close 会重新调一次宿主。属代码注释声明的容量取舍。
- **N4（流程，非产品 bug）** 验收时工作树有 5 个未提交改动：`README.md`、`README.zh.md`、`client.js`、`protocol.default.md`、`protocol.zh.md`（含 protocol 新增 1b「Never idle」、client 改为 full-bleed 布局）。逻辑文件与 HEAD 一致，本报告结论按 HEAD；提交前需把这些改动并入或另立版本。

## 7. 复现清单

```
cd C:/Users/MYCAIGC/tmp/verify-025
node probe-a.mjs && node probe-b.mjs && node probe-c.mjs && node probe-d.mjs && node probe-e.mjs
```
`old-self-exec.mjs` 由 `git show HEAD~1:lib/self-exec.js` 生成；`head/` 是 `git archive HEAD` 的隔离副本。
