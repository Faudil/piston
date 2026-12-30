<script setup lang="ts">
import type {
  DailyPick,
  DailyPickFeedbackBody,
  DailyPickFeedbackResponse,
  DailyPickProblem,
  DailyPicksResponse,
} from '@piston/shared'
import type { DropdownMenuItem } from '@nuxt/ui'

/**
 * « Offres du jour »: up to three job ads a day picked against the resume.
 * Opt-in: until the user turns it on, this card only explains it and nothing
 * is searched. Picks are usually prepared in the morning; fetched on the
 * client after the page shows anyway, since a visit before that runs a search.
 */

/** Same key as JobSearch.vue: the city the user last searched in. */
const LOCATION_KEY = 'piston:job-search-location'

const toast = useToast()
const data = ref<DailyPicksResponse | null>(null)
const pending = ref(false)
const busy = ref<'toggle' | 'more' | null>(null)
const error = ref<string | null>(null)

function savedLocation(): string | undefined {
  try {
    return localStorage.getItem(LOCATION_KEY)?.trim() || undefined
  } catch {
    return undefined
  }
}

async function load() {
  pending.value = true
  error.value = null
  try {
    data.value = await $fetch<DailyPicksResponse>('/api/daily-picks', {
      query: { location: savedLocation() },
    })
  } catch (err) {
    error.value = apiErrorMessage(err, "Les offres du jour n'ont pas pu être chargées.")
  } finally {
    pending.value = false
  }
}
onMounted(load)

const emptyOff: DailyPicksResponse = {
  enabled: false,
  state: 'off',
  picks: [],
  queries: [],
  canRefresh: false,
}

async function setEnabled(enabled: boolean) {
  busy.value = 'toggle'
  try {
    await $fetch('/api/daily-picks/settings', { method: 'PATCH', body: { enabled } })
    if (enabled) await load()
    else data.value = { ...emptyOff }
  } catch (err) {
    toast.add({ title: apiErrorMessage(err, 'Le réglage n’a pas été enregistré.'), color: 'error' })
  } finally {
    busy.value = null
  }
}

async function more() {
  busy.value = 'more'
  try {
    data.value = await $fetch<DailyPicksResponse>('/api/daily-picks/more', {
      method: 'POST',
      query: { location: savedLocation() },
    })
  } catch (err) {
    toast.add({ title: apiErrorMessage(err, 'La recherche n’a pas abouti.'), color: 'neutral' })
  } finally {
    busy.value = null
  }
}

/**
 * Records what the user said about a pick and takes it off the list. « J'ai
 * postulé » adds it to the tracked applications; the toast links there.
 */
async function answer(pick: DailyPick, body: DailyPickFeedbackBody) {
  if (!data.value) return
  const before = data.value.picks
  data.value.picks = before.filter((p) => p.id !== pick.id)
  try {
    await $fetch<DailyPickFeedbackResponse>(`/api/daily-picks/${pick.id}/feedback`, {
      method: 'POST',
      body,
    })
    if (body.feedback === 'applied') {
      toast.add({
        title: 'Ajoutée à tes candidatures, comme envoyée.',
        actions: [{ label: 'Voir', to: '/candidatures', color: 'neutral', variant: 'outline' }],
      })
    } else if (body.feedback === 'problem') {
      toast.add({ title: 'Merci, cette offre ne sera plus proposée.', color: 'neutral' })
    }
  } catch (err) {
    data.value.picks = before
    toast.add({
      title: apiErrorMessage(err, 'Ta réponse n’a pas été enregistrée.'),
      color: 'error',
    })
  }
}

const problemLabels: Record<DailyPickProblem, string> = {
  closed: 'L’offre n’est plus en ligne',
  broken_link: 'Le lien ne marche pas',
  suspicious: 'L’annonce semble douteuse',
  other: 'Autre chose',
}
const problemItems = (pick: DailyPick): DropdownMenuItem[] =>
  (Object.keys(problemLabels) as DailyPickProblem[]).map((problem) => ({
    label: problemLabels[problem],
    onSelect: () => answer(pick, { feedback: 'problem', problem }),
  }))

const importLink = (url: string) => `/offres?new=1&url=${encodeURIComponent(url)}`
const hostname = (source: string) => source.replace(/^www\./, '')

