// 渲染共享小工具：时刻戳、单行化、表格与页脚——处境篇与记忆篇共用，不各自造一份。

export const FOOTER_RULE = '---'

export function stampOf(when = new Date()) {
  const d = when instanceof Date ? when : new Date(when)
  const pad = (n) => String(n).padStart(2, '0')
  const offset = -d.getTimezoneOffset()
  const sign = offset >= 0 ? '+' : '-'
  const hours = pad(Math.floor(Math.abs(offset) / 60))
  const minutes = pad(Math.abs(offset) % 60)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}` +
    `:${pad(d.getMinutes())}:${pad(d.getSeconds())}${sign}${hours}:${minutes}`
}

// 表格里一个竖线就能把整行切开：转义掉，并把换行折成空格（语雀表格不认多行）。
export function cell(text, fallback = '—') {
  const raw = text === undefined || text === null ? '' : String(text)
  const one = raw.replace(/\s+/g, ' ').trim()
  if (one === '') return fallback
  return one.replace(/\|/g, '\\|')
}

// 正文里的一行同样不许带换行：换行会把一条日程拆成两段，读起来像两件事。
export function oneLine(text, fallback = '') {
  const raw = text === undefined || text === null ? '' : String(text)
  const one = raw.replace(/\s+/g, ' ').trim()
  return one === '' ? fallback : one
}

export function whenOf(at) {
  if (typeof at !== 'number' || !Number.isFinite(at)) return '—'
  const d = new Date(at)
  if (Number.isNaN(d.getTime())) return '—'
  const pad = (n) => String(n).padStart(2, '0')
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

// 带年份的绝对时刻：日程写"明天 10:00"过一天就骗人，正文要留得住的是绝对时间。
export function atTextOf(at) {
  if (typeof at !== 'number' || !Number.isFinite(at)) return ''
  const d = new Date(at)
  if (Number.isNaN(d.getTime())) return ''
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    ` ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export function table(headers, rows) {
  const head = `| ${headers.join(' | ')} |`
  const split = `| ${headers.map(() => '---').join(' | ')} |`
  return [head, split, ...rows.map((cells) => `| ${cells.join(' | ')} |`)].join('\n')
}

export function footerLines({ stamp, home, version }) {
  const parts = [`生成于 ${stamp}`, `数据目录 \`${home}\``]
  if (typeof version === 'string' && version !== '') parts.push(`agent-man ${version}`)
  return parts.join(' · ')
}
