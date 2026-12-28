import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { LaneHint, SemaphoreInfo, Telemetry } from '../../shared/host'
import { strings as zhStrings } from '../state/strings/zh_cn'
import { splitDistanceText } from './guidanceStep'
import { matchesTurnDirection } from './laneGuidance'
import { LaneRibbon } from './LaneRibbon'
import { MapControlsView } from './MapControls'
import { MapScaleBarView } from './MapScaleBar'
import { NavBottomDockView } from './NavBottomDock'
import { NavGuidancePanelView } from './NavGuidancePanel'
import { OverviewStopsCardView } from './OverviewStopsCard'
import { TrafficLightPillView } from './TrafficLightPill'
import { TripBarView } from './TripBar'
import { trafficLightSnapshotOf } from './useTrafficLight'

const baseTelemetry: Telemetry = {
  x: 0,
  y: 0,
  z: 0,
  heading: 0,
  pitch: 0,
  roll: 0,
  speed: 12,
  engineRpm: 1200,
  gear: 6,
  displayedGear: 6,
  cruiseControlSpeed: 60,
  fuel: 300,
  fuelRange: 800,
  navigationDistance: 1000,
  navigationTime: 120,
  navigationSpeedLimit: 80,
  gameTime: 500,
  multiplayerTimeOffset: 0,
  localScale: 19,
  dashboardBacklight: 1,
  electricEnabled: true,
  engineEnabled: true,
  parkingBrake: false,
  lowBeam: false,
  highBeam: false,
  leftBlinker: false,
  rightBlinker: false,
  paused: false,
}

describe('LaneRibbon direction emphasis', () => {
  it('matches active turn directions conservatively', () => {
    expect(matchesTurnDirection('right', 'right')).toBe(true)
    expect(matchesTurnDirection('slight-right', 'exit-right')).toBe(true)
    expect(matchesTurnDirection('straight', 'right')).toBe(false)
    expect(matchesTurnDirection('straight', 'roundabout')).toBe(false)
    expect(matchesTurnDirection('straight', null)).toBe(false)
  })

  it('renders secondary directions dimmed before primary turn arrow on shared recommended lanes', () => {
    const hint: LaneHint = {
      node: 1,
      start: 0,
      end: 2,
      lanes: [
        { directions: ['straight'], recommended: false },
        { directions: ['straight', 'right'], recommended: true },
        { directions: ['right'], recommended: true },
      ],
    }

    const html = renderToStaticMarkup(createElement(LaneRibbon, { hint, activeTurn: 'right' }))
    const secondaryAt = html.indexOf('class="lane-arrow-secondary"')
    const primaryAt = html.indexOf('class="lane-arrow-primary"')
    expect(secondaryAt).toBeGreaterThan(-1)
    expect(primaryAt).toBeGreaterThan(secondaryAt)
  })

  it('keeps all arrows un-dimmed when activeTurn is roundabout or null', () => {
    const hint: LaneHint = {
      node: 1,
      start: 0,
      end: 2,
      lanes: [
        { directions: ['straight', 'right'], recommended: true },
        { directions: ['left'], recommended: false },
      ],
    }

    const withNull = renderToStaticMarkup(createElement(LaneRibbon, { hint, activeTurn: null }))
    expect(withNull).not.toContain('lane-arrow-secondary')
    expect(withNull).not.toContain('lane-arrow-primary')

    const withRoundabout = renderToStaticMarkup(createElement(LaneRibbon, { hint, activeTurn: 'roundabout' }))
    expect(withRoundabout).not.toContain('lane-arrow-secondary')
  })
})

