<script setup lang="ts">
import {
  applicationStatusLabels,
  type Application,
  type CvDocumentSummary,
  type Generation,
  type JobOffer,
  type Paginated,
  type Resume,
} from '@piston/shared'

useSeoMeta({ title: 'Accueil' })

const { user } = useUserSession()
const { webSearch } = useFeatures()

// The CV card shows the default profile: the one used when nothing else is chosen.
const { profiles, defaultProfile } = await useResumeProfiles()

// Failed calls fall back to empty data (`default`) so the dashboard never crashes.
const [
  { data: resumes },
  { data: reviews },
  { data: applications },
  { data: offers },
  { data: cvDocuments },
] = await Promise.all([
  useFetch<Resume[]>('/api/resumes', {
    query: computed(() => ({ profileId: defaultProfile.value?.id })),
    default: () => [],
  }),
  useFetch<Paginated<Generation<'resume_review'>>>('/api/generations', {
    query: computed(() => ({
      kind: 'resume_review',
      pageSize: 1,
      profileId: defaultProfile.value?.id,
    })),
  }),
  useFetch<Application[]>('/api/applications', { default: () => [] }),
  useFetch<JobOffer[]>('/api/offers', { default: () => [] }),
  useFetch<CvDocumentSummary[]>('/api/cv-documents', { default: () => [] }),
])

const firstName = computed(() => user.value?.displayName.trim().split(/\s+/)[0] ?? '')
const currentResume = computed(() => resumes.value.find((r) => r.isCurrent))
const lastReview = computed(() => reviews.value?.items[0])
/** Older reviews have no ATS score: the indicator is hidden for them. */
const atsScore = computed(() => lastReview.value?.output.ats?.score)

const scoreLabels = {
  lisibilite: 'Lisibilité',
  impact: 'Impact',
  motsCles: 'Mots-clés',
  coherence: 'Cohérence',
} as const

/** Average of the four review scores, rounded to one decimal. */
const reviewAverage = computed(() => {
  const scores = lastReview.value?.output.scores
  if (!scores) return null
  const values = Object.values(scores).filter((v): v is number => typeof v === 'number')
  return values.length
    ? Math.round((values.reduce((a, b) => a + b, 0) / values.length) * 10) / 10
    : null
})

const openApplications = computed(() => applications.value.filter((a) => a.status !== 'closed'))
const stats = computed(() => [
  { label: 'Offres', value: offers.value.length, icon: 'i-lucide-briefcase', to: '/offres' },
  {
    label: 'En cours',
    value: openApplications.value.length,
    icon: 'i-lucide-kanban',
    to: '/candidatures',
  },
  {
    label: 'Entretiens',
    value: applications.value.filter((a) => a.status === 'interview').length,
    icon: 'i-lucide-messages-square',
    to: '/candidatures',
  },
])

const { nextStep, progress } = useDashboardNextStep({
  currentResume,
  lastReview,
  offers,
  applications,
  cvDocuments,
})

// --- Daily plan, wins and quiet mode -------------------------------------------
// « Today » is the browser's day: until hydration the server's clock is not
// trusted, so nothing is counted as done yet (no mismatch at render).
const { quiet } = useQuietMode()
const hydrated = useHydrated()
const now = ref(new Date())
onMounted(() => (now.value = new Date()))

const planTasks = computed(() => buildPlanTasks(applications.value, now.value))
const doneCount = computed(() =>
  hydrated.value ? doneToday(applications.value, offers.value, now.value) : 0,
)
const dayDone = computed(() => !progress.value && isDayDone(doneCount.value, planTasks.value))
const keepGoing = ref(false)
const wins = computed(() =>
  hydrated.value ? weeklyWins(applications.value, offers.value, now.value) : [],
)

