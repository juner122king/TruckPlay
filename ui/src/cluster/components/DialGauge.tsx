import { type ReactNode, memo, useId, useMemo } from 'react'
import type { ClusterGaugeStyle } from '../../shared/host'
import { computeSweptRatio } from '../hooks/useClusterStartupSweep'
import { isOverspeed } from '../state/clusterStore'
import { GearBadge } from './GearBadge'

interface DialGaugeProps {
  value: number
  max: number
  label: string
  sublabel?: string
  accent: string
  style: ClusterGaugeStyle
  /** Optional center hero text overriding `Math.round(value)`. */
  displayValue?: string
  /** Optional element rendered cleanly below the label inside the dial's bottom opening. */
  bottomSlot?: ReactNode
  /** Optional startup self-check normalized sweep progress (0..1) or null when idle. */
  sweepProgress?: number | null
  /** Optional normalized redline start (0..1), e.g. 0.8 for RPM redzone. */
  redlineStart?: number
  /** Optional eco-band range [start, end] (0..1) for truck RPM sweet spot. */
  ecoBand?: [number, number]
  /** Optional target marker value (e.g. cruise control speed). */
  targetValue?: number | null
  /** Optional gear badge text (e.g. "D12"). */
  badge?: string | null
  /** Optional shift arrow ('up' | 'down'). */
  shiftHint?: 'up' | 'down' | null
  /** Number of major ticks around the arc. */
  majorTicks: number
  tickFormatter?: (v: number) => string
  /** Optional fixed size override; defaults to fluid CSS `--cl-dial-size`. */
  size?: number
  /** EV power/regen styling. */
  evMode?: boolean
}

const CX = 200
const CY = 200

function polar(cx: number, cy: number, r: number, deg: number): [number, number] {
  const rad = ((deg - 90) * Math.PI) / 180
  return [cx + r * Math.cos(rad), cy + r * Math.sin(rad)]
}

function arcPath(cx: number, cy: number, r: number, startDeg: number, endDeg: number): string {
  const span = Math.max(0.05, Math.abs(endDeg - startDeg))
  const [sx, sy] = polar(cx, cy, r, startDeg)
  const [ex, ey] = polar(cx, cy, r, endDeg)
  const large = span > 180 ? 1 : 0
  const sweep = endDeg >= startDeg ? 1 : 0
  return `M ${sx.toFixed(2)} ${sy.toFixed(2)} A ${r} ${r} 0 ${large} ${sweep} ${ex.toFixed(2)} ${ey.toFixed(2)}`
}

/** Static upright (deg = 0) tapered pointer polygon around (CX, CY), rotated via SVG `<g transform="rotate(...)">`. */
function uprightNeedlePoints(outerR: number, innerR: number, halfBase: number): string {
  const tipY = CY - innerR
  const baseY = CY - outerR
  return `${CX.toFixed(2)},${tipY.toFixed(2)} ${(CX + halfBase).toFixed(2)},${baseY.toFixed(2)} ${(CX - halfBase).toFixed(2)},${baseY.toFixed(2)}`
}

