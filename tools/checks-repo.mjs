// F：仓库隐私、package 形状和临时目录的静态检查。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Fail, RUN, Skip, YQ, check } from './harness.mjs'
import { repoFiles, scanSecrets } from './fixtures.mjs'

export async function repoChecks() {
  // ============ F. 隐私与仓库卫生 ============
  await check('F1', '插件仓库无真实令牌/密码/手机号（mock 必须一眼可辨）', async () => {
    if (!fs.existsSync(YQ)) throw new Skip('插件仓库不存在')
    const hits = scanSecrets(YQ)
    const bad = hits.filter((one) => !one.mock)
    if (bad.length > 0) throw new Fail(`可疑命中：\n        ${bad.map((h
      ) => `${h.file}:${h.line}: ${h.text}`).join('\n        ')}`)
    return `扫描 ${repoFiles(YQ).length} 个文件；可疑 0 个${hits.length
      ? `；可辨 mock ${hits.length} 处：${hits.map((h) => `${h.file}:${h.line}`).join('、')}` : ''}`
  })

  await check('F2', '.gitignore 覆盖 node_modules/、tmp/、自己的 state 目录', async () => {
    if (!fs.existsSync(YQ)) throw new Skip('插件仓库不存在')
    const file = path.join(YQ, '.gitignore')
    const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
    const lines = text.split('\n').map((one) => one.trim()).filter(Boolean)
    const checks = {
      'node_modules/': lines.some((l) => /^\/?node_modules\/?$/.test(l)),
      'tmp/': lines.some((l) => /^\/?tmp\/?$/.test(l)),
      state: lines.some((l) => /state|yuque/i.test(l)),
    }
    const missing = Object.entries(checks).filter(([, ok]) => !ok).map(([k]) => k)
    if (missing.length > 0) throw new Fail(`缺少 ${missing.join(', ')}；现有=${JSON.stringify(lines)}`)
    return `现有行=${JSON.stringify(lines)}`
  })

  await check('F3', 'package.json：private/type=module/engines≥20/零依赖/bin 指向真实文件', async () => {
    if (!fs.existsSync(YQ)) throw new Skip('插件仓库不存在')
    const pkgFile = path.join(YQ, 'package.json')
    const pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8'))
    const problems = []
    if (pkg.private !== true) problems.push(`private=${JSON.stringify(pkg.private)}`)
    if (pkg.type !== 'module') problems.push(`type=${JSON.stringify(pkg.type)}`)
    const eng = String(pkg.engines?.node ?? '')
    const major = Number((/(\d+)/.exec(eng) ?? [])[1])
    if (!(major >= 20)) problems.push(`engines.node=${JSON.stringify(eng)}`)
    if (Object.keys(pkg.dependencies ?? {}).length > 0) problems.push(`dependencies=${JSON.stringify(
      pkg.dependencies)}`)
    if (Object.keys(pkg.devDependencies ?? {}).length > 0) problems.push(
      `devDependencies=${JSON.stringify(pkg.devDependencies)}`)
    const bin = pkg.bin ?? {}
    const targets = typeof bin === 'string' ? [bin] : Object.values(bin)
    if (targets.length === 0) problems.push('没有 bin')
    for (const rel of targets) {
      const target = path.resolve(YQ, rel)
      if (!fs.existsSync(target)) problems.push(`bin 目标不存在：${rel}`)
    }
    if (problems.length > 0) throw new Fail(problems.join('；'))
    return `private=true type=module engines=${eng} 依赖 0 个；bin=${JSON.stringify(bin)} 目标存在`
  })

  await check('F4', 'harness 的临时目录在仓库 tmp/ 内、不落系统临时目录（工作区约定）',
    async () => {
      const trunk = path.resolve(YQ, 'tmp')
      const rel = path.relative(trunk, RUN)
      if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) {
        throw new Fail(`临时目录不在仓库 tmp/ 内：RUN=${RUN}，期望在 ${trunk} 下`)
      }
      const inSysTmp = path.resolve(RUN).startsWith(path.resolve(os.tmpdir()))
      if (inSysTmp) throw new Fail(`临时目录落在系统临时目录：RUN=${RUN}`)
      // 跑到这里时上一轮的残留应当已被 finally 清掉；有残留说明退出钩子漏了（不判定为失败，只报数）
      const leftovers = fs.existsSync(trunk)
        ? fs.readdirSync(trunk).filter((one) => one.startsWith('int-') && path.join(trunk, one) !== RUN)
        : []
      return `RUN=${path.relative(YQ, RUN)}；不在系统临时目录；tmp/ 里上轮残留 ${leftovers.length} 个`
    })
}
