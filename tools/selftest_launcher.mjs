#!/usr/bin/env node
/**
 * selftest_launcher.mjs —— purge.js 启动器的跨平台候选链自检。
 *
 * 在 Windows / macOS / Linux 上跑都会检查「当前系统该走哪条候选链」：
 *   - 显式 --python 永远排第一
 *   - PATH 顺序按系统不同：POSIX 先 python3，Windows 先 python 且额外有 py -3
 *   - DSH 自带解释器候选覆盖两种布局（python.exe / bin/python3 / bin/python）
 *   - 找不到 Python 时的安装建议随系统变化
 *
 * 用法：node tools/selftest_launcher.mjs   退出码 0 全绿 / 1 有失败
 */
import { existsSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { ok, report } from './_assert.mjs'

const mod = await import('../skills/dsh-session-purge/scripts/purge.js')
const IS_WIN = process.platform === 'win32'
const PLATFORM = process.platform
const NL = String.fromCharCode(10)

// 1. 显式 --python 排第一
const explicit = mod.candidates('/usr/bin/python3')
ok('显式 --python 排第一',
  explicit[0]?.label === '--python' && explicit[0]?.exe === '/usr/bin/python3',
  JSON.stringify(explicit.slice(0, 2)))

// 2. PATH 顺序按系统
const pathLabels = explicit.filter((c) => c.label.startsWith('PATH ')).map((c) => c.label)
const wantPath = IS_WIN ? ['PATH python', 'PATH python3'] : ['PATH python3', 'PATH python']
ok(PLATFORM + ' PATH 顺序 ' + wantPath.join(' > '),
  JSON.stringify(pathLabels) === JSON.stringify(wantPath), JSON.stringify(pathLabels))

// 3. py -3 只在 Windows 出现
const hasPy = explicit.some((c) => c.label === 'py -3')
ok(PLATFORM + ' py -3 ' + (IS_WIN ? '存在' : '不存在'), hasPy === IS_WIN, String(hasPy))

// 4. 自带解释器候选覆盖两种布局
const bundled = mod.bundledPythons()
ok('自带解释器候选都是绝对路径', bundled.every((p) => isAbsolute(p)), JSON.stringify(bundled))
ok('自带解释器候选存在即有效', bundled.every((p) => existsSync(p)), JSON.stringify(bundled))

// 5. 安装建议随系统变化且非空
const hints = mod.installHints()
ok('安装建议非空',
  Array.isArray(hints) && hints.length > 0 && hints.every((h) => typeof h === 'string' && h.trim() !== ''),
  JSON.stringify(hints))
const hintText = hints.join(NL)
const expectHint = IS_WIN ? 'winget' : PLATFORM === 'darwin' ? 'brew' : 'apt'
ok(PLATFORM + ' 安装建议含 ' + expectHint, hintText.includes(expectHint), hintText)

// 6. works() 只认真 Python：拿 node 自己探针必须失败
ok('works() 拒绝非 Python', mod.works(process.execPath) === false, process.execPath)

process.exit(report('启动器'))
