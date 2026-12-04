#!/usr/bin/env node
/**
 * check-patch.mjs —— 守住「cordis.patch.yml 里不能出现绝对路径」
 *
 * 为什么要有这条门禁：patch 里只要写死本机路径，换目录 / 换机器 / 换个 profile
 * 链接目标就会静默失效——技能列表直接少一批，而且宿主不报错，很难发现。
 * 本包的做法是 patch 里只插入相对行 `name: './index.js'`，由 index.js 用
 * import.meta.url 自己算出包目录。
 *
 * 检查三件事：
 *   1 patch 里没有盘符 / UNC / file:// URL / POSIX 绝对路径
 *   2 每个插入的 name 都是相对说明符（./ 或 ../）
 *   3 相对 name 指向的文件真的存在
 *
 * 用法：node tools/check-patch.mjs        （0 = 通过，1 = 违规，2 = 读不到 patch）
 */

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PACK = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PATCH = join(PACK, 'cordis.patch.yml');

if (!existsSync(PATCH)) {
  console.error(`✗ 找不到 ${PATCH}`);
  process.exit(2);
}

/** 绝对路径的四种写法。POSIX 那条排除 `./`、`../` 与 `//`。 */
const ABSOLUTE_PATTERNS = [
  { label: 'Windows 盘符', re: /(^|[^A-Za-z0-9_])[A-Za-z]:[\\/]/ },
  { label: 'UNC 路径', re: /\\\\[^\\\s]+\\/ },
  { label: 'file:// URL', re: /file:\/\//i },
  { label: 'POSIX 绝对路径', re: /(^|[\s'"([{-])\/(?!\/)/ },
];

const lines = readFileSync(PATCH, 'utf8').split(/\r?\n/);
const violations = [];
const names = [];

lines.forEach((raw, index) => {
  const lineNo = index + 1;
  const trimmed = raw.trim();
  if (trimmed === '' || trimmed.startsWith('#')) return;

  for (const { label, re } of ABSOLUTE_PATTERNS) {
    if (re.test(raw)) violations.push(`${lineNo}: ${label} → ${trimmed}`);
  }

  const match = /^(?:-\s+)?name:\s*(['"]?)(.+?)\1$/.exec(trimmed);
  if (!match) return;
  const name = match[2].trim();
  names.push({ lineNo, name });
  if (!name.startsWith('./') && !name.startsWith('../')) {
    violations.push(`${lineNo}: name 不是相对说明符 → ${name}`);
    return;
  }
  const target = resolve(PACK, name);
  if (!existsSync(target)) violations.push(`${lineNo}: name 指向的文件不存在 → ${name}`);
});

if (names.length === 0) violations.push('patch 里没有任何 `name:` 行，安装后不会挂载任何插件');

if (violations.length) {
  console.error(`✗ cordis.patch.yml 违规 ${violations.length} 处：`);
  for (const violation of violations) console.error(`  - ${violation}`);
  console.error('\n修法：patch 只写相对行（如 `name: \'./index.js\'`），把路径推导放进 index.js。');
  process.exit(1);
}

const listed = names.map(({ name }) => name).join(', ');
console.log(`✓ cordis.patch.yml 无绝对路径，${names.length} 行相对挂载：${listed}`);
