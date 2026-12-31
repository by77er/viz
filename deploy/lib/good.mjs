// The last good release: the versions viz goes back to when a deploy fails (design/DECISIONS.md D120).
//
// What serves when a deploy starts is not always a release. A deploy that was stopped while it promoted leaves some
// Workers on the new release and the rest on the old one, and one that was stopped after its last promotion leaves a
// release nobody checked. Going back to that would put the broken part back. So every deploy that passes its smoke test
// leaves a record of the versions that passed, and so does every rollback; the next deploy goes back to those.
//
// The record is one object of the deployment's own R2 bucket, `deploy/last-good.json` in viz-lake (viz-<stage>-lake on a
// stage), read and written through Cloudflare's API with the token every deploy has. A run of the workflow, a laptop and
// a stage therefore read the same record, it outlives the workflow's artifacts, and it goes when the stage goes. Nothing
// in viz reads it: what lists the lake lists below its cell (`cell-0/`).
//
// It is trusted no further than any record: release.mjs restores only versions that Cloudflare still holds for that
// Worker, and judges them like every rollback (migrations, schemas, formats, floors, generated secrets).
import { getObject, putObject } from './cf.mjs'
import { stagedName, targetName } from './common.mjs'

export const GOOD_KEY = 'deploy/last-good.json'
/** The version of the record this code writes and reads. A record at another one is not used. */
export const GOOD_VERSION = 1

/** The bucket that holds a deployment's record: the lake (deploy/workers.json `resources.r2`). */
export const goodBucket = (plan, stage) => stagedName(plan.resources.r2[0], stage ?? undefined)

const R2 = { getObject, putObject }

/** What a version id is. Cloudflare answers 400 for anything else, which would end every deploy that asks for it. */
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

/**
 * `{ record, why }`: the record, or null and why there is none to use. A record that cannot be read never stops a deploy:
 * it goes on as it would without one, and says so.
 */
export async function readGood(plan, stage, api = R2) {
  const where = `${GOOD_KEY} in ${goodBucket(plan, stage)}`
  let text
  try {
    text = await api.getObject(goodBucket(plan, stage), GOOD_KEY)
  } catch (e) {
    return { record: null, why: `${where} could not be read (${e.message})` }
  }
  if (text === null) return { record: null, why: 'no deploy here has left a record of passing its smoke test yet' }
  let r
  try {
    r = JSON.parse(text)
  } catch {
    return { record: null, why: `${where} is not JSON` }
  }
  if (r?.v !== GOOD_VERSION) return { record: null, why: `${where} is a record of version ${JSON.stringify(r?.v ?? null)}, and this tool reads version ${GOOD_VERSION}` }
  const named = Array.isArray(r.workers) && r.workers.length > 0 && r.workers.every((w) => typeof w?.name === 'string' && UUID.test(w.versionId))
  if (!named || typeof r.release !== 'string' || r.target !== targetName(stage)) return { record: null, why: `${where} is not a record of ${targetName(stage)}` }
  return { record: r, why: null }
}

/** Keeps `record` as the last good release. `because`: 'smoke' (with what the smoke test saw) or 'rollback'. */
export async function writeGood(plan, stage, record, good, api = R2) {
  const out = { ...record, v: GOOD_VERSION, kind: 'good', good: { at: new Date().toISOString(), ...good } }
  await api.putObject(goodBucket(plan, stage), GOOD_KEY, JSON.stringify(out, null, 2) + '\n')
  return out
}

const short = (release) => (/^[0-9a-f]{40}/.test(release ?? '') ? release.slice(0, 12) : (release ?? 'unknown'))

/** `viz-ingest, viz-control: c98a86f1a144; viz-query: bb3eb0358e49` */
export function servingWords(live, names) {
  const by = new Map()
  for (const n of names) {
    const l = live[n]
    const what = !l?.exists ? 'not deployed' : l.versions.length !== 1 ? `${l.versions.length} versions at once` : short(l.release)
    by.set(what, [...(by.get(what) ?? []), n])
  }
  return [...by].map(([what, list]) => `${list.join(', ')}: ${what}`).join('; ')
}

/** When the smoke test passed for a record's release, or null when nothing says it did. */
export const passedAt = (record) => (record.good?.because === 'smoke' ? record.good.at : (record.good?.passed ?? null))

/** What makes a record the last good release. */
export const goodWords = (record) =>
  [passedAt(record) ? `it passed its smoke test at ${passedAt(record)}` : '', record.good?.because === 'rollback' ? `a rollback put it back at ${record.good.at}` : ''].filter(Boolean).join(', and ')

/** Whether what serves now is the recorded set: each Worker the recorded version, or a later one of the same run (a secret put on it makes one). */
export function servesRecord(live, record) {
  return record.workers.every((w) => {
    const l = live[w.name]
    if (!l?.exists || l.versions.length !== 1) return false
    return l.versions[0].version_id === w.versionId || (typeof l.run === 'string' && l.run !== '' && l.run === w.run)
  })
}

/**
 * What a deploy that fails may go back to, best first, from what serves now (`live`, release.mjs liveState) and the last
 * good release. Pure. `order`: the release's Workers; `front`: the one the public asks (viz-gateway).
 * Returns `{ candidates: ['serving' | 'last-good'], passed, says }`:
 *
 * - `serving` alone when what serves is the last good release (`passed`), or when there is no record and every Worker that
 *   exists carries one release;
 * - `last-good` first when what serves is anything else, then `serving` if that is at least one whole release;
 * - none when no whole release is known.
 *
 * `says`: what a person should know about it, before the deploy starts.
 */
export function previousCandidates({ order, front, live, good }) {
  const there = order.filter((n) => live[n]?.exists)
  if (!live[front]?.exists) return { candidates: [], passed: false, says: [`no whole release has served here before (${front} does not exist)`] }
  const releases = new Set(there.map((n) => (live[n].versions.length === 1 ? (live[n].release ?? '') : '')))
  const whole = releases.size === 1 && !releases.has('')
  if (good.record && servesRecord(live, good.record)) return { candidates: ['serving'], passed: true, says: whole ? [] : [`the Workers serving now carry different releases (${servingWords(live, order)}), as a rollback of some of them left them`] }
  if (!whole) {
    const says = [`the Workers serving now do not all carry one release (${servingWords(live, order)}): a deploy was stopped while it promoted, or a Worker was changed by hand`]
    if (!good.record) return { candidates: [], passed: false, says: [...says, `which release passed last is not known: ${good.why}`] }
    return { candidates: ['last-good'], passed: false, says }
  }
  const release = short([...releases][0])
  if (!good.record) return { candidates: ['serving'], passed: false, says: [`whether release ${release}, which serves now, passed its smoke test is not known: ${good.why}`] }
  return {
    candidates: ['last-good', 'serving'],
    passed: false,
    says: [`release ${release}, which serves now, has no record of passing its smoke test: its deploy was stopped before that, or failed it and could not go back`],
  }
}
