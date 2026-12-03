import { describe, expect, it } from 'vitest'
import { guidanceOf, type Maneuver } from './guidance'

// A route of 6 nodes, 1000 m apart: 5000 m from the first to the destination.
const distances = [5000, 4000, 3000, 2000, 1000, 0]
const turn = (node: number, kind: Maneuver['turn'] = 'right'): Maneuver => ({ node, turn: kind, angle: 90, exit: null })

describe('guidanceOf', () => {
  it('gives the next turn and how far it is', () => {
    const guidance = guidanceOf(distances, [turn(2), turn(4, 'left')], 1, 4600)
    expect(guidance?.step).toEqual({ kind: 'turn', maneuver: turn(2) })
    expect(guidance?.distance).toBe(1600)
    expect(guidance?.then).toBeNull()
  })

  it('keeps a turn next while the truck is in its junction, as now', () => {
    const guidance = guidanceOf(distances, [turn(2), turn(4)], 3, 2950)
    expect(guidance?.step).toEqual({ kind: 'turn', maneuver: turn(2) })
    expect(guidance?.distance).toBe(0)
  })

  it('moves on once the truck is through it', () => {
    const guidance = guidanceOf(distances, [turn(2), turn(4, 'left')], 4, 1900)
    expect(guidance?.step).toEqual({ kind: 'turn', maneuver: turn(4, 'left') })
  })

  it('shows what comes right after a turn with it', () => {
    const close = [5000, 4000, 3000, 2800, 1000, 0]
    expect(guidanceOf(close, [turn(2), turn(3, 'left')], 1, 4000)?.then).toEqual({
      kind: 'turn',
      maneuver: turn(3, 'left'),
    })
    // The destination right after the last turn.
    expect(guidanceOf([5000, 4000, 3000, 2000, 300, 0], [turn(4)], 3, 1500)?.then).toEqual({ kind: 'arrive' })
    // Independent physical gap distances can trigger "then" even when game-scaled gap exceeds THEN_WITHIN.
    const highwayGame = [20_000, 15_000, 10_000, 6_000, 2_000, 0]
    const highwayPhysical = [1000, 750, 500, 300, 100, 0]
    const separated = guidanceOf(highwayGame, [turn(2), turn(3, 'left')], 1, 16_000, highwayPhysical, 800)
    expect(separated?.distance).toBe(6_000)
    expect(separated?.then).toEqual({ kind: 'turn', maneuver: turn(3, 'left') })
  })

  it('leads to the destination after the last turn, and nothing without a route', () => {
    expect(guidanceOf(distances, [turn(2)], 4, 1500)).toEqual({ step: { kind: 'arrive' }, distance: 1500, then: null })
    expect(guidanceOf(distances, [], 0, 0)).toBeNull()
  })

  it('guides to intermediate stops before later turns and surfaces close stops in then', () => {
    // Stop 1 at node 2 precedes turn at node 4.
    const stopFirst = guidanceOf(distances, [turn(4, 'left')], 1, 4600, distances, 4600, [2])
    expect(stopFirst).toEqual({
      step: { kind: 'stop', node: 2, number: 1 },
      distance: 1600,
      then: null,
    })

    // Turn and stop at the same node: turn first, then stop immediately after.
    const sameNode = guidanceOf(distances, [turn(2, 'right')], 1, 4600, distances, 4600, [2])
    expect(sameNode).toEqual({
      step: { kind: 'turn', maneuver: turn(2, 'right') },
      distance: 1600,
      then: { kind: 'stop', node: 2, number: 1 },
    })

    // Turn followed within 400 m by a stop surfaces stop in `then`.
    const closeStop = [5000, 4000, 3000, 2750, 1000, 0]
    const turnThenStop = guidanceOf(closeStop, [turn(2, 'right')], 1, 4000, closeStop, 4000, [3])
    expect(turnThenStop).toEqual({
      step: { kind: 'turn', maneuver: turn(2, 'right') },
      distance: 1000,
      then: { kind: 'stop', node: 3, number: 1 },
    })

    // Once stop 1 (node 2) is passed, advances to stop 2 (node 4) preserving its 1-based number 2.
    const secondStop = guidanceOf(distances, [], 3, 2500, distances, 2500, [2, 4])
    expect(secondStop).toEqual({
      step: { kind: 'stop', node: 4, number: 2 },
      distance: 1500,
      then: null,
    })
  })
})
