import type { LaneDirection, LaneHint } from '../../shared/host'
import { useText } from '../state/text'
import type { TurnKind } from './guidance'
import { matchesTurnDirection } from './laneGuidance'

const ARROWS: Record<LaneDirection, { stem: string; head: string }> = {
  straight: {
    stem: 'M24 42V16.5',
    head: 'M24 6 L16.5 16.5 L31.5 16.5 Z',
  },
  left: {
    stem: 'M24 42V26C24 20 20.5 17 15 17H14.5',
    head: 'M5 17 L14.5 10.5 L14.5 23.5 Z',
  },
  right: {
    stem: 'M24 42V26C24 20 27.5 17 33 17H33.5',
    head: 'M43 17 L33.5 10.5 L33.5 23.5 Z',
  },
  'slight-left': {
    stem: 'M24 42V27.5L14.6 18.1',
    head: 'M7.5 11 L19 13.7 L10.2 22.5 Z',
  },
  'slight-right': {
    stem: 'M24 42V27.5L33.4 18.1',
    head: 'M40.5 11 L29 13.7 L37.8 22.5 Z',
  },
  'u-turn': {
    stem: 'M30 42V18a7.5 7.5 0 0 0-15 0v8.5',
    head: 'M15 35.5 L8.8 26.5 L21.2 26.5 Z',
  },
}

function LaneArrow({ direction, className }: { direction: LaneDirection; className?: string }) {
  const { stem, head } = ARROWS[direction]
  return (
    <g className={className}>
      <path d={stem} className="lane-arrow-stem" />
      <path d={head} className="lane-arrow-head" />
    </g>
  )
}

export function LaneRibbon({ hint, activeTurn }: { hint: LaneHint; activeTurn?: TurnKind | null }) {
  const text = useText()
  return (
    <div className="lane-guidance" role="group" aria-label={text.laneGuidance}>
      {hint.lanes.map((lane, index) => {
        const splitByTurn =
          lane.recommended &&
          lane.directions.length > 1 &&
          lane.directions.some((direction) => matchesTurnDirection(direction, activeTurn))
        const secondary = splitByTurn
          ? lane.directions.filter((direction) => !matchesTurnDirection(direction, activeTurn))
          : []
        const primary = splitByTurn
          ? lane.directions.filter((direction) => matchesTurnDirection(direction, activeTurn))
          : lane.directions

        return (
          <div
            key={index}
            className={`lane-guidance-lane${lane.recommended ? ' recommended' : ''}`}
            role="img"
            aria-label={`${index + 1}: ${lane.directions.map((direction) => text.turns[direction]).join(' / ')} · ${lane.recommended ? text.recommendedLane : text.unavailableLane}`}
          >
            <svg viewBox="0 0 48 48" aria-hidden="true">
              {lane.directions.length ? (
                <>
                  {secondary.map((direction) => (
                    <LaneArrow key={direction} direction={direction} className="lane-arrow-secondary" />
                  ))}
                  {primary.map((direction) => (
                    <LaneArrow
                      key={direction}
                      direction={direction}
                      className={splitByTurn ? 'lane-arrow-primary' : undefined}
                    />
                  ))}
                </>
              ) : (
                <path d="M12 24h24" />
              )}
            </svg>
            {lane.recommended && <span className="lane-recommended-mark" />}
          </div>
        )
      })}
    </div>
  )
}
