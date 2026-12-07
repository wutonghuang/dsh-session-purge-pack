/**
 * Client half of dsh-session-purge-pack.
 *
 * Two icon buttons at the bottom of the sidebar, immediately to the right of the
 * existing footer entries: 刷新界面 (reload the page) and 重启应用 (restart the app).
 * Each carries a CSS-only tooltip that names the action on hover/focus, so the pair
 * stays one compact row instead of a text button or a menu.
 *
 * 刷新界面 -> location.reload(); client plugins reload, the Host keeps running.
 * 重启应用 -> POST /desktop-restart/restart (Host half in host/desktop-restart.js).
 *   First click arms a confirm state for 6 seconds; a second click restarts. When the
 *   Host says this is not the desktop app, or cannot be reached, the button falls back
 *   to a plain reload and the tooltip says so.
 *
 * Only React is required, like the standalone plugin this replaces; no dependency on the
 * shell's primitives package, so this file keeps working if that package moves.
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-session-purge-pack',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const NS = '@local/dsh-session-purge-pack'
    const ARM_TIMEOUT_MS = 6000
    const WATCHDOG_MS = 20000

    const zh = {
      refresh: '刷新界面',
      refreshHint: '只重载页面与客户端插件；Host 的会话清单不重读（清残留条目请用重启应用）',
      reloading: '刷新中…',
      restart: '重启应用',
      restartHint: '重启 DeepSeek Harness（应用与 Host）',
      confirm: '确认重启？',
      confirmBusy: '确认重启？有任务在跑',
      restarting: '重启中…',
      failed: '重启失败',
      notDesktop: '当前不是桌面端，改为刷新界面',
      unreachable: '联系不到 Host，改为刷新界面',
      installing: '安装插件中，稍后再试',
      menuDelete: '删除会话…',
      dialogTitle: '彻底删除会话？',
      dialogWarning: '日志与投影缓存会被永久删除、无法恢复；只有工作区分组记录（workspace.json）会先备份。',
      dialogConfirm: '彻底删除',
      cancel: '取消',
      deleting: '删除中…',
      deleted: '已删除会话（侧栏残留条目请用「重启应用」清理）',
      restartToClear: '重启应用清理侧栏',
      deleteFailed: '删除失败',
      deleteUnavailable: 'Host 未提供删除接口（重启应用后可挂载）',
      unsupported: '当前系统不支持一键重启，请手动重启应用',
      stillAlive: '应用没有重启，请手动重启',
    }
    const en = {
      refresh: 'Reload UI',
      refreshHint: 'Reloads the page and client plugins only; the Host keeps its session list (restart to drop stale rows)',
      reloading: 'Reloading…',
      restart: 'Restart app',
      restartHint: 'Restart DeepSeek Harness (app and Host)',
      confirm: 'Restart now?',
      confirmBusy: 'Restart now? Tasks are running',
      restarting: 'Restarting…',
      failed: 'Restart failed',
      notDesktop: 'Not the desktop app — reloading the page instead',
      unreachable: 'The Host did not answer — reloading the page instead',
      installing: 'Installing plugins — try again shortly',
      menuDelete: 'Delete session…',
      dialogTitle: 'Delete this session permanently?',
      dialogWarning: 'Its log and projection cache are gone for good; only the workspace grouping record (workspace.json) is backed up first.',
      dialogConfirm: 'Delete permanently',
      cancel: 'Cancel',
      deleting: 'Deleting…',
      deleted: 'Session deleted (use Restart app to drop the stale sidebar row)',
      restartToClear: 'Restart app to clear sidebar',
      deleteFailed: 'Delete failed',
      deleteUnavailable: 'The Host has no delete endpoint (restart the app to mount it)',
      unsupported: 'One-click restart is not supported on this system — restart the app manually',
      stillAlive: 'The app did not restart — restart it manually',
    }

    // 纯 CSS 悬浮提示：包裹层带着 data-label，::after 直接显示它，不引入 Tooltip 依赖。
    const CSS = [
      '.dsp-root{display:inline-flex;align-items:center;gap:2px;min-width:0}',
      '.dsp-tip{position:relative;display:inline-flex}',
      '.dsp-tip::after{content:attr(data-label);position:absolute;bottom:calc(100% + 8px);left:50%;',
      '  transform:translateX(-50%);padding:3px 8px;border-radius:6px;white-space:nowrap;',
      '  background:rgba(24,24,26,.94);color:#fff;font-size:11px;line-height:1.5;',
      '  border:1px solid rgba(255,255,255,.16);box-shadow:0 6px 18px rgba(0,0,0,.28);',
      '  opacity:0;pointer-events:none;transition:opacity .08s ease;z-index:2147483000}',
      '.dsp-tip:hover::after,.dsp-tip:focus-within::after{opacity:1}',
      '.dsp-btn{display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box;',
      '  width:26px;height:26px;padding:0;border:0;border-radius:var(--dsw-radius-md,8px);',
      '  background:transparent;color:var(--dsw-alias-label-secondary,inherit);cursor:pointer}',
      '.dsp-btn:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.14));',
      '  color:var(--dsw-alias-label-primary,inherit)}',
      '.dsp-btn:focus-visible{outline:2px solid var(--dsw-focus-ring-color,currentColor);outline-offset:2px}',
      '.dsp-btn[disabled]{cursor:progress;opacity:.6}',
      '.dsp-btn[data-phase="confirm"]{color:var(--dsw-alias-state-error-primary,#d1453b)}',
      '.dsp-btn[data-phase="failed"]{color:var(--dsw-alias-state-error-primary,#d1453b)}',
      '.dsp-icon{display:block}',
      '.dsp-btn[data-phase="restarting"] .dsp-icon{animation:dsp-spin 1s linear infinite}',
      '@keyframes dsp-spin{from{transform:rotate(0)}to{transform:rotate(360deg)}}',
      '.dsp-overlay{position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;',
      '  justify-content:center;background:var(--dsw-alias-bg-mask-1,rgba(0,0,0,.38));padding:24px}',
      '.dsp-dialog{box-sizing:border-box;width:min(440px,100%);padding:20px 20px 16px;border-radius:12px;font-family:inherit;',
      '  background:var(--dsw-alias-bg-overlay,#f7f8fa);color:var(--dsw-alias-label-primary,#0f1115);',
      '  border:1px solid var(--dsw-alias-border-l4,rgba(0,0,0,.12));',
      '  box-shadow:var(--dsw-elevation-prominent,0 18px 48px rgba(0,0,0,.28))}',
      '.dsp-dialog-title{font-size:15px;font-weight:600;line-height:1.5;margin-bottom:10px}',
      '.dsp-dialog-session{font-size:13.5px;font-weight:500;line-height:1.6;word-break:break-word}',
      '.dsp-dialog-id{margin-top:3px;font-size:11.5px;line-height:1.6;color:var(--dsw-alias-label-tertiary,#81858c);word-break:break-all}',
      '.dsp-dialog-warning{margin-top:12px;font-size:12.5px;line-height:1.7;color:var(--dsw-alias-state-error-primary,#d1453b)}',
      '.dsp-dialog-error{margin-top:10px;font-size:12.5px;line-height:1.6;color:var(--dsw-alias-state-error-primary,#d1453b)}',
      '.dsp-dialog-actions{display:flex;justify-content:flex-end;gap:8px;margin-top:16px}',
      '.dsp-dialog-btn{box-sizing:border-box;min-width:72px;height:30px;padding:0 12px;border-radius:8px;',
      '  border:1px solid rgba(127,127,127,.36);background:transparent;color:inherit;font-size:12px;cursor:pointer}',
      '.dsp-dialog-btn:hover:not([disabled]){background:rgba(127,127,127,.16)}',
      '.dsp-dialog-btn[disabled]{cursor:progress;opacity:.6}',
      '.dsp-dialog-danger{border-color:transparent;background:var(--dsw-alias-state-error-primary,#e5534b);color:#fff}',
      '.dsp-dialog-danger:hover:not([disabled]){background:var(--dsw-alias-state-error-primary,#e5534b);filter:brightness(1.08)}',
    ].join('\n')

    function RefreshIcon() {
      return h('svg', { className: 'dsp-icon', viewBox: '0 0 16 16', width: 15, height: 15, 'aria-hidden': true,
        fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round' },
        h('path', { d: 'M2.6 8a5.4 5.4 0 0 1 9.2-3.8' }),
        h('path', { d: 'M12.1 1.9v2.9H9.2' }),
        h('path', { d: 'M13.4 8a5.4 5.4 0 0 1-9.2 3.8' }),
        h('path', { d: 'M3.9 14.1v-2.9h2.9' }))
    }

    function TrashIcon() {
      return h('svg', { className: 'dsp-icon', viewBox: '0 0 16 16', width: 15, height: 15, 'aria-hidden': true,
        fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round' },
        h('path', { d: 'M2.8 4.3h10.4' }),
        h('path', { d: 'M6.3 4.3V3.1h3.4v1.2' }),
        h('path', { d: 'M4.1 4.3l.6 9.1h6.6l.6-9.1' }),
        h('path', { d: 'M6.7 6.6v4.6M9.3 6.6v4.6' }))
    }

    function RestartIcon() {
      return h('svg', { className: 'dsp-icon', viewBox: '0 0 16 16', width: 15, height: 15, 'aria-hidden': true,
        fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round' },
        h('path', { d: 'M13.2 8a5.2 5.2 0 1 1-1.8-3.95' }),
        h('path', { d: 'M13.2 2.4v3.2h-3.2' }))
    }

    async function readStatus() {
      try {
        const response = await fetch('/desktop-restart/status', {
          method: 'GET', headers: { accept: 'application/json' }, credentials: 'same-origin',
          cache: 'no-store', signal: AbortSignal.timeout(6000),
        })
        if (!response.ok) return undefined
        return await response.json()
      } catch {
        return undefined
      }
    }

    async function requestRestart() {
      try {
        const response = await fetch('/desktop-restart/restart', {
          method: 'POST',
          headers: { accept: 'application/json', 'x-dsh-desktop-restart': '1' },
          credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(15000),
        })
        let body
        try { body = await response.json() } catch { body = undefined }
        return { status: response.status, body }
      } catch {
        return undefined
      }
    }

    /** Archived session ids (only those get the delete action). */
    function archivedSessionIds(ctx) {
      try {
        const snapshot = ctx.workspaces?.list?.getSnapshot?.()
        return Array.isArray(snapshot?.archivedSessionIds) ? snapshot.archivedSessionIds : []
      } catch {
        return []
      }
    }

    /** Session id currently shown in the main view, so its own menu never offers deletion. */
    function currentSessionId(ctx) {
      try {
        const snapshot = ctx.sessions?.list?.getSnapshot?.()
        if (!snapshot) return ''
        if (typeof snapshot.activeSessionId === 'string') return snapshot.activeSessionId
        for (const [id, row] of Object.entries(snapshot.byId || {})) {
          if (((row?.retainedBy?.mainView) ?? 0) > 0) return id
        }
      } catch {
        // The sessions service is optional for this menu item.
      }
      return ''
    }

    function formatBytes(n) {
      if (typeof n !== 'number' || !(n > 0)) return '-'
      const units = ['B', 'KB', 'MB', 'GB']
      let value = n
      let index = 0
      while (value >= 1024 && index < units.length - 1) { value /= 1024; index += 1 }
      return (index === 0 ? String(value) : value.toFixed(1)) + ' ' + units[index]
    }

    /** Open/close state shared by the context menu and the confirm overlay. */
    function createDialogStore() {
      let target = null
      const listeners = new Set()
      const emit = () => { for (const listener of listeners) listener() }
      return {
        open(value) { target = value; emit() },
        close() { target = null; emit() },
        get() { return target },
        subscribe(listener) {
          listeners.add(listener)
          return () => { listeners.delete(listener) }
        },
      }
    }

    /**
     * Ask the Host to purge one session. Resolves { ok, freed? , message? }; the caller
     * owns the toast so the dialog can show an inline error instead of closing.
     */
    async function requestPurge(t, target) {
      try {
        const response = await fetch('/session-purge/delete', {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          credentials: 'same-origin',
          cache: 'no-store',
          signal: AbortSignal.timeout(130000),
          body: JSON.stringify({ sessionId: target.sessionId }),
        })
        let body
        try { body = await response.json() } catch { body = undefined }
        if (!response.ok || body?.ok !== true) {
          const detail = typeof body?.message === 'string' && body.message !== ''
            ? body.message : t('deleteFailed')
          return { ok: false, message: detail }
        }
        return { ok: true, freed: body.freed }
      } catch {
        return { ok: false, message: t('deleteUnavailable') }
      }
    }

    /** Second-step confirmation: the menu item only opens this dialog. */
    function PurgeDeleteDialog(props) {
      const { t, store, ctx } = props
      const target = React.useSyncExternalStore(store.subscribe, store.get, store.get)
      const [busy, setBusy] = React.useState(false)
      const [error, setError] = React.useState('')

      React.useEffect(() => {
        setBusy(false)
        setError('')
      }, [target])

      if (target === null) return null
      const title = typeof target.displayTitle === 'string' && target.displayTitle.trim() !== ''
        ? target.displayTitle.trim() : target.sessionId

      const confirm = async () => {
        if (busy) return
        setBusy(true)
        setError('')
        const result = await requestPurge(t, target)
        setBusy(false)
        if (!result.ok) {
          setError(result.message)
          return
        }
        store.close()
        const freed = result.freed
        const size = freed
          ? '（日志 ' + formatBytes(freed.log_bytes) + ' + 缓存 ' + formatBytes(freed.cache_bytes) + '）'
          : ''
        // Host 会收到 api-session/removed 并让侧栏即时移除；若仍残留，提示里的
        // 「重启应用」是兜底入口（刷新页面不会让 Host 重读会话清单）。
        ctx.contextMenus.notify(t('deleted') + size, true, {
          label: t('restartToClear'),
          failureLabel: t('deleteFailed'),
          run: async () => {
            const answer = await requestRestart()
            if (answer === undefined || answer.body?.ok !== true) {
              ctx.contextMenus.notify(t('deleteFailed') + ': ' + t('unsupported'), false)
            }
          },
        })
      }

      return h('div', {
        className: 'dsp-overlay',
        onClick: (event) => { if (event.target === event.currentTarget && !busy) store.close() },
      },
      h('div', { className: 'dsp-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('dialogTitle') },
        h('div', { className: 'dsp-dialog-title' }, t('dialogTitle')),
        h('div', { className: 'dsp-dialog-session' }, title),
        h('div', { className: 'dsp-dialog-id' }, target.sessionId),
        h('div', { className: 'dsp-dialog-warning' }, t('dialogWarning')),
        error === '' ? null : h('div', { className: 'dsp-dialog-error', role: 'alert' }, error),
        h('div', { className: 'dsp-dialog-actions' },
          h('button', {
            type: 'button', className: 'dsp-dialog-btn', disabled: busy,
            onClick: () => store.close(),
          }, t('cancel')),
          h('button', {
            type: 'button', className: 'dsp-dialog-btn dsp-dialog-danger', disabled: busy,
            onClick: () => { void confirm() },
          }, busy ? t('deleting') : t('dialogConfirm')),
        ),
      ))
    }

    /** The two icon controls; the footer renders one flex item for the pair. */
    function PurgeActions(props) {
      const { t } = props
      const [phase, setPhase] = React.useState('idle')
      const [note, setNote] = React.useState('')
      const [hostNote, setHostNote] = React.useState('')
      const [busyTasks, setBusyTasks] = React.useState(0)
      const armTimer = React.useRef(0)
      const watchdog = React.useRef(0)

      React.useEffect(() => () => {
        clearTimeout(armTimer.current)
        clearTimeout(watchdog.current)
      }, [])

      // 挂载时问一次 Host：不是桌面端 / 当前系统不支持一键重启时，悬浮提示先说清楚，
      // 免得用户点了才发现只能手动重启。
      React.useEffect(() => {
        let live = true
        readStatus().then((status) => {
          if (!live || status === undefined) return
          if (status.desktop !== true) setHostNote(t('notDesktop'))
          else if (status.supported === false) setHostNote(t('unsupported'))
        })
        return () => { live = false }
      }, [])

      const settle = () => {
        clearTimeout(armTimer.current)
        setPhase('idle')
        setNote('')
        setBusyTasks(0)
      }

      const reloadInsteadOfRestart = (message) => {
        clearTimeout(armTimer.current)
        setPhase('failed')
        setNote(message)
        window.setTimeout(() => { window.location.reload() }, 1200)
      }

      const reload = () => {
        if (phase === 'restarting') return
        setPhase('restarting')
        setNote(t('reloading'))
        window.setTimeout(() => { window.location.reload() }, 120)
      }

      const arm = async () => {
        clearTimeout(armTimer.current)
        setPhase('confirm')
        setNote(t('confirm'))
        armTimer.current = window.setTimeout(settle, ARM_TIMEOUT_MS)
        const status = await readStatus()
        if (status === undefined) return
        if (status.desktop !== true) { reloadInsteadOfRestart(t('notDesktop')); return }
        if (status.supported === false) { setPhase('failed'); setNote(t('unsupported')); return }
        if (typeof status.activeAgents === 'number' && status.activeAgents > 0) {
          setBusyTasks(status.activeAgents)
          setNote(t('confirmBusy'))
        }
      }

      const restart = async () => {
        clearTimeout(armTimer.current)
        setPhase('restarting')
        setNote(t('restarting'))
        const answer = await requestRestart()
        if (answer === undefined) { reloadInsteadOfRestart(t('unreachable')); return }
        const reason = answer.body?.reason
        if (reason === 'installing') { setPhase('blocked'); setNote(t('installing')); return }
        if (reason === 'unsupported-platform') { setPhase('failed'); setNote(t('unsupported')); return }
        if (answer.status === 409 || reason === 'not-desktop') { reloadInsteadOfRestart(t('notDesktop')); return }
        if (answer.body?.ok !== true) {
          setPhase('failed')
          setNote(typeof answer.body?.message === 'string' ? answer.body.message : t('failed'))
          return
        }
        watchdog.current = window.setTimeout(() => {
          setPhase('failed')
          setNote(t('stillAlive'))
        }, WATCHDOG_MS)
      }

      const onRestart = () => {
        if (phase === 'restarting' || phase === 'blocked') return
        if (phase === 'confirm') { void restart(); return }
        void arm()
      }

      const restartLabel = phase === 'confirm'
        ? (busyTasks > 0 ? t('confirmBusy') : t('confirm'))
        : phase === 'restarting' ? t('restarting')
          : phase === 'blocked' ? t('installing')
            : phase === 'failed' ? (note === '' ? t('failed') : note)
              : t('restart')

      const refreshLabel = phase === 'restarting' ? t('reloading') : t('refresh')
      const refreshTitle = phase === 'restarting' ? t('reloading') : t('refreshHint')
      const restartTitle = note === '' ? (hostNote === '' ? t('restartHint') : hostNote) : note

      return h('span', { className: 'dsp-root' },
        h('span', { className: 'dsp-tip', 'data-label': refreshLabel },
          h('button', {
            type: 'button', className: 'dsp-btn', 'data-phase': phase === 'restarting' ? 'restarting' : 'idle',
            'aria-label': refreshLabel, title: refreshTitle,
            disabled: phase === 'restarting', onClick: reload,
          }, h(RefreshIcon))),
        h('span', { className: 'dsp-tip', 'data-label': restartLabel },
          h('button', {
            type: 'button', className: 'dsp-btn', 'data-phase': phase,
            'aria-label': restartLabel, title: restartTitle,
            disabled: phase === 'restarting' || phase === 'blocked', onClick: onRestart,
          }, h(RestartIcon))))
    }

    return {
      inject: ['slots', 'locale', 'contextMenus', 'workspaces'],
      components: { PurgeActions },
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }))
        ctx.effect(() => {
          const style = document.createElement('style')
          style.setAttribute('data-dsh-session-purge-pack', '')
          style.textContent = CSS
          document.head.appendChild(style)
          return () => { style.remove() }
        })
        const t = ctx.locale.bind(NS)
        // order 10：排在既有的底部条目之后（右侧），与「更多」等既存入口同一行。
        ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register(
          {
            name: 'sidebar.footer.action',
            id: 'purge-actions',
            order: 10,
            label: () => t('refresh'),
            locale: NS,
            inject: () => ({ t }),
          },
          PurgeActions,
        ))
        // 会话右键菜单里的「彻底删除会话…」：排在「归档会话」(order 600) 之后，
        // 只对已捕获的 session target 生效；当前正在看的会话不提供删除入口。
        ctx.slots.inject('contextMenu.icon', () => ctx.slots.register(
          { name: 'contextMenu.icon', key: 'dsh-purge.trash' },
          TrashIcon,
        ))
        const deleteStore = createDialogStore()
        ctx.slots.inject('shell.overlay', () => ctx.slots.register(
          {
            name: 'shell.overlay',
            id: 'purge-delete-dialog',
            locale: NS,
            inject: () => ({ t, store: deleteStore, ctx }),
          },
          PurgeDeleteDialog,
        ))
        ctx.effect(() => ctx.contextMenus.register({
          id: 'dsh-purge.delete-session',
          target: 'session',
          order: 700,
          resolve: (target) => {
            if (target === null || target === undefined) return []
            if (typeof target.sessionId !== 'string' || target.sessionId === '') return []
            if (!archivedSessionIds(ctx).includes(target.sessionId)) return []
            if (target.sessionId === currentSessionId(ctx)) return []
            return [{
              id: 'dsh-purge.delete-session.item',
              label: t('menuDelete'),
              icon: { key: 'dsh-purge.trash' },
              separatorBefore: true,
              run: () => { deleteStore.open(target) },
            }]
          },
        }))
      },
    }
  },
})