export const DialGauge = memo(function DialGauge({
  value,
  max,
  label,
  sublabel,
  accent,
  style,
  displayValue,
  bottomSlot,
  sweepProgress = null,
  redlineStart,
  ecoBand,
  targetValue,
  badge,
  shiftHint,
  majorTicks,
  tickFormatter,
  size,
  evMode = false,
}: DialGaugeProps) {
  const uid = useId()
  const gradId = `${uid}-grad`

  const safeMax = Math.max(1, max)
  const actualRatio = Math.max(0, Math.min(1, value / safeMax))
  const ratio = sweepProgress !== null ? computeSweptRatio(sweepProgress, actualRatio) : actualRatio

  const startDeg = style === 'arc' ? 250 : style === 'minimal' ? 230 : 225
  const sweepDeg = style === 'arc' ? 220 : style === 'minimal' ? 260 : 270
  const valueDeg = startDeg + ratio * sweepDeg

  const isRedActive = redlineStart !== undefined && ratio >= redlineStart
  const activeColor = isRedActive ? 'var(--cl-red)' : evMode ? 'var(--cl-green)' : accent

  const r = style === 'ring' ? 160 : style === 'arc' ? 166 : 164
  const trackWidth =
    style === 'minimal'
      ? 3.5
      : style === 'ring'
        ? 16
        : style === 'arc'
          ? 9
          : style === 'classic'
            ? 4
            : style === 'flat'
              ? 11
              : 8.5

  const ecoStart = ecoBand?.[0]
  const ecoEnd = ecoBand?.[1]

  const baseTrackPath = useMemo(() => arcPath(CX, CY, r, startDeg, startDeg + sweepDeg), [r, startDeg, sweepDeg])

  const ecoBandPath = useMemo(() => {
    if (ecoStart === undefined || ecoEnd === undefined || style === 'flat') return null
    return arcPath(CX, CY, style === 'ring' ? 145 : 175, startDeg + ecoStart * sweepDeg, startDeg + ecoEnd * sweepDeg)
  }, [ecoStart, ecoEnd, style, startDeg, sweepDeg])

  const redlinePath = useMemo(() => {
    if (redlineStart === undefined || style === 'flat') return null
    const redR = style === 'ring' ? 145 : 175
    return arcPath(CX, CY, redR, startDeg + redlineStart * sweepDeg, startDeg + sweepDeg)
  }, [redlineStart, style, startDeg, sweepDeg])

  const ticks = useMemo(() => {
    if (style === 'ring') return []
    const subDivisions = style === 'classic' ? 5 : style === 'sport' ? 4 : style === 'arc' ? 3 : 2
    const totalTicks = majorTicks * subDivisions
    const outerTickR = style === 'classic' ? 176 : r - trackWidth / 2 - 5
    const numOffset = style === 'classic' ? 31 : 27

    return Array.from({ length: totalTicks + 1 }, (_, i) => {
      const frac = i / totalTicks
      const deg = startDeg + frac * sweepDeg
      const isMajor = i % subDivisions === 0
      const majorIdx = isMajor ? i / subDivisions : -1
      const isMid = !isMajor && subDivisions % 2 === 0 && i % (subDivisions / 2) === 0
      const tickVal = frac * safeMax
      const isRed = redlineStart !== undefined && frac >= redlineStart
      const len = isMajor ? (style === 'classic' ? 15 : 11.5) : isMid ? 8 : 5
      const [x1, y1] = polar(CX, CY, outerTickR, deg)
      const [x2, y2] = polar(CX, CY, outerTickR - len, deg)
      const [tx, ty] = polar(CX, CY, outerTickR - numOffset, deg)
      const [dx, dy] = polar(CX, CY, r - 12, deg)
      const labelText = isMajor ? (tickFormatter ? tickFormatter(tickVal) : String(Math.round(tickVal))) : ''
      return { i, frac, isMajor, majorIdx, isRed, x1, y1, x2, y2, tx, ty, dx, dy, labelText }
    })
  }, [style, majorTicks, safeMax, redlineStart, r, trackWidth, startDeg, sweepDeg, tickFormatter])

  const flatSegments = useMemo(() => {
    if (style !== 'flat') return []
    return Array.from({ length: 36 }, (_, idx) => {
      const segStart = idx / 36
      const segEnd = (idx + 0.72) / 36
      const mid = (segStart + segEnd) / 2
      const segRed = redlineStart !== undefined && mid >= redlineStart
      const segEco = ecoStart !== undefined && ecoEnd !== undefined && mid >= ecoStart && mid <= ecoEnd
      return {
        idx,
        mid,
        d: arcPath(CX, CY, r, startDeg + segStart * sweepDeg, startDeg + segEnd * sweepDeg),
        segRed,
        segEco,
      }
    })
  }, [style, r, startDeg, sweepDeg, redlineStart, ecoStart, ecoEnd])

  const ringNotches = useMemo(() => {
    if (style !== 'ring') return []
    return Array.from({ length: 61 }, (_, idx) => {
      const frac = idx / 60
      const deg = startDeg + frac * sweepDeg
      const isMajor = idx % 10 === 0
      const [x1, y1] = polar(CX, CY, 184, deg)
      const [x2, y2] = polar(CX, CY, isMajor ? 176 : 179.5, deg)
      const isRed = redlineStart !== undefined && frac >= redlineStart
      return { idx, frac, x1, y1, x2, y2, isMajor, isRed }
    })
  }, [style, startDeg, sweepDeg, redlineStart])

  const needlePoints = useMemo(() => {
    if (style === 'flat') return uprightNeedlePoints(r + 12, r - 11, 5)
    if (style === 'classic') return uprightNeedlePoints(181, 130, 3)
    return uprightNeedlePoints(r + 9, r - 23, 3.6)
  }, [style, r])

  const targetPoints = useMemo(() => uprightNeedlePoints(r + 15, r + 4, 4.5), [r])

  const targetRatio = targetValue != null && targetValue > 0 ? Math.max(0, Math.min(1, targetValue / safeMax)) : null
  const targetDeg = targetRatio != null ? startDeg + targetRatio * sweepDeg : null

  const showNumbers = style === 'sport' || style === 'classic' || style === 'flat' || style === 'arc'
  const showRimPointer = style === 'sport' || style === 'classic' || style === 'flat'
  const nearestMajorIdx = Math.round(ratio * majorTicks)
  const dashOffset = Math.max(0, 1 - ratio)
  const activeStrokeWidth = style === 'minimal' ? 4 : trackWidth

  return (
    <div className={`cl-dial cl-dial-${style}`} style={size ? { width: size, height: size } : undefined}>
      <svg viewBox="0 0 400 400" className="cl-dial-svg" aria-hidden="true">
        <defs>
          <linearGradient id={gradId} x1="15%" y1="88%" x2="85%" y2="12%">
            <stop offset="0%" stopColor={activeColor} stopOpacity="0.28" />
            <stop offset="65%" stopColor={activeColor} stopOpacity="0.88" />
            <stop offset="100%" stopColor={activeColor} stopOpacity="1" />
          </linearGradient>
        </defs>

        {/* Outer reference bezel hairlines */}
        {style === 'classic' && (
          <>
            <circle cx={CX} cy={CY} r={188} fill="none" stroke="rgba(255,255,255,0.11)" strokeWidth="1" />
            <circle cx={CX} cy={CY} r={181} fill="none" stroke="rgba(255,255,255,0.06)" strokeWidth="1" />
          </>
        )}
        {style === 'sport' && (
          <circle cx={CX} cy={CY} r={185} fill="none" stroke="rgba(255,255,255,0.08)" strokeWidth="1" />
        )}
        {style === 'ring' && (
          <circle cx={CX} cy={CY} r={139} fill="none" stroke="rgba(255,255,255,0.08)" strokeWidth="1" />
        )}

        {/* Eco-band & redline secondary micro-rails */}
        {ecoBandPath && (
          <path d={ecoBandPath} fill="none" stroke="rgba(48, 209, 88, 0.44)" strokeWidth="2.4" strokeLinecap="round" />
        )}
        {redlinePath && (
          <path d={redlinePath} fill="none" stroke="rgba(255, 69, 58, 0.7)" strokeWidth="2.6" strokeLinecap="round" />
        )}

        {/* Base track & active sweep */}
        {style === 'flat' ? (
          <g>
            {flatSegments.map((seg) => {
              const lit = seg.mid <= ratio + 0.01
              return (
                <path
                  key={seg.idx}
                  d={seg.d}
                  fill="none"
                  stroke={
                    lit
                      ? seg.segRed
                        ? 'var(--cl-red)'
                        : activeColor
                      : seg.segRed
                        ? 'rgba(255, 69, 58, 0.22)'
                        : seg.segEco
                          ? 'rgba(48, 209, 88, 0.16)'
                          : 'rgba(255, 255, 255, 0.09)'
                  }
                  strokeWidth={trackWidth}
                  strokeLinecap="butt"
                />
              )
            })}
          </g>
        ) : (
          <>
            <path
              d={baseTrackPath}
              fill="none"
              stroke={style === 'minimal' ? 'rgba(255,255,255,0.14)' : 'rgba(255,255,255,0.09)'}
              strokeWidth={trackWidth}
              strokeLinecap="round"
            />
            {ratio > 0.004 && (
              <>
                {(style === 'sport' || style === 'arc') && (
                  <path
                    d={baseTrackPath}
                    fill="none"
                    stroke={activeColor}
                    strokeWidth={activeStrokeWidth + 6}
                    strokeOpacity={0.18}
                    strokeLinecap="round"
                    pathLength={1}
                    strokeDasharray="1 2"
                    strokeDashoffset={dashOffset}
                  />
                )}
                <path
                  d={baseTrackPath}
                  fill="none"
                  stroke={style === 'minimal' ? activeColor : `url(#${gradId})`}
                  strokeWidth={activeStrokeWidth}
                  strokeLinecap="round"
                  pathLength={1}
                  strokeDasharray="1 2"
                  strokeDashoffset={dashOffset}
                />
              </>
            )}
          </>
        )}

        {/* Ring style outer 60-notch precision bezel */}
        {style === 'ring' &&
          ringNotches.map((n) => (
            <line
              key={n.idx}
              x1={n.x1}
              y1={n.y1}
              x2={n.x2}
              y2={n.y2}
              stroke={
                n.isRed
                  ? 'rgba(255, 69, 58, 0.72)'
                  : n.frac <= ratio
                    ? 'rgba(255,255,255,0.56)'
                    : n.isMajor
                      ? 'rgba(255,255,255,0.28)'
                      : 'rgba(255,255,255,0.1)'
              }
              strokeWidth={n.isMajor ? 1.8 : 1.1}
              strokeLinecap="round"
            />
          ))}

        {/* Calibrated ticks + numerals */}
        {style !== 'ring' &&
          ticks.map((t) => {
            if (style === 'minimal') {
              if (!t.isMajor) return null
              return (
                <circle
                  key={t.i}
                  cx={t.dx}
                  cy={t.dy}
                  r={1.6}
                  fill={
                    t.isRed
                      ? 'rgba(255,69,58,0.7)'
                      : t.frac <= ratio
                        ? 'rgba(255,255,255,0.72)'
                        : 'rgba(255,255,255,0.2)'
                  }
                />
              )
            }

            const isNearestMajor = t.isMajor && t.majorIdx === nearestMajorIdx
            const tickColor = t.isRed
              ? t.isMajor
                ? 'var(--cl-red)'
                : 'rgba(255,69,58,0.52)'
              : t.isMajor
                ? isNearestMajor
                  ? 'rgba(255,255,255,0.92)'
                  : 'rgba(255,255,255,0.48)'
                : 'rgba(255,255,255,0.16)'

            return (
              <g key={t.i}>
                <line
                  x1={t.x1}
                  y1={t.y1}
                  x2={t.x2}
                  y2={t.y2}
                  stroke={tickColor}
                  strokeWidth={t.isMajor ? (style === 'classic' ? 2 : 1.7) : 1.1}
                  strokeLinecap="round"
                />
                {showNumbers && t.isMajor && (
                  <text
                    x={t.tx}
                    y={t.ty + 4.5}
                    textAnchor="middle"
                    fill={t.isRed ? '#FF6961' : isNearestMajor ? 'rgba(245,247,250,0.94)' : 'rgba(245,247,250,0.46)'}
                    fontSize={style === 'classic' ? 14 : 12.5}
                    fontWeight={500}
                  >
                    {t.labelText}
                  </text>
                )}
              </g>
            )
          })}

        {/* Cruise control target marker on rim */}
        {targetDeg !== null && (
          <g transform={`rotate(${targetDeg.toFixed(2)} ${CX} ${CY})`}>
            <polygon points={targetPoints} fill="var(--cl-green)" />
          </g>
        )}

        {/* Open-center floating perimeter pointer */}
        {showRimPointer && (
          <g transform={`rotate(${valueDeg.toFixed(2)} ${CX} ${CY})`}>
            {style === 'sport' && (
              <polygon
                points={needlePoints}
                fill={activeColor}
                stroke={activeColor}
                strokeWidth={6}
                strokeLinejoin="round"
                opacity={0.2}
              />
            )}
            <polygon points={needlePoints} fill={style === 'classic' ? '#FFFFFF' : activeColor} />
            {style === 'classic' && <circle cx={CX} cy={CY - 181} r={3} fill={activeColor} />}
          </g>
        )}

        {/* Luminous leading tip dot for arc / minimal / ring */}
        {(style === 'arc' || style === 'minimal' || style === 'ring') && ratio > 0.004 && (
          <g transform={`rotate(${valueDeg.toFixed(2)} ${CX} ${CY})`}>
            <circle
              cx={CX}
              cy={CY - r}
              r={style === 'minimal' ? 3.8 : style === 'ring' ? 5 : 5.2}
              fill="#FFFFFF"
              stroke={activeColor}
              strokeWidth={style === 'minimal' ? 2 : 2.5}
            />
          </g>
        )}
      </svg>

      {/* Unobstructed centered optical digital readout */}
      <div className="cl-dial-center">
        <div className="cl-dial-value">{displayValue ?? Math.round(value)}</div>
        <div className="cl-dial-label">{label}</div>
        {sublabel && <div className="cl-dial-sublabel">{sublabel}</div>}
        {(badge || shiftHint) && (
          <div className="cl-dial-bottom-slot">
            <GearBadge label={badge ?? ''} shiftHint={shiftHint} visible={Boolean(badge)} />
          </div>
        )}
        {bottomSlot && <div className="cl-dial-bottom-slot">{bottomSlot}</div>}
      </div>
    </div>
  )
})

