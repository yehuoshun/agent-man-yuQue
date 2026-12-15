# 可恢复备份与多端同步设计契约

## 0. 结论与边界

语雀从「人读快照」扩展为「可选的远程备份介质」。现有两篇文档原样保留；另增一篇机器备份文档。
`sync` 仍只做本机到语雀的单向推送，新增 `restore` 只做显式、人工发起的回程恢复。
不引入常驻进程、定时器、自动 pull、自动合并，也不把语雀变成第二个可写真源。

**前置依赖必须先说清**：截至本文所依据的本体命令面，`agent-man` 尚无整份无损导出与导入命令。
因此本文把 `agent-man backup export` 与 `agent-man backup import` 定义为上游必须新增的接口。
上游接口落地前，原始备份与 `restore` 不得用读数据目录、重放 `add` 命令等方式冒充实现。
现有两篇人读文档不具备恢复能力，尤其不能据其推定事件原文、失效历史、ID、配置与内部状态完整。

## 1. 三层文档模型

| 层 | slug | 内容与用途 | 默认行为 |
| --- | --- | --- | --- |
| 人读·处境 | `agent-man-situation` | 现有重排后的处境投影，只供阅读 | 照常推送 |
| 人读·记忆 | `agent-man-memory` | 现有结论、规矩、自我块投影，只供阅读 | 照常推送 |
| 机器·备份 | `agent-man-backup` | 本体 CLI 的完整导出，只供校验和恢复 | 默认不创建、不读取、不更新 |

人读层的渲染、稳定内核哈希、幂等与目录树规则不变。机器层不经过 `renderSituation` /
`renderMemory`，也不得从它们的输出反推原始数据。机器层同样新建时显式 `public: 0`，更新不改
`public`，并沿用增量挂树、逐篇落状态与失败如实退出规则。

`--only situation|memory` 继续只选人读层；新增 `--only backup` 才单选机器层。
开启备份不等于每次必须产生远端写请求：导出字节未变就跳过。

### 1.1 明示开启与关闭

只有环境变量 `AGENT_MAN_YUQUE_BACKUP=on`（精确小写值）才启用机器备份；缺省及其它值均不启用。
未启用时，`sync` 的行为与今天完全一致，不调用导出接口，不触碰机器文档。
未启用而显式传 `--only backup` 属用法冲突，退 64，不得暗自开启。

从 `on` 改为关闭只停止后续上传，**不删除语雀已有备份**；删除远端数据不在 `sync` 权限内。
开关只经插件进程使用，不写入 `state.json`，不递交给本体，也不作为本体配置键。

## 2. 无损备份格式

### 2.1 上游 CLI 契约

```console
agent-man backup export
agent-man backup import --input <文件> --expected-sha256 <64位十六进制>
```

这是待上游实现的命令，不是对现有能力的描述。`export` 向 stdout 输出一份完整备份字节流，
stderr 只放诊断；退出非零即失败。输出必须覆盖重建本体所需的全部持久数据与配置，包括五类记忆、
历史版本、ID/时间戳、灵魂与私有数据、情绪/关系/分享/来信、必要状态及 schema 信息。
它必须明确声明可恢复范围，不能用默认查询窗口裁剪历史，也不能只导当前活跃视图。

`import` 只接受同版本契约支持的备份，先完整校验再写入；它负责 schema 检查与原子恢复。
插件不解释内部文件、不逐条调用普通写入命令、不直接读写 `~/.agent-man`。
普通 `event add` / `memory add` 会生成新 ID、新时刻并丢失历史形状，不能充当恢复。

上游每次导出还需提供以下元数据；推荐放在导出对象自身，而非另发明文侧车文件：

- `format`：固定标识 `agent-man-backup`；`schema`：正整数格式版本。
- `source.instanceId`：随机生成并持久保存在本体数据内的稳定实例 ID。
- `source.revision`：本体每次持久写入递增的十进制非负整数；同一实例内严格可比较。
- `source.exportedAt`：导出时刻，仅用于展示，**不参与新旧裁决**。
- `agentManVersion`：导出本体的版本，用于兼容性诊断。
- `payload.sha256`：恢复载荷原始字节的 SHA-256；字节编码与完整性规则由该格式版本固定。

若上游不能给出可靠 `instanceId` 与单调 `revision`，本功能不得宣称具备多端新旧判断能力。
不得用文件 mtime、最后一条记忆的 `at`、各端系统时钟或语雀 `updated_at` 替代它们。

### 2.2 语雀文档封装

为避开 Markdown 表格、代码围栏、换行归一化与 Unicode 规范化对正文的破坏，机器文档采用
「短 YAML 头 + base64 载荷」。base64 只作传输编码，不是压缩、摘要或重新序列化；
载荷解码后必须与 CLI 导出的字节逐字相同。固定每行 76 个字符，解码前只删除 ASCII 空白。

