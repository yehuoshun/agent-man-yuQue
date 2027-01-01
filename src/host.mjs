// 本体侧：问本体的 CLI 子进程与 env 筛选（不直接读 ~/.agent-man），四种取数都从这里走。
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { dataHomeOf, fail, resolveAgentMan } from './config.mjs'

const RUN_TIMEOUT_MS = 20000

// 无参那一行的总期限：声明出去的 timeout_ms 是 5000（src/describe.mjs），骨架到点就硬杀；
// 单条命令的 20s 与语雀自己的 15s 叠起来根本兑现不了那个声明（实测假本体睡 7s 时无参跑 7.4s，
// 真骨架按 5000ms 硬杀 → failures 里一句"yuQue 超时"，读者看到的却是"零件坏了"）。
// 所以无参自己卡一条 4s 总期限，留 1s 给进程启动与渲染：答不上来就退 0 说一句话，别等被杀。
export const SENSE_DEADLINE_MS = 4000
export const SENSE_TIMEOUT_LINE = '语雀：本体这次没答上来'

// 无参只说一行：缺库有自己那句更贴切的话；别的配置错（库名写错、基址不是 http(s)、
// 超时不是正整数）同样是"读者改一行环境变量"的事，同样退 0 给一句答话——
// 具体错在哪个键由 stderr 那行 `! ` 说清（无参退非 0 会被本体记进 failures）。
export const BAD_CONFIG_LINE = '语雀：配置有问题，先看 ! 那行'

export function toDate(value) {
  if (value instanceof Date) return value
  if (typeof value === 'number' && Number.isFinite(value)) return new Date(value)
  return new Date()
}

function firstLine(text) {
  const lines = String(text ?? '').split(/\r?\n/).map((one) => one.trim()).filter(Boolean)
  return lines.length === 0 ? '' : lines[0]
}

// 递给本体的 env 要筛：语雀令牌只在这一个进程里用，本体不需要凭据，凭据不该离开本进程；
// 插件自己的 AGENT_MAN_YUQUE_* 对本体的配置表来说是"不认识的键"，它每次都会刷一行
// 「环境变量 … 不对应任何配置键」的警告（噪声，还把插件的内部变量名抖出去）。
// 本体自己要的一律留着（AGENT_MAN_HOME、PATH、ComSpec、SystemRoot、PATHEXT …）：Windows 上少一个就起不来。
const HOST_ENV_HIDDEN = /^(?:YUQUE_TOKEN|AGENT_MAN_YUQUE_)/i

export function envForHost(env) {
  const out = {}
  for (const key of Object.keys(env ?? {})) {
    if (HOST_ENV_HIDDEN.test(key)) continue
    out[key] = env[key]
  }
  return out
}