describe('TrafficLightPill quantization and rendering', () => {
  it('quantizes single-phase standard signal cleanly without distance or progress bar and marks urgent <= 3s', () => {
    const semaphores: SemaphoreInfo[] = [{ x: 2, y: 0, z: -93, heading: 0.5, state: 1, countdown: 2.3, duration: 30 }]
    const snap = trafficLightSnapshotOf(semaphores, baseTelemetry, null, 0)
    expect(snap).toEqual({
      signals: [
        {
          direction: 'straight',
          showDirection: false,
          stateClass: 'traffic-red',
          countdown: 3,
          urgent: true,
        },
      ],
      multi: false,
      urgent: true,
    })
  })

  it('produces ordered multi-direction snapshots for left, straight, and right signals and returns null for off state', () => {
    const multi: SemaphoreInfo[] = [
      { x: 1, y: 0, z: -45, heading: 0, state: 1, kind: 1, countdown: 2.2, duration: 54 },
      { x: 3, y: 0, z: -45, heading: 0, state: 3, kind: 0, countdown: 18.4, duration: 40 },
      { x: 5, y: 0, z: -45, heading: 0, state: 0, kind: 2, countdown: 6.1, duration: 20 },
    ]
    const snap = trafficLightSnapshotOf(multi, baseTelemetry, null, 0)
    expect(snap).toEqual({
      signals: [
        { direction: 'left', showDirection: true, stateClass: 'traffic-red', countdown: 3, urgent: true },
        { direction: 'straight', showDirection: true, stateClass: 'traffic-green', countdown: 19, urgent: false },
        { direction: 'right', showDirection: true, stateClass: 'traffic-yellow', countdown: 7, urgent: false },
      ],
      multi: true,
      urgent: true,
    })

    const off: SemaphoreInfo[] = [{ x: 1, y: 0, z: -50, heading: 0.5, state: 4, countdown: 0, duration: 0 }]
    expect(trafficLightSnapshotOf(off, baseTelemetry, null, 0)).toBeNull()
  })

  it('renders side-by-side 3-lamp direction cells for standalone and compact pills without distance or progress track', () => {
    const multiSignal = {
      signals: [
        { direction: 'left' as const, showDirection: true, stateClass: 'traffic-red', countdown: 2, urgent: true },
        {
          direction: 'straight' as const,
          showDirection: true,
          stateClass: 'traffic-green',
          countdown: 34,
          urgent: false,
        },
      ],
      multi: true,
      urgent: true,
    }
    const fullHtml = renderToStaticMarkup(
      createElement(TrafficLightPillView, { signal: multiSignal, standalone: true }),
    )
    expect(fullHtml).toContain('traffic-pill is-multi urgent standalone')
    expect(fullHtml).toContain('traffic-pill-cell traffic-red dir-left urgent has-dir')
    expect(fullHtml).toContain('traffic-pill-cell traffic-green dir-straight has-dir')
    expect(fullHtml).toContain('traffic-pill-housing')
    expect(fullHtml).toContain('traffic-pill-dir')
    expect(fullHtml).toContain('>2<')
    expect(fullHtml).toContain('>34<')
    expect(fullHtml).not.toContain('traffic-pill-track')
    expect(fullHtml).not.toContain('traffic-pill-distance')

    const compactHtml = renderToStaticMarkup(
      createElement(TrafficLightPillView, { signal: multiSignal, compact: true }),
    )
    expect(compactHtml).toContain('traffic-pill is-multi urgent compact')
    expect(compactHtml).toContain('dir-left')
    expect(compactHtml).toContain('dir-straight')
  })
})

describe('MapControlsView streamlined bottom-right dock', () => {
  const labels = {
    recentre: 'Recenter',
    returnToNavigation: 'Return to navigation',
    zoomIn: 'Zoom in',
    zoomOut: 'Zoom out',
  }

  it('hides the recenter button while following and shows compact zoom + scale bar', () => {
    const html = renderToStaticMarkup(
      createElement(MapControlsView, {
        browsing: false,
        overview: false,
        labels,
        scaleBar: createElement(MapScaleBarView, {
          reading: { label: '200m', widthPx: 76 },
          ariaLabel: '比例尺 200m',
        }),
      }),
    )
    expect(html).toContain('map-controls map-right-dock')
    expect(html).not.toContain('map-recentre-pill')
    expect(html).toContain('map-scale-bar')
    expect(html).toContain('200m')
    expect(html).toContain('map-zoom-compact glass')
    expect(html).toContain('data-control="zoom-in"')
    expect(html).toContain('data-control="zoom-out"')
  })

  it('reveals the recenter pill while browsing or in route overview', () => {
    const browsingHtml = renderToStaticMarkup(
      createElement(MapControlsView, { browsing: true, overview: false, labels }),
    )
    expect(browsingHtml).toContain('map-recentre-pill')
    expect(browsingHtml).toContain('aria-label="Recenter"')

    const overviewHtml = renderToStaticMarkup(
      createElement(MapControlsView, { browsing: true, overview: true, labels }),
    )
    expect(overviewHtml).toContain('map-recentre-pill')
    expect(overviewHtml).toContain('aria-label="Return to navigation"')
  })

  it('reveals a compact reset-zoom pill while following only when a manual zoom offset is active', () => {
    const html = renderToStaticMarkup(
      createElement(MapControlsView, {
        browsing: false,
        overview: false,
        customZoom: true,
        labels: { ...labels, resetZoom: 'Reset auto-zoom' },
      }),
    )
    expect(html).toContain('map-recentre-pill glass custom-zoom')
    expect(html).toContain('data-action="reset-zoom"')
    expect(html).toContain('aria-label="Reset auto-zoom"')
  })
})

