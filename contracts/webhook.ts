/**
 * Where a webhook may point: the one rule for every address viz sends a tenant's notifications to.
 * The ruler applies it to the notifier's receivers when they are saved (`rules.ts`
 * `WebhookConfig.url`, `SlackConfig.api_url`), and to the default destination (`control.ts`
 * `NotificationTarget.url`) when it sends there. Decision D112.
 *
 * viz sends these requests from its own network to an address somebody typed. The rule keeps them
 * on the public internet and under TLS, and answers an address that can never be reached when it is
 * saved instead of when an alert is not delivered:
 *
 * - `https:` only;
 * - the host is a public name: not an IP address in any spelling (`127.0.0.1`, `0x7f.1`,
 *   `2130706433`, `[::1]`), not a name without a dot, and not one under a top-level name that is
 *   reserved or private by convention (`PRIVATE_TLDS`);
 * - no user name or password in it (`https://user:pass@…`), and no fragment (`#…`): neither is ever
 *   sent, so whoever typed one expects something that does not happen;
 * - at most `WEBHOOK_URL_MAX` characters;
 * - not the shortened form in which viz shows an address (`https://host/…#7f3a9c21…`), nor what a tool
 *   makes of that. Saved as an address it would take the place of the real one, which nobody can read
 *   back out of viz.
 *
 * Any port may be given. What the text of an address cannot say is where its name leads: a public
 * name can resolve to a private address, today or after it was saved. A Worker does not see the
 * address it connects to, so that is left to the platform, whose `fetch` does not reach private
 * addresses (the sender keeps the compatibility flag `global_fetch_strictly_public`).
 *
 * The rule would say nothing about the second hop if redirects were followed. A sender follows
 * none (`redirect: 'manual'`): a 3xx is a delivery that failed.
 *
 * An address that was stored before the rule, or before it was tightened, must not take the rest of
 * a configuration with it. `kind` says what becomes of it:
 *
 *   invalid, unreachable   nothing can arrive there: it is not sent to, and each notification for it
 *                          fails with the reason
 *   unsafe                 it may work today: it keeps its notifications until it is next saved,
 *                          and is named wherever the configuration is shown
 */

export const WEBHOOK_URL_MAX = 2000

/** What stands for the part of an address that viz does not show. No address holds it, also not as a URL spells it, `%E2%80%A6`. */
export const SHORTENED = '\u2026'
const SHORTENED_IN_URL = encodeURIComponent(SHORTENED)

/**
 * Top-level names that never lead to a public host: the special-use names (RFC 6761, RFC 6762, RFC
 * 7686, RFC 9476, `arpa`), `internal` (reserved by ICANN for private use), and names that private
 * networks use by custom and that are not delegated. `example.com` and its siblings are ordinary
 * public names and are not here.
 */
export const PRIVATE_TLDS: ReadonlySet<string> = new Set([
  'localhost', 'local', 'test', 'invalid', 'example', 'onion', 'alt', 'arpa', 'internal',
  'lan', 'home', 'corp', 'intranet', 'private', 'localdomain',
])

export interface WebhookUrlProblem {
  kind: 'invalid' | 'unreachable' | 'unsafe'
  /** Follows the name of the field, or "the address": "must be an https URL". Never quotes the address, which can hold a credential. */
  message: string
  /** What to do about it, in one sentence. */
  fix: string
  /** What else holds where addresses are shown shortened and may be sent back in that form, in one sentence. */
  shown?: string
}

const LABEL = /^[a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?$/

/** Why this value may not be saved as a webhook's address; null when it may. */
export function webhookUrlProblem(value: unknown): WebhookUrlProblem | null {
  const problem = (kind: WebhookUrlProblem['kind'], message: string, fix: string, shown?: string): WebhookUrlProblem => ({ kind, message, fix, ...(shown && { shown }) })
  const notUrl = problem('invalid', 'must be an https URL', 'Give the full https:// address of the receiving endpoint.')
  if (typeof value !== 'string') return notUrl
  if (value.includes(SHORTENED) || value.toUpperCase().includes(SHORTENED_IN_URL)) {
    return problem('invalid', 'is the shortened form viz shows, not the address itself', 'Give the full address of the receiving endpoint.', 'An address that is to stay can be sent back exactly as it was shown.')
  }
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return notUrl
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return notUrl

  // The parser has already turned every spelling of an IPv4 address into four decimal numbers,
  // decoded percent-escapes, and made the name lower case and ASCII. A final dot is still there.
  const unreachable = (message: string) => problem('unreachable', message, 'Use a host name that can be reached from the public internet.')
  const host = url.hostname.replace(/\.$/, '')
  if (host.startsWith('[') || /^\d+(\.\d+){3}$/.test(host)) return unreachable('must name a public host, not an IP address')
  const labels = host.split('.')
  const tld = labels.at(-1) as string
  if (PRIVATE_TLDS.has(tld)) return unreachable(`must name a public host: ".${tld}" is reserved or private`)
  if (labels.length < 2) return unreachable('must name a public host: a name without a dot exists only inside a network')
  if (host.length > 253 || !labels.every((l) => LABEL.test(l)) || /^\d+$/.test(tld)) return unreachable('must name a public host: this is not a valid host name')

  if (url.protocol === 'http:') return problem('unsafe', 'must be https: over http, anyone on the way can read and change what is sent', 'Give the https:// address of the receiving endpoint.')
  if (url.username !== '' || url.password !== '') return problem('unsafe', 'must not hold a user name or a password', 'Take them out; a receiver can check who is sending by the signature (set a secret), or by a token in the path or the query.')
  if (value.includes('#')) return problem('unsafe', 'must not have a fragment ("#" and what follows): it is never sent', 'Take it out, or write %23 if the receiver needs a "#".', 'If this is how viz shows an address, give the full one, or send it back exactly as it was shown.')
  if (value.length > WEBHOOK_URL_MAX) return problem('unsafe', `must be at most ${WEBHOOK_URL_MAX} characters`, 'Use a shorter address.')
  return null
}
