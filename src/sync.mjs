// 编排：先问本体要数据（一律走 CLI，不直接读 ~/.agent-man），渲染成两篇，再决定要不要推。
// 三种用途共用同一套"取数 + 判断落后"：无参的一行、status 的表格、sync 的真实推送。
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { createApi } from './api.mjs'
import {
  DOC_SPECS,
  NO_NAMESPACE_LINE,
  dataHomeOf,
  fail,
  homeOf,
  msysHomeHint,
  requireToken,
  resolveAgentMan,
  resolveConfig,
} from './config.mjs'
import { renderMemory } from './render-memory.mjs'
import { renderSituation } from './render.mjs'
import { stampOf } from './render-shared.mjs'
import { hashOf, loadState, saveState } from './state.mjs'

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

function toDate(value) {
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

// 两篇都从本体现取现渲：哈希只算 core，而 core 只由稳定内容构成（不含生成时刻、页脚、
// 也不含"3h 前 / 夜深了"这类随钟走的文案），否则幂等永远不成立。
// 目标库的来源有先后：YUQUE_NAMESPACE > state.json 里记的上次库名。state 必须先把出来，
// 所以这里先读盘、再解析配置——读 state 只是读，无参模式"零写盘"的承诺不受影响。
// 读出来的 state 与警告一并带回去：三个用途（无参 / status / sync）都要它们，不重复读盘。
export async function buildDocs(env = process.env, options = {}) {
  const now = toDate(options.now)
  const warnings = []
  // 路径写错（MSYS 风格）时本体只会给出空数据，不报错：这一趟写出去的空文档必须提前说破，
  // 否则留档看着成功、内容是空的。
  const msysHint = msysHomeHint(env)
  if (msysHint !== null) warnings.push(msysHint)
  const home = homeOf(env)
  const state = loadState(home, (one) => warnings.push(one))
  // 沿用上次的库名只对"读"成立：无参和 status 说清"上次往哪写"就够了。sync 是写操作，
  // 目标必须每次由人明说——它传 useStateNamespace: false，缺 YUQUE_NAMESPACE 就退 64。
  const inherited = options.useStateNamespace === false ? null : state.namespace
  // 读 state 时攒下的 `! ` 警告还没机会交出去就要抛了（配置错、本体慢）：挂在错误上带走，
  // 否则"坏 state.json 当空状态"那句警告在这两条最需要它的路上恰好被吞掉。
  let cfg
  try {
    cfg = resolveConfig(env, { tokenFile: options.tokenFile, namespace: inherited })
  } catch (e) {
    if (e !== null && typeof e === 'object' && e.warnings === undefined) e.warnings = warnings
    throw e
  }
  let sources
  try {
    sources = await collectSources(env, { deadlineMs: options.deadlineMs })
  } catch (e) {
    if (e !== null && typeof e === 'object' && e.warnings === undefined) e.warnings = warnings
    throw e
  }
  const stamp = stampOf(now)
  const docs = cfg.docs.map((spec) => {
    const common = { stamp, home: sources.home, version: sources.version }
    const rendered = spec.key === 'situation'
      ? renderSituation({ ...common, scene: sources.scene })
      : renderMemory({ ...common, memory: sources.memory, rules: sources.rules, self: sources.self })
    return { ...spec, core: rendered.core, body: rendered.body, hash: hashOf(rendered.core) }
  })
  return { cfg, sources, docs, stamp, now, state, warnings }
}

function judge(doc, state) {
  const prev = state.docs[doc.slug]
  if (prev === undefined) return { stale: true, why: '还没同步过' }
  if (prev.hash !== doc.hash) return { stale: true, why: '内容变了' }
  return { stale: false, why: '一致' }
}

// "多久以前"只给到一位单位：12m / 3h / 2d，够用且省 cost。
export function agoOf(lastAt, now) {
  const at = Date.parse(lastAt)
  if (!Number.isFinite(at)) return null
  const minutes = Math.max(0, Math.round((toDate(now).getTime() - at) / 60000))
  if (minutes < 1) return '刚刚'
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h`
  return `${Math.floor(hours / 24)}d`
}

// "刚刚"是给人读的：后面再补"前"就成了"刚刚 前"，这里统一处置。
export function agoPhrase(ago) {
  if (ago === null) return '刚同步过'
  return ago === '刚刚' ? '刚同步过' : `${ago} 前`
}

// 无参模式：只读一行，不联网、不写盘（读 state.json 只是读，不落笔）。
// 本体骨架会把多行折成一行并加 "· …（yuQue）"，所以这里既不自带前缀也不换行，控制在 ~30 cost。
// 缺**配置**必须退 0 并给一句话：这一行是"答话"，退非 0 会被本体记进 failures 并出 `! ` 噪声。
// 但"本体找不到/本体超时"是**依赖**缺失（design §8 的 69 / 75），照旧往上抛——那件事该被看见，
// 而且它不是读者改一行环境变量就能好的事，混进"一行答话"里只会让人以为插件坏了。
// 64 只留给真正要动世界的两个入口（sync / status），它们能让人去改配置。
// 所以这里把**一切**带 64 的配置错都降级：只认 kind 等于 'no-namespace' 时漏掉的
// checkNamespace / positiveInt / base 校验（那份纯 64 没有 kind），会一路冒到 main 退回 64，
// 与 README「缺配置退 0」直接冲突（复现：YUQUE_NAMESPACE=abcdef、YUQUE_API_BASE=ftp://x、
// YUQUE_TIMEOUT_MS=0 都退 64）。69 / 75 是**依赖**缺失（design §8），照旧往上抛。
export async function senseLine(env = process.env, options = {}) {
  const now = toDate(options.now)
  let built
  try {
    built = await buildDocs(env, {
      now,
      tokenFile: options.tokenFile,
      deadlineMs: options.deadlineMs ?? SENSE_DEADLINE_MS,
    })
  } catch (e) {
    const kept = Array.isArray(e?.warnings) ? e.warnings : []
    if (e?.kind === 'no-namespace') {
      return { line: NO_NAMESPACE_LINE, stale: null, warnings: kept, cfg: null, state: null, problem: e }
    }
    // 总期限到了：不是本体坏了，是这一行等不起了——照"缺配置"一个口径，退 0 说一句话。
    if (e?.kind === 'deadline') {
      const warnings = [...kept, e.message]
      return { line: SENSE_TIMEOUT_LINE, stale: null, warnings, cfg: null, state: null, problem: e }
    }
    if (e?.exitCode === 64) {
      const warnings = [...kept, e.message]
      return { line: BAD_CONFIG_LINE, stale: null, warnings, cfg: null, state: null, problem: e }
    }
    throw e
  }
  const { state, warnings } = built
  const changed = built.docs.filter((doc) => judge(doc, state).stale)
  const stale = changed.length
  const ago = state.lastAt === null ? null : agoOf(state.lastAt, now)

  let line
  if (stale === 0) {
    line = `语雀：与本体一致（${agoPhrase(ago)}）`
  } else if (ago === null) {
    line = `语雀：还没同步过，待推送 ${stale} 篇`
  } else {
    const label = stale === built.docs.length ? '处境和记忆' : changed.map((doc) => doc.label).join('、')
    line = `语雀：${label}待推送（${agoPhrase(ago)}）`
  }
  return { line, stale, warnings, cfg: built.cfg, state }
}

// status：纯本地（不联网），把"每篇是否落后"摊开；--json 只出一行。
// 它是本地状态的入口，缺库在这里才退 64：状态得说清"上次往哪个库写的"，猜一个就是撒谎。
export async function statusView(env = process.env, options = {}) {
  const now = toDate(options.now)
  const built = await buildDocs(env, { now, tokenFile: options.tokenFile })
  const { state, warnings } = built
  const ago = state.lastAt === null ? null : agoOf(state.lastAt, now)
  const docs = built.docs.map((doc) => {
    const prev = state.docs[doc.slug]
    const verdict = judge(doc, state)
    return {
      key: doc.key,
      label: doc.label,
      slug: doc.slug,
      title: doc.title,
      url: prev === undefined ? null : prev.url,
      hash: doc.hash,
      syncedAt: prev === undefined ? null : prev.syncedAt,
      stale: verdict.stale,
      why: verdict.why,
    }
  })
  const lines = [
    `语雀 · ${built.cfg.namespace}（数据目录 ${built.cfg.home}）`,
    `  上次同步  ${state.lastAt === null ? '还没同步过' : `${state.lastAt}（${agoPhrase(ago)}）`}`,
  ]
  if (state.tocPending === true) lines.push('  目录树    上次没挂上，下次 sync 会补')
  for (const one of docs) {
    lines.push(`  ${one.label}  ${one.slug}  ${one.why}${one.url === null ? '' : `  ${one.url}`}`)
  }
  return { cfg: built.cfg, state, docs, warnings, lines, ago }
}

export function statusJson(view) {
  return JSON.stringify({
    namespace: view.cfg.namespace,
    home: view.cfg.home,
    lastAt: view.state.lastAt,
    tocAt: view.state.tocAt ?? null,
    tocPending: view.state.tocPending === true,
    docs: view.docs,
  })
}

// ---- 目录树 --------------------------------------------------------------
//
// 真实库的 toc_yml 是语雀内部目录（replay 实测，见 docs/yuque-api-facts.md）：
//   - type: META
//     version_id: 0
//     count: 2
//   - type: DOC
//     uuid: …
//     doc_id: 900001
//     level: 1
//     url: agent-man-situation      ← 裸 slug，不是 /ns/slug
// 所以挂树只有一条正路：先读出已有 DOC 节点判重，再 PUT /repos/{ns}/toc 逐条 appendNode。
// 整棵 toc_yml 回写（PUT /repos/{ns} + {toc}）会盖掉别人的内部目录，api.mjs 里已经删掉了。
const KEY_LINE = /^\s*(?:-\s+)?([A-Za-z_][\w-]*):\s*(.*)$/

function scalarOf(text) {
  const one = text.trim()
  if (one.length >= 2 && one.startsWith('"') && one.endsWith('"')) {
    return one.slice(1, -1).replace(/\\"/g, '"')
  }
  if (one.length >= 2 && one.startsWith("'") && one.endsWith("'")) return one.slice(1, -1)
  return one
}

// 只做"读出节点列表"这一件事：读得出就返回节点数组，认不出形状返回 null（调用方据此跳过挂树并说明）。
// 不去理解 YAML 全集——这是语雀自己生成的文本，我们只要 type / doc_id / url 三个字段。
export function tocNodesOf(tocYml) {
  if (tocYml === undefined || tocYml === null || tocYml === '') return []
  if (typeof tocYml !== 'string') return null
  const nodes = []
  let current = null
  for (const raw of tocYml.replace(/\r\n/g, '\n').split('\n')) {
    const line = raw.replace(/\s+$/, '')
    if (line.trim() === '') continue
    const hit = KEY_LINE.exec(line)
    if (hit === null) return null
    if (/^\s*-\s+/.test(line)) {
      current = {}
      nodes.push(current)
    } else if (current === null) {
      return null
    }
    current[hit[1]] = scalarOf(hit[2])
  }
  return nodes
}

// 判重索引：doc_id 或裸 slug，命中任一就算已经在树上。
// 旧实现只认 `/ns/slug`，而真实节点的 url 是裸 slug → 同一篇文档每 sync 一次就多挂一个节点。
// 顺手兼容老写法（/ns/slug）：拿最后一段当 slug 比。
function tocIndex(nodes) {
  const ids = new Set()
  const slugs = new Set()
  for (const node of nodes) {
    if (String(node?.type ?? '').toUpperCase() !== 'DOC') continue
    if (node.doc_id !== undefined && node.doc_id !== '') ids.add(String(node.doc_id))
    if (typeof node.url === 'string' && node.url !== '') {
      slugs.add(node.url)
      slugs.add(node.url.replace(/^\/+/, '').split('/').pop())
    }
  }
  return { ids, slugs }
}

// 还需要挂的文档。节点列表认不出形状时返回 null，由调用方决定"跳过这一趟、下次再挂"。
export function missingTocDocs(nodes, docs) {
  if (nodes === null) return null
  const { ids, slugs } = tocIndex(nodes)
  return docs.filter((doc) => {
    if (doc.id !== null && doc.id !== undefined && ids.has(String(doc.id))) return false
    return !slugs.has(doc.slug)
  })
}

// doc_id 原样留着：语雀的 doc_ids 要的是数字，别在最后一步把 1000 变成 '1000'。
function idValueOf(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '') return value.trim()
  return null
}

// 已经挂过但没记住 id 的文档（上次挂树失败/state 里只记了 slug）：查一次详情补 id。
// 只在这条补挂路径上多发 GET，正文没变的话平时一个请求都不发。
async function docIdOf(api, slug) {
  const found = await api.getDoc(slug)
  const id = found.exists ? idValueOf(found.doc?.id) : null
  if (id === null) throw fail(1, `挂目录树缺 doc_id（${slug}）：语雀详情里没有 id，这一趟只补了正文`)
  return id
}

const ONLY_KEYS = DOC_SPECS.map((spec) => spec.key)

// --only 的合法性一眼能判：合法键就是写死的那两篇，不必等四份取数问完再报错
// （实测 `sync --dry-run --only bogus` 白等 7.4s 才退 64，这段时间它一个字的活也没干）。
export function assertOnly(only) {
  if (only === null || only === undefined) return null
  if (ONLY_KEYS.includes(only)) return only
  throw fail(64, `--only 只认 ${ONLY_KEYS.join(' 或 ')}，拿到「${only}」`)
}

function pickDocs(all, only) {
  if (only === null || only === undefined) return all
  return all.filter((doc) => doc.key === only)
}

function dryLine(doc, prev, why) {
  return `将${prev === undefined ? '创建' : '更新'} ${doc.label} → ${doc.slug}（${why}）`
}

// sync：渲染 → 比哈希 → 没变跳过（幂等）→ 变了才 GET 判存在再 POST/PUT。
// 三件事分开记账：正文（hash+syncedAt）、目录树（tocAt/tocPending）、上次同步（lastAt）。
// 之所以要单独记目录树：正文 POST 成功后语雀不会自动挂进左侧树，而挂树是另一次写；
// 缺 repo 写权限时正文能成、树挂不上，下次必须只补树、不重发正文。
export async function syncRun(env = process.env, options = {}) {
  const now = toDate(options.now)
  // 参数错先退 64：这比"问完本体再告诉人开关写错了"快一个数量级，也不白起四个进程。
  assertOnly(options.only)
  // useStateNamespace: false —— 写操作不许靠"上次往哪写"猜目标，缺 YUQUE_NAMESPACE 直接 64。
  const built = await buildDocs(env, { now, tokenFile: options.tokenFile, useStateNamespace: false })
  const cfg = built.cfg
  // 只对真要动的那几篇判哈希：--only 时不该因为另一篇变了就多发请求。
  const docs = pickDocs(built.docs, options.only)
  const dryRun = options.dryRun === true
  const warnings = built.warnings
  const state = built.state
  // 写下"这一趟真往哪个库写了"：下次不设 YUQUE_NAMESPACE 时，无参与 status 靠它沿用，
  // 而不是退回某个代码里钉死的库名（那既可能写错地方，也会把别人的库名留在源码里）。
  // dry-run 不落盘，所以这个赋值只在真写那几条路上被 saveState 带出去。
  state.namespace = cfg.namespace
  const report = new Map()
  const planned = []

  for (const doc of docs) {
    const prev = state.docs[doc.slug]
    const verdict = judge(doc, state)
    if (verdict.stale === false) {
      report.set(doc.slug, `没变，跳过 ${doc.label}`)
      continue
    }
    if (dryRun === true) {
      report.set(doc.slug, dryLine(doc, prev, verdict.why))
      continue
    }
    planned.push(doc)
  }
  const linesInOrder = () => docs.map((doc) => report.get(doc.slug)).filter((one) => typeof one === 'string')

  if (dryRun === true) {
    return { code: 0, lines: linesInOrder(), warnings, wrote: 0, cfg, state, stamp: built.stamp }
  }

  // 正文没变、目录树也没欠账：这一趟一个请求都不用发（幂等就是"什么都不做"）。
  const tocOwed = cfg.toc === true && state.tocPending === true
  if (planned.length === 0 && tocOwed === false) {
    state.lastAt = built.stamp
    saveState(cfg.home, state)
    return { code: 0, lines: linesInOrder(), warnings, wrote: 0, cfg, state, stamp: built.stamp }
  }

  const token = requireToken(cfg)
  const api = options.api ?? createApi({
    base: cfg.base,
    namespace: cfg.namespace,
    token,
    timeoutMs: cfg.timeoutMs,
    fetch: options.fetch,
  })
  let wrote = 0
  // 本次写出来的 doc_id：挂树要用它，别再多查一次详情。
  const docIds = new Map()

  for (const doc of planned) {
    const found = await api.getDoc(doc.slug)
    let saved
    if (found.exists) {
      const patch = { title: doc.title, body: doc.body, slug: doc.slug }
      saved = await api.updateDoc(found.doc.slug ?? doc.slug, patch)
      report.set(doc.slug, `已更新 ${doc.label} → ${api.docUrl(doc.slug)}`)
    } else {
      saved = await api.createDoc({ title: doc.title, slug: doc.slug, body: doc.body })
      report.set(doc.slug, `已创建 ${doc.label} → ${api.docUrl(doc.slug)}`)
    }
    const docId = idValueOf(saved?.id ?? found.doc?.id)
    if (docId !== null) docIds.set(doc.slug, docId)
    state.docs[doc.slug] = {
      title: doc.title,
      url: api.docUrl(doc.slug),
      hash: doc.hash,
      syncedAt: built.stamp,
    }
    state.lastAt = built.stamp
    // 每篇写完就落盘：目录树失败或中途断网时，下次不会再重发这两篇正文。
    saveState(cfg.home, state)
    wrote += 1
  }

  // 全部一致也算走了一趟，更新 lastAt（哈希没变，所以下次还是"跳过"）。
  if (wrote === 0) state.lastAt = built.stamp

  // 目录树：只有真动过正文、或上次欠着挂树时才碰它；并且只走 appendNode 增量接口。
  // 403/401 之类挂不上算"部分成功"：正文已经落库、state 照落，下次只重试挂树。
  let tocProblem = null
  const mounted = cfg.docs
    .filter((doc) => state.docs[doc.slug] !== undefined)
    .map((doc) => ({ slug: doc.slug, id: docIds.get(doc.slug) ?? null }))
  const includeToc = cfg.toc === true && mounted.length > 0 && (wrote > 0 || tocOwed === true)
  if (includeToc) {
    try {
      const repo = await api.getRepo()
      const nodes = tocNodesOf(repo.toc_yml)
      if (nodes === null) {
        state.tocPending = true
        warnings.push('库里的 toc_yml 认不出形状（不是节点列表）：这一趟跳过目录树，正文已经写好了')
      } else {
        for (const one of missingTocDocs(nodes, mounted)) {
          await api.appendTocNode(one.id ?? await docIdOf(api, one.slug))
        }
        state.tocPending = false
        state.tocAt = built.stamp
      }
    } catch (e) {
      state.tocPending = true
      tocProblem = e
    }
  }

  saveState(cfg.home, state)
  return {
    code: tocProblem === null ? 0 : 1,
    lines: linesInOrder(),
    warnings,
    wrote,
    cfg,
    state,
    stamp: built.stamp,
    tocProblem,
  }
}