/* dsh-task-board：独立悬浮任务看板 · 主窗口侧栏小入口
 * 只在侧栏放一个「📋 任务看板」小按钮；点一下让宿主把独立小窗唤起/聚焦（不嵌在侧栏里）。
 */
(function () {
  if (typeof window === 'undefined' || !window.__ModuleLoader__) return
  window.__ModuleLoader__.load({
    id: 'dsh-task-board',
    factory: () => {
      const module = { exports: {} }
      const exports = module.exports
      const API = '/dsh-task-board'

      async function api(path, opts) {
        const init = Object.assign({ credentials: 'same-origin', cache: 'no-store' }, opts || {})
        if (init.body && !init.headers) init.headers = { 'content-type': 'application/json' }
        const res = await fetch(API + path, init)
        const data = await res.json().catch(() => null)
        if (!res.ok || !data || data.ok === false) {
          throw new Error((data && data.error) || ('HTTP ' + res.status))
        }
        return data
      }

      function openBoard() {
        return api('/open', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
      }

      function installCss() {
        if (document.getElementById('dsh-task-board-entry-css')) return
        const style = document.createElement('style')
        style.id = 'dsh-task-board-entry-css'
        style.textContent = `
#dsh-task-board-entry{
  display:flex;align-items:center;gap:6px;width:100%;box-sizing:border-box;
  margin:2px 0 4px;padding:0 9px;height:28px;border-radius:8px;
  border:1px solid rgba(130,160,230,.2);background:rgba(120,150,230,.09);
  color:inherit;font:inherit;font-size:12px;line-height:1;cursor:pointer;
  text-align:left;opacity:.92;transition:background .15s,border-color .15s,opacity .15s;
  overflow:hidden;white-space:nowrap;
}
#dsh-task-board-entry:hover{background:rgba(120,150,230,.17);border-color:rgba(130,160,230,.35);opacity:1}
#dsh-task-board-entry:active{transform:translateY(.5px)}
#dsh-task-board-entry .tbIco{flex:none;font-size:13px;line-height:1}
#dsh-task-board-entry .tbTxt{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;font-weight:500}
#dsh-task-board-entry .tbArrow{flex:none;opacity:.6;font-size:13px;line-height:1}
#dsh-task-board-entry[data-busy="1"]{opacity:.7;cursor:default}
`
        try { (document.head || document.documentElement).appendChild(style) } catch {}
      }

      function installSideEntry() {
        if (typeof document === 'undefined') return () => {}
        const ensure = () => {
          const sides = [...document.querySelectorAll('[class*="sidebarCol"]')].filter((el) => el.getBoundingClientRect().width > 0)
          const side = sides.find((el) => el.getBoundingClientRect().width > 120) || sides[0]
          let btn = document.getElementById('dsh-task-board-entry')
          if (!side) { if (btn) btn.style.display = 'none'; return }
          if (!btn) {
            btn = document.createElement('button')
            btn.id = 'dsh-task-board-entry'
            btn.type = 'button'
            btn.title = '打开 / 唤起独立悬浮任务看板小窗（可拖动、缩放、收起）'
            btn.innerHTML = '<span class="tbIco" aria-hidden="true">📋</span><span class="tbTxt">任务看板</span><span class="tbArrow" aria-hidden="true">›</span>'
            btn.addEventListener('click', (ev) => {
              ev.preventDefault(); ev.stopPropagation()
              if (btn.dataset.busy === '1') return
              btn.dataset.busy = '1'
              const txt = btn.querySelector('.tbTxt')
              const old = txt ? txt.textContent : '任务看板'
              if (txt) txt.textContent = '正在打开…'
              openBoard().then((r) => {
                if (!txt) return
                txt.textContent = r && r.fast ? '已唤起看板' : '已打开看板'
                setTimeout(() => { if (txt) txt.textContent = old }, 1100)
              }).catch((e) => {
                if (txt) txt.textContent = '打开失败，再点一次'
                setTimeout(() => { if (txt) txt.textContent = old }, 2600)
                try { console.warn('[dsh-task-board] 侧栏入口打开失败：', e) } catch {}
              }).finally(() => { btn.dataset.busy = '0' })
            })
          }
          const quick = document.getElementById('dsh-quick-appearance')
          const newBtns = [...side.querySelectorAll('button[aria-label="新建会话"]')]
          const newBtn = newBtns.find((b) => b.getBoundingClientRect().height >= 30) || side.querySelector('button[class*="newSession"]')
          const row = newBtn && newBtn.closest('[class*="newSessionRow"]')
          const anchor = row || newBtn
          const anchorParent = anchor ? anchor.parentElement : side
          if (anchorParent && btn.parentElement !== anchorParent) anchorParent.appendChild(btn)
          if (quick && quick.parentElement === anchorParent) {
            if (quick.nextElementSibling !== btn) quick.insertAdjacentElement('afterend', btn)
          } else if (row) {
            if (row.nextElementSibling !== btn) row.insertAdjacentElement('afterend', btn)
          } else if (newBtn) {
            if (newBtn.nextElementSibling !== btn) newBtn.insertAdjacentElement('afterend', btn)
          } else if (!side.contains(btn)) {
            side.appendChild(btn)
          }
          const w = side.getBoundingClientRect().width
          btn.style.display = w < 150 ? 'none' : ''
        }
        ensure()
        let pending = false
        let pendTimer = 0
        const relevant = (muts) => {
          const own = (n) => n.id === 'dsh-task-board-entry' || n.id === 'dsh-quick-appearance' || (n.classList && (n.classList.contains('dshPetArena') || n.classList.contains('dshSideGlow') || n.classList.contains('dshAvatarDecor')))
          for (const m of muts) {
            for (const n of m.addedNodes) {
              if (n.nodeType === 1 && !own(n)) return true
            }
            for (const n of m.removedNodes) {
              if (n.nodeType === 1 && !own(n)) return true
            }
          }
          return false
        }
        const mo = new MutationObserver((muts) => {
          if (pending || document.hidden || !relevant(muts)) return
          pending = true
          pendTimer = setTimeout(() => { pending = false; pendTimer = 0; try { if (!document.hidden) ensure() } catch {} }, 360)
        })
        try { mo.observe(document.body, { childList: true, subtree: true }) } catch {}
        window.addEventListener('resize', ensure)
        return () => { try { mo.disconnect() } catch {}; if (pendTimer) clearTimeout(pendTimer); window.removeEventListener('resize', ensure) }
      }

      function apply(ctx) {
        installCss()
        const isMain = typeof window !== 'undefined' && (window.location.protocol === 'dsh-app:' || !!window.dshDesktop)
        if (!isMain) return
        try { window.__dshTaskBoardOpen = () => openBoard() } catch {}
        let stop = null
        let disposed = false
        const startEntry = () => {
          if (disposed) return
          try { stop = installSideEntry() } catch (e) {
            try { console.warn('[dsh-task-board] 侧栏入口注入失败：', e) } catch {}
          }
        }
        if (document.body) startEntry()
        else window.addEventListener('DOMContentLoaded', startEntry, { once: true })
        try {
          if (ctx && typeof ctx.on === 'function') {
            ctx.on('dispose', () => {
              disposed = true
              window.removeEventListener('DOMContentLoaded', startEntry)
              try { if (typeof stop === 'function') stop() } catch {}
              try { delete window.__dshTaskBoardOpen } catch {}
              try { document.getElementById('dsh-task-board-entry')?.remove() } catch {}
            })
          }
        } catch {}
      }

      exports.apply = apply
      exports.inject = []
      return module.exports
    },
  })
})()