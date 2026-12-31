# agent-man-yuQue

把 [agent-man](https://github.com/yehuoshun/agent-man) 的「处境」与「记忆」**单向同步**成语雀文档。

```text
agent-man（本地真源） ──推送──▶ 语雀（只读阅览副本）
```

插件只通过本体 CLI 读取数据，不写回本体，也不在语雀侧留回写钩子。它是 agent-man
的独立零件，安装后可通过
`agent-man yuQue …` 调用。

## 快速开始

### 1. 安装

要求 Node.js ≥ 20；零依赖。本项目不发布 npm（`"private": true`）。在仓库目录运行：

```powershell
npm link
```

这会把 `bin/agent-man-yuQue.mjs` 链接到全局，让本体从 PATH 发现它。Windows 用户也可以把仓库的 `bin/`
加到 PATH；仓库提供了
`agent-man-yuQue.cmd` 垫片供本体发现。

安装后先检查本体能否发现零件：

```powershell
agent-man context sense
```

输出的「建议」段出现 `yuQue`，说明已发现。若本体未运行或当前 DSH profile 未加载
agent-man，后续同步只会读到旧数据，甚至没有数据。DSH 专项排障见「DSH /
本体没有运行时」。

### 2. 配置目标知识库与令牌

目标知识库每次写入都要显式指定，格式为
`登录名/库短名`；没有内置默认库。令牌只在真正同步时需要，推荐放在仓库外的文件中，不要写进仓库或命令历史。

```powershell
$env:YUQUE_NAMESPACE = '<登录名>/<库短名>'
```

`sync --token-file` 会读取令牌文件；也可以临时设置 `YUQUE_TOKEN`
环境变量。令牌不会写入插件状态文件或回显。

### 3. 先预览，再同步

```powershell
agent-man-yuQue sync --dry-run
agent-man-yuQue sync --token-file 'D:\path\to\yuque-token.txt'
```

`--dry-run` 不发任何语雀请求（包括
GET）。确认目标库、文档名和变更后，再运行第二条进行实际同步。成功后可用 `status` 查看状态。

### 命令一览

| 命令 | 做什么 | 联网 / 写入 |
| --- | --- | --- |
| `agent-man-yuQue --describe` | 输出供 agent-man 发现的零件描述 | 不联网、不写入 |
| `agent-man-yuQue` | 输出一行本地同步状态，供本体的 `context sense` / `context show` 展示 | 不联网、不写盘 |
| `agent-man-yuQue status` | 查看本地状态；`status --json` 输出机器可读 JSON | 不联网、不写盘 |
| `agent-man-yuQue sync --dry-run` | 预览将创建或更新的文档 | 不发请求、不写入 |
| `agent-man-yuQue sync` | 将处境与记忆推送到语雀 | 可能读写语雀，并写本地 `state.json` |

同步支持 `--only situation` 或 `--only memory`
单独推送一篇。相同内容不会重复发送。目录树挂载失败会报告部分成功，下次只重试挂载。
自动同步默认关闭，见后文「自动同步」。

## 安装与运行前提

### DSH / 本体没有运行时

本插件只反映 agent-man CLI
的真实输出。本体没运行、数据长期未更新时，语雀不会自动变新；这不一定是插件故障。可查看
`data/agent-man/`
下 `memory.jsonl` 与
`state/meta.json` 的最后写入时间（`meta.json` 还含 `lastCueAt`）。

在 DSH 中常见原因：

1. agent-man 没安装到**当前 profile**。检查 `%USERPROFILE%\.dsh\profiles\<profile>\package.json` 的
`dependencies`
和对应 `node_modules` link；`DSH_PROFILE=desktop` 时目录是 `profiles\desktop`，其它 profile
不能代替当前
profile。
2. 改过 profile 但没有重启 DSH。宿主启动时读取 profile，热改不会自动生效（本体
`docs/integration.md:209`
有说明）。

若需装回 `desktop` profile，先备份本机 `package.json`，再按本机 agent-man 仓库路径添加依赖和
bundle：

```powershell
$p = "$env:USERPROFILE\.dsh\profiles\desktop"
Copy-Item "$p\package.json" "$p\package.json.bak"
```

在该 `package.json` 中，`dependencies` 加入 `"agent-man":
"link:D:/你的路径/agent-man"`，`dsh.profile.bundles` 数组加入
`"agent-man"`，然后：

```powershell
cd $p
pnpm install
```

重启 DSH 后重新运行 `agent-man context sense`，确认建议段出现
`yuQue`，且本体数据目录写入时间开始更新。非 `desktop` profile 请把上述路径换成当前
profile。

### 环境变量

| 变量 | 默认 / 必需 | 说明 |
| --- | --- | --- |
| `YUQUE_NAMESPACE` | 写入时必需 | 目标库，`登录名/库短名`；`sync` 不会沿用上次库名 |
| `YUQUE_TOKEN` | `sync` 必需，除非使用 `--token-file` | 语雀令牌；只在同步时读取，不落盘、不回显 |
| `YUQUE_API_BASE` | `https://www.yuque.com/api/v2` | 只接受 `http(s)://`；可用于本地假服务或代理 |
| `YUQUE_TIMEOUT_MS` | `15000` | 单次请求超时，超时退出码为 75 |
| `AGENT_MAN_YUQUE_TOC` | 默认开启 | 设为 `off` 跳过语雀目录树挂载 |
| `AGENT_MAN_YUQUE_HOME` | 自动选择 | 插件状态目录；通常不必设置 |
| `AGENT_MAN_YUQUE_SITUATION_SLUG` / `…_TITLE` | 默认见下文 | 覆盖处境文档 slug / 标题 |
| `AGENT_MAN_YUQUE_MEMORY_SLUG` / `…_TITLE` | 默认见下文 | 覆盖记忆文档 slug / 标题 |
| `AGENT_MAN_BIN` | 自动查找 | 本体可执行文件；优先级最高 |
| `AGENT_MAN_REPO` | 无 | 本体仓库路径，供插件直接调用仓库中的 CLI |

插件状态目录选择顺序：显式设置 `AGENT_MAN_YUQUE_HOME`；否则若设置
`AGENT_MAN_HOME`，放在本体数据目录同级的 `agent-man-yuque/`；否则使用
`~/.agent-man-yuque`。该目录只存 `state.json`。Windows 的 `AGENT_MAN_HOME` 应写盘符路径（如
`D:/…`），不要写 MSYS 风格
`/d/…`，后者可能导致本体读错目录。

数据一律通过 `agent-man <cmd> --json` 获取，不直接读本体的 `~/.agent-man` 文件。

## 同步内容与行为

默认生成两篇文档：

| slug（可配置） | 默认标题 | 数据来源 |
| --- | --- | --- |
| `agent-man-situation` | agent-man 处境 | `agent-man context show --json` |
| `agent-man-memory` | agent-man 记忆 | `memory ls`、`rule ls`、`self show` 的 JSON 输出 |

处境文档包含此刻、日程、便条、最弱的三条和建议；记忆文档包含结论、规矩、自我三块。实现细节与哈希字段口径以
`src/render.mjs` 和测试为准。

同步按正文稳定内核计算
sha256；时间戳、页脚和相对时间文案不参与哈希，因此相同内容不重复推送。每篇写成功后立即原子更新本地
`state.json`，中途失败不会丢掉已完成文档的状态。

目录树挂载采用增量追加，不会整棵替换语雀目录。文档正文成功但目录树挂载失败时，命令以部分成功报告，
并记下待补状态；下次同步会重试挂载。语雀返回 429 时不自动重试，避免继续消耗账号共享限额。

新建文档显式设置 `public: 0`；更新已有文档不修改其可见性。具体语雀接口事实见
[docs/yuque-api-facts.md](docs/yuque-api-facts.md)。

## 状态与错误

`status` 展示目标库、本地数据目录、上次同步时间以及每篇文档是「还没同步过 / 内容变了 /
一致」。`status
--json` 输出一行 JSON，包含
namespace、home、同步时间、目录树状态和文档列表。

| 退出码 | 含义 |
| --- | --- |
| 0 | 成功；无参模式缺配置时也会以一行答话正常退出 |
| 1 | 其它失败，或正文已成功但目录树挂载失败（部分成功） |
| 64 | 参数 / 用法错误；`status` / `sync` 配置错误 |
| 69 | 依赖缺失、本体失败、令牌无效或库不可见 |
| 75 | 语雀或本体 CLI 超时 |

错误通过 stderr 的单行 `! ` 输出；stdout
只放结果。无参模式是供本体展示的答话入口，缺少或写错配置不会返回 64，以免被本体当作失败记录。

## 自动同步（默认关闭）

插件不会自行调度，也不运行后台守护进程。需要定时推送时，可用系统计划任务调用
`sync`；写入目标库和频率由使用者决定。令牌建议保存在仓库外的文件，再通过 `--token-file`
传入，避免进入计划任务参数或仓库。

Windows 批处理示例（将路径和目标库换成本机值，令牌文件放在仓库外）：

```bat
@echo off
set AGENT_MAN_HOME=D:/DeepSeekWork/data/agent-man
set AGENT_MAN_BIN=D:\DeepSeekWork\code\agent-man\bin\agent-man.mjs
set YUQUE_NAMESPACE=<登录名>/<库短名>
cd /d D:\DeepSeekWork\code\agent-man-yuQue
node bin/agent-man-yuQue.mjs sync --token-file D:\DeepSeekWork\config\yuque_token.txt
```

可用计划任务每天调用该批处理；改成自己的时间与路径。没有变化时会跳过正文写入。
若需要运行记录，请把日志写到仓库外或已忽略的本地目录。

## 开发与验收

```powershell
npm test
node scripts/check-style.mjs
```

单元测试使用本地假语雀服务与假本体，不联网、不接触真实语雀。需要检查两仓联调时，设置
`AGENT_MAN_REPO`
指向含 `bin/agent-man.mjs` 的 agent-man 仓库，再运行：

```powershell
$env:AGENT_MAN_REPO = 'D:\path\to\agent-man'
node tools/integration.mjs
```

联调约两分钟，不纳入 CI；只在修改调用契约、无参答话、数据读取或幂等行为时需要运行。详细步骤见
[tools/README.md](tools/README.md)，踩坑记录见
[docs/integration-findings.md](docs/integration-findings.md)，完整验收说明见
[docs/acceptance.md](docs/acceptance.md)。

## 隐私与许可证

令牌、cookie、真实姓名 / 邮箱不得进入仓库；测试使用明显的假令牌。`state.json` 只记录
slug、URL、哈希、时间和库名，不含正文。仓库历史隐私披露与处置记录见
[PRIVACY_DECLARATION.md](PRIVACY_DECLARATION.md)。

[Apache-2.0](LICENSE)，与本体仓库同一份。
