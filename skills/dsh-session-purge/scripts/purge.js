#!/usr/bin/env node
/**
 * purge.js - 找得到 Python 就跑 purge_session.py，找不到就明确地告诉你下一步怎么做。
 *
 * 为什么要有这个启动器：脚本本身零依赖，但"零依赖"不等于"零解释器"——目标机器上
 * 可能没有 system Python。DSH 桌面端自带一份 Python（dsh-runtimes 里的 primaries），
 * 所以这里按顺序试：
 *
 *   1. `--python <exe>` 显式指定
 *   2. 环境变量 `PURGE_PYTHON`
 *   3. PATH 上的 python / python3 / py -3
 *   4. DSH 自带解释器：`$DSH_HOME/dsh-runtimes/&#42;/dependencies/python/python.exe`
 *
 * 候选必须能跑 `import sys` 且版本 >= 3.8；都不行就打印两条可执行的补救命令，
 * 退出码 4（与 purge_session.py 的"运行错误"对齐）。
 *
 * 用法：
 *   node scripts/purge.js <session-id> --yes --timing
 *   node scripts/purge.js --list --details
 *   node scripts/purge.js --python "C:\...\python.exe" --check
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const SCRIPT = join(HERE, 'purge_session.py')
const MIN_VERSION = '3.8'

/** Probe one candidate; true only when it runs Python >= 3.8. */
function works(exe, prefix = []) {
  const probe = spawnSync(exe, [...prefix, '-c',
    'import sys; sys.exit(0 if sys.version_info >= (3, 8) else 1)'],
    { stdio: 'ignore', timeout: 8000, windowsHide: true })
  return probe.status === 0
}

/** DSH ships a primary runtime under $DSH_HOME; its python.exe is the reliable fallback. */
function bundledPythons() {
  const homes = [process.env.DSH_HOME, join(process.env.USERPROFILE || homedir(), '.dsh'), join(homedir(), '.dsh')]
  const found = []
  for (const home of [...new Set(homes)].filter(Boolean)) {
    const runs = join(home, 'dsh-runtimes')
    if (!existsSync(runs)) continue
    let entries = []
    try { entries = readdirSync(runs) } catch { continue }
    for (const name of entries) {
      found.push(join(runs, name, 'dependencies', 'python', 'python.exe'))
      found.push(join(runs, name, 'dependencies', 'python', 'bin', 'python3'))
    }
  }
  return found.filter(existsSync)
}

function candidates(explicit) {
  const list = []
  if (explicit) list.push({ label: '--python', exe: explicit, prefix: [] })
  if (process.env.PURGE_PYTHON) list.push({ label: 'PURGE_PYTHON', exe: process.env.PURGE_PYTHON, prefix: [] })
  list.push({ label: 'PATH python', exe: 'python', prefix: [] })
  list.push({ label: 'PATH python3', exe: 'python3', prefix: [] })
  list.push({ label: 'py -3', exe: 'py', prefix: ['-3'] })
  for (const exe of bundledPythons()) list.push({ label: 'DSH bundled', exe, prefix: [] })
  return list
}

function main(argv) {
  let explicit
  const forward = []
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--python') { explicit = argv[i + 1]; i += 1; continue }
    if (argv[i].startsWith('--python=')) { explicit = argv[i].slice('--python='.length); continue }
    forward.push(argv[i])
  }

  if (!existsSync(SCRIPT)) {
    console.error('找不到 purge_session.py：' + SCRIPT)
    return 4
  }

  const tried = []
  for (const candidate of candidates(explicit)) {
    tried.push(candidate.label + ' → ' + candidate.exe)
    if (!works(candidate.exe, candidate.prefix)) continue
    const result = spawnSync(candidate.exe, [...candidate.prefix, '-B', SCRIPT, ...forward], { stdio: 'inherit' })
    if (result.error) {
      console.error('启动失败：' + result.error.message)
      return 4
    }
    return result.status ?? 4
  }

  console.error('没有可用的 Python 3.8+。已尝试：')
  for (const line of tried) console.error('  - ' + line)
  console.error('')
  console.error('两个办法（任选其一）：')
  console.error('  1) 用桌面端自带的 Python 跑：node scripts/purge.js --python "<DSH_HOME>/dsh-runtimes/**/dependencies/python/python.exe" <参数>')
  console.error('  2) 或在能跑 Python 的机器上装 3.8+（Windows：winget install Python.Python.3.12），重新打开终端再试')
  return 4
}

process.exit(main(process.argv.slice(2)))
