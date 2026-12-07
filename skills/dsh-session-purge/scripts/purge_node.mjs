/**
 * purge_node.mjs —— 无 Python 环境下的内置删除器（降级实现）。
 *
 * purge.js 先按 --python -> PURGE_PYTHON -> PATH -> DSH 自带解释器找 Python；
 * 都找不到且本次调用是「删除 / 收尾清理」时，回退到这里，用 Node 直接完成同一套操作：
 *   1. 会话日志目录  <home>/sessions/<project>/<id>/
 *   2. 投影缓存      <home>/storages/session_projcache/sessions/<id>.json(.bak)
 *   3. workspace.json 记账（sessionIds / archivedSessionIds / pinnedSessionIds）
 *   4. 备份 workspace.json、删后复核、空项目目录收尾、可选的备份保留
 *
 * 只读命令（--list/--check/--audit）不在这里重写，仍需要 Python；启动器会给出提示。
 *
 * 支持参数：<id...> --yes --json --dry-run --home --settle N --timing --quiet
 *           --keep-empty --no-backup --force --prune-backups N
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const LOG_NAME = 'session.v4.jsonl.zstd'
const PREFIX = 'session-'

const bareSid = (sid) => sid.startsWith(PREFIX) ? sid.slice(PREFIX.length) : sid
const normSid = (text) => {
  const s = String(text ?? '').trim()
  if (s === '') throw new Error('空的 session id')
  return s.startsWith(PREFIX) ? s : PREFIX + s
}
const dirNames = (sid) => [...new Set([sid, bareSid(sid)])].filter(Boolean)
const cacheNames = (sid) => {
  const bare = bareSid(sid)
  const out = []
  for (const base of [sid, bare]) for (const suffix of ['.json', '.json.bak']) out.push(base + suffix)
  return [...new Set(out)]
}
const cacheSid = (name) => {
  let base = String(name || '').trim()
  for (const suffix of ['.json.bak', '.json']) {
    if (base.endsWith(suffix)) { base = base.slice(0, -suffix.length); break }
  }
  return base === '' ? '' : (base.startsWith(PREFIX) ? base : PREFIX + base)
}

const fmtSize = (n) => {
  if (!(n > 0)) return '-'
  const units = ['B', 'KB', 'MB', 'GB']
  let v = n, i = 0
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i += 1 }
  return (i === 0 ? String(v) : v.toFixed(1)) + ' ' + units[i]
}
const fmtTime = (ms) => {
  const d = new Date(ms)
  const p = (x) => String(x).padStart(2, '0')
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes())
}

const resolveHome = (explicit) => {
  if (typeof explicit === 'string' && explicit.trim() !== '') return path.resolve(explicit.trim())
  if (process.env.DSH_HOME) return path.resolve(process.env.DSH_HOME)
  return path.join(os.homedir(), '.dsh')
}
const sessionsRoot = (home) => path.join(home, 'sessions')
const cacheRoot = (home) => path.join(home, 'storages', 'session_projcache', 'sessions')
const workspaceFile = (home) => path.join(home, 'storages', 'workspace.json')
const backupRoot = (home) => path.join(home, 'purge-backups')

const projects = (home) => {
  try { return fs.readdirSync(sessionsRoot(home), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(sessionsRoot(home), e.name)) }
  catch { return [] }
}

const dirSize = (dir) => {
  let total = 0
  const walk = (d) => {
    let entries = []
    try { entries = fs.readdirSync(d, { withFileTypes: true }) } catch { return }
    for (const e of entries) {
      const full = path.join(d, e.name)
      if (e.isDirectory()) walk(full)
      else { try { total += fs.statSync(full).size } catch { /* gone */ } }
    }
  }
  walk(dir)
  return total
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const removePath = async (target) => {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try { fs.rmSync(target, { recursive: true, force: true }); return null } catch (error) {
      if (error.code === 'ENOENT') return null
      if (error.code === 'EPERM' || error.code === 'EACCES' || error.code === 'EBUSY') {
        try { fs.chmodSync(target, 0o666) } catch { /* directory or gone */ }
        await sleep(attempt === 0 ? 100 : 300)
        continue
      }
      return error
    }
  }
  try { fs.rmSync(target, { recursive: true, force: true }); return null } catch (error) { return error }
}