describe('NavGuidancePanelView unified top-left card & detached lane bar', () => {
  const sampleTrip = {
    arrival: '00:25',
    arrivalDayDelta: 1,
    time: '34 分钟',
    stopTime: null,
    totalTime: '34 分钟',
    distance: '28 km',
    progressPercent: 64,
    stopCount: 1,
    onJob: false,
    fuelStatus: 'ok' as const,
    fuelRemainingText: '62 km',
  }

  it('splits numeric distance values cleanly from units', () => {
    expect(splitDistanceText('11 km')).toEqual({ value: '11', unit: 'km' })
    expect(splitDistanceText('现在')).toEqual({ value: '现在', unit: '' })
  })

  it('renders unified card with maneuver, inline then, +1 day arrival, fuel forecast, exit, progress bar, and detached lane bar', () => {
    const html = renderToStaticMarkup(
      createElement(NavGuidancePanelView, {
        shown: {
          key: '10:straight',
          step: { kind: 'turn', maneuver: { node: 10, turn: 'straight', angle: 0, exit: null } },
          distance: '11 km',
          then: { kind: 'turn', maneuver: { node: 12, turn: 'right', angle: 90, exit: null } },
        },
        leaving: null,
        closing: false,
        trip: sampleTrip,
        activeLanes: {
          node: 10,
          start: 8,
          end: 11,
          lanes: [
            { directions: ['straight', 'left'], recommended: false },
            { directions: ['straight', 'right'], recommended: true },
          ],
        },
        activeTurn: 'straight',
        camera: { limit: 80, distanceText: '200 m', overspeed: false, urgent: false },
        endingRoute: false,
        busyFuel: false,
        text: zhStrings,
      }),
    )
    expect(html).toContain('nav-hud-stack')
    expect(html).toContain('nav-main-card glass')
    expect(html).toContain('nav-primary-zone')
    expect(html).toContain('nav-trip-zone')
    expect(html).toContain('nav-trip-footer')
    expect(html).toContain('nav-trip-primary')
    expect(html).toContain('nav-distance-value">11<')
    expect(html).toContain('nav-distance-unit">km<')
    expect(html).toContain('nav-then-inline')
    expect(html).toContain('随后')
    expect(html).toContain('nav-metric-distance">28 km<')
    expect(html).toContain('nav-metric-time">34 分钟<')
    expect(html).toContain('nav-metric nav-metric-eta is-cross-day')
    expect(html).toContain('nav-eta-time">00:25<')
    expect(html).toContain('nav-day-delta">+1<')
    expect(html).not.toContain('nav-stops-chip')
    expect(html).toContain('nav-fuel-text">到达余油 62 km<')
    expect(html).toContain('nav-exit-btn')
    expect(html).toContain('退出')
    expect(html).toContain('nav-progress-bar')
    expect(html).toContain('nav-progress-marker')
    expect(html).toContain('nav-lane-card glass')
    expect(html).toContain('speed-camera-pill')
    expect(html).not.toContain('traffic-pill')

    const withSignalHtml = renderToStaticMarkup(
      createElement(NavGuidancePanelView, {
        shown: {
          key: '10:straight',
          step: { kind: 'turn', maneuver: { node: 10, turn: 'straight', angle: 0, exit: null } },
          distance: '11 km',
          then: null,
        },
        leaving: null,
        closing: false,
        trip: sampleTrip,
        activeLanes: null,
        activeTurn: 'straight',
        trafficLight: {
          signals: [
            { direction: 'left', showDirection: true, stateClass: 'traffic-red', countdown: 45, urgent: false },
            { direction: 'straight', showDirection: true, stateClass: 'traffic-green', countdown: 22, urgent: false },
          ],
          multi: true,
          urgent: false,
        },
        camera: null,
        endingRoute: false,
        busyFuel: false,
        text: zhStrings,
      }),
    )
    expect(withSignalHtml).toContain('nav-alert-pill nav-alert-traffic-light glass is-multi')
    expect(withSignalHtml).toContain('dir-left')
    expect(withSignalHtml).toContain('dir-straight')
  })

  it('locks the exit button on an active freight job and omits cross-day highlight when arriving same day', () => {
    const html = renderToStaticMarkup(
      createElement(NavGuidancePanelView, {
        shown: null,
        leaving: null,
        closing: false,
        trip: {
          ...sampleTrip,
          arrival: '22:58',
          arrivalDayDelta: 0,
          onJob: true,
          fuelStatus: 'insufficient',
          fuelRemainingText: null,
        },
        activeLanes: null,
        activeTurn: null,
        camera: null,
        endingRoute: false,
        busyFuel: false,
        text: zhStrings,
      }),
    )
    expect(html).not.toContain('is-cross-day')
    expect(html).not.toContain('nav-day-delta')
    expect(html).toContain('nav-eta-time">22:58<')
    expect(html).toContain('nav-exit-btn is-locked')
    expect(html).toContain('aria-disabled="true"')
    expect(html).toContain('任务中')
    expect(html).toContain('fuel-danger is-action')
    expect(html).toContain('nav-fuel-text">油量不足 · 加油<')
    expect(html).not.toContain('nav-lane-card')
  })

  it('renders next-waypoint strip, destination flag, progress-bar stop pins, and stop maneuver prompt', () => {
    const html = renderToStaticMarkup(
      createElement(NavGuidancePanelView, {
        shown: {
          key: 'stop:5:1',
          step: { kind: 'stop', node: 5, number: 1 },
          distance: '850 m',
          then: null,
        },
        leaving: null,
        closing: false,
        trip: sampleTrip,
        waypoints: {
          routeId: 7,
          next: {
            number: 1,
            nodeIndex: 5,
            uid: 'a1',
            title: 'Shell 加油站',
            placeKind: 'fuel',
            distance: '850 m',
            distanceMeters: 850,
            time: '2 分钟',
            eta: '23:53',
            etaDayDelta: 0,
            approaching: true,
          },
          remainingCount: 2,
          progressStops: [
            { number: 1, percent: 68, isNext: true },
            { number: 2, percent: 84, isNext: false },
          ],
        },
        activeLanes: null,
        activeTurn: null,
        camera: null,
        endingRoute: false,
        busyFuel: false,
        text: zhStrings,
      }),
    )
    expect(html).toContain('data-stop="true"')
    expect(html).toContain('到达途经点 1 · Shell 加油站')
    expect(html).toContain('nav-next-stop is-approaching')
    expect(html).toContain('nav-next-stop-badge" aria-hidden="true">1<')
    expect(html).toContain('nav-next-stop-title">Shell 加油站<')
    expect(html).toContain('nav-next-stop-more">+1 站<')
    expect(html).toContain('nav-next-stop-distance">850 m<')
    expect(html).toContain('nav-next-stop-time">2 分钟<')
    expect(html).toContain('23:53')
    expect(html).toContain('nav-dest-flag')
    expect(html).toContain('nav-progress-stop is-next')
    expect(html).toContain('left:clamp(6px, 68%, calc(100% - 6px))')
    expect(html).toContain('left:clamp(6px, 84%, calc(100% - 6px))')
  })
})

