// 假语雀：按 docs/yuque-api-facts.md 的形状回话（{"meta","data"} 双层、format: markdown、404 无 code）。
// 假件一律写在系统临时目录（mkdtemp），用例结束就删；只用假 token，真凭据不进仓库。
import test from 'node:test'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

export const MOCK_TOKEN = 'mock-token-123'

// 真机 toc_yml 是语雀内部目录：META 节点 + 若干 DOC 节点，DOC 的 url 是**裸 slug**。
// 假语雀照这个形状存节点列表，GET /repos/{ns} 时再拼成 YAML 文本回去。
const DEFAULT_TOC_NODES = [
  { type: 'META', version_id: 0, count: 2, display_level: 1, tail_type: 'UPDATED_AT' },
  { type: 'DOC', uuid: 'mock-uuid-1', doc_id: 900001, level: 1, url: 'welcome', title: '欢迎' },
  { type: 'DOC', uuid: 'mock-uuid-2', doc_id: 900002, level: 1, url: 'notes', title: '随手记' },
]

function tocYmlOf(nodes) {
  const lines = []
  for (const node of nodes) {
    const keys = Object.keys(node)
    lines.push(`- ${keys[0]}: ${node[keys[0]]}`)
    for (const key of keys.slice(1)) lines.push(`  ${key}: ${node[key]}`)
  }
  return `${lines.join('\n')}\n`
}

// 所有活着假件的登记簿：用例文件末尾的 test.after 用它兜底关服务（句柄泄漏比断言失败更难查）。
const LIVE = new Set()

export async function closeAllFakes() {
  for (const one of [...LIVE]) {
    try {
      await one.close()
    } catch {
      // 已经关掉的假件再关一次不算错
    }
  }
  LIVE.clear()
}

