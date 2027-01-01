## 本体自己没在跑的时候

本插件只反射**本体真实产出**：本体不运行，两篇文档就停在上次推送时的内容，这不是插件坏了。
所以同步之前先确认本体在跑，证据是数据目录的最后写入时间——`data/agent-man/` 下
`memory.jsonl`、`state/meta.json` 的 mtime 就是它最后一次干活的时刻（`meta.json` 里还有
`lastCueAt`）。停在几周前，就说明这段时间本体没被加载过。

DSH 里最常见的两种"没跑"：

1. **本体根本没装进当前 profile**。判定：`%USERPROFILE%\.dsh\profiles\<profile>\package.json`
   的 `dependencies` 里没有 `agent-man`，`node_modules` 下也没有那条 link（`DSH_PROFILE=desktop`
   时就是 `profiles\desktop`；别的 profile 目录里有、当前这个没有，这种情况最容易误判成"在跑"）。
2. **装了但改了 profile 没重开进程**——宿主在进程启动时读 profile，热改不生效（本体
   `docs/integration.md:209` 记过这一条）。

装回当前 profile 的步骤（改的是本机环境，改前先备份 `package.json`）：

```powershell
$p = "$env:USERPROFILE\.dsh\profiles\desktop"
Copy-Item "$p\package.json" "$p\package.json.bak"     # 起不来就还原这份
```

在 `$p\package.json` 里加两处：`dependencies` 加 `"agent-man": "link:D:/DeepseekWork/code/agent-man"`；
`dsh.profile.bundles` 数组末尾加 `"agent-man"`（bundle 名单就是加载顺序）。然后：

```powershell
cd $env:USERPROFILE\.dsh\profiles\desktop; pnpm install
```

装完**重开 DSH**，再用 `agent-man context sense` 看建议段里有没有 `yuQue` 那行、看数据目录
mtime 有没有开始往前走——两样都对，才谈得上同步。
