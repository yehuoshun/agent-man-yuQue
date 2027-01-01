// 同步用例共享 harness：假本体 + 假语雀 + main(argv, ctx) 真跑入口 + 清理登记。
// 时间一律用假 now 推进，不真 sleep——"隔 61 秒"这种复现也是演出来的。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { main, stampOf } from '../src/index.mjs'
import {
  MOCK_TOKEN,
  SCENARIO_DEFAULT,
  SCENE_AT,
  clearDir,
  closeAllFakes,
  makeAgentMan,
  startYuque,
} from './helpers.mjs'

export const T0 = new Date(SCENE_AT + 12 * 1000)
export const STAMP = stampOf(T0)
export const NS = 'mock-user/mock-repo'

// 用具例自己建出来的目录要在文件末尾统一删；假服务由 closeAllFakes 兜底。
export const STRAY = []

export async function harness(options = {}) {
  const agent = makeAgentMan(options.scenario ?? {})
  const yuque = await startYuque(options.yuque ?? {})
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-man-yuque-state-'))
  STRAY.push(home, agent.dir)
  const env = {
    AGENT_MAN_BIN: agent.script,
    AGENT_MAN_YUQUE_HOME: home,
    YUQUE_API_BASE: yuque.base,
    YUQUE_TOKEN: MOCK_TOKEN,
    YUQUE_TIMEOUT_MS: options.timeoutMs ?? '5000',
    YUQUE_NAMESPACE: NS,
    ...(options.env ?? {}),
  }
  let now = T0
  return {
    agent,
    yuque,
    home,
    env,
    statePath: path.join(home, 'state.json'),
    later(minutes) {
      now = new Date(T0.getTime() + minutes * 60 * 1000)
      return now
    },
    // 请求序列：去掉 /api/v2 前缀，断言看着像人话。
    calls: () => yuque.requests.map((one) => `${one.method} ${one.path.replace('/api/v2', '')}`),
    async run(argv, at = null) {
      if (at !== null) now = at instanceof Date ? at : new Date(at)
      const out = []
      const err = []
      const code = await main(argv, { env, now, out: (one) => out.push(one), err: (one) => err.push(one) })
      const outText = out.join('')
      const errText = err.join('')
      return {
        code,
        out: outText,
        err: errText,
        lines: outText.split('\n').filter((one) => one !== ''),
      }
    },
    stateFile() {
      return JSON.parse(fs.readFileSync(path.join(home, 'state.json'), 'utf8'))
    },
  }
}

export function changedMemory() {
  const next = JSON.parse(JSON.stringify(SCENARIO_DEFAULT.memory))
  next.items[0].fact = '空调从来不调 24 度以下'
  return next
}

// 假服务与用例自建的临时目录统一在这里收尾（各用例文件末尾挂 test.after）。
export async function cleanup() {
  await closeAllFakes()
  for (const dir of STRAY) clearDir(dir)
}
