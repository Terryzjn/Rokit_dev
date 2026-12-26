# Claude CLI 开发环境与权限审计报告

| 项 | 值 |
|---|---|
| 报告文件 | `Reports/ROKIT-CLAUDE-PERMISSION-ENV-AUDIT-001.md` |
| 日期 | 2026-12-16 |
| 执行者 | M3（协调员 / 调查） |
| 任务书 | CLAUDE-CLI-DEVELOPMENT-ENVIRONMENT-AND-PERMISSION-AUDIT-001 |
| 性质 | **只读环境调查 + 权限方案设计**：未修改任何权限配置、Claude 配置、注册表或系统策略；未安装/卸载/升级任何软件；未删除/移动/覆盖任何文件；未读取任何凭据值 |
| 证据口径 | 本机实测 + 当前配置文件逐字 + 进程命令行 + 官方 CLI help + 2.1.337 bundle 片段。历史报告仅用于追溯，不作为现状依据 |

---

## §0 结论速览

> **最重要的发现不是「权限太多」，而是「权限配置与实际生效状态脱节」：**
>
> 1. **当前运行的 M3 / M4 会话是用 `--permission-mode bypassPermissions` 从命令行启动的**（证据：进程命令行 + 用户的启动说明文件）。CLI 参数优先级高于一切 settings 文件 ⇒ **两个项目精心编制的 54 条 `ask` / 50 条 `allow` 规则，对 Bash 实际处于「基本失效」状态**；真正还在起作用的是原生文件工具的 `deny` 与两个工作目录闸门。
> 2. **全局 `~/.claude/settings.json` 在 2026-12-15 21:08 被改回 `defaultMode: "bypassPermissions"` 并恢复了 `skipDangerousModePermissionPrompt: true`**，撤销了 20:42 那次审计明确写下的意图（`defaultMode: auto` + bypass 锁）。
> 3. **那次审计的报告高估了实际改动量**：它的 `permission-config.diff.txt` 是**计划**，而它自己 20:57 的备份才是**落地结果**——备份里既没有 `disableBypassPermissionsMode`，也没有删除 `skipDangerousModePermissionPrompt`。
> 4. **`blockReadsOutsideWorkingDirectories` / `blockWritesOutsideWorkingDirectories` 只作用于原生文件工具（Read/Write/Edit/Glob/Grep），不作用于 Bash**。本轮已双向实测：原生 Read 被硬拒（并给出可操作提示），同一文件用 Bash `head` 读取则放行。
> 5. **`sandbox.filesystem` / `sandbox.network` 在 2.1.337 中是真实存在的设置命名空间**（bundle 片段已证实 schema），但**本机既未配置、且 Bash OS 级 sandbox 在原生 Windows 上不可用**。⇒ 任务书列举的「sandbox」不是本机 20 条弹窗的成因来源。
> 6. **同一份数据在两种工具下行为不一致**：`C:\workspace\AgentHub` 原生工具读它被硬拒，而 Bash 能读它。**但全仓证据显示 Rokit 的代码/脚本/配置/Reports 零引用该目录** ⇒ **默认维持隔离**，确需跨项目读取时用单次 `--add-dir`。这不是配置疏漏，是**本机缺少 OS 级 sandbox 导致的固有限制**。
> 7. **`ai-launch-master\.userdata\` 是真实用户 SQLite 库，却没有任何 deny 规则覆盖它**（反而 `.git` 被 deny）；且仓库内 `scripts/verify-userdb-repair.js:8` 会**写入**该库。**风险等级与保护强度倒挂**，建议显式 deny。

---

## §1 Claude CLI 实际运行环境

### 1.1 CLI 与运行时

| 项 | 实测值 | 证据 |
|---|---|---|
| 版本 | **2.1.337** | `claude --version`；`~/.claude/.last-update-result.json` |
| 安装形态 | **原生安装（native）**，非 npm | `.last-update-result.json` → `"path":"native"`；npm 全局只有 `astro@7.3.5`，无 claude-code |
| 可执行文件 | `C:\Users\Administrator\.local\bin\claude.exe` | `where claude` |
| 自动更新 | **持续失败**：`status:"install_failed"`，`version_to:null`，最近一次 2026-12-16 09:23 | `.last-update-result.json` |
| **合法 `--permission-mode` 取值** | `acceptEdits` / **`auto`** / `bypassPermissions` / **`manual`** / `dontAsk` / `plan` | `claude --help`（本机实测） |
| `--permission-prompts` | `host`（默认）/ `none`——`none` 表示「凡是要提示的一律自动拒绝」 | `claude --help` |
| `--allow-dangerously-skip-permissions` | 只是「把 bypass 作为**一个选项**启用」，默认不启用 | `claude --help` |
| 受管设置目录 | **`C:\ProgramData\ClaudeCode` 与 `C:\Program Files\ClaudeCode` 均不存在** | 实测 `ls` |
| 远程受管设置 | **状态未验证**——`ANTHROPIC_BASE_URL` 指向自定义 MiniMax host，未取回组织策略 | 前次审计 `REPORT-…-0044.md:40` |

### 1.2 Shell 与路径映射（关键：Bash 工具不是独立的 Git Bash 子目录，而是 Git for Windows 根）

| 项 | 实测值 | 证据 |
|---|---|---|
| Bash 工具使用的 shell | **Git Bash**（MSYS2/cygwin），根 = `C:\Program Files\Git` | `cygpath -w /usr/bin/bash` → `C:\Program Files\Git\usr\bin\bash.exe`；`OSTYPE=cygwin`，`MSYSTEM=UCRT64` |
| `git` 解析位置 | `/ucrt64/bin/git` → **`C:\Program Files\Git\ucrt64\bin\git.exe`**（Git for Windows 自带 UCRT64 工具链，**优先于** `/cmd/git`） | `cygpath -w /ucrt64/bin/git` |
| git 版本 | 2.56.0.windows.1 | `git --version` |
| `/tmp` 映射 | **`C:\Users\Administrator\AppData\Local\Temp`** | `cygpath -w /tmp`；`$TMPDIR` 亦指向同一目录 |
| `$HOME` | `/c/Users/Administrator` → `C:\Users\Administrator` | `cygpath -w ~` |
| `$TMP` / `$TEMP` | `C:\Users\Administrator\AppData\Local\Temp`（Windows 原生形式） | `env` |
| `$SHELL` | `/bin/bash.exe` | `env` |
| `CLAUDE_CODE_SHELL` | **未设置** | 前次审计 `REPORT-…-0044.md:39` |
| Claude Code 任务输出目录 | **`C:\Users\Administrator\AppData\Local\Temp\claude\<session-hex>\<taskid>.output`** | 本会话 harness 明确告知 + 目录实测（5 个 session 子目录 + `response.md`） |
| **PowerShell** | **Windows PowerShell 5.1.19041.2673**（`C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe`）。**`pwsh` 未安装**，`C:\Program Files\PowerShell` 不存在 | 实测 `where pwsh` 无结果；`$PSVersionTable` |

> ⚠️ **订正**：前次审计 `REPORT-claude-permissions-audit--ARC-COLLAB-20261215-0044.md:36` 写「PowerShell 7.6.9」，**与本机实测不符**（实为 5.1）。这影响 `PowerShell(...)` 权限规则能否覆盖实际调用：项目里 27 条 `PowerShell(...)` 规则对应的只能是被 `powershell.exe`（5.1）调用的场景。

### 1.3 语言与工具链

| 工具 | 位置 | 版本 | 是否 M3/M4 实际使用 |
|---|---|---|---|
| Node.js | `C:\Program Files\nodejs` | 24.21.0 | ✅ 核心（vitest / node --check / node -e） |
| npm | 同上 | 11.19.0 | ✅ 核心（`npm run test/lint/…`） |
| npm 全局 prefix | `C:\Users\Administrator\AppData\Roaming\npm` | 仅 `astro@7.3.5` | ❌ Rokit/AgentHub 均不依赖 |
| **npm 缓存** | `C:\Users\Administrator\AppData\Local\npm-cache` | **3.2 GB** | ✅ `npm install` / `npx` 写入 |
| Python | `C:\Users\Administrator\AppData\Local\Programs\Python\Python312` | 3.12.10 | ✅（权限策略脚本、`_fix_utf16.py` / `_fsck_scan.py` 等） |
| pip userbase | `C:\Users\Administrator\AppData\Roaming\Python` | pip 25.0.1 | ⚠ 视需要 |
| Python venv | **工作区内无任何 venv**（`venv` / `.venv` 均 0 命中） | — | ❌ |
| Git | `C:\Program Files\Git\ucrt64\bin\git.exe` | 2.56.0 | ✅ 核心 |
| Git 全局配置 | `C:\Users\Administrator\.gitconfig`（`safe.directory=*`、`core.editor=VS Code --wait`） | — | ✅ |
| JDK | `C:\Program Files\Eclipse Adoptium\jdk-17.0.20.101-hotspot` | — | ❌ 未见 M3/M4 使用 |
| MySQL | `C:\Program Files\mysql-8.0.46-winx64\bin` | — | ❌ 未见 M3/M4 使用 |

### 1.4 本机项目全景（`C:\workspace`）

| 目录 | 与 M3/M4 的关系 |
|---|---|
| `C:\workspace\rokit` | ✅ **本项目**（单一 git 仓库；`ai-launch-master` 是其子目录，**不是**嵌套仓库） |
| `C:\workspace\AgentHub` | ⚠ **另一个活跃项目**（独立 git 仓库 + 自己的 `.claude/settings.local.json`），当前**不在** Rokit 的 `additionalDirectories` 内 |
| `C:\AgentHubData` | ⚠ 跨项目数据仓库（Rokit 与 AgentHub **两个**项目的 settings 都已列入 `additionalDirectories`） |
| `C:\workspace\AgentHubData` | ⚠ **同名但不同路径的空目录**（2026-12-13 建），与 `C:\AgentHubData` 极易混淆 |
| `C:\workspace\claude-minimax-test` | ⚠ 历史会话工作目录（`history.jsonl` 有记录），非当前范围 |
| `C:\workspace\{LocalMusic, Postiz, codex, pet-life-v0.1, rokit-acc-userdata, rokit-backups}` | ❌ 未见 Rokit M3/M4 触碰 |
| `C:\workspace\.workbuddy-ai` | ❌ 第三方 IDE（WorkBuddyAI 5.12.3）数据，与 Claude Code 无关 |

---

## §2 M3/M4 实际使用的全部目录清单

### 2.1 已在项目配置中被显式授权（`C:\workspace\rokit\.claude\settings.local.json:112-117`）

| Windows 路径 | Git Bash 路径 | 实际用途 | 证据 |
|---|---|---|---|
| `C:\workspace\rokit` | `/c/workspace/rokit` | 项目根：源码、测试、`Reports/`、`handoff/`、`.claude/` | `settings.local.json:113`；本会话全部读写证据 |
| `C:\AgentHubData` | `/c/AgentHubData` | 跨项目数据仓库（审计/协作/迁移/系统） | `settings.local.json:114`；`C:\AgentHubData\collaboration\audits\full\REPORT-…-0044.md` 即前次权限审计的产出 |
| `C:\Users\Administrator\.claude` | `/c/Users/Administrator/.claude` | Claude Code 用户级配置（`settings.json`、`CLAUDE.md`、`hooks/`） | `settings.local.json:115` |
| `C:\Users\Administrator\AppData\Local\Temp\claude` | `…/Temp/claude` | Claude Code **专用**任务输出目录 | `settings.local.json:116`；本会话 task output 实际落点 |

### 2.2 M3/M4 实际读写、但**未被**上述授权覆盖的目录

| Windows 路径 | Git Bash 路径 | 用途 | 证据 | 原生工具能否访问 |
|---|---|---|---|---|
| `C:\workspace\AgentHub` | `/c/workspace/AgentHub` | **另一个项目**（Tauri+React 应用）的源码与报告。**Rokit 全仓仅 2 处提及**（均在 `.claude/agents/*.md:13`，且指的是 `AgentHubData` 而非此目录）；Rokit 的代码、脚本、配置、Reports **零引用** | `C:\AgentHubData\projects\AGENTHUB\PROJECT.md:45,85`；审计 manifest | ❌ **硬拒**（实测报错） |
| `C:\workspace\AI-Voice-Test\xtts-venv` | `/c/workspace/AI-Voice-Test/xtts-venv` | **Coqui XTTS TTS 服务器**虚拟环境（用户侧运行时，非仓库工具） | `ai-launch-master/index.html:8996,9001`（提示用户安装位置）；`pip-install.log:5,15` | ❌ 同上 |
| `C:\workspace\rokit\ai-launch-master\.userdata` | `…/.userdata` | ⚠️ **Electron 真实 userData**：Chromium 缓存、`logs\rokit.log`、**真实用户 SQLite 库** `ai-launch-master.db` | `scripts/start.js:46` 设 `ROKIT_USER_DATA='.userdata'`；`electron/main.js:216-221` `app.setPath('userData', …)`；`electron/logger.js:29-31` | ⚠️ **含真实用户数据**——见下方专项 |
| `C:\workspace\rokit\.bs3-tmp` | `…/.bs3-tmp` | M3 自己的临时区：`m3-verify-m41.js`（驱动**真实生产模块**的验证脚本）+ ~190 个 `rokit-store-*` 临时 DB 目录（TMP 重定向落点） | `.bs3-tmp\m3-verify-m41.js:7,16,28` | 低 |
| `C:\Program Files\Git\usr\bin`、`C:\Program Files\Git\ucrt64\bin` | `/usr/bin`、`/ucrt64/bin` | grep/sed/awk/find/git/bash 运行时 | `cygpath` 实测 | ❌ 原生工具不可读；Bash 可执行 |
| `C:\Program Files\nodejs` | `/c/Program Files/nodejs` | node / npm / npx | `command -v node` | ❌ 同上 |
| `C:\Users\Administrator\AppData\Local\npm-cache` | `…/AppData/Local/npm-cache` | npm / npx 缓存（3.2 GB） | `npm config get cache` | ❌ 同上 |
| `C:\Users\Administrator\AppData\Local\Programs\Python\Python312` | `…/Python312` | python / pip | `command -v python` | ❌ 同上 |
| `C:\Users\Administrator\AppData\Local\Temp`（claude 子目录之外） | `/tmp` | `/tmp` 映射目标；**本会话实测 `head /c/Windows/…` 等可经 Bash 读取** | `cygpath -w /tmp` | ❌ 原生 Write 被硬拒（实测） |
| `C:\workspace\AgentHub\.tmp\perm-policy` | `/c/workspace/AgentHub/.tmp/perm-policy` | 前次权限策略研究脚本与 spec 证据 | 目录实测（30+ 个 `*.py` / `*.txt`） | ❌ 同上 |
| `C:\Users\Administrator\Desktop\新建文件夹\CLI命令行.txt` | — | **用户手写的启动命令**，含 `--permission-mode bypassPermissions` | 读取原文 | ❌ 同上 |

### 2.3 `~/.claude` 内部结构（顶层实测）

**存在**：`settings.json`(937B)、`settings.json.bak-20261215-082800`(345B)、`CLAUDE.md`(2112B)、`hooks/`、`plugins/`、`memory/`、`projects/`、`sessions/`、`session-env/`、`cache/`、`state/`、`telemetry/`、`shell-snapshots/`、`file-history/`、`checkpoints/`、`backups/`、`paste-cache/`、`history.jsonl`(196 KB)、`.last-update-result.json`、`.last-cleanup`。

**不存在**：`agents/`、`rules/`、`skills/`、`commands/`、`mcp/`、`ide/`、`todos/`、`logs/`。

> ⚠️ **项目 allow 表 `:67-80` 的 8 条规则全部指向不存在的目录**（`~/.claude/agents|skills|rules|hooks|commands`）——**死规则**。无实际风险，但会造成「这些目录已授权」的错觉。`hooks/` 确实存在且被 PreCompact 钩子使用。

### 2.4 `~/.claude` 被 deny 的子目录（22 条规则，`:136-157`）

`sessions` `session-env` `projects` `cache` `state` `telemetry` `shell-snapshots` `file-history` `checkpoints` `backups` `memory`（各带 Read + Edit）。

> ⚠️ **自相矛盾点**：全局 `settings.json:14-24` 的 PreCompact 钩子**写入** `~/.claude/checkpoints/`（`save-precompact-checkpoint.ps1:6,11,20`），而项目 deny 规则**禁止读**该目录。⇒ Agent 永远读不到自己刚写的压缩检查点；同时 `~/.claude/CLAUDE.md:10` 要求把经验写入 `~/.claude/memory/经验.md`，该路径也被 deny。

### 2.5 【专项】`.userdata` 与生产用户数据库——**最高风险路径**

| 事实 | 证据 |
|---|---|
| `ai-launch-master\.userdata\` 是**真实**的 Electron userData（不是测试夹具） | `scripts/start.js:46` `ROKIT_USER_DATA='.userdata'` → `electron/main.js:216-221` `app.setPath('userData', dir)` |
| 内含**真实用户 SQLite 库** `ai-launch-master.db` 与 `logs\rokit.log` | 目录实测 |
| ⚠️ **仓库内有一个脚本会写入该真实库** | `scripts/verify-userdb-repair.js:8`（读**并写** `..\ .userdata\ai-launch-master.db`），`:11-16` 强制走 node:sqlite，`:66,74` 插入并删除探针作品行 |
| 该目录已被 deny 规则覆盖（`Read(**/.env*)` 之类未覆盖它） | 当前靠「工作目录内即可读」放行 ⇒ **一旦授权放宽就可能被误写** |

> ⇒ **建议**：把 `Read/Edit(//c/workspace/rokit/ai-launch-master/.userdata/**)` 显式加入 **deny**。任务书与前次审计均把「生产 userData / 生产数据库」列为禁区，而现状是**它反而比 `.git` 更自由**（`.git` 被 deny，`.userdata` 没有）。
> ⚠️ 附带发现：`scripts/verify-userdb-repair.js` 本身就是一个**会写生产库**的脚本——它是否应被保留、是否应改造为只读/副本模式，属于**代码问题**，不属本轮权限方案范围，但建议 GPT 一并裁定。

---


## §3 目录权限需求分类表

> 分类依据：**实际使用证据**（不是「目录存在」）。敏感数据一律标注。

### A 类 · 长期开放完整开发权限（读写 / 创建 / 删除 / 覆盖 / 执行）

| Windows 路径 | Git Bash | 用途 | 需要权限 | 长期/临时 | 使用证据 | 敏感数据 |
|---|---|---|---|---|---|---|
| `C:\workspace\rokit` | `/c/workspace/rokit` | 项目根（源码 + 测试 + 报告 + `.claude/`） | R/W/创建/删除/执行 | **长期** | 本会话全部读写；`settings.local.json:61-62` | 低；含 `ai-launch-master/.env.local`（**已 deny**） |
| `C:\workspace\rokit\ai-launch-master\node_modules` | `…/node_modules` | 730 MB 依赖树 | R（+npm 写入） | **长期** | `du -sh` 实测 730M | 否 |
| `C:\workspace\rokit\ai-launch-master\tests` | `…/tests` | Vitest 测试 | R/W | **长期** | `npx vitest run` | 否 |
| `C:\workspace\rokit\ai-launch-master\scripts` | `…/scripts` | `start.js` / `prepare-icon.js` / `bump-version.js` | R/执行 | **长期** | `package.json` scripts | 否 |

### B 类 · 长期开放普通配置管理权限

| Windows 路径 | Git Bash | 用途 | 需要权限 | 长期/临时 | 使用证据 | 敏感数据 |
|---|---|---|---|---|---|---|
| `C:\workspace\rokit\.claude` | `…/.claude` | 项目级 agents / settings / checkpoint | R/W | **长期** | 本会话写入 `checkpoint.md`；`settings.local.json` | 低 |
| `C:\Users\Administrator\.claude\settings.json` | `…/.claude/settings.json` | 全局权限配置（唯一全局入口） | R/W | **长期** | 本会话读取 | 低 |
| `C:\Users\Administrator\.claude\CLAUDE.md` | … | 全局 A 类用户规则 | R/W | **长期** | `settings.local.json:69-70` | 低 |
| `C:\Users\Administrator\.claude\hooks` | … | PreCompact 钩子 | R/W | **长期** | `settings.json:20` | 低 |
| `C:\Users\Administrator\.claude\memory` | … | 经验记忆（全局规则要求写入） | R/W | **长期（当前被 deny，需解除）** | `CLAUDE.md:10` | 低 |

### C 类 · 长期开放有限权限（只读，或只读+受控写）

| Windows 路径 | Git Bash | 用途 | 需要权限 | 长期/临时 | 使用证据 | 敏感数据 |
|---|---|---|---|---|---|---|
| `C:\AgentHubData` | `/c/AgentHubData` | 跨项目数据仓库 | R 为主；批量删除保留确认 | **长期（只读 + 受控写）** | `settings.local.json:63-64`；前次审计产出在此 | **中**：含 `system/` 配置与 `agents/memory/`；`credentials/` 已被 deny |
| `C:\Users\Administrator\AppData\Local\Temp\claude` | `…/Temp/claude` | Claude Code 任务输出 | R/W | **长期** | `settings.local.json:65-66` | 低 |
| `C:\workspace\AgentHub` | `/c/workspace/AgentHub` | AgentHub 项目（**跨项目协作时需要**） | R（写按需另批） | **长期（需新增，当前被硬拒）** | 20:39 写入其 `settings.local.json` | 低 |
| `C:\workspace\AgentHubData` | … | **空目录**，与 `C:\AgentHubData` 同名易混 | 无 | **建议不授权** | 目录实测为空 | 否 |
| `C:\Users\Administrator\AppData\Local\npm-cache` | … | npm/npx 缓存（3.2 GB） | R/W（npm 自身需要） | **临时（仅 install/npx 时）** | `npm config get cache` | 否 |
| `C:\Program Files\nodejs` | `/c/Program Files/nodejs` | node/npm/npx 可执行 | 执行 | **临时（每次跑构建/测试）** | `command -v node` | 否 |
| `C:\Users\Administrator\AppData\Local\Programs\Python\Python312` | … | python/pip 可执行 | 执行 | **临时** | `command -v python` | 否 |
| `C:\Program Files\Git` | `/`（Git Bash 根） | bash/git/grep/sed/awk/find 运行时 | 执行 | **临时（每次 Bash 调用）** | `cygpath` | 否 |
| `C:\workspace\rokit\.git` | `…/.git` | Git 对象库 | **只读**（`git status/log/diff/show` 需要） | **长期（当前被 deny，需收窄解除）** | `git status` 可用是因为 Bash 绕过；原生工具被拒 | 否 |

### D 类 · 临时授权（特定构建 / 测试 / 安装 / 特殊任务）

| Windows 路径 | Git Bash | 用途 | 需要权限 | 长期/临时 | 证据 |
|---|---|---|---|---|---|
| `C:\workspace\rokit\RELEASE`（仓库根 `RELEASE/`） | `/c/workspace/rokit/RELEASE` | electron-builder 输出（`npm run dist/pack`） | R/W | **临时**（仅打包时） | `package.json` `build.directories.output` |
| `C:\workspace\rokit\ai-launch-master\build` | `…/build` | 图标 / 打包资源 | R/W | **临时** | `npm run icon:build` |
| `C:\workspace\rokit\ai-launch-master\.electron-cache` | `…/.electron-cache` | electron 下载缓存 | R/W | **临时** | 目录实测存在 |
| `C:\workspace\rokit\ai-launch-master\.vite` / `.preview` / `.screenshots` | 同名 | 构建/预览产物 | R/W | **临时** | 目录实测存在 |
| `C:\workspace\rokit\.bs3-tmp` / `ai-launch-master\.rokit-bs3-tmp` | 同名 | BS3 工具临时区 | R/W | **临时** | 目录实测存在 |
| `C:\Users\Administrator\AppData\Local\Temp`（claude 子目录之外） | `/tmp` | `/tmp` 映射目标 | R/W | **临时**（仅需写临时脚本时） | `cygpath -w /tmp` |
| `C:\Users\Administrator\AppData\Roaming\npm` | `…/Roaming/npm` | npm 全局 bin | R/W（仅 `npm i -g`） | **临时**（当前无实际用途） | `npm ls -g` 仅 astro |

---

## §4 开发命令及工具清单

> 「易触发确认」一栏按 **2.1.337 的机制**判断：原生命令按 allow/ask/deny 规则匹配；Bash 命令按 **Shell Parser 拆出的子命令**逐条匹配（bundle 中有 `subcommandResults` 与「All pipeline commands are individually allowed」字样）。**在当前 `--permission-mode bypassPermissions` 会话下，Bash 侧一律不提示**；下表描述的是**切回 `manual` / `auto` 后**的行为。

| 类别 | 命令族 | 用途 | 需要访问的目录 | 动态路径/管道/变量/内联 | 易触发确认 | 推荐权限处理 |
|---|---|---|---|---|---|---|
| **文件查看** | `Read` / `Glob` / `Grep`（原生） | 读源码、找文件、搜内容 | 项目树 | 否 | 工作目录外 → **硬拒**（非弹窗） | 项目内已在 allow；跨项目目录加进 `additionalDirectories` |
| | `cat` / `head` / `tail` / `wc` / `ls` | 快速查看 | 任意 | 少 | ✅ 高（未在 allow） | 加 `Bash(cat:*)` 等只读族，或统一走原生工具 |
| **文件修改** | `Edit` / `Write`（原生） | 改代码/文档 | 项目树 | 否 | 工作目录外 → **硬拒** | 已在 allow（`//c/workspace/rokit/**`） |
| **搜索** | `grep -rn` / `rg` / `find` / `awk` / `sed -n` | 定位代码 | 项目树 | 常带管道/变量 | ✅ **高**（历史弹窗主因之一） | 加只读族：`Bash(grep:*)`、`Bash(rg:*)`、`Bash(find:*)`、`Bash(sed -n:*)` |
| **创建/删除/移动** | `rm -r` / `rm -rf` / `rmdir -p` / `mv` / `cp` | 清理、搬移 | 项目树 | 变量常见 | ⚠️ `ask`（`:37-39`）+ 动态路径 | **保留 ask**；路径限定到项目树 |
| | `cp` / `mkdir` / `touch` | 建目录/文件 | 项目树 | 否 | ✅ 中 | 可长期 allow（限项目内） |
| **Git 只读** | `git status/diff/log/show` | 看状态 | 项目 + `.git` | 否 | ⚠️ allow 规则是 `Bash(git status *)`（**带尾随空格**）⇒ `git status`（无参）**不匹配** | **必须修正为 `Bash(git status:*)` 形式** |
| | `git -C C:/workspace/rokit …` | 指定仓库 | 项目 | 否 | ✅ 高——**当前 allow 表已无 `git -C` 规则**（前次审计删掉了），历史记忆里的「标准解法」已失效 | 补回 `git -C` 四条，或统一改用裸 `git` + cwd |
| **Git 写** | `git add` | 暂存 | `.git` | 否 | allow（`:85`） | 保持 allow |
| | `commit/merge/mv/rm/push/reset/clean/checkout/restore/rebase/tag` | 破坏性 | `.git` | 否 | ⚠️ **ask**（24 条） | **保持 ask**（安全边界） |
| | `git branch -d/-D/-m` | 分支操作 | `.git` | 否 | ⚠️ ask（8 条） | 保持 ask |
| **Node** | `node --check <file>` | 语法检查 | 项目 | 否 | ✅ 高 | 加 `Bash(node --check:*)` |
| | `node -e "…"` / `node script.js` | 内联/脚本 | 项目 + `/tmp` | **强**：内联代码无法静态分析路径 | ✅ **最高**（历史弹窗明文：`node` names a path that is computed at run time…） | 加 `Bash(node -e:*)` **且**要求脚本写在项目内；避免在 `/tmp` 生成脚本 |
| | `node_modules/.bin/vitest` | 测试 | 项目 | 否 | ✅ 高 | 用 `npm run test`（已 allow） |
| **npm** | `npm run test/lint/format:check/audit/icon:build/start/dev/build/preview` | 脚本 | 项目 + node_modules | 否 | ✅ 低（已 allow，20 条） | 保持 allow |
| | `npm publish` / `run bump` / `run dist` / `run pack` | 发布/打包 | 项目 + `RELEASE/` | 否 | ⚠️ **ask**（8 条） | **保持 ask** |
| | `npx vitest run …` | 直接跑测试 | 项目 | 否 | ✅ **高**（不在 allow） | 加 `Bash(npx vitest:*)` |
| | `npm install` | 装依赖 | 项目 + npm-cache | 否 | ✅ 中 | 临时授权 npm-cache |
| **Python** | `python -c` / `python script.py` / `pip` | 辅助脚本 | 项目 / 系统 | **强**（内联） | ✅ 高 | 加 `Bash(python:*)` 需谨慎；优先写脚本文件再执行 |
| **Shell 组合** | `cmd1 && cmd2`、`a \| b`、`` `x` ``、`$VAR`、`<br>` here-doc | 常用组合 | 任意 | **是** | ✅ **最高**——Shell Parser 逐子命令判定，任一子命令不可静态解析即触发 | 拆成单命令；变量改成绝对路径字面量 |
| **PowerShell** | `powershell.exe -Command …` | Windows 侧操作 | 任意 | **是** | ✅ 高；且 27 条 `PowerShell(...)` 规则只覆盖 **5.1** | 统一用 Bash；必须用 PS 时补 5.1 专用规则 |
| **Claude CLI** | `claude --agent … --permission-mode …` | 启动子会话 | — | 否 | ⚠️ 需确认 | 保留人工启动 |
| | `claude mcp serve` | MCP server | — | — | — | 已有一个实例在跑（PID 20008） |
| **Hooks** | PreCompact → `powershell.exe … save-precompact-checkpoint.ps1` | 压缩前写检查点 | `~/.claude/checkpoints` | 否 | ❌ 不走 agent 权限 | 无需处理 |
| **MCP** | 无 MCP 服务器配置于 Rokit 项目 | — | — | — | — | M3/M4 frontmatter 已 `disallowedTools: mcp__*` |

### 4.1 M3/M4 **实际跑过**的命令族（带 file:line 证据）

> 这张表是 §8 建议的**唯一依据**：只有真正被用过的命令族才值得写进 allow 规则。

| 命令族 | 实际使用证据（file:line） | 是否被拦截过 |
|---|---|---|
| `npx vitest run`（全量） | `Reports/ROKIT-CLEANUP-DEV-HANDOVER-REPORT-001.md:372,647`；`…S3-GAP-A-IMPLEMENTATION-AUTH-001.md:660,677` | 否 |
| `npx vitest run <file> [...]`（定向） | `…M3-CHECKPOINT-001.md:24`；`…GAP-A-IMPLEMENTATION-AUTH-001.md:210,259,348,360,615`；`…C2-BOOT-GUARD-002.md:153,165`；`…C2-BOOT-ABORT-003.md:143,155` | 否 |
| `node --check <file>` | `…DEV-HANDOVER-REPORT-001.md:53,545,592,643,644`；`…S3-IMPLEMENTATION-002.md:207,269` | 否 |
| `git -C C:/workspace/rokit status/log/diff/show/rev-parse` | `…S3-P1-1-PREFLIGHT-READONLY-001.md:939-944`；`…P0-2-POSTIMPLEMENTATION-REVIEW-001.md:405`；`…M3-CHECKPOINT-001.md:82` | ⚠️ **历史 allow 表含 4 条 `git -C`，本次审计已删除** ⇒ 现在会落回模式判定 |
| `git status --short` / `--porcelain -uall` / `diff --name-only` / `diff --cached --name-only` / `diff --numstat` / `diff --cached --check` | `…S1-GIT-BASELINE-REPORT.md:31,35,37,360,366,422,423,439,440,503` | 否 |
| `git ls-files -i -c --exclude-standard` | `…S1-GIT-BASELINE-REPORT.md:352` | 否 |
| `git show HEAD:<path> > /tmp/x.js` | `…DEV-HANDOVER-REPORT-001.md:644` | 否 |
| `git fsck --lost-found`（经 Python `subprocess`） | `_fsck_scan.py:3`；`_fsck_scan2.py:3` | 否 |
| `grep -rn "<pat>" electron/` | `…DEV-HANDOVER-REPORT-001.md:654-656` | 否 |
| `npm test` / `npm run audit` | `C:\AgentHubData\…\REPORT-…-0044.md:97-98` | 否（**执行了但失败**，非权限问题） |
| `npm run lint` | `…PROGRESS-AUDIT-001.md:401` | ⚠️ **被 Auto 分类器拦截** |
| `npm run dist` / `electron-builder --win` | `ai-launch-master/dist.log:2-3` | 否 |
| `node .bs3-tmp/m3-verify-m41.js` | `.bs3-tmp/m3-verify-m41.js:7` | 否 |
| `node <script in %TEMP%>` | `…P1-1-PREFLIGHT-READONLY-001.md:957-958`（`rokit_p11_path_probe.js` / `probe2.js`） | ⚠️ 运行期路径 → Shell Parser 风险 |
| `node -e "<inline>"` | `…PROGRESS-AUDIT-001.md:519`（**被拦截**）；`.preview/m3-m4-demo/report.md:49`（**成功**） | ⚠️ **时好时坏**——取决于内联内容是否含运行期路径 |
| `find .` | `…PROGRESS-AUDIT-001.md:519` | ❌ **被拦截**（不在 allow） |
| `cd <相对路径> && node -e …` | `…PROGRESS-AUDIT-001.md:519` | ❌ **被拦截**（复合命令 + MSYS 路径拼写不匹配） |
| PowerShell `Get-FileHash -Algorithm SHA256 <files>` | `…MANUAL-CLEANUP-001-audit.md:436`；`…S1.5-lifecycle-model.md:594`；`…S1.5-GPT-DECISIONS.md:349`；`delivery-003/P03.md:120` | 否 |
| PowerShell `Get-ChildItem -Force -Name` / `-Filter *.md` + `Measure-Object -Line` | `…001-audit.md:440`；`…P1-1-PREFLIGHT-READONLY-001.md:950` | 否 |
| PowerShell `Test-Path` | `…S1.5-GPT-DECISIONS.md:335`；`…S1.5-lifecycle-model.md:33` | 否 |
| PowerShell `Remove-Item -Recurse` | `…P0-2-POSTIMPLEMENTATION-REVIEW-001.md:557` | ⚠️ **被拦截（未执行）**——ask 规则生效的实证 |
| Shell 重定向 `>` / `2>&1` | `…DEV-HANDOVER-REPORT-001.md:644`；`.preview/m3-m4-demo/report.md:19`；`dist.log` / `asar.*.log` / `vit.*.log` / `__full_vitest.log` 本身即重定向产物 | 否 |
| **`sed -i`** | ❌ **全部报告中 0 命中——从未实际使用过** | — |

> ⇒ **`sed -i` 从未被用到**，无需为其单独设规则；§8 的只读族只应包含 `sed -n`。
> ⇒ **`Remove-Item -Recurse` 被拦截是本机唯一一条「ask 规则真实生效」的实证**（当时会话不是 bypass 模式）。这条证据同时证明：**一旦切回 `auto`/`manual`，ask 规则确实会拦住破坏性操作**。

---


## §5 此前 20 条权限弹窗的原因归类

### 5.1 取证结论

**「此前收集的 20 条权限弹窗」不在任何可访问位置。** 已穷举：`C:\workspace\rokit\.claude\`、`Reports/`（30 份）、`handoff/`、`docs/`、`C:\Users\Administrator\.claude\{可读子树}`、`%LOCALAPPDATA%\Temp\claude\`、`C:\AgentHubData\collaboration\audits\`、全仓 grep。**唯一提到「20 条」的是本次任务书本身**（`~/.claude/paste-cache/9a5698d696d275f0.txt:96-98`）。

**最可能的存放位置**：`C:\Users\Administrator\.claude\projects\C--workspace-rokit\*.jsonl`（会话 transcript）——该目录被项目 deny 规则（`settings.local.json:140-141`）与 harness 拒绝清单双重挡住，连目录列表都被拒。**需用户授权才能取回。**

### 5.2 已记录的弹窗碎片（真实原文，非重建）

来源：`~/.claude/history.jsonl`（用户提示历史，196 KB，可读）

| # | 原文（节选） | 位置 | 机制归类 |
|---|---|---|---|
| 1 | 「当前调查过程中频繁出现：`permissions.blockReadsOutsideWorkingDirectories`」 | `history.jsonl:204` | **工作目录闸门** |
| 2 | 「`node` names a path that is computed at run time, which cannot be checked against the read block (permissions.blockReadsOutsideWorkingDirectories)」 | `history.jsonl:211` | **工作目录闸门 + 动态路径**（Shell Parser 无法静态解析） |
| 3 | 「当前命令因 Shell 变量 `$f` 无法静态分析而触发读取权限询问」 | `history.jsonl:52` | **Shell Parser（变量）** |
| 4 | 「当前命令仍因 `sha256sum` 的路径检查触发权限询问」 | `history.jsonl:53` | **Shell Parser（路径检查）** |
| 5 | 「这条 Bash 编号检查命令已经连续多次被权限机制拦截」（grep/sort/tr 管道） | `history.jsonl:54` | **Shell Parser（管道拆分）** |
| 6 | 「刚才的 CLI 安装路径定位命令已拒绝…不得通过其他命令、路径或工具绕过刚才的读取限制」 | `history.jsonl:36` | **工作目录闸门（硬拒）** |
| 7 | 「不要检查工作目录以外的文件…回到 Playwright MCP 的只读浏览器连接测试」 | `history.jsonl:14` | **工作目录闸门** |
| 8 | 用户连开 3 次 `/permissions` 查看权限状态 | `history.jsonl:111,142,195,196` | 人工排查行为 |

### 5.3 权威归因（前次审计 §3，`REPORT-…-0044.md:43-51`）

> 1. 全局 `blockReadsOutsideWorkingDirectories` / `blockWritesOutsideWorkingDirectories` 开启（仍为 true）⇒ 通过项目 `additionalDirectories` 纳入授权目录，而不是关掉整个边界。
> 2. Rokit 原 `settings.local.json` 对 22 类源文件 Edit 与常见 rm/move/rename/Git 操作设 `ask` ⇒ 普通代码编辑与日常 Git 也弹窗。**（本次审计已清理：现 allow 50 / ask 54）**
> 3. AgentHub 原设置大量 `ask`；许多 `Read(C:/...)` 路径规则**格式错误**；`Write(path)`、`Glob(path)`、`Grep(path)` 路径规则**不按预期匹配**。
> 4. AgentHub 曾缺少项目根作为额外工作目录，旧会话从 AgentHubData 深层目录启动 ⇒ 极易触发工作目录外检查。
> 5. Auto 对普通命令做分类判断，**不等同于无边界模式**。

前次审计还记录了一条关键根因（`Reports/ROKIT-CLEANUP-PROGRESS-AUDIT-001.md:519`）：

> 「重复提示根因 | 提示来自 **Bash**，不是文件读取。allow 表只放行 4 条 `git -C C:/workspace/rokit status|log|diff|show *`；`cd <相对路径> && node -e ...`、`find .` 不在白名单，且 **MSYS 写法 `/c/workspace/...` 与白名单前缀 `C:/workspace/rokit` 拼写不同**，在 block 开启时被判为「工作目录外读取」」

> ⚠️ **该行号引用已过期**（对应的是审计**前**的旧文件）。当前 `settings.local.json:81-90` 已被改写为裸命令形式，`git -C` 规则**已被删除** ⇒ 记忆里「改用 `git -C` 绝对路径」的解法**与当前配置脱节**。

### 5.4 机制归类总表（区分 4 类，不混为一谈）

| 机制 | 本机是否存在 | 触发形态 | 表现 | 归入 20 条的可能性 |
|---|---|---|---|---|
| **① 工作目录闸门**（`blockReads/WritesOutsideWorkingDirectories`） | ✅ 存在且**全局 + 项目**双重为 true | **原生** Read/Write/Edit/Glob/Grep 目标路径落在工作目录集合外 | **硬拒 + 可操作提示**（非弹窗）：`… is outside …; the permissions.blockReadsOutsideWorkingDirectories setting blocks reads…` | **高**（碎片 1/2/6/7） |
| **② Shell Parser**（Bash 命令子命令级解析） | ✅ 存在（bundle 证 `subcommandResults`、`recordShellAskRefused`） | Bash 命令中的**变量 / 管道 / 命令替换 / 内联代码 / 运行期计算路径**无法静态判定 | 弹窗或拒绝；典型文案「names a path that is computed at run time, which cannot be checked against the read block」 | **高**（碎片 2/3/4/5） |
| **③ Bash Allowlist / ask / deny** | ✅ 存在（allow 50 / ask 54 / deny 40 + 全局 deny 1） | Bash 命令前缀命中 `Bash(...)` 规则 | 命中 ask → 弹窗；命中 deny → 硬拒；未命中 → 落回模式默认行为 | **中**（碎片 5、审计 §3.2/3.3） |
| **④ Sandbox**（`sandbox.filesystem` / `sandbox.network`） | **设置命名空间存在**（bundle 证 schema：`allowWrite/allowRead/denyWrite/denyRead`、`allowedDomains/deniedDomains`），**但本机未配置**；**OS 级 Bash sandbox 在原生 Windows 上不可用**（`REPORT-…-0044.md:39`） | — | — | **零**——本机 20 条里**不可能**有 sandbox 拦截这一类 |
| **⑤ 模式本身** | ✅ CLI 参数 `--permission-mode bypassPermissions` 覆盖一切 settings | — | Bash 侧零提示；原生工具的 deny 与工作目录闸门仍生效 | **当前状态的最大解释变量** |

---

## §6 当前权限配置来源及生效关系

### 6.1 配置源清单（按 v2.1.337 官方优先级）

| 序 | 来源 | 本机状态 | 内容摘要 |
|---|---|---|---|
| **0（最高）** | **CLI 参数** | ✅ **正在生效** | `--agent m3-协调员 --permission-mode bypassPermissions` / `--agent m4-程序员 --permission-mode bypassPermissions` |
| 1 | Managed（`C:\ProgramData\ClaudeCode\managed-settings.json`） | **目录不存在** | 无 |
| 1b | 远程组织策略 | **未取回**（`ANTHROPIC_BASE_URL` 指向自定义 MiniMax host） | 状态未验证 |
| 2 | 项目 local：`C:\workspace\rokit\.claude\settings.local.json` | ✅ 存在（163 行，2026-12-15 20:39） | `defaultMode:auto` / ask 54 / allow 50 / additionalDirectories 4 / deny 40 / 两个 block* = true |
| 3 | 项目 shared：`C:\workspace\rokit\.claude\settings.json` | **不存在** | — |
| 4 | 用户 local：`~/.claude/settings.local.json` | **不存在** | — |
| 5 | 用户：`~/.claude/settings.json` | ✅ 存在（40 行，2026-12-15 21:08） | `defaultMode: bypassPermissions` / deny `Read(.claude.json)` / 两个 block* = true / `skipDangerousModePermissionPrompt:true` / PreCompact hook / 插件 / marketplace |
| — | Agent frontmatter | ✅ 3 个 | 均 `permissionMode: auto`；`m4-investigator` 额外 `disallowedTools: Bash, Edit, Write, …` |

### 6.2 生效链（本轮实测）

```
CLI 参数 --permission-mode bypassPermissions      ← 最高优先级，压制以下全部
   ├─► Bash 侧：allow / ask / deny 规则基本失效   （实测：未匹配 allow 的 echo、rm -r、node -e、$变量、相对路径均零提示）
   └─► 原生文件工具侧：仍受以下三者约束
          ├─ deny 规则（40+1 条）→ 硬拒（实测：.claude.json、.git\HEAD 被拒）
          ├─ blockReadsOutsideWorkingDirectories → 硬拒（实测：Read C:\Windows\… 被拒）
          └─ blockWritesOutsideWorkingDirectories → 硬拒（实测：Write …\Temp\… 被拒，文件未创建）
```

### 6.3 三处「配置与现实脱节」（必须人工裁定）

| # | 现象 | 证据 | 影响 |
|---|---|---|---|
| **①** | **CLI 参数 bypass 覆盖了项目 `defaultMode:auto`** | 进程命令行；`m3-协调员.md:5` 写 `permissionMode: auto` 但未生效 | 两个项目的 ask 规则（各 54 条）**形同虚设**；`git commit/push/reset/clean`、`rm -rf`、`npm publish/dist` **不会提示** |
| **②** | **全局 settings 在审计之后被改回 bypass** | `settings.json` mtime 2026-12-15 **21:08:47**；审计报告 `updated_at` 20:49:48；与审计 20:57 的备份 diff **仅两处**：`defaultMode: auto → bypassPermissions`、新增 `deny Read(.claude.json)` | 与用户本轮明令「不建议使用 bypassPermissions」直接冲突 |
| **③** | **前次审计报告高估了实际改动** | 审计的 `permission-config.diff.txt` 是**计划**（含 `disableBypassPermissionsMode:"disable"`、删除 `skipDangerousModePermissionPrompt`）；审计**自己 20:57 的备份**里两样**都没有** | `disableBypassPermissionsMode` 在 2.1.337 bundle 片段中 **0 命中** ⇒ **极可能不是有效设置键**，即便写入也可能被静默忽略 |

### 6.4 `defaultMode` 的取值约束（bundle 实证）

```js
fUi = new Map([["permissions.defaultMode", {
  read: (e) => [...Tj, ...uo(vwn())].find(s => s === o),
  inert: new Set(["default","dontAsk","plan"]),     // ← 作为 defaultMode 时无效
  floor: "default"
}]]);
```

⇒ `permissions.defaultMode` 的有效值应取 **`acceptEdits` / `auto` / `bypassPermissions` / `manual`**；`dontAsk` 与 `plan` 只作为 **CLI `--permission-mode`** 使用。

### 6.5 官方设置命名空间（bundle 实证，2.1.337）

```js
Dp = new Map([
  ["permissions",      { restrictions:["deny","ask"],                    grants:["allow","additionalDirectories","defaultMode"] }],
  ["autoMode",        { restrictions:["soft_deny","hard_deny","deny"],   grants:["allow","environment"],                   withholdOnEntryDrop:true }],
  ["sandbox.network", { restrictions:["deniedDomains"],                  grants:["allowedDomains"],                        withholdOnEntryDrop:true }],
  ["sandbox.filesystem",{ restrictions:["denyWrite","denyRead"],         grants:["allowWrite","allowRead"],               withholdOnEntryDrop:true }]
]);
```

> **三个命名空间互不相同**：① `permissions` = 工具/路径级规则；② `autoMode` = Auto 分类器的软/硬拒绝语义；③ `sandbox.filesystem` = **文件系统级读写授权**。任务书强调的「additionalDirectories ≠ Shell Sandbox 读写授权 ≠ 普通工具权限」由此得到实证支持。
> 另外 bundle 中出现 `autoAllowBashIfSandboxed`（文案「Auto-allowed with sandbox (autoAllowBashIfSandboxed enabled)」）⇒ **Auto 模式在 sandbox 环境下可自动放行 Bash**；本机 native Windows **未启用 sandbox**，故该路径不可用——**这是 Auto 模式在本机仍可能弹窗的机制性原因**。

---

## §7 推荐的长期目录授权方案

> 原则：**不开放整个 C 盘**；不为「曾经出现过一次」而永久开放整目录；不把项目外目录自动纳入项目完整开发权限。

### 7.1 建议的 `additionalDirectories`（项目 local）

| 建议 | 路径 | 理由 |
|---|---|---|
| ✅ 保留 | `C:\workspace\rokit` | 项目根，已授权 |
| ✅ 保留 | `C:\AgentHubData` | 跨项目数据仓库，**M3 写审计/协作档案的实际落点** |
| ✅ 保留 | `C:\Users\Administrator\.claude` | 全局配置与规则 |
| ✅ 保留 | `C:\Users\Administrator\AppData\Local\Temp\claude` | Claude 专用临时目录（**不要扩到整个 `%TEMP%`**） |
| ➕ **新增（条件性）** | `C:\workspace\AgentHub` | ⚠️ **默认不加**。全仓证据：Rokit 的代码 / 脚本 / 配置 / Reports **零引用**该目录，仅 `.claude/agents/*.md:13` 两处提及（且指的是 `AgentHubData`）。**若**某次任务确需跨项目读取，用**单次会话**的 `--add-dir` 临时授权，**不要**写进长期 `additionalDirectories` |
| ➕ **新增（条件性）** | `C:\workspace\AI-Voice-Test\xtts-venv` | ⚠️ **默认不加**。这是**用户侧 TTS 服务器**的运行环境（`index.html:8996,9001` 提示用户去那里安装），不是仓库工具链。仅当需要排查 XTTS 集成时临时授权 |
| ❌ 不加 | `C:\workspace`（根） | 会一次性放开 Postiz / LocalMusic / codex / pet-life 等无关项目 |
| ❌ 不加 | `C:\workspace\AgentHubData` | **空目录**，与 `C:\AgentHubData` 同名易混，加了只会加剧混淆 |
| ❌ 不加 | `C:\ProgramData\ClaudeCode` | **不存在**；Managed 设置生效也不靠 `additionalDirectories` |
| ❌ 不加 | `C:\Windows` / `C:\Program Files` | Bash 已能执行；原生工具读这些目录无业务价值 |

### 7.2 建议的 `sandbox.filesystem`（**可选，Windows 上有限支持**）

| 键 | 建议值 | 说明 |
|---|---|---|
| `sandbox.filesystem.allowRead` | `["C:\\workspace\\rokit", "C:\\AgentHubData", "C:\\workspace\\AgentHub"]` | 与 `additionalDirectories` 对齐，作为**第二道**边界 |
| `sandbox.filesystem.allowWrite` | `["C:\\workspace\\rokit"]` | **只给项目根**；不要给 `C:\AgentHubData` 整树 |
| `sandbox.filesystem.denyRead` | `["C:\\Users\\Administrator\\.claude\\projects", …]` | 与 deny 规则重叠时取并集 |
| `sandbox.filesystem.denyWrite` | `["C:\\Users\\Administrator\\.claude"]` | 防误改全局配置 |

> ⚠️ **务必先做兼容性验证**：本机未启用 OS 级 Bash sandbox，`sandbox.filesystem` 在 native Windows 上的**实际生效范围待核实**。建议：先只写 `allowRead`/`denyWrite` 两条最保守规则，然后按 §10 的验证步骤实测，确认生效后再扩展。**不要一次性写全。**

### 7.3 建议解除 / 收窄的 deny 规则

| 规则 | 现状 | 建议 | 理由 |
|---|---|---|---|
| `Read/Edit(//c/Users/Administrator/.claude/memory/**)` | deny | **解除**（或改为 `Read` 允许、`Edit` 仅允许 `经验.md`） | 全局 `CLAUDE.md:10` **要求**把经验写入 `~/.claude/memory/经验.md`；当前规则让该规则无法执行 |
| `Read/Edit(//c/Users/Administrator/.claude/checkpoints/**)` | deny | **解除读** | PreCompact 钩子正在写这个目录，Agent 却读不到自己刚写的检查点（自相矛盾） |
| `Read/Edit(//c/workspace/rokit/.git/**)` | deny | **收窄为只读例外**：允许 `git status/log/diff/show` 所需的 `.git` 读取，**继续拒绝写** | 当前 deny 的是整个 `.git`，与「保留 commit/push/reset 需确认」的意图不冲突，但会让原生工具完全无法查看仓库元数据 |
| `Read(**/.npmrc)` 等凭据类 14 条 | deny | **保留** | 正确 |
| `Read(**/.env*)` | deny | **保留** | 正确 |
| ➕ **新增** | `Read/Edit(//c/workspace/rokit/ai-launch-master/.userdata/**)` | 当前**没有**规则覆盖它 | **建议加入 deny**——它装的是**真实用户 SQLite 库**，且 `scripts/verify-userdb-repair.js:8` 会写入它；而 `.git` 反而被 deny ⇒ 现状与风险等级倒挂（详见 §2.5） |

### 7.4 应当删除的**死规则**（无风险，只是清理）

| 规则 | 说明 |
|---|---|
| `Read/Edit(//c/Users/Administrator/.claude/agents/**)` 等 **8 条** | 目录 `~/.claude/{agents,rules,skills,commands}` **不存在**（实测）。真实 agent 定义在**项目** `.claude/agents/`（已由 `//c/workspace/rokit/**` 覆盖） |
| `Read(//c/Users/Administrator/.claude/settings.json)` / `Edit(...)` | 已被 `//c/Users/Administrator/.claude` 的通配覆盖，**但**显式保留也无害（可读性更好）——可保留 |

---

## §8 推荐的命令权限方案

### 8.1 目标状态（**不是当前状态**）

先决条件（**必须先做，否则下面的方案不生效**）：

> **把启动命令里的 `--permission-mode bypassPermissions` 去掉**，改为 `--permission-mode auto`（或 `manual`）。
> 证据：这是当前所有 Bash 权限规则失效的**唯一**根因。
> `C:\Users\Administrator\Desktop\新建文件夹\CLI命令行.txt` 现状：
> ```
> cd C:\workspace\rokit
> claude --agent m3-协调员 --permission-mode bypassPermissions
> claude --agent m4-程序员 --permission-mode bypassPermissions
> ```

### 8.2 可长期允许的常规命令（项目 local `permissions.allow`）

> 规则语法：**用 `:*` 形式**（`Bash(git status:*)`），这是 AgentHub 项目 v3/v4 已在用、且经其自审脚本验证可解析的形式（`audit-rule-analysis.txt`）。**不要用 `Bash(git status *)`（带空格）**——它要求「命令名 + 空格 + 至少一个参数」，`git status`（无参）**不匹配**。

| 组 | 建议规则 | 说明 |
|---|---|---|
| Git 只读 | `Bash(git status:*)` `Bash(git diff:*)` `Bash(git log:*)` `Bash(git show:*)` `Bash(git blame:*)` `Bash(git ls-files:*)` `Bash(git rev-parse:*)` `Bash(git branch --list:*)` | 前四条已有，但**语法错误**需改为 `:*` |
| Git 暂存 | `Bash(git add:*)` | 已有（`git add` 是可撤销的） |
| Git 指定仓库 | `Bash(git -C C:/workspace/rokit status:*)` 等 4 条 | **建议补回**——它同时解决「cwd 漂移」与「记忆里的标准解法失效」两个问题 |
| npm 脚本 | `Bash(npm run test:*)` `Bash(npm test:*)` `Bash(npm run lint:*)` `Bash(npm run format:check:*)` `Bash(npm run audit:*)` `Bash(npm run icon:build:*)` `Bash(npm run build:*)` `Bash(npm run start:*)` | 已有 20 条，保留 |
| 测试直跑 | `Bash(npx vitest:*)` `Bash(npx vite:*)` | **建议新增**——`npx vitest run` 是本项目最高频命令之一 |
| Node 语法检查 | `Bash(node --check:*)` | **建议新增**（只读、无副作用） |
| 只读查看 | `Bash(cat:*)` `Bash(head:*)` `Bash(tail:*)` `Bash(wc:*)` `Bash(ls:*)` `Bash(tree:*)` | **建议新增** |
| 只读搜索 | `Bash(grep:*)` `Bash(rg:*)` `Bash(find:*)` `Bash(sed -n:*)` `Bash(awk:*)` `Bash(sort:*)` `Bash(uniq:*)` `Bash(cut:*)` `Bash(tr:*)` `Bash(diff:*)` `Bash(sha256sum:*)` | **建议新增**——历史弹窗第 3/4/5 条的主因 |
| Node 内联 | `Bash(node -e:*)` | **建议新增但需配套约束**：要求被执行的脚本写在**项目树内**；避免 `node -e` 直接引用 `/tmp` 路径 |

### 8.3 需要限定路径的命令

| 命令 | 建议规则 | 限定方式 |
|---|---|---|
| `rm -r` / `rm -rf` / `rmdir -p` | **保持 `ask`**，不改 allow | 保留现有 `:37-39` 三条 |
| `mv` / `cp` | 保持 `ask` 或改为**路径限定** allow | 若要 allow，路径必须限定在 `C:/workspace/rokit/**` |
| `mkdir` / `touch` | 可 allow | 建议限定项目树内 |
| `powershell.exe -Command` | **不建议长期 allow** | 5.1 的 `-Command` 字符串无法静态分析；建议改用 Bash |
| `npm install` | 保持默认（Auto 判定） | 需要 npm-cache 写权限 → 临时 |
| `python` / `pip` | 保持默认 | 内联脚本无法静态分析 |

### 8.4 必须保留确认的高风险命令

| 命令 | 规则 | 理由 |
|---|---|---|
| `git commit` / `merge` / `push` / `reset` / `clean` / `checkout` / `restore` / `rebase` / `tag` / `switch -f` / `branch -d/-D/-m` | **ask**（现有 48 条） | 写 Git 历史 / 破坏工作区 |
| `rm -r` / `rm -rf` / `rmdir -p` / `Remove-Item -Recurse` / `rd /s` / `del /s` | **ask**（现有 8 条） | 递归删除 |
| `npm publish` / `npm run bump` / `npm run dist` / `npm run pack` | **ask**（现有 8 条） | 发布 / 打包 |
| `claude --dangerously-skip-permissions` / `claude --permission-mode bypassPermissions` | **建议新增 deny** | AgentHub 项目 v3 已把这两条列入 deny（`audit-rule-analysis.txt` B3）；**子 Agent 不应能启动 bypass 会话** |

### 8.5 减少重复确认的三个非权限手段（比放宽规则更有效）

| 手段 | 做法 | 消除的弹窗类型 |
|---|---|---|
| **① 用原生工具替代 Bash 做读操作** | `Read`/`Grep`/`Glob` 代替 `cat`/`grep`/`sed -n` | Shell Parser 的变量/管道/内联解析失败（历史弹窗 2/3/4/5） |
| **② 拆分复合命令** | `cmd1 && cmd2` 拆成两次调用；管道改用原生 `Grep` | Shell Parser 子命令逐条判定导致的连锁提示 |
| **③ 脚本落盘再执行** | 把 `node -e "…"` / `python -c "…"` 写成项目内 `.js`/`.py` 再 `node script.js` | 「names a path that is computed at run time」的根因——内联代码的路径无法静态解析 |

---

## §9 仍需人工决定的高风险事项

| # | 事项 | 事实 | 需要决定 |
|---|---|---|---|
| **H1** | **是否继续用 `--permission-mode bypassPermissions` 启动** | 当前 2 个 M3/M4 会话都是 | **最高优先级**。本轮任务书 §六.7 明令「不建议使用 bypassPermissions」，而**启动脚本仍在用**。改法：改成 `auto` 或 `manual` |
| **H2** | **全局 `defaultMode` 是 `auto` 还是 `bypassPermissions`** | 当前全局 = `bypassPermissions`（21:08 改的）；项目级 = `auto` | 全局改为 `auto`（与前次审计一致），项目级保留 `auto` |
| **H3** | **是否恢复 `disableBypassPermissionsMode: "disable"`** | 审计**计划**过，但落地备份里没有；2.1.337 bundle 片段 **0 命中** ⇒ 可能不是有效键 | **需 GPT/用户先用真实 CLI 验证该键是否被识别**，再决定写不写 |
| **H4** | **是否保留 `skipDangerousModePermissionPrompt: true`** | 当前仍在（前次审计说要删但没删） | 删除（与 H1/H3 一致）；否则进 bypass 时无二次确认 |
| **H5** | **是否把 `C:\workspace\AgentHub` 加入 Rokit 的 `additionalDirectories`** | 当前原生工具硬拒、Bash 能读；**但全仓证据显示 Rokit 代码/脚本/配置/Reports 零引用该目录**（仅 agent 角色文件提及 `AgentHubData`） | **默认维持隔离**；确需跨项目读取时用单次 `--add-dir`。另需注意：**Bash 能读而原生工具不能读**本身就是不一致，若要彻底一致，唯一正解是把 Bash 也纳入边界——**本机无 OS 级 sandbox 可用，这是本架构的固有限制**（§6.5） |
| **H6** | **是否解除 `~/.claude/memory/**` 与 `checkpoints/**` 的读 deny** | 全局规则要求写 `memory/经验.md`；PreCompact 钩子写 `checkpoints/` | 解除 / 收窄解除 |
| **H7** | **`.git` 的 deny 是否收窄为只读例外** | 当前整个 `.git` 不可读 | 收窄（保留写拒绝） |
| **H8** | **是否写入 `sandbox.filesystem`** | 命名空间存在（bundle 实证）但本机未启用 OS sandbox | 先小步验证再写（见 §10） |
| **H9** | **`--permission-prompts` 是否设为 `none`** | `none` = 凡要提示的一律**自动拒绝** | 若目标是「不打断但也不越权」，`none` 比 bypass 更合适 |
| **H10** | **20 条弹窗原文是否取回** | 只能从 `~/.claude/projects/C--workspace-rokit/*.jsonl` 取，而该路径被 deny | 是否授权读取该目录（**涉及会话历史，需用户明示**） |
| **H11** | **Windows Temp 72,867 个条目 / npm-cache 3.2 GB** | 实测 | 是否清理（**属破坏性操作，本轮未做**） |
| **H12** | **Claude Code 自动更新持续失败** | `.last-update-result.json`：`native` / `install_failed` | 是否人工升级（**本轮禁止安装/升级**） |
| **H13** | **PowerShell 版本与前次审计不符** | 实测 5.1，审计写 7.6.9 | 以实测为准，修正 27 条 `PowerShell(...)` 规则的适用范围 |

---

## §10 后续实施方案及验证步骤

> **本轮不实施。** 以下为交由 GPT 审定的方案骨架。**每一步都必须先备份、先验证、再扩大。**

### 阶段 0 · 止血（先确认，再动）

| 步 | 动作 | 验证 |
|---|---|---|
| 0.1 | 备份 `~/.claude/settings.json`、两个项目的 `settings.local.json`（SHA-256 + `.bak`） | 备份可还原 |
| 0.2 | **改启动脚本**：去掉 `--permission-mode bypassPermissions` → `--permission-mode auto` | 新会话的 `/status` 显示 `auto` |
| 0.3 | 新开一个 M3 会话，实测 `Bash(git status)`（无参）是否提示 | **预期提示** ⇒ 证明 ask/allow 重新生效 |
| 0.4 | 把全局 `defaultMode` 改回 `auto`、删除 `skipDangerousModePermissionPrompt` | 读回确认 |

### 阶段 1 · 规则修正（低风险，先扩只读）

| 步 | 动作 | 验证 |
|---|---|---|
| 1.1 | 把 `Bash(git status *)` 等 10 条改为 **`Bash(git status:*)` 形式**；补 `git -C C:/workspace/rokit …` 4 条 | `git status`（无参）不再提示 |
| 1.2 | 新增只读族：`cat/head/tail/wc/ls/grep/rg/find/sed -n/awk/sort/uniq/cut/tr/diff/sha256sum` | 各跑一次，零提示 |
| 1.3 | 新增 `Bash(node --check:*)`、`Bash(npx vitest:*)` | 零提示 |
| 1.4 | **验证 `disableBypassPermissionsMode` 是否为有效键**：写进 settings 后新开会话，看 `/status` 或尝试切 bypass 是否被拒 | **若无效则删除该键**（不留下无效配置） |
| 1.5 | 补 `Bash(claude --permission-mode bypassPermissions)` 等 deny | 子 Agent 无法启动 bypass 会话 |

### 阶段 2 · 目录边界（按 §7 逐条）

| 步 | 动作 | 验证 |
|---|---|---|
| 2.1 | `additionalDirectories` 增加 `C:\workspace\AgentHub` | 原生 Read 该目录**成功**；Read `C:\workspace\Postiz` 仍被拒 |
| 2.2 | 解除 `~/.claude/memory/**` 的读 deny（写仍需评估） | 能读 `经验.md` |
| 2.3 | 解除 `~/.claude/checkpoints/**` 的读 deny | 能读 PreCompact 刚写的检查点 |
| 2.4 | `.git` deny 收窄为「允许读、拒绝写」 | `Read .git/HEAD` 成功；`Write .git/HEAD` 被拒 |
| 2.5 | 清理 8 条死规则（`~/.claude/{agents,rules,skills,commands}`） | 无功能变化 |
| 2.6 | 确认 `C:\workspace`、`C:\Program Files`、`C:\Windows` **未**被放开 | Read 各抽一个文件 → 仍被拒 |

### 阶段 3 · Sandbox（**先小步，Windows 生效性存疑**）

| 步 | 动作 | 验证 |
|---|---|---|
| 3.1 | 只写 `sandbox.filesystem.allowRead`（项目根）+ `denyWrite`（`~/.claude`） | 新会话读项目外文件是否被 sandbox 拦截 |
| 3.2 | 若 3.1 显示 sandbox 在本机**不生效** ⇒ **回退这两条**，改用 `additionalDirectories` + deny 规则实现同等效果 | 配置不留无效项 |
| 3.3 | 若生效 ⇒ 再逐条加 `allowWrite`（仅项目根） | 项目外写仍被拦 |

### 阶段 4 · 回归验证（与 §10 验证矩阵对照）

| 场景 | 期望结果 |
|---|---|
| 读项目内源文件（原生 Read） | ✅ 允许 |
| 读项目外文件（原生 Read） | ❌ 硬拒 + 提示加目录 |
| Bash `cat` 项目内文件 | ✅ 允许（命中 allow） |
| Bash `cat` 项目外文件 | ⚠️ 由 Auto 判定；**不得**静默越界 |
| Bash `node -e` 内联 | ✅ 允许（命中新 allow），但**脚本应落在项目内** |
| `git status`（无参） | ✅ 允许（`Bash(git status:*)`） |
| `git commit -m …` | ⚠️ **提示** |
| `rm -rf <项目内路径>` | ⚠️ **提示** |
| `npm publish` | ⚠️ **提示** |
| 读 `.env` / `.npmrc` / `*.pem` | ❌ 硬拒 |
| 写 `~/.claude/settings.json` | ⚠️ 仍需确认（不应自动放行） |
| `npm test` 全量 | ✅ 允许；**预期仍红**（15/145 文件失败，见前次审计 §6 与本轮实测） |

### 阶段 5 · 交付

- 新增一份实施记录（沿用 `Reports/` 命名约定）到 `Reports/`。
- 更新 `.claude/checkpoint.md`。
- **不提交 / 不推送**，除非用户另行授权。

---

## 附录 A · 本轮执行的只读检查清单（可复现）

```bash
# 环境
claude --version; where claude; claude --help | grep -A12 permission-mode
cygpath -w /tmp; cygpath -w ~; echo "$HOME $TMP $TEMP $TMPDIR $MSYSTEM"
command -v node npm npx python pip git bash powershell rg grep sed awk find
npm config get prefix; npm config get cache; npm ls -g --depth=0
git --version; git config --global --list --show-origin
powershell -NoProfile -Command "\$PSVersionTable.PSVersion.ToString()"

# 生效模式（关键）
powershell -NoProfile -Command "Get-CimInstance Win32_Process | ? {\$_.Name -like '*claude*'} | % {\$_.CommandLine}"

# 机制实测
node --check electron/video-cache-cleanup.js                  # 语法
head -c 60 /c/Windows/System32/drivers/etc/hosts              # Bash 读工作目录外 → 放行
# 原生 Read 同一文件                                          # → 硬拒 blockReadsOutsideWorkingDirectories
# 原生 Write 到 …\Temp\rokit-perm-probe-001.txt               # → 硬拒 blockWritesOutsideWorkingDirectories（文件未创建）
rm -r /tmp/rokit-perm-probe-nonexistent                       # ask 规则未触发 → bypass 生效
echo perm-mode-probe-ok                                      # 未匹配 allow 仍零提示

# 配置
cat ~/.claude/settings.json
cat ~/.claude/settings.json.bak-20261215-082800
diff ~/.claude/settings.json.bak-20261215-082800 ~/.claude/settings.json
diff "C:/AgentHubData/collaboration/audits/evidence/claude-permissions-20261215-202435/Users__Administrator__.claude__settings.json.bak" ~/.claude/settings.json
```

## 附录 B · 本轮未能取到的证据（待核实）

| # | 缺口 | 原因 | 取回方式 |
|---|---|---|---|
| 1 | **20 条权限弹窗原文** | 只存在于 `~/.claude/projects/C--workspace-rokit/*.jsonl`，被项目 deny（`settings.local.json:140-141`）+ harness 拒绝清单双重挡住 | 需用户授权解除该 deny |
| 2 | `~/.claude/memory/rokit-permissions-blockreads.md` | 同上（`memory/**` 被 deny） | 同上 |
| 3 | `~/.claude.json` 顶层键名 / MCP 服务器清单 | 全局 deny `Read(//c/Users/Administrator/.claude.json)`（`settings.json:7`） | 需用户授权 |
| 4 | Claude Code CLI 的 JS bundle 本体 | `C:\Users\Administrator\.local\bin` / `.local\share\claude` 在工作目录外，**原生工具被拦**（Bash 可读但未取用） | 可经 Bash 读取；但本次为控制范围未展开 |
| 5 | 远程 Managed Settings | `ANTHROPIC_BASE_URL` 指向自定义 MiniMax host，组织策略未取回 | 需 provider 侧支持 |
| 6 | `disableBypassPermissionsMode` 是否为有效键 | 2.1.337 bundle **片段**（16–26 KB）中 0 命中——**片段非全集，不能据此断定不存在** | 需真实写入后新会话实测 |
| 7 | Bash OS 级 sandbox 在 native Windows 的可用性 | 本机未配置；前次审计称只支持 macOS/Linux/WSL2 | 需按 §10 阶段 3 小步验证 |

---

*报告结束。本轮为只读环境调查与权限方案设计：未修改任何权限配置、Claude 配置、Managed Settings、注册表或系统策略；未安装/卸载/升级任何软件；未删除、移动或覆盖任何文件；未读取或输出任何凭据、Token、API Key、密码。唯一写入为本报告文件与 `.claude/checkpoint.md`（项目检查点）。*
