import type { MapStage } from '../../useHostStatus'
import type { KeyPreset } from '../../useSettings'

/**
 * The onboarding's words, in English and Simplified Chinese (by the game's codes: `locale/<code>` in
 * its archives). It speaks the game's language, as WestPlay does in the cab; before the game was ever
 * started, Windows' ([`languageOf`]); English for a language the game doesn't have. Where the onboarding
 * names something in the game (its Mod Manager, its question about advanced SDK features, its OK button),
 * it uses the game's own words for it in that language, from the game's `localization.sui`
 * (`mod_browser_t`, `sdk_warning`, `ok`).
 *
 */

/** A note: its first words in bold, then the rest. Also a banner on the screen: its title, then a line. */
export interface Note {
  title: string
  text: string
}

/** A count's words by the language's plural category (`{n}`: the count); `other` is always there. */
export type Plural = Partial<Record<Intl.LDMLPluralRule, string>> & { other: string }

export interface Words {
  /** BCP 47: plural rules, numbers, lists, and `lang` (text set in capitals follows the language's rules). */
  locale: string
  back: string
  continue: string
  welcome: {
    title: string
    sub: string
    start: string
  }
  /** A game install, in a line: "Version 1.61.1.9 · Steam · 34 DLCs". */
  summary: {
    /** `{version}` */
    version: string
    versionUnknown: string
    steam: string
    installed: string
    chosen: string
    dlcs: Plural
  }
  game: {
    title: string
    /** With both games found. */
    titleBoth: string
    titleMissing: string
    found: string
    /** Both games found (each set up, one after the other). */
    foundBoth: string
    foundMany: string
    missing: string
    chooseAnother: string
    chooseFolder: string
    /** Windows' folder picker's title. */
    picker: string
    /** The banner when there's no game yet (its title is `titleMissing`). */
    bannerMissing: string
    notTheGame: string
    gameGone: string
    closeToGoOn: Note
  }
  check: {
    looking: string
    lookingSub: string
    /** Banners. */
    checking: string
    checked: string
    notYet: string
    title: string
    titleNotYet: string
    cantInstall: string
    version: string
    unknown: string
    dlcs: string
    mapDlcs: string
    noMapDlcs: string
    untested: string
    /** Another CarPlay app in the game (YMN One), which takes the trucks' GPS screens: to be removed. */
    otherCarPlay: { title: string; text: string }
    trucks: string
    truckNotYet: string
    /** Under the trucks: why only these (WestPlay is on the trucks that have CarPlay in real life). */
    otherTrucks: string
    notInMods: string
    notInGame: string
    /** The trucks' names that have words in them; the others are names alone. */
    scania7: string
    scaniaSmartDash: string
    /** The tablet's row: any truck, with WestPlay's tablet (a dashboard toy, its name in the game's shop). */
    anyTruckTablet: string
    profiles: string
    profileCount: Plural
    noProfiles: string
    noProfilesDetail: string
    baseMap: string
    /** `{map}` with `{mods}` */
    withMods: string
    unreadable: Plural
    mapNote: string
  }
  install: {
    title: string
    titleDone: string
    sub: string
    install: string
    tryAgain: string
    asAdministrator: string
    plugin: string
    pluginDetail: string
    banners: {
      /** Its line is the plugin's name (`plugin`). */
      installing: { title: string }
      done: Note
      permission: Note
      inUse: Note
      failed: Note
      /** Its line is what the plugin does (`pluginDetail`). */
      ready: { title: string }
    }
    closeToInstall: Note
    inUse: Note
    needsAdministrator: Note
    declined: Note
    pluginFailed: string
    modFailed: string
    noPlugin: string
    noDocuments: string
  }
  /** The step before installing: whether the maps are prepared faster (every processor thread, up to 80% of the
   * memory), and the box saying the page was read. */
  speed: {
    title: string
    sub: string
    confirm: string
  }
  map: {
    title: string
    titleReady: string
    sub: string
    banners: {
      /** Its line is the percentage. */
      building: string
      ready: Note
      waiting: Note
      failed: Note
      getting: string
    }
    waiting: Note
    /** What the map's build is doing, as it does it (`now`) and once it's done (`done`). */
    stages: Record<MapStage, { now: string; done: string }>
  }
  controls: {
    title: string
    sub: string
    keys: Record<KeyPreset, string>
    /** The keys' own labels, as on the language's keyboards. */
    alt: string
    ctrl: string
  }
  accounts: {
    title: string
    sub: string
    signIn: string
    signOut: string
    signedIn: string
    notSignedIn: string
    finishInWindow: string
    notNow: string
    signingIn: Note
  }
  /** Spotify's sign-in step (its buttons and states are `accounts`'). */
  spotify: {
    title: string
    sub: string
    finishInWindow: string
    signingIn: Note
  }
  /** Apple Music's sign-in step, as Spotify's. */
  appleMusic: {
    title: string
    sub: string
    finishInWindow: string
    signingIn: Note
  }
  launch: {
    title: string
    done: string
    steps: [Note, Note, Note]
  }
}

