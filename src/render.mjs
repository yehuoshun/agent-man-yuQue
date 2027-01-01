// 渲染只做"换介质"这件事：语雀是另一种排版，但内容不许造第二真源。
// 处境：`agent-man context show --json` 的结构化处境重排成人读的一页（时间只进正文）。
// 每篇返回 { body, core }：body 进语雀（带抬头时刻与页脚），core 参与幂等哈希。
// core 只由稳定内容构成——否则每次渲染都"变了"，幂等就永远不成立。
import { FOOTER_RULE, atTextOf, footerLines, oneLine } from './render-shared.mjs'

// ---- 处境 ----------------------------------------------------------------
//
// 处境的数据源是 `agent-man context show --json` 的那个对象。实跑一次（AGENT_MAN_HOME 指到
// 临时假数据）逐字段核过它稳不稳，取舍如下——这张表就是"哈希只算稳定内核"的全部依据：
//
//   进 core（数据变了才变）：lastSaid、backlog.unconsolidated、plans[{id,due,text}]、
//     notes[{id,at,text,trigger,when}]、weakest[{id,text}]
//   只进 body（now 派生，时间一走就变）：at、clock、quiet（"夜深了"由钟点算）、
//     since{at,text,fresh}（"3 小时前"、"之后 N 条"）、backlog.overdue、debts.*、
//     plans.when、plans.left（"明天 10:00"）、plans.late（过没过点由 now 判）、
//     weakest.r（retention 随 now 连续衰减）、used、head、over、dropped、expired、later
//   只进 body（两不靠）：suggest——零件答话本身就带"刚同步过 / 3h 前"这类相对时间，
//     而且每次调用都可能变；进 core 等于每次渲染都算"内容变了"，幂等当场破。
//
// 已知取舍：weakest 取哪几条是按 retention 排序选的，时间推移可能换人 → 会触发一次重推；
// 那不是抖动，是页面上真的换了内容。seen（读到过几次）同理只进 body，不因计数微动就重推。
function sceneOf(scene) {
  return scene !== null && typeof scene === 'object' && !Array.isArray(scene) ? scene : {}
}

function rowsIn(value) {
  return Array.isArray(value) ? value : []
}

function textIn(value) {
  return typeof value === 'string' ? value : ''
}

