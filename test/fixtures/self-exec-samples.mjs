/**
 * self-exec 分类器快照样本（供 test/self-exec.snapshot.test.mjs 使用）。
 *
 * 口径：
 * - 样本只写真实工具调用形态（args 保留会被分类器读取的字段），不写占位符；
 * - golden 只锁 {classification, pathsCount, reasonKind}，完整路径串故意不入账
 *   （分类器改路径归一方式但路径数不变时，快照不应误报）；
 * - category 用于覆盖度校验：file-tools / shell-write / code-fs / dispatch / boundaries。
 *
 * 已知边界样本（unknown path、heredoc、字符串/注释、UNC、Windows 大小写、
 * read 豁免、mutation > run > read 互斥）放在 boundaries 或对应类别里，
 * 由 note 标出口径；改动分类器时请先确认这些口径是有意变化。
 */

export const SELF_EXEC_SAMPLE_CATEGORIES = Object.freeze([
  'file-tools',
  'shell-write',
  'code-fs',
  'dispatch',
  'boundaries',
])

export const selfExecSamples = [
  // ── 文件写工具：write / edit / multi_edit / apply_patch ──
  {
    id: 'file-write-single',
    category: 'file-tools',
    note: 'write 工具写单个源码文件',
    tool: 'write',
    args: {
      file_path: 'src/self-exec.js',
      content: "export const GATE_VERSION = 'v2.2'\n",
    },
  },
  {
    id: 'file-edit-single',
    category: 'file-tools',
    note: 'edit 工具改单个文件（old_string/new_string 形态）',
    tool: 'edit',
    args: {
      file_path: 'lib/config.js',
      old_string: "selfExecRunThreshold: 3",
      new_string: "selfExecRunThreshold: 3,",
    },
  },
  {
    id: 'file-multi-edit-two-files',
    category: 'file-tools',
    note: 'multi_edit 一次改两个文件（edits[] 嵌套路径）',
    tool: 'multi_edit',
    args: {
      edits: [
        { file_path: 'src/gate.js', old_string: 'return true', new_string: 'return false' },
        { file_path: 'test/gate.test.mjs', old_string: 'assert.equal(1, 1)', new_string: 'assert.equal(1, 2)' },
      ],
    },
  },
  {
    id: 'file-multi-edit-same-file',
    category: 'file-tools',
    note: 'multi_edit 两处编辑同一文件，只算 1 条路径',
    tool: 'multi_edit',
    args: {
      edits: [
        { file_path: 'src/self-exec.js', old_string: 'const A = 1', new_string: 'const A = 2' },
        { file_path: 'src/self-exec.js', old_string: 'const B = 1', new_string: 'const B = 2' },
      ],
    },
  },
  {
    id: 'file-apply-patch-two-files',
    category: 'file-tools',
    note: 'apply_patch 补丁正文更新两个文件（*** Update File 标记）',
    tool: 'apply_patch',
    args: {
      input: [
        '*** Begin Patch',
        '*** Update File: src/a.js',
        '@@',
        '-export const a = 1',
        '+export const a = 2',
        '*** Update File: src/b.js',
        '@@',
        '-export const b = 1',
        '+export const b = 2',
        '*** End Patch',
      ].join('\n'),
    },
  },
  {
    id: 'file-apply-patch-rename',
    category: 'file-tools',
    note: 'apply_patch 带 rename（*** Move to 目标也是被改路径）',
    tool: 'apply_patch',
    args: {
      input: [
        '*** Begin Patch',
        '*** Update File: src/old-name.js',
        '*** Move to: src/new-name.js',
        '@@',
        '-export const name = "old"',
        '+export const name = "new"',
        '*** End Patch',
      ].join('\n'),
    },
  },
  {
    id: 'file-apply-patch-git-diff',
    category: 'file-tools',
    note: 'apply_patch 收 git 风格 diff：diff --git 与 ---/+++ 文件头指向同一文件，只算 1 条',
    tool: 'apply_patch',
    args: {
      patch: [
        'diff --git a/src/app.js b/src/app.js',
        'index 1111111..2222222 100644',
        '--- a/src/app.js',
        '+++ b/src/app.js',
        '@@ -1 +1 @@',
        '-export const app = 1',
        '+export const app = 2',
      ].join('\n'),
    },
  },

  // ── shell 写盘：重定向 / tee / sed -i / cmd 与 pwsh / 包装器 ──
  {
    id: 'shell-redirect-build-log',
    category: 'shell-write',
    note: '构建输出重定向到日志文件（> 与 2>&1 同现）',
    tool: 'ops_bash',
    args: { command: 'npm run build > logs/build.log 2>&1' },
  },
  {
    id: 'shell-append-journal',
    category: 'shell-write',
    note: '追加写入（>>）',
    tool: 'ops_bash',
    args: { command: 'printf "%s" done >> notes/journal.md' },
  },
  {
    id: 'shell-tee-tsc',
    category: 'shell-write',
    note: '管道 tee 写日志',
    tool: 'ops_bash',
    args: { command: 'tsc --noEmit 2>&1 | tee reports/tsc.log' },
  },
  {
    id: 'shell-sed-in-place',
    category: 'shell-write',
    note: 'sed -i 原地改文件',
    tool: 'ops_bash',
    args: { command: 'sed -i "s/0.2.12/0.2.13/" package.json' },
  },
  {
    id: 'shell-rm-multi-target',
    category: 'shell-write',
    note: 'rm 一次删两个目录，各算一条路径',
    tool: 'ops_bash',
    args: { command: 'rm -rf build/cache tmp/out' },
  },
  {
    id: 'shell-cmd-del',
    category: 'shell-write',
    note: 'cmd /c del 带 /q 开关（cmd 方言，开关不算路径）',
    tool: 'ops_bash',
    args: { command: 'cmd /c del /q build\\old\\app.log' },
  },
  {
    id: 'shell-cmd-copy',
    category: 'shell-write',
    note: 'cmd /c copy 取目的地作为被改路径',
    tool: 'ops_bash',
    args: { command: 'cmd /c copy /y dist\\app.js dist\\app.bak.js' },
  },
  {
    id: 'shell-pwsh-del-alias',
    category: 'shell-write',
    note: 'pwsh 工具里的 del 别名（Windows 原生写法）',
    tool: 'pwsh',
    args: { command: 'del .\\tmp\\a.log' },
  },
  {
    id: 'shell-pwsh-set-content',
    category: 'shell-write',
    note: 'pwsh Set-Content -Path（cmdlet 写文件）',
    tool: 'pwsh',
    args: { command: 'Set-Content -Path .\\out\\state.txt -Value ok' },
  },
  {
    id: 'shell-sudo-env-rm',
    category: 'shell-write',
    note: 'sudo + env 赋值包装，解包后仍是 rm 写盘',
    tool: 'ops_bash',
    args: { command: 'sudo env FOO=1 rm -rf build/out' },
  },
  {
    id: 'shell-bash-c-copy',
    category: 'shell-write',
    note: 'bash -c 载荷里的 cp（包装器解包）',
    tool: 'ops_bash',
    args: { command: "bash -c 'cp src/a.js dist/a.js'" },
  },
  {
    id: 'shell-heredoc-body',
    category: 'shell-write',
    note: 'heredoc 正文里的 rm/fs 调用按数据处理，只算重定向目标',
    tool: 'ops_bash',
    args: {
      command: [
        "cat > notes/release.md <<'EOF'",
        '# Release notes',
        'rm -rf build/out',
        "fs.writeFileSync('fake.txt', 'x')",
        'EOF',
      ].join('\n'),
    },
  },
  {
    id: 'shell-unc-redirect',
    category: 'shell-write',
    note: '重定向到 UNC 共享路径（网络共享路径形态）',
    tool: 'ops_bash',
    args: { command: 'npm run build > \\\\server\\share\\logs\\build.log' },
  },
  {
    id: 'shell-git-apply',
    category: 'shell-write',
    note: 'git 写子命令按变更类计（路径静态不可解析 → 0 条，仍不是 run）',
    tool: 'ops_bash',
    args: { command: 'git apply patches/self-exec.patch' },
  },

  // ── run_code / 代码工具里的 fs 写盘 ──
  {
    id: 'code-fs-writefile',
    category: 'code-fs',
    note: 'run_code 里 fs.writeFile（点号形式）',
    tool: 'run_code',
    args: {
      code: [
        "const fs = await import('node:fs')",
        "await fs.writeFile('notes/a.txt', 'ok')",
      ].join('\n'),
    },
  },
  {
    id: 'code-fs-promises',
    category: 'code-fs',
    note: 'run_code 里 fs.promises.writeFile',
    tool: 'run_code',
    args: {
      code: [
        "const fs = await import('node:fs')",
        'const data = { ok: true }',
        "await fs.promises.writeFile('build/out.json', JSON.stringify(data))",
      ].join('\n'),
    },
  },
  {
    id: 'code-fs-bracket',
    category: 'code-fs',
    note: "run_code 里 fs['writeFile']（方括号成员）",
    tool: 'run_code',
    args: { code: "await fs['writeFile']('reports/summary.txt', text)" },
  },
  {
    id: 'code-fs-bracket-concat',
    category: 'code-fs',
    note: "方括号成员名由字符串拼接（fs['write' + 'File']），先折叠再识别",
    tool: 'run_code',
    args: { code: "await fs['write' + 'File']('reports/concat.txt', text)" },
  },
  {
    id: 'code-fs-require-dot',
    category: 'code-fs',
    note: "require('node:fs') 后直接点号调用写 API",
    tool: 'run_code',
    args: { code: "require('node:fs').writeFileSync('tmp/probe.txt', 'ok')" },
  },
  {
    id: 'code-fs-unknown-env',
    category: 'code-fs',
    note: '写目标来自 process.env：判 mutation 但路径未知（0 条）',
    tool: 'run_code',
    args: { code: 'fs.writeFileSync(process.env.OUT, data)' },
  },
  {
    id: 'code-fs-bracket-dynamic',
    category: 'code-fs',
    note: '方括号成员名是变量、首参也是变量：仍判 mutation，路径 0 条',
    tool: 'run_code',
    args: {
      code: [
        "const method = 'writeFileSync'",
        'fs[method](process.env.OUT, data)',
      ].join('\n'),
    },
  },
  {
    id: 'code-fs-eval-dynamic',
    category: 'code-fs',
    note: 'eval 字符串里的写盘 API：保守判 mutation，不解析运行期路径',
    tool: 'run_code',
    args: { code: "eval(\"fs.writeFileSync('tmp/eval.txt', 'x')\")" },
  },
  {
    id: 'code-fs-python-write-text',
    category: 'code-fs',
    note: 'python 代码工具 Path(...).write_text 同口径',
    tool: 'python',
    args: {
      source: [
        'from pathlib import Path',
        'Path("out/report.txt").write_text("ok", encoding="utf-8")',
      ].join('\n'),
    },
  },
  {
    id: 'code-fs-read-only',
    category: 'code-fs',
    note: '只读 fs API 不判 mutation，整次调用算 run',
    tool: 'run_code',
    args: {
      code: [
        "const fs = await import('node:fs')",
        "const text = fs.readFileSync('README.md', 'utf8')",
        'return text.length',
      ].join('\n'),
    },
  },
  {
    id: 'code-fs-string-mention',
    category: 'code-fs',
    note: '普通字符串里提到 fs.writeFileSync 不算写盘（整次算 run）',
    tool: 'run_code',
    args: {
      code: [
        `const snippet = "fs.writeFileSync('fake.txt', 'x')"`,
        'console.log(snippet)',
      ].join('\n'),
    },
  },
  {
    id: 'code-fs-comment-mention',
    category: 'code-fs',
    note: '注释里提到 fs.rmSync 不算写盘（整次算 run）',
    tool: 'run_code',
    args: {
      code: [
        "// fs.rmSync('build', { recursive: true })",
        "console.log('dry run')",
      ].join('\n'),
    },
  },

  // ── run_code 字面派活 / 派活工具 ──
  {
    id: 'dispatch-run-code-subagent',
    category: 'dispatch',
    note: 'run_code 里字面调用 tools.subagent（载荷派活，不占 run 窗口）',
    tool: 'run_code',
    args: {
      code: [
        "const result = await tools.subagent({ description: 'impl snapshot', prompt: 'write the fixture' })",
        'return result',
      ].join('\n'),
    },
  },
  {
    id: 'dispatch-run-code-team-create',
    category: 'dispatch',
    note: 'run_code 里字面调用 tools.agent_teams_create',
    tool: 'run_code',
    args: {
      code: [
        "const team = await tools.agent_teams_create({ name: 'snapshot-team', description: 'self-exec snapshot' })",
        'return team',
      ].join('\n'),
    },
  },
  {
    id: 'dispatch-run-code-bracket',
    category: 'dispatch',
    note: "方括号字面派活 tools['subagent_fork']",
    tool: 'run_code',
    args: {
      code: [
        "const result = await tools['subagent_fork']({ description: 'review', prompt: 'review the fixture' })",
        'return result',
      ].join('\n'),
    },
  },
  {
    id: 'dispatch-run-code-with-write',
    category: 'dispatch',
    note: '同一载荷既写盘又派活：mutation 优先（写盘不能被派活洗白）',
    tool: 'run_code',
    args: {
      code: [
        "fs.appendFileSync('logs/dispatch.log', 'go')",
        "await tools.subagent({ description: 'impl', prompt: 'do work' })",
      ].join('\n'),
    },
  },
  {
    id: 'dispatch-run-code-string-mention',
    category: 'dispatch',
    note: '字符串里提到 tools.subagent 不算派活（整次算 run）',
    tool: 'run_code',
    args: {
      code: [
        `const plan = "await tools.subagent({ description: 'x', prompt: 'y' })"`,
        'console.log(plan)',
      ].join('\n'),
    },
  },
  {
    id: 'dispatch-tool-direct',
    category: 'dispatch',
    note: '直接调用 subagent 工具本身',
    tool: 'subagent',
    args: { description: 'impl snapshot tests', prompt: 'write the fixture files' },
  },

  // ── 已知边界：read 豁免 / 其他工具 / 互斥 / 平台差异 ──
  {
    id: 'boundary-read-tool',
    category: 'boundaries',
    note: 'read 工具带 file_path 也不判 mutation（read 免费）',
    tool: 'read',
    args: { file_path: 'lib/self-exec.js' },
  },
  {
    id: 'boundary-ops-read-files',
    category: 'boundaries',
    note: 'ops_read_files 多文件只读，不计数',
    tool: 'ops_read_files',
    args: {
      files: [
        { path: 'lib/self-exec.js', limit: 80 },
        { path: 'test/self-exec.test.mjs', limit: 40 },
      ],
    },
  },
  {
    id: 'boundary-ops-grep',
    category: 'boundaries',
    note: 'ops_grep 只读检索，不计数',
    tool: 'ops_grep',
    args: { pattern: 'classifySelfExec', path: 'lib', outputMode: 'content', limit: 20 },
  },
  {
    id: 'boundary-other-tool',
    category: 'boundaries',
    note: '既非读写也非运行的工具落 other（不计数）',
    tool: 'weather',
    args: { location: 'Shanghai', days: 3 },
  },
  {
    id: 'boundary-windows-case-dedupe',
    category: 'boundaries',
    note: 'Windows 路径按大小写折叠：同一文件两种拼写只算 1 条',
    tool: 'multi_edit',
    args: {
      edits: [
        { file_path: 'C:\\Repo\\SRC\\App.JS', old_string: 'a', new_string: 'b' },
        { file_path: 'c:\\repo\\src\\app.js', old_string: 'c', new_string: 'd' },
      ],
    },
  },
  {
    id: 'boundary-quoted-redirect',
    category: 'boundaries',
    note: '引号里的 > 不是重定向（整次算 run）',
    tool: 'ops_bash',
    args: { command: 'echo "a > b"' },
  },
  {
    id: 'boundary-unknown-redirect',
    category: 'boundaries',
    note: '重定向目标是 shell 变量：判 mutation，路径 0 条',
    tool: 'ops_bash',
    args: { command: 'echo hi > $OUTPUT' },
  },
  {
    id: 'boundary-readonly-shell',
    category: 'boundaries',
    note: '只读 shell 命令（git status）算 run，不算 mutation',
    tool: 'ops_bash',
    args: { command: 'git status --short' },
  },
  {
    id: 'boundary-terminal-send',
    category: 'boundaries',
    note: 'terminal_send 静态看不见内容，只按 run 计',
    tool: 'terminal_send',
    args: { text: 'npm test', submit: true },
  },
]