const WORDS: Record<string, Words> = Object.fromEntries(
  Object.entries(import.meta.glob<Words>('./[a-z][a-z]_[a-z][a-z].ts', { eager: true, import: 'words' })).map(
    ([path, words]) => [path.slice(2, -3), words],
  ),
)

/** The game's language codes, for a language Windows shows (BCP 47). */
const BY_LANGUAGE: Record<string, string> = {
  zh: 'zh_cn',
  en: 'en_us',
}

/** The game's code for the first of `tags` (Windows' languages, most preferred first) it has; `en_us`
 * otherwise. */
export function languageOf(tags: readonly string[]): string {
  for (const tag of tags) {
    const known = BY_LANGUAGE[tag.split('-')[0].toLowerCase()]
    if (known && WORDS[known]) return known
  }
  return 'en_us'
}

/** The language WestPlay speaks here: the one the player chose (Setup), or the game's (`game`, the one its
 * `config.cfg` was last set to), or Windows' for a game never started. */
export function chosenLanguage(chosen: string | null | undefined, game: string | null): string {
  if (chosen && WORDS[chosen]) return chosen
  if (game && WORDS[game]) return game
  return languageOf(navigator.languages)
}

/** The words in the game's language `code` (English for one without). */
export function wordsFor(code: string): Words {
  return WORDS[code] ?? WORDS.en_us
}

/** The languages there are words for. */
export function languages(): string[] {
  return Object.keys(WORDS).sort()
}

/** `template` with each `{name}` filled in. */
export function fill(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (whole, name: string) => (name in values ? String(values[name]) : whole))
}

const pluralRulesCache = new Map<string, Intl.PluralRules>()
const numberFormatCache = new Map<string, Intl.NumberFormat>()
const percentFormatCache = new Map<string, Intl.NumberFormat>()
const listFormatCache = new Map<string, Intl.ListFormat>()

function pluralRulesFor(locale: string): Intl.PluralRules {
  let rules = pluralRulesCache.get(locale)
  if (!rules) {
    rules = new Intl.PluralRules(locale)
    pluralRulesCache.set(locale, rules)
  }
  return rules
}

function numberFormatFor(locale: string): Intl.NumberFormat {
  let formatter = numberFormatCache.get(locale)
  if (!formatter) {
    formatter = new Intl.NumberFormat(locale)
    numberFormatCache.set(locale, formatter)
  }
  return formatter
}

function percentFormatFor(locale: string): Intl.NumberFormat {
  let formatter = percentFormatCache.get(locale)
  if (!formatter) {
    formatter = new Intl.NumberFormat(locale, { style: 'percent' })
    percentFormatCache.set(locale, formatter)
  }
  return formatter
}

function listFormatFor(locale: string): Intl.ListFormat {
  let formatter = listFormatCache.get(locale)
  if (!formatter) {
    formatter = new Intl.ListFormat(locale, { style: 'long', type: 'conjunction' })
    listFormatCache.set(locale, formatter)
  }
  return formatter
}

/** `count` in words, by the language's plural rules. */
export function count(words: Words, plural: Plural, n: number): string {
  const form = plural[pluralRulesFor(words.locale).select(n)] ?? plural.other
  return fill(form, { n: numberFormatFor(words.locale).format(n) })
}

/** Names in a list, as the language writes one ("A, B and C"). */
export function list(words: Words, names: string[]): string {
  return listFormatFor(words.locale).format(names)
}

export function percent(words: Words, done: number): string {
  return percentFormatFor(words.locale).format(done)
}
