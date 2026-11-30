import { useId } from 'react'
import type { ClusterGaugeStyle } from '../../shared/host'

interface DialGaugeProps {
  value: number
  max: number
  label: string
  sublabel?: string
  accent: string
  style: ClusterGaugeStyle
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

/** Open-perimeter tapered pointer polygon (sweeps the scale ring without ever crossing center text). */
function perimeterNeedlePoints(cx: number, cy: number, deg: number, outerR: number, innerR: number, halfBase: number): string {
  const [tipX, tipY] = polar(cx, cy, innerR, deg)
  const [baseX, baseY] = polar(cx, cy, outerR, deg)
  const rad = ((deg - 90) * Math.PI) / 180
  const px = -Math.sin(rad) * halfBase
  const py = Math.cos(rad) * halfBase
  return `${tipX.toFixed(2)},${tipY.toFixed(2)} ${(baseX + px).toFixed(2)},${(baseY + py).toFixed(2)} ${(baseX - px).toFixed(2)},${(baseY - py).toFixed(2)}`
}

export function DialGauge({
  value,
  max,
  label,
  sublabel,
  accent,
  style,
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
  const glowId = `${uid}-glow`

  const cx = 200
  const cy = 200
  const safeMax = Math.max(1, max)
  const ratio = Math.max(0, Math.min(1, value / safeMax))

  const startDeg = style === 'arc' ? 250 : style === 'minimal' ? 230 : 225
  const sweepDeg = style === 'arc' ? 220 : style === 'minimal' ? 260 : 270
  const valueDeg = startDeg + ratio * sweepDeg

  const isRedActive = redlineStart !== undefined && ratio >= redlineStart
  const activeColor = isRedActive ? '#FF453A' : evMode ? '#30D158' : accent

  const r = style === 'ring' ? 160 : style === 'arc' ? 166 : 164
  const trackWidth =
    style === 'minimal' ? 3.5 : style === 'ring' ? 17 : style === 'arc' ? 9.5 : style === 'classic' ? 4 : style === 'flat' ? 12 : 9

  const subDivisions = style === 'classic' ? 5 : style === 'sport' ? 4 : style === 'arc' ? 3 : 2
  const totalTicks = majorTicks * subDivisions

  const ticks = Array.from({ length: totalTicks + 1 }, (_, i) => {
    const frac = i / totalTicks
    const deg = startDeg + frac * sweepDeg
    const isMajor = i % subDivisions === 0
    const isMid = !isMajor && subDivisions % 2 === 0 && i % (subDivisions / 2) === 0
    const tickVal = frac * safeMax
    const isRed = redlineStart !== undefined && frac >= redlineStart
    const isEco = ecoBand !== undefined && frac >= ecoBand[0] && frac <= ecoBand[1]
    const proximity = Math.max(0, 1 - Math.abs(frac - ratio) * 4.5)
    return { i, frac, deg, isMajor, isMid, tickVal, isRed, isEco, proximity }
  })

  // Flat style segmented bars (36 crisp geometric segments)
  const flatSegments =
    style === 'flat'
      ? Array.from({ length: 36 }, (_, idx) => {
          const segStart = idx / 36
          const segEnd = (idx + 0.72) / 36
          const mid = (segStart + segEnd) / 2
          const lit = mid <= ratio + 0.01
          const segRed = redlineStart !== undefined && mid >= redlineStart
          const segEco = ecoBand !== undefined && mid >= ecoBand[0] && mid <= ecoBand[1]
          return {
            idx,
            d: arcPath(cx, cy, r, startDeg + segStart * sweepDeg, startDeg + segEnd * sweepDeg),
            lit,
            segRed,
            segEco,
          }
        })
      : []

  // Ring style 60 precision chrono notches
  const ringNotches =
    style === 'ring'
      ? Array.from({ length: 61 }, (_, idx) => {
          const frac = idx / 60
          const deg = startDeg + frac * sweepDeg
          const isMajor = idx % 10 === 0
          const [x1, y1] = polar(cx, cy, 184, deg)
          const [x2, y2] = polar(cx, cy, isMajor ? 176 : 179.5, deg)
          const isRed = redlineStart !== undefined && frac >= redlineStart
          return { idx, x1, y1, x2, y2, isMajor, isRed, passed: frac <= ratio }
        })
      : []

  const targetRatio =
    targetValue != null && targetValue > 0 ? Math.max(0, Math.min(1, targetValue / safeMax)) : null
  const targetDeg = targetRatio != null ? startDeg + targetRatio * sweepDeg : null
  const [tipX, tipY] = polar(cx, cy, r, valueDeg)

  const showNumbers = style === 'sport' || style === 'classic' || style === 'flat' || style === 'arc'
  const showRimPointer = style === 'sport' || style === 'classic' || style === 'flat'

  return (
    <div
      className={`cl-dial cl-dial-${style}`}
      style={size ? { width: size, height: size } : undefined}
    >
      <svg viewBox="0 0 400 400" className="cl-dial-svg" aria-hidden="true">
        <defs>
          <linearGradient id={gradId} x1="15%" y1="88%" x2="85%" y2="12%">
            <stop offset="0%" stopColor={activeColor} stopOpacity="0.28" />
            <stop offset="65%" stopColor={activeColor} stopOpacity="0.88" />
            <stop offset="100%" stopColor={activeColor} stopOpacity="1" />
          </linearGradient>
          <filter id={glowId} x="-20%" y="-20%" width="140%" height="140%">
            <feGaussianBlur stdDeviation="3.2" result="blur" />
            <feComposite in="SourceGraphic" in2="blur" operator="over" />
          </filter>
        </defs>

        {/* Outer reference bezel hairlines */}
        {style === 'classic' && (
          <>
            <circle cx={cx} cy={cy} r={188} fill="none" stroke="rgba(255,255,255,0.12)" strokeWidth="1" />
            <circle cx={cx} cy={cy} r={181} fill="none" stroke="rgba(255,255,255,0.06)" strokeWidth="1" />
          </>
        )}
        {style === 'sport' && (
          <circle cx={cx} cy={cy} r={185} fill="none" stroke="rgba(255,255,255,0.08)" strokeWidth="1" />
        )}
        {style === 'ring' && (
          <circle cx={cx} cy={cy} r={139} fill="none" stroke="rgba(255,255,255,0.08)" strokeWidth="1" />
        )}

        {/* Eco-band & redline secondary micro-rails (tucked cleanly outside main track) */}
        {ecoBand && style !== 'flat' && (
          <path
            d={arcPath(cx, cy, style === 'ring' ? 145 : 175, startDeg + ecoBand[0] * sweepDeg, startDeg + ecoBand[1] * sweepDeg)}
            fill="none"
            stroke="rgba(48, 209, 88, 0.48)"
            strokeWidth="2.5"
            strokeLinecap="round"
          />
        )}
        {redlineStart !== undefined && style !== 'flat' && (
          <path
            d={arcPath(cx, cy, style === 'ring' ? 145 : 175, startDeg + redlineStart * sweepDeg, startDeg + sweepDeg)}
            fill="none"
            stroke="rgba(255, 69, 58, 0.72)"
            strokeWidth="2.8"
            strokeLinecap="round"
          />
        )}

        {/* Base track & active sweep */}
        {style === 'flat' ? (
          <g>
            {flatSegments.map((seg) => (
              <path
                key={seg.idx}
                d={seg.d}
                fill="none"
                stroke={
                  seg.lit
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
            ))}
          </g>
        ) : (
          <>
            <path
              d={arcPath(cx, cy, r, startDeg, startDeg + sweepDeg)}
              fill="none"
              stroke={style === 'minimal' ? 'rgba(255,255,255,0.16)' : 'rgba(255,255,255,0.09)'}
              strokeWidth={trackWidth}
              strokeLinecap="round"
            />
            {ratio > 0.004 && (
              <path
                d={arcPath(cx, cy, r, startDeg, valueDeg)}
                fill="none"
                stroke={style === 'minimal' ? activeColor : `url(#${gradId})`}
                strokeWidth={style === 'minimal' ? 4.2 : trackWidth}
                strokeLinecap="round"
                filter={style === 'sport' || style === 'arc' ? `url(#${glowId})` : undefined}
              />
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
                  ? 'rgba(255, 69, 58, 0.75)'
                  : n.passed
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
        {style !== 'ring' &&
          ticks.map((t) => {
            if (style === 'minimal') {
              if (!t.isMajor) return null
              const [dx, dy] = polar(cx, cy, r - 12, t.deg)
              return (
                <circle
                  key={t.i}
                  cx={dx}
                  cy={dy}
                  r={1.7}
                  fill={t.isRed ? 'rgba(255,69,58,0.7)' : t.frac <= ratio ? 'rgba(255,255,255,0.72)' : 'rgba(255,255,255,0.2)'}
                />
              )
            }

            const outerTickR = style === 'classic' ? 176 : r - trackWidth / 2 - 5
            const len = t.isMajor ? (style === 'classic' ? 16 : 12) : t.isMid ? 8.5 : 5.5
            const [x1, y1] = polar(cx, cy, outerTickR, t.deg)
            const [x2, y2] = polar(cx, cy, outerTickR - len, t.deg)
            const [tx, ty] = polar(cx, cy, outerTickR - (style === 'classic' ? 32 : 28), t.deg)

            const tickColor = t.isRed
              ? t.isMajor
                ? '#FF453A'
                : 'rgba(255,69,58,0.52)'
              : t.isMajor
                ? `rgba(255,255,255,${(0.45 + t.proximity * 0.5).toFixed(2)})`
                : `rgba(255,255,255,${(0.14 + t.proximity * 0.24).toFixed(2)})`

            return (
              <g key={t.i}>
                <line
                  x1={x1}
                  y1={y1}
                  x2={x2}
                  y2={y2}
                  stroke={tickColor}
                  strokeWidth={t.isMajor ? (style === 'classic' ? 2.1 : 1.8) : 1.1}
                  strokeLinecap="round"
                />
                {showNumbers && t.isMajor && (
                  <text
                    x={tx}
                    y={ty + 4.5}
                    textAnchor="middle"
                    fill={
                      t.isRed
                        ? '#FF6961'
                        : `rgba(245,247,250,${(0.42 + t.proximity * 0.56).toFixed(2)})`
                    }
                    fontSize={style === 'classic' ? 14.5 : 13}
                    fontWeight={t.proximity > 0.35 ? 650 : 500}
                  >
                    {tickFormatter ? tickFormatter(t.tickVal) : Math.round(t.tickVal)}
                  </text>
                )}
              </g>
            )
          })}

        {/* Cruise control target marker on rim */}
        {targetDeg !== null && (
          <polygon
            points={perimeterNeedlePoints(cx, cy, targetDeg, r + 15, r + 4, 4.5)}
            fill="#30D158"
          />
        )}

        {/* Open-center floating perimeter pointer (never obstructs center typography) */}
        {showRimPointer && (
          <g>
            <polygon
              points={
                style === 'flat'
                  ? perimeterNeedlePoints(cx, cy, valueDeg, r + 12, r - 11, 5.2)
                  : style === 'classic'
                    ? perimeterNeedlePoints(cx, cy, valueDeg, 181, 130, 3.2)
                    : perimeterNeedlePoints(cx, cy, valueDeg, r + 9, r - 24, 3.8)
              }
              fill={style === 'classic' ? '#FFFFFF' : activeColor}
              filter={style === 'sport' ? `url(#${glowId})` : undefined}
            />
            {style === 'classic' && (
              <circle
                cx={polar(cx, cy, 181, valueDeg)[0]}
                cy={polar(cx, cy, 181, valueDeg)[1]}
                r={3.2}
                fill={activeColor}
              />
            )}
          </g>
        )}

        {/* Luminous leading tip dot for arc / minimal / ring */}
        {(style === 'arc' || style === 'minimal' || style === 'ring') && ratio > 0.004 && (
          <circle
            cx={tipX}
            cy={tipY}
            r={style === 'minimal' ? 4 : style === 'ring' ? 5.2 : 5.5}
            fill="#FFFFFF"
            stroke={activeColor}
            strokeWidth={style === 'minimal' ? 2 : 2.6}
          />
        )}
      </svg>

      {/* Unobstructed centered optical digital readout */}
      <div className="cl-dial-center">
        <div className="cl-dial-value">{Math.round(value)}</div>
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
      </div>
    </div>
  )
}

interface SpeedLimitSignProps {
  limitMs: number
  nextLimitMs?: number | null
  mph: boolean
  isAts: boolean
  currentSpeedMs: number
}

export function SpeedLimitSign({ limitMs, nextLimitMs, mph, isAts, currentSpeedMs }: SpeedLimitSignProps) {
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
}
