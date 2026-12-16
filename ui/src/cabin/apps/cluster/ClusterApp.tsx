import { type CSSProperties, useCallback, useEffect, useMemo, useState } from 'react'
import {
  CLUSTER_BACKGROUNDS,
  CLUSTER_DESIGNS,
  type ClusterBackground,
  type ClusterBarStyle,
  type ClusterCenter,
  type ClusterDesign,
  type ClusterGaugeStyle,
  type ClusterIndicatorsMode,
  type ClusterMediaSnapshot,
  type ClusterSettings,
} from '../../../shared/host'
import { ClusterRenderer } from '../../../cluster/ClusterRenderer'
import {
  CLUSTER_DESIGN_META,
  CLUSTER_THEME_PRESETS,
  findMatchingThemePreset,
  getDesignLabel,
  normalizeEnabledDesigns,
  reorderEnabledDesigns,
  toggleEnabledDesign,
} from '../../../cluster/clusterMeta'
import { ClusterDesignGlyph } from '../../../cluster/components/ClusterGlyphs'
import '../../../cluster/cluster.css'
import { createDemoState, isZhLang } from '../../../cluster/state/clusterStore'
import { useCabin, useLive } from '../../state/store'
import { useLanguage } from '../../state/text'
import { usePointerReorder } from '../settings/usePointerReorder'
import { readClusterMediaSnapshot, subscribeClusterMedia } from './useClusterBridgeSync'
import './cluster.css'

const ACCENT_PRESETS = [
  '#38BDF8',
  '#0A84FF',
  '#5E5CE6',
  '#BF5AF2',
  '#FF375F',
  '#FF453A',
  '#FF9F0A',
  '#30D158',
  '#00DAC3',
  '#F5F5F7',
] as const

const CENTER_OPTIONS: readonly ClusterCenter[] = ['navigation', 'map', 'speed', 'gear', 'music', 'trip', 'job']
const GAUGE_OPTIONS: readonly ClusterGaugeStyle[] = ['sport', 'classic', 'minimal', 'flat', 'arc', 'ring']

const BG_META: Record<ClusterBackground, { zh: string; en: string; color: string; image?: string }> = {
  none: { zh: '纯黑', en: 'Black', color: '#000000' },
  glow: {
    zh: '微光',
    en: 'Glow',
    color: '#020305',
    image: 'radial-gradient(ellipse 80% 70% at 50% 105%, rgba(56,189,248,0.42), transparent 74%)',
  },
  aurora: {
    zh: '极光',
    en: 'Aurora',
    color: '#020305',
    image:
      'radial-gradient(circle at 25% 95%, rgba(48,209,88,0.42), transparent 65%), radial-gradient(circle at 78% 95%, rgba(10,132,255,0.42), transparent 72%)',
  },
  sunset: {
    zh: '日落',
    en: 'Sunset',
    color: '#020305',
    image: 'radial-gradient(ellipse 80% 70% at 50% 105%, rgba(255,149,0,0.45), transparent 74%)',
  },
  ocean: {
    zh: '深海',
    en: 'Ocean',
    color: '#020305',
    image: 'radial-gradient(ellipse 80% 70% at 50% 105%, rgba(10,132,255,0.48), transparent 74%)',
  },
  forest: {
    zh: '森林',
    en: 'Forest',
    color: '#020305',
    image: 'radial-gradient(ellipse 80% 70% at 50% 105%, rgba(48,209,88,0.42), transparent 74%)',
  },
  midnight: {
    zh: '午夜',
    en: 'Midnight',
    color: '#020305',
    image: 'radial-gradient(ellipse 85% 65% at 50% 0%, rgba(94,92,230,0.45), transparent 74%)',
  },
  ember: {
    zh: '余烬',
    en: 'Ember',
    color: '#020305',
    image: 'radial-gradient(ellipse 80% 70% at 50% 105%, rgba(255,69,58,0.46), transparent 74%)',
  },
  carbon: {
    zh: '碳纤',
    en: 'Carbon',
    color: '#07080b',
    image: 'repeating-linear-gradient(45deg, rgba(255,255,255,0.08) 0 2px, transparent 2px 5px)',
  },
  mesh: {
    zh: '流体',
    en: 'Mesh',
    color: '#020305',
    image:
      'radial-gradient(circle at 22% 85%, rgba(56,189,248,0.42), transparent 62%), radial-gradient(circle at 78% 20%, rgba(94,92,230,0.36), transparent 72%)',
  },
  grid: {
    zh: '网格',
    en: 'Grid',
    color: '#030407',
    image:
      'linear-gradient(rgba(255,255,255,0.12) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.12) 1px, transparent 1px)',
  },
  horizon: {
    zh: '地平线',
    en: 'Horizon',
    color: '#020305',
    image: 'linear-gradient(180deg, #020305 46%, rgba(56,189,248,0.65) 50%, #020305 54%)',
  },
}

