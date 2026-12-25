import { describe, expect, it } from 'vitest'
import { labelLines, placeLabels, prioritizeRouteLabels, scriptOf, singleLineLabel } from './labels'

const box = (x: number, y: number, width = 100, height = 30) => ({ x, y, width, height })

describe('placeLabels', () => {
  it('keeps the more important of two names that would overlap', () => {
    expect(placeLabels([box(0, 0), box(50, 10)], 0)).toEqual(new Set([0]))
  })

  it('keeps names clear of each other, padding included', () => {
    expect(placeLabels([box(0, 0), box(110, 0)], 0)).toEqual(new Set([0, 1]))
    expect(placeLabels([box(0, 0), box(110, 0)], 12)).toEqual(new Set([0]))
  })

  it('skips names out of view, and lets later ones fill the space', () => {
    expect(placeLabels([null, box(0, 0), box(40, 0), box(0, 100)], 0)).toEqual(new Set([1, 3]))
  })

  it('avoids screen obstacles (puck, route pins, left panel) and enforces maxCount cap in Overview', () => {
    const obstacles = [box(0, 0, 52, 52), box(200, 0, 40, 40)]
    const candidates = [box(10, 5), box(205, 0), box(400, 0), box(600, 0), box(800, 0)]
    // First two collide with obstacles; remaining three are clear, capped to 2 most important.
    expect(placeLabels(candidates, 40, obstacles, 2)).toEqual(new Set([2, 3]))
    expect(placeLabels(candidates, 40, obstacles, 0)).toEqual(new Set())
  })
})

describe('prioritizeRouteLabels', () => {
  it('boosts cities near the active route ahead of distant cities while keeping population order within each tier', () => {
    const worldPoints: [number, number][] = [
      [50_000, 0], // 0: distant mega-city
      [2_000, 1_000], // 1: along route
      [40_000, 30_000], // 2: distant big city
      [10_000, -1_500], // 3: along route
      [12_000, 20_000], // 4: distant town
    ]
    const route: [number, number][] = [
      [0, 0],
      [5_000, 0],
      [10_000, 0],
    ]
    expect(prioritizeRouteLabels([0, 1, 2, 3, 4], (i) => worldPoints[i], route, 5_000)).toEqual([1, 3, 0, 2, 4])
  })

  it('returns the original order when route points are empty or corridor is non-positive', () => {
    const worldPoints: [number, number][] = [
      [0, 0],
      [100, 0],
    ]
    expect(prioritizeRouteLabels([0, 1], (i) => worldPoints[i], [], 5_000)).toEqual([0, 1])
    expect(prioritizeRouteLabels([0, 1], (i) => worldPoints[i], [[0, 0]], 0)).toEqual([0, 1])
  })
})

describe('labelLines', () => {
  it("shows the player's name for a place in the same script as its own", () => {
    expect(labelLines('Wien', 'Viyana')).toEqual({ first: 'Viyana', second: null })
    expect(labelLines('Calais')).toEqual({ first: 'Calais', second: null })
  })

  it("keeps a name in another script on top, with the player's under it", () => {
    expect(labelLines('София', 'Sofya')).toEqual({ first: 'София', second: 'Sofya' })
    expect(labelLines('Αθήνα', 'Atina')).toEqual({ first: 'Αθήνα', second: 'Atina' })
    // The other way round too: a Latin name for a player reading Cyrillic.
    expect(labelLines('Berlin', 'Берлин')).toEqual({ first: 'Berlin', second: 'Берлин' })
  })
})

describe('singleLineLabel', () => {
  it('prefers the localized name when present and falls back to the native name', () => {
    expect(singleLineLabel('Nürnberg', '纽伦堡')).toBe('纽伦堡')
    expect(singleLineLabel('Frankfurt am Main', '美因河畔法兰克福')).toBe('美因河畔法兰克福')
    expect(singleLineLabel('Calais')).toBe('Calais')
    expect(singleLineLabel('Calais', '   ')).toBe('Calais')
  })
})

describe('scriptOf', () => {
  it('goes by the first letter', () => {
    expect(scriptOf('İstanbul')).toBe('latin')
    expect(scriptOf('Велико Търново')).toBe('cyrillic')
    expect(scriptOf('Ηράκλειο')).toBe('greek')
    expect(scriptOf('ベルリン')).toBe('cjk')
    expect(scriptOf('123')).toBe('none')
  })
})