interface SpeedLimitSignProps {
  limitMs: number
  nextLimitMs?: number | null
  mph: boolean
  isAts: boolean
  currentSpeedMs: number
}

export const SpeedLimitSign = memo(function SpeedLimitSign({
  limitMs,
  nextLimitMs,
  mph,
  isAts,
  currentSpeedMs,
}: SpeedLimitSignProps) {
  if (!limitMs || limitMs <= 0) return null
  const limit = Math.round(limitMs * (mph ? 2.236936 : 3.6))
  const over = isOverspeed(currentSpeedMs, limitMs, mph)
  const next = nextLimitMs && nextLimitMs > 0 ? Math.round(nextLimitMs * (mph ? 2.236936 : 3.6)) : null

  return (
    <div className="cl-sign-group">
      {isAts ? (
        <div className={`cl-sign-us ${over ? 'cl-sign-over' : ''}`}>
          <span className="cl-sign-us-top">SPEED</span>
          <span className="cl-sign-us-top">LIMIT</span>
          <span className="cl-sign-us-num">{limit}</span>
        </div>
      ) : (
        <div className={`cl-sign-eu ${over ? 'cl-sign-over' : ''}`}>{limit}</div>
      )}
      {next !== null && next !== limit && (
        <div className="cl-sign-next" title="Upcoming speed limit">
          {next}
        </div>
      )}
    </div>
  )
})
