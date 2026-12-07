/**
 * _assert.mjs —— 两个 Node 自检脚本共用的一行式断言与汇总。
 */
export const results = []

export function ok(name, cond, detail = '') {
  results.push({ name, pass: Boolean(cond), detail: cond ? '' : detail })
}

export function failed() {
  return results.filter((r) => !r.pass)
}

export function report(label) {
  for (const r of results) {
    console.log((r.pass ? '  PASS  ' : '  FAIL  ') + r.name + (r.detail ? '   <- ' + r.detail : ''))
  }
  const bad = failed()
  console.log('')
  console.log(label + ': ' + (results.length - bad.length) + '/' + results.length + ' 通过')
  return bad.length === 0 ? 0 : 1
}
