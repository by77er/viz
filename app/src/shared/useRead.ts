import { useCallback, useRef, useState } from 'react'
import { hashKey, keepPreviousData, useQuery, useQueryClient, type QueryKey } from '@tanstack/react-query'
import { errorKind } from '../api/errors'
import { fromDevice } from '../lib/clock'
import { READ_EVERY_MS, useReadAgain } from '../lib/readAgain'

/** The whole answer is here within this, or there is none (the waiting table's last row). */
export const READ_FOR_MS = 60_000

export interface ReadOptions<T> {
  key: QueryKey
  /** Reads it. What it is given goes to the client's call: the signal ends it, and it gives up after `within`. */
  read: (opts: { signal: AbortSignal; within: number }) => Promise<T>
  enabled?: boolean
  /** From the end of one read to the start of the next that the page makes by itself; null: it makes none. */
  every?: number | null
  /** What an earlier key read stays on screen, as `previous`, until this key's own answer; also when this key's read had none at all. */
  keepPrevious?: boolean
}

/** Something a page reads and shows, and what a person needs to know about it. */
export interface Reading<T> {
  data: T | undefined
  /** `data` answers an earlier key, `of`. */
  previous: boolean
  /** The key that `data` answers. What is said about the data is said with this one. */
  of: QueryKey
  /** When `data` was read, by the app's clock. */
  at: number
  /** Why it could not be read the last time. With `data`, what is on screen is from `at`; without, there is nothing to show. */
  error: Error | null
  /** Somebody waits: for a first answer, or for one asked for by hand. What the page reads by itself is nobody's wait and shows no progress. */
  waiting: boolean
  /** The wait for a first answer was ended by hand. */
  cancelled: boolean
  /** Reads it now, for somebody. */
  ask: () => void
  cancel: () => void
}

/**
 * One thing a page reads: from the query cache at once when a page of this tab has read it, then from the API, and again by itself
 * (lib/readAgain.ts). A failed read takes nothing off the screen, and neither does asking again after one: the failure stays until
 * there is an answer.
 */
export function useRead<T>({ key, read, enabled = true, every = READ_EVERY_MS, keepPrevious = false }: ReadOptions<T>): Reading<T> {
  const queryClient = useQueryClient()
  const name = hashKey(key)
  const q = useQuery<T, Error>({
    queryKey: key,
    queryFn: ({ signal }) => read({ signal, within: READ_FOR_MS }),
    enabled,
    // When it is read again while it is on screen is for `useReadAgain` to say; a page opened anew reads what is older than this at once.
    staleTime: READ_EVERY_MS,
    ...(keepPrevious ? { placeholderData: keepPreviousData } : {}),
  })
  const reading = q.isFetching
  const own = q.data !== undefined && !q.isPlaceholderData

  // The query forgets why a first read failed when it is made again; the page does not, until there is an answer.
  const [failed, setFailed] = useState<{ name: string; error: Error } | null>(null)
  if (q.error && failed?.error !== q.error) setFailed({ name, error: q.error })
  const error = q.error ?? (!own && reading && failed?.name === name ? failed.error : null)

  // Nor does it say when an earlier key's answer was read, or keep it once this key's read has failed. A refusal is the answer to what is
  // asked now and takes its place; no answer at all takes nothing (D122).
  const [last, setLast] = useState<{ key: QueryKey; data: T; at: number } | null>(null)
  if (own && (last?.at !== q.dataUpdatedAt || last.data !== q.data)) setLast({ key, data: q.data!, at: q.dataUpdatedAt })
  const kept = keepPrevious && !own && error !== null && errorKind(error) === 'network' ? last : null

  const [asked, setAsked] = useState(false)
  if (asked && !reading) setAsked(false)

  useReadAgain(() => void q.refetch({ cancelRefetch: false }), reading, {
    // Not before there was an answer or a failure: a first read waits for `enabled`, and one that was cancelled for a person.
    every: enabled && (own || error) ? every : null,
    endedAt: Math.max(own ? q.dataUpdatedAt : 0, q.errorUpdatedAt),
    error,
  })

  const { refetch } = q
  const ask = useCallback(() => {
    void refetch()
    setAsked(true)
  }, [refetch])
  const latest = useRef(key)
  latest.current = key
  const cancel = useCallback(() => void queryClient.cancelQueries({ queryKey: latest.current, exact: true }), [queryClient])

  const data = own || !error ? q.data : kept?.data
  return {
    data,
    previous: data !== undefined && !own,
    of: own || !last ? key : last.key,
    at: fromDevice(own ? q.dataUpdatedAt : (last?.at ?? 0)),
    error,
    waiting: reading && (asked || (!own && !error)),
    cancelled: enabled && !reading && !own && !error,
    ask,
    cancel,
  }
}
