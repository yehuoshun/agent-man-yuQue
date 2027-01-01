// 本体取数组：四份取数一律带 --json、env 筛选、超时与缺失的退出码区别。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { collectSources, runAgentMan } from '../src/index.mjs'
import { MOCK_TOKEN, makeAgentMan } from './helpers.mjs'
import { STRAY, cleanup, harness } from './sync-harness.mjs'

test('调本体四份取数一律带 --json，少一个就拿不到数据', async () => {
  const h = await harness()
  const r = await h.run(['status'])
  assert.equal(r.code, 0, r.err)
  const calls = h.agent.calls()
  // 四份是并行问的，谁先谁后不定；这里只认"问的是这四件事"，不认顺序。
  assert.deepEqual(calls.map((one) => one.slice(0, 2).join(' ')).sort(), [
    'context show',
    'memory ls',
    'rule ls',
    'self show',
  ])
  for (const one of calls) assert.equal(one[2], '--json', `${one[0]} ${one[1]} 少了 --json`)
})

test('调本体只带筛过的 env：令牌不出本进程，插件自己的变量也不透给本体', async () => {
  const dataHome = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-man-home-'))
  STRAY.push(dataHome)
  // AGENT_MAN_YUQUE_TOC 也给上：插件自己的开关同样不许进本体。
  const h = await harness({ env: { AGENT_MAN_HOME: dataHome, AGENT_MAN_YUQUE_TOC: 'off' } })
  assert.equal(h.env.YUQUE_TOKEN, MOCK_TOKEN, '前提：插件自己手里是有令牌的')
  const r = await h.run(['status'])
  assert.equal(r.code, 0, r.err)
  const seen = h.agent.envs()
  assert.equal(seen.length, 4, '四份取数，每回都该记一笔')
  for (const one of seen) {
    assert.ok(!one.keys.includes('YUQUE_TOKEN'), `${one.argv.join(' ')} 看到了令牌`)
    const leaked = one.keys.filter((key) => /^AGENT_MAN_YUQUE_/i.test(key))
    assert.deepEqual(leaked, [], `${one.argv.join(' ')} 看到了插件变量`)
    assert.ok(one.keys.includes('AGENT_MAN_HOME'), '本体的数据目录要留着')
    assert.equal(one.home, dataHome, 'AGENT_MAN_HOME 要原样递过去，本体靠它找数据')
  }
  // 假本体照真本体的脾气：env 里有看不懂的 AGENT_MAN_* 就刷一行警告。这行不该出现在输出里。
  assert.ok(!r.err.includes('不对应任何配置键'), r.err)
  assert.ok(!r.out.includes('不对应任何配置键'), r.out)
})

test('AGENT_MAN_BIN 指到 .cmd 垫片也能跑：路径带空格也一样（真机装在 Program Files 下）',
  { skip: process.platform !== 'win32' }, async () => {
    const h = await harness({
      env: {
        PATH: process.env.PATH,
        ComSpec: process.env.ComSpec,
        SystemRoot: process.env.SystemRoot,
        PATHEXT: process.env.PATHEXT,
      },
    })
    // 目录名故意带空格：不加引号时 cmd.exe 会把路径截断在第一段（实测会报 not recognized）。
    const shimDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-man shim-'))
    STRAY.push(shimDir)
    const shim = path.join(shimDir, 'agent-man.cmd')
    fs.writeFileSync(shim, `@echo off\n"${process.execPath}" "${h.agent.script}" %*\n`, 'utf8')
    h.env.AGENT_MAN_BIN = shim
    const r = await h.run(['status'])
    assert.equal(r.code, 0, r.err)
    // 第一行是抬头（库名 + 数据目录），「上次同步」在第二行（前面两个空格）。
    assert.equal(r.lines[1], '  上次同步  还没同步过', r.out)
    const calls = h.agent.calls()
    assert.equal(calls.length, 4, '垫片要把四份取数原样转给假本体')
    const lines = calls.map((one) => one.join(' '))
    assert.ok(lines.includes('context show --json'), lines.join(' / '))
  })

test('本体超时算超时（75），不算缺失', async () => {
  const agent = makeAgentMan({ sleep: 1500 })
  STRAY.push(agent.dir)
  const bin = { cmd: process.execPath, prefix: [agent.script] }
  await assert.rejects(
    () => runAgentMan(bin, ['context', 'show', '--json'], { env: { ...process.env }, timeoutMs: 120 }),
    (e) => e.exitCode === 75 && /超过 120ms/.test(e.message),
  )
})

test('四份取数一起问：不比串行更慢', async () => {
  // 假本体每次调用先 sleep 300ms。串行要四倍（1200ms 起），并行只比一次多一点点。
  // 钉的是"注入那边只等 parts.deadline（1200ms）"这个前提，不是某个实现细节。
  const agent = makeAgentMan({ sleep: 300 })
  STRAY.push(agent.dir)
  const started = Date.now()
  const env = { ...process.env, AGENT_MAN_BIN: agent.script, AGENT_MAN_HOME: agent.dir }
  const sources = await collectSources(env)
  const spent = Date.now() - started
  assert.ok(spent < 900, `四份取数花了 ${spent}ms：串行会到 1200ms 以上`)
  assert.equal(sources.scene.budget, 550)
  assert.equal(sources.memory.items.length, 1)
  assert.equal(sources.rules.live, 1)
  assert.ok(sources.self.text.includes('搭子'), sources.self.text)
  assert.equal(agent.calls().length, 4, '四份一份不少')
})

test('本体坏了就撤掉兄弟：抛先坏的那条，不陪着别的慢慢等', async () => {
  // 剧本：每次调用先 sleep 600ms 再退 64。串行要 2400ms 才见到第一条错，
  // 并行则在第一份坏掉时就收场，剩下的直接取消（它们的 75 不许冒充原因）。
  const agent = makeAgentMan({ sleep: 600, fail: 64 })
  STRAY.push(agent.dir)
  const started = Date.now()
  await assert.rejects(
    () => collectSources({ ...process.env, AGENT_MAN_BIN: agent.script, AGENT_MAN_HOME: agent.dir }),
    (e) => e.exitCode === 69 && /exit 64/.test(e.message) && e.cancelled !== true,
  )
  const spent = Date.now() - started
  assert.ok(spent < 1500, `等了 ${spent}ms：说明还在串着等`)
})

test('本体找不到算缺失（69），并说清起不来的是什么', async () => {
  const h = await harness({ env: { AGENT_MAN_BIN: path.join(os.tmpdir(), 'no-such-agent-man.mjs') } })
  const r = await h.run(['sync'])
  assert.equal(r.code, 69, r.err)
  assert.ok(r.err.includes('agent-man'), r.err)
})

test('本体说不（非 0）：69，且把它的 ! 原文带上', async () => {
  const h = await harness({ scenario: { fail: 64 } })
  const r = await h.run(['sync'])
  assert.equal(r.code, 69)
  assert.ok(r.err.includes('! 假 agent-man 照剧本失败'), r.err)
  assert.ok(r.err.includes('exit 64'), r.err)
})

test.after(cleanup)
