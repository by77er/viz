/* What the parts of a view do, for the pages that show them (previews, reference, composed screens). An application loads none of this: it
   writes the same behaviour in its own way, and this is the short statement of it.
     a control with aria-haspopup opens what it names: focus goes to the chosen or the first item, arrows move, Escape and a press outside
       close it and focus returns to the control; choosing a preset or a command closes it, typing a time does not, nor does a choice in a
       menu with a button that confirms: that button and the note over it take the choice's words, and only that button acts
     it opens at the edge of its control that the markup asks for, at the other one where it would leave the page, and against the page's edge
       where neither fits; above the control where there is no room below
     segments and presets (radiogroup) are one Tab stop: arrows move and choose
     the search opens from the bar, or with Ctrl or Command and K; arrows move the choice while the focus stays in the field
     a button that shows only its icon here shows its name after the pointer rests on it, at once on keyboard focus; Escape takes it away */
(() => {
  const one = (s, r = document) => r.querySelector(s), all = (s, r = document) => [...r.querySelectorAll(s)], shown = (e) => e.getClientRects().length > 0
  // looked for beside it first: the reference shows every preview twice, with the same ids
  const beside = (el) => el.closest('.vz-menu-anchor') ?? document
  const target = (b) => { const i = CSS.escape(b.getAttribute('aria-controls')); return one(`#${i}`, beside(b)) ?? one(`#${i}`) }
  const opener = (p) => one(`[aria-controls="${p.id}"]`, beside(p))

  function shut(p, back) {
    if (!p?.hasAttribute('data-open')) return
    p.removeAttribute('data-open')
    const b = opener(p)
    b?.setAttribute('aria-expanded', 'false')
    if (back) b?.focus()
  }
  function place(b, p) {
    p.dataset.asked ??= p.dataset.align ?? 'start'
    const at = (edge) => { if (edge === 'end') p.dataset.align = edge; else delete p.dataset.align }
    p.style.translate = ''
    p.removeAttribute('data-flip')
    at(p.dataset.asked)
    if (getComputedStyle(p).position !== 'absolute') return // the sheet across the bottom of a phone
    const gap = parseFloat(getComputedStyle(p).getPropertyValue('--space-1')) || 0, box = () => p.getBoundingClientRect()
    const out = () => { const r = box(); return Math.min(0, r.left - gap) || Math.max(0, r.right + gap - document.documentElement.clientWidth) }
    if (out()) at(p.dataset.asked === 'end' ? 'start' : 'end')
    if (out()) { at(p.dataset.asked); p.style.translate = `${-out()}px` }
    if (box().bottom > innerHeight && b.getBoundingClientRect().top - gap >= box().height) p.setAttribute('data-flip', '')
  }
  function show(b, p) {
    for (const o of all('.vz-menu[data-open]')) if (o !== p) shut(o)
    p.setAttribute('data-open', '')
    place(b, p)
    b.setAttribute('aria-expanded', 'true')
    hideTip()
    const first = all('[aria-checked="true"]', p).find(shown) ?? all('[role^="menuitem"], .vz-choice, .vz-input', p).find(shown)
    first?.focus({ preventScroll: true })
  }
  const step = (list, at, key) => {
    const n = list.length
    if (key === 'ArrowDown' || key === 'ArrowRight') return list[(at + 1) % n]
    if (key === 'ArrowUp' || key === 'ArrowLeft') return list[(at - 1 + n) % n]
    if (key === 'Home') return list[0]
    if (key === 'End') return list[n - 1]
    return null
  }
  const choose = (r) => {
    for (const x of all('[role="radio"]', r.closest('[role="radiogroup"]'))) { x.setAttribute('aria-checked', String(x === r)); x.tabIndex = x === r ? 0 : -1 }
  }

  document.addEventListener('click', (e) => {
    const b = e.target.closest('[aria-haspopup][aria-controls]'), p = b && target(b)
    if (p?.classList.contains('vz-menu')) { if (p.hasAttribute('data-open')) shut(p, true); else show(b, p); return }
    const inside = e.target.closest('.vz-menu[data-open]')
    if (!inside) for (const o of all('.vz-menu[data-open]')) shut(o)
    const radio = e.target.closest('[role="radio"]')
    if (radio) choose(radio)
    const item = e.target.closest('[role="menuitem"], [role="menuitemradio"], .vz-choice'), chosen = item?.matches('[role="menuitemradio"]'), confirms = chosen && one('.vz-controls > .vz-button', item.closest('.vz-menu'))
    if (chosen) for (const x of all('[role="menuitemradio"]', item.closest('.vz-menu'))) x.setAttribute('aria-checked', String(x === item))
    if (confirms && item.dataset.says) { confirms.textContent = item.dataset.says; all('.vz-menu-note', item.closest('.vz-menu')).at(-1).textContent = item.dataset.note }
    if (item && inside && !confirms && !item.closest('.vz-range-moves')) shut(inside, true) // Earlier and Later are pressed more than once
    if (e.target.closest('.vz-search-close')) e.target.closest('dialog').close()
    if (e.target.matches('dialog.vz-search')) e.target.close() // a press beside it
    if (e.target.closest('.vz-bar-search')) openSearch()
  })

  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openSearch(); return }
    if (e.key === 'Escape') {
      hideTip()
      const p = e.target.closest?.('.vz-menu[data-open]')
      if (p) { e.preventDefault(); shut(p, true) }
      return
    }
    const radio = e.target.closest?.('[role="radio"]'), menu = e.target.closest?.('[role="menu"]')
    if (radio) {
      const list = all('[role="radio"]', radio.closest('[role="radiogroup"]')), next = step(list, list.indexOf(radio), e.key)
      if (next) { e.preventDefault(); choose(next); next.focus() }
    } else if (menu) {
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') return
      const list = all('[role^="menuitem"]', menu).filter(shown), next = step(list, list.indexOf(e.target), e.key) // a row that stands in the open on this width is not in the menu
      if (next) { e.preventDefault(); next.focus() }
    } else if (e.target.matches?.('.vz-search [role="combobox"]') && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      const list = all('.vz-search [role="option"]').filter(shown), at = list.findIndex((o) => o.getAttribute('aria-selected') === 'true'), next = step(list, at, e.key)
      e.preventDefault()
      for (const o of list) o.setAttribute('aria-selected', String(o === next))
      e.target.setAttribute('aria-activedescendant', next.id)
      next.scrollIntoView({ block: 'nearest' })
    }
  })

  function openSearch() { const d = one('dialog.vz-search'); if (d && !d.open) d.showModal() }
  one('dialog[data-open-modal]')?.showModal()

  // one tooltip for the page, in the top layer, under the control it names
  const tip = document.createElement('div')
  tip.className = 'vz-tooltip'
  tip.popover = 'manual'
  tip.setAttribute('role', 'tooltip')
  let over = null, timer = 0
  function showTip(b) {
    if (b.getAttribute('aria-expanded') === 'true' || b.innerText.trim()) return // open, or its words are there to read
    if (!tip.isConnected) one('.vz')?.append(tip)
    over = b
    tip.textContent = b.getAttribute('aria-label')
    tip.showPopover()
    const r = b.getBoundingClientRect(), t = tip.getBoundingClientRect(), gap = parseFloat(getComputedStyle(b).getPropertyValue('--space-1')) || 4
    tip.style.left = `${Math.max(gap, Math.min(innerWidth - t.width - gap, r.left + r.width / 2 - t.width / 2))}px`
    tip.style.top = `${r.bottom + gap + t.height > innerHeight ? r.top - gap - t.height : r.bottom + gap}px`
  }
  function hideTip() { clearTimeout(timer); over = null; if (tip.isConnected && tip.matches(':popover-open')) tip.hidePopover() }
  document.addEventListener('pointerover', (e) => {
    const b = e.pointerType === 'mouse' ? e.target.closest('[data-tip]') : null
    if (b === over) return
    hideTip()
    if (b) timer = setTimeout(showTip, 400, b)
  })
  document.addEventListener('pointerdown', hideTip)
  document.addEventListener('focusin', (e) => { hideTip(); if (e.target.matches?.('[data-tip]:focus-visible')) showTip(e.target) })
  document.addEventListener('focusout', hideTip)
})()
