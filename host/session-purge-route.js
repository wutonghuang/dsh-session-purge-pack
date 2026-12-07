/**
 * Host half of "delete this session" (the sidebar context-menu item in client.js).
 *
 * The frontend context menu cannot touch ~/.dsh directly, so it POSTs the session id
 * here and this route runs the pack's own purge chain:
 *
 *   launch purge.js  ->  find Python  ->  purge_session.py <id> --yes --json
 *
 * Reusing the launcher (instead of re-implementing deletion in JS) keeps one source of
 * truth for "what deleting a session means": log directory + projection cache + the
 * workspace.json bookkeeping, with its empty-directory tidy-up and rollback backup.
 *
 * Spawning uses process.execPath + ELECTRON_RUN_AS_NODE. In the desktop Host that binary
 * is the application itself, which runs as plain Node under that variable; in a plain
 * dsh web Host it is already Node, where the variable is simply ignored. That keeps the
 * route cross-platform with no shell, no PATH lookup and no Python assumption here.
 *
 * Route: POST /session-purge/delete  { sessionId }
 * Responses: 200 {ok:true, freed, ...} / 400 bad-request / 409 current-session /
 *            500 purge-failed / 501 unavailable (bundle incomplete).
 *
 * @module dsh-session-purge-pack/host-session-purge
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const name = 'session-purge-route'

/** The web carrier is the only Host service this plugin needs. */
export const inject = ['webServer']

const PREFIX = '/session-purge'
const DELETE_PATH = PREFIX + '/delete'

const PACK_DIR = fileURLToPath(new URL('../', import.meta.url)).replace(/[\\/]+$/, '')
const LAUNCHER = join(PACK_DIR, 'skills', 'dsh-session-purge', 'scripts', 'purge.js')

/** 120 s covers a cold Python probe plus a large session on a slow disk. */
const PURGE_TIMEOUT_MS = 120_000

/**
 * GUI deletions keep only the newest N workspace.json snapshots. Without a bound the
 * directory grows one small file per delete forever; 10 is plenty for rollback and
 * costs a few tens of KB. CLI users still control this with --prune-backups.
 */
const KEEP_BACKUPS = 10
const MAX_BODY_BYTES = 16 * 1024

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const SESSION_ID = new RegExp('^(?:session-)?' + UUID + '$', 'i')

function reply(response, status, body) {
  try {
    response.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    })
    response.end(JSON.stringify(body))
  } catch {
    // The caller is gone; nothing else can be reported.
  }
}

/** Same-origin only: a cross-site page must not be able to delete sessions. */
function sameOrigin(request) {
  const origin = request.headers.origin
  if (typeof origin !== 'string' || origin === '') return true
  try {
    return new URL(origin).host === request.headers.host
  } catch {
    return false
  }
}

async function readJsonBody(request) {
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > MAX_BODY_BYTES) throw new Error('body too large')
    chunks.push(chunk)
  }
  if (size === 0) return {}
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

