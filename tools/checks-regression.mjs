// D7-R/D8-R/D3-R/D9-R：目录树、跨分钟幂等、本体错误码回归。
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import {
  AM_BIN, FAKE_TOKEN, Fail, RUN, Skip, check,
  freshDir, pluginPresent, runPlugin,
} from './harness.mjs'
import { fake } from './fake-yuque.mjs'
import { seedHome } from './fixtures.mjs'

export async function regressionChecks({ bins, eHome, eSeed }) {
  // D7-R（修前 F-7：`PUT /repos/{ns}/{repo}` 整棵 toc 全量替换）
  const YQ_NS = '/api/v2/repos/e2e-ns/e2e-book'
  await check('D7-R', 'toc 只追加：首个 sync 发 appendNode、无全量替换；二次 sync 0 请求', async () => {
    if (!pluginPresent) throw new Skip('插件不存在')
    const home = freshDir(path.join(RUN, 'homes', 'd7r'))
    const yqh = freshDir(path.join(RUN, 'homes', 'd7r-yuque'))
    try {
      await seedHome(home, 'E2E-D7R 记忆：toc 只追加')
    } catch (e) {
      throw new Fail(`灌数据失败：${e.message}`)
    }
    fake.reset()
    const env = { AGENT_MAN_HOME: home, AGENT_MAN_BIN: AM_BIN, AGENT_MAN_YUQUE_HOME: yqh }
    const first = await runPlugin(['sync'], env)
    if (first.code !== 0) throw new Fail(`第一次 sync exit ${first.code}；stdout=${JSON.stringify(
      first.stdout.slice(0, 300))} stderr=${JSON.stringify(first.stderr.slice(0, 400))}`)
    const seq = fake.requests.map((one) => `${one.method} ${one.path}`)
    const tocReqs = fake.requests.filter((one) => one.method === 'PUT' && new RegExp(
      `/repos/e2e-ns/e2e-book/toc$`).test(one.path))
    if (tocReqs.length === 0) throw new Fail(`没有 PUT .../toc 请求；请求序列=${seq.join(' | ')}`)
    const bad = tocReqs.map((one) => {
      try {
        return JSON.parse(one.body)
      } catch {
        return null
      }
    }).filter((b) => !b || b.action !== 'appendNode' || b.type !== 'DOC' || !Array.isArray(b.doc_ids))
    if (bad.length > 0) throw new Fail(
      `toc body 形状不对（期望 action=appendNode/type=DOC/doc_ids 数组）：${JSON.stringify(bad)}`)
    const wholeRepl = fake.requests.filter((one) => one.method === 'PUT' && one.path === YQ_NS)
    if (wholeRepl.length > 0) throw new Fail(`出现了整棵替换的 PUT ${YQ_NS}（body=${JSON.stringify((
      wholeRepl[0].body ?? '').slice(0, 200))}）`)
    const before = fake.requests.length
    const second = await runPlugin(['sync'], env)
    const after = fake.requests.length - before
    if (second.code !== 0) throw new Fail(`第二次 sync exit ${second.code}；stderr=${JSON.stringify(
      second.stderr.slice(0, 300))}`)
    if (after !== 0) throw new Fail(`第二次 sync 又发了 ${after} 个请求：${fake.requests.slice(before
      ).map((one) => `${one.method} ${one.path}`).join(' | ')}`)
    const body = JSON.parse(tocReqs[0].body)
    return `首次 ${seq.join(' | ')}；toc body=${JSON.stringify(body)}；二次 sync 新请求 0 个`
  })

  // D8-R（已经挂过的文档不许再挂一遍）
  await check('D8-R', '已挂不重复挂：toc_yml 里已有两个裸 slug → sync 不发任何 toc 请求', async () => {
    if (!pluginPresent) throw new Skip('插件不存在')
    const home = freshDir(path.join(RUN, 'homes', 'd8r'))
    const yqh = freshDir(path.join(RUN, 'homes', 'd8r-yuque'))
    try {
      await seedHome(home, 'E2E-D8R 记忆：已挂过就别再挂')
    } catch (e) {
      throw new Fail(`灌数据失败：${e.message}`)
    }
    fake.reset()
    const mounted = ['agent-man-situation', 'agent-man-memory']
    for (const slug of mounted) fake.docs.set(`${YQ_NS}/docs/${slug}`, '{"title":"旧正文"}')
    fake.repoToc = [
      'META',
      '- title: agent-man 处境',
      '  url: agent-man-situation',
      '  type: DOC',
      '- title: agent-man 记忆',
      '  url: agent-man-memory',
      '  type: DOC',
      '',
    ].join('\n')
    const env = { AGENT_MAN_HOME: home, AGENT_MAN_BIN: AM_BIN, AGENT_MAN_YUQUE_HOME: yqh }
    const r = await runPlugin(['sync'], env)
    if (r.code !== 0) throw new Fail(`sync exit ${r.code}；stdout=${JSON.stringify(r.stdout.slice(0, 300)
      )} stderr=${JSON.stringify(r.stderr.slice(0, 400))}`)
    const tocReqs = fake.requests.filter((one) => /\/toc$/.test(one.path) || one.path === YQ_NS)
    if (tocReqs.length > 0) throw new Fail(`已经挂过却还发了 ${tocReqs.length} 个 toc 请求：${tocReqs.map(
      (one) => `${one.method} ${one.path}`).join(' | ')}`)
    return `toc_yml 已含 ${mounted.join('、')}（裸 slug）；请求=${fake.requests.map((one
      ) => `${one.method} ${one.path}`).join(' | ') || '（无）'}；toc 请求 0 个`
  })

  // D3-R（修前 F-4：context show 首行带分钟时间戳 → 跨分钟必判「内容变了」）
  await check('D3-R', '幂等跨分钟：sync 后跨过整分钟再 sync --dry-run → 「没变，跳过 处境」、0 请求',
    async () => {
    if (!pluginPresent) throw new Skip('插件不存在')
    const home = freshDir(path.join(RUN, 'homes', 'd3r'))
    const yqh = freshDir(path.join(RUN, 'homes', 'd3r-yuque'))
    try {
      await seedHome(home, 'E2E-D3R 记忆：跨分钟别重写')
    } catch (e) {
      throw new Fail(`灌数据失败：${e.message}`)
    }
    fake.reset()
    const env = { AGENT_MAN_HOME: home, AGENT_MAN_BIN: AM_BIN, AGENT_MAN_YUQUE_HOME: yqh }
    const first = await runPlugin(['sync'], env)
    if (first.code !== 0) throw new Fail(`第一次 sync exit ${first.code}；stderr=${JSON.stringify(
      first.stderr.slice(0, 400))}`)
    // 等到下一个整分钟（最多 ~61s）：context show 首行是 `agent-man · YYYY-MM-DD HH:MM`
    const wait = 60000 - (Date.now() % 60000) + 1200
    await sleep(wait)
    fake.reset()
    const second = await runPlugin(['sync', '--dry-run'], env)
    if (second.code !== 0) throw new Fail(`跨分钟 dry-run exit ${second.code}；stdout=${JSON.stringify(
      second.stdout.slice(0, 400))} stderr=${JSON.stringify(second.stderr.slice(0, 400))}`)
    const line = second.stdout.split('\n').find((one) => /处境/.test(one)) ?? ''
    if (!/没变|跳过|一致/.test(second.stdout)) throw new Fail(
      `跨分钟后没有说「没变/跳过」：${JSON.stringify(second.stdout.slice(0, 600))}`)
    if (fake.requests.length !== 0) throw new Fail(
      `cross-minute dry-run 发了 ${fake.requests.length} 个请求：${fake.requests.map((one
      ) => `${one.method} ${one.path}`).join(' | ')}`)
    return `等了 ${wait}ms 跨分钟；dry-run 输出=${JSON.stringify(second.stdout.replace(/\n/g, ' / '
      ).slice(0, 240))}；请求 0 个`
  })

  // D9-R（修前 F-9：本体超时也报 69「没答上来」，与「找不到」混成一个码）
  await check('D9-R', '退出码：本体超时→75（不是 69）、本体找不到→69、本体炸了→69 且带原文', async () => {
    if (!pluginPresent) throw new Skip('插件不存在')
    if (!eSeed) throw new Skip('E1 未通过')
    const base = {
      AGENT_MAN_HOME: eHome,
      YUQUE_API_BASE: fake.base,
      YUQUE_TOKEN: FAKE_TOKEN,
      YUQUE_API_TOKEN: FAKE_TOKEN,
      YUQUE_NAMESPACE: 'e2e-ns/e2e-book',
      YUQUE_REPO: 'e2e-book',
    }
    const fresh = (name) => freshDir(path.join(RUN, 'homes', name))

    const slow = await runPlugin(['sync'], { ...base, AGENT_MAN_YUQUE_HOME: fresh('d9r-slow'),
      AGENT_MAN_BIN: bins.slowBodyJs }, { timeout: 45000 })
    if (slow.code !== 75) throw new Fail(`本体超时 exit ${slow.code}（期望 75）；stderr=${JSON.stringify(
      slow.stderr.slice(0, 400))} stdout=${JSON.stringify(slow.stdout.slice(0, 300))}`)

    const missing = await runPlugin(['sync'], { ...base, AGENT_MAN_YUQUE_HOME: fresh('d9r-missing'),
      PATH: bins.empty, Path: bins.empty, AGENT_MAN_REPO: '', AGENT_MAN_BIN: '' }, { timeout: 30000 })
    if (missing.code !== 69) throw new Fail(
      `本体找不到 exit ${missing.code}（期望 69）；stderr=${JSON.stringify(missing.stderr.slice(0, 400))}`)

    const boom = await runPlugin(['sync'], { ...base, AGENT_MAN_YUQUE_HOME: fresh('d9r-boom'),
      AGENT_MAN_BIN: bins.failBodyJs })
    if (boom.code !== 69) throw new Fail(`本体炸了 exit ${boom.code}（期望 69）；stderr=${JSON.stringify(
      boom.stderr.slice(0, 400))}`)
    if (!boom.stderr.includes('E2E 本体炸了')) throw new Fail(`stderr 里没有本体原文：${JSON.stringify(
      boom.stderr.slice(0, 400))}`)
    return `超时=${slow.code}（${slow.ms}ms）、找不到=${missing.code}、炸了=${boom
      .code} 且 stderr 含原文═${JSON.stringify((boom.stderr.split('\n').find((one) => one.includes(
      'E2E 本体炸了')) ?? '').trim())}`
  })
}
