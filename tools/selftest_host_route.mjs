#!/usr/bin/env node
/**
 * selftest_host_route.mjs —— /session-purge/delete 路由的端到端自检。
 *
 * 用合成 DSH_HOME 夹具，走真实链路：HTTP handler -> spawn purge.js -> Python 删除器，
 * 验证参数校验、同源限制、当前会话拦截、成功删除与 JSON 回包。
 *
 * 用法：node tools/selftest_host_route.mjs   退出码 0 全绿 / 1 有失败
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { ok, report } from './_assert.mjs'

const LOG_NAME = 'session.v4.jsonl.zstd'
const SID = 'session-0f0f0f0f-1111-4222-8333-444455556666'
const HOME = mkdtempSync(join(tmpdir(), 'purge-route-'))
const SESSION_DIR = join(HOME, 'sessions', '--D-route--', SID)
const CACHE = join(HOME, 'storages', 'session_projcache', 'sessions', SID + '.json')

function buildFixture() {
  rmSync(HOME, { recursive: true, force: true })
  mkdirSync(SESSION_DIR, { recursive: true })
  writeFileSync(join(SESSION_DIR, LOG_NAME), Buffer.alloc(2048, 0x5a))
  mkdirSync(join(HOME, 'storages', 'session_projcache', 'sessions'), { recursive: true })
  writeFileSync(CACHE, JSON.stringify({ version: 7, record: {
    identity: { cwd: 'D:/route' },
    rows: { title: { ver: 1, seq: 1, val: '路由夹具会话' } },
  } }))
  writeFileSync(join(HOME, 'storages', 'workspace.json'), JSON.stringify({
    unit: { name: 'workspace', version: 2 },
    global: { archivedSessionIds: [], pinnedSessionIds: [] },
    tables: { workspaces: { 'w-route': { path: 'D:/route', title: 'route', sessionIds: [SID] } } },
  }, null, 2))
}

const previousHome = process.env.DSH_HOME
process.env.DSH_HOME = HOME
buildFixture()

const mod = await import('../host/session-purge-route.js')

let captured
const emitted = []
const ctx = {
  effect: (fn) => fn(),
  emit: (name, id) => { emitted.push([name, id]) },
  webServer: { register: (reg) => { captured = reg; return () => {} } },
}
mod.apply(ctx)

function call({ method = 'POST', url = '/session-purge/delete', headers = {}, body = '' }) {
  return new Promise((resolve) => {
    const request = Readable.from(body === '' ? [] : [Buffer.from(body, 'utf8')])
    request.method = method
    request.url = url
    request.headers = { host: '127.0.0.1:9999', ...headers }
    const chunks = []
    const response = {
      status: 0,
      headers: {},
      writeHead(status, responseHeaders) { this.status = status; this.headers = responseHeaders ?? {} },
      end(text) { chunks.push(text ?? ''); resolve({ status: this.status, text: chunks.join('') }) },
    }
    const pending = captured.handler(request, response)
    if (pending !== undefined) pending.catch((error) => resolve({ status: 0, text: String(error) }))
  })
}

const json = (text) => { try { return JSON.parse(text) } catch { return undefined } }

// 0. 注册形态
ok('注册了 /session-purge 前缀', captured?.kind === 'prefix' && captured?.path === '/session-purge')

// 1. 非 POST
const wrongMethod = await call({ method: 'GET' })
ok('GET 返回 405', wrongMethod.status === 405 && json(wrongMethod.text)?.reason === 'method-not-allowed', wrongMethod.text)

// 2. 非法 id
const badId = await call({ body: JSON.stringify({ sessionId: '../../etc/passwd' }) })
ok('非法 id 返回 400', badId.status === 400 && json(badId.text)?.reason === 'bad-session-id', badId.text)

// 3. 跨源
const cross = await call({
  headers: { origin: 'https://evil.example', host: '127.0.0.1:9999' },
  body: JSON.stringify({ sessionId: SID }),
})
ok('跨源返回 403', cross.status === 403 && json(cross.text)?.reason === 'cross-origin', cross.text)

// 4. 当前会话拦截
process.env.DSH_SESSION_ID = SID
const current = await call({ body: JSON.stringify({ sessionId: SID }) })
ok('当前会话返回 409', current.status === 409 && json(current.text)?.reason === 'current-session', current.text)
delete process.env.DSH_SESSION_ID

// 5. 成功删除（真实 spawn launcher + Python）
const before = existsSync(SESSION_DIR)
const success = await call({ body: JSON.stringify({ sessionId: SID }) })
const data = json(success.text) ?? {}
ok('删除返回 200', success.status === 200 && data.ok === true, success.text)
ok('返回 freed.log_bytes=2048', data.freed?.log_bytes === 2048, JSON.stringify(data.freed))
ok('日志目录已删', before && !existsSync(SESSION_DIR))
ok('投影缓存已删', !existsSync(CACHE))
ok('通知客户端移除会话（api-session/removed）',
  emitted.some(([name, id]) => name === 'api-session/removed' && id === SID), JSON.stringify(emitted))
ok('workspace 登记已清', (() => {
  const ws = JSON.parse(readFileSync(join(HOME, 'storages', 'workspace.json'), 'utf8'))
  return ws.tables.workspaces['w-route'].sessionIds.length === 0
})())

// 6. 三处都不存在的会话 -> 500 purge-failed（未找到）
const missing = await call({ body: JSON.stringify({ sessionId: 'session-99999999-aaaa-4bbb-8ccc-dddddddddddd' }) })
ok('不存在会话返回 500', missing.status === 500 && json(missing.text)?.reason === 'purge-failed', missing.text.slice(0, 200))

// 收尾
if (previousHome === undefined) delete process.env.DSH_HOME
else process.env.DSH_HOME = previousHome
rmSync(HOME, { recursive: true, force: true })

process.exit(report('删除路由'))
