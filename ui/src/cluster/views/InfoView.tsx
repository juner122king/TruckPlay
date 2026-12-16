import { useEffect, useState } from 'react'
import type { ClusterMediaSnapshot } from '../../shared/host'
import { resolveEffectiveAccent } from '../clusterMeta'
import { MusicNoteGlyph, StatusKindGlyph, WeatherGlyph } from '../components/ClusterGlyphs'
import { DriveRail } from '../components/DriveRail'
import {
  type ClusterState,
  computeMediaPosition,
  formatArrivalClock,
  formatClock,
  formatDistance,
  formatDuration,
  formatFuelConsumption,
  formatPressure,
  formatTemperature,
  isZhLang,
} from '../state/clusterStore'

interface Props {
  state: ClusterState
}

function fmtSec(sec: number): string {
  const s = Math.max(0, Math.floor(Number.isFinite(sec) ? sec : 0))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const rem = String(s % 60).padStart(2, '0')
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${rem}` : `${m}:${rem}`
}

function wearTone(wear: number): 'good' | 'warn' | 'danger' {
  if (wear >= 0.25) return 'danger'
  if (wear >= 0.1) return 'warn'
  return 'good'
}

function brakeTempTone(tempC: number): 'good' | 'warn' | 'danger' {
  if (tempC >= 380) return 'danger'
  if (tempC >= 260) return 'warn'
  return 'good'
}

function scaleFactor(pct: number): string {
  return Math.max(0, Math.min(1, pct / 100)).toFixed(4)
}

function useMediaPosition(media: ClusterMediaSnapshot | null, lite: boolean): number {
  const [nowMs, setNowMs] = useState(() => Date.now())
  const ticking = Boolean(
    media &&
    media.playing &&
    !media.loading &&
    !media.live &&
    typeof media.updatedAt === 'number' &&
    Number.isFinite(media.updatedAt),
  )

  useEffect(() => {
    if (!ticking) return
    const timer = setInterval(() => setNowMs(Date.now()), lite ? 1000 : 250)
    return () => clearInterval(timer)
  }, [ticking, lite, media?.updatedAt, media?.position, media?.rate])

  return computeMediaPosition(media, nowMs)
}

/**
 * Consolidated single-page 4-quadrant Info Overview dashboard:
 * Q1 Diagnostics (wear + air/brake temp/coolant/oil/voltage)
 * Q2 Trip Computer (Trip A + Trip B + instant fuel + range + rest timer)
 * Q3 Active Freight Delivery (progress rail + ETA/deadline/weight/damage, or Free Roam telemetry)
 * Q4 Media Now Playing (artwork + EQ + progress bar, or ambient clock & weather)
 */
export function InfoView({ state }: Props) {
  const {
    telemetry: t,
    truck,
    job,
    trip,
    tripB,
    media,
    weather,
    settings,
    profile,
    mph,
    isAts,
    language,
    lite,
    instantFuelL100,
    instantFuelLh,
  } = state
  const zh = isZhLang(language)
  const accent = resolveEffectiveAccent(settings, truck)

  // ── Q1: Diagnostics ─────────────────────────────────────────────────────────
  const wearItems = [
    { label: zh ? '发动机' : 'ENG', value: t.wearEngine ?? 0 },
    { label: zh ? '变速箱' : 'TRN', value: t.wearTransmission ?? 0 },
    { label: zh ? '底盘' : 'CHS', value: t.wearChassis ?? 0 },
    { label: zh ? '轮胎' : 'WHL', value: t.wearWheels ?? 0 },
    {
      label: zh ? '挂车' : 'TRL',
      value: Math.max(t.wearTrailerChassis ?? 0, t.wearTrailerBody ?? 0, t.wearTrailerWheels ?? 0),
    },
  ]
  const worstWear = wearItems.reduce((a, b) => (b.value > a.value ? b : a), wearItems[0])
  const overallIntegrityPct = Math.max(0, 100 - Math.round(worstWear.value * 100))
  const overallTone = wearTone(worstWear.value)

  const airFmt = formatPressure(t.brakeAirPressure ?? 0, mph)
  const oilFmt = formatPressure(t.oilPressure ?? 0, mph)
  const waterFmt = formatTemperature(t.waterTemperature ?? 0, mph)
  const brakeTempC = t.brakeTemperature ?? 0
  const brakeTempFmt = formatTemperature(brakeTempC, mph)
  const brakeTone = brakeTempTone(brakeTempC)
  const battV = t.batteryVoltage ?? 24

  // ── Q2: Trip Computer (Trip A + Trip B + Instant Fuel) ──────────────────────
  const distUnit = mph ? 'mi' : 'km'
  const tripADist = mph ? (trip.distanceKm * 0.621371).toFixed(1) : trip.distanceKm.toFixed(1)
  const tripBDist = mph ? Math.round(tripB.distanceKm * 0.621371) : Math.round(tripB.distanceKm)
  const avgFuelL100 =
    trip.distanceKm > 0.5 ? (trip.fuelUsedL / trip.distanceKm) * 100 : (t.fuelAvgConsumption ?? 0.3) * 100
  const avgFuelFmt = formatFuelConsumption(avgFuelL100, mph)
  const instFuelDisplay = profile.electric
    ? `${Math.round(((t.effectiveThrottle ?? 0) - (t.effectiveBrake ?? 0) * 0.65) * 420)} kW`
    : instantFuelL100 != null
      ? `${formatFuelConsumption(instantFuelL100, mph).value} ${formatFuelConsumption(instantFuelL100, mph).unit}`
      : instantFuelLh != null
        ? `${instantFuelLh.toFixed(1)} L/h`
        : '—'
  const rangeNum = mph ? Math.round(t.fuelRange * 0.621371) : Math.round(t.fuelRange)
  const restMin = t.nextRestStop ?? 0
  const restDisplay = restMin > 0 ? formatDuration(restMin * 60) : zh ? '状态良好' : 'Rested'
  const restWarn = restMin > 0 && restMin <= 90

  // ── Q3: Delivery / Free Roam ────────────────────────────────────────────────
  const totalM = (job?.plannedDistanceKm ?? 0) * 1000
  const remM = t.navigationDistance
  const jobProgress = totalM > 0 ? Math.max(0, Math.min(100, Math.round(((totalM - remM) / totalM) * 100))) : 0
  const dueMinutes = job?.active ? job.deliveryTime - t.gameTime : 0
  const jobLate = dueMinutes < 0
  const cargoDamagePct = Math.round((t.cargoDamage ?? 0) * 100)
  const currency = isAts ? '$' : '€'
  const arrivalClock = formatArrivalClock(t.gameTime, t.multiplayerTimeOffset, t.navigationTime)
  const odoVal = t.odometer
    ? mph
      ? `${Math.round(t.odometer * 0.621371).toLocaleString()} mi`
      : `${Math.round(t.odometer).toLocaleString()} km`
    : '—'
  const peakSpd = mph ? `${Math.round(trip.maxSpeedKmh * 0.621371)} mph` : `${Math.round(trip.maxSpeedKmh)} km/h`

  // ── Q4: Media / Ambient Clock ───────────────────────────────────────────────
  const isLive = Boolean(media?.live)
  const position = useMediaPosition(media, Boolean(lite))
  const mediaProgress = isLive
    ? 100
    : media && media.duration > 0
      ? Math.max(0, Math.min(100, (position / media.duration) * 100))
      : 0
  const clockMin = ((Math.floor(t.gameTime + t.multiplayerTimeOffset) % 1440) + 1440) % 1440
  const weatherKind: 'sun' | 'moon' | 'rain' = weather?.now === 'rain' ? 'rain' : t.lowBeam ? 'moon' : 'sun'

  return (
    <div className="cl-rail-layout">
      <DriveRail state={state} />

      <div className="cl-v-divider" aria-hidden="true" />

      <div className="cl-info-grid">
        {/* Q1: Vehicle Diagnostics */}
        <section className="cl-info-quad">
          <div className="cl-quad-head">
            <span className="cl-quad-kicker">{zh ? '车况诊断' : 'DIAGNOSTICS'}</span>
            <span className={`cl-quad-badge cl-text-${overallTone}`}>
              {zh ? '完好度' : 'HEALTH'} {overallIntegrityPct}%
            </span>
          </div>

          <div className="cl-diag-wear-strip">
            {wearItems.map((item) => {
              const health = Math.max(0, 100 - Math.round(item.value * 100))
              const tone = wearTone(item.value)
              return (
                <div key={item.label} className="cl-diag-wear-pill">
                  <span className="cl-diag-wear-name">{item.label}</span>
                  <div className="cl-diag-wear-bar">
                    <div
                      className={`cl-wear-fill cl-fill-${tone}`}
                      style={{ transform: `scaleX(${scaleFactor(Math.max(4, health))})` }}
                    />
                  </div>
                  <strong className={`cl-diag-wear-val cl-text-${tone}`}>{health}%</strong>
                </div>
              )
            })}
          </div>

          <div className="cl-diag-metrics">
            <div className="cl-diag-kv">
              <span>{zh ? '气压' : 'Air'}</span>
              <strong className={t.brakeAirPressureWarning ? 'cl-text-danger' : undefined}>
                {airFmt.value} <small>{airFmt.unit}</small>
              </strong>
            </div>
            <div className="cl-diag-kv">
              <span>{zh ? '刹温' : 'Brakes'}</span>
              <strong className={brakeTone !== 'good' ? `cl-text-${brakeTone}` : undefined}>
                {brakeTempFmt.value}
                <small>{brakeTempFmt.unit}</small>
              </strong>
            </div>
            <div className="cl-diag-kv">
              <span>{zh ? '水温' : 'Coolant'}</span>
              <strong className={t.waterTemperatureWarning ? 'cl-text-danger' : undefined}>
                {waterFmt.value}
                <small>{waterFmt.unit}</small>
              </strong>
            </div>
            <div className="cl-diag-kv">
              <span>{zh ? '机油 / 电压' : 'Oil / Batt'}</span>
              <strong className={t.batteryVoltageWarning ? 'cl-text-danger' : undefined}>
                {oilFmt.value} <small>{oilFmt.unit}</small> · {battV.toFixed(1)}
                <small>V</small>
              </strong>
            </div>
          </div>
        </section>

        {/* Q2: Trip Computer (Trip A & Trip B) */}
        <section className="cl-info-quad">
          <div className="cl-quad-head">
            <span className="cl-quad-kicker">{zh ? '行车电脑' : 'TRIP COMPUTER'}</span>
            <span className="cl-quad-badge">
              {zh ? '累计 B' : 'TRIP B'} {tripBDist.toLocaleString()} {distUnit}
            </span>
          </div>

          <div className="cl-trip-mini-heroes">
            <div className="cl-trip-mini-hero">
              <span className="cl-trip-label">{zh ? '本次行程 A' : 'Trip A'}</span>
              <div className="cl-trip-mini-val">
                <strong>{tripADist}</strong>
                <span>{distUnit}</span>
              </div>
            </div>
            <div className="cl-trip-mini-hero">
              <span className="cl-trip-label">
                {profile.electric ? (zh ? '实时功率' : 'Power') : zh ? '瞬时油耗' : 'Instant'}
              </span>
              <div className="cl-trip-mini-val">
                <strong>{instFuelDisplay.split(' ')[0]}</strong>
                <span>{instFuelDisplay.split(' ')[1] ?? ''}</span>
              </div>
            </div>
            <div className="cl-trip-mini-hero">
              <span className="cl-trip-label">{zh ? '预计续航' : 'Range'}</span>
              <div className="cl-trip-mini-val">
                <strong>{rangeNum}</strong>
                <span>{distUnit}</span>
              </div>
            </div>
          </div>

          <div className="cl-diag-metrics">
            <div className="cl-diag-kv">
              <span>{zh ? '平均能耗' : 'Average'}</span>
              <strong>
                {profile.electric
                  ? `${Math.round(((t.fuel ?? 0) / Math.max(1, t.fuelCapacity ?? 100)) * 100)}%`
                  : `${avgFuelFmt.value} `}
                {!profile.electric && <small>{avgFuelFmt.unit}</small>}
              </strong>
            </div>
            <div className="cl-diag-kv">
              <span>{zh ? '驾驶时长' : 'Time'}</span>
              <strong>{formatDuration(trip.elapsedSeconds)}</strong>
            </div>
            <div className="cl-diag-kv">
              <span>{zh ? '距下次休息' : 'Next Rest'}</span>
              <strong className={restWarn ? 'cl-text-warn' : undefined}>{restDisplay}</strong>
            </div>
            <div className="cl-diag-kv">
              <span>{zh ? '最高车速' : 'Peak'}</span>
              <strong>{peakSpd}</strong>
            </div>
          </div>
        </section>

        {/* Q3: Active Freight Delivery */}
        <section className="cl-info-quad">
          <div className="cl-quad-head">
            <span className="cl-quad-kicker">{zh ? '货运任务' : 'DELIVERY'}</span>
            {job?.active ? (
              <span className={`cl-quad-badge ${jobLate ? 'cl-text-danger' : 'cl-text-good'}`}>
                <StatusKindGlyph kind={jobLate ? 'danger' : 'success'} className="cl-quad-badge-svg" />
                {jobLate ? (zh ? '已超时' : 'LATE') : formatDuration(dueMinutes * 60)}
              </span>
            ) : (
              <span className="cl-quad-badge">{zh ? '自由巡航' : 'FREE ROAM'}</span>
            )}
          </div>

          {job?.active ? (
            <div className="cl-info-job-body">
              <div className="cl-info-job-title-row">
                <strong className="cl-info-job-cargo">{job.cargo}</strong>
                <span className="cl-info-job-mass">
                  {(job.cargoMass / 1000).toFixed(1)} t · {currency}
                  {job.income.toLocaleString()}
                </span>
              </div>

              <div className="cl-info-job-route">
                <span className="cl-info-job-city">{job.sourceCity}</span>
                <div className="cl-info-job-track">
                  <div
                    className="cl-job-progress-fill"
                    style={{
                      transform: `scaleX(${(jobProgress / 100).toFixed(4)})`,
                      background: accent,
                    }}
                  />
                </div>
                <span className="cl-info-job-city cl-info-job-city-end">{job.destinationCity}</span>
              </div>

              <div className="cl-info-job-foot">
                <span>
                  {zh ? '进度 ' : ''}
                  <strong>{jobProgress}%</strong> · {formatDistance(remM, mph)}
                </span>
                <span>
                  {arrivalClock ? `${arrivalClock} ${zh ? '到达' : 'ETA'}` : '—'} ·{' '}
                  <strong className={cargoDamagePct > 0 ? 'cl-text-warn' : 'cl-text-good'}>
                    {zh ? '货损' : 'DMG'} {cargoDamagePct}%
                  </strong>
                </span>
              </div>
            </div>
          ) : (
            <div className="cl-info-empty-card">
              <div className="cl-info-empty-title">
                {truck ? `${truck.brand} ${truck.name}` : zh ? '当前无进行中的货运任务' : 'No Active Delivery'}
              </div>
              <div className="cl-info-empty-meta">
                <span>
                  {zh ? '总里程' : 'Odometer'} <strong>{odoVal}</strong>
                </span>
                <span>
                  {zh ? '下次休息' : 'Rest'} <strong>{restDisplay}</strong>
                </span>
              </div>
            </div>
          )}
        </section>

        {/* Q4: Media Now Playing */}
        <section className="cl-info-quad">
          <div className="cl-quad-head">
            <span className="cl-quad-kicker">{zh ? '媒体播放' : 'MEDIA'}</span>
            <span className="cl-quad-badge">
              {media?.source ?? (zh ? '环境时钟' : 'AMBIENT')}
              {media?.playing && (
                <span className="cl-eq-bars" style={{ color: accent }} aria-hidden="true">
                  <i />
                  <i />
                  <i />
                </span>
              )}
            </span>
          </div>

          {media ? (
            <div className="cl-info-media-body">
              <div className="cl-info-media-cover">
                {media.artwork ? (
                  <img src={media.artwork} alt="" className="cl-music-cover-img" />
                ) : (
                  <div className="cl-music-cover-fallback">
                    <MusicNoteGlyph className="cl-info-media-fallback-svg" />
                  </div>
                )}
              </div>
              <div className="cl-info-media-meta">
                <div className="cl-info-media-title">{media.title}</div>
                <div className="cl-info-media-artist">{media.artist || '—'}</div>
                <div className="cl-info-media-prog">
                  <div className="cl-music-progress-track">
                    <div
                      className="cl-music-progress-fill"
                      style={{
                        transform: `scaleX(${(mediaProgress / 100).toFixed(4)})`,
                        background: isLive ? accent : 'rgba(255, 255, 255, 0.9)',
                      }}
                    />
                  </div>
                  <div className="cl-info-media-times">
                    {isLive ? (
                      <span>{zh ? '直播中' : 'LIVE'}</span>
                    ) : (
                      <>
                        <span>{fmtSec(position)}</span>
                        <span>{fmtSec(media.duration)}</span>
                      </>
                    )}
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <div className="cl-info-ambient-card">
              <WeatherGlyph kind={weatherKind} className="cl-info-ambient-svg" />
              <div className="cl-info-ambient-clock">{formatClock(clockMin, 0)}</div>
              <div className="cl-info-ambient-sub">
                {weather?.now === 'rain'
                  ? zh
                    ? '雨天路滑 · 注意车距'
                    : 'Rain · Wet Roads'
                  : t.lowBeam
                    ? zh
                      ? '夜间巡航模式'
                      : 'Night Cruise'
                    : zh
                      ? '晴朗天气 · 自由行驶'
                      : 'Clear Weather'}
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  )
}