const readCache = (file) => {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'))
    const rows = data?.record?.rows ?? {}
    const title = rows?.title?.val ?? ''
    const cwd = data?.record?.identity?.cwd ?? ''
    return { title: String(title), cwd: String(cwd) }
  } catch { return { title: '', cwd: '' } }
}

const loadWorkspace = (home) => {
  const file = workspaceFile(home)
  if (!fs.existsSync(file)) return { exists: false, data: undefined }
  try { return { exists: true, data: JSON.parse(fs.readFileSync(file, 'utf8')) } } catch { return { exists: true, data: undefined } }
}

const wsEntries = (data) => Object.entries((data?.tables?.workspaces) ?? {})

function locate(home, sid) {
  const plan = { sid, dirs: [], caches: [], title: '', cwd: '', log_bytes: 0, cache_bytes: 0, workspaces: [], archived: false, pinned: false }
  for (const proj of projects(home)) {
    for (const name of dirNames(sid)) {
      const full = path.join(proj, name)
      try { if (fs.statSync(full).isDirectory()) plan.dirs.push(full) } catch { /* missing */ }
    }
  }
  for (const name of cacheNames(sid)) {
    const full = path.join(cacheRoot(home), name)
    try { if (fs.statSync(full).isFile()) plan.caches.push(full) } catch { /* missing */ }
  }
  plan.log_bytes = plan.dirs.reduce((sum, d) => sum + dirSize(d), 0)
  plan.cache_bytes = plan.caches.reduce((sum, c) => { try { return sum + fs.statSync(c).size } catch { return sum } }, 0)
  if (plan.caches.length) Object.assign(plan, readCache(plan.caches[0]))
  return plan
}

function membership(data, sid) {
  const out = []
  for (const [wid, ws] of wsEntries(data)) {
    const cur = Array.isArray(ws?.sessionIds) ? ws.sessionIds : []
    const hits = cur.filter((s) => cacheSid(s) === cacheSid(sid)).length
    if (hits) out.push({ id: wid, before: cur.length, after: cur.length - hits })
  }
  return out
}

const hasSid = (list, sid) => Array.isArray(list) && list.some((s) => cacheSid(s) === cacheSid(sid))

function backupWorkspace(home) {
  const file = workspaceFile(home)
  if (!fs.existsSync(file)) return null
  const dir = backupRoot(home)
  fs.mkdirSync(dir, { recursive: true })
  const d = new Date()
  const p = (x) => String(x).padStart(2, '0')
  const stamp = d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds())
  const target = path.join(dir, stamp + '-workspace.json')
  fs.copyFileSync(file, target)
  return target
}

function unregister(home, sids, { backup }) {
  const { exists, data } = loadWorkspace(home)
  if (!exists || data === undefined) return { changed: [], globalChanged: [], backup: null }
  const wanted = new Set(sids.map((s) => cacheSid(s)))
  const changed = []
  for (const [wid, ws] of wsEntries(data)) {
    const cur = Array.isArray(ws?.sessionIds) ? ws.sessionIds : []
    const keep = cur.filter((s) => !wanted.has(cacheSid(s)))
    if (keep.length !== cur.length) { ws.sessionIds = keep; changed.push({ id: wid, before: cur.length, after: keep.length }) }
  }
  const globalChanged = []
  const g = data.global ?? (data.global = {})
  for (const key of ['archivedSessionIds', 'pinnedSessionIds']) {
    const cur = Array.isArray(g[key]) ? g[key] : []
    const keep = cur.filter((s) => !wanted.has(cacheSid(s)))
    if (keep.length !== cur.length) { g[key] = keep; globalChanged.push({ key, before: cur.length, after: keep.length }) }
  }
  if (changed.length === 0 && globalChanged.length === 0) return { changed, globalChanged, backup: null }
  const backupPath = backup ? backupWorkspace(home) : null
  const file = workspaceFile(home)
  const tmp = file + '.tmp-' + process.pid
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8')
  fs.renameSync(tmp, file)
  return { changed, globalChanged, backup: backupPath }
}

const emptyProjectDirs = (home) => projects(home).filter((dir) => {
  try { return fs.readdirSync(dir).length === 0 } catch { return false }
})

