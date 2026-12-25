/** A place name's box on screen: its centre and size, pixels. */
export interface LabelBox {
  x: number
  y: number
  width: number
  height: number
}

function boxesOverlap(a: LabelBox, b: LabelBox, padding: number): boolean {
  return (
    Math.abs(a.x - b.x) * 2 < a.width + b.width + padding * 2 &&
    Math.abs(a.y - b.y) * 2 < a.height + b.height + padding * 2
  )
}

/**
 * Which names to show, so none overlap: taken in order of importance (the biggest place first), each kept
 * if its box touches no screen `obstacles` and, grown by `padding`, touches none already kept, up to `maxCount`.
 * `boxes` are in importance order; `null` for a name not in view. Returns the indices kept.
 */
export function placeLabels(
  boxes: readonly (LabelBox | null)[],
  padding: number,
  obstacles: readonly LabelBox[] = [],
  maxCount = Infinity,
): Set<number> {
  const kept: LabelBox[] = []
  const shown = new Set<number>()
  if (maxCount <= 0) return shown
  for (let index = 0; index < boxes.length; index++) {
    const box = boxes[index]
    if (!box) continue
    if (obstacles.some((obstacle) => boxesOverlap(box, obstacle, 8))) continue
    if (kept.some((other) => boxesOverlap(box, other, padding))) continue
    kept.push(box)
    shown.add(index)
    if (shown.size >= maxCount) break
  }
  return shown
}

/**
 * Orders candidate label indices for Route Overview so cities near the active route corridor come
 * first while preserving each tier's existing importance (population) order.
 */
export function prioritizeRouteLabels(
  candidateIndices: readonly number[],
  pointOf: (index: number) => readonly [number, number],
  routePoints: readonly (readonly [number, number])[],
  corridorMetres: number,
): number[] {
  if (candidateIndices.length <= 1 || routePoints.length === 0 || corridorMetres <= 0) {
    return [...candidateIndices]
  }
  const maxSq = corridorMetres * corridorMetres
  const along: number[] = []
  const surrounding: number[] = []
  for (let i = 0; i < candidateIndices.length; i++) {
    const index = candidateIndices[i]
    const [lx, lz] = pointOf(index)
    let near = false
    for (let j = 0; j < routePoints.length; j++) {
      const dx = lx - routePoints[j][0]
      const dz = lz - routePoints[j][1]
      if (dx * dx + dz * dz <= maxSq) {
        near = true
        break
      }
    }
    if (near) along.push(index)
    else surrounding.push(index)
  }
  return along.length > 0 ? [...along, ...surrounding] : [...candidateIndices]
}

/** Writing systems a place's name can be in, to tell when two names read differently. */
const SCRIPTS: [name: string, letter: RegExp][] = [
  ['latin', /\p{Script=Latin}/u],
  ['greek', /\p{Script=Greek}/u],
  ['cyrillic', /\p{Script=Cyrillic}/u],
  ['georgian', /\p{Script=Georgian}/u],
  ['cjk', /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u],
]

/** The script a name is written in: its first letter's (`other` for one not listed, `none` without letters). */
export function scriptOf(text: string): string {
  for (const char of text) {
    const script = SCRIPTS.find(([, letter]) => letter.test(char))
    if (script) return script[0]
    if (/\p{L}/u.test(char)) return 'other'
  }
  return 'none'
}

/**
 * What a place's label says: its name in the player's language (`localized`, when that differs from its
 * own name). But where its own name is in another script (София, for a Turkish player), that goes on top,
 * as the signs there have it, with the player's name for it under it.
 */
export function labelLines(name: string, localized?: string): { first: string; second: string | null } {
  if (!localized) return { first: name, second: null }
  if (scriptOf(name) !== scriptOf(localized)) return { first: name, second: localized }
  return { first: localized, second: null }
}

/**
 * Concise single-line label for map display: prefers the player's localized name (e.g. Chinese) when
 * available, falling back to the place's own native name.
 */
export function singleLineLabel(name: string, localized?: string): string {
  const trimmed = localized?.trim()
  return trimmed || name
}
