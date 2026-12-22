import type { PerformanceMode, Sky } from '../../../shared/host'
import type { ReturnKind } from '../../keyboard/layouts'
import type { MapCameraMode, MapUiSize, MapZoomIntensity } from '../../maps/camera'
import type { TurnKind } from '../../maps/guidance'
import type { DestinationKind } from '../../maps/places'
import type { HomeDensity } from '../homeLayout'

/**
 * The cabin's own words, in the game's languages (by the game's codes, `tr_tr`, as the companion's words):
 * one file each, in the game's language (or the one the player chose in the companion), English (`en_us`)
 * for a language without its file. Place names on the map come from the game's own text in its language
 * (crates/mapdata locale.rs), not from here.
 */

/** A game language code (`tr_tr`, `de_de`). */
export type Language = string

export interface Strings {
  /** The language's BCP 47 tag, for dates, numbers and capitals (`tr-TR`). */
  locale: string
  /** The decimal separator: "9.4 km", "9,4 km". */
  decimal: string
  /** The trip pill: "15:40 arrival · 12 min · 9.4 km". */
  arrival: string
  /** A 12-hour time with its time of day ("2:22 PM", "ÖS 2:22"): `afternoon` from noon. */
  timeOfDay: (time: string, afternoon: boolean) => string
  minutes: (minutes: number) => string
  hours: (hours: number, minutes: string) => string
  speedLimit: (limit: number) => string
  /** Turn-by-turn. */
  now: string
  then: string
  arrive: string
  turns: Record<Exclude<TurnKind, 'roundabout'>, string>
  roundabout: (exit: number) => string
  /** Maps. */
  recentre: string
  resetZoom: string
  routeOverview: string
  returnToNavigation: string
  laneGuidance: string
  recommendedLane: string
  unavailableLane: string
  speedCamera: string
  speedLimitAhead: string
  /** The compass: turns the map north up, seen from above. */
  northUp: string
  zoomIn: string
  zoomOut: string
  /** Maps' search: its button, and the field's hint. */
  search: string
  searchPlaces: string
  close: string
  /** Standalone Maps navigation HUD, collapsible toolbar & quick popovers. */
  nav: {
    toolbarLabel: string
    overviewShort: string
    more: string
    collapse: string
    alongSearch: string
    quickStop: string
    resetView: string
    settings: string
    exit: string
    onJobShort: string
    resumeNav: string
    searchDest: string
    thenShort: string
    viewResetNotice: string
    cameraModes: Record<MapCameraMode, string>
    fuelRemaining: (distance: string) => string
    fuelLow: (distance: string) => string
    fuelInsufficient: string
    scaleLabel: (distance: string) => string
    arriveStop: (stopNumber: number) => string
    arriveStopNamed: (stopNumber: number, name: string) => string
    nextStopLabel: string
    moreStops: (more: number) => string
    stopPassedNext: (passed: string, next: string, distance: string) => string
    stopPassedToDest: (passed: string) => string
    settingsPopover: {
      title: string
      dynamicView: string
      junctionZoom: string
      zoomIntensity: string
      uiSize: string
      appearance: string
      allSettings: string
    }
  }
  /** Destinations (Maps' search): its sections, what places are (one, and the nearby lists'), the place
   * card's buttons, and how the game answered. */
  destinations: {
    favourites: string
    headquarters: string
    yourGarage: string
    findNearby: string
    /** "Find nearby" on a route: the places offered are along it. */
    alongRoute: string
    recents: string
    kinds: Record<DestinationKind, string>
    nearby: Partial<Record<DestinationKind, string>>
    straightLine: (distance: string) => string
    /** How far along the route a place is. */
    alongTheRoute: (distance: string) => string
    /** A stop added: how much longer the route is with it (the game's distance and time). */
    stopAdds: (distance: string, time: string) => string
    /** A stop added, but the game's new route doesn't pass it. */
    notOnRoute: string
    /** The routes offered before Go (Directions), by what each is planned for; while they're found. */
    plans: Record<'fastest' | 'shortest' | 'smallRoads' | 'other', string>
    finding: string
    /** Go: the route is set, but the game takes its own way there, not the one picked. */
    ownWay: string
    go: string
    addStop: string
    endRoute: string
    back: string
    noResults: string
    loading: string
    noPlaces: string
    done: Record<'go' | 'addStop' | 'end', string>
    alreadyThere: string
    full: string
    onJob: string
    noAnswer: string
    /** The game runs as administrator: WestPlay can't see its route. */
    elevated: string
    unsupported: string
    failed: string
    recommended: string
    slowerBy: (time: string) => string
    tripActions: string
    stopsCount: (count: number) => string
    jobLocked: string
    quickStops: {
      alongTitle: string
      nearbyTitle: string
      fuel: string
      rest: string
      service: string
      searching: string
      addedDistance: (name: string, distance: string) => string
      added: (name: string) => string
      noNearby: string
    }
    overviewStops: {
      title: string
      add: string
      emptyStops: string
      jobLockedBadge: string
      reorderHandle: (name: string) => string
      removeStop: (name: string) => string
      reordered: string
      removed: (name: string) => string
      grabbed: (name: string, position: number, total: number) => string
      movedTo: (name: string, position: number, total: number) => string
      dropped: (name: string, position: number, total: number) => string
      cancelled: (name: string) => string
      pendingBadge: string
      pendingHint: string
      pendingEndHint: string
      cancelChanges: string
      confirmChanges: string
      confirmEndRoute: string
      applying: string
      discarded: string
      updated: string
      previewSummary: (distance: string, time: string) => string
    }
  }
  /** The keyboard: its keys (named for screen readers where they show a symbol), and a field's clear button. */
  keyboard: {
    space: string
    returnKey: Record<ReturnKind, string>
    shift: string
    capsLock: string
    delete: string
    nextKeyboard: string
    hide: string
    clear: string
    /** Whether the player's own keyboard types into the field. */
    typingWithKeyboard: string
    pausedWhileDriving: string
    selectToType: string
  }
  /** Music. */
  nowPlaying: string
  sources: string
  previous: string
  play: string
  pause: string
  next: string
  shuffle: string
  repeat: string
  notPlaying: string
  openMusicApp: string
  nothingLoaded: string
  playing: string
  /** The Dashboard's destination widget: the job's pickup or delivery, or where the route ends. */
  delivery: string
  pickup: string
  destination: string
  mapPoint: string
  arriveBy: (time: string) => string
  late: string
  /** Days of the week, short, from Monday (the game's day 0). */
  days: readonly string[]
  /** The Dashboard's weather widget: the weather, and the weather it's turning to. */
  weather: Record<Sky, string>
  weatherTurning: Record<Sky, string>
  /** The YouTube app: the search field's hint, Home's sections and chips (each a search), what a list says
   * when it's empty or YouTube didn't answer, the live badge, and the player's words. */
  youtube: {
    search: string
    continueWatching: string
    recentSearches: string
    chips: readonly { label: string; query: string }[]
    start: string
    noResults: string
    failed: string
    tryAgain: string
    live: string
    upNext: string
    nowPlaying: string
    back: string
    volume: string
    forget: string
    fill: string
    clear: string
    fullScreen: string
    signIn: string
    signOut: string
    /** A search's results: all of them, or channels only. */
    all: string
    channels: string
    subscribe: string
    subscribed: string
    /** Playlists: a search's filter, the word under one found, and its page's button. */
    playlists: string
    playlist: string
    playAll: string
    /** The player's captions and quality, and their choices for none and YouTube's own. */
    captions: string
    off: string
    quality: string
    auto: string
    /** The player's gear: its settings, and in them the speed (and its 1×), the audio track (dubbed ones),
     * YouTube's Stable volume and Voice boost. */
    settings: string
    playbackSpeed: string
    normal: string
    audioTrack: string
    stableVolume: string
    voiceBoost: string
    home: string
    subscriptions: string
    /** While Google's sign-in window is open on the PC. */
    finishOnPc: string
    /** Double-tapping a side of the player: "10 seconds". */
    seconds: (seconds: number) => string
  }
  /** The Spotify app, in Spotify's own words: while its sign-in window is open on the PC; its tabs and the
   * search pill's hint; Home's filters; what things are ("Playlist • Spotify"); the pages' words; Now
   * Playing's; and the toasts of adding to Liked Songs or Your Library. */
  spotify: {
    finishOnPc: string
    whatToPlay: string
    home: string
    library: string
    browse: string
    back: string
    filters: { all: string; music: string; podcasts: string }
    showAll: string
    browseAll: string
    recentSearches: string
    clearRecent: string
    forget: string
    noResults: (query: string) => string
    noResultsHint: string
    topResult: string
    songs: string
    artists: string
    playlists: string
    albums: string
    podcasts: string
    kinds: { playlist: string; album: string; artist: string; show: string; liked: string; song: string }
    songCount: (count: number) => string
    /** A playlist's length: "2 hr 45 min", "38 min 12 sec". */
    length: (seconds: number) => string
    recents: string
    gridView: string
    listView: string
    verified: string
    follow: string
    following: string
    monthlyListeners: (count: string) => string
    popular: string
    discography: string
    playingFrom: { playlist: string; album: string; artist: string; show: string; liked: string }
    nowPlaying: string
    queue: string
    nextFrom: (name: string) => string
    nextUp: string
    /** Now Playing's words for the song (Spotify's Lyrics): none, not timed yet, and where they're from. */
    lyrics: string
    noLyrics: string
    notSynced: string
    lyricsFrom: (provider: string) => string
    /** Now Playing's volume. */
    volume: string
    mute: string
    unmute: string
    /** Spotify didn't play what was asked for. */
    cantPlay: string
    /** Spotify didn't answer. */
    failed: string
    tryAgain: string
    next: string
    previous: string
    shuffle: string
    repeat: string
    close: string
    more: string
    download: string
    addToLiked: string
    addToLibrary: string
    added: string
    removed: string
    addedToLibrary: string
    removedFromLibrary: string
    /** Signing in (Spotify's "Log in"), up and out; the account's button. */
    logIn: string
    signUp: string
    logOut: string
    account: string
    /** Signed out, at the foot: Spotify's banner for its preview. */
    previewTitle: string
    previewText: string
    signUpFree: string
    /** The log-in prompt, by what the player tried: to play, to save, to make a playlist. */
    prompts: {
      play: { title: string; text: string }
      save: { title: string; text: string }
      playlist: { title: string; text: string }
    }
    haveAccount: string
    notNow: string
    /** Your Library, signed out: Spotify's two first steps. */
    firstPlaylist: { title: string; text: string; button: string }
    firstPodcasts: { title: string; text: string; button: string }
    /** The "E" of an explicit song. */
    explicit: string
  }
  /** The Music app (Apple Music), in Apple's own words: its tabs and search field; its pages' and sections'
   * words; what things are ("Album · Tarkan"); its buttons, Now Playing's and Up Next's; its sign-in, and the
   * toasts of favouriting and adding to the Library. */
  appleMusic: {
    tabs: { home: string; new: string; radio: string; library: string; search: string }
    searchHint: string
    browseCategories: string
    recentlySearched: string
    clear: string
    topResults: string
    songs: string
    artists: string
    albums: string
    playlists: string
    stations: string
    noResults: string
    noResultsHint: string
    seeAll: string
    recentlyPlayed: string
    recentlyAdded: string
    kinds: {
      album: string
      playlist: string
      artist: string
      station: string
      song: string
      curator: string
      folder: string
    }
    /** "11 songs, 43 minutes" */
    length: (songs: number, seconds: number) => string
    topSongs: string
    play: string
    shuffle: string
    live: string
    explicit: string
    preview: string
    upNext: string
    /** Now Playing's words for the song (Apple Music's Lyrics), none, and who wrote them. */
    lyrics: string
    noLyrics: string
    writtenBy: (names: string) => string
    /** "From Blue Hour" (Up Next, the songs to come from where it plays). */
    from: (name: string) => string
    favorite: string
    favorited: string
    unfavorited: string
    addToLibrary: string
    added: string
    createStation: string
    createArtistStation: string
    creatingStation: string
    stationStarted: (name: string) => string
    stationOf: (name: string) => string
    cantCreateStation: string
    signIn: string
    signOut: string
    /** The account's button (its picture). */
    account: string
    /** A Library list's controls: the filter and More, their choices, and its search field's hint. */
    filter: string
    more: string
    all: { playlists: string; albums: string; songs: string }
    favorites: string
    grid: string
    list: string
    find: string
    /** The playlists' sorts (the other lists' are Apple Music's own words). */
    sorts: { name: string; '-dateAdded': string; '-lastPlayed': string; '-updated': string; type: string }
    /** While Apple Music's sign-in window is open on the PC. */
    finishOnPc: string
    /** Home, signed out. */
    homePitch: { title: string; text: string }
    /** The Library, signed out. */
    libraryPitch: { title: string; text: string }
    /** The sign-in prompt, and why. */
    promptTitle: string
    promptFor: { library: string; favorite: string; station: string }
    notNow: string
    /** The banner while songs play as their previews. */
    previewBanner: { title: string; text: string }
    empty: string
    cantPlay: string
    failed: string
    tryAgain: string
    back: string
    close: string
    nowPlaying: string
    next: string
    previous: string
    repeat: string
    volume: string
    mute: string
    unmute: string
  }
  /** YouTube Music: WestPlay's own app, in the look of YouTube Music's tablet app. */
  youtubeMusic: {
    tabs: { home: string; explore: string; library: string; search: string }
    searchHint: string
    remove: string
    more: string
    play: string
    shuffle: string
    radio: string
    save: string
    saved: string
    removed: string
    inLibrary: string
    like: string
    dislike: string
    /** The Song/Video switch. */
    song: string
    video: string
    upNext: string
    lyrics: string
    related: string
    playingFrom: string
    noLyrics: string
    shelves: {
      playlists: string
      songs: string
      albums: string
      artists: string
      subscriptions: string
      history: string
    }
    topResult: string
    /** "1.2M subscribers" */
    subscribers: (count: string) => string
    signIn: string
    signOut: string
    account: string
    /** While Google's sign-in window is open on the PC. */
    finishOnPc: string
    /** The Library, signed out. */
    libraryPitch: { title: string; text: string }
    /** The sign-in prompt, and why. */
    promptTitle: string
    promptFor: { library: string; like: string; save: string }
    notNow: string
    empty: string
    noResults: string
    cantPlay: string
    failed: string
    tryAgain: string
    back: string
    close: string
    nowPlaying: string
    pause: string
    next: string
    previous: string
    repeat: string
    /** An ad playing (YouTube Music's own, if one ever comes through). */
    ad: string
    /** A song's ⋮ and its choices, and what's said as they're made. */
    moreActions: string
    startRadio: string
    playNext: string
    addToQueue: string
    goToAlbum: string
    goToArtist: string
    willPlayNext: string
    addedToQueue: string
    volume: string
  }
  /** The Weather app: where the truck is, the game's next change of weather and the roads. */
  weatherApp: {
    myLocation: string
    nextChange: string
    /** "In about 1:42 hrs" */
    inAbout: (time: string) => string
    roads: string
    roadStates: { dry: string; damp: string; wet: string }
    roadTrends: { drying: string; gettingWet: string }
    /** No game, or one whose weather WestPlay can't read. */
    unavailable: string
  }
  /** The Settings app: its pages, rows and the words under them. */
  settings: {
    appearance: string
    light: string
    dark: string
    automatic: string
    automaticFooter: string
    /** The truck's information bar beside WestPlay (the DAF's, the Scania Smart Dash's), and what it is. */
    vehicleBar: string
    vehicleBarFooter: string
    performanceMode: string
    performanceModes: Record<PerformanceMode, string>
    performanceModeFooter: string
    textSize: string
    brightness: string
    /** Text Size's own text, shown at the size chosen (iOS's). */
    textSizeAbout: string
    wallpaper: string
    dashboard: string
    widgets: string
    /** Settings › Dashboard: the map filling it while driving, and what that is. */
    mapWhileDriving: string
    mapWhileDrivingFooter: string
    showAlbumArt: string
    /** Date & Time, and in it 24-Hour Time (off: 12-hour, with AM and PM). */
    dateTime: string
    hours24: string
    /** Sound, and in it the Equalizer: the speakers as tuned (Recommended) or the player's own tone (Custom), what
     * it does, its three bands under the graph, and the curve set back. */
    sound: string
    equalizer: string
    recommended: string
    custom: string
    equalizerFooter: string
    low: string
    mid: string
    high: string
    resetEqualizer: string
    back: string
    off: string
    /** Settings › Maps: speed-based dynamic zoom & pitch, junction zoom-in, and intensity presets. */
    mapDynamicView: string
    mapDynamicViewFooter: string
    mapJunctionZoom: string
    mapZoomIntensity: string
    mapZoomIntensityFooter: string
    zoomIntensities: Record<MapZoomIntensity, string>
    mapUiSize: string
    mapUiSizeFooter: string
    mapUiSizes: Record<MapUiSize, string>
    notifications: string
    doNotDisturb: string
    doNotDisturbFooter: string
    sections: {
      layoutLook: string
      drivingMedia: string
      system: string
      apps: string
    }
    homeLayout: {
      title: string
      shortTitle: string
      countSummary: (visible: number, total: number) => string
      previewHeader: string
      previewStats: (page: number, pages: number, cols: number, rows: number, visible: number, total: number) => string
      gridHeader: string
      density: Record<HomeDensity, string>
      densityFooter: string
      showLabels: string
      visibleAppsHeader: string
      visibleAppsFooter: string
      hiddenAppsHeader: string
      hiddenAppsFooter: string
      pageBreak: (page: number) => string
      dragHandle: (name: string) => string
      moveUp: (name: string) => string
      moveDown: (name: string) => string
      hideApp: (name: string) => string
      showApp: (name: string) => string
      requiredBadge: string
      reset: string
      confirmReset: string
      cancel: string
      resetFooter: string
    }
    sidebar: {
      title: string
      shortTitle: string
      pinnedCount: (count: number) => string
      autoSummary: string
      previewHeader: string
      previewFooter: (room: number, max: number) => string
      pinnedSlot: string
      recentSlot: string
      standbyNote: (count: number) => string
      pinnedOrderHeader: string
      pinnedOrderFooter: string
      emptyPinned: string
      pickerHeader: string
      pickerFooter: (max: number) => string
      unpinApp: (name: string) => string
      pinApp: (name: string) => string
      dragHandle: (name: string) => string
      moveUp: (name: string) => string
      moveDown: (name: string) => string
      reset: string
      resetFooter: string
    }
  }
  /** Messages app: dispatcher, traffic/tolls, fleet assist, company/finance, convoy, quick replies, and 14 SCS offences. */
  messages: {
    title: string
    emptyTitle: string
    emptyDesc: string
    previewBadge: string
    back: string
    clearAll: string
    clearThread: string
    clearAllAction: string
    confirmClear: string
    cancel: string
    markAllRead: string
    dndBadge: string
    dndToggleOn: string
    dndToggleOff: string
    today: string
    jumpToLatest: string
    newMessages: (count: number) => string
    unreadBadge: (count: number) => string
    queueCount: (remaining: number) => string
    bannerRegion: string
    actionsAvailableHint: string
    noMessagesInThread: string
    quickReplyHeading: string
    threads: {
      dispatch: { name: string; role: string }
      traffic: { name: string; role: string }
      fleet: { name: string; role: string }
      company: { name: string; role: string }
      convoy: { name: string; role: string }
    }
    emptyByThread: {
      dispatch: string
      traffic: string
      fleet: string
      company: string
      convoy: string
    }
    alerts: {
      critical: string
      warning: string
      notice: string
      completed: string
    }
    status: {
      idle: string
      fleetOk: string
      fleetEmergency: string
      trafficClear: string
      companyBalance: (balance: string) => string
      companyOverdraft: string
      companyStandby: string
      convoyOnline: string
      convoyNearby: (count: number) => string
      rangeLeft: (range: string) => string
      recordCount: (count: number) => string
    }
    cardLabels: {
      route: string
      cargo: string
      deadline: string
      income: string
      xp: string
      distance: string
      fine: string
      fare: string
      toll: string
      penalty: string
      range: string
      restLeft: string
      wear: string
      damage: string
      buffer: string
      balance: string
      dailyLoan: string
      driverNet: string
      driverCount: (count: number) => string
      price: string
      odometer: string
      trailerPart: {
        chassis: string
        wheels: string
        body: string
      }
    }
    actions: {
      addFuelStop: string
      addRestStop: string
      addServiceStop: string
      addFuelShort: string
      addRestShort: string
      addServiceShort: string
      addingStop: string
      stopAddedLabel: string
      viewOnMap: string
      addedStop: (name: string) => string
      addedStopDistance: (name: string, distance: string) => string
      stopNoPlaces: string
      stopFailed: string
      callRoadside: string
      callRoadsideShort: string
      callBank: string
      openUsedTrucks: string
      callShipper: string
      callReceiver: string
      openFreight: string
      openCalendar: string
      actionDoneCall: string
    }
    quickReplies: {
      ackOnWay: string
      planRest: string
      etaUpdate: string
      callShipper: string
      findFuel: string
      findRest: string
      findService: string
      callRoadside: string
      confirmFine: string
      viewLogbook: string
      callBank: string
      openUsedTrucks: string
      checkCompanyOk: string
      driveSafe: string
    }
    autoReplies: {
      ackOnWay: string
      planRest: string
      etaUpdate: string
      confirmFine: string
      checkCompanyOk: string
      driveSafe: string
    }
    events: {
      jobAssigned: (from: string, to: string, cargo: string, deadline: string) => string
      cargoLoaded: (cargo: string, to: string) => string
      scheduleTight: (buffer: string) => string
      scheduleLate: string
      cargoDamageSpike: (percent: number) => string
      jobDeliveredReceipt: (
        from: string,
        to: string,
        cargo: string,
        distance: string,
        income: string,
        xp: number,
        parkNote: string,
      ) => string
      jobDeliveredSimple: (from: string, to: string, cargo: string) => string
      autoParkNote: string
      manualParkNote: string
      jobCancelled: (penalty: string) => string
      fineTicket: (offence: string, amount: string) => string
      tollPaid: (amount: string) => string
      ferryTicket: (from: string, to: string, amount: string) => string
      trainTicket: (from: string, to: string, amount: string) => string
      lowFuel: (range: string) => string
      restSoon: (remaining: string) => string
      restOverdue: string
      airPressureLow: string
      airPressureEmergency: string
      oilPressureWarn: string
      waterTempWarn: (tempC?: number) => string
      batteryWarn: (voltage?: number) => string
      adblueLow: string
      highWear: (component: string, percent: string) => string
      trailerWear: (component: string, percent: string) => string
      rainTurning: string
      rainStarted: string
      companyOverdraft: (balance: string, dailyLoan: string) => string
      companyLowBalance: (balance: string, dailyLoan: string) => string
      companyLoanPaidOff: (remainingLoans: number) => string
      companyLoanAdded: (activeLoans: number, dailyLoan: string) => string
      companyDriverReport: (count: number, net: string, topNote?: string) => string
      companyDriverTopNote: (driverId: string, city: string) => string
      companyUsedTruck: (
        model: string,
        price: string,
        wearPercent: number,
        odometer: string,
        extraCount: number,
      ) => string
      companyUsedTruckExpiring: (model: string, remaining: string) => string
      companyUsedTruckRemoved: (model: string) => string
      convoyJoined: string
      convoyBusy: (count: number) => string
      bannerTitle: (sender: string) => string
    }
    offences: Record<string, string>
  }
  /** Calendar app: 7-day week strip, live journey schedule, and persisted driving logbook. */
  calendar: {
    title: string
    today: string
    tomorrow: string
    yesterday: string
    thisWeek: string
    selectedDay: string
    previewBadge: string
    clearLogbook: string
    liveSchedule: string
    historyLog: string
    noEventsDay: string
    summaryTitle: string
    weeklySummaryTitle: string
    jobsDelivered: string
    totalDistance: string
    grossIncome: string
    roadExpenses: string
    netProfit: string
    addRestStop: string
    addServiceStop: string
    status: {
      active: string
      tight: string
      late: string
      recommended: string
      completed: string
      cancelled: string
      recorded: string
    }
    events: {
      activeJobTitle: (cargo: string) => string
      activeJobRoute: (from: string, to: string) => string
      activeJobMeta: (eta: string, deadline: string) => string
      deadlineMilestone: (cargo: string, to: string) => string
      deadlineMilestoneMeta: (deadline: string) => string
      restWindowTitle: string
      restWindowPunctual: string
      restWindowTight: string
      restWindowOverdue: string
      restNoteTitle: string
      restNoteSubtitle: string
      maintenanceTitle: (component: string, percent: string) => string
      maintenanceSubtitle: string
      weatherShiftTitle: (sky: string) => string
      weatherShiftSubtitle: (time: string) => string
      routeStopsTitle: (count: number) => string
      routeStopsSubtitle: string
      deliveredTitle: (from: string, to: string) => string
      deliveredSubtitle: (cargo: string, distance: string, damage: string) => string
      cancelledTitle: (from: string, to: string) => string
      cancelledSubtitle: (penalty: string) => string
      ferryTitle: (from: string, to: string) => string
      trainTitle: (from: string, to: string) => string
      fineTitle: (offence: string) => string
      tollTitle: string
    }
  }
  /** Apps. */
  apps: Record<string, string>
  /** An app not ready yet (Phone, Messages): what its window says. */
  notBuiltYet: string
  /** The Calendar app's day without events (Apple's words). */
  noEvents: string
  /** Player's words: the game's music folder without songs, and what to do. */
  player: {
    music: string
    videos: string
    noSongs: string
    addSongs: string
    noVideos: string
    addVideos: string
    videoFormats: string
    videoError: string
    videoErrorHint: string
    speed: string
    fillScreen: string
    fitScreen: string
    back: string
    closeVideo: string
    minimize: string
    playlist: string
    rewind10: string
    forward10: string
    loading: string
    fullScreen: string
    replay: string
    /** Now Playing's volume bar, and its speaker button (Apple Music's words). */
    volume: string
    mute: string
    unmute: string
  }
  /** Freight Assistant app strings. */
  freight: {
    title: string
    tabs: {
      dashboard: string
      shipments: string
      drivers: string
      mapTracking: string
      vehicles: string
      alerts: string
      analytics: string
      reports: string
      settings: string
      support: string
      waybill: string
      market: string
      inspection: string
      hos: string
      used: string
    }
    dashboard: {
      searchPlaceholder: string
      totalShipments: string
      onTimeDelivery: string
      vehiclesOnRoad: string
      delayedShipments: string
      vsLastWeek: string
      availability: string
      destinationMap: string
      liveTracking: string
      liveRoute: string
      destination: string
      speed: string
      eta: string
      liveVehicleTracking: string
      viewAll: string
      tripProgress: string
      fuel: string
      engine: string
      good: string
      currentLocation: string
      nextStop: string
      alertsTitle: string
      critical: string
      warning: string
      ontime: string
      delayed: string
      returned: string
      thisWeek: string
      thisMonth: string
      today: string
    }
    waybill: {
      noJobTitle: string
      noJobDesc: string
      noTelemetryTitle: string
      noTelemetryDesc: string
      previewBadge: string
      previewWaybill: string
      previewMarket: string
      openInspection: string
      openHos: string
      openMarket: string
      statusPickup: string
      statusInTransit: string
      specialTransport: string
      cargoLabel: string
      cargoWeight: string
      routeLabel: string
      origin: string
      destination: string
      plannedDistance: string
      distanceLeft: string
      distanceCovered: string
      progress: string
      payout: string
      netPayout: string
      costsOnRoad: string
      cargoDamage: string
      nextBreak: string
      enRoute: string
      ratePerKm: string
      ratePerMi: string
      deadline: string
      remainingTime: string
      bufferTime: string
      timeAmple: string
      timeTight: string
      timeLate: string
    }
    inspection: {
      cargoDamage: string
      cargoDamageDesc: string
      estimatedDeduction: string
      noCargo: string
      safe: string
      damaged: string
      overallHealth: string
      healthExcellent: string
      healthGood: string
      healthFair: string
      healthCritical: string
      interactiveTip: string
      truckWearTitle: string
      trailerWearTitle: string
      trailerConnected: string
      trailerDetached: string
      fuelLevel: string
      fuelRange: string
      engine: string
      transmission: string
      cabin: string
      chassis: string
      wheels: string
      body: string
      frontSteerAxle: string
      driveAxle: string
      trailerAxles: string
      brakeTitle: string
      parkingBrake: string
      airPressure: string
      airWarning: string
      normal: string
      warning: string
      engaged: string
      released: string
    }
    hos: {
      title: string
      tachographTitle: string
      restDueIn: string
      fatigueRate: string
      fatigueSuffix: string
      hoursAvailable: string
      restAreaFallback: string
      statusFresh: string
      statusNormal: string
      statusTired: string
      adviceTitle: string
      adviceNonStop: string
      adviceRestNeeded: string
      adviceOverdue: string
      simulationNote: string
      timelineTitle: string
      timelineCurrent: string
      timelineDirectArrival: string
      timelineRestArrival: string
      timelineDeadline: string
      restStop8h: string
      restOverdueTitle: string
      restPunctual: string
      restTightRisk: string
      nonStopCapable: string
      legendDrive: string
      legendRest: string
      legendBuffer: string
    }
    market: {
      title: string
      modeFreight: string
      modeQuick: string
      searchHint: string
      searchLabel: string
      refresh: string
      refreshing: string
      syncJustNow: string
      syncMinutesAgo: (mins: number) => string
      syncFromSave: (slot: string) => string
      offerCount: (shown: number, total: number) => string
      spotlightTitle: string
      spotlightBestOverall: string
      spotlightNearbyBest: string
      spotlightRateKing: string
      spotlightTopPayout: string
      spotlightScore: (score: number) => string
      spotlightCollapse: string
      spotlightExpand: string
      spotlightDispatchNow: string
      spotlightAddStopNow: string
      sortRecommended: string
      sortUnitPrice: string
      sortEffectiveRate: string
      sortTotalReward: string
      sortDistance: string
      sortPickupDistance: string
      sortExpiry: string
      sortAsc: string
      sortDesc: string
      sortAnnounce: (label: string, dir: string, count: number) => string
      radiusAll: string
      filterDiscovered: string
      filterUrgent: string
      filterValuable: string
      filterFragile: string
      filterAdr: string
      filterHeavy: string
      resetFilters: string
      badgeBestOverall: string
      badgeNearbyBest: string
      badgeRateKing: string
      badgeTopPayout: string
      badgeReturnHq: string
      badgeReturnGarage: string
      badgeUrgent: string
      badgeImportant: string
      badgeValuable: string
      badgeFragile: string
      badgeAdr: (cls: number) => string
      badgeHeavy: string
      badgeArticulated: string
      badgeEstimated: string
      badgeSkillLocked: string
      badgeHosDirect: string
      badgeFuelDirect: string
      badgeCompanyTruck: string
      badgeUndiscovered: string
      badgeMayExpire: string
      warnPickupExpiring: string
      warnPickupExpiringRest: string
      flagUndiscoveredOrigin: string
      flagNewDestination: string
      flagDestOutbound: (count: number) => string
      flagDestNoOutbound: string
      reasonNearPickup: (dist: string) => string
      reasonHighNetRate: (rate: string) => string
      reasonHighUnitRate: (rate: string) => string
      reasonCompanyTruck: string
      reasonTopPayout: string
      reasonReturnHq: string
      reasonReturnGarage: string
      reasonHosDirect: string
      reasonUrgentBonus: string
      reasonValuableCargo: string
      reasonNoFerry: string
      pickupAway: (dist: string) => string
      pickupStraightShort: (dist: string) => string
      pickupStraightParen: (dist: string) => string
      pickupStraightEst: string
      pickupUnknown: string
      haulLength: string
      pickupDistance: string
      totalReward: string
      unitRate: string
      effectiveRateLabel: string
      netAfterFerry: string
      expiresIn: string
      ferryIncluded: (cost: string, duration: string) => string
      ferryIncludedQuick: (duration: string) => string
      scoreBreakdownTitle: string
      scoreNetRate: string
      scoreQuickRate: string
      scoreProximity: string
      scoreVolume: string
      scoreFeasibility: string
      scoreQuickFeasibility: string
      payoutBreakdownTitle: string
      fixedFee: string
      baseFreight: string
      levelBonus: (level: number) => string
      skillBonus: string
      urgencyBonus: string
      ferryCost: string
      skillLockedWarn: string
      navigatePickup: string
      addPickupStop: string
      quickJobDirectTip: string
      quickJobDirectShort: string
      openInMaps: string
      loadMore: (remaining: number) => string
      navSuccessGo: (place: string) => string
      navSuccessStop: (place: string) => string
      navFallbackCityGo: (city: string, company: string) => string
      navFallbackCityStop: (city: string, company: string) => string
      navNoMapPlace: string
      navFailed: string
      refreshQuickSaveSent: (key?: string | null) => string
      refreshKeyUnbound: string
      refreshGamePaused: string
      refreshDone: string
      emptyNoSaveTitle: string
      emptyNoSaveDesc: string
      emptyNoMatchTitle: string
      emptyNoMatchDesc: string
      scopeFootnote: string
      filterButton: string
      filterSheetTitle: string
      sortSectionTitle: string
      radiusSectionTitle: string
      tagsSectionTitle: string
      searchButton: string
      done: string
      backToList: string
      payoutDetails: string
    }
    used: {
      refreshButton: string
      refreshing: string
      refreshTriggered: (keyLabel?: string) => string
      refreshKeyUnbound: string
      refreshGamePaused: string
      refreshDone: string
      nextRefreshIn: (duration: string) => string
      balanceLabel: string
      freeSlots: (free: number, total: number) => string
      noFreeSlots: string
      affordable: string
      overBudget: (shortfall: string) => string
      filterAll: string
      filter4Plus: string
      filter3Plus: string
      filterLowPerm: string
      filterAffordable: string
      filterWatchlist: string
      brandAll: string
      sortStars: string
      sortPrice: string
      sortOdometer: string
      sortPermWear: string
      sortDiscount: string
      sortExpiring: string
      priceLabel: string
      discountLabel: string
      timeLeftLabel: string
      compareAction: string
      comparingCount: (count: number) => string
      compareTitle: string
      compareClose: string
      compareClear: string
      watchAction: string
      watchedAction: string
      watchRemovedTitle: string
      watchRemovedDesc: string
      removeWatch: string
      starsLabel: (stars: number) => string
      discountVsNew: (percent: number, refPrice: string) => string
      saveAmount: (amount: string) => string
      odometerLabel: string
      integrityOdoLabel: string
      expiresIn: (duration: string) => string
      expiringSoon: string
      fromDefBadge: string
      inferredBadge: string
      specsHeading: string
      specEngine: string
      specPower: string
      specTorque: string
      specTransmission: string
      specGears: (count: number) => string
      specRetarderYes: string
      specRetarderNo: string
      specChassis: string
      specAxle: string
      specTank: (liters: number) => string
      specCabin: string
      wearHeading: string
      wearDamage: string
      wearPermanent: string
      wearNormal: string
      wearCaution: string
      wearCritical: string
      aiDriverHeading: string
      aiSuitable: string
      aiCaution: string
      aiUnsuitable: string
      navBrandDealer: (brand: string) => string
      navNearestDealer: string
      openGameMenu: string
      openGarageManager: string
      navAdded: (name: string) => string
      navNoDealer: string
      navFailed: string
      emptyNoSaveTitle: string
      emptyNoSaveDesc: string
      emptyDiagnostic: (detail: string) => string
      emptyNoMatchTitle: string
      emptyNoMatchDesc: string
      backToList: string
      selectHint: string
      blueprintTip: string
      scopeFootnote: string
      rowWatchLabel: string
      rowCompareLabel: string
    }
  }
  /** Safari's words, as an iPad's Safari says them (iPadOS 26), in the cab's language. */
  safari: {
    /** The address field, empty. */
    searchOrEnter: string
    /** The suggestions' heading over the search with the engine chosen ("Google Suggestions"). */
    engineSuggestions: (engine: string) => string
    /** The toolbar's buttons, for screen readers. */
    sidebar: string
    back: string
    forward: string
    reload: string
    stop: string
    newTab: string
    showTabs: string
    pageMenu: string
    closeTab: string
    more: string
    /** An http page's address field. */
    notSecure: string
    /** The tab overview's tabs: how many. */
    tabCount: (count: number) => string
    done: string
    /** The Start Page's sites visited most. */
    frequentlyVisited: string
    /** History: its title, its search, nothing there, its days. */
    history: string
    searchHistory: string
    noHistory: string
    today: string
    yesterday: string
    /** Clear History (History's More, and Settings): its title, the timeframes, the option and its button. */
    clear: string
    clearHistory: string
    clearTimeframe: string
    lastHour: string
    todayOnly: string
    todayAndYesterday: string
    allHistory: string
    additionalOptions: string
    closeAllTabs: string
    closesTabs: (count: number) => string
    cancel: string
    /** The page menu's text size: smaller, bigger. */
    zoomOut: string
    zoomIn: string
    /** A page's dialog's button. */
    ok: string
    /** A page that couldn't open: the title, and why (the browser's reason, said as Safari says it). */
    cantOpen: string
    serverNotFound: string
    notConnected: string
    timedOut: string
    notSecureConnection: string
    couldNotOpen: string
    tryAgain: string
    /** A page tried to download a file. */
    noDownloads: string
    /** Settings › Safari: the search engine, the tab bar's layouts (iPadOS 26.4's) and colour under Tabs, and
     * History and Website Data. */
    searchEngine: string
    tabs: string
    separateTabBar: string
    compactTabBar: string
    showColor: string
    historyAndData: string
    clearData: string
  }
  /** The Phone app: default service hotlines, company/save directory, recents, keypad, in-call workspaces,
   * and compact incoming-call banners. */
  phone: {
    title: string
    tabs: {
      hotlines: string
      contacts: string
      recents: string
      keypad: string
    }
    sections: {
      defaultServices: string
      activeTrip: string
      garages: string
      drivers: string
    }
    defaults: {
      roadsideName: string
      roadsideRole: string
      roadsideBrandRole: (brand: string) => string
      bankName: string
      bankRole: string
      shipperRole: (city: string) => string
      receiverRole: (city: string) => string
    }
    call: {
      dialing: string
      connectingNote: string
      connected: string
      ended: string
      hangUp: string
      callNow: string
      callBack: string
      incomingTitle: string
      answer: string
      decline: string
      autoConfirm: string
      autoConfirmHint: string
      muteNote: string
    }
    roadside: {
      greeting: (brand: string) => string
      diagOk: string
      diagFuelLow: (range: string) => string
      diagWearHigh: (part: string, percent: string) => string
      diagAirLow: string
      askService: string
      towToService: string
      towToServiceDesc: string
      towToRoad: string
      towToRoadDesc: string
      emergencyRefuel: string
      emergencyRefuelDesc: string
      refuelFuelPlentyNote: string
      navService: string
      toggleHazards: string
      openF7Menu: string
      triggered: (service: string) => string
      triggeredConfirmHint: (service: string) => string
    }
    bank: {
      greeting: (company: string) => string
      balanceLabel: string
      loansHeading: string
      noLoans: string
      loanRemaining: string
      loanOriginal: string
      loanDaily: string
      loanDaysLeft: (days: number) => string
      loanRate: (rate: string) => string
      cashflowHeading: string
      cashflowIncome: string
      cashflowExpense: string
      cashflowNet: string
      openGameMenu: string
      noSaveData: string
    }
    company: {
      hqBadge: string
      garageStats: (vehicles: number, drivers: number) => string
      garageGreeting: (city: string, vehicles: number, drivers: number) => string
      navGarage: string
      openGarageManager: string
      driverLabel: (id: string) => string
      driverStateIdle: string
      driverStateWorking: string
      driverStateReturning: string
      driverSubtitle: (city: string, state: string) => string
      driverGreetingWorking: (id: string, city: string, garage: string) => string
      driverGreetingIdle: (id: string, city: string) => string
      driverLastProfit: (amount: string) => string
      driverSkillLevel: (points: number) => string
      shipperGreeting: (company: string, cargo: string, loaded: boolean) => string
      receiverGreeting: (company: string, cargo: string, buffer: string, damage: number) => string
      openFreight: string
      planRest: string
      noGarages: string
      noDrivers: string
    }
    recents: {
      emptyTitle: string
      emptyDesc: string
      clearAll: string
      confirmClear: string
      cancel: string
      outgoing: string
      incoming: string
      missed: string
      declined: string
      missedBadge: (count: number) => string
    }
    keypad: {
      placeholder: string
      call: string
      clear: string
      unknownCode: (digits: string) => string
      shortcutsTitle: string
      shortcutRoadside: string
      shortcutBank: string
      shortcutFuel: string
      shortcutRest: string
      shortcutService: string
      shortcutHq: string
    }
    incoming: {
      lowFuelReason: (range: string) => string
      highWearReason: (part: string, percent: string) => string
      airPressureReason: string
      lateJobReason: string
      cargoDamageReason: (percent: number) => string
    }
    feedback: {
      sending: string
      done: string
      gamePaused: string
      notInGame: string
      busy: string
      unsupported: string
      keyUnbound: string
      noAnswer: string
      previewSimulated: string
      navAdded: (place: string, distance?: string) => string
      navFailed: string
      navNoPlaces: string
      viewOnMap: string
      previewBadge: string
    }
  }
}