// 假语雀：形状照 docs/yuque-api-facts.md 抄（{"meta","data"} 双层、format: markdown、404 无 code）。
export async function startYuque(options = {}) {
  const state = {
    docs: new Map(),
    nextId: 1000,
    requests: [],
    // 一眼假的库形状：真库的数字 id / 短名一概不进仓库，回包只要形状对得上就行。
    repo: { id: 12345678, slug: 'mock-book', namespace: 'mock-user/mock-book', public: 0 },
    tocNodes: (options.tocNodes ?? DEFAULT_TOC_NODES).map((one) => ({ ...one })),
    mode: options.mode ?? 'ok',
    repoStatus: options.repoStatus ?? null,
    tocStatus: options.tocStatus ?? null,
    docStatus: new Map(options.docStatus ?? []),
    token: options.token ?? MOCK_TOKEN,
  }
  const sockets = new Set()

  const server = http.createServer(async (req, res) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', async () => {
      const text = Buffer.concat(chunks).toString('utf8')
      const body = text === '' ? null : JSON.parse(text)
      state.requests.push({ method: req.method, path: req.url, body, token: req.headers['x-auth-token'] })

      if (state.mode === 'hang') return
      if (state.mode === 'badjson') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end('这不是 JSON')
        return
      }
      const send = (status, payload) => {
        res.writeHead(status, { 'Content-Type': 'application/json', 'X-RateLimit-Limit': '5000' })
        res.end(JSON.stringify(payload))
      }
      if (req.headers['x-auth-token'] !== state.token) {
        send(401, { status: 401, message: 'bad X-Auth-Token' })
        return
      }

      const url = new URL(req.url, 'http://127.0.0.1')
      const parts = url.pathname.split('/').filter(Boolean) // api v2 repos ns docs slug
      const after = parts.slice(5)

      if (after.length === 0) {
        if (req.method === 'GET') {
          if (state.repoStatus !== null) {
            return send(state.repoStatus, { status: state.repoStatus, message: 'repo' })
          }
          return send(200, { data: { ...state.repo, toc_yml: tocYmlOf(state.tocNodes) } })
        }
        if (req.method === 'PUT') {
          // 全量替换 toc 的老路子：插件绝不该再走这条（会盖掉真实内部目录），留个记录给用例断言。
          if (state.tocStatus !== null) {
            return send(state.tocStatus, { status: state.tocStatus, message: 'no write' })
          }
          send(200, { data: { ...state.repo, toc_yml: tocYmlOf(state.tocNodes) } })
          return
        }
      }

      // 官方增量接口：只追加节点，不整棵替换。
      if (after.length === 1 && after[0] === 'toc') {
        if (req.method !== 'PUT') return send(404, { status: 404, message: 'not found' })
        if (state.tocStatus !== null) {
          return send(state.tocStatus, { status: state.tocStatus, message: 'no write' })
        }
        if (body === null || body.action !== 'appendNode' || !Array.isArray(body.doc_ids)) {
          return send(400, { status: 400, message: 'toc action 不认识' })
        }
        for (const id of body.doc_ids) {
          const hit = [...state.docs.values()].find((one) => String(one.id) === String(id))
          state.tocNodes.push({
            type: 'DOC',
            uuid: `mock-uuid-${state.tocNodes.length + 1}`,
            doc_id: id,
            level: 1,
            url: hit === undefined ? '' : hit.slug,
            title: hit === undefined ? '' : hit.title,
          })
        }
        return send(200, { data: { action: body.action, action_mode: body.action_mode } })
      }

      if (after.length === 1 && after[0] === 'docs') {
        if (req.method === 'GET') {
          return send(200, { meta: { total: state.docs.size }, data: [...state.docs.values()] })
        }
        if (req.method === 'POST') {
          const id = state.nextId
          state.nextId += 1
          const doc = { id, slug: body.slug, title: body.title, body: body.body, format: body.format }
          state.docs.set(doc.slug, doc)
          return send(200, { data: doc })
        }
      }

      if (after.length === 2 && after[0] === 'docs') {
        const key = after[1]
        const hit = state.docs.get(key) ?? [...state.docs.values()].find((one) => String(one.id) === key)
        if (req.method === 'GET') {
          const forced = state.docStatus.get(key)
          if (forced !== undefined) return send(forced, { status: forced, message: 'doc' })
          if (hit === undefined) return send(404, { status: 404, message: 'doc not found' })
          return send(200, {
            data: {
              ...hit,
              format: 'markdown',
              body_html: '<p>…</p>',
              body_lake: '<lake/>',
              _serializer: 'v2.doc_detail',
            },
          })
        }
        if (req.method === 'PUT') {
          if (hit === undefined) return send(404, { status: 404, message: 'doc not found' })
          hit.title = body.title ?? hit.title
          hit.body = body.body ?? hit.body
          return send(200, { data: hit })
        }
      }

      send(404, { status: 404, message: 'not found' })
    })
  })

  server.on('connection', (socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
  })

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port

  const handle = {
    base: `http://127.0.0.1:${port}/api/v2`,
    port,
    state,
    docs: state.docs,
    requests: state.requests,
    tocNodes: state.tocNodes,
    methods: () => state.requests.map((one) => one.method),
    writes: () => state.requests.filter((one) => one.method === 'POST' || one.method === 'PUT'),
    setMode: (mode) => {
      state.mode = mode
    },
    close: async () => {
      LIVE.delete(handle)
      for (const socket of sockets) socket.destroy()
      await new Promise((resolve) => server.close(resolve))
    },
  }
  LIVE.add(handle)
  return handle
}

export function clearDir(dir) {
  fs.rmSync(dir, { recursive: true, force: true })
}

// 兜底：用例哪怕在 finally 之前就抛了，也别把假服务和临时目录留在机器上。
// fake-yuque.mjs 自己也会被 `node --test` 当成用例文件跑（test/ 目录下所有文件都算），所以这里也挂一份。
test.after(closeAllFakes)
