#!/usr/bin/env node
/**
 * selftest_node_fallback.mjs —— 无 Python 时的内置 Node 删除器自检。
 *
 * 用空 PATH + 合成 DSH_HOME（没有 dsh-runtimes）模拟“机器上没有 Python、也没有
 * DSH 自带解释器”，验证：
 *   - 删除仍能完成（日志 + 缓存 + workspace 登记 + 备份）；
 *   - dry-run 不落盘；
 *   - --prune-empty 能清空目录/空分组/悬挂 id；
 *   - 只读命令（--check/--list/--audit）在无 Python 时明确提示需要 Python（退出 4）。
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { ok, report } from './_assert.mjs'

const PACK = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')
const LAUNCHER = join(PACK, 'skills', 'dsh-session-purge', 'scripts', 'purge.js')
const LOG_NAME = 'session.v4.jsonl.zstd'
const SID = 'session-0f0f0f0f-1111-4222-8333-444455556666'
const HOME = mkdtempSync(join(tmpdir(), 'purge-nopy-'))

const cacheDir = join(HOME, 'storages', 'session_projcache', 'sessions')
const sessionDir = join(HOME, 'sessions', '--D-fixture--', SID)
const emptyProj = join(HOME, 'sessions', '--D-empty--')

function buildFixture() {
  rmSync(HOME, { recursive: true, force: true })
  mkdirSync(sessionDir, { recursive: true })
  writeFileSync(join(sessionDir, LOG_NAME), Buffer.alloc(2048, 0x5a))
  mkdirSync(cacheDir, { recursive: true })
  writeFileSync(join(cacheDir, SID + '.json'), JSON.stringify({ version: 7, record: {
    identity: { cwd: 'D:/nopy' },
    rows: { title: { ver: 1, seq: 1, val: '无 Python 夹具' } },
  } }))
  mkdirSync(emptyProj, { recursive: true })
  writeFileSync(join(HOME, 'storages', 'workspace.json'), JSON.stringify({
    unit: { name: 'workspace', version: 2 },
    global: {
      defaultWorkspaceId: 'wdef',
      workspaceIds: ['wdef', 'w1', 'w2', 'w-dangling'],
      archivedSessionIds: [SID], pinnedSessionIds: [],
    },
    tables: { workspaces: {
      wdef: { path: 'D:/def', title: 'default-workspace', sessionIds: [] },
      w1: { path: 'D:/nopy', title: '夹具', sessionIds: [SID] },
      w2: { path: 'D:/nopy', title: '空分组', sessionIds: [] },
    } },
  }, null, 2))
}

function run(args) {
  const env = { ...process.env, DSH_HOME: HOME, USERPROFILE: HOME, HOME, PATH: '' }
  delete env.PURGE_PYTHON
  delete env.DSH_SESSION_ID
  const result = spawnSync(process.execPath, [LAUNCHER, ...args], {
    env, encoding: 'utf8', timeout: 120000, windowsHide: true,
  })
  const pick = (text) => {
    const trimmed = (text || '').trim()
    if (trimmed === '') return undefined
    try { return JSON.parse(trimmed) } catch { /* continue */ }
    const start = trimmed.indexOf('{')
    const end = trimmed.lastIndexOf('}')
    if (start < 0 || end <= start) return undefined
    try { return JSON.parse(trimmed.slice(start, end + 1)) } catch { return undefined }
  }
  return { code: result.status, stdout: result.stdout || '', stderr: result.stderr || '', json: pick(result.stdout) }
}

buildFixture()

// 1. 只读命令：仍明确要求 Python
const check = run(['--check'])
ok('无 Python 的 --check 退出 4', check.code === 4, 'code=' + check.code + ' err=' + check.stderr.slice(0, 200))
ok('无 Python 的 --check 提示需要 Python', /Python/.test(check.stderr) && /--check|--list|--audit/.test(check.stderr), check.stderr.slice(0, 300))

// 2. dry-run 不落盘
const dry = run([SID, '--json'])
ok('dry-run exit=0', dry.code === 0, 'code=' + dry.code + ' err=' + dry.stderr.slice(0, 300))
ok('dry-run 标记 dry_run=true', dry.json?.dry_run === true)
ok('dry-run 仍在', existsSync(sessionDir) && existsSync(join(cacheDir, SID + '.json')))

// 3. 无 Python 也能真删
const real = run([SID, '--yes', '--json'])
ok('无 Python 真删 exit=0', real.code === 0, 'code=' + real.code + ' err=' + real.stderr.slice(0, 400))
ok('无 Python 真删返回 freed.log_bytes=2048', real.json?.freed?.log_bytes === 2048, JSON.stringify(real.json?.freed))
ok('日志目录已删', !existsSync(sessionDir))
ok('缓存已删', !existsSync(join(cacheDir, SID + '.json')))
ok('workspace 登记已清', (() => {
  const ws = JSON.parse(readFileSync(join(HOME, 'storages', 'workspace.json'), 'utf8'))
  return !ws.tables.workspaces.w1.sessionIds.includes(SID) && !ws.global.archivedSessionIds.includes(SID)
})())
ok('生成了 workspace.json 备份', (() => {
  try { return readdirSync(join(HOME, 'purge-backups')).some((n) => n.endsWith('-workspace.json')) } catch { return false }
})())

// 4. 收尾清理
const prune = run(['--prune-empty', '--yes', '--json'])
ok('无 Python prune-empty exit=0', prune.code === 0, 'code=' + prune.code + ' err=' + prune.stderr.slice(0, 300))
ok('prune-empty 删掉空项目目录', !existsSync(emptyProj))
ok('prune-empty 删掉空分组', !('w2' in JSON.parse(readFileSync(join(HOME, 'storages', 'workspace.json'), 'utf8')).tables.workspaces))

rmSync(HOME, { recursive: true, force: true })
process.exit(report('无 Python 回退'))
