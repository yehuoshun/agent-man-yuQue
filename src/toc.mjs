// 目录树：解析真实 toc_yml（META/DOC 节点）判重、算缺哪几篇、把裸 slug 还原成 doc_id。
import { fail } from './config.mjs'

// ---- 目录树 --------------------------------------------------------------
//
// 真实库的 toc_yml 是语雀内部目录（replay 实测，见 docs/yuque-api-facts.md）：
//   - type: META
//     version_id: 0
//     count: 2
//   - type: DOC
//     uuid: …
//     doc_id: 900001
//     level: 1
//     url: agent-man-situation      ← 裸 slug，不是 /ns/slug
// 所以挂树只有一条正路：先读出已有 DOC 节点判重，再 PUT /repos/{ns}/toc 逐条 appendNode。
// 整棵 toc_yml 回写（PUT /repos/{ns} + {toc}）会盖掉别人的内部目录，api.mjs 里已经删掉了。
const KEY_LINE = /^\s*(?:-\s+)?([A-Za-z_][\w-]*):\s*(.*)$/

function scalarOf(text) {
  const one = text.trim()
  if (one.length >= 2 && one.startsWith('"') && one.endsWith('"')) {
    return one.slice(1, -1).replace(/\\"/g, '"')
  }
  if (one.length >= 2 && one.startsWith("'") && one.endsWith("'")) return one.slice(1, -1)
  return one
}

// 只做"读出节点列表"这一件事：读得出就返回节点数组，认不出形状返回 null（调用方据此跳过挂树并说明）。
// 不去理解 YAML 全集——这是语雀自己生成的文本，我们只要 type / doc_id / url 三个字段。
export function tocNodesOf(tocYml) {
  if (tocYml === undefined || tocYml === null || tocYml === '') return []
  if (typeof tocYml !== 'string') return null
  const nodes = []
  let current = null
  for (const raw of tocYml.replace(/\r\n/g, '\n').split('\n')) {
    const line = raw.replace(/\s+$/, '')
    if (line.trim() === '') continue
    const hit = KEY_LINE.exec(line)
    if (hit === null) return null
    if (/^\s*-\s+/.test(line)) {
      current = {}
      nodes.push(current)
    } else if (current === null) {
      return null
    }
    current[hit[1]] = scalarOf(hit[2])
  }
  return nodes
}

// 判重索引：doc_id 或裸 slug，命中任一就算已经在树上。
// 旧实现只认 `/ns/slug`，而真实节点的 url 是裸 slug → 同一篇文档每 sync 一次就多挂一个节点。
// 顺手兼容老写法（/ns/slug）：拿最后一段当 slug 比。
function tocIndex(nodes) {
  const ids = new Set()
  const slugs = new Set()
  for (const node of nodes) {
    if (String(node?.type ?? '').toUpperCase() !== 'DOC') continue
    if (node.doc_id !== undefined && node.doc_id !== '') ids.add(String(node.doc_id))
    if (typeof node.url === 'string' && node.url !== '') {
      slugs.add(node.url)
      slugs.add(node.url.replace(/^\/+/, '').split('/').pop())
    }
  }
  return { ids, slugs }
}

// 还需要挂的文档。节点列表认不出形状时返回 null，由调用方决定"跳过这一趟、下次再挂"。
export function missingTocDocs(nodes, docs) {
  if (nodes === null) return null
  const { ids, slugs } = tocIndex(nodes)
  return docs.filter((doc) => {
    if (doc.id !== null && doc.id !== undefined && ids.has(String(doc.id))) return false
    return !slugs.has(doc.slug)
  })
}

// doc_id 原样留着：语雀的 doc_ids 要的是数字，别在最后一步把 1000 变成 '1000'。
export function idValueOf(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '') return value.trim()
  return null
}

// 已经挂过但没记住 id 的文档（上次挂树失败/state 里只记了 slug）：查一次详情补 id。
// 只在这条补挂路径上多发 GET，正文没变的话平时一个请求都不发。
export async function docIdOf(api, slug) {
  const found = await api.getDoc(slug)
  const id = found.exists ? idValueOf(found.doc?.id) : null
  if (id === null) throw fail(1, `挂目录树缺 doc_id（${slug}）：语雀详情里没有 id，这一趟只补了正文`)
  return id
}