const CENTER_META: Record<ClusterCenter, { zh: string; en: string }> = {
  navigation: { zh: '导航指引', en: 'Navigation' },
  map: { zh: '迷你地图', en: 'Mini Map' },
  speed: { zh: '大字车速', en: 'Speed' },
  gear: { zh: '当前档位', en: 'Gear' },
  music: { zh: '正在播放', en: 'Media' },
  trip: { zh: '行程统计', en: 'Trip' },
  job: { zh: '任务进度', en: 'Job' },
}

const GAUGE_META: Record<ClusterGaugeStyle, { zh: string; en: string }> = {
  sport: { zh: '运动', en: 'Sport' },
  classic: { zh: '经典', en: 'Classic' },
  minimal: { zh: '极简', en: 'Minimal' },
  flat: { zh: '几何', en: 'Flat' },
  arc: { zh: '悬弧', en: 'Arc' },
  ring: { zh: '光环', en: 'Ring' },
}

const PREVIEW_THROTTLE_MS = 200

function StepChevron({ dir }: { dir: 'up' | 'down' }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" className="clapp-step-svg" aria-hidden="true">
      <path
        d={dir === 'up' ? 'm3.5 9.75 4.5-4.5 4.5 4.5' : 'm3.5 6.25 4.5 4.5 4.5-4.5'}
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function DragLinesGlyph() {
  return (
    <svg viewBox="0 0 16 16" fill="none" className="clapp-drag-svg" aria-hidden="true">
      <path d="M3 5h10M3 8h10M3 11h10" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  )
}

function ClusterLivePreview({ lang, settings }: { lang: string; settings: ClusterSettings }) {
  const [liveSnap, setLiveSnap] = useState(() => {
    const s = useLive.getState()
    return {
      telemetry: s.telemetry,
      truck: s.truck,
      truckEngine: s.truckEngine,
      job: s.job,
      weather: s.weather,
      mph: s.mph,
      route: s.route,
      routeNext: s.routeNext,
    }
  })
  const [liveMedia, setLiveMedia] = useState<ClusterMediaSnapshot | null>(() => readClusterMediaSnapshot().snapshot)

  useEffect(() => subscribeClusterMedia(setLiveMedia), [])

  useEffect(() => {
    let last = performance.now()
    let timer: ReturnType<typeof setTimeout> | null = null
    const flush = () => {
      timer = null
      last = performance.now()
      const s = useLive.getState()
      setLiveSnap({
        telemetry: s.telemetry,
        truck: s.truck,
        truckEngine: s.truckEngine,
        job: s.job,
        weather: s.weather,
        mph: s.mph,
        route: s.route,
        routeNext: s.routeNext,
      })
    }
    const unsub = useLive.subscribe((s, p) => {
      if (
        s.telemetry === p.telemetry &&
        s.truck === p.truck &&
        s.truckEngine === p.truckEngine &&
        s.job === p.job &&
        s.weather === p.weather &&
        s.mph === p.mph &&
        s.route === p.route &&
        s.routeNext === p.routeNext
      ) {
        return
      }
      const elapsed = performance.now() - last
      if (elapsed >= PREVIEW_THROTTLE_MS) {
        if (timer !== null) clearTimeout(timer)
        flush()
      } else if (timer === null) {
        timer = setTimeout(flush, PREVIEW_THROTTLE_MS - elapsed)
      }
    })
    return () => {
      unsub()
      if (timer !== null) clearTimeout(timer)
    }
  }, [])

  const liveRouteNodes = useMemo<[number, number, number, number, number, number][] | null>(() => {
    const route = liveSnap.route
    if (!route || route.nodes.length < 2) return null
    return route.nodes.map((node, idx) => [
      node.position[0],
      node.position[1],
      node.forward[0],
      node.forward[1],
      route.distances[idx] ?? 0,
      route.heights[idx] ?? 0,
    ])
  }, [liveSnap.route])

  const previewState = useMemo(() => {
    const demo = createDemoState({
      language: lang,
      mph: liveSnap.mph ?? false,
      settings,
    })
    if (liveSnap.telemetry && liveSnap.telemetry.electricEnabled) {
      return {
        ...demo,
        telemetry: liveSnap.telemetry,
        truck: liveSnap.truck ?? demo.truck,
        engine: liveSnap.truckEngine,
        job: liveSnap.job ?? demo.job,
        weather: liveSnap.weather ?? demo.weather,
        routeId: liveSnap.route?.id ?? null,
        routeNodes: liveRouteNodes,
        routePaths: liveSnap.route?.paths ?? demo.routePaths,
        routeShifts: liveSnap.route?.shifts ?? demo.routeShifts,
        routeNext: liveSnap.routeNext,
        media: liveMedia,
        mediaIsDemo: false,
        settings,
      }
    }
    return {
      ...demo,
      media: liveMedia ?? demo.media,
      mediaIsDemo: liveMedia === null,
    }
  }, [lang, settings, liveSnap, liveRouteNodes, liveMedia])

  return <ClusterRenderer state={previewState} settingsOverride={settings} preview />
}

export function ClusterApp() {
  const lang = useLanguage()
  const zh = isZhLang(lang)
  const settings = useCabin((s) => s.clusterSettings)
  const setClusterSettings = useCabin((s) => s.setClusterSettings)
  const cycleClusterDesign = useCabin((s) => s.cycleClusterDesign)
  const resetClusterTrip = useCabin((s) => s.resetClusterTrip)
  const clusterStatus = useLive((s) => s.clusterStatus)

  const [tab, setTab] = useState<'look' | 'settings'>('look')

  const patch = useCallback(
    (partial: Partial<ClusterSettings>) => {
      setClusterSettings({ ...settings, ...partial })
    },
    [settings, setClusterSettings],
  )

  const orderedEnabled = useMemo(() => normalizeEnabledDesigns(settings.enabledDesigns), [settings.enabledDesigns])
  const skippedDesigns = useMemo(() => CLUSTER_DESIGNS.filter((d) => !orderedEnabled.includes(d)), [orderedEnabled])

  const handleCommitReorder = useCallback(
    (design: ClusterDesign, targetIndex: number) => {
      const next = reorderEnabledDesigns(orderedEnabled, design, targetIndex)
      if (next !== orderedEnabled) {
        patch({ enabledDesigns: next })
      }
    },
    [orderedEnabled, patch],
  )

  const reorder = usePointerReorder(orderedEnabled, handleCommitReorder, '.clapp-settings')

  const stepDesign = (design: ClusterDesign, delta: -1 | 1) => {
    const idx = orderedEnabled.indexOf(design)
    if (idx === -1) return
    const nextIndex = idx + delta
    if (nextIndex < 0 || nextIndex >= orderedEnabled.length) return
    reorder.capturePositions(design)
    const next = reorderEnabledDesigns(orderedEnabled, design, nextIndex)
    patch({ enabledDesigns: next })
  }

  const toggleDesignInCycle = (design: ClusterDesign) => {
    const isEnabled = orderedEnabled.includes(design)
    if (isEnabled && orderedEnabled.length <= 1) return
    reorder.capturePositions()
    const next = toggleEnabledDesign(orderedEnabled, design, 1)
    patch({
      enabledDesigns: next,
      activeDesign: next.includes(settings.activeDesign) ? settings.activeDesign : next[0],
    })
  }

  const matchedPreset = findMatchingThemePreset(settings)
  const activeDesignMeta = CLUSTER_DESIGN_META[settings.activeDesign]

  const statusText = (() => {
    if (!settings.enabled) return zh ? '已关闭' : 'Off'
    if (clusterStatus?.drawing) return zh ? `运行中 · ${clusterStatus.fps} FPS` : `Live · ${clusterStatus.fps} FPS`
    if (clusterStatus?.supported === false) return zh ? '非全液晶仪表' : 'Analog'
    return zh ? '等待全液晶车' : 'Standby'
  })()

  const statusTone = !settings.enabled
    ? 'idle'
    : clusterStatus?.drawing
      ? 'live'
      : clusterStatus?.supported === false
        ? 'warn'
        : 'idle'

  return (
    <section className="app-panel clapp" aria-label={zh ? '数字仪表盘' : 'Digital Cluster'}>
      <header className="clapp-header">
        <div className="clapp-head-left">
          <h1>{zh ? '数字仪表' : 'Cluster'}</h1>
          <span className={`clapp-status clapp-status-${statusTone}`}>
            <i />
            {statusText}
          </span>
          {clusterStatus?.vehicle && <span className="clapp-vehicle">{clusterStatus.vehicle}</span>}
        </div>

        <div className="clapp-head-actions">
          <div className="clapp-seg" role="tablist" aria-label={zh ? '页面切换' : 'Sections'}>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'look'}
              className={tab === 'look' ? 'active' : undefined}
              onClick={() => setTab('look')}
            >
              {zh ? '外观布局' : 'Appearance'}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'settings'}
              className={tab === 'settings' ? 'active' : undefined}
              onClick={() => setTab('settings')}
            >
              {zh ? '显示选项' : 'Options'}
            </button>
          </div>

          <button
            type="button"
            className="clapp-action-btn"
            onClick={() => cycleClusterDesign()}
            title={zh ? '切换下一个仪表视图（游戏中按 I 键）' : 'Cycle view (press I in-game)'}
          >
            {zh ? '切换 (I)' : 'Cycle (I)'}
          </button>

          <button
            type="button"
            className={`clapp-switch ${settings.enabled ? 'clapp-switch-on' : ''}`}
            role="switch"
            aria-checked={settings.enabled}
            aria-label={zh ? '启用数字仪表盘' : 'Enable Digital Cluster'}
            onClick={() => patch({ enabled: !settings.enabled })}
          >
            <span />
          </button>
        </div>
      </header>

      {tab === 'look' ? (
        <div className="clapp-main">
          {/* Left column: unobstructed live preview + caption bar + 9-view layout grid */}
          <div className="clapp-col-left">
            <button
              type="button"
              className="clapp-preview-box"
              onClick={() => cycleClusterDesign()}
              title={zh ? '点击预览切换视图' : 'Tap preview to cycle views'}
            >
              <ClusterLivePreview lang={lang} settings={settings} />
            </button>

            <div className="clapp-preview-caption">
              <span className="clapp-preview-current">
                {zh ? '当前视图：' : 'Active: '}
                <strong>{getDesignLabel(settings.activeDesign, zh)}</strong>
              </span>
              <span className="clapp-preview-guide">
                {zh ? '点击预览切换 · 游戏中按 I 键' : 'Tap preview to cycle · Press I in-game'}
              </span>
            </div>

            <div className="clapp-group-heading">{zh ? '仪表布局' : 'Layout'}</div>
            <div className="clapp-design-grid">
              {CLUSTER_DESIGNS.map((d) => {
                const active = settings.activeDesign === d
                const cycleIdx = orderedEnabled.indexOf(d)
                const inCycle = cycleIdx >= 0
                return (
                  <button
                    key={d}
                    type="button"
                    aria-pressed={active}
                    className={`clapp-design-tile ${active ? 'clapp-design-active' : ''} ${!inCycle ? 'clapp-design-muted' : ''}`}
                    onClick={() => patch({ activeDesign: d })}
                  >
                    <span className={`clapp-tile-badge ${inCycle ? '' : 'clapp-tile-badge-skip'}`}>
                      {inCycle ? cycleIdx + 1 : zh ? '已跳过' : 'Skip'}
                    </span>
                    <ClusterDesignGlyph design={d} className="clapp-design-svg" />
                    <span className="clapp-design-name">{getDesignLabel(d, zh)}</span>
                  </button>
                )
              })}
            </div>
          </div>

          {/* Right column: preset themes + scoped customization cards */}
          <div className="clapp-col-right">
            <div className="clapp-card">
              <div className="clapp-card-head-row">
                <span className="clapp-card-head">{zh ? '精选主题' : 'Theme Presets'}</span>
                <span className="clapp-scope-badge">
                  {matchedPreset ? (zh ? matchedPreset.nameZh : matchedPreset.nameEn) : zh ? '自定义' : 'Custom'}
                </span>
              </div>
              <div className="clapp-presets-grid">
                {CLUSTER_THEME_PRESETS.map((preset) => {
                  const active = matchedPreset?.id === preset.id
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      aria-pressed={active}
                      className={`clapp-preset-tile ${active ? 'clapp-preset-active' : ''}`}
                      onClick={() =>
                        patch({
                          gaugeStyle: preset.gaugeStyle,
                          accentColor: preset.accentColor,
                          background: preset.background,
                        })
                      }
                    >
                      <span
                        className="clapp-preset-swatch"
                        style={{
                          backgroundColor: BG_META[preset.background].color,
                          backgroundImage: BG_META[preset.background].image,
                          backgroundSize: preset.background === 'grid' ? '8px 8px, 8px 8px' : undefined,
                        }}
                      >
                        <span
                          className="clapp-preset-ring"
                          style={{ borderColor: preset.accentColor }}
                          aria-hidden="true"
                        />
                      </span>
                      <span className="clapp-preset-name">{zh ? preset.nameZh : preset.nameEn}</span>
                      <span className="clapp-preset-sub">
                        {zh ? GAUGE_META[preset.gaugeStyle].zh : GAUGE_META[preset.gaugeStyle].en}
                      </span>
                    </button>
                  )
                })}
              </div>
            </div>

            <div className={`clapp-card ${activeDesignMeta.hasDial ? '' : 'clapp-card-dim'}`}>
              <div className="clapp-card-head-row">
                <span className="clapp-card-head">{zh ? '表盘风格' : 'Gauge Style'}</span>
                <span className="clapp-scope-badge">{zh ? '适用于双表 · 驾驶辅助' : 'Dials · Assist'}</span>
              </div>
              <div className="clapp-chip-row">
                {GAUGE_OPTIONS.map((g) => (
                  <button
                    key={g}
                    type="button"
                    aria-pressed={settings.gaugeStyle === g}
                    className={`clapp-chip ${settings.gaugeStyle === g ? 'clapp-chip-active' : ''}`}
                    onClick={() => patch({ gaugeStyle: g })}
                  >
                    {zh ? GAUGE_META[g].zh : GAUGE_META[g].en}
                  </button>
                ))}
              </div>
            </div>

            <div className="clapp-card">
              <div className="clapp-card-head-row">
                <span className="clapp-card-head">{zh ? '主题强调色' : 'Accent Color'}</span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={Boolean(settings.autoBrandAccent)}
                  className="clapp-inline-toggle"
                  onClick={() => patch({ autoBrandAccent: !settings.autoBrandAccent })}
                >
                  <span>{zh ? '随卡车品牌自动配色' : 'Auto Brand Accent'}</span>
                  <span className={`clapp-mini-switch ${settings.autoBrandAccent ? 'clapp-mini-on' : ''}`}>
                    <i />
                  </span>
                </button>
              </div>
              <div className={`clapp-color-row ${settings.autoBrandAccent ? 'clapp-card-dim' : ''}`}>
                {ACCENT_PRESETS.map((hex) => {
                  const active = settings.accentColor.toUpperCase() === hex
                  return (
                    <button
                      key={hex}
                      type="button"
                      aria-label={hex}
                      aria-pressed={active}
                      className={`clapp-color-dot ${active ? 'clapp-color-active' : ''}`}
                      style={{ '--dot-color': hex } as CSSProperties}
                      onClick={() => patch({ accentColor: hex, autoBrandAccent: false })}
                    />
                  )
                })}
              </div>
            </div>

            <div className={`clapp-card ${activeDesignMeta.supportsBackground ? '' : 'clapp-card-dim'}`}>
              <div className="clapp-card-head-row">
                <span className="clapp-card-head">{zh ? '光学氛围背景' : 'Ambient Background'}</span>
                <span className="clapp-scope-badge">
                  {activeDesignMeta.supportsBackground
                    ? zh
                      ? '非全屏视图'
                      : 'Non-fullscreen views'
                    : zh
                      ? '全屏画面已覆盖背景'
                      : 'Covered by fullscreen canvas'}
                </span>
              </div>
              <div className="clapp-bg-grid">
                {CLUSTER_BACKGROUNDS.map((bg) => (
                  <button
                    key={bg}
                    type="button"
                    aria-pressed={settings.background === bg}
                    className={`clapp-bg-tile ${settings.background === bg ? 'clapp-bg-active' : ''}`}
                    onClick={() => patch({ background: bg })}
                  >
                    <span
                      className="clapp-bg-swatch"
                      style={{
                        backgroundColor: BG_META[bg].color,
                        backgroundImage: BG_META[bg].image,
                        backgroundSize: bg === 'grid' ? '8px 8px, 8px 8px' : undefined,
                      }}
                    />
                    <span>{zh ? BG_META[bg].zh : BG_META[bg].en}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className={`clapp-card ${activeDesignMeta.hasCenterWidget ? '' : 'clapp-card-dim'}`}>
              <div className="clapp-card-head-row">
                <span className="clapp-card-head">{zh ? '双表盘中央信息' : 'Center Widget'}</span>
                <span className="clapp-scope-badge">{zh ? '仅经典双表' : 'Dials only'}</span>
              </div>
              <div className="clapp-chip-row">
                {CENTER_OPTIONS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    aria-pressed={settings.centerContent === c}
                    className={`clapp-chip ${settings.centerContent === c ? 'clapp-chip-active' : ''}`}
                    onClick={() => patch({ centerContent: c })}
                  >
                    {zh ? CENTER_META[c].zh : CENTER_META[c].en}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      ) : (
        <div className="clapp-settings">
          <div className="clapp-card">
            <div className="clapp-card-head-row">
              <span className="clapp-card-head">{zh ? 'I 键循环视图与顺序' : 'Display Cycle Order'}</span>
              <span className="clapp-scope-badge">
                {zh
                  ? `已启用 ${orderedEnabled.length} / ${CLUSTER_DESIGNS.length}（至少保留 1 项）`
                  : `${orderedEnabled.length} / ${CLUSTER_DESIGNS.length} enabled`}
              </span>
            </div>

            <div className="clapp-cycle-list">
              {orderedEnabled.map((d, index) => {
                const isDragging = reorder.draggingId === d
                const displacement = isDragging ? 0 : reorder.displacementFor(d)
                const dragStyle: CSSProperties | undefined = isDragging
                  ? { transform: `translateY(${reorder.offsetY}px)` }
                  : displacement !== 0
                    ? { transform: `translateY(${displacement}px)` }
                    : undefined

                return (
                  <div
                    key={d}
                    ref={reorder.registerRow(d)}
                    className={`clapp-cycle-row ${isDragging ? 'clapp-cycle-dragging' : ''}`}
                    style={dragStyle}
                  >
                    <span className="clapp-cycle-index">{index + 1}</span>
                    <ClusterDesignGlyph design={d} className="clapp-chip-svg" />
                    <span className="clapp-cycle-name">
                      {getDesignLabel(d, zh)}
                      {settings.activeDesign === d && <em className="clapp-cycle-current">{zh ? '当前' : 'Active'}</em>}
                    </span>

                    <div className="clapp-cycle-actions">
                      <button
                        type="button"
                        className="clapp-step-btn"
                        aria-label={zh ? `上移 ${getDesignLabel(d, zh)}` : `Move ${getDesignLabel(d, zh)} up`}
                        disabled={index === 0}
                        onClick={() => stepDesign(d, -1)}
                      >
                        <StepChevron dir="up" />
                      </button>
                      <button
                        type="button"
                        className="clapp-step-btn"
                        aria-label={zh ? `下移 ${getDesignLabel(d, zh)}` : `Move ${getDesignLabel(d, zh)} down`}
                        disabled={index === orderedEnabled.length - 1}
                        onClick={() => stepDesign(d, 1)}
                      >
                        <StepChevron dir="down" />
                      </button>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={true}
                        aria-label={zh ? `从循环移除 ${getDesignLabel(d, zh)}` : `Disable ${getDesignLabel(d, zh)}`}
                        disabled={orderedEnabled.length <= 1}
                        className="clapp-mini-switch clapp-mini-on"
                        onClick={() => toggleDesignInCycle(d)}
                      >
                        <i />
                      </button>
                      <button
                        type="button"
                        className="clapp-drag-handle"
                        aria-label={zh ? `拖拽排序 ${getDesignLabel(d, zh)}` : `Reorder ${getDesignLabel(d, zh)}`}
                        {...reorder.handleProps(d)}
                      >
                        <DragLinesGlyph />
                      </button>
                    </div>
                  </div>
                )
              })}
            </div>

            {skippedDesigns.length > 0 && (
              <div className="clapp-skipped-block">
                <div className="clapp-skipped-label">{zh ? '未加入循环的视图（点击恢复）' : 'Skipped Views'}</div>
                <div className="clapp-chip-row">
                  {skippedDesigns.map((d) => (
                    <button key={d} type="button" className="clapp-chip" onClick={() => toggleDesignInCycle(d)}>
                      <ClusterDesignGlyph design={d} className="clapp-chip-svg" />
                      <span>+ {getDesignLabel(d, zh)}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          <div className="clapp-settings-grid">
            <div className="clapp-card">
              <div className="clapp-card-head">{zh ? '底部状态栏密度' : 'Bottom Bar Density'}</div>
              <div className="clapp-chip-row">
                {(['full', 'minimal'] as ClusterBarStyle[]).map((bar) => (
                  <button
                    key={bar}
                    type="button"
                    aria-pressed={settings.barStyle === bar}
                    className={`clapp-chip ${settings.barStyle === bar ? 'clapp-chip-active' : ''}`}
                    onClick={() => patch({ barStyle: bar })}
                  >
                    {bar === 'full' ? (zh ? '完整信息' : 'Full') : zh ? '极简模式' : 'Minimal'}
                  </button>
                ))}
              </div>
            </div>

            <div className="clapp-card">
              <div className="clapp-card-head">{zh ? '转向灯指示' : 'Turn Indicators'}</div>
              <div className="clapp-chip-row">
                {(['auto', 'on', 'off'] as ClusterIndicatorsMode[]).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    aria-pressed={settings.indicatorsMode === mode}
                    className={`clapp-chip ${settings.indicatorsMode === mode ? 'clapp-chip-active' : ''}`}
                    onClick={() => patch({ indicatorsMode: mode })}
                  >
                    {mode === 'auto'
                      ? zh
                        ? '自动（避让实体灯）'
                        : 'Auto'
                      : mode === 'on'
                        ? zh
                          ? '始终显示'
                          : 'Always On'
                        : zh
                          ? '关闭'
                          : 'Off'}
                  </button>
                ))}
              </div>
            </div>
            <div className="clapp-card">
              <div className="clapp-card-head-row">
                <span className="clapp-card-head">{zh ? '屏幕安全边距微调' : 'Safe Inset Adjustment'}</span>
                <span className="clapp-scope-badge">
                  {(settings.safeInsetAdjust ?? 0) > 0
                    ? `+${settings.safeInsetAdjust}%`
                    : `${settings.safeInsetAdjust ?? 0}%`}
                </span>
              </div>
              <div className="clapp-chip-row">
                <button
                  type="button"
                  className="clapp-chip"
                  disabled={(settings.safeInsetAdjust ?? 0) <= -2}
                  onClick={() => patch({ safeInsetAdjust: Math.max(-2, (settings.safeInsetAdjust ?? 0) - 1) })}
                >
                  − 1%
                </button>
                <button
                  type="button"
                  className={`clapp-chip ${(settings.safeInsetAdjust ?? 0) === 0 ? 'clapp-chip-active' : ''}`}
                  onClick={() => patch({ safeInsetAdjust: 0 })}
                >
                  {zh ? '默认 0%' : 'Default'}
                </button>
                <button
                  type="button"
                  className="clapp-chip"
                  disabled={(settings.safeInsetAdjust ?? 0) >= 6}
                  onClick={() => patch({ safeInsetAdjust: Math.min(6, (settings.safeInsetAdjust ?? 0) + 1) })}
                >
                  + 1%
                </button>
              </div>
            </div>

            <div className="clapp-card">
              <div className="clapp-card-head">{zh ? '行车电脑行程复位' : 'Trip Computer Reset'}</div>
              <div className="clapp-chip-row">
                <button type="button" className="clapp-chip" onClick={() => resetClusterTrip('a')}>
                  {zh ? '清零 Trip A' : 'Reset Trip A'}
                </button>
                <button type="button" className="clapp-chip" onClick={() => resetClusterTrip('b')}>
                  {zh ? '清零 Trip B' : 'Reset Trip B'}
                </button>
              </div>
            </div>
          </div>

          <div className="clapp-card clapp-list-card">
            <div className="clapp-card-head">{zh ? '功能与显示开关' : 'Display Options'}</div>
            <div className="clapp-toggles-grid">
              {(
                [
                  ['showStartup', zh ? '启动品牌欢迎动画' : 'Startup brand animation'],
                  ['showSpeedLimit', zh ? '道路限速标志' : 'Speed limit signs'],
                  ['showWarnings', zh ? '顶部 ISO 警示与状态灯' : 'Top warning telltales'],
                  ['showNotifications', zh ? '罚款 / 收费 / 货损 / 任务横幅' : 'Gameplay & cargo alerts'],
                  ['showGear', zh ? '档位与换挡提示' : 'Gear & shift indicator'],
                  ['nightDimming', zh ? '日夜双色温与背光自动调光' : 'Dual day/night optical theme'],
                  ['showAssistLdw', zh ? '驾驶辅助车道偏离预警 (LDW)' : 'Assist lane departure warning'],
                  ['showAssistBuildings', zh ? '驾驶辅助路边建筑剪影' : 'Assist roadside silhouettes'],
                  ['showAssistTrafficLights', zh ? '驾驶辅助路口红绿灯' : 'Assist traffic lights'],
                ] as const
              ).map(([key, label]) => {
                const checked = key === 'showAssistLdw' ? (settings.showAssistLdw ?? true) : Boolean(settings[key])
                return (
                  <button
                    key={key}
                    type="button"
                    role="switch"
                    aria-checked={checked}
                    className="clapp-toggle-row"
                    onClick={() => patch({ [key]: !checked })}
                  >
                    <span>{label}</span>
                    <span className={`clapp-mini-switch ${checked ? 'clapp-mini-on' : ''}`}>
                      <i />
                    </span>
                  </button>
                )
              })}
            </div>
          </div>
        </div>
      )}
    </section>
  )
}