describe('NavBottomDockView collapsible toolbar, popovers, overview & cruise modes', () => {
  const baseProps = {
    hasRoute: true,
    overview: false,
    overviewLocked: false,
    cameraMode: '2d-heading' as const,
    expanded: false,
    popover: null as 'stops' | 'settings' | null,
    busyStop: null,
    mapAutoZoom: true,
    mapJunctionZoom: true,
    mapZoomIntensity: 'standard' as const,
    mapUiSize: 'standard' as const,
    appearanceMode: 'dark' as const,
    text: zhStrings,
  }

  it('renders compact collapsed navigation toolbar [全览] + [沿途搜 | 更多] and stop count badge', () => {
    const html = renderToStaticMarkup(createElement(NavBottomDockView, { ...baseProps, stopCount: 2 }))
    expect(html).toContain('role="toolbar"')
    expect(html).toContain('全览')
    expect(html).toContain('class="nav-dock-stop-badge" aria-hidden="true">2<')
    expect(html).toContain('aria-label="全览 · 2 个途经点"')
    expect(html).toContain('沿途搜')
    expect(html).toContain('更多')
    expect(html).not.toContain('2D车头')
    expect(html).not.toContain('nav-dock-collapse')
  })

  it('expands horizontally with camera mode, pit stops, reset, settings, collapse, and anchored popovers', () => {
    const stopsHtml = renderToStaticMarkup(
      createElement(NavBottomDockView, { ...baseProps, expanded: true, popover: 'stops' }),
    )
    expect(stopsHtml).toContain('nav-dock-capsule glass expanded')
    expect(stopsHtml).toContain('2D车头')
    expect(stopsHtml).toContain('快捷补给')
    expect(stopsHtml).toContain('复位')
    expect(stopsHtml).toContain('设置')
    expect(stopsHtml).toContain('nav-dock-collapse')
    expect(stopsHtml).toContain('nav-popover-stops')
    expect(stopsHtml).toContain('加油')
    expect(stopsHtml).toContain('休息')
    expect(stopsHtml).toContain('维修')

    const settingsHtml = renderToStaticMarkup(
      createElement(NavBottomDockView, { ...baseProps, expanded: true, popover: 'settings', mapUiSize: 'large' }),
    )
    expect(settingsHtml).toContain('nav-popover-settings')
    expect(settingsHtml).toContain('动态视角')
    expect(settingsHtml).toContain('路口放大')
    expect(settingsHtml).toContain('界面大小')
    expect(settingsHtml).toContain('role="group" aria-label="界面大小"')
    expect(settingsHtml).toContain('aria-pressed="true">大<')
    expect(settingsHtml).toContain('全部导航设置')
  })

  it('renders locked overview badge + resume button in overview mode and cruise bar without a route', () => {
    const overviewHtml = renderToStaticMarkup(
      createElement(NavBottomDockView, { ...baseProps, overview: true, overviewLocked: true }),
    )
    expect(overviewHtml).toContain('data-overview-mode="locked"')
    expect(overviewHtml).toContain('nav-dock-lock-badge')
    expect(overviewHtml).toContain('继续导航')

    const cruiseHtml = renderToStaticMarkup(createElement(NavBottomDockView, { ...baseProps, hasRoute: false }))
    expect(cruiseHtml).toContain('nav-cruise-search')
    expect(cruiseHtml).toContain('搜索目的地')
    expect(cruiseHtml).toContain('2D车头')
    expect(cruiseHtml).toContain('设置')
  })
})

