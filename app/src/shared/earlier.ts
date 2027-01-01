import { useEffect, useSyncExternalStore } from 'react'

/** Whether the page on screen shows something it has read: only then can the shell say, while nothing is read, that "what you see is from before". */
let showing = 0
const listeners = new Set<() => void>()
const change = (by: number) => {
  showing += by
  for (const fn of [...listeners]) fn()
}

/** A page says it while `has` is true. */
export function useHasEarlier(has: boolean): void {
  useEffect(() => {
    if (!has) return
    change(1)
    return () => change(-1)
  }, [has])
}

const any = () => showing > 0
export const useAnyEarlier = (): boolean =>
  useSyncExternalStore(
    (fn) => {
      listeners.add(fn)
      return () => void listeners.delete(fn)
    },
    any,
    any,
  )
