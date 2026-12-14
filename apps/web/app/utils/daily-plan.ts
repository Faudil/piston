import type { Application, ApplicationStatus, JobOffer } from '@piston/shared'

/**
 * The calm daily plan and the weekly wins, derived from data the dashboard
 * already fetched. Pure functions: « today » and « this week » are given by
 * the caller, so they follow the browser's clock and are easy to test.
 */

/** Tasks shown at once, and actions after which the day counts as done. */
export const DAILY_TARGET = 3
/** Days after which a sent application deserves a follow-up. */
export const FOLLOW_UP_AFTER_DAYS = 10

const DAY_MS = 24 * 3_600_000

export type PlanKind = 'send' | 'follow_up' | 'interview'

export interface PlanTask {
  id: string
  kind: PlanKind
  application: Application
}

const lastChange = (application: Application) =>
  application.statusHistory.at(-1)?.at ?? application.updatedAt

/** Start of the calendar day (local time) containing `now`. */
export function startOfDay(now: Date): Date {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate())
}

/** Every status change of the user, flattened. */
function changes(applications: Application[]) {
  return applications.flatMap((application) =>
    application.statusHistory.map((change) => ({
      status: change.status as ApplicationStatus,
      time: new Date(change.at).getTime(),
    })),
  )
}

/**
 * What can be done now, most useful first, at most DAILY_TARGET tasks:
 * applications ready to send (oldest first), sent ones that wait for a
 * follow-up, then interviews to prepare. Closed applications never appear.
 */
export function buildPlanTasks(applications: Application[], now: Date): PlanTask[] {
  const staleBefore = now.getTime() - FOLLOW_UP_AFTER_DAYS * DAY_MS
  const oldestFirst = (a: Application, b: Application) => lastChange(a).localeCompare(lastChange(b))

  const toSend = applications.filter((a) => a.status === 'to_send').sort(oldestFirst)
  const toFollowUp = applications
    .filter(
      (a) =>
        a.status === 'follow_up' ||
        (a.status === 'sent' && new Date(lastChange(a)).getTime() < staleBefore),
    )
    .sort(oldestFirst)
  const interviews = applications.filter((a) => a.status === 'interview').sort(oldestFirst)

  return [
    ...toSend.map((application): PlanTask => ({
      id: `send-${application.id}`,
      kind: 'send',
      application,
    })),
    ...toFollowUp.map((application): PlanTask => ({
      id: `follow-${application.id}`,
      kind: 'follow_up',
      application,
    })),
    ...interviews.map((application): PlanTask => ({
      id: `interview-${application.id}`,
      kind: 'interview',
      application,
    })),
  ].slice(0, DAILY_TARGET)
}

/**
 * Things the user did today: applications moved to a new column, offers added.
 * The day is « done » once there are DAILY_TARGET of them, or when nothing is
 * left in the plan after at least one.
 */
export function doneToday(applications: Application[], offers: JobOffer[], now: Date): number {
  const since = startOfDay(now).getTime()
  const moved = changes(applications).filter((c) => c.time >= since).length
  const added = offers.filter((o) => new Date(o.createdAt).getTime() >= since).length
  return moved + added
}

export function isDayDone(done: number, tasks: PlanTask[]): boolean {
  return done >= DAILY_TARGET || (done > 0 && tasks.length === 0)
}

export interface Win {
  key: string
  icon: string
  count: number
  singular: string
  plural: string
}

/**
 * What the user got done over the last 7 days. Only things that moved
 * forward are counted, and a zero is left out: the card shows nothing rather
 * than an empty tally. Refusals are deliberately not counted.
 */
export function weeklyWins(applications: Application[], offers: JobOffer[], now: Date): Win[] {
  const since = now.getTime() - 7 * DAY_MS
  const recent = changes(applications).filter((c) => c.time >= since)
  const countStatus = (status: ApplicationStatus) =>
    recent.filter((c) => c.status === status).length

  const wins: Win[] = [
    {
      key: 'sent',
      icon: 'i-lucide-send',
      count: countStatus('sent'),
      singular: 'candidature envoyée',
      plural: 'candidatures envoyées',
    },
    {
      key: 'interview',
      icon: 'i-lucide-messages-square',
      count: countStatus('interview'),
      singular: 'entretien obtenu',
      plural: 'entretiens obtenus',
    },
    {
      key: 'offers',
      icon: 'i-lucide-briefcase',
      count: offers.filter((o) => new Date(o.createdAt).getTime() >= since).length,
      singular: 'offre ajoutée',
      plural: 'offres ajoutées',
    },
    {
      key: 'accepted',
      icon: 'i-lucide-party-popper',
      count: applications.filter(
        (a) => a.outcome === 'accepted' && new Date(a.updatedAt).getTime() >= since,
      ).length,
      singular: 'proposition acceptée',
      plural: 'propositions acceptées',
    },
  ]
  return wins.filter((win) => win.count > 0)
}