```markdown
---
format: agent-man-yuque-backup
schema: 1
encoding: base64
payloadSha256: <导出字节的SHA-256>
sourceInstanceId: <实例ID>
sourceRevision: <十进制整数>
exportedAt: <ISO-8601时刻>
agentManVersion: <版本>
---
<base64，76字符一行>
```

头部不含本地路径、用户名、令牌或正文。正文 `payloadSha256` 是原始导出字节的摘要，
`state.json` 的机器文档 `hash` 也取同一值，使本地幂等和 restore 的预期版本使用同一标识。
解析器必须严格拒绝未知 `schema`、重复键、缺字段、非法 base64、非规范整数、摘要不符与尾随垃圾；
不得忽略错误后恢复一部分。字节大小上限由实测确定并写入实现约束，超限明确失败，不静默截断。

## 3. sync：单向上传与状态记账

启用备份时，一次 `sync` 按处境、记忆、备份三篇独立执行；任一篇失败不撤销已成功文档。
机器备份导出失败时不得上传旧临时副本，也不得把失败说成备份成功。
每篇成功后仍立即原子写 `state.json`；`lastAt` 仍只表示一次 sync 走完，不代表数据版本。

机器文档除现有文档字段外，另记：

```json
{
  "key": "backup",
  "hash": "<原始导出字节SHA-256>",
  "sourceInstanceId": "<实例ID>",
  "sourceRevision": "42",
  "exportedAt": "<导出时刻>",
  "syncedAt": "<远端写成功时刻>"
}
```

这些是同步元数据，不是本体真源。state 丢失只会导致重查或重传，不能影响远端备份的完整性。
`status` 显示实例、revision、导出时刻和本地/远端一致性；无参模式仍不联网、不导出大数据，
只在已有状态上答话，不能为显示「最新」而隐式发起备份导出或远端请求。

## 4. restore：显式回程，不写则已，写必确认

```console
agent-man-yuQue restore
agent-man-yuQue restore --apply --yes --expected-sha256 <64位十六进制>
```

### 4.1 默认 dry-run

无参数的 `restore` 等价于 dry-run：读取目标库的机器文档，下载并完整校验，打印实例 ID、revision、
导出时刻、摘要、本体版本和本地判定结果。它需要 `YUQUE_NAMESPACE` 与只读令牌；支持现有
`--token-file`。与 `sync --dry-run` 的零请求不同，restore 不读远端就无法预览，**允许 GET，
禁止一切远端写请求**，也不改本体、`state.json` 或目录树。stdout 摘要不打印备份正文。

### 4.2 apply 的三道门

只有三个条件同时满足才允许调用本体导入：

1. 显式 `--apply --yes`，且非交互运行也一样，不能靠 tty 默认值或超时自动同意。
2. `--expected-sha256` 与刚才 dry-run 展示的摘要完全一致；下载后再次校验，不一致即退出。
3. 本体确认目标数据目录为空且未初始化；已有任何本体数据一律拒绝，不覆盖、不合并、不删旧数据。

因此首次恢复的标准流程是：安装兼容版本本体 → 指定一个全新的 `AGENT_MAN_HOME` → dry-run →
带摘要 apply → 跑 `agent-man doctor`，并用人读查询抽查。已有本机数据需要换备份时，先由用户另行
备份并选择一个新的空目录，再恢复；插件不提供 `--force`、自动重命名或自动清空目录。
导入成功后才更新插件 restore 记录；失败不宣称成功，不反复自动重试写入。

`restore` 永不触发 sync，不根据「远端更新」自动执行，也不作为无参、`status` 或计划任务的隐含步骤。

## 5. 多端新旧与冲突策略

### 5.1 只比较同一实例的 revision

- `instanceId` 相同：十进制 `revision` 大者新；revision 相同且摘要相同才是同一备份。
- `instanceId` 相同、revision 相同但摘要不同：完整性/分叉冲突，停止并报警，不选边。
- `instanceId` 不同：视为两个独立数据源，不比较时钟、不合并；restore 展示差异并等待人工选库/备份。
- 本机 revision 高于远端：这是正常的「本地待推送」；只提示 sync，不自动 restore。
- 远端 revision 高于本机：这是「远端有更新」；只提示可 dry-run restore，不自动写入。
- 本机与远端都有各自后继 revision：仍不自动合并；保留各自数据，由人另择空目录检查恢复结果。

revision 是逻辑版本，不是墙上时钟。`exportedAt`、`syncedAt`、文件时间与语雀更新时间都可用于
展示和排查，但绝不决定覆盖谁。时钟回拨不应改变裁决。

### 5.2 并发写与远端异常

语雀文档接口没有在本设计中假设条件写或 CAS。两端并发 sync 可能后写覆盖先写，故同一实例应由用户
避免并发调度；插件发现 revision 或实例不一致时停止机器备份更新，不拿较旧 revision 覆盖较新者。
写前 GET 只用于降低明显回退风险，不冒充分布式锁。若覆盖竞态已发生，下一次状态对账必须显式报告，
不宣称冲突已解决。保留历史版本、跨备份快照浏览与自动回滚不在本期范围。

