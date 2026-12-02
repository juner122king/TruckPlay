import type { Customizations, IconStyle } from './customize'
import type { AppId } from '../cabin/state/apps'

export type DemoCommand =
  /** On: the WestPlay intro, then the screen. Off: black. */
  | { type: 'power'; on: boolean }
  | { type: 'go'; to: 'home' | 'dashboard' | AppId }
  /** Where something on the screen is (`target`, a CSS selector: an app's icon on Home,
   * `.app[data-app="music"] img`), answered with `located`. */
  | { type: 'locate'; target: string; id: number }
  /** Presses something on the screen (`target`, a CSS selector), as a player does. */
  | { type: 'tap'; target: string }
  /** Presses what's at `x`, `y` (the screen's own pixels, 1280x720): the player's own click, in the
   * tutorial (the companion keeps the keyboard, to know the key they hold). */
  | { type: 'press'; x: number; y: number }
  | { type: 'map'; base: string | null; built: number | null }
  /** The companion's window isn't in front (`away`): every animation holds still until it is again. */
  | { type: 'away'; away: boolean }
  /** The language it speaks: a game language code (`tr_tr`), as the game would say. */
  | { type: 'language'; code: string }
  /** The player's wallpapers and icon sets (their files at `base`, the companion's address for them), and the
   * wallpaper and icon set chosen (`null`: none chosen, WestPlay's own). */
  | {
      type: 'looks'
      custom: Customizations
      base: string
      wallpaper: string | null
      iconSet: string | null
      iconStyle: IconStyle
    }

export type DemoReport =
  | { type: 'ready' }
  /** The icon's box in the screen's own pixels (1280x720), `null` if it isn't on screen. */
  | { type: 'located'; id: number; rect: { x: number; y: number; width: number; height: number } | null }
  /** Where it is now (`home`, `dashboard`, `app:music`), each time that changes. */
  | { type: 'route'; route: string }

/** Marks demo messages apart from anything else posted between the windows. */
export const DEMO_CHANNEL = 'westplay-demo'
