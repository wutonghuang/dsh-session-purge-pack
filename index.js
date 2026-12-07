/**
 * Host entry for `@local/dsh-session-purge-pack`.
 *
 * `cordis.patch.yml` mounts this file as `./index.js`; the loader anchors an
 * inserted relative name beside the patch that names it, so this module is
 * imported from the pack itself. Every path it needs is derived from
 * `import.meta.url`, which means the patch file carries no machine-specific
 * path: move the pack, re-clone it, or install it as a different link target
 * and both halves below still resolve.
 *
 * One row mounts three Host plugins:
 *   1. the first-party filesystem skill provider on this pack's `skills/` root
 *      (so frontmatter parsing, invocation defaults, watching and `resourceBase`
 *      behave exactly like the bundled provider);
 *   2. the vendored restart endpoint (`host/desktop-restart.js`) that owns
 *      `/desktop-restart/*` — the client half in `client.js` posts to it;
 *   3. the session-delete endpoint (`host/session-purge-route.js`) that owns
 *      `POST /session-purge/delete` and runs the pack's own purge chain.
 *
 * Nesting them with `ctx.plugin` keeps the patch file at one row: the bundle
 * still has a single identity, one place to read the composition, and no second
 * entry that could be disabled independently by accident. `webServer` is
 * injected by the restart module itself, so it is only instantiated on a Host
 * that actually serves HTTP.
 */
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as skillFilesystem from '@deepseek-ai/dsh-skill-filesystem'
import * as desktopRestart from './host/desktop-restart.js'
import * as sessionPurgeRoute from './host/session-purge-route.js'

/** Plugin name reported by the loader for this bundle row. */
export const name = 'dsh-session-purge-pack'

/** Absolute directory of this pack, without a trailing separator. */
export const packDir = fileURLToPath(new URL('.', import.meta.url)).replace(/[\\/]+$/, '')

/** Absolute directory of this pack's skill root. */
export const skillsDir = join(packDir, 'skills')

/**
 * Mount the skill provider and the restart endpoint on this bundle's context.
 * @param ctx - the loader context of this bundle row.
 */
export function apply(ctx) {
  // ① 技能根：本包的 skills/ 交给官方 provider，行为与内置一致。
  ctx.plugin({ ...skillFilesystem }, {
    providerName: 'purgepack',
    includeDefaultRoots: false,
    customSkillDirs: [skillsDir],
    watch: true,
  })
  // ② Host 重启路由：/desktop-restart/{status,restart,diagnose}。
  ctx.plugin({ ...desktopRestart })
  // ③ Host 会话删除路由：POST /session-purge/delete。
  ctx.plugin({ ...sessionPurgeRoute })
}
