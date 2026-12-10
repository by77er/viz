/* viz docs: the Copy button of each code block (docs/README.md). Without this script the buttons stay hidden and the code is
   selected and copied as any text is. It copies the block's text exactly; the button says "Copied" only once the clipboard
   accepted it, and "Select and copy" when it did not. */
(() => {
  if (!navigator.clipboard) return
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
})()