const STRINGS: Record<string, Strings> = Object.fromEntries(
  Object.entries(import.meta.glob<Strings>('./[a-z][a-z]_[a-z][a-z].ts', { eager: true, import: 'strings' })).map(
    ([path, strings]) => [path.slice(2, -3), strings],
  ),
)

/** English, for a language without its words. */
const FALLBACK = 'en_us'

/** The cabin's language for the game's (its `g_lang_init`, e.g. `tr_tr`; `null` until known): the game's
 * own when there are words in it, English otherwise. */
export function languageOf(gameLanguage: string | null): Language {
  const code = gameLanguage?.toLowerCase()
  return code && STRINGS[code] ? code : FALLBACK
}

const DEFAULT_APPS: Record<string, string> = {
  bilibili: '哔哩哔哩',
  ximalaya: '喜马拉雅',
  radio: '电台',
  netease: '网易云音乐',
  qqmusic: 'QQ音乐',
  douyin: '抖音',
  hongguo: '红果短剧',
}

/** The cabin's words in `language`. */
export function stringsFor(language: Language): Strings {
  const base = STRINGS[language] ?? STRINGS[FALLBACK]
  return {
    ...base,
    apps: {
      ...DEFAULT_APPS,
      ...base.apps,
    },
  }
}

/** The languages there are words for. */
export function cabinLanguages(): Language[] {
  return Object.keys(STRINGS).sort()
}
