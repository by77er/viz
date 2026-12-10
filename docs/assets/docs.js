/* viz docs (docs/README.md). Without this script the page is complete: the Copy buttons and "Close contents" stay hidden, every
   code block takes focus, and the contents close with their summary.
   - Copy: copies the block's text exactly; the button says "Copied" only once the clipboard accepted it, and "Select and copy"
     when it did not.
   - The contents below breakpoint-narrow: "Close contents" at their end, and following one of their links closes them.
   - A code block that does not overflow is not a stop for Tab and not a region: only one that scrolls needs the keys. */
(() => {
  if (navigator.clipboard) {
    for (const button of document.querySelectorAll('button[data-copy]')) {
      const code = button.closest('figure')?.querySelector('pre code')
      if (!code) continue
      const what = button.parentElement.querySelector('.vz-label')?.textContent ?? 'code'
      const say = (text) => {
        button.textContent = text
        button.setAttribute('aria-label', `${text}: ${what}`)
      }
      say('Copy')
      button.hidden = false
      let timer = 0
      button.addEventListener('click', () => {
        navigator.clipboard.writeText(code.textContent).then(() => say('Copied'), () => say('Select and copy')).finally(() => {
          clearTimeout(timer)
          timer = setTimeout(() => say('Copy'), 2000)
        })
      })
    }
  }

  const toc = document.querySelector('details.vz-docs-toc')
  const summary = toc?.querySelector('summary')
  if (toc && summary) {
    // The summary is drawn only where the contents fold (below breakpoint-narrow); elsewhere the contents are always open.
    const folded = () => getComputedStyle(summary).display !== 'none'
    const close = toc.querySelector('button[data-close-contents]')
    if (close) {
      close.hidden = false
      close.addEventListener('click', () => {
        toc.open = false
        summary.focus()
      })
    }
    toc.querySelector('nav')?.addEventListener('click', (e) => {
      if (e.target instanceof Element && e.target.closest('a') && folded()) toc.open = false
    })
  }

  const fit = () => {
    for (const pre of document.querySelectorAll('.vz-docs-code pre')) {
      const label = pre.dataset.label ?? pre.getAttribute('aria-label') ?? ''
      pre.dataset.label = label
      if (pre.scrollWidth > pre.clientWidth) {
        pre.setAttribute('tabindex', '0')
        pre.setAttribute('role', 'region')
        pre.setAttribute('aria-label', label)
      } else {
        pre.removeAttribute('tabindex')
        pre.removeAttribute('role')
        pre.removeAttribute('aria-label')
      }
    }
  }
  fit()
  addEventListener('resize', fit)
  document.addEventListener('toggle', fit, true)
})()
