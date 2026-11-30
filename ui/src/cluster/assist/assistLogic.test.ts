import { describe, expect, it } from 'vitest'
import { analyzeAssistScene, projectEgo, reverseTrajectory, worldToEgo } from './assistLogic'

describe('assistLogic', () => {
  it('transforms SCS world coordinates into player ego space', () => {
    // Heading 0 = north (-z), right = +x
    const ahead = worldToEgo(100, -50, 100, 0, 0)
    expect(ahead.forward).toBeCloseTo(50, 3)
    expect(ahead.right).toBeCloseTo(0, 3)

    const right = worldToEgo(105, 0, 100, 0, 0)
    expect(right.right).toBeCloseTo(5, 3)
    expect(right.forward).toBeCloseTo(0, 3)
  })

  it('identifies ACC lead vehicle and left/right blind spots', () => {
    const scene = analyzeAssistScene(
      0,
      0,
      0,
      [
        { id: 1, x: 0.4, y: 0, z: -28, heading: 0, speed: 20, accel: 0, width: 2, height: 1.5, length: 4.5, kind: 0, flags: 0 },
        { id: 2, x: -3.6, y: 0, z: 4, heading: 0, speed: 23, accel: 0, width: 2, height: 1.5, length: 4.5, kind: 0, flags: 0 },
        { id: 3, x: 3.8, y: 0, z: -2, heading: 0, speed: 21, accel: 0, width: 2, height: 1.5, length: 4.5, kind: 0, flags: 0 },
      ],
      [],
      [],
    )
    expect(scene.leadVehicle?.id).toBe(1)
    expect(scene.leftBlindSpot).toBe(true)
    expect(scene.rightBlindSpot).toBe(true)
  })

  it('projects farther points higher toward the horizon with smaller scale', () => {
    const near = projectEgo(0, 0, 10, 1600, 600)!
    const far = projectEgo(0, 0, 80, 1600, 600)!
    expect(far.scale).toBeLessThan(near.scale)
    expect(far.y).toBeLessThan(near.y)
  })

  it('generates symmetric reverse wheel tracks when steering is centered', () => {
    const tracks = reverseTrajectory(0)
    expect(tracks.left).toHaveLength(15)
    expect(tracks.left[0].right).toBeCloseTo(-tracks.right[0].right, 4)
  })
})
