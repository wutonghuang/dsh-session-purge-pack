#!/usr/bin/env node
/**
 * purge.js - 找得到 Python 就跑 purge_session.py，找不到就明确地告诉你下一步怎么做。
 *
 * 为什么要有这个启动器：脚本本身零依赖，但"零依赖"不等于"零解释器"——目标机器上
 * 可能没有 system Python。DSH 桌面端自带一份 Python（dsh-runtimes 里的 primaries），
 * 所以这里按顺序试（Windows / macOS / Linux 同一套逻辑）：
 *
 *   1. `--python <exe>` 显式指定
 *   2. 环境变量 `PURGE_PYTHON`
 *   3. PATH 上的 python / python3（Windows 额外试 py -3）
 *   4. DSH 自带解释器：
 *        Windows  <DSH_HOME>/dsh-runtimes/<runtime>/dependencies/python/python.exe
 *        macOS/Linux 同目录下 python/bin/python3（或 bin/python）
 *
 * 候选必须能跑 `import sys` 且版本 >= 3.8；都不行就打印各平台可执行的补救命令，
 * 退出码 4（与 purge_session.py 的"运行错误"对齐）。
 *
 * 用法：
 *   node scripts/purge.js <session-id> --yes --timing
 *   node scripts/purge.js --list --details
 *   node scripts/purge.js --python /usr/bin/python3 --check
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const SCRIPT = join(HERE, 'purge_session.py')
const PLATFORM = process.platform
const IS_WIN = PLATFORM === 'win32'

/** Probe one candidate; true only when it runs Python >= 3.8. */
export function works(exe, prefix = []) {
  const probe = spawnSync(exe, [...prefix, '-c',
    'import sys; sys.exit(0 if sys.version_info >= (3, 8) else 1)'],
    { stdio: 'ignore', timeout: 8000, windowsHide: true })
  return probe.status === 0
}

/** DSH ships a primary runtime under $DSH_HOME; its python is the reliable fallback. */
export function bundledPythons() {
  const homes = [process.env.DSH_HOME, join(process.env.USERPROFILE || homedir(), '.dsh'), join(homedir(), '.dsh')]
  const relPaths = [
    ['python.exe'],                       // Windows
    ['bin', 'python3'],                   // macOS / Linux
    ['bin', 'python'],
  ]
  const found = []
  for (const home of [...new Set(homes)].filter(Boolean)) {
    const runs = join(home, 'dsh-runtimes')
    if (!existsSync(runs)) continue
    let entries = []
    try { entries = readdirSync(runs) } catch { continue }
    for (const name of entries) {
      for (const rel of relPaths) found.push(join(runs, name, 'dependencies', 'python', ...rel))
    }
  }
  return found.filter(existsSync)
}

export function candidates(explicit) {
  const list = []
  if (explicit) list.push({ label: '--python', exe: explicit, prefix: [] })
  if (process.env.PURGE_PYTHON) list.push({ label: 'PURGE_PYTHON', exe: process.env.PURGE_PYTHON, prefix: [] })
  const pathOrder = IS_WIN ? ['python', 'python3'] : ['python3', 'python']
  for (const exe of pathOrder) list.push({ label: 'PATH ' + exe, exe, prefix: [] })
  if (IS_WIN) list.push({ label: 'py -3', exe: 'py', prefix: ['-3'] })
  for (const exe of bundledPythons()) list.push({ label: 'DSH bundled', exe, prefix: [] })
  return list
}

/** Per-platform install hints, so the message is actionable on all three systems. */
export function installHints() {
  if (IS_WIN) {
    return [
      'winget install Python.Python.3.12',
      '或到 https://www.python.org/downloads/ 安装 3.8+，重开终端再试',
    ]
  }
  if (PLATFORM === 'darwin') {
    return [
      'brew install python3（或 xcode-select --install 自带的 python3）',
      '或到 https://www.python.org/downloads/ 安装 3.8+，重开终端再试',
    ]
  }
  return [
    'Debian/Ubuntu: sudo apt install python3',
    'Fedora/RHEL:   sudo dnf install python3',
    'Arch:          sudo pacman -S python',
  ]
}

export async function main(argv) {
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
    const result = spawnSync(candidate.exe, [...candidate.prefix, '-B', SCRIPT, ...forward], {
      stdio: 'inherit',
      windowsHide: true,          // Windows: 不要在 GUI 进程里弹一个控制台窗口
    })
    if (result.error) {
      console.error('启动失败：' + result.error.message)
      return 4
    }
    return result.status ?? 4
  }

  const bundledHint = IS_WIN
    ? '<DSH_HOME>/dsh-runtimes/<runtime>/dependencies/python/python.exe'
    : '<DSH_HOME>/dsh-runtimes/<runtime>/dependencies/python/bin/python3'
  const pythonOnly = forward.some((a) => ['--list', '--check', '--audit', '--orphans', '--details'].includes(a))
  if (!pythonOnly) {
    console.error('没有可用的 Python 3.8+（当前系统：' + PLATFORM + '），改用内置 Node 删除器（删除/收尾可用；--list/--check/--audit 仍需 Python）。')
    const fallback = await import('./purge_node.mjs')
    return await fallback.run(forward)
  }

  console.error('该命令（--list / --check / --audit）需要 Python 3.8+；无 Python 时只有删除与 --prune-empty 可用。')
  console.error('没有可用的 Python 3.8+（当前系统：' + PLATFORM + '）。已尝试：')
  for (const line of tried) console.error('  - ' + line)
  console.error('')
  console.error('两个办法（任选其一）：')
  console.error('  1) 用桌面端自带的 Python 跑：node scripts/purge.js --python "' + bundledHint + '" <参数>')
  console.error('  2) 或在当前系统装 Python 3.8+：')
  for (const line of installHints()) console.error('     ' + line)
  return 4
}

const invokedDirectly = process.argv[1] !== undefined
  && import.meta.url === pathToFileURL(process.argv[1]).href

if (invokedDirectly) process.exit(await main(process.argv.slice(2)))
