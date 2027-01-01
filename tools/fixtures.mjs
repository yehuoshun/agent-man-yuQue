// 联调假零件、假本体与数据准备；没有真实口令和线上数据。
import fs from 'node:fs'
import path from 'node:path'
import { Fail, AM_BIN, NODE, RUN, YQ_BIN, listFiles, mkdirp, runAm } from './harness.mjs'
import { fake } from './fake-yuque.mjs'

export function writeCmd(file, scriptFile, extra = '') {
  const text = `@echo off\r\n${extra}"${NODE}" "${scriptFile}" %*\r\n`
  fs.writeFileSync(file, text, 'utf8')
  return file
}

export function prepareBins() {
  const slow = mkdirp(path.join(RUN, 'bin', 'slow'))
  const plug = mkdirp(path.join(RUN, 'bin', 'plugin'))
  const rec = mkdirp(path.join(RUN, 'bin', 'rec'))

  // E4：故意睡 3s 的假零件（--describe 与无参都睡）
  const slowJs = path.join(RUN, 'slowtest.mjs')
  fs.writeFileSync(slowJs, [
    "import { setTimeout as sleep } from 'node:timers/promises'",
    'await sleep(3000)',
    "process.stdout.write('慢零件醒了 # e2e slowtest\\n')",
    '',
  ].join('\n'), 'utf8')
  writeCmd(path.join(slow, 'agent-man-slowtest.cmd'), slowJs)

  // C2：记录器假本体 —— 记 argv 到 RECORDER_LOG，然后原样转发真本体
  const recJs = path.join(RUN, 'recorder.mjs')
  fs.writeFileSync(recJs, [
    "import fs from 'node:fs'",
    "import { spawnSync } from 'node:child_process'",
    'const args = process.argv.slice(2)',
    'const log = process.env.RECORDER_LOG',
    "if (log) fs.appendFileSync(log, JSON.stringify(args) + '\\n')",
    'const real = process.env.RECORDER_REAL',
    'if (!real) process.exit(0)',
    'const r = spawnSync(process.execPath, [real, ...args], { stdio: "inherit" })',
    'process.exit(r.status ?? 1)',
    '',
  ].join('\n'), 'utf8')
  writeCmd(path.join(rec, 'agent-man.cmd'), recJs)

  // E2：npm link 在 Windows 上留下的 shim 形状（无扩展名对 parseName 不可见，
  // .mjs 会被 parseName 的「名字里不许有 .」拒掉，所以真实的发现路径只能是 .cmd shim）
  writeCmd(path.join(plug, 'agent-man-yuQue.cmd'), YQ_BIN)

  // E-NEST-R：哨兵假零件 —— 无参模式里再问一次本体 context show。
  // 内层能不能被哨兵挡住，就看它印的那一行（不印全角括号，免得污染 E-NEST 的「不出现嵌套 yuQue 行」判据）。
  const nest = mkdirp(path.join(RUN, 'bin', 'nest'))
  const nestJs = path.join(RUN, 'nesttest.mjs')
  fs.writeFileSync(nestJs, [
    "import { spawnSync } from 'node:child_process'",
    `const real = ${JSON.stringify(AM_BIN)}`,
    // 本体先问 --describe 再抓无参：假零件必须两个都答，否则连描述都过不了（首轮 E-NEST-R 就栽在这）。
    "if (process.argv.includes('--describe')) {",
    "  process.stdout.write(JSON.stringify({ name: 'nesttest'," +
      " desc: '哨兵：内部再问一次本体', section: '同步'," +
      " timeout_ms: 5000, side_effects: false }) + '\\n')",
    '} else {',
    "  const r = spawnSync(process.execPath, [real, 'context', 'show']," +
      " { env: process.env, encoding: 'utf8', timeout: 20000 })",
    "  const out = r.stdout ?? ''",
    "  const nested = out.includes('\\uFF08yuQue\\uFF09') ? '\\u51FA\\u73B0' : '\\u65E0'",
    "  process.stdout.write(`nesttest 内层 exit=${r.status} 内层 yuQue" +
      " 行=${nested} # e2e nesttest\\n`)",
    '}',
    '',
  ].join('\n'), 'utf8')
  writeCmd(path.join(nest, 'agent-man-nesttest.cmd'), nestJs)

  // D9-R：三个假本体 —— 超时 / 炸掉 / （「找不到」用空目录即可）
  const d9 = mkdirp(path.join(RUN, 'bin', 'd9'))
  const slowBodyJs = path.join(RUN, 'slowbody.mjs')
  fs.writeFileSync(slowBodyJs, [
    "import { setTimeout as sleep } from 'node:timers/promises'",
    "await sleep(Number(process.env.E2E_SLOWBODY_MS ?? 21000))",
    "process.stdout.write('agent-man \\u00B7 e2e \\u6162\\u672C\\u4F53\\n')",
    '',
  ].join('\n'), 'utf8')
  writeCmd(path.join(d9, 'agent-man-slowbody.cmd'), slowBodyJs)

  const failBodyJs = path.join(RUN, 'failbody.mjs')
  fs.writeFileSync(failBodyJs, [
    "process.stderr.write('! E2E 本体炸了：原文样本（e2e failbody）\\n')",
    'process.exit(2)',
    '',
  ].join('\n'), 'utf8')
  writeCmd(path.join(d9, 'agent-man-failbody.cmd'), failBodyJs)

  const empty = mkdirp(path.join(RUN, 'bin', 'empty'))

  return { slow, plug, rec, recJs, slowJs, nest, nestJs, d9, slowBodyJs, failBodyJs, empty }
}

