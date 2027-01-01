// 联调共享账本、进程与临时目录工具；对外仍是 tools/integration.mjs 一个入口。
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { fake, startFake, stopFake } from './fake-yuque.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
// 本体仓库按三条线索依次找，都不中就说清楚退 2：
//   1) AGENT_MAN_REPO  2) 兄弟目录 ../agent-man  3) 当前目录自己就是本体仓库
// 默认插件仓库根就是 tools/ 的上一级；AGENT_MAN_YUQUE_REPO 是给「从别处跑同一份 harness」留的口子。
export const YQ = process.env.AGENT_MAN_YUQUE_REPO
  ? path.resolve(process.env.AGENT_MAN_YUQUE_REPO)
  : path.resolve(HERE, '..')
export const AM = (() => {
  const cands = [process.env.AGENT_MAN_REPO, path.resolve(YQ, '..', 'agent-man'), process.cwd()]
  for (const cand of cands) {
    if (!cand) continue
    const root = path.resolve(cand)
    if (fs.existsSync(path.join(root, 'bin', 'agent-man.mjs'))) return root
  }
  process.stderr.write('! 找不到本体仓库：设 AGENT_MAN_REPO 指到 agent-man 仓库根（含 bin/agent-man.mjs）\n')
  process.exit(2)
})()
export const AM_BIN = path.join(AM, 'bin', 'agent-man.mjs')
export const YQ_BIN = path.join(YQ, 'bin', 'agent-man-yuQue.mjs')
// 全部临时产物（假零件、假家目录、记录器日志）都生在这一个目录里，跑完全删。
// 落点选插件仓库自己的 tmp/（.gitignore 已覆盖）：不进系统临时目录（工作区约定），
// 也不污染仓库可见树；名字带 pid + 随机后缀，同机两份并发互不相干。
const RUN_TRUNK = path.join(YQ, 'tmp')
fs.mkdirSync(RUN_TRUNK, { recursive: true })
export const RUN = fs.mkdtempSync(path.join(RUN_TRUNK, `int-${process.pid}-`))

export const NODE = process.execPath
export const FAKE_TOKEN = 'test-token-not-real'

// ── 选择器：node integration.mjs --only=A,B,C2,F ───────────────────────────
// 没被选中的断言记 pending（不算失败），这样修前/修后可以分组跑，一条命令仍是全量。
export const ONLY = (() => {
  const hit = process.argv.find((one) => one.startsWith('--only='))
  if (hit === undefined) return null
  return hit.slice('--only='.length).split(',').map((one) => one.trim()).filter(Boolean)
})()

export function chosen(id) {
  if (ONLY === null) return true
  return ONLY.includes(id) || ONLY.includes(id.charAt(0))
}

// ── 断言账本
// ───────────────────────────────────────────
export const R = []
export class Fail extends Error {}
export class Skip extends Error {}

export function record(id, title, status, evidence) {
  R.push({ id, title, status, evidence })
  const tag = status === 'pass' ? 'PASS' : status === 'fail' ? 'FAIL' : status === 'skip' ? 'SKIP' : 'PEND'
  process.stdout.write(`${tag} ${id}  ${title}\n      ${evidence}\n`)
}

export async function check(id, title, fn) {
  if (!chosen(id)) return record(id, title, 'pending', '本次未跑：--only 没选它（待修完回归）')
  try {
    const evidence = await fn()
    record(id, title, 'pass', evidence)
  } catch (e) {
    if (e instanceof Skip) return record(id, title, 'skip', e.message)
    record(id, title, 'fail', e instanceof Fail ? e.message : `异常：${e && e.stack ? e.stack.split('\n')[
      0] : e}`)
  }
}

// ── 进程工具
// ────────────────────────────────────────────
export function runNode(script, args, { env = {}, cwd, timeout = 20000 } = {}) {
  return new Promise((resolve) => {
    const started = Date.now()
    const child = spawn(NODE, [script, ...args], {
      cwd,
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    const out = []
    const err = []
    child.stdout.on('data', (c) => out.push(c))
    child.stderr.on('data', (c) => err.push(c))
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
    }, timeout)
    child.on('close', (code, signal) => {
      clearTimeout(timer)
      resolve({
        code: code ?? (signal ? 128 : 1),
        signal,
        stdout: Buffer.concat(out).toString('utf8'),
        stderr: Buffer.concat(err).toString('utf8'),
        ms: Date.now() - started,
      })
    })
    child.on('error', (e) => {
      clearTimeout(timer)
      resolve({ code: 127, stdout: '', stderr: String(e && e.message), ms: Date.now() - started })
    })
  })
}

export function runAm(homeDir, args, env = {}) {
  return runNode(AM_BIN, args, { env: { AGENT_MAN_HOME: homeDir, ...env } })
}

export function runPlugin(args, env = {}, opts = {}) {
  return runNode(YQ_BIN, args, {
    timeout: opts.timeout ?? 20000,
    env: {
      YUQUE_API_BASE: fake.base,
      YUQUE_TOKEN: FAKE_TOKEN,
      YUQUE_API_TOKEN: FAKE_TOKEN,
      YUQUE_NAMESPACE: 'e2e-ns/e2e-book',
      YUQUE_REPO: 'e2e-book',
      AGENT_MAN_YUQUE_HOME: path.join(RUN, 'homes', 'yuque'),
      ...env,
    },
  })
}

export function mkdirp(p) {
  fs.mkdirSync(p, { recursive: true })
  return p
}

export function freshDir(p) {
  fs.rmSync(p, { recursive: true, force: true })
  return mkdirp(p)
}

export function listFiles(dir) {
  const out = []
  const walk = (d, rel) => {
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      const r = rel ? `${rel}/${ent.name}` : ent.name
      if (ent.isDirectory()) walk(path.join(d, ent.name), r)
      else out.push(r)
    }
  }
  if (fs.existsSync(dir)) walk(dir, '')
  return out
}

// 一行报价：半角 × 0.28 + 全角 × 1.0（本体 src/core/cost.mjs，常量 COST_ASCII/COST_WIDE）。
const WIDE_SRC =
  '[\\u1100-\\u115F\\u2E80-\\u303E\\u3041-\\u33FF\\u3400-\\u4DBF\\u4E00-\\u9FFF' +
  '\\uA000-\\uA4CF\\uAC00-\\uD7A3\\uF900-\\uFAFF\\uFE10-\\uFE19\\uFE30-\\uFE6F' +
  '\\uFF00-\\uFF60\\uFFE0-\\uFFE6\\u2600-\\u27BF\\u{1F000}-\\u{1FAFF}]'
const WIDE_RE = new RegExp(WIDE_SRC, 'u')
export function lineCost(s) {
  let used = 0
  for (const ch of String(s)) used += WIDE_RE.test(ch) ? 1.0 : 0.28
  return used
}
export const pluginPresent = fs.existsSync(YQ_BIN)
export { fake, startFake, stopFake }
