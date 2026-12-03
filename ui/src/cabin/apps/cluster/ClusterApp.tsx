import { type CSSProperties, useEffect, useMemo, useState } from 'react'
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
import { ClusterDesignGlyph } from '../../../cluster/components/ClusterGlyphs'
import '../../../cluster/cluster.css'
import { createDemoState, isZhLang } from '../../../cluster/state/clusterStore'
import { useCabin, useLive } from '../../state/store'
import { useLanguage } from '../../state/text'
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

const DESIGN_META: Record<ClusterDesign, { zh: string; en: string }> = {
  dials: { zh: '经典双表', en: 'Dials' },
  bars: { zh: '线性仪表', en: 'Bars' },
  music: { zh: '媒体音乐', en: 'Media' },
  map: { zh: '全屏地图', en: 'Map' },
  mapDials: { zh: '地图表盘', en: 'Map+Dial' },
  service: { zh: '车况诊断', en: 'Service' },
  trip: { zh: '行车电脑', en: 'Trip' },
  job: { zh: '货运任务', en: 'Job' },
  assist: { zh: '驾驶辅助', en: 'Assist' },
}

const BG_META: Record<ClusterBackground, { zh: string; en: string; swatch: string }> = {
  none: { zh: '纯黑', en: 'Black', swatch: '#000000' },
  glow: {
    zh: '微光',
    en: 'Glow',
    swatch: 'radial-gradient(ellipse 80% 70% at 50% 105%, rgba(56,189,248,0.42), #020305 74%)',
  },
  aurora: {
    zh: '极光',
    en: 'Aurora',
    swatch:
      'radial-gradient(circle at 25% 95%, rgba(48,209,88,0.42), transparent 65%), radial-gradient(circle at 78% 95%, rgba(10,132,255,0.42), #020305 72%)',
  },
  sunset: {
    zh: '日落',
    en: 'Sunset',
    swatch: 'radial-gradient(ellipse 80% 70% at 50% 105%, rgba(255,149,0,0.45), #020305 74%)',
  },
  ocean: {
    zh: '深海',
    en: 'Ocean',
    swatch: 'radial-gradient(ellipse 80% 70% at 50% 105%, rgba(10,132,255,0.48), #020305 74%)',
  },
  forest: {
    zh: '森林',
    en: 'Forest',
    swatch: 'radial-gradient(ellipse 80% 70% at 50% 105%, rgba(48,209,88,0.42), #020305 74%)',
  },
  midnight: {
    zh: '午夜',
    en: 'Midnight',
    swatch: 'radial-gradient(ellipse 85% 65% at 50% 0%, rgba(94,92,230,0.45), #020305 74%)',
  },
  ember: {
    zh: '余烬',
    en: 'Ember',
    swatch: 'radial-gradient(ellipse 80% 70% at 50% 105%, rgba(255,69,58,0.46), #020305 74%)',
  },
  carbon: {
    zh: '碳纤',
    en: 'Carbon',
    swatch: 'repeating-linear-gradient(45deg, rgba(255,255,255,0.08) 0 2px, transparent 2px 5px), #07080b',
  },
  mesh: {
    zh: '流体',
    en: 'Mesh',
    swatch:
      'radial-gradient(circle at 22% 85%, rgba(56,189,248,0.42), transparent 62%), radial-gradient(circle at 78% 20%, rgba(94,92,230,0.36), #020305 72%)',
  },
  grid: {
    zh: '网格',
    en: 'Grid',
    swatch:
      'linear-gradient(rgba(255,255,255,0.12) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.12) 1px, transparent 1px), #030407',
  },
  horizon: {
    zh: '地平线',
    en: 'Horizon',
    swatch: 'linear-gradient(180deg, #020305 46%, rgba(56,189,248,0.65) 50%, #020305 54%)',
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

function ClusterLivePreview({ lang, settings }: { lang: string; settings: ClusterSettings }) {
  const [liveSnap, setLiveSnap] = useState(() => {
    const s = useLive.getState()
    return {
      telemetry: s.telemetry,
      truck: s.truck,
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
  const clusterStatus = useLive((s) => s.clusterStatus)

  const [tab, setTab] = useState<'look' | 'settings'>('look')

  const patch = (partial: Partial<ClusterSettings>) => {
    setClusterSettings({ ...settings, ...partial })
  }

  const toggleDesignInCycle = (design: ClusterDesign) => {
    const exists = settings.enabledDesigns.includes(design)
    if (exists && settings.enabledDesigns.length <= 1) return
    const next = exists ? settings.enabledDesigns.filter((d) => d !== design) : [...settings.enabledDesigns, design]
    patch({
      enabledDesigns: next,
      activeDesign: next.includes(settings.activeDesign) ? settings.activeDesign : next[0],
    })
  }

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
          {/* Left column: optical hardware bezel live preview + 9-view vector grid */}
          <div className="clapp-col-left">
            <button
              type="button"
              className="clapp-preview-box"
              onClick={() => cycleClusterDesign()}
              title={zh ? '点击预览切换视图' : 'Tap preview to cycle views'}
            >
              <ClusterLivePreview lang={lang} settings={settings} />
              <span className="clapp-preview-hint">
                {zh ? '点击切换 · 游戏中按 I 键' : 'Tap to cycle · Press I in-game'}
              </span>
            </button>

            <div className="clapp-group-heading">{zh ? '仪表布局' : 'Layout'}</div>
            <div className="clapp-design-grid">
              {CLUSTER_DESIGNS.map((d) => {
                const active = settings.activeDesign === d
                const inCycle = settings.enabledDesigns.includes(d)
                return (
                  <button
                    key={d}
                    type="button"
                    aria-pressed={active}
                    className={`clapp-design-tile ${active ? 'clapp-design-active' : ''} ${!inCycle ? 'clapp-design-muted' : ''}`}
                    onClick={() => patch({ activeDesign: d })}
                  >
                    <ClusterDesignGlyph design={d} className="clapp-design-svg" />
                    <span className="clapp-design-name">{zh ? DESIGN_META[d].zh : DESIGN_META[d].en}</span>
                  </button>
                )
              })}
            </div>
          </div>

          {/* Right column: native iOS grouped cards */}
          <div className="clapp-col-right">
            <div className="clapp-card">
              <div className="clapp-card-head">{zh ? '表盘风格' : 'Gauge Style'}</div>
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
              <div className="clapp-card-head">{zh ? '主题强调色' : 'Accent Color'}</div>
              <div className="clapp-color-row">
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
                      onClick={() => patch({ accentColor: hex })}
                    />
                  )
                })}
              </div>
            </div>

            <div className="clapp-card">
              <div className="clapp-card-head">{zh ? '光学氛围背景' : 'Ambient Background'}</div>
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
                        background: BG_META[bg].swatch,
                        backgroundSize: bg === 'grid' ? '8px 8px, 8px 8px, 100% 100%' : undefined,
                      }}
                    />
                    <span>{zh ? BG_META[bg].zh : BG_META[bg].en}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className="clapp-card">
              <div className="clapp-card-head">{zh ? '双表盘中央信息' : 'Center Widget'}</div>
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
            <div className="clapp-card-head">
              {zh ? '参与 I 键循环切换的视图（至少保留 1 项）' : 'Views in Display Key Cycle'}
            </div>
            <div className="clapp-chip-row">
              {CLUSTER_DESIGNS.map((d) => {
                const on = settings.enabledDesigns.includes(d)
                return (
                  <button
                    key={d}
                    type="button"
                    aria-pressed={on}
                    className={`clapp-chip ${on ? 'clapp-chip-active' : ''}`}
                    onClick={() => toggleDesignInCycle(d)}
                  >
                    <ClusterDesignGlyph design={d} className="clapp-chip-svg" />
                    <span>{zh ? DESIGN_META[d].zh : DESIGN_META[d].en}</span>
                  </button>
                )
              })}
            </div>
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
          </div>

          <div className="clapp-card clapp-list-card">
            <div className="clapp-card-head">{zh ? '功能与显示开关' : 'Display Options'}</div>
            <div className="clapp-toggles-grid">
              {(
                [
                  ['showStartup', zh ? '启动品牌欢迎动画' : 'Startup brand animation'],
                  ['showSpeedLimit', zh ? '道路限速标志' : 'Speed limit signs'],
                  ['showWarnings', zh ? '顶部 ISO 警示与状态灯' : 'Top warning telltales'],
                  ['showNotifications', zh ? '罚款 / 收费 / 任务横幅' : 'Gameplay notifications'],
                  ['showGear', zh ? '档位与换挡提示' : 'Gear & shift indicator'],
                  ['nightDimming', zh ? '夜间随仪表背光调光' : 'Auto night backlight dimming'],
                  ['showAssistBuildings', zh ? '驾驶辅助路边建筑剪影' : 'Assist roadside silhouettes'],
                  ['showAssistTrafficLights', zh ? '驾驶辅助路口红绿灯' : 'Assist traffic lights'],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  role="switch"
                  aria-checked={settings[key]}
                  className="clapp-toggle-row"
                  onClick={() => patch({ [key]: !settings[key] })}
                >
                  <span>{label}</span>
                  <span className={`clapp-mini-switch ${settings[key] ? 'clapp-mini-on' : ''}`}>
                    <i />
                  </span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </section>
  )
}
