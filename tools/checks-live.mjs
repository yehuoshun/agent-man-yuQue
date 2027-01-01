// E：真本体 + 真插件 + 假语雀，验证真实发现和回归。
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  AM, AM_BIN, FAKE_TOKEN, Fail, RUN, Skip, check, listFiles,
  pluginPresent, runNode, runPlugin,
} from './harness.mjs'
import { fake } from './fake-yuque.mjs'
import { raiseAffect, seedHome } from './fixtures.mjs'

export async function liveChecks({ bins, yqHome }) {
  // ============ E. 真本体 + 真插件 ============
  const eHome = path.join(RUN, 'homes', 'e1')
  const E_MEM = 'E2E-E1 记忆：语雀同步前先跑 dry-run'
  let eSeed = null
  await check('E1', '本体 CLI 灌入一条事件、一条记忆、一条便条（并把情绪抬到建议门槛以上）', async () => {
    try {
      eSeed = await seedHome(eHome, E_MEM)
      eSeed.affect = await raiseAffect(eHome)
    } catch (e) {
      throw new Fail(e.message)
    }
    const files = listFiles(eHome)
    return `${files.join(', ')}；event=${JSON.parse(eSeed.event.stdout).id}；${eSeed.affect}`
  })

  // 联调用环境：PATH 最前面放插件的 .cmd shim（本体 parseName 只认这种形状）
  function partEnv(extra = {}) {
    const dirs = extra.__dirs ?? [bins.plug]
    const joined = `${dirs.join(path.delimiter)}${path.delimiter}${process.env.PATH}`
    const out = {
      AGENT_MAN_HOME: eHome,
      AGENT_MAN_BIN: AM_BIN,
      PATH: joined,
      Path: joined,
      ComSpec: process.env.ComSpec,
      SystemRoot: process.env.SystemRoot,
      PATHEXT: process.env.PATHEXT,
      YUQUE_API_BASE: fake.base,
      YUQUE_TOKEN: FAKE_TOKEN,
      YUQUE_API_TOKEN: FAKE_TOKEN,
      YUQUE_NAMESPACE: 'e2e-ns/e2e-book',
      YUQUE_REPO: 'e2e-book',
      AGENT_MAN_YUQUE_HOME: yqHome,
    }
    for (const [k, v] of Object.entries(extra)) if (k !== '__dirs') out[k] = v
    return out
  }

  // E2-R / E-NEST-R 的前置已在 E1 里做完：本体「建议」段有情绪门（AFFECT_ACTIVE_V=65 /
  // AFFECT_ACTIVE_E=76，见 src/mind/situation.mjs:117-128）。默认 v=50 e=60 会把零件行整段丢掉
  // （stderr: ! 建议 丢：此刻 v=50 e=60，不到 v≥65 且 e≥76，不主动提建议）。E1 用本体 CLI 把两轴
  // 抬到 80/90，这里才验得到「插件那行能上屏」——不是放宽断言，是把门打开。

  await check('E2-R', '自递归已断：PATH 放插件后 context show < 2000ms、屏上出现（yuQue）、--json 仍是一行',
    async () => {
    if (!pluginPresent) throw new Skip('插件不存在')
    if (!eSeed) throw new Skip('E1 未通过')
    const env = partEnv()
    const plain = await runNode(AM_BIN, ['context', 'show'], { env })
    const jr = await runNode(AM_BIN, ['context', 'show', '--json'], { env })
    if (plain.ms >= 2000) {
      throw new Fail(
        `context show 用了 ${plain.ms}ms（期望 < 2000ms，修前 5696ms）；stdout=${JSON.stringify(
        plain.stdout.slice(0, 400))} stderr=${JSON.stringify(plain.stderr.slice(0, 300))}`)
    }
    if (!plain.stdout.includes('（yuQue）')) {
      throw new Fail(`${plain.ms}ms 返回，但屏上没有「（yuQue）」那行；stdout=${JSON.stringify(
        plain.stdout.slice(0, 600))} stderr=${JSON.stringify(plain.stderr.slice(0, 400))}`)
    }
    const rows = jr.stdout.trim().split('\n')
    if (rows.length !== 1) throw new Fail(
      `context show --json 的 stdout 有 ${rows.length} 行（期望恰好 1 行）：${JSON.stringify(jr.stdout.slice(
      0, 300))}`)
    let parsed = null
    try {
      parsed = JSON.parse(jr.stdout)
    } catch (e) {
      throw new Fail(`context show --json 的 stdout 不是合法 JSON：${JSON.stringify(jr.stdout.slice(0,
        300))}（${e.message}）`)
    }
    const hitLine = plain.stdout.split('\n').find((one) => one.includes('（yuQue）')) ?? ''
    return `context show ${plain.ms}ms（修前 5696ms）、命中行=${JSON.stringify(hitLine.trim()
      )}；--json 一行可解析（键=${Object.keys(parsed).join(',')}）`
  })

  await check('E3', 'AGENT_MAN_BIN=真本体 → 插件 sync 发出的正文含 E1 记忆原文', async () => {
    if (!pluginPresent) throw new Skip('插件不存在')
    if (!eSeed) throw new Skip('E1 未通过')
    fake.reset()
    const r = await runPlugin(['sync'], { AGENT_MAN_HOME: eHome, AGENT_MAN_BIN: AM_BIN,
      AGENT_MAN_YUQUE_HOME: yqHome })
    const writes = fake.writes()
    if (writes.length === 0) throw new Fail(
      `服务端没有收到写请求；exit ${r.code}；stderr=${JSON.stringify(r.stderr.slice(0, 400))}`)
    const hit = writes.find((one) => one.body.includes(E_MEM))
    if (!hit) throw new Fail(`写请求正文里没有 E1 记忆原文 "${E_MEM}"；请求=${writes.map((x
      ) => `${x.method} ${x.path} ${x.body.slice(0, 120)}`).join(' | ')}`)
    return `${hit.method} ${hit.path} 正文含记忆原文；写请求共 ${writes.length} 个`
  })

  await check('E4', 'sense(env,{deadline:300}) 在 ~300ms 返回，slowtest 记 dropped/deadline', async () => {
    const senseUrl = pathToFileURL(path.join(AM, 'src', 'parts', 'sense.mjs')).href
    const mod = await import(senseUrl)
    const t0 = Date.now()
    // spawn 的 env 会被整体替换：必须带上 ComSpec/SystemRoot，否则 .cmd 零件会 ENOENT（首轮就踩了这个坑）。
    // PATH 里把慢零件的目录放在最前，后面接原 PATH 保证 cmd.exe/node 可解析。
    const env4 = {
      PATH: `${bins.slow}${path.delimiter}${process.env.PATH}`,
      Path: `${bins.slow}${path.delimiter}${process.env.Path ?? process.env.PATH}`,
      ComSpec: process.env.ComSpec,
      SystemRoot: process.env.SystemRoot,
      PATHEXT: process.env.PATHEXT,
    }
    const got = await mod.sense(env4, { deadline: 300 })
    const ms = Date.now() - t0
    const hit = (got.dropped ?? []).find((one) => one && one.name === 'slowtest')
    if (!hit || hit.reason !== 'deadline') {
      throw new Fail(`dropped=${JSON.stringify(got.dropped)}；failures=${JSON.stringify(got.failures
        )}；${ms}ms`)
    }
    if (ms > 1000) throw new Fail(`返回耗时 ${ms}ms（期望 300ms 量级）`)
    return `${ms}ms 返回；dropped=${JSON.stringify(got.dropped)}；lines=${JSON.stringify(got.lines)}`
  })

  // ============ 修后回归段（对应 REGRESSION.md） ============
  // E-F2-R（修前 F-2：`parts.inject` 有键无消费点，AGENT_MAN_PARTS_INJECT=0 仍 5558ms、插件照跑）
  await check('E-F2-R', 'AGENT_MAN_PARTS_INJECT=0 → 屏上/JSON 里都没有零件行、exit 0、stderr 有说明',
    async () => {
    if (!pluginPresent) throw new Skip('插件不存在')
    if (!eSeed) throw new Skip('E1 未通过')
    const env = partEnv({ AGENT_MAN_PARTS_INJECT: '0' })
    const plain = await runNode(AM_BIN, ['context', 'show'], { env })
    const jr = await runNode(AM_BIN, ['context', 'show', '--json'], { env })
    if (plain.code !== 0) throw new Fail(
      `context show exit ${plain.code}（期望 0）；stderr=${JSON.stringify(plain.stderr.slice(0, 400))}`)
    if (jr.code !== 0) throw new Fail(
      `context show --json exit ${jr.code}（期望 0）；stderr=${JSON.stringify(jr.stderr.slice(0, 400))}`)
    if (plain.stdout.includes('yuQue')) throw new Fail(`关掉注入后屏上还有插件行：${JSON.stringify(
      plain.stdout.slice(0, 600))}`)
    if (jr.stdout.includes('yuQue')) throw new Fail(`关掉注入后 --json 里还有插件：${JSON.stringify(
      jr.stdout.slice(0, 600))}`)
    if (!/零件|注入|parts/i.test(plain.stderr)) throw new Fail(
      `stderr 没有说明为什么没零件：${JSON.stringify(plain.stderr.slice(0, 400))}`)
    const note = plain.stderr.split('\n').find((one) => /零件|注入|parts/i.test(one)) ?? ''
    return `context show ${plain.ms}ms、--json ${jr.ms}ms，都不含 yuQue；stderr 说明=${JSON.stringify(
      note.trim())}`
  })

  // E-NEST-R（修前 F-1 的第二面：外层零件自己再问一次本体，必须被哨兵挡住，不再扫零件）
  await check('E-NEST-R', '哨兵：nesttest 内部调 context show 不再嵌套扫零件（< 2500ms、无嵌套 yuQue 行）',
    async () => {
    if (!pluginPresent) throw new Skip('插件不存在')
    if (!eSeed) throw new Skip('E1 未通过')
    const env = partEnv({ __dirs: [bins.nest, bins.plug] })
    const r = await runNode(AM_BIN, ['context', 'show'], { env })
    if (r.ms >= 2500) throw new Fail(
      `外层 context show 用了 ${r.ms}ms（期望 < 2500ms）；stdout=${JSON.stringify(r.stdout.slice(0, 400))}`)
    if (!r.stdout.includes('# e2e nesttest')) throw new Fail(
      `屏上没有 nesttest 自己的行：${JSON.stringify(r.stdout.slice(0, 600))} stderr=${JSON.stringify(
      r.stderr.slice(0, 400))}`)
    const nest = r.stdout.split('\n').find((one) => one.includes('# e2e nesttest')) ?? ''
    if (!nest.includes('内层 yuQue 行=无')) throw new Fail(`嵌套调用里又发现了插件：${JSON.stringify(
      nest.trim())}（期望「内层 yuQue 行=无」）`)
    if (r.stdout.includes('（yuQue）')) throw new Fail(`外层屏上出现了嵌套的（yuQue）行：${JSON.stringify(
      r.stdout.slice(0, 600))}`)
    return `${r.ms}ms；nesttest 行=${JSON.stringify(nest.trim())}；屏上无（yuQue）`
  })
  return { eHome, eSeed }
}

// 需要真令牌的线上联调：默认跳过——本 harness 只用 127.0.0.1 假服务，绝不写线上文档。
export async function runLive() {
  await check('LIVE', '真语雀冒烟：需要真令牌，默认跳过', async () => {
    throw new Skip('需要真令牌，默认跳过（要在真语雀上验，请指一个专用测试库人工跑，别用日常库）')
  })
}
