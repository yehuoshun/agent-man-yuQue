import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

// 明确枚举根层用例，避免 shell 对 glob 的展开规则随 Node / 操作系统变化。
if (process.argv.length > 2) {
  console.error('test: 不接受额外参数；请直接运行 npm test')
  process.exitCode = 64
} else {
  const testDir = fileURLToPath(new URL('../test/', import.meta.url))
  const files = fs.readdirSync(testDir, { withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith('.test.mjs'))
    .map(entry => path.join(testDir, entry.name))
    .sort()
  const child = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit' })
  process.exitCode = child.status ?? 1
}