/** Run purge.js --json and parse its result; resolves, never rejects. */
function runPurge(sessionId) {
  return new Promise((resolve) => {
    let settled = false
    let stdout = ''
    let stderr = ''
    let child
    const finish = (value) => {
      if (settled) return
      settled = true
      resolve(value)
    }
    try {
      child = spawn(process.execPath, [
        LAUNCHER, sessionId, '--yes', '--json', '--settle', '3',
        '--prune-backups', String(KEEP_BACKUPS),
      ], {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (error) {
      finish({ code: -1, stdout, stderr: error instanceof Error ? error.message : String(error) })
      return
    }
    const timer = setTimeout(() => {
      try { child.kill() } catch { /* already gone */ }
      finish({ code: -1, stdout, stderr, timedOut: true })
    }, PURGE_TIMEOUT_MS)
    child.stdout?.on('data', (chunk) => { stdout += chunk })
    child.stderr?.on('data', (chunk) => { stderr += chunk })
    child.on('error', (error) => {
      clearTimeout(timer)
      finish({ code: -1, stdout, stderr: error instanceof Error ? error.message : String(error) })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      finish({ code, stdout, stderr })
    })
  })
}

/** Parse the first JSON object in the launcher output; undefined when absent. */
function jsonOf(text) {
  const trimmed = (text || '').trim()
  if (trimmed === '') return undefined
  try { return JSON.parse(trimmed) } catch { /* fall through */ }
  const start = trimmed.indexOf('{')
  const end = trimmed.lastIndexOf('}')
  if (start < 0 || end <= start) return undefined
  try { return JSON.parse(trimmed.slice(start, end + 1)) } catch { return undefined }
}

/** Handle one request; returns a promise that settles after the response is written. */
export async function handleRequest(request, response, ctx) {
  let pathname = DELETE_PATH
  try {
    pathname = new URL(request.url ?? '/', 'http://127.0.0.1').pathname
  } catch {
    reply(response, 400, { ok: false, reason: 'bad-url' })
    return
  }
  if (pathname !== DELETE_PATH) {
    reply(response, 404, { ok: false, reason: 'not-found' })
    return
  }
  if (request.method !== 'POST') {
    reply(response, 405, { ok: false, reason: 'method-not-allowed' })
    return
  }
  if (!sameOrigin(request)) {
    reply(response, 403, { ok: false, reason: 'cross-origin' })
    return
  }

  let body
  try {
    body = await readJsonBody(request)
  } catch (error) {
    reply(response, 400, {
      ok: false,
      reason: 'bad-request',
      message: error instanceof Error ? error.message : String(error),
    })
    return
  }
  const sessionId = typeof body?.sessionId === 'string' ? body.sessionId.trim() : ''
  if (!SESSION_ID.test(sessionId)) {
    reply(response, 400, { ok: false, reason: 'bad-session-id', message: sessionId })
    return
  }
  const current = (process.env.DSH_SESSION_ID ?? '').trim()
  if (current !== '' && current.toLowerCase() === sessionId.toLowerCase()) {
    reply(response, 409, {
      ok: false,
      reason: 'current-session',
      message: 'Refusing to delete the session this Host is running.',
    })
    return
  }
  if (!existsSync(LAUNCHER)) {
    reply(response, 501, {
      ok: false,
      reason: 'unavailable',
      message: 'The bundle is missing ' + LAUNCHER,
    })
    return
  }

  const result = await runPurge(sessionId)
  const parsed = jsonOf(result.stdout)
  const problems = Array.isArray(parsed?.problems) ? parsed.problems : []
  if (result.code !== 0 || parsed === undefined || problems.length > 0) {
    reply(response, 500, {
      ok: false,
      reason: result.timedOut ? 'timeout' : 'purge-failed',
      message: (result.stderr || result.stdout || '').trim().slice(0, 2000),
      problems,
    })
    return
  }
  // The Host keeps live Sessions in memory; the file deletion alone does not remove the
  // sidebar row. The controller that owns api-session/removed listens for it on the same
  // event bus, and the layer that forwards events repeats it to every client, so an
  // explicit emit lets the row disappear without a restart. Harmless when nothing listens.
  try {
    ctx?.emit?.('api-session/removed', sessionId)
  } catch {
    // Best effort: the restart path still clears the row.
  }
  reply(response, 200, {
    ok: true,
    freed: parsed.freed ?? null,
    workspace: parsed.workspace_changes ?? [],
    backup: parsed.backup ?? null,
  })
}

/** Register the route for this Host's lifetime. */
export function apply(ctx) {
  ctx.effect(() =>
    ctx.webServer.register({
      kind: 'prefix',
      path: PREFIX,
      handler: (request, response) => {
        const pending = handleRequest(request, response, ctx)
        if (pending !== undefined) {
          pending.catch((error) => {
            reply(response, 500, {
              ok: false,
              reason: 'internal',
              message: error instanceof Error ? error.message : String(error),
            })
          })
        }
      },
    }),
  )
}
