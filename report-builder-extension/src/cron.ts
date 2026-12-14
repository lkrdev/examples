export type Cadence = 'daily' | 'weekly' | 'monthly'

export const DAYS_OF_WEEK = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const

const clamp = (n: number, min: number, max: number, fallback: number) =>
  Number.isFinite(n) ? Math.min(max, Math.max(min, Math.floor(n))) : fallback

export function buildCron(input: {
  cadence: Cadence
  time: string
  dayOfWeek: number
  dayOfMonth: number
}): string {
  const [rawH, rawM] = input.time.split(':')
  const h = clamp(Number(rawH), 0, 23, 8)
  const m = clamp(Number(rawM), 0, 59, 0)
  if (input.cadence === 'daily') return `${m} ${h} * * *`
  if (input.cadence === 'weekly') return `${m} ${h} * * ${clamp(input.dayOfWeek, 0, 6, 1)}`
  return `${m} ${h} ${clamp(input.dayOfMonth, 1, 31, 1)} * *`
}

export function describeCron(crontab?: string | null): string {
  if (!crontab) return ''
  const parts = crontab.trim().split(/\s+/)
  if (parts.length !== 5) return 'Custom schedule'
  const [min, hour, dom, month, dow] = parts
  if (!/^\d+$/.test(hour) || !/^\d+$/.test(min) || month !== '*') return 'Custom schedule'
  const timeStr = `${hour.padStart(2, '0')}:${min.padStart(2, '0')}`
  if (dom === '*' && dow === '*') return `Daily at ${timeStr}`
  if (dom === '*' && /^\d+$/.test(dow)) {
    const day = DAYS_OF_WEEK[Number(dow) % 7]?.slice(0, 3)
    return day ? `Weekly · ${day} at ${timeStr}` : 'Custom schedule'
  }
  if (dow === '*' && /^\d+$/.test(dom)) return `Monthly · Day ${Number(dom)} at ${timeStr}`
  return 'Custom schedule'
}