// ── F1/F2/F3 静态扫描
// ─────────────────────────────────────────────────────
export function repoFiles(dir) {
  return listFiles(dir)
    .filter((f) => !f.startsWith('.git/') && !f.startsWith('node_modules/'))
    .map((f) => path.join(dir, f))
    .filter((f) => fs.statSync(f).isFile())
}

export function scanSecrets(dir) {
  // 只抓「疑似真实凭据的字符串字面量」，不抓变量名/错误消息里的 token 字样：
  //   1) key = "长字面量"（key 含 token/secret/password/api_key/bearer）
  //   2) Bearer <长串>
  //   3) 手机号 1[3-9]\d{9}
  //   4) 裸的高熵长字面量（≥24 位十六进制 / ≥32 位 base64 字符）
  // 字面量里出现 test|fake|example|mock|demo|占位|假|${ 视为清晰 mock，放行。
  const mockRe = /(test|fake|example|mock|demo|placeholder|占位|假|\$\{)/i
const ASSIGN_SRC =
  '(token|secret|password|passwd|api_key|apikey|access_key|bearer)[\'"\`\\s]*' +
  '[:=]\\s*[\'"\`]([^\'"\`\\n]{8,})[\'"\`]'
const assignRe = new RegExp(ASSIGN_SRC, 'i')
  const bearerRe = /Bearer\s+([A-Za-z0-9._~+/=-]{12,})/i
  const phoneRe = /(^|[^\d])1[3-9]\d{9}($|[^\d])/
  const hexRe = /['"`]([0-9a-fA-F]{24,})['"`]/
  const b64Re = /['"`]([A-Za-z0-9+/]{32,}={0,2})['"`]/
  const hits = []
  for (const file of repoFiles(dir)) {
    const rel = path.relative(dir, file)
    if (rel === 'package-lock.json') continue
    // tmp/ 是被 .gitignore 覆盖的工作目录（F2 已单独验），里面的 state.json 只有哈希，不算凭据
    if (/^tmp[\\/]/.test(rel)) continue
    let text = ''
    try {
      text = fs.readFileSync(file, 'utf8')
    } catch {
      continue
    }
    const lines = text.split('\n')
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i]
      if (line.trim().startsWith('//') || line.trim().startsWith('*') || line.trim().startsWith('#')) continue
      // hash/digest/sha 的十六进制是摘要，不是凭据
      if (/['"]?(hash|digest|sha256|sha1|checksum)['"]?\s*:/.test(line)) continue
      const m = assignRe.exec(line)
      const b = bearerRe.exec(line)
      const h = hexRe.exec(line)
      const s = b64Re.exec(line)
      if (!m && !b && !h && !s && !phoneRe.test(line)) continue
      const value = m?.[2] ?? b?.[1] ?? h?.[1] ?? s?.[1] ?? line
      const mock = mockRe.test(value) || mockRe.test(line)
      hits.push({ file: rel, line: i + 1, text: line.trim().slice(0, 160), mock })
    }
  }
  return hits
}

// ── 数据准备
// ────────────────────────────────────────────
export async function seedHome(homeDir, memoryText) {
  fs.rmSync(homeDir, { recursive: true, force: true })
  mkdirp(homeDir)
  const event = await runAm(homeDir, ['event', 'add', 'E2E 事件：今晚九点做插件联调', '--imp', '2', '--json'])
  if (event.code !== 0) throw new Fail(`seed event add 失败：exit ${event.code} ${event.stderr.trim()}`)
  let eventId = ''
  try {
    eventId = JSON.parse(event.stdout).id
  } catch {}
  const memArgs = ['memory', 'add', memoryText, '--key', '工程·联调', '--json']
  if (eventId) memArgs.push('--from', eventId)
  const mem = await runAm(homeDir, memArgs)
  if (mem.code !== 0) throw new Fail(`seed memory add 失败：exit ${mem.code} ${mem.stderr.trim()}`)
  const note = await runAm(homeDir, ['note', 'add', 'E2E 便条：同步前先跑 dry-run', '--trigger', '下次联调',
    '--json'])
  if (note.code !== 0) throw new Fail(`seed note add 失败：exit ${note.code} ${note.stderr.trim()}`)
  return { eventId, event, mem, note }
}

// 零件那行只有情绪够高才上屏（src/mind/situation.mjs:117-128 的 affect 门：v≥65 且 e≥76），
// 而基线是 (50,60)——所以想验证「零件行真的上了屏」，必须先用本体 CLI 把两轴抬上去。
export async function raiseAffect(homeDir) {
  const v = await runAm(homeDir, ['affect', 'set', '愉悦', '80', '--why', 'E2E：验证零件行上屏', '--json'])
  if (v.code !== 0) throw new Fail(`affect set 愉悦 失败：exit ${v.code} ${v.stderr.trim()}`)
  const e = await runAm(homeDir, ['affect', 'set', '精力', '90', '--why', 'E2E：验证零件行上屏', '--json'])
  if (e.code !== 0) throw new Fail(`affect set 精力 失败：exit ${e.code} ${e.stderr.trim()}`)
  let snap = null
  try {
    snap = JSON.parse(e.stdout).snapshot ?? null
  } catch {}
  return `affect 已抬到 v=${snap?.v ?? '?'} e=${snap?.e ?? '?'}（门槛 v≥65 e≥76）`
}

export function docSlugOf(rec) {
  if (rec.createdSlug) return rec.createdSlug
  const m = /\/docs\/([^/?]+)/.exec(rec.path)
  if (!m) return null
  const seg = decodeURIComponent(m[1])
  // PUT /docs/{doc_id}：语雀拿 id 更新，不是 slug —— 查 id→slug 表还原成人能认的篇名
  return fake.idToSlug.get(seg) ?? seg
}