function pruneEmptyProjects(home) {
  const removed = []
  for (const dir of emptyProjectDirs(home)) {
    try { fs.rmdirSync(dir); removed.push(dir) } catch { /* busy */ }
  }
  return removed
}

function pruneEmptyWorkspaces(home, dryRun, backup) {
  const removedDirs = []
  const dirs = emptyProjectDirs(home)
  if (!dryRun) {
    for (const dir of dirs) { try { fs.rmdirSync(dir); removedDirs.push(dir) } catch { /* busy */ } }
  }
  const { exists, data } = loadWorkspace(home)
  const result = { dry_run: dryRun, project_dirs: dirs, removed_project_dirs: removedDirs, empty_workspaces: [], removed_empty_workspaces: [], dangling_workspace_ids: [], fixed_workspace_ids: 0, backup: null }
  if (!exists || data === undefined) return result
  const g = data.global ?? {}
  const defaultId = g.defaultWorkspaceId ?? ''
  const empty = wsEntries(data).filter(([id, ws]) => id !== defaultId && !(Array.isArray(ws?.sessionIds) && ws.sessionIds.length > 0))
  const tables = data.tables?.workspaces ?? {}
  const dangling = Array.isArray(g.workspaceIds) ? g.workspaceIds.filter((id) => !(id in tables)) : []
  result.empty_workspaces = empty.map(([id, ws]) => ({ id, title: ws?.title ?? '' }))
  result.dangling_workspace_ids = dangling
  if (dryRun || (empty.length === 0 && dangling.length === 0)) return result
  for (const [id] of empty) { delete tables[id]; result.removed_empty_workspaces.push(id) }
  const keep = new Set(Object.keys(tables))
  const before = Array.isArray(g.workspaceIds) ? g.workspaceIds.length : 0
  g.workspaceIds = (Array.isArray(g.workspaceIds) ? g.workspaceIds : []).filter((id) => keep.has(id))
  result.fixed_workspace_ids = before - g.workspaceIds.length
  if (backup) result.backup = backupWorkspace(home)
  const file = workspaceFile(home)
  const tmp = file + '.tmp-' + process.pid
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8')
  fs.renameSync(tmp, file)
  return result
}

function pruneBackups(home, keep) {
  const dir = backupRoot(home)
  if (!fs.existsSync(dir)) return { total: 0, removed: 0, freed: 0, keep }
  const items = fs.readdirSync(dir)
    .filter((n) => n.endsWith('-workspace.json'))
    .map((n) => { const f = path.join(dir, n); const st = fs.statSync(f); return { f, mtime: st.mtimeMs, size: st.size } })
    .sort((a, b) => b.mtime - a.mtime)
  const targets = items.slice(Math.max(keep, 0))
  let freed = 0
  for (const item of targets) { try { fs.unlinkSync(item.f); freed += item.size } catch { /* ignore */ } }
  return { total: items.length, removed: targets.length, freed, keep }
}

async function verify(home, plans, settle) {
  const deadline = Date.now() + Math.max(settle, 0) * 1000
  let attempts = 0
  let problems = []
  for (;;) {
    attempts += 1
    problems = []
    for (const plan of plans) {
      const left = locate(home, plan.sid)
      if (left.dirs.length) problems.push(plan.sid + ' 日志目录仍在: ' + left.dirs[0])
      if (left.caches.length) problems.push(plan.sid + ' 缓存仍在: ' + left.caches[0])
      const { data } = loadWorkspace(home)
      if (data !== undefined) {
        const still = wsEntries(data).some(([, ws]) => hasSid(ws?.sessionIds, plan.sid))
        if (still) problems.push(plan.sid + ' 仍登记在 workspace.json')
      }
    }
    if (problems.length === 0 || Date.now() >= deadline) return { problems, attempts }
    await sleep(attempts === 1 ? 50 : 200)
  }
}

