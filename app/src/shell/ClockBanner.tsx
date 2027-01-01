import { spanWords } from '../lib/timeInput'

/** From this difference on a person is told that their device's clock is wrong. */
export const SAY_FROM_MS = 30_000

/** "1 min ahead", "20 min behind", or null while the difference is too small to say. `skewMs` is viz's time minus the device's. Pure. */
export function wrongWords(skewMs: number): string | null {
  const off = Math.abs(skewMs)
  if (off < SAY_FROM_MS) return null
  const s = off / 1000
  // To the second below 1 min, then to the minute, from a day on to the hour.
  const unit = s < 59.5 ? 1 : s < 86_400 ? 60 : 3600
  return `${spanWords(Math.round(s / unit) * unit)} ${skewMs < 0 ? 'ahead' : 'behind'}`
}

/** The device's clock is wrong (lib/deviceClock.ts). The pages go by viz's; what the device says elsewhere does not. */
export function ClockBanner({ wrong }: { wrong: string }) {
  return (
    <div role="status" className="vz-banner" data-testid="clock-banner">
      <span className="vz-mark" data-state="warn" />
      <p>
        This device's clock is <span className="vz-qty">{wrong}</span>. The times on this page are by viz's clock instead.
      </p>
    </div>
  )
}
