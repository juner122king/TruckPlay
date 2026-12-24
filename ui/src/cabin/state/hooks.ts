import { useLayoutEffect, useMemo } from 'react'
import { create } from 'zustand'
import { fileUrl } from '../../shared/customize'
import { type AppIconRole, appIcon } from '../../shared/icons'
import { findWallpaper, pickVariant } from '../wallpapers'
import { type Appearance, resolveAppearance } from './appearance'
import { animateAppearance } from './launch'
import { useLooks, useWallpapers, wallpapersFor } from './looks'
import { type OemStripId, resolveOemStrip } from './oem'
import { type ScreenProfile, screenProfile } from './screen'
import { useCabin, useLive } from './store'
import { cabClock } from '../../shared/host'
import type { ClockStyle } from '../../shared/format'
import { useText } from './text'
import { useCalendarDay, useCalendarIcon } from './calendarIcon'

/** How the clock reads, as set in Settings › Date & Time: 12-hour times with their AM or PM (`timeOfDay`), but
 * the sidebar's without (as iOS's status bar). */
export function useClockStyle(timeOfDay = true): ClockStyle {
  const hours24 = useCabin((state) => state.hours24)
  const text = useText()
  return useMemo(() => ({ hours24, period: timeOfDay ? text.timeOfDay : null }), [hours24, timeOfDay, text])
}

export interface ResolvedLook {
  /** The appearance the UI uses (follows the wallpaper variant actually shown). */
  appearance: Appearance
  wallpaperSrc: string
}

/** The look on the screen, which follows the wanted one (`useLookChanges`); `null` until the shell is up. */
const useShownLook = create<{ look: ResolvedLook | null }>()(() => ({ look: null }))

/** Computes the wanted look synchronously without creating a 20 Hz telemetry hook subscription. */
function currentWantedLook(): ResolvedLook {
  const { appearanceMode: mode, wallpaperId } = useCabin.getState()
  const { custom, base } = useLooks.getState()
  const live = useLive.getState()
  const wanted = resolveAppearance(mode, {
    gameTime: live.telemetry ? cabClock(live.telemetry, live.clockShift) : null,
    lowBeam: live.telemetry?.lowBeam ?? false,
  })
  const { appearance, src } = pickVariant(findWallpaper(wallpaperId, wallpapersFor(custom.wallpapers, base)), wanted)
  return { appearance, wallpaperSrc: src }
}

/** Appearance and wallpaper image, from the appearance mode, the truck (time, headlights) and the wallpaper. */
function useWantedLook(): ResolvedLook {
  const mode = useCabin((state) => state.appearanceMode)
  const wallpaperId = useCabin((state) => state.wallpaperId)
  const wallpapers = useWallpapers()
  // Resolve to 'dark' | 'light' inside the selector so only Shell's `useLookChanges` evaluates telemetry.
  const wanted = useLive((state) =>
    resolveAppearance(mode, {
      gameTime: state.telemetry ? cabClock(state.telemetry, state.clockShift) : null,
      lowBeam: state.telemetry?.lowBeam ?? false,
    }),
  )

  return useMemo(() => {
    const { appearance, src } = pickVariant(findWallpaper(wallpaperId, wallpapers), wanted)
    return { appearance, wallpaperSrc: src }
  }, [wallpaperId, wallpapers, wanted])
}

/**
 * The appearance and wallpaper image on the screen: everything draws in this one, so it changes as one.
 * Subscribes only to `useShownLook` (driven solely by `Shell`'s `useLookChanges`), avoiding 20 Hz telemetry
 * selector fan-out across every sidebar/home icon and app view.
 */
export function useLook(): ResolvedLook {
  const shown = useShownLook((state) => state.look)
  return shown ?? currentWantedLook()
}

/**
 * For the shell alone: brings the screen to the wanted look. A new appearance crossfades the whole screen
 * (state/launch.ts); a new wallpaper in the same appearance fades in on its own (Wallpaper.tsx).
 */
export function useLookChanges(): void {
  const wanted = useWantedLook()
  useLayoutEffect(() => {
    const shown = useShownLook.getState().look
    if (shown?.appearance === wanted.appearance && shown.wallpaperSrc === wanted.wallpaperSrc) return
    const show = () => useShownLook.setState({ look: wanted })
    if (shown && shown.appearance !== wanted.appearance) animateAppearance(show)
    else show()
  }, [wanted])
}

/**
 * An app's icon, in the look the icon style asks for (`auto`: the screen's own): the chosen icon set's, or
 * WestPlay's own where the set has none for that look. WestPlay's Calendar shows today's date (calendarIcon.ts).
 */
export function useAppIcon(role: AppIconRole): string {
  const { appearance } = useLook()
  const look = useLooks((state) => (state.iconStyle === 'auto' ? appearance : state.iconStyle))
  const own = useLooks((state) => {
    const path = state.custom.iconSets.find((set) => set.name === state.iconSet)?.icons[role]?.[look]
    return path ? fileUrl(state.base, path) : null
  })
  const live = role === 'calendar' && own === null
  const today = useCalendarDay(live)
  const text = useText()
  const calendar = useCalendarIcon(live, look, text.days[today.weekday], today.date.getDate())
  return own ?? calendar ?? appIcon(role, look)
}

/** How WestPlay fits the screen the game draws it on (screen layout + truck model). */
export function useScreenProfile(): ScreenProfile {
  const layout = useLive((state) => state.screenLayout)
  const truck = useLive((state) => state.truck)
  return useMemo(() => screenProfile(layout, truck), [layout, truck])
}

/** The OEM strip to draw around CarPlay, if any. */
export function useOemStrip(): OemStripId | null {
  const mode = useCabin((state) => state.oemMode)
  return resolveOemStrip(mode, useScreenProfile().oemStrip)
}