describe('TripBarView Liquid Glass interactive trip & pit-stop controls', () => {
  const sampleTrip = {
    arrival: '16:45',
    arrivalDayDelta: 0,
    time: '42 分钟',
    stopTime: null,
    totalTime: '42 分钟',
    distance: '68 km',
    progressPercent: 62,
    stopCount: 1,
    onJob: false,
    fuelStatus: 'ok' as const,
    fuelRemainingText: '420 km',
  }

  it('renders compact Dashboard ETA pill without interactive drawer', () => {
    const html = renderToStaticMarkup(
      createElement(TripBarView, {
        trip: sampleTrip,
        interactive: false,
        concealed: false,
        hasMapData: true,
        expanded: false,
        busyStop: null,
        endingRoute: false,
        text: zhStrings,
      }),
    )
    expect(html).toContain('eta-pill glass')
    expect(html).toContain('16:45')
    expect(html).toContain('68 km')
    expect(html).not.toContain('trip-drawer')
  })

  it('renders expanded Maps trip drawer with along-route pit-stop buttons and end-route control', () => {
    const html = renderToStaticMarkup(
      createElement(TripBarView, {
        trip: sampleTrip,
        interactive: true,
        concealed: false,
        hasMapData: true,
        expanded: true,
        busyStop: null,
        endingRoute: false,
        text: zhStrings,
      }),
    )
    expect(html).toContain('trip-drawer glass')
    expect(html).toContain('pitstop-fuel')
    expect(html).toContain('pitstop-rest')
    expect(html).toContain('pitstop-service')
    expect(html).toContain('结束路线')
    expect(html).toContain('全路线总览')
    expect(html).toContain('1 个途经点')
  })

  it('replaces end-route action with job-locked indicator while delivering a freight job', () => {
    const html = renderToStaticMarkup(
      createElement(TripBarView, {
        trip: { ...sampleTrip, onJob: true },
        interactive: true,
        concealed: false,
        hasMapData: true,
        expanded: true,
        busyStop: null,
        endingRoute: false,
        text: zhStrings,
      }),
    )
    expect(html).toContain('trip-job-lock')
    expect(html).not.toContain('结束路线')
  })

  it('renders free-drive quick search & pit-stop toolbar when no route is active', () => {
    const html = renderToStaticMarkup(
      createElement(TripBarView, {
        trip: null,
        interactive: true,
        concealed: false,
        hasMapData: true,
        expanded: false,
        busyStop: null,
        endingRoute: false,
        text: zhStrings,
      }),
    )
    expect(html).toContain('free-drive-bar glass')
    expect(html).toContain('free-drive-search-btn')
    expect(html).toContain('pitstop-fuel')
    expect(html).toContain('pitstop-rest')
    expect(html).toContain('pitstop-service')
  })
})