export async function run(argv) {
  const opts = { ids: [], yes: false, json: false, quiet: false, keepEmpty: false, pruneEmpty: false, backup: true, force: false, settle: 2.5, pruneBackups: null, home: undefined, timing: false, help: false }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === '--yes' || a === '-y') opts.yes = true
    else if (a === '--json') opts.json = true
    else if (a === '--quiet' || a === '-q') opts.quiet = true
    else if (a === '--keep-empty') opts.keepEmpty = true
    else if (a === '--prune-empty') opts.pruneEmpty = true
    else if (a === '--no-backup') opts.backup = false
    else if (a === '--force') opts.force = true
    else if (a === '--timing') opts.timing = true
    else if (a === '--help' || a === '-h') opts.help = true
    else if (a === '--settle') { opts.settle = Number(argv[++i]) || 0 }
    else if (a === '--home') { opts.home = argv[++i] }
    else if (a === '--prune-backups') { opts.pruneBackups = Number(argv[++i]) }
    else if (a.startsWith('--')) { /* 未识别：忽略，交给上层提示 */ }
    else opts.ids.push(a)
  }
  const home = resolveHome(opts.home)
  const emit = (line = '') => { if (!opts.quiet) console.log(line) }

  if (opts.help) {
    console.log('无 Python 时的内置删除器：node purge.js <id...> --yes [--json] [--settle N] [--prune-backups N]')
    return 0
  }
  if (!fs.existsSync(home)) { console.error('DSH_HOME 不存在: ' + home); return 4 }

  if (opts.pruneEmpty && opts.ids.length === 0) {
    const res = pruneEmptyWorkspaces(home, !opts.yes, opts.backup)
    if (opts.json) console.log(JSON.stringify({ prune_empty: res }, null, 2))
    else if (res.dry_run) console.log('[prune-empty] 空项目目录 ' + res.project_dirs.length + ' 个、空工作区分组 ' + res.empty_workspaces.length + ' 个、悬挂 workspaceIds ' + res.dangling_workspace_ids.length + ' 个；加 --yes 执行')
    else console.log('[prune-empty] 删除空项目目录 ' + res.removed_project_dirs.length + ' 个、空分组 ' + res.removed_empty_workspaces.length + ' 个、修正 workspaceIds ' + res.fixed_workspace_ids + ' 条；备份 ' + (res.backup ?? '无'))
    return 0
  }

  if (opts.pruneBackups !== null && opts.ids.length === 0) {
    const res = pruneBackups(home, opts.pruneBackups)
    if (opts.json) console.log(JSON.stringify({ backups: { total: res.total, removed: res.removed, freed_bytes: res.freed, keep: res.keep } }, null, 2))
    else console.log('[prune] 备份 ' + res.total + ' 份，保留最新 ' + res.keep + ' 份，删除 ' + res.removed + ' 份（释放 ' + fmtSize(res.freed) + '）')
    return 0
  }
  if (opts.ids.length === 0) {
    console.error('没有指定会话。无 Python 时仅支持删除/收尾；--list/--check/--audit 需要 Python。')
    return 3
  }

  let sids
  try { sids = [...new Set(opts.ids.map(normSid))] } catch (error) { console.error(String(error.message)); return 3 }
  const current = (process.env.DSH_SESSION_ID ?? '').trim()
  if (current !== '' && !opts.force && sids.some((s) => s === normSid(current))) {
    console.error('拒绝删除当前正在运行的会话 ' + normSid(current) + '（确实要删请加 --force）')
    return 3
  }

  const t0 = Date.now()
  const { data } = loadWorkspace(home)
  const plans = []
  const missing = []
  for (const sid of sids) {
    const plan = locate(home, sid)
    plan.workspaces = membership(data, sid)
    plan.archived = hasSid(data?.global?.archivedSessionIds, sid)
    plan.pinned = hasSid(data?.global?.pinnedSessionIds, sid)
    if (plan.dirs.length === 0 && plan.caches.length === 0 && plan.workspaces.length === 0 && !plan.archived && !plan.pinned) missing.push(sid)
    else plans.push(plan)
  }
  const tLocate = Date.now() - t0

  if (plans.length === 0) {
    if (opts.json) console.log(JSON.stringify({ dry_run: !opts.yes, home, plans: [], missing }, null, 2))
    else for (const sid of missing) console.error('未找到: ' + sid)
    return 2
  }

  const out = {
    dry_run: !opts.yes,
    home,
    plans: plans.map((p) => ({ sid: p.sid, title: p.title, cwd: p.cwd, log_dirs: p.dirs, caches: p.caches, log_bytes: p.log_bytes, cache_bytes: p.cache_bytes, workspaces: p.workspaces, archived: p.archived, pinned: p.pinned })),
    missing,
  }

  if (!opts.yes) {
    if (opts.json) { console.log(JSON.stringify(out, null, 2)); return 0 }
    for (const plan of plans) {
      console.log(plan.sid + (plan.title ? '  ' + plan.title : ''))
      for (const d of plan.dirs) console.log('  log   : ' + d + '  (' + fmtSize(plan.log_bytes) + ')')
      for (const c of plan.caches) console.log('  cache : ' + c)
      for (const w of plan.workspaces) console.log('  ws    : ' + w.id + '（sessionIds ' + w.before + ' → ' + w.after + '）')
    }
    console.log('')
    console.log('[dry-run] 以上为将删除的内容；加 --yes 执行（不可撤销，workspace.json 会先备份）。')
    return 0
  }

  const t1 = Date.now()
  const { changed, globalChanged, backup } = unregister(home, plans.map((p) => p.sid), { backup: opts.backup })
  const tWs = Date.now() - t1

  const t2 = Date.now()
  const errors = []
  for (const plan of plans) {
    for (const dir of plan.dirs) { const err = await removePath(dir); if (err) errors.push('删除日志目录失败 ' + dir + ': ' + err.message) }
    for (const cache of plan.caches) { const err = await removePath(cache); if (err) errors.push('删除缓存失败 ' + cache + ': ' + err.message) }
    if (!opts.quiet && !opts.json && errors.length === 0) console.log('deleted ' + plan.sid + (plan.title ? '  ' + plan.title : ''))
  }
  const tDel = Date.now() - t2

  const t3 = Date.now()
  const { problems, attempts } = await verify(home, plans, opts.settle)
  const tVer = Date.now() - t3

  const prunedDirs = opts.keepEmpty ? [] : pruneEmptyProjects(home)
  const pruneRes = opts.pruneBackups === null ? null : pruneBackups(home, opts.pruneBackups)

  const freed = { log_bytes: plans.reduce((s, p) => s + p.log_bytes, 0), cache_bytes: plans.reduce((s, p) => s + p.cache_bytes, 0) }
  const timing = { locate_ms: tLocate, workspace_ms: tWs, delete_ms: tDel, verify_ms: tVer, total_ms: Date.now() - t0 }

  if (opts.json) {
    console.log(JSON.stringify({
      ...out, dry_run: false,
      workspace_changes: changed, global_changes: globalChanged,
      backup: backup ?? null, freed, problems, errors,
      verify_attempts: attempts,
      prune_empty: prunedDirs.length ? { removed_project_dirs: prunedDirs } : null,
      backups: pruneRes, timing,
    }, null, 2))
    return (errors.length || problems.length) ? 4 : 0
  }

  if (changed.length) console.log('workspace.json: ' + changed.length + ' 个 workspace 的 sessionIds 已更新（' + changed.map((c) => c.id + ' ' + c.before + '→' + c.after).join(', ') + '）；备份 ' + (backup ?? '无'))
  else if (globalChanged.length) console.log('workspace.json: 已从 ' + globalChanged.map((c) => c.key).join(', ') + ' 移除登记；备份 ' + (backup ?? '无'))
  else console.log('workspace.json: 无会话记账需要清理')
  console.log('释放: 日志 ' + fmtSize(freed.log_bytes) + ' + 缓存 ' + fmtSize(freed.cache_bytes))
  if (prunedDirs.length) console.log('收尾: 空项目目录 ' + prunedDirs.length + ' 个')
  for (const problem of problems) console.log('校验: ' + problem)
  for (const error of errors) console.log('错误: ' + error)
  if (opts.timing) console.log('timing: locate ' + timing.locate_ms + ' ms / workspace ' + timing.workspace_ms + ' ms / delete ' + timing.delete_ms + ' ms / verify ' + timing.verify_ms + ' ms (' + attempts + ' 次) / total ' + timing.total_ms + ' ms')
  return (errors.length || problems.length) ? 4 : 0
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  process.exit(await run(process.argv.slice(2)))
}