function numIn(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function countIn(value) {
  const n = numIn(value)
  return n === null ? 0 : n
}

function idIn(value) {
  if (typeof value === 'string') return value
  const n = numIn(value)
  return n === null ? '' : String(n)
}

function byId(left, right) {
  if (left.id < right.id) return -1
  return left.id > right.id ? 1 : 0
}

// 稳定内核：只挑数据本身（+ 绝对时刻），一律按 id 排序——排序不许依赖 now 派生的顺序。
export function situationCore(scene) {
  const one = sceneOf(scene)
  const plans = rowsIn(one.plans)
    .map((row) => ({ id: idIn(row?.id), due: numIn(row?.due), text: oneLine(row?.text) }))
    .sort(byId)
  const notes = rowsIn(one.notes)
    .map((row) => ({
      id: idIn(row?.id),
      at: numIn(row?.at),
      text: oneLine(row?.text),
      trigger: oneLine(row?.trigger),
      when: numIn(row?.when),
    }))
    .sort(byId)
  const weakest = rowsIn(one.weakest)
    .map((row) => ({ id: idIn(row?.id), text: oneLine(row?.text) }))
    .sort(byId)
  return JSON.stringify({
    lastSaid: numIn(one.lastSaid),
    backlog: { unconsolidated: countIn(one?.backlog?.unconsolidated) },
    plans,
    notes,
    weakest,
  })
}

function sinceLineOf(scene) {
  const since = scene.since
  if (since === null || typeof since !== 'object') {
    return numIn(scene.lastSaid) === null ? '上次开口：还没开过口' : ''
  }
  const text = oneLine(since.text)
  if (text === '') return ''
  const fresh = countIn(since.fresh)
  return `上次开口：${text}${fresh > 0 ? `（之后 ${fresh} 条新记忆）` : ''}`
}

function backlogLineOf(backlog) {
  if (backlog === null || typeof backlog !== 'object') return ''
  const parts = []
  const unconsolidated = countIn(backlog.unconsolidated)
  const overdue = countIn(backlog.overdue)
  if (unconsolidated > 0) parts.push(`${unconsolidated} 条待巩固`)
  if (overdue > 0) parts.push(`${overdue} 条过期日程`)
  return parts.length === 0 ? '' : `积压：${parts.join(' · ')}`
}

function headBlockOf(scene) {
  const lines = []
  const clock = oneLine(scene.clock)
  if (clock !== '') lines.push(`- 此刻：${clock}`)
  if (scene.quiet === true) lines.push('- 静默：夜深了，除非她先开口，不然不主动说')
  const since = sinceLineOf(scene)
  if (since !== '') lines.push(`- ${since}`)
  const backlog = backlogLineOf(scene.backlog)
  if (backlog !== '') lines.push(`- ${backlog}`)
  if (scene.over === true) lines.push(`- 这一屏放不下：用了 ${countIn(scene.used)}/${countIn(scene.budget)}`)
  const dropped = rowsIn(scene.dropped).length
  if (dropped > 0) lines.push(`- 有 ${dropped} 条没上屏（预算或条数）`)
  return ['## 此刻', '', ...lines].join('\n')
}

function planLineOf(plan) {
  const text = oneLine(plan?.text, '（没写内容）')
  const due = atTextOf(plan?.due)
  const tail = plan?.late === true
    ? '（已经过点了）'
    : (oneLine(plan?.left) === '' ? '' : `（${oneLine(plan?.left)}）`)
  return `${due === '' ? '' : `${due} `}${text}${tail}`
}

function noteLineOf(note) {
  const text = oneLine(note?.text, '（没写内容）')
  const trigger = oneLine(note?.trigger)
  const when = atTextOf(note?.when)
  return `${text}${trigger === '' ? '' : `（等：${trigger}）`}${when === '' ? '' : `（${when}）`}`
}

function weakLineOf(row) {
  const text = oneLine(row?.text, '（没写内容）')
  const r = numIn(row?.r)
  const seen = countIn(row?.seen)
  const id = oneLine(row?.id)
  return `${text} · R=${r === null ? '—' : r.toFixed(2)} · 读到过 ${seen} 次${id === '' ? '' : `（${id}）`}`
}

function suggestLineOf(row) {
  const text = oneLine(row?.text, '')
  if (text === '') return ''
  const name = oneLine(row?.name)
  return `${text}${name === '' ? '' : `（${name}）`}`
}

function sectionBlock(title, lines, emptyText) {
  if (lines.length === 0) return [`## ${title}`, '', emptyText].join('\n')
  return [`## ${title}`, '', ...lines.map((one) => `- ${one}`)].join('\n')
}

// 处境正文：抬头（此刻/静默/积压）+ 四段（日程/便条/最弱的三条/建议）+ 页脚。
// 排版照本体那屏的口径来，只为让人一眼认出"这是同一条处境"，不另造说法。
export function renderSituation({ scene, stamp, home, version }) {
  const one = sceneOf(scene)
  const core = situationCore(one)
  const suggest = rowsIn(one.suggest).map(suggestLineOf).filter((line) => line !== '')
  const blocks = [
    headBlockOf(one),
    sectionBlock('日程', rowsIn(one.plans).map(planLineOf), '（此刻没有日程）'),
    sectionBlock('便条', rowsIn(one.notes).map(noteLineOf), '（此刻没有便条）'),
    sectionBlock('最弱的三条', rowsIn(one.weakest).map(weakLineOf), '（本体里还没有可衰减的记忆）'),
    sectionBlock('建议', suggest, '（这次没有零件答话）'),
  ]
  const body = [
    `> 同步于 ${stamp}　本页由 \`agent-man context show --json\` 的处境快照重排；改这里不会改回本体。`,
    '',
    blocks.join('\n\n'),
    '',
    FOOTER_RULE,
    footerLines({ stamp, home, version }),
    '',
  ].join('\n')
  return { core, body }
}