describe('OverviewStopsCardView job vs non-job rendering', () => {
  it('renders drag handles and delete buttons for all rows including destination in non-job mode', () => {
    const html = renderToStaticMarkup(
      createElement(OverviewStopsCardView, {
        snapshot: {
          routeId: 1,
          onJob: false,
          movableCount: 2,
          intermediateCount: 1,
          items: [
            {
              uid: 'a1',
              key: 'uid:a1',
              position: [100, 0],
              nodeIndex: 1,
              locked: false,
              isDestination: false,
              stopNumber: 1,
              placeKind: 'fuel',
              title: 'Shell',
              subtitle: '加油站 · 柏林',
              distance: '30 km',
              editable: true,
            },
            {
              uid: 'b2',
              key: 'uid:b2',
              position: [200, 0],
              nodeIndex: 2,
              locked: false,
              isDestination: true,
              stopNumber: null,
              placeKind: 'company',
              title: 'LKW',
              subtitle: '公司 · 慕尼黑',
              distance: '120 km',
              editable: true,
            },
          ],
        },
        text: zhStrings,
        busy: false,
        draggingIndex: null,
        dragOffsetY: 0,
        dropMarker: null,
        keyboardGrabbedIndex: null,
        statusAnnouncement: '',
        onAddStop: () => {},
      }),
    )
    expect(html).toContain('overview-stops-card glass')
    expect(html).toContain('路线途经点')
    expect(html).toContain('1 个途经点')
    expect(html).toContain('overview-stops-add')
    expect(html.match(/class="overview-stop-handle"/g)?.length).toBe(2)
    expect(html.match(/class="overview-stop-delete"/g)?.length).toBe(2)
    expect(html).not.toContain('overview-stop-lock')
    expect(html).toContain('data-own-drag=""')
  })

  it('locks the job destination row without drag handle or delete button on a freight job', () => {
    const html = renderToStaticMarkup(
      createElement(OverviewStopsCardView, {
        snapshot: {
          routeId: 2,
          onJob: true,
          movableCount: 1,
          intermediateCount: 1,
          items: [
            {
              uid: 'a1',
              key: 'uid:a1',
              position: [100, 0],
              nodeIndex: 1,
              locked: false,
              isDestination: false,
              stopNumber: 1,
              placeKind: 'fuel',
              title: 'Shell',
              subtitle: '加油站 · 柏林',
              distance: '30 km',
              editable: true,
            },
            {
              uid: 'jobdest',
              key: 'uid:jobdest',
              position: [300, 0],
              nodeIndex: 3,
              locked: true,
              isDestination: true,
              stopNumber: null,
              placeKind: null,
              title: 'EuroGoodies',
              subtitle: '送达地 · 慕尼黑',
              distance: '120 km',
              editable: false,
            },
          ],
        },
        text: zhStrings,
        busy: false,
        draggingIndex: null,
        dragOffsetY: 0,
        dropMarker: null,
        keyboardGrabbedIndex: null,
        statusAnnouncement: '',
        onAddStop: () => {},
      }),
    )
    expect(html).toContain('overview-stop-row is-destination is-locked')
    expect(html.match(/class="overview-stop-handle"/g)?.length).toBe(1)
    expect(html.match(/class="overview-stop-delete"/g)?.length).toBe(1)
    expect(html.match(/class="overview-stop-lock"/g)?.length).toBe(1)
    expect(html).toContain('EuroGoodies')
    expect(html).toContain('任务终点已锁定')
  })

  it('still renders the card with add button and locked destination when a job has zero intermediate stops', () => {
    const html = renderToStaticMarkup(
      createElement(OverviewStopsCardView, {
        snapshot: {
          routeId: 3,
          onJob: true,
          movableCount: 0,
          intermediateCount: 0,
          items: [
            {
              uid: 'jobdest',
              key: 'uid:jobdest',
              position: [300, 0],
              nodeIndex: 3,
              locked: true,
              isDestination: true,
              stopNumber: null,
              placeKind: null,
              title: 'EuroGoodies',
              subtitle: '送达地 · 慕尼黑',
              distance: '120 km',
              editable: false,
            },
          ],
        },
        text: zhStrings,
        busy: false,
        draggingIndex: null,
        dragOffsetY: 0,
        dropMarker: null,
        keyboardGrabbedIndex: null,
        statusAnnouncement: '',
        onAddStop: () => {},
      }),
    )
    expect(html).toContain('overview-stops-card glass')
    expect(html).toContain('overview-stops-add')
    expect(html).toContain('overview-stop-lock')
    expect(html).toContain('overview-stops-hint')
    expect(html).not.toContain('overview-stop-delete')
    expect(html).not.toContain('overview-stops-pending-badge')
    expect(html).not.toContain('overview-stops-confirm-slot is-open')
  })

  it('renders pending confirmation footer, modified row accent, live sibling drag shifts, and empty-draft end-route CTA', () => {
    const items = [
      {
        uid: 'b2',
        key: 'uid:b2',
        position: [200, 0] as [number, number],
        nodeIndex: 2,
        locked: false,
        isDestination: false,
        stopNumber: 1,
        placeKind: 'service' as const,
        title: '服务站',
        subtitle: '莱比锡',
        distance: null,
        editable: true,
      },
      {
        uid: 'a1',
        key: 'uid:a1',
        position: [100, 0] as [number, number],
        nodeIndex: 1,
        locked: false,
        isDestination: true,
        stopNumber: null,
        placeKind: 'fuel' as const,
        title: 'Shell',
        subtitle: '加油站 · 柏林',
        distance: null,
        editable: true,
      },
    ]

    const pendingHtml = renderToStaticMarkup(
      createElement(OverviewStopsCardView, {
        snapshot: {
          routeId: 4,
          onJob: false,
          movableCount: 2,
          intermediateCount: 1,
          items,
        },
        text: zhStrings,
        busy: false,
        draggingIndex: 0,
        dragOffsetY: 0,
        previewIndex: 1,
        dragShiftStep: 62,
        slotGhost: { y: 66, height: 56 },
        keyboardGrabbedIndex: null,
        statusAnnouncement: '',
        hasPendingChanges: true,
        pendingEndsRoute: false,
        previewSummary: '新路线预览 · 142 km · 1 小时 58 分钟',
        modifiedKeys: new Set(['uid:b2', 'uid:a1']),
        onAddStop: () => {},
      }),
    )
    expect(pendingHtml).toContain('overview-stops-card glass is-dragging has-pending')
    expect(pendingHtml).toContain('overview-stops-pending-badge">待确认<')
    expect(pendingHtml).toContain('overview-stops-slot-ghost')
    expect(pendingHtml).toContain('--drag-shift:-62px')
    expect(pendingHtml).toContain('is-modified')
    expect(pendingHtml).toContain('overview-stops-confirm-slot is-open')
    expect(pendingHtml).toContain('overview-stops-confirm-note is-preview')
    expect(pendingHtml).toContain('新路线预览 · 142 km · 1 小时 58 分钟')
    expect(pendingHtml).toContain('取消')
    expect(pendingHtml).toContain('确认路线')

    const endRouteHtml = renderToStaticMarkup(
      createElement(OverviewStopsCardView, {
        snapshot: {
          routeId: 5,
          onJob: false,
          movableCount: 0,
          intermediateCount: 0,
          items: [],
        },
        text: zhStrings,
        busy: true,
        draggingIndex: null,
        dragOffsetY: 0,
        keyboardGrabbedIndex: null,
        statusAnnouncement: '',
        hasPendingChanges: true,
        pendingEndsRoute: true,
        onAddStop: () => {},
      }),
    )
    expect(endRouteHtml).toContain('overview-stops-empty-draft')
    expect(endRouteHtml).toContain('overview-stops-confirm is-danger')
    expect(endRouteHtml).toContain('更新中…')
  })
})
