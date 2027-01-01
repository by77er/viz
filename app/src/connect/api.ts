/** What the approval page asks control (contracts/oauth.ts). The key goes in the Authorization header of two of these and nowhere else. */
import { OAUTH_REQUEST_TYPE, type OAuthScope } from '../../../contracts/oauth'
import { PromClient } from '../api/client'
import { keyPrefix } from '../shell/session'
import { namesRequest, readAnswer, readApproval, readKeyCheck, type Answer, type Approval, type KeyCheck, type Reading } from './model'
import { tabKey, wasSent, type TabKey } from './tab'

const APPROVE_PATH = '/api/v1/control/oauth/approve'
/** The design system's last row of waiting: after a minute, stop and say so. */
const GIVE_UP_MS = 60_000

/** The request this page was opened with, as control reads it. The query goes on exactly as it came; no key goes with it. */
async function readRequest(search: string): Promise<Reading> {
  if (!namesRequest(search)) return { kind: 'nothing' }
  try {
    const res = await fetch(`/oauth/authorize${search}`, { headers: { Accept: OAUTH_REQUEST_TYPE }, cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(GIVE_UP_MS) })
    const body = await res.text()
    return readAnswer(res.status, res.headers.get('Content-Type') ?? '', body, res.headers.get('Retry-After'), performance.now())
  } catch {
    return { kind: 'unread', status: 0 }
  }
}

/** The request, the key this tab may use for it, and whether an approval of it was sent from here: all before anything is drawn, so that the page does not ask for a key it has. */
export interface Loaded {
  reading: Reading
  tab: TabKey
  /** An approval was sent from this tab and has no answer: there may be one. */
  sent: boolean
}
export async function load(search: string): Promise<Loaded> {
  const [reading, tab, sent] = await Promise.all([readRequest(search), tabKey(search), wasSent(search)])
  return { reading, tab, sent }
}

async function ask(key: string, method: 'GET' | 'POST', path: string, body?: unknown, signal = AbortSignal.timeout(GIVE_UP_MS)): Promise<Answer> {
  try {
    const { status, body: answer } = await new PromClient({ token: key }).json(method, path, body, { signal })
    return { status, body: answer }
  } catch {
    // Nothing answered, or it stopped half way: for an approval, whether it was made is then not known.
    return { status: 0, body: null }
  }
}

/** Whose key it is and what it may grant of this request: both asked at once, and nothing is approved. */
export async function checkKey(key: string, request: string): Promise<KeyCheck> {
  const [who, dry] = await Promise.all([ask(key, 'GET', '/api/v1/control/whoami'), ask(key, 'POST', APPROVE_PATH, { request, dryRun: true })])
  return readKeyCheck(keyPrefix(key), who, dry)
}

/** The approval. `ends`: the earlier connections to end with it. `uri`: the address the person was shown; an answer that names another is not followed. `stop`: ends the wait, not the approval. */
export async function approve(key: string, request: string, scopes: readonly OAuthScope[], ends: readonly string[], uri: string, stop: AbortController): Promise<Approval> {
  const late = setTimeout(() => stop.abort(), GIVE_UP_MS)
  const answer = await ask(key, 'POST', APPROVE_PATH, { request, scopes, ...(ends.length > 0 ? { ends } : {}) }, stop.signal)
  clearTimeout(late)
  return readApproval(answer, uri)
}