const planCopy = {
  send: {
    icon: 'i-lucide-send',
    label: 'Envoyer',
    to: (a: Application) => `/offres/${a.offer.id}`,
  },
  follow_up: {
    icon: 'i-lucide-bell-ring',
    label: 'Relancer',
    to: (a: Application) => `/candidatures?candidature=${a.id}`,
  },
  interview: {
    icon: 'i-lucide-messages-square',
    label: 'Préparer l’entretien',
    to: (a: Application) => `/offres/${a.offer.id}`,
  },
} as const
const taskTitle = (a: Application) =>
  a.offer.company ? `${a.offer.title} · ${a.offer.company}` : a.offer.title
</script>

<template>
  <AppPage
    :title="firstName ? `Bonjour ${firstName}` : 'Bonjour'"
    description="Un pas après l'autre : voici où tu en es et ce que tu peux faire maintenant."
  >
    <template #actions>
      <UButton
        :label="quiet ? 'Quitter le mode calme' : 'Mode calme'"
        :icon="quiet ? 'i-lucide-eye' : 'i-lucide-eye-off'"
        color="neutral"
        variant="ghost"
        size="sm"
        :aria-pressed="quiet"
        @click="quiet = !quiet"
      />
    </template>

    <div class="space-y-8">
      <!-- Next step: the one card that stands out. -->
      <section
        v-if="progress || (!planTasks.length && !dayDone)"
        aria-labelledby="next-step"
        class="relative overflow-hidden rounded-3xl bg-neutral-900 p-6 text-white shadow-lg sm:p-8 dark:bg-neutral-800"
      >
        <div
          class="pointer-events-none absolute -top-20 -right-16 size-72 rounded-full bg-piston-500/30 blur-3xl"
          aria-hidden="true"
        />
        <div class="relative flex flex-col gap-5 sm:flex-row sm:items-center">
          <span class="grid size-12 shrink-0 place-items-center rounded-2xl bg-white/10">
            <UIcon :name="nextStep.icon" class="size-6 text-piston-300" />
          </span>
          <div class="min-w-0 flex-1 space-y-1">
            <p
              v-if="progress"
              class="flex items-center gap-3 text-xs font-semibold tracking-wider text-piston-300 uppercase"
            >
              Premiers pas · {{ progress.current }} sur {{ progress.total }}
              <span class="flex gap-1" aria-hidden="true">
                <span
                  v-for="(done, index) in progress.steps"
                  :key="index"
                  class="h-1 w-5 rounded-full"
                  :class="done ? 'bg-piston-400' : 'bg-white/15'"
                />
              </span>
            </p>
            <p v-else class="text-xs font-semibold tracking-wider text-piston-300 uppercase">
              Prochaine étape
            </p>
            <h2 id="next-step" class="font-display text-2xl font-medium text-balance">
              {{ nextStep.title }}
            </h2>
            <p class="text-pretty text-neutral-300">{{ nextStep.text }}</p>
          </div>
          <UButton
            v-bind="nextStep.action"
            size="xl"
            color="primary"
            class="justify-center sm:self-center"
          />
        </div>
      </section>
      <!-- Daily plan: at most three things, and a clear end to the day. -->
      <section
        v-else-if="dayDone && !keepGoing"
        aria-labelledby="day-done"
        class="rounded-3xl border border-default bg-default p-6 shadow-xs sm:p-8"
      >
        <h2 id="day-done" class="font-display text-2xl font-medium text-balance">
          C’est tout pour aujourd’hui
        </h2>
        <p class="mt-1 text-pretty text-toned">
          Le reste peut attendre demain. Tu retrouveras ton plan ici.
        </p>
        <UButton
          v-if="planTasks.length"
          label="Continuer quand même"
          color="neutral"
          variant="link"
          class="mt-3 px-0"
          @click="keepGoing = true"
        />
      </section>
      <section
        v-else
        aria-labelledby="daily-plan"
        class="rounded-3xl bg-neutral-900 p-6 text-white shadow-lg sm:p-8 dark:bg-neutral-800"
      >
        <p class="text-xs font-semibold tracking-wider text-piston-300 uppercase">
          Au programme aujourd’hui
        </p>
        <h2 id="daily-plan" class="sr-only">Plan du jour</h2>
        <ul class="mt-3 divide-y divide-white/10">
          <li v-for="task in planTasks" :key="task.id">
            <NuxtLink
              :to="planCopy[task.kind].to(task.application)"
              class="flex items-center gap-3 py-3 focus-visible:outline-2 focus-visible:outline-piston-300"
            >
              <UIcon :name="planCopy[task.kind].icon" class="size-5 shrink-0 text-piston-300" />
              <span class="min-w-0 flex-1">
                <span class="block text-sm text-neutral-300">{{ planCopy[task.kind].label }}</span>
                <span class="block truncate font-medium">{{ taskTitle(task.application) }}</span>
              </span>
              <UIcon name="i-lucide-arrow-right" class="size-4 shrink-0 text-neutral-400" />
            </NuxtLink>
          </li>
        </ul>
      </section>

      <!-- This week: what moved forward. Nothing is shown when nothing did. -->
      <section v-if="!quiet && wins.length" aria-labelledby="wins">
        <h2 id="wins" class="mb-2 text-sm font-semibold text-highlighted">Cette semaine</h2>
        <ul class="flex flex-wrap gap-2">
          <li
            v-for="win in wins"
            :key="win.key"
            class="flex items-center gap-2 rounded-full border border-default bg-default px-3 py-1.5 text-sm"
          >
            <UIcon :name="win.icon" class="size-4 text-primary" />
            {{ win.count }} {{ win.count > 1 ? win.plural : win.singular }}
          </li>
        </ul>
      </section>

      <!-- Compact stats. -->
      <ul v-if="!quiet" class="grid grid-cols-3 gap-3">
        <li v-for="stat in stats" :key="stat.label">
          <NuxtLink
            :to="stat.to"
            class="flex h-full flex-col gap-1 rounded-2xl border border-default bg-default p-4 shadow-xs transition hover:border-primary/40 focus-visible:outline-2 focus-visible:outline-primary"
          >
            <UIcon :name="stat.icon" class="size-5 text-primary" />
            <span class="font-display text-3xl font-semibold text-highlighted">{{
              stat.value
            }}</span>
            <span class="text-xs font-medium text-muted sm:text-sm">{{ stat.label }}</span>
          </NuxtLink>
        </li>
      </ul>

      <!-- Opt-in: shows an explanation and a switch until the user turns it on. -->
      <DailyPicks v-if="webSearch" />

      <div class="grid gap-4 lg:grid-cols-2">
        <UCard :ui="{ body: 'flex h-full flex-col gap-4' }">
          <div class="flex items-center justify-between gap-2">
            <h2 class="font-semibold text-highlighted">
              Mon CV
              <span v-if="profiles.length > 1 && defaultProfile" class="font-normal text-muted">
                · {{ defaultProfile.name }}
              </span>
            </h2>
            <UButton
              :to="defaultProfile ? `/cv?profil=${defaultProfile.id}` : '/cv'"
              label="Gérer"
              color="neutral"
              variant="link"
              size="sm"
            />
          </div>
          <template v-if="currentResume">
            <div class="flex items-center gap-4">
              <ScoreRing
                v-if="reviewAverage !== null && !quiet"
                :value="reviewAverage"
                :max="10"
                label="Note moyenne de la dernière critique"
              />
              <span
                v-else
                class="grid size-20 shrink-0 place-items-center rounded-full bg-elevated"
                aria-hidden="true"
              >
                <UIcon name="i-lucide-file-user" class="size-7 text-muted" />
              </span>
              <div class="min-w-0">
                <p class="truncate font-medium text-highlighted">{{ currentResume.title }}</p>
                <p class="text-sm text-muted">
                  Ajouté le {{ formatDate(currentResume.createdAt, 'long') }}
                </p>
                <p v-if="lastReview" class="text-sm text-muted">
                  Critiqué le {{ formatDate(lastReview.createdAt, 'long') }}
                </p>
                <p v-if="profiles.length > 1" class="text-sm text-muted">
                  Profil par défaut parmi
                  <ULink to="/cv" class="underline">{{ profiles.length }} profils</ULink>
                </p>
              </div>
            </div>
            <dl
              v-if="lastReview && !quiet"
              class="grid gap-2 border-t border-default pt-4"
              :class="atsScore !== undefined ? 'grid-cols-5' : 'grid-cols-4'"
            >
              <div v-for="(label, key) in scoreLabels" :key="key" class="text-center">
                <dt class="truncate text-xs text-muted">{{ label }}</dt>
                <dd class="font-display text-lg font-semibold text-highlighted">
                  {{ lastReview.output.scores?.[key] ?? '–' }}
                </dd>
              </div>
              <div v-if="atsScore !== undefined" class="text-center">
                <dt class="truncate text-xs text-muted">
                  <abbr title="Compatibilité avec les logiciels de tri des candidatures">ATS</abbr>
                </dt>
                <dd class="font-display text-lg font-semibold text-highlighted">
                  {{ atsScore }}<span class="text-xs font-normal text-muted">/100</span>
                </dd>
              </div>
            </dl>
          </template>
          <UEmpty
            v-else
            icon="i-lucide-file-user"
            title="Pas encore de CV"
            description="Colle son texte ou importe un PDF."
            variant="naked"
            size="sm"
            :actions="[{ label: 'Ajouter mon CV', to: '/cv', size: 'sm' }]"
          />
        </UCard>

        <UCard v-if="webSearch" :ui="{ body: 'flex h-full flex-col gap-4' }">
          <div class="flex items-center gap-3">
            <span class="grid size-10 place-items-center rounded-xl bg-primary/10">
              <UIcon name="i-lucide-search" class="size-5 text-primary" />
            </span>
            <div>
              <h2 class="font-semibold text-highlighted">Chercher des offres</h2>
              <p class="text-sm text-muted">Les annonces récentes des sites d'emploi.</p>
            </div>
          </div>
          <p class="flex-1 text-sm text-pretty text-toned">
            Lance une recherche par poste et par lieu, puis importe une annonce en un clic pour
            l'analyser.
          </p>
          <UButton
            to="/pistes"
            label="Lancer une recherche"
            trailing-icon="i-lucide-arrow-right"
            color="neutral"
            variant="outline"
            class="self-start"
          />
        </UCard>

        <UCard :ui="{ body: 'flex h-full flex-col gap-3' }" :class="{ 'lg:col-span-2': webSearch }">
          <div class="flex items-center justify-between gap-2">
            <h2 class="font-semibold text-highlighted">Candidatures en cours</h2>
            <UButton
              to="/candidatures"
              label="Tout voir"
              color="neutral"
              variant="link"
              size="sm"
            />
          </div>
          <ul v-if="openApplications.length" class="-mx-2 divide-y divide-default">
            <li v-for="application in openApplications.slice(0, 5)" :key="application.id">
              <NuxtLink
                :to="`/offres/${application.offer.id}`"
                class="flex items-center gap-3 rounded-lg px-2 py-2.5 hover:bg-elevated/60 focus-visible:outline-2 focus-visible:outline-primary"
              >
                <span
                  class="size-2 shrink-0 rounded-full"
                  :class="statusStyles[application.status].dot"
                  aria-hidden="true"
                />
                <span class="min-w-0 flex-1 truncate text-sm">
                  <span class="font-medium text-highlighted">{{ application.offer.title }}</span>
                  <span v-if="application.offer.company" class="text-muted">
                    · {{ application.offer.company }}
                  </span>
                </span>
                <UBadge
                  :label="applicationStatusLabels[application.status]"
                  :color="statusStyles[application.status].color"
                  variant="subtle"
                  size="sm"
                />
              </NuxtLink>
            </li>
          </ul>
          <UEmpty
            v-else
            icon="i-lucide-kanban"
            title="Aucune candidature en cours"
            description="Ajoute une offre à tes candidatures pour la suivre étape par étape."
            variant="naked"
            size="sm"
            :actions="[
              {
                label: 'Voir mes offres',
                to: '/offres',
                size: 'sm',
                color: 'neutral',
                variant: 'outline',
              },
            ]"
          />
        </UCard>
      </div>
    </div>
  </AppPage>
</template>
