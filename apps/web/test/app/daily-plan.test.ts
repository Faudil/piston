import { describe, expect, it } from 'vitest'
import type { Application, ApplicationStatus, JobOffer } from '@piston/shared'
import {
  buildPlanTasks,
  DAILY_TARGET,
  doneToday,
  isDayDone,
  weeklyWins,
} from '../../app/utils/daily-plan'

const now = new Date(2026, 11, 14, 15, 0) // 14 Dec 2026, 15:00 local
const daysAgo = (days: number, hour = 9) => new Date(2026, 11, 14 - days, hour, 0).toISOString()

function application(
  id: string,
  status: ApplicationStatus,
  at: string,
  extra: Partial<Application> = {},
): Application {
  return {
    id,
    status,
    updatedAt: at,
    statusHistory: [{ status, at }],
    outcome: null,
    ...extra,
  } as Application
}

const offer = (createdAt: string) => ({ createdAt }) as JobOffer

describe('buildPlanTasks', () => {
  it('lists ready applications, then follow-ups, then interviews, at most three', () => {
    const tasks = buildPlanTasks(
      [
        application('i', 'interview', daysAgo(1)),
        application('f', 'sent', daysAgo(12)),
        application('s2', 'to_send', daysAgo(2)),
        application('s1', 'to_send', daysAgo(5)),
      ],
      now,
    )
    expect(tasks.map((t) => t.id)).toEqual(['send-s1', 'send-s2', 'follow-f'])
  })

  it('ignores recent sent applications and closed ones', () => {
    const tasks = buildPlanTasks(
      [application('a', 'sent', daysAgo(2)), application('b', 'closed', daysAgo(30))],
      now,
    )
    expect(tasks).toEqual([])
  })
})

describe('day done', () => {
  it('counts moves and offers added today only', () => {
    const apps = [application('a', 'sent', daysAgo(0, 8)), application('b', 'sent', daysAgo(1, 8))]
    expect(doneToday(apps, [offer(daysAgo(0, 10)), offer(daysAgo(3))], now)).toBe(2)
  })

  it('is done after the target, or when nothing is left after some action', () => {
    expect(isDayDone(DAILY_TARGET, [{} as never])).toBe(true)
    expect(isDayDone(1, [])).toBe(true)
    expect(isDayDone(0, [])).toBe(false)
    expect(isDayDone(1, [{} as never])).toBe(false)
  })
})

describe('weeklyWins', () => {
  it('keeps what moved forward this week and leaves out zeros and refusals', () => {
    const wins = weeklyWins(
      [
        application('a', 'sent', daysAgo(2)),
        application('b', 'sent', daysAgo(20)),
        application('c', 'closed', daysAgo(1), { outcome: 'rejected' }),
      ],
      [offer(daysAgo(1))],
      now,
    )
    expect(wins.map((w) => [w.key, w.count])).toEqual([
      ['sent', 1],
      ['offers', 1],
    ])
  })
})
