## 自动同步（默认关，开关留着）

**默认不启用**：推送是往语雀写东西，限流还是账号级共享额度，推多勤该由人定，插件不自己找时间点。
要开也不用改代码——同步是一条无状态命令，交给系统计划任务调就行；开关就是那条计划任务本身。

先在仓库外放一个只做一件事的批处理（例如 `D:\DeepseekWork\config\agent-man-yuQue-sync.cmd`，
放 `config/` 是因为它带库名、属于本机配置，别留在仓库里）：

```bat
@echo off
set AGENT_MAN_HOME=D:/DeepseekWork/data/agent-man
set AGENT_MAN_BIN=D:\DeepseekWork\code\agent-man\bin\agent-man.mjs
set YUQUE_NAMESPACE=<登录名>/<库短名>
cd /d D:\DeepseekWork\code\agent-man-yuQue
node bin/agent-man-yuQue.mjs sync --token-file D:\DeepseekWork\config\yuque_token.txt
```

再用计划任务调它（每天 09:10；`/RU` 有密码的账号才跑得通，不然改用 `/IT` + 交互登录）：

```powershell
schtasks /Create /TN "agent-man-yuQue" /SC DAILY /ST 09:10 /F `
  /TR "D:\DeepseekWork\config\agent-man-yuQue-sync.cmd"
schtasks /Delete /TN "agent-man-yuQue" /F     # 关掉就是这一条
```

- 令牌走 `--token-file`：不进环境变量、不进命令行，也不会出现在计划任务的参数里。
- 没变的那一趟零写请求——判断在正文哈希上，不在时间上，天天跑不会白烧额度。
- 想让输出留痕，在批处理末尾加 `>> D:\DeepseekWork\code\agent-man-yuQue\tmp\auto-sync.log 2>&1`
  （`tmp/` 已被 `.gitignore` 覆盖，先手动建一次目录）。
- 想挂在别的钩子上（开机、会话结束）也一样：调的就是这一条命令，与入口无关。
