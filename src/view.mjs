// 视图：两篇都从本体现取现渲，判断是否落后，再拼成无参一行 / status 表格 / --json。
import { hashOf, loadState } from './state.mjs'
import { NO_NAMESPACE_LINE, fail, homeOf, msysHomeHint, resolveConfig } from './config.mjs'
import { renderSituation } from './render.mjs'
import { renderMemory } from './render-memory.mjs'
import { stampOf } from './render-shared.mjs'
import {
  BAD_CONFIG_LINE,
  SENSE_DEADLINE_MS,
  SENSE_TIMEOUT_LINE,
  collectSources,
  toDate,
} from './host.mjs'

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

export function judge(doc, state) {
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
