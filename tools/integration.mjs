// 插件↔本体联调验证（零依赖，零线上副作用）。在插件仓库根跑：
//   AGENT_MAN_REPO=<本体仓库根> node tools/integration.mjs
//   node tools/integration.mjs --only=A,B,C2,F     # 只跑选中的断言（组名/断言名都认）
// 分组实现各自留在 checks-*.mjs；这里保持原检查顺序、汇总和清理行为。
import fs from 'node:fs'
import path from 'node:path'
import { R, RUN, freshDir, startFake, stopFake } from './harness.mjs'
import { prepareBins } from './fixtures.mjs'
import { contractChecks } from './checks-contract.mjs'
import { syncChecks } from './checks-sync.mjs'
import { liveChecks, runLive } from './checks-live.mjs'
import { regressionChecks } from './checks-regression.mjs'
import { repoChecks } from './checks-repo.mjs'

async function main() {
  await startFake()
  const bins = prepareBins()
  freshDir(path.join(RUN, 'homes'))
  const { bHome, yqHome } = await contractChecks({ bins })
  await syncChecks({ yqHome })
  const { eHome, eSeed } = await liveChecks({ bins, yqHome })
  await regressionChecks({ bins, eHome, eSeed })
  await runLive()
  await repoChecks()

  await stopFake()
  const counts = {}
  for (const one of R) counts[one.status] = (counts[one.status] ?? 0) + 1
  const bad = R.filter((one) => one.status === 'fail').map((one) => one.id)
  process.stdout.write(
    `
合计：通过 ${counts.pass ?? 0}，失败 ${counts.fail ?? 0}，跳过 ${counts.skip ?? 0}，待跑 ${counts
    .pending ?? 0}
`)
  if (bad.length > 0) process.stdout.write(`失败项：${bad.join(', ')}
`)
  process.exitCode = bad.length > 0 ? 1 : 0
}

// Ctrl-C 或被信号打断时 finally 不一定跑，靠 exit 钩子兜底把 mkdtemp 目录删掉。
process.on('exit', () => fs.rmSync(RUN, { recursive: true, force: true }))
try {
  await main()
} finally {
  await stopFake()
  fs.rmSync(RUN, { recursive: true, force: true })
}
