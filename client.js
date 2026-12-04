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
    ].join('\n')

    function RefreshIcon() {
      return h('svg', { className: 'dsp-icon', viewBox: '0 0 16 16', width: 15, height: 15, 'aria-hidden': true,
        fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round' },
        h('path', { d: 'M2.6 8a5.4 5.4 0 0 1 9.2-3.8' }),
        h('path', { d: 'M12.1 1.9v2.9H9.2' }),
        h('path', { d: 'M13.4 8a5.4 5.4 0 0 1-9.2 3.8' }),
        h('path', { d: 'M3.9 14.1v-2.9h2.9' }))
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

    /** The two icon controls; the footer renders one flex item for the pair. */
    function PurgeActions(props) {
      const { t } = props
      const [phase, setPhase] = React.useState('idle')
      const [note, setNote] = React.useState('')
      const [busyTasks, setBusyTasks] = React.useState(0)
      const armTimer = React.useRef(0)
      const watchdog = React.useRef(0)

      React.useEffect(() => () => {
        clearTimeout(armTimer.current)
        clearTimeout(watchdog.current)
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
      const restartTitle = note === '' ? t('restartHint') : note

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
      inject: ['slots', 'locale'],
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
      },
    }
  },
})
