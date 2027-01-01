// A/B/C：describe 契约、无参行为、本体 CLI 调用形状。
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  AM, AM_BIN, Fail, RUN, Skip, YQ, YQ_BIN, check, freshDir, lineCost,
  listFiles, pluginPresent, record, runPlugin,
} from './harness.mjs'
import { fake } from './fake-yuque.mjs'
import { repoFiles, seedHome } from './fixtures.mjs'

export async function contractChecks({ bins }) {
  // ============ A. 契约形状（--describe）============
  await check('A1', '--describe 退出 0、stdout 是纯 JSON、五字段齐全', async () => {
    if (!pluginPresent) throw new Skip(`插件 bin 不存在：${YQ_BIN}`)
    const r = await runPlugin(['--describe'])
    if (r.code !== 0) throw new Fail(`exit ${r.code}；stdout=${JSON.stringify(r.stdout.slice(0, 200)
      )} stderr=${JSON.stringify(r.stderr.slice(0, 200))}`)
    let data
    try {
      data = JSON.parse(r.stdout)
    } catch {
      throw new Fail(`JSON.parse 失败；stdout=${JSON.stringify(r.stdout.slice(0, 300))}`)
    }
    const keys = Object.keys(data).sort()
    const want = ['desc', 'name', 'section', 'side_effects', 'timeout_ms'].sort()
    if (JSON.stringify(keys) !== JSON.stringify(want)) throw new Fail(`字段=${keys.join(',')}`)
    return `exit 0；JSON=${JSON.stringify(data)}`
  })

  await check('A2', 'name 恰好是 yuQue（parseName 只认 agent-man- 前缀后那段，且不许有 .）', async () => {
    if (!pluginPresent) throw new Skip('插件不存在')
    const r = await runPlugin(['--describe'])
    const data = JSON.parse(r.stdout)
    if (data.name !== 'yuQue') throw new Fail(`name=${JSON.stringify(data.name)}（要求 "yuQue"）`)
    // 用本体真实 parseName 复核：把名字做成 agent-man-<name>.cmd 形状再扫描
    const scan = await import(pathToFileURL(path.join(AM, 'src', 'parts', 'discover.mjs')).href)
    const hit = scan.scan({ PATH: bins.plug }).find((one) => one.file.includes('yuQue'))
    if (!hit || hit.name !== data.name) throw new Fail(`本体 scan 得到 ${JSON.stringify(hit && hit.name)}`)
    return `--describe name="yuQue"；本体 scan 发现 name="${hit.name}" file=${path.basename(hit.file)}`
  })

  await check('A3', 'timeout_ms 是正数且 ≤ 30000（PART_TIMEOUT_MAX）', async () => {
    if (!pluginPresent) throw new Skip('插件不存在')
    const data = JSON.parse((await runPlugin(['--describe'])).stdout)
    if (!(typeof data.timeout_ms === 'number' && data.timeout_ms > 0)) throw new Fail(
      `timeout_ms=${JSON.stringify(data.timeout_ms)}`)
    if (data.timeout_ms > 30000) throw new Fail(`timeout_ms=${data.timeout_ms} > 30000，本体会夹`)
    return `timeout_ms=${data.timeout_ms}`
  })

  await check('A4', 'desc ≤ 20 字、section 非空', async () => {
    if (!pluginPresent) throw new Skip('插件不存在')
    const data = JSON.parse((await runPlugin(['--describe'])).stdout)
    const len = Array.from(data.desc ?? '').length
    if (len > 20) throw new Fail(`desc=${JSON.stringify(data.desc)}（${len} 字）`)
    if (!data.section || !String(data.section).trim()) throw new Fail(`section=${JSON.stringify(
      data.section)}`)
    return `desc="${data.desc}"（${len} 字）；section="${data.section}"`
  })

  // ============ B. 无参模式 ============
  const bHome = path.join(RUN, 'homes', 'b')
  const yqHome = path.join(RUN, 'homes', 'yuque')
  freshDir(bHome)
  freshDir(yqHome)
  // 无参模式也要能问本体拿数据：给 AGENT_MAN_BIN + 一个灌了一条记忆的临时本体家目录。
  try {
    await seedHome(bHome, 'E2E-B 记忆：无参模式只报状态')
  } catch (e) {
    record('B0', '准备 B 段本体数据', 'fail', e.message)
  }

  const bRequestsBefore = fake.requests.length
  const bRun = pluginPresent
    ? await runPlugin([], { AGENT_MAN_YUQUE_HOME: yqHome, AGENT_MAN_BIN: AM_BIN, AGENT_MAN_HOME: bHome })
    : { code: null, stdout: '', stderr: '插件不存在' }
  const bRequestsAfter = fake.requests.length
  const bWrote = listFiles(yqHome)
  const bLines = bRun.stdout.split('\n').filter((one) => one !== '')
  const bLine = bLines[0] ?? ''

  await check('B1', '无参模式退出 0、只输出一行（\\n 计数 ≤ 1）', async () => {
    if (!pluginPresent) throw new Skip('插件不存在')
    if (bRun.code !== 0) throw new Fail(`exit ${bRun.code}；stdout=${JSON.stringify(bRun.stdout.slice(0,
      200))} stderr=${JSON.stringify(bRun.stderr.slice(0, 300))}`)
    const newlines = (bRun.stdout.match(/\n/g) ?? []).length
    if (newlines > 1) throw new Fail(`stdout 有 ${newlines} 个 \\n：${JSON.stringify(bRun.stdout.slice(0,
      300))}`)
    if (bLine.trim() === '') throw new Fail(`stdout 为空；stderr=${JSON.stringify(bRun.stderr.slice(0, 200
      ))}`)
    return `exit 0；stdout=${JSON.stringify(bRun.stdout.trim())}`
  })

  await check('B2', '无参模式不发任何网络请求（假服务收到 0 条）', async () => {
    if (!pluginPresent) throw new Skip('插件不存在')
    const seen = fake.requests.slice(bRequestsBefore, bRequestsAfter)
    if (seen.length > 0) throw new Fail(`服务端收到 ${seen.length} 条：${seen.map((x
      ) => `${x.method} ${x.path}`).join(' | ')}`)
    return `本次无参调用前后请求数：${bRequestsBefore}→${bRequestsAfter}（0 条新请求）`
  })

  await check('B3', '无参模式不写盘（AGENT_MAN_YUQUE_HOME 空目录无新增）', async () => {
    if (!pluginPresent) throw new Skip('插件不存在')
    if (bWrote.length > 0) throw new Fail(`新增文件：${bWrote.join(', ')}`)
    return `AGENT_MAN_YUQUE_HOME 内文件：${JSON.stringify(bWrote)}`
  })

  await check('B4', '无参那一行 cost ≤ 30（半角×0.28 + 全角×1.0）', async () => {
    if (!pluginPresent) throw new Skip('插件不存在')
    if (!bLine) throw new Fail('没有输出行可算（B1 失败）')
    const c = lineCost(bLine.replace(/\n$/, ''))
    if (c > 30) throw new Fail(`cost=${c.toFixed(2)} > 30；行=${JSON.stringify(bLine)}`)
    return `cost=${c.toFixed(2)} ≤ 30；行=${JSON.stringify(bLine)}`
  })

  await check('B5', '无参那一行不含 \\n、不以 "· " / "- " 开头', async () => {
    if (!pluginPresent) throw new Skip('插件不存在')
    if (!bLine) throw new Fail('没有输出行可检查')
    if (bLine.includes('\n')) throw new Fail('行内还有 \\n')
    if (/^\s*[·-]\s/.test(bLine)) throw new Fail(`行以段格式开头：${JSON.stringify(bLine)}`)
    return `行=${JSON.stringify(bLine)}`
  })

  // ============ C. 数据只走本体 CLI ============
  await check('C1', '插件不直读 ~/.agent-man 下 events/ memory/ rules/', async () => {
    if (!pluginPresent) throw new Skip('插件不存在')
    // 只抓「真的去读本体数据」的代码：注释行跳过；本体数据是 events//memory//rules/ 下的
    // *.jsonl（见 src/store/paths.mjs），所以命中条件=非注释行里出现这些目录段或 .jsonl 文件名，
    // 或者用 fs 读 .agent-man 家目录。允许它把 AGENT_MAN_HOME 原样传给本体 CLI（config.mjs:150 就是这种）。
    const dirPat = /[\\/](events|memory|rules)[\\/]/
    // .jsonl 只是文件名形状：只有同一行还提到本体家目录（.agent-man / AGENT_MAN_HOME）才算
    // 「去读本体数据」；插件自己的测试 helper 把假体调用记进 calls.jsonl 不算（C1 首轮误报就是这条）。
    const jsonlPat = /\.jsonl/
    const homePat = /\.agent-man\b|AGENT_MAN_HOME/
    const readHomePat = /readFile(Sync)?\([^)]*\.agent-man/
    const hits = []
    for (const file of repoFiles(YQ)) {
      if (!/\.(mjs|js|cjs|json|md)$/.test(file)) continue
      const lines = fs.readFileSync(file, 'utf8').split('\n')
      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i]
        const t = line.trim()
        if (t.startsWith('//') || t.startsWith('*') || t.startsWith('#')) continue
        const jsonlHit = jsonlPat.test(line) && homePat.test(line)
        if (dirPat.test(line) || jsonlHit || readHomePat.test(line)) hits.push(`${path.relative(YQ,
          file)}:${i + 1}: ${t.slice(0, 120)}`)
      }
    }
    if (hits.length > 0) throw new Fail(`命中：\n        ${hits.join('\n        ')}`)
    return `扫描 ${repoFiles(YQ).length} 个文件，0 命中（没有直读 events/ memory/ rules/ *.jsonl 的代码）`
  })

  await check('C2', '插件调本体带 --json（PATH 里放记录器假本体）', async () => {
    if (!pluginPresent) throw new Skip('插件不存在')
    const log = path.join(RUN, 'recorder.log')
    fs.writeFileSync(log, '')
    const recEnv = {
      // 只留记录器目录：否则假本体转发真本体时，真本体 sensing 会把插件再叫一遍（多出 4 条同形状调用）。
      PATH: `${bins.rec}${path.delimiter}${bins.empty}`,
      Path: `${bins.rec}${path.delimiter}${bins.empty}`,
      AGENT_MAN_BIN: bins.recJs,
      RECORDER_LOG: log,
      RECORDER_REAL: AM_BIN,
      AGENT_MAN_HOME: bHome,
    }
    const r = await runPlugin(['sync'], recEnv)
    const lines = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean)
    if (lines.length === 0) {
      throw new Fail(
        `记录器 0 条调用（插件没走 AGENT_MAN_BIN/PATH 调本体）；sync exit ${r.code} stderr=${JSON.stringify(
        r.stderr.slice(0, 300))}`)
    }
    const parsed = lines.map((one) => {
      try {
        return JSON.parse(one)
      } catch {
        return null
      }
    })
    // 收紧（F-3）：每一条本体调用的 argv 都必须以 --json 收尾；不许把 context 与 show 拆成两次调用。
    const bad = parsed.filter((a) => a && a[a.length - 1] !== '--json')
    if (bad.length > 0) throw new Fail(`${bad.length}/${parsed.length} 次调用不是 --json 收尾：${bad.map((
      a) => a.join(' ')).join(' | ')}`)
    const split = parsed.filter((a) => a && a.length === 1 && ['context', 'show'].includes(a[0]))
    if (split.length > 0) throw new Fail(`把 context/show 拆成两次调用了：${split.map((a) => a.join(' ')
      ).join(' | ')}`)
    const ctxCalls = parsed.filter((a) => a && a[0] === 'context')
    if (ctxCalls.length !== 1) throw new Fail(
      `context 调用有 ${ctxCalls.length} 次（期望 1 次 context show --json）：${ctxCalls.map((a) => a.join(' '
      )).join(' | ')}`)
    if (ctxCalls[0].join(' ') !== 'context show --json') throw new Fail(`context 调用形状不对：${ctxCalls[
      0].join(' ')}（期望 context show --json）`)
    return `${parsed.length} 次本体调用，全部 --json 收尾：${parsed.map((a) => a.join(' ')).join(' | ')}`
  })
  return { bHome, yqHome }
}
