// 记忆篇：表格三块 + 自我块原文；每块都写清字段来自哪条命令。
import { FOOTER_RULE, cell, footerLines, table, whenOf } from './render-shared.mjs'

export function listOf(data) {
  if (data === null || typeof data !== 'object') return []
  return Array.isArray(data.items) ? data.items : []
}

export function evidenceOf(item) {
  const ev = item?.evidence
  if (ev === null || typeof ev === 'undefined') return '—'
  if (Array.isArray(ev)) return ev.length === 0 ? '—' : `${ev.length} 条`
  if (typeof ev === 'object') {
    const ids = Array.isArray(ev.ids) ? ev.ids : []
    if (ids.length > 0) return `${ids.length} 条（${cell(ids[0])}）`
    const keys = Object.keys(ev)
    return keys.length === 0 ? '—' : cell(keys.map((k) => `${k}=${JSON.stringify(ev[k])}`).join(' '))
  }
  return cell(ev)
}

// ---- 记忆 ----------------------------------------------------------------

// 记忆：表格三块 + 自我块原文；每块都写清字段来自哪条命令。
// 这里的时间是绝对时刻（MM-DD HH:mm），不随钟走，所以 core 直接用这三块正文。
export function renderMemory({ memory, rules, self, stamp, home, version }) {
  const items = listOf(memory)
  const ruleItems = listOf(rules)
  const selfObj = self !== null && typeof self === 'object' ? self : {}
  const selfText = typeof selfObj.text === 'string' ? selfObj.text.trim() : ''

  const sections = []
  sections.push('## 结论', '')
  sections.push('> 字段来自 `agent-man memory ls --json`：槽位 `key`、事实 `fact`、')
  sections.push('> 证据 `evidence`、何时 `at`。')
  sections.push('')
  if (items.length === 0) {
    sections.push('（本体里还没有活着的结论）')
  } else {
    sections.push(table(
      ['槽位', '事实', '证据', '何时'],
      items.map((one) => [cell(one?.key), cell(one?.fact), evidenceOf(one), whenOf(one?.at)]),
    ))
  }

  sections.push('', '## 规矩', '')
  sections.push('> 字段来自 `agent-man rule ls --json`：规矩 `text`、为什么 `why`、何时 `at`。')
  sections.push('')
  if (ruleItems.length === 0) {
    sections.push('（本体里还没有活着的规矩）')
  } else {
    sections.push(table(
      ['规矩', '为什么', '何时'],
      ruleItems.map((one) => [cell(one?.text), cell(one?.why), whenOf(one?.at)]),
    ))
  }

  sections.push('', '## 自我块', '')
  sections.push('> 原文来自 `agent-man self show --json` 的 `text`：整段照抄，不重排。')
  sections.push('')
  sections.push(selfText === '' ? '（自我块还是空的）' : ['```text', selfText, '```'].join('\n'))

  const core = sections.join('\n')
  const body = [
    `> 同步于 ${stamp}　本页是本体记忆的镜像；改这里不会改回本体。`,
    '',
    core,
    '',
    FOOTER_RULE,
    footerLines({ stamp, home, version }),
    '',
  ].join('\n')
  return { core, body }
}

