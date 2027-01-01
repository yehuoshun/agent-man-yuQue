// 编排：渲染 → 比哈希 → 没变跳过（幂等）→ 变了才 GET 判存在再 POST/PUT，挂树走增量 appendNode。
// 取数在 host.mjs、视图与落后判断在 view.mjs、目录树解析在 toc.mjs，这里只留 sync 本体。
import { createApi } from './api.mjs'
import { DOC_SPECS, fail, requireToken } from './config.mjs'
import { saveState } from './state.mjs'
import { buildDocs, judge } from './view.mjs'
import { toDate } from './host.mjs'
import { docIdOf, idValueOf, missingTocDocs, tocNodesOf } from './toc.mjs'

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
