// D1-D6：同步、幂等、dry-run 与语雀失败分支。
import path from 'node:path'
import {
  AM_BIN, Fail, RUN, Skip, check, pluginPresent, record, runAm, runPlugin,
} from './harness.mjs'
import { fake } from './fake-yuque.mjs'
import { docSlugOf, seedHome } from './fixtures.mjs'

export async function syncChecks({ yqHome }) {
  // ============ D. upsert 判据与幂等 ============
  const dHome = path.join(RUN, 'homes', 'd')
  let dSeed = null
  const D_MEM1 = 'E2E-D1 记忆：客户偏好周五交付'
  const D_MEM2 = 'E2E-D3 新记忆：验收改到周四'
  const D_MEM3 = 'E2E-D3C 再一条记忆：验收改到周三'
  try {
    dSeed = await seedHome(dHome, D_MEM1)
  } catch (e) {
    record('D0', '准备 D 段数据（本体 CLI 灌入事件/记忆/便条）', 'fail', e.message)
  }
  const dEnv = { AGENT_MAN_HOME: dHome, AGENT_MAN_BIN: AM_BIN, AGENT_MAN_YUQUE_HOME: yqHome }

  let d1 = null
  let memorySlug = null
  let situationSlug = null
  await check('D1', '两篇都不存在 → sync 后 2 个 POST，format=markdown、正文非空', async () => {
    if (!pluginPresent) throw new Skip('插件不存在')
    if (!dSeed) throw new Skip('D 段数据没备好')
    fake.reset()
    const r = await runPlugin(['sync'], dEnv)
    d1 = r
    if (r.code !== 0) throw new Fail(`sync exit ${r.code}；stdout=${JSON.stringify(r.stdout.slice(0, 300)
      )} stderr=${JSON.stringify(r.stderr.slice(0, 400))}`)
    const posts = fake.requests.filter((one) => one.method === 'POST')
    if (posts.length !== 2) throw new Fail(`POST 数=${posts.length}（期望 2）；请求=${fake.requests.map((x
      ) => `${x.method} ${x.path}`).join(' | ')}`)
    for (const p of posts) {
      let body = null
      try {
        body = JSON.parse(p.body)
      } catch {}
      if (!body) throw new Fail(`POST ${p.path} body 不是 JSON：${JSON.stringify(p.body.slice(0, 200))}`)
      if (body.format !== 'markdown') throw new Fail(`POST ${p.path} format=${JSON.stringify(body.format)}`)
      if (!body.body || String(body.body).trim() === '') throw new Fail(`POST ${p.path} 正文为空`)
    }
    for (const p of posts) {
      // 用 payload.slug 认篇：正文互相包含（处境页里也有记忆原文），靠正文分不开
      let payload = null
      try {
        payload = JSON.parse(p.body)
      } catch {}
      const slug = payload?.slug ?? docSlugOf(p)
      if (slug === 'agent-man-memory') memorySlug = slug
      if (slug === 'agent-man-situation') situationSlug = slug
    }
    if (!memorySlug || !situationSlug) throw new Fail(
      `没认出两篇 slug（memory=${memorySlug} situation=${situationSlug}）；POST slug=${posts.map((p
      ) => { try { return JSON.parse(p.body).slug } catch { return '?' } }).join(' | ')}`)
    return `${posts.map((p) => `POST ${p.path} (format=markdown, body ${Buffer.byteLength(p.body)}B)`
      ).join('；')}`
  })

  await check('D2', '紧接着再 sync → 没有新的 POST/PUT（幂等）、exit 0、输出含「一致」', async () => {
    if (!pluginPresent) throw new Skip('插件不存在')
    if (!d1 || d1.code !== 0) throw new Skip('D1 未通过，幂等前提不成立')
    const before = fake.requests.length
    const r = await runPlugin(['sync'], dEnv)
    const after = fake.requests.slice(before)
    const writes = after.filter((one) => one.method === 'POST' || one.method === 'PUT')
    if (writes.length > 0) throw new Fail(`又写了 ${writes.length} 次：${writes.map((x
      ) => `${x.method} ${x.path}`).join(' | ')}`)
    if (r.code !== 0) throw new Fail(`exit ${r.code}；stderr=${JSON.stringify(r.stderr.slice(0, 300))}`)
    // 「一致」类字样：一致 / 没变 / 已是最新 / 无变化 / 相同 / 跳过（“没变，跳过 处境”就是同义表达）
    if (!/一致|没变|已是最新|无变化|相同|跳过/.test(r.stdout + r.stderr)) throw new Fail(
      `输出没有「一致」类字样：${JSON.stringify(r.stdout.slice(0, 300))}`)
    return `第二次 sync 请求 ${after.length} 个、写 0 个；exit 0；stdout=${JSON.stringify(r.stdout.trim(
      ).slice(0, 160))}`
  })

// D3 的期望（lead 2026-11-20 拍板：走「两篇都更新」，不是「只写 memory 那篇」）：
  //   处境页**真的**会渲染「最弱的三条」（code/agent-man-yuQue/src/render.mjs:240），
  //   而最弱那条是从记忆里挑的（render.mjs:132-156 situationCore 里 weakest 只留 {id,text} 并进 core）——
  //   加一条记忆必然把「最弱」换人，处境页内容确实变了，所以重推处境是**正确行为**，不是幂等破了。
  //   幂等由 D2 / D3-B（同一份数据再 sync 一次 → 零请求）钉住；增量语义由 D3-C 的 dry-run 报告钉住。
  //   （lead 明确否决「改用便条」：便条同样会渲染进处境页，换汤不换药。）
  let d3Ok = null
  await check('D3', '加一条记忆后 sync → 处境 + 记忆两篇都更新（处境页含「最弱的三条」，加记忆必然换人）',
    async () => {
    if (!pluginPresent) throw new Skip('插件不存在')
    if (!memorySlug || !situationSlug) throw new Skip(
      `D1 未定位到两篇 slug（memory=${memorySlug} situation=${situationSlug}）`)
    const memArgs = ['memory', 'add', D_MEM2, '--key', '工程·验收', '--json']
    if (dSeed?.eventId) memArgs.push('--from', dSeed.eventId)
    const add = await runAm(dHome, memArgs)
    if (add.code !== 0) throw new Fail(`memory add 失败：exit ${add.code} ${add.stderr.trim()}`)
    const before = fake.requests.length
    const r = await runPlugin(['sync'], dEnv)
    const after = fake.requests.slice(before)
    d3Ok = r
    if (r.code !== 0) throw new Fail(`exit ${r.code}；stderr=${JSON.stringify(r.stderr.slice(0, 300))}`)
    const docWrites = after.filter((one) => (one.method === 'POST' || one.method === 'PUT')
      && /\/docs(\/|$)/.test(one.path))
    const slugs = [...new Set(docWrites.map(docSlugOf))]
    if (docWrites.length !== 2 || !slugs.includes(memorySlug) || !slugs.includes(situationSlug)) {
      const seq = after.map((x) => `${x.method} ${x.path} -> ${x.status ?? '?'}`).join(' | ')
      throw new Fail(`正文写请求 ${docWrites.length} 个、slug=${slugs.join(' | ')
        || '(无)'}（期望恰好两篇：${situationSlug} + ${memorySlug}）；请求序列=${seq}`)
    }
    const sit = docWrites.find((one) => docSlugOf(one) === situationSlug)
    const sitBody = (() => {
      try {
        return JSON.parse(sit.body).body ?? ''
      } catch {
        return ''
      }
    })()
    const hasWeak = sitBody.includes('最弱的三条')
    return `正文写两篇：${docWrites.map((x) => `${x.method} ${x.path}`).join(' | '
      )}；处境正文含「最弱的三条」=${hasWeak ? '是' : '否'}；exit 0`
  })

  // D3-B：真正的增量保护——数据一个字都没动，再 sync 一次必须一个请求都不发（写请求 0 是最低要求）。
  await check('D3-B', '不动任何数据再 sync 一次 → 两篇都零请求（增量保护）', async () => {
    if (!pluginPresent) throw new Skip('插件不存在')
    if (!d3Ok || d3Ok.code !== 0) throw new Skip('D3 未通过，增量前提不成立')
    const before = fake.requests.length
    const r = await runPlugin(['sync'], dEnv)
    const after = fake.requests.slice(before)
    const writes = after.filter((one) => one.method === 'POST' || one.method === 'PUT')
    if (writes.length > 0) throw new Fail(`又写了 ${writes.length} 次：${writes.map((x
      ) => `${x.method} ${x.path}`).join(' | ')}`)
    if (after.length > 0) throw new Fail(`发了 ${after.length} 个请求（期望 0）：${after.map((x
      ) => `${x.method} ${x.path}`).join(' | ')}`)
    if (r.code !== 0) throw new Fail(`exit ${r.code}；stderr=${JSON.stringify(r.stderr.slice(0, 300))}`)
    if (!/没变|跳过|一致|相同/.test(r.stdout + r.stderr)) throw new Fail(
      `输出没说明「没变/跳过」：${JSON.stringify(r.stdout.slice(0, 300))}`)
    return `再 sync：请求 ${after.length} 个、写 ${writes.length} 个；exit 0；stdout=${JSON.stringify(
      r.stdout.trim().slice(0, 160))}`
  })

  // D3-C：加记忆后 --dry-run 只报这两篇会更新——不报「将创建」、不多报第三篇、也不发任何写请求。
  await check('D3-C', '加记忆后 --dry-run 只报这两篇会更新（不多报、不创建、不发写请求）', async () => {
    if (!pluginPresent) throw new Skip('插件不存在')
    if (!d3Ok || d3Ok.code !== 0) throw new Skip('D3 未通过，dry-run 前提不成立')
    const memArgs = ['memory', 'add', D_MEM3, '--key', '工程·验收', '--json']
    if (dSeed?.eventId) memArgs.push('--from', dSeed.eventId)
    const add = await runAm(dHome, memArgs)
    if (add.code !== 0) throw new Fail(`memory add 失败：exit ${add.code} ${add.stderr.trim()}`)
    const before = fake.requests.length
    const r = await runPlugin(['sync', '--dry-run'], dEnv)
    const after = fake.requests.slice(before)
    const writes = after.filter((one) => one.method === 'POST' || one.method === 'PUT')
    if (writes.length > 0) throw new Fail(`dry-run 发了写请求：${writes.map((x) => `${x.method} ${x.path}`
      ).join(' | ')}`)
    if (r.code !== 0) throw new Fail(`exit ${r.code}；stderr=${JSON.stringify(r.stderr.slice(0, 300))}`)
    const lines = r.stdout.split('\n').map((one) => one.trim()).filter(Boolean)
    const will = lines.filter((one) => /^将(更新|创建)/.test(one))
    if (will.some((one) => /^将创建/.test(one))) throw new Fail(
      `报了「将创建」（文档都已存在，期望只更新）：${will.join(' | ')}`)
    if (will.length !== 2) throw new Fail(`报了 ${will.length} 篇要动（期望恰好 2）：${lines.join(' | ')}`)
    for (const want of [situationSlug, memorySlug]) {
      if (!will.some((one) => one.includes(want))) throw new Fail(`报告里没有 ${want}：${will.join(' | ')}`)
    }
    return `--dry-run 只报两篇：${will.join(' | ')}；服务端写请求 ${writes.length} 个`
  })

  await check('D4', '--dry-run：服务端方法集合里没有 POST/PUT、exit 0', async () => {
    if (!pluginPresent) throw new Skip('插件不存在')
    fake.reset()
    if (dSeed) fake.docs.set('/api/v2/repos/e2e-ns/e2e-book/docs/x', '{"body":"旧内容"}')
    const r = await runPlugin(['sync', '--dry-run'], dEnv)
    const methods = [...new Set(fake.requests.map((one) => one.method))]
    const bad = methods.filter((m) => m === 'POST' || m === 'PUT')
    if (bad.length > 0) throw new Fail(`dry-run 仍发写请求：${fake.requests.filter((x
      ) => x.method === 'POST' || x.method === 'PUT').map((x) => `${x.method} ${x.path}`).join(' | ')}`)
    if (r.code !== 0) throw new Fail(`exit ${r.code}；stderr=${JSON.stringify(r.stderr.slice(0, 300))}`)
    return `方法集合=${JSON.stringify(methods)} 无 POST/PUT；exit 0；stdout=${JSON.stringify(
      r.stdout.trim().slice(0, 120))}`
  })

  await check('D5', '429：不重试轰炸（单路径 ≤ 2 次）、exit 非 0、stderr 有明确提示', async () => {
    if (!pluginPresent) throw new Skip('插件不存在')
    fake.reset()
    fake.mode = '429'
    // 用全新的 AGENT_MAN_YUQUE_HOME：否则 state 里哈希没变，sync 会整体跳过、一个请求都不发
    const r = await runPlugin(['sync'], { ...dEnv, AGENT_MAN_YUQUE_HOME: path.join(RUN, 'homes',
      'yuque-429') })
    const hits = fake.hitsByPath()
    const worst = [...hits.entries()].sort((a, b) => b[1] - a[1])[0] ?? ['(无)', 0]
    if (worst[1] === 0) throw new Fail(
      `插件没发出任何请求，429 分支无从验证；exit ${r.code} stderr=${JSON.stringify(r.stderr.slice(0, 300))}`)
    if (worst[1] > 2) throw new Fail(`路径 ${worst[0]} 被请求 ${worst[1]} 次（> 2）`)
    if (r.code === 0) throw new Fail(`exit 0（期望非 0）；stdout=${JSON.stringify(r.stdout.slice(0, 200))}`)
    if (!r.stderr.trim()) throw new Fail(`stderr 为空；exit ${r.code}`)
    return `请求分布=${JSON.stringify(Object.fromEntries(hits))}；exit ${r.code}；stderr=${JSON.stringify(
      r.stderr.trim().slice(0, 200))}`
  })

  await check('D6', '401：提示令牌无效/过期，exit 69（本体 classify: 69=missing）', async () => {
    if (!pluginPresent) throw new Skip('插件不存在')
    fake.reset()
    fake.mode = '401'
    const r = await runPlugin(['sync'], { ...dEnv, AGENT_MAN_YUQUE_HOME: path.join(RUN, 'homes',
      'yuque-401') })
    const msg = r.stdout + r.stderr
    if (r.code !== 69) throw new Fail(`exit ${r.code}（期望 69）；stdout=${JSON.stringify(r.stdout.slice(
      0, 200))} stderr=${JSON.stringify(r.stderr.slice(0, 300))}`)
    if (!/令牌|token|无效|过期/i.test(msg)) throw new Fail(
      `提示里没有「令牌无效/过期」类字样：${JSON.stringify(msg.slice(0, 300))}`)
    return `exit 69；stderr=${JSON.stringify(r.stderr.trim().slice(0, 200))}`
  })
}
