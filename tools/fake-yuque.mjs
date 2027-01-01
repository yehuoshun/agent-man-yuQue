// 假语雀：只监听本机随机端口，回包记录供联调断言核对。
import http from 'node:http'

export const fake = {
  server: null,
  base: '',
  mode: 'normal', // normal | 429 | 401
  requests: [],
  docs: new Map(), // 已存在的文档路径 → body
  idToSlug: new Map(), // 语雀 updateDoc 用的是 doc_id 不是 slug：id → slug 才能把 PUT 认成哪一篇
  slugToId: new Map(), // 反方向：GET 详情要回 data.id，插件拿它去 PUT
  repoToc: null, // D8-R：GET /repos/{ns}/{repo} 要回的 toc_yml 原文（模拟「已经挂过」）
  seq: 0,
  hitsByPath() {
    const m = new Map()
    for (const r of this.requests) m.set(r.path, (m.get(r.path) ?? 0) + 1)
    return m
  },
  writes() {
    return this.requests.filter((r) => r.method === 'POST' || r.method === 'PUT')
  },
  reset() {
    this.mode = 'normal'
    this.requests = []
    this.docs = new Map()
    this.idToSlug = new Map()
    this.slugToId = new Map()
    this.repoToc = null
    this.seq = 0
  },
}

function json(res, status, body) {
  const text = JSON.stringify(body)
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) })
  res.end(text)
}

export async function startFake() {
  fake.server = http.createServer((req, res) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8')
      const rec = { method: req.method, path: req.url, body, at: Date.now() }
      fake.requests.push(rec)

      if (fake.mode === '429') {
        res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '1' })
        res.end(JSON.stringify({ status: 429, message: 'too many requests' }))
        return
      }
      if (fake.mode === '401') return json(res, 401, { status: 401, message: 'unauthorized' })

      const p = req.url.split('?')[0]
      if (req.method === 'GET') {
        if (fake.docs.has(p)) {
          const slug = p.split('/').pop()
          const raw = fake.docs.get(p)
          let parsed = null
          try {
            parsed = JSON.parse(raw)
          } catch {}
          return json(res, 200, {
            data: {
              id: fake.slugToId.get(slug) ?? 1,
              slug,
              title: parsed?.title ?? slug,
              format: parsed?.format ?? 'markdown',
              body: parsed?.body ?? raw,
              body_html: '',
            },
          })
        }
        // 列表接口：/docs 结尾（不带 slug）→ 空列表，让插件走创建
        if (/\/docs\/?$/.test(p)) return json(res, 200, { data: [] })
        // 查库：GET /repos/{ns}/{repo}（恰好两段）→ 库存在，否则插件会以为命名空间看不见
        if (/\/repos\/[^/]+\/[^/]+$/.test(p)) {
          const data = { slug: p.split('/').pop(), name: p.split('/').pop(), namespace: p.split('/')[3] }
          if (typeof fake.repoToc === 'string') data.toc_yml = fake.repoToc
          return json(res, 200, { data })
        }
        return json(res, 404, { status: 404, message: 'doc not found' })
      }
      if (req.method === 'POST') {
        let parsed = null
        try {
          parsed = JSON.parse(body)
        } catch {}
        // 真实语雀用 payload.slug 建文档并回显 slug；假服务必须照这个来，否则上游拿不到 slug
        const slug = /\/docs\/[^/]+$/.test(p) ? p.split('/').pop() : (parsed?.slug ?? `doc-${++fake.seq}`)
        const stored = `${p.replace(/\/+$/, '')}/${slug}`
        fake.docs.set(stored, body)
        rec.createdSlug = slug
        rec.storedPath = stored
        fake.idToSlug.set(String(fake.seq), slug)
        fake.slugToId.set(slug, fake.seq)
        return json(res, 200, { data: { id: fake.seq, slug, title: parsed?.title ?? slug } })
      }
      if (req.method === 'PUT') {
        const seg = p.split('/').pop()
        const slug = fake.idToSlug.get(seg) ?? seg
        fake.docs.set(`${p.replace(/\/[^/]+$/, '')}/${slug}`, body)
        rec.createdSlug = slug
        return json(res, 200, { data: { slug, id: seg } })
      }
      return json(res, 405, { message: 'method not allowed' })
    })
  })
  await new Promise((resolve) => fake.server.listen(0, '127.0.0.1', resolve))
  const addr = fake.server.address()
  fake.base = `http://127.0.0.1:${addr.port}`
}

export function stopFake() {
  return new Promise((resolve) => {
    if (!fake.server) return resolve()
    fake.server.close(() => resolve())
    fake.server = null
  })
}