// Windows 上 .cmd/.bat 只能靠 cmd.exe 跑；路径里常有空格（Program Files），得自己加引号，
// 否则拼出来的命令行第一段就被截断了（实测：不加引号会报 "'…\probe' is not recognized"）。
function quoted(text) {
  return /[\s"]/.test(text) ? `"${text}"` : text
}

// 取消（兄弟调用先坏了，或调用方不要了）：不是本体的错，也不是超时，别让它冒充 75 的文案。
function cancelled(args) {
  const e = fail(75, `agent-man 还没答上来就被取消了（${args.join(' ')}）`)
  e.cancelled = true
  return e
}

const OUT_MAX = 8 * 1024 * 1024

// 调本体：一条命令一个进程，stdout 只当数据用。
// 退出码契约要分清三件事：本体超时（到点被杀）是 75（超时，不是缺失），
// 本体找不到是 69（依赖缺失），本体自己说不（非 0 且 stderr 有原文）也是 69，但要把原文带上。
// 这里是 async 的：四份取数彼此不依赖，串行跑在 Windows 上要 0.9s 上下，而注入那边只等
// parts.deadline（默认 1200ms）——串行几乎必然超期（实测 1.3–1.6s，建议行整块被丢）。
// 一条命令仍是一个进程，只是四条一起跑；`signal` 用来在一条坏掉时把兄弟调用撤掉。
export function runAgentMan(bin, args, options = {}) {
  const env = envForHost(options.env ?? process.env)
  const timeoutMs = options.timeoutMs ?? RUN_TIMEOUT_MS
  const signal = options.signal ?? null
  const bulk = [...bin.prefix, ...args]
  const useShell = process.platform === 'win32' && /\.(cmd|bat)$/i.test(bin.cmd)
  // 走 shell 时整条命令行自己拼成一个参数、args 传空数组：Node 24 对
  // 「shell: true 还带 args」会打 DEP0190 弃用警告，而我们本来就不需要它的拼接。
  const command = useShell ? [bin.cmd, ...bulk].map((one) => quoted(one)).join(' ') : bin.cmd
  const argv = useShell ? [] : bulk
  return new Promise((resolve, reject) => {
    if (signal !== null && signal.aborted === true) {
      reject(cancelled(args))
      return
    }
    const child = spawn(command, argv, {
      env,
      shell: useShell,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    let out = ''
    let errText = ''
    let timedOut = false
    let done = false
    let timer = null
    function finish(settle, value) {
      if (done) return
      done = true
      clearTimeout(timer)
      if (signal !== null) signal.removeEventListener('abort', onAbort)
      settle(value)
    }
    function onAbort() {
      child.kill()
      finish(reject, cancelled(args))
    }
    timer = setTimeout(() => {
      timedOut = true
      child.kill()
    }, timeoutMs)
    if (signal !== null && typeof signal.addEventListener === 'function') {
      signal.addEventListener('abort', onAbort, { once: true })
    }
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    // 上限照 spawnSync 的 maxBuffer 抄：超了就只留前面这段，别把内存吃光。
    child.stdout.on('data', (chunk) => { if (out.length < OUT_MAX) out += chunk })
    child.stderr.on('data', (chunk) => { if (errText.length < OUT_MAX) errText += chunk })
    child.on('error', (e) => {
      const code = e.code ?? ''
      finish(reject, fail(69, `起不来 agent-man（${bin.cmd}）：${code === '' ? e.message : code}`))
    })
    child.on('close', (status, killedBy) => {
      if (timedOut === true || (killedBy !== null && killedBy !== undefined)) {
        finish(reject, fail(75, `agent-man 超过 ${timeoutMs}ms 没答上来（${args.join(' ')}）`))
        return
      }
      if (status !== 0) {
        const why = firstLine(errText)
        const tail = why === '' ? '' : `：${why}`
        finish(reject, fail(69, `agent-man 说不行（${args.join(' ')}，exit ${status}）${tail}`))
        return
      }
      finish(resolve, { out, err: errText })
    })
  })
}

async function jsonOf(bin, args, env, signal = null) {
  const text = (await runAgentMan(bin, args, { env, signal })).out.trim()
  try {
    return JSON.parse(text)
  } catch {
    throw fail(69, `agent-man ${args.join(' ')} 没给合法 JSON：${text.slice(0, 80)}`)
  }
}

function readPackageVersion(file) {
  try {
    const doc = JSON.parse(fs.readFileSync(file, 'utf8'))
    return typeof doc.version === 'string' && doc.version !== '' ? doc.version : null
  } catch {
    return null
  }
}

// 版本只用于页脚展示，拿不到就不写这一段——本体没有 --version 开关（探过，exit 2）。
export function agentManVersion(env = process.env, bin = null) {
  const repo = typeof env.AGENT_MAN_REPO === 'string' ? env.AGENT_MAN_REPO.trim() : ''
  if (repo !== '') {
    const fromRepo = readPackageVersion(path.join(repo, 'package.json'))
    if (fromRepo !== null) return fromRepo
  }
  const entry = bin !== null && Array.isArray(bin.prefix) && bin.prefix.length > 0 ? bin.prefix[0] : ''
  if (entry !== '') {
    const guess = readPackageVersion(path.join(path.dirname(path.dirname(entry)), 'package.json'))
    if (guess !== null) return guess
  }
  return null
}

// 取数：四份一律带 --json（形状见 AGENTS.md「数据来源只许走本体 CLI」）。
// 处境曾经取纯文本原样，但那份原文首行是分钟级时间戳（`agent-man · 2026-11-20 00:31`）：
// 拿它当哈希输入等于每分钟"内容变了"，sync 每次都写一遍。改取结构化处境后，
// 时间只进正文、不进哈希（见 render.mjs 的字段判定）。
export async function collectSources(env = process.env, options = {}) {
  const bin = resolveAgentMan(env)
  // 四份取数互不依赖，一起问：串行时四次进程启动在 Windows 上 ≈0.9s，加上插件自身启动/渲染
  // 就到 1.3–1.6s，正好越过注入那边 parts.deadline 的 1200ms（实测五次五次被丢）。
  // 一条坏了就把兄弟撤掉，抛的是先坏的那条——不拿"被取消"冒充真原因。
  const jobs = [
    ['scene', ['context', 'show', '--json']],
    ['memory', ['memory', 'ls', '--json']],
    ['rules', ['rule', 'ls', '--json']],
    ['self', ['self', 'show', '--json']],
  ]
  const ctrl = new AbortController()
  let first = null
  // 有总期限时（只有无参那条路会给）：到点把四份一起撤掉，抛的那条要标出来
  // ——"整条答话等超了"跟"本体自己慢了"是两件事，前者能降级成一句话，后者要照实报 75。
  const deadlineMs = Number.isFinite(options.deadlineMs) && options.deadlineMs > 0 ? options.deadlineMs : 0
  let timer = null
  if (deadlineMs > 0) {
    timer = setTimeout(() => {
      if (first === null) {
        const e = fail(75, `agent-man 没在 ${deadlineMs}ms 内把四份取数答完（无参只等这么久）`)
        e.kind = 'deadline'
        first = e
      }
      ctrl.abort()
    }, deadlineMs)
  }
  const running = jobs.map(([key, args]) => jsonOf(bin, args, env, ctrl.signal).then((value) => [key, value],
    (e) => {
      if (first === null && e?.cancelled !== true) {
        first = e
        ctrl.abort()
      }
      throw e
    }))
  const settled = await Promise.allSettled(running)
  if (timer !== null) clearTimeout(timer)
  if (first !== null) throw first
  const got = Object.fromEntries(settled.map((one) => one.value))
  return {
    bin,
    scene: got.scene,
    memory: got.memory,
    rules: got.rules,
    self: got.self,
    home: dataHomeOf(env),
    version: agentManVersion(env, bin),
  }
}