### 5.3 明确非目标

- 双向自动同步、字段级/记录级三方合并、冲突自动选「最后写入者」。
- 语雀网页编辑回写本体、webhook、轮询、长驻监听、多主写入协调。
- 将不同 `instanceId` 的数据合成一个本体；将人读 Markdown 当恢复源。
- 自动删除远端历史、自动清理本地数据、为恢复而覆盖现有目录。

## 6. 触发方式：一次性进程，外部调度

手动执行仍是默认方式。需要定时备份时，由 Windows 计划任务只触发 `sync`，绝不触发 restore。
下面示例假设 `agent-man-yuQue.cmd` 已在 PATH，且令牌由计划任务运行环境安全注入；不要把令牌写进命令、
XML、仓库或日志。`D:\DeepseekWork\data\agent-man-yuque` 仅为插件状态目录示例，实际按本机配置调整。

```powershell
$action = New-ScheduledTaskAction `
  -Execute 'C:\Windows\System32\cmd.exe' `
  -Argument '/d /c agent-man-yuQue.cmd sync >> D:\DeepseekWork\data\agent-man-yuque\sync.log 2>&1'
$trigger = New-ScheduledTaskTrigger -Daily -At 23:30
Register-ScheduledTask -TaskName 'agent-man-yuQue-sync' `
  -Action $action -Trigger $trigger -Description '单次推送语雀备份，不启动守护进程'
```

任务环境需另设 `YUQUE_NAMESPACE` 与 `AGENT_MAN_YUQUE_BACKUP=on`，并沿用本机既定的数据目录配置。
日志不得记录令牌或机器备份正文；外部日志轮转由用户配置，不由插件常驻处理。
任务到点启动一个进程，结束即退出；漏跑不在插件内补轮询，网络失败交下一次外部触发或人工处理。

## 7. 隐私与威胁边界

开启原始备份意味着事件原文、记忆正文、关系与配置等**实际离开本机并交给语雀及其基础设施**。
`public: 0` 只表达库内可见性，不是端到端加密，不阻止语雀服务端、账号其他可用客户端或获授权者读取。
公开库、协作者、组织策略、账号失陷、令牌泄露和服务端留存都不因该字段消失。
默认仅推人读层并不表示人读层无隐私；它同样含处境和记忆摘要，用户仍需审慎选库。

本期 base64 不提供保密性。若需要防服务端读正文，必须另行设计由用户持有密钥的认证加密格式，
并明确密钥备份与丢失不可恢复；不得把 base64 或私有库包装成加密。恢复端把远端内容视为不可信输入：
先严检信封、摘要与版本，再交给本体导入；任何错误信息都不回显正文、令牌或环境变量值。
`state.json` 仍只记元数据，不新增正文与凭据。

## 8. 验收契约

实现与联调至少逐项证明：

1. 默认 sync 仍只推两篇人读文档，不调用 backup export；仅精确 `on` 才出现第三篇。
2. 备份经下载、去封装、解码后与 CLI 导出字节完全一致，含 Unicode、反引号、围栏与 CRLF 样本。
3. 本机目录全丢后，在空目录仅凭语雀备份可经本体 import 重建；doctor 通过，历史 ID 与时刻不变。
4. 默认 restore 只发 GET，零本地/远端写；缺 `--yes` 或摘要参数均拒绝写入，已有数据必拒绝。
5. 摘要错、格式错、版本不支持、实例不同、revision 回退均停止，不覆盖较新数据。
6. 同 revision 同摘要保持幂等；同 revision 异摘要报冲突；时钟回拨不改变新旧裁决。
7. 计划任务只运行一次性 sync；restore 永不自动执行；源码无守护、轮询与 webhook。
8. 凭据不落盘不回显；备份默认关闭；关闭开关不自动删远端；测试不含真实记忆正文。

在上述上游 export/import 契约、无损往返与空机恢复全部实测通过前，只能称「人读快照已同步」，
不得称「可恢复备份已完成」。

---

## 放弃记录（2026-12-15）

这份契约曾照着做到一版实现：`src/backup.mjs`（165 行）、`src/restore.mjs`（79 行）、
`test/backup.mjs`（264 行），外加 8 个共享文件的接线，停在 `abbf4fd`。但它依赖的
`agent-man backup export/import` 上游接口至今不存在（本体 `docs/decisions.md` 第 590 行
明确「当前版本不做」），功能本身也被否决：**本版本不提供备份与恢复，留档就是语雀上那两篇
人读文档**。分支 `feat/backup-restore` 连同实现一起删除，不留补丁——真要做的那天，按本文
从头重做，别去旧快照里挑，那份接线已经落后 main 至少两个修复（`msysHomeHint` 等）。
