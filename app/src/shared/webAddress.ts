/**
 * The address a link may lead to, from text somebody typed elsewhere (a monitor's runbook, a link in a note): `text` when it is an
 * absolute http or https address, else null, and the page shows the text as it was written, as text.
 */
export function webAddress(text: string): string | null {
  const address = text.trim()
  if (!/^https?:\/\//i.test(address)) return null
  return URL.canParse(address) ? address : null
}
