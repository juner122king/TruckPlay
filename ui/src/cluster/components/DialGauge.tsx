import { type ReactNode, memo, useId, useMemo } from 'react'
import type { ClusterGaugeStyle } from '../../shared/host'

interface DialGaugeProps {
  value: number
  max: number
  label: string
  sublabel?: string
  accent: string
  style: ClusterGaugeStyle
  /** Visual variant; `'assist'` renders the clean thick-arc widescreen twin-dial style. */
  variant?: 'default' | 'assist'
  /** Optional center hero text overriding `Math.round(value)` (e.g. gear `"D 12"` on tachometer). */
  displayValue?: string
  /** Optional element rendered cleanly below the label inside the dial's bottom opening (e.g. SpeedLimitSign). */
  bottomSlot?: ReactNode
  /** Optional normalized redline start (0..1), e.g. 0.8 for RPM redzone. */
  redlineStart?: number
  /** Optional eco-band range [start, end] (0..1) for truck RPM sweet spot. */
  ecoBand?: [number, number]
  /** Optional target marker value (e.g. cruise control speed). */
  targetValue?: number | null
  /** Optional center badge text (e.g. gear or cruise). */
  badge?: string | null
  badgeColor?: string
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
  variant = 'default',
  displayValue,
  bottomSlot,
  redlineStart,
  ecoBand,
  targetValue,
  badge,
  badgeColor,
  shiftHint,
  majorTicks,
  tickFormatter,
  size,
  evMode = false,
}: DialGaugeProps) {
  const uid = useId()
  const gradId = `${uid}-grad`
  const isAssist = variant === 'assist'

  const safeMax = Math.max(1, max)
  const ratio = Math.max(0, Math.min(1, value / safeMax))

  const startDeg = isAssist ? 230 : style === 'arc' ? 250 : style === 'minimal' ? 230 : 225
  const sweepDeg = isAssist ? 260 : style === 'arc' ? 220 : style === 'minimal' ? 260 : 270
  const valueDeg = startDeg + ratio * sweepDeg

  const isRedActive = redlineStart !== undefined && ratio >= redlineStart
  const activeColor = isRedActive ? '#FF453A' : evMode ? '#30D158' : accent

  const r = isAssist ? 166 : style === 'ring' ? 160 : style === 'arc' ? 166 : 164
  const trackWidth = isAssist
    ? 13
    : style === 'minimal'
      ? 3.5
      : style === 'ring'
        ? 17
        : style === 'arc'
          ? 9.5
          : style === 'classic'
            ? 4
            : style === 'flat'
              ? 12
              : 9

  const ecoStart = ecoBand?.[0]
  const ecoEnd = ecoBand?.[1]

  const baseTrackPath = useMemo(() => arcPath(CX, CY, r, startDeg, startDeg + sweepDeg), [r, startDeg, sweepDeg])

  const ecoBandPath = useMemo(() => {
    if (isAssist || ecoStart === undefined || ecoEnd === undefined || style === 'flat') return null
    return arcPath(CX, CY, style === 'ring' ? 145 : 175, startDeg + ecoStart * sweepDeg, startDeg + ecoEnd * sweepDeg)
  }, [isAssist, ecoStart, ecoEnd, style, startDeg, sweepDeg])

  const redlinePath = useMemo(() => {
    if (redlineStart === undefined || (!isAssist && style === 'flat')) return null
    const redR = isAssist ? r : style === 'ring' ? 145 : 175
    return arcPath(CX, CY, redR, startDeg + redlineStart * sweepDeg, startDeg + sweepDeg)
  }, [redlineStart, isAssist, r, style, startDeg, sweepDeg])

  const assistRedEndCap = useMemo(() => {
    if (!isAssist || redlineStart === undefined) return null
    return polar(CX, CY, r, startDeg + sweepDeg)
  }, [isAssist, redlineStart, r, startDeg, sweepDeg])

  const ticks = useMemo(() => {
    if (!isAssist && style === 'ring') return []
    const subDivisions = isAssist ? 1 : style === 'classic' ? 5 : style === 'sport' ? 4 : style === 'arc' ? 3 : 2
    const totalTicks = majorTicks * subDivisions
    const outerTickR = isAssist ? r - trackWidth / 2 - 11 : style === 'classic' ? 176 : r - trackWidth / 2 - 5
    const numOffset = isAssist ? 24 : style === 'classic' ? 32 : 28

    return Array.from({ length: totalTicks + 1 }, (_, i) => {
      const frac = i / totalTicks
      const deg = startDeg + frac * sweepDeg
      const isMajor = i % subDivisions === 0
      const majorIdx = isMajor ? i / subDivisions : -1
      const isMid = !isMajor && subDivisions % 2 === 0 && i % (subDivisions / 2) === 0
      const tickVal = frac * safeMax
      const isRed = redlineStart !== undefined && frac >= redlineStart
      const len = isAssist ? 8.5 : isMajor ? (style === 'classic' ? 16 : 12) : isMid ? 8.5 : 5.5
      const [x1, y1] = polar(CX, CY, outerTickR, deg)
      const [x2, y2] = polar(CX, CY, outerTickR - len, deg)
      const [tx, ty] = polar(CX, CY, outerTickR - numOffset, deg)
      const [dx, dy] = polar(CX, CY, r - 12, deg)
      const labelText = isMajor ? (tickFormatter ? tickFormatter(tickVal) : String(Math.round(tickVal))) : ''
      return { i, frac, isMajor, majorIdx, isRed, x1, y1, x2, y2, tx, ty, dx, dy, labelText }
    })
  }, [isAssist, style, majorTicks, safeMax, redlineStart, r, trackWidth, startDeg, sweepDeg, tickFormatter])

  const flatSegments = useMemo(() => {
    if (isAssist || style !== 'flat') return []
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
  }, [isAssist, style, r, startDeg, sweepDeg, redlineStart, ecoStart, ecoEnd])

  const ringNotches = useMemo(() => {
    if (isAssist || style !== 'ring') return []
    return Array.from({ length: 61 }, (_, idx) => {
      const frac = idx / 60
      const deg = startDeg + frac * sweepDeg
      const isMajor = idx % 10 === 0
      const [x1, y1] = polar(CX, CY, 184, deg)
      const [x2, y2] = polar(CX, CY, isMajor ? 176 : 179.5, deg)
      const isRed = redlineStart !== undefined && frac >= redlineStart
      return { idx, frac, x1, y1, x2, y2, isMajor, isRed }
    })
  }, [isAssist, style, startDeg, sweepDeg, redlineStart])

  const needlePoints = useMemo(() => {
    if (style === 'flat') return uprightNeedlePoints(r + 12, r - 11, 5.2)
    if (style === 'classic') return uprightNeedlePoints(181, 130, 3.2)
    return uprightNeedlePoints(r + 9, r - 24, 3.8)
  }, [style, r])

  const targetPoints = useMemo(() => uprightNeedlePoints(r + 15, r + 4, 4.5), [r])

  const targetRatio =
    !isAssist && targetValue != null && targetValue > 0 ? Math.max(0, Math.min(1, targetValue / safeMax)) : null
  const targetDeg = targetRatio != null ? startDeg + targetRatio * sweepDeg : null

  const showNumbers = isAssist || style === 'sport' || style === 'classic' || style === 'flat' || style === 'arc'
  const showRimPointer = !isAssist && (style === 'sport' || style === 'classic' || style === 'flat')
  const nearestMajorIdx = Math.round(ratio * majorTicks)
  const dashOffset = Math.max(0, 1 - ratio)
  const activeStrokeWidth = isAssist ? trackWidth : style === 'minimal' ? 4.2 : trackWidth
  const assistRedColor = isRedActive ? '#FF453A' : 'rgba(205, 58, 52, 0.72)'

  return (
    <div
      className={`cl-dial ${isAssist ? 'cl-dial-assist' : `cl-dial-${style}`}`}
      style={size ? { width: size, height: size } : undefined}
    >
      <svg viewBox="0 0 400 400" className="cl-dial-svg" aria-hidden="true">
        <defs>
          <linearGradient id={gradId} x1="15%" y1="88%" x2="85%" y2="12%">
            <stop offset="0%" stopColor={activeColor} stopOpacity="0.28" />
            <stop offset="65%" stopColor={activeColor} stopOpacity="0.88" />
            <stop offset="100%" stopColor={activeColor} stopOpacity="1" />
          </linearGradient>
        </defs>

        {/* Outer reference bezel hairlines */}
        {!isAssist && style === 'classic' && (
          <>
            <circle cx={CX} cy={CY} r={188} fill="none" stroke="rgba(255,255,255,0.12)" strokeWidth="1" />
            <circle cx={CX} cy={CY} r={181} fill="none" stroke="rgba(255,255,255,0.06)" strokeWidth="1" />
          </>
        )}
        {!isAssist && style === 'sport' && (
          <circle cx={CX} cy={CY} r={185} fill="none" stroke="rgba(255,255,255,0.08)" strokeWidth="1" />
        )}
        {!isAssist && style === 'ring' && (
          <circle cx={CX} cy={CY} r={139} fill="none" stroke="rgba(255,255,255,0.08)" strokeWidth="1" />
        )}

        {/* Eco-band & redline secondary micro-rails (default variant) */}
        {ecoBandPath && (
          <path d={ecoBandPath} fill="none" stroke="rgba(48, 209, 88, 0.48)" strokeWidth="2.5" strokeLinecap="round" />
        )}
        {!isAssist && redlinePath && (
          <path d={redlinePath} fill="none" stroke="rgba(255, 69, 58, 0.72)" strokeWidth="2.8" strokeLinecap="round" />
        )}

        {/* Base track & active sweep */}
        {!isAssist && style === 'flat' ? (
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
                        ? '#FF453A'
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
              stroke={
                isAssist
                  ? 'rgba(255,255,255,0.14)'
                  : style === 'minimal'
                    ? 'rgba(255,255,255,0.16)'
                    : 'rgba(255,255,255,0.09)'
              }
              strokeWidth={trackWidth}
              strokeLinecap="round"
            />
            {isAssist && redlinePath && (
              <>
                <path
                  d={redlinePath}
                  fill="none"
                  stroke={assistRedColor}
                  strokeWidth={trackWidth}
                  strokeLinecap="butt"
                />
                {assistRedEndCap && (
                  <circle cx={assistRedEndCap[0]} cy={assistRedEndCap[1]} r={trackWidth / 2} fill={assistRedColor} />
                )}
              </>
            )}
            {ratio > 0.004 && (
              <>
                {(isAssist || style === 'sport' || style === 'arc') && (
                  <path
                    d={baseTrackPath}
                    fill="none"
                    stroke={activeColor}
                    strokeWidth={activeStrokeWidth + (isAssist ? 5 : 7)}
                    strokeOpacity={isAssist ? 0.16 : 0.24}
                    strokeLinecap="round"
                    pathLength={1}
                    strokeDasharray="1 2"
                    strokeDashoffset={dashOffset}
                  />
                )}
                <path
                  d={baseTrackPath}
                  fill="none"
                  stroke={isAssist || style === 'minimal' ? activeColor : `url(#${gradId})`}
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
        {!isAssist &&
          style === 'ring' &&
          ringNotches.map((n) => (
            <line
              key={n.idx}
              x1={n.x1}
              y1={n.y1}
              x2={n.x2}
              y2={n.y2}
              stroke={
                n.isRed
                  ? 'rgba(255, 69, 58, 0.75)'
                  : n.frac <= ratio
                    ? 'rgba(255,255,255,0.58)'
                    : n.isMajor
                      ? 'rgba(255,255,255,0.28)'
                      : 'rgba(255,255,255,0.10)'
              }
              strokeWidth={n.isMajor ? 1.8 : 1.1}
              strokeLinecap="round"
            />
          ))}

        {/* Calibrated ticks + numerals */}
        {(isAssist || style !== 'ring') &&
          ticks.map((t) => {
            if (!isAssist && style === 'minimal') {
              if (!t.isMajor) return null
              return (
                <circle
                  key={t.i}
                  cx={t.dx}
                  cy={t.dy}
                  r={1.7}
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

            const isNearestMajor = !isAssist && t.isMajor && t.majorIdx === nearestMajorIdx
            const tickColor = isAssist
              ? 'rgba(255,255,255,0.34)'
              : t.isRed
                ? t.isMajor
                  ? '#FF453A'
                  : 'rgba(255,69,58,0.52)'
                : t.isMajor
                  ? isNearestMajor
                    ? 'rgba(255,255,255,0.95)'
                    : 'rgba(255,255,255,0.50)'
                  : 'rgba(255,255,255,0.16)'

            return (
              <g key={t.i}>
                <line
                  x1={t.x1}
                  y1={t.y1}
                  x2={t.x2}
                  y2={t.y2}
                  stroke={tickColor}
                  strokeWidth={isAssist ? 1.6 : t.isMajor ? (style === 'classic' ? 2.1 : 1.8) : 1.1}
                  strokeLinecap="round"
                />
                {showNumbers && t.isMajor && (
                  <text
                    x={t.tx}
                    y={t.ty + (isAssist ? 5.5 : 4.5)}
                    textAnchor="middle"
                    fill={
                      isAssist
                        ? 'rgba(245,247,250,0.68)'
                        : t.isRed
                          ? '#FF6961'
                          : isNearestMajor
                            ? 'rgba(245,247,250,0.98)'
                            : 'rgba(245,247,250,0.48)'
                    }
                    fontSize={isAssist ? 16 : style === 'classic' ? 14.5 : 13}
                    fontWeight={550}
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
            <polygon points={targetPoints} fill="#30D158" />
          </g>
        )}

        {/* Open-center floating perimeter pointer (never obstructs center typography) */}
        {showRimPointer && (
          <g transform={`rotate(${valueDeg.toFixed(2)} ${CX} ${CY})`}>
            {style === 'sport' && (
              <polygon
                points={needlePoints}
                fill={activeColor}
                stroke={activeColor}
                strokeWidth={7}
                strokeLinejoin="round"
                opacity={0.24}
              />
            )}
            <polygon points={needlePoints} fill={style === 'classic' ? '#FFFFFF' : activeColor} />
            {style === 'classic' && <circle cx={CX} cy={CY - 181} r={3.2} fill={activeColor} />}
          </g>
        )}

        {/* Luminous leading tip dot for arc / minimal / ring */}
        {!isAssist && (style === 'arc' || style === 'minimal' || style === 'ring') && ratio > 0.004 && (
          <g transform={`rotate(${valueDeg.toFixed(2)} ${CX} ${CY})`}>
            <circle
              cx={CX}
              cy={CY - r}
              r={style === 'minimal' ? 4 : style === 'ring' ? 5.2 : 5.5}
              fill="#FFFFFF"
              stroke={activeColor}
              strokeWidth={style === 'minimal' ? 2 : 2.6}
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
          <div className="cl-dial-badge-row">
            {badge && (
              <span className="cl-dial-badge" style={{ color: badgeColor ?? activeColor }}>
                {badge}
              </span>
            )}
            {shiftHint && (
              <span
                className={`cl-shift-hint cl-shift-${shiftHint}`}
                aria-label={shiftHint === 'up' ? 'Shift up' : 'Shift down'}
              >
                {shiftHint === 'up' ? '▲' : '▼'}
              </span>
            )}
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
  const current = Math.round(Math.abs(currentSpeedMs) * (mph ? 2.236936 : 3.6))
  const over = current > limit + (mph ? 3 : 5)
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