const emptyText = computed(() => {
  switch (data.value?.state) {
    case 'no_resume':
      return 'Ajoute ton CV : les offres sont choisies à partir de lui.'
    case 'no_query':
      return 'Enregistre une offre qui t’intéresse ou lance « Pistes » : Piston saura quel poste chercher.'
    case 'unavailable':
      return 'La recherche web n’est pas configurée sur ce serveur.'
    default:
      return 'Rien de nouveau qui corresponde à ton CV aujourd’hui. Piston regarde à nouveau demain.'
  }
})
</script>

<template>
  <UCard :ui="{ body: 'flex flex-col gap-4' }">
    <div class="flex items-start justify-between gap-3">
      <div class="flex items-center gap-3">
        <span class="grid size-10 shrink-0 place-items-center rounded-xl bg-primary/10">
          <UIcon name="i-lucide-sparkles" class="size-5 text-primary" />
        </span>
        <div>
          <h2 class="font-semibold text-highlighted">Offres du jour</h2>
          <p class="text-sm text-muted">
            <template v-if="data?.queries.length">
              Choisies selon ton CV, parmi « {{ data.queries.join(' » et « ') }} ».
            </template>
            <template v-else
              >Trois annonces préparées chaque matin, choisies selon ton CV.</template
            >
          </p>
        </div>
      </div>
      <UButton
        v-if="data?.enabled"
        label="Ne plus proposer"
        color="neutral"
        variant="link"
        size="sm"
        :loading="busy === 'toggle'"
        @click="setEnabled(false)"
      />
    </div>

    <div v-if="pending && !data" class="space-y-2" aria-busy="true">
      <USkeleton v-for="i in 3" :key="i" class="h-14 w-full" />
    </div>

    <p v-else-if="error" class="text-sm text-muted">{{ error }}</p>

    <template v-else-if="data && !data.enabled">
      <p class="text-sm text-pretty text-toned">
        Chaque matin, Piston lit ton CV, cherche les annonces récentes qui y correspondent, vérifie
        qu’elles sont toujours en ligne et t’en prépare trois au plus. Rien n’est cherché tant que
        tu ne l’actives pas, ni si tu ne passes pas pendant une semaine. Tu peux l’arrêter quand tu
        veux.
      </p>
      <UButton
        label="Activer les offres du jour"
        color="neutral"
        variant="outline"
        class="self-start"
        :loading="busy === 'toggle'"
        @click="setEnabled(true)"
      />
    </template>

    <template v-else-if="data">
      <ul v-if="data.picks.length" class="-mx-2 divide-y divide-default">
        <li v-for="pick in data.picks" :key="pick.id" class="flex flex-col gap-1.5 px-2 py-3">
          <a
            :href="pick.url"
            target="_blank"
            rel="noopener noreferrer"
            class="font-medium text-highlighted hover:underline"
          >
            {{ pick.title }}
          </a>
          <p class="text-sm text-toned">{{ pick.reason }}</p>
          <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span class="text-xs text-muted">{{ hostname(pick.source) }}</span>
            <UButton
              label="J’ai postulé"
              icon="i-lucide-send"
              size="xs"
              color="neutral"
              variant="outline"
              @click="answer(pick, { feedback: 'applied' })"
            />
            <UButton
              :to="importLink(pick.url)"
              label="Importer"
              icon="i-lucide-download"
              size="xs"
              color="neutral"
              variant="ghost"
            />
            <UButton
              label="Pas pour moi"
              size="xs"
              color="neutral"
              variant="ghost"
              @click="answer(pick, { feedback: 'not_interested' })"
            />
            <UDropdownMenu :items="problemItems(pick)">
              <UButton
                label="Un problème"
                trailing-icon="i-lucide-chevron-down"
                size="xs"
                color="neutral"
                variant="ghost"
              />
            </UDropdownMenu>
          </div>
        </li>
      </ul>
      <p v-else class="text-sm text-pretty text-muted">{{ emptyText }}</p>

      <UButton
        v-if="data.state === 'ready' && data.canRefresh"
        label="D’autres offres"
        icon="i-lucide-refresh-cw"
        color="neutral"
        variant="link"
        size="sm"
        class="self-start"
        :loading="busy === 'more'"
        @click="more"
      />
    </template>
  </UCard>
</template>
