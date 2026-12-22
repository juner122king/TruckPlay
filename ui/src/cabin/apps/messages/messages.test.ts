import { describe, expect, it } from 'vitest'
import { HOURS_24 } from '../../../shared/format'
import type { SimMessage } from '../../state/simulation'
import { strings as enStrings } from '../../state/strings/en_us'
import { strings as zhStrings } from '../../state/strings/zh_cn'
import { createPreviewCompany } from '../../state/phone'
import { createPreviewData } from '../freight/freight'
import { formatMessage, formatPersistedActionState } from './formatMessage'
import {
  buildContextQuickReplies,
  buildThreadLiveStatus,
  buildThreadSummaries,
  classifyMessageAlert,
  formatMessageTime,
  groupThreadMessages,
  quickReplyStopCategory,
  visibleThreads,
} from './messages'

const msg = (partial: Partial<SimMessage>): SimMessage => ({
  id: 'id',
  thread: 'dispatch',
  sender: 'them',
  body: 'hello',
  gameTime: 1000,
  createdAt: 1,
  read: false,
  priority: 'normal',
  ...partial,
})

describe('messages helpers', () => {
  it('hides convoy thread when inactive and without history, shows it when active', () => {
    expect(visibleThreads([], false)).toEqual(['dispatch', 'fleet', 'traffic'])
    expect(visibleThreads([], true)).toEqual(['dispatch', 'fleet', 'traffic', 'convoy'])
    expect(visibleThreads([msg({ thread: 'convoy' })], false)).toEqual(['dispatch', 'fleet', 'traffic', 'convoy'])
  })

  it('orders threads by latest message timestamp and computes unread counts', () => {
    const messages = [
      msg({ id: '1', thread: 'dispatch', createdAt: 10, read: true }),
      msg({ id: '2', thread: 'traffic', createdAt: 30, read: false }),
      msg({ id: '3', thread: 'fleet', createdAt: 20, read: false }),
      msg({ id: '4', thread: 'fleet', createdAt: 25, read: false }),
    ]
    const summaries = buildThreadSummaries(messages, false, enStrings)
    expect(summaries.map((s) => s.id)).toEqual(['traffic', 'fleet', 'dispatch'])
    expect(summaries[0].unreadCount).toBe(1)
    expect(summaries[1].unreadCount).toBe(2)
    expect(summaries[2].unreadCount).toBe(0)
  })

  it('formats message time with weekday only when day differs from today', () => {
    // Day 2: 2*1440 + 600 = 3480 (10:00)
    expect(formatMessageTime(3480, 3500, zhStrings.days, HOURS_24)).toBe('10:00')
    // Day 1: 1*1440 + 600 = 2040 (Tue 10:00)
    expect(formatMessageTime(2040, 3500, zhStrings.days, HOURS_24)).toBe('周二 10:00')
  })

  it('maps fleet quick replies to route stop categories', () => {
    expect(quickReplyStopCategory('find_fuel')).toBe('fuel')
    expect(quickReplyStopCategory('find_rest')).toBe('rest')
    expect(quickReplyStopCategory('find_service')).toBe('service')
    expect(quickReplyStopCategory('ack_on_way')).toBeNull()
  })

  it('classifies incoming simulation messages into semantic alert tones', () => {
    expect(classifyMessageAlert(msg({ id: 'fine-1', thread: 'traffic', priority: 'high' }))).toBe('critical')
    expect(classifyMessageAlert(msg({ id: 'rest-overdue-1', thread: 'fleet', priority: 'high' }))).toBe('critical')
    expect(classifyMessageAlert(msg({ id: 'air-1', thread: 'fleet', priority: 'high' }))).toBe('critical')
    expect(classifyMessageAlert(msg({ id: 'late-1', thread: 'dispatch', priority: 'high' }))).toBe('critical')
    expect(classifyMessageAlert(msg({ id: 'dmg-1', thread: 'dispatch', priority: 'high' }))).toBe('critical')
    expect(classifyMessageAlert(msg({ id: 'cancel-1', thread: 'dispatch', priority: 'high' }))).toBe('critical')

    expect(classifyMessageAlert(msg({ id: 'fuel-1', thread: 'fleet', priority: 'high' }))).toBe('warning')
    expect(classifyMessageAlert(msg({ id: 'rest-soon-1', thread: 'fleet', priority: 'high' }))).toBe('warning')
    expect(classifyMessageAlert(msg({ id: 'wear-1', thread: 'fleet', priority: 'high' }))).toBe('warning')
    expect(classifyMessageAlert(msg({ id: 'tight-1', thread: 'dispatch', priority: 'high' }))).toBe('warning')
    expect(classifyMessageAlert(msg({ id: 'wx-1', thread: 'fleet', priority: 'high' }))).toBe('warning')

    expect(classifyMessageAlert(msg({ id: 'deliv-1', thread: 'dispatch', priority: 'high' }))).toBe('success')
    expect(classifyMessageAlert(msg({ id: 'done-fb-1', thread: 'dispatch', priority: 'high' }))).toBe('success')

    expect(classifyMessageAlert(msg({ id: 'job-1', thread: 'dispatch', priority: 'high' }))).toBe('info')
    expect(classifyMessageAlert(msg({ id: 'ferry-1', thread: 'traffic', priority: 'high' }))).toBe('info')

    expect(classifyMessageAlert(msg({ id: 'toll-1', thread: 'traffic', priority: 'normal' }))).toBeNull()
    expect(classifyMessageAlert(msg({ id: 'fine-me', sender: 'me', priority: 'high' }))).toBeNull()
  })

  it('groups consecutive same-sender bubbles and inserts time dividers across 30m/day gaps', () => {
    // Day 1 (1440+600=2040), Day 2 (2880+600=3480)
    const now = 3550
    const stream = [
      msg({ id: 'a1', sender: 'me', gameTime: 2040 }),
      msg({ id: 'a2', sender: 'me', gameTime: 2050 }),
      msg({ id: 'a3', sender: 'me', gameTime: 2055 }),
      msg({ id: 'b1', sender: 'them', gameTime: 3480 }),
      msg({
        id: 'b2',
        sender: 'them',
        gameTime: 3520,
        action: { kind: 'addStop', stopType: 'fuel' },
        priority: 'high',
      }),
      msg({ id: 'b3', sender: 'them', gameTime: 3525 }),
    ]

    const entries = groupThreadMessages(stream, now, zhStrings.days, HOURS_24, zhStrings.messages.today)
    expect(entries.map((e) => e.kind)).toEqual([
      'divider',
      'message',
      'message',
      'message',
      'divider',
      'message',
      'divider',
      'message',
      'message',
    ])

    const dividers = entries.filter((e) => e.kind === 'divider')
    expect(dividers.map((d) => d.label)).toEqual(['周二 10:00', '今天 10:00', '今天 10:40'])

    const grouped = entries.filter((e) => e.kind === 'message')
    expect(grouped.map((g) => g.groupPos)).toEqual(['first', 'middle', 'last', 'single', 'single', 'single'])
    expect(grouped.map((g) => g.showStamp)).toEqual([false, false, true, true, true, true])
  })

  it('builds live header status pills per thread and telemetry state', () => {
    const preview = createPreviewData(true)

    const dispatchActive = buildThreadLiveStatus(
      'dispatch',
      {
        job: preview.job,
        telemetry: preview.telemetry,
        mph: false,
        truckersmp: false,
        nearbyCount: 0,
        threadMessageCount: 2,
        isZh: true,
      },
      zhStrings,
    )
    expect(dispatchActive).toEqual({ tone: 'info', label: '杜伊斯堡 → 阿姆斯特丹' })

    const dispatchIdle = buildThreadLiveStatus(
      'dispatch',
      {
        job: null,
        telemetry: null,
        mph: false,
        truckersmp: false,
        nearbyCount: 0,
        threadMessageCount: 0,
        isZh: false,
      },
      enStrings,
    )
    expect(dispatchIdle).toEqual({ tone: 'neutral', label: enStrings.messages.status.idle })

    const fleetLowFuel = buildThreadLiveStatus(
      'fleet',
      {
        job: null,
        telemetry: { ...preview.telemetry, fuelRange: 190 },
        mph: false,
        truckersmp: false,
        nearbyCount: 0,
        threadMessageCount: 1,
        isZh: true,
      },
      zhStrings,
    )
    expect(fleetLowFuel?.tone).toBe('warn')
    expect(fleetLowFuel?.label).toContain('190')

    const convoyBusy = buildThreadLiveStatus(
      'convoy',
      {
        job: null,
        telemetry: null,
        mph: false,
        truckersmp: true,
        nearbyCount: 12,
        threadMessageCount: 1,
        isZh: true,
      },
      zhStrings,
    )
    expect(convoyBusy).toEqual({ tone: 'warn', label: '周边 12 车' })

    const companySnap = createPreviewCompany(true)
    const companyHealthy = buildThreadLiveStatus(
      'company',
      {
        job: null,
        telemetry: null,
        company: companySnap,
        mph: false,
        truckersmp: false,
        nearbyCount: 0,
        threadMessageCount: 1,
        isZh: true,
      },
      zhStrings,
    )
    expect(companyHealthy?.tone).toBe('good')

    const companyOverdraft = buildThreadLiveStatus(
      'company',
      {
        job: null,
        telemetry: null,
        company: { ...companySnap, bank: { ...companySnap.bank, moneyAccount: -1200 } },
        mph: false,
        truckersmp: false,
        nearbyCount: 0,
        threadMessageCount: 1,
        isZh: true,
      },
      zhStrings,
    )
    expect(companyOverdraft).toEqual({ tone: 'bad', label: zhStrings.messages.status.companyOverdraft })
  })

  it('shows conditional company thread when company data or history is present', () => {
    expect(visibleThreads([], false, false)).toEqual(['dispatch', 'fleet', 'traffic'])
    expect(visibleThreads([], false, true)).toEqual(['dispatch', 'fleet', 'traffic', 'company'])
    expect(visibleThreads([msg({ thread: 'company' })], true, false)).toEqual([
      'dispatch',
      'fleet',
      'traffic',
      'company',
      'convoy',
    ])
  })

  it('dynamically formats structured payloads across locales and units while preserving legacy fallback', () => {
    const fineMsg = msg({
      id: 'any-id',
      thread: 'traffic',
      kind: 'fine_ticket',
      alertTone: 'critical',
      body: 'legacy text',
      payload: { kind: 'fine_ticket', offenceCode: 'speeding_camera', amount: 320 },
    })

    const zhOut = formatMessage(fineMsg, { strings: zhStrings, mph: false, clockStyle: HOURS_24, isZh: true })
    expect(zhOut.body).toContain('320 €')
    expect(zhOut.card?.metrics[0]?.value).toBe('-320 €')

    const enMphOut = formatMessage(fineMsg, { strings: enStrings, mph: true, clockStyle: HOURS_24, isZh: false })
    expect(enMphOut.body).toContain('$320')
    expect(enMphOut.card?.metrics[0]?.value).toBe('-$320')

    const legacy = msg({ id: 'old-1', body: 'Plain legacy note' })
    expect(formatMessage(legacy, { strings: enStrings, mph: false, clockStyle: HOURS_24, isZh: false })).toEqual({
      body: 'Plain legacy note',
    })

    expect(
      formatPersistedActionState(
        { status: 'done', placeName: 'Shell A12', distanceMeters: 16_093, updatedAt: 1 },
        true,
        enStrings,
      ),
    ).toContain('10 mi')
  })

  it('derives context-aware quick replies from live alerts and vehicle state', () => {
    const preview = createPreviewData(true)

    const criticalFleet = buildContextQuickReplies('fleet', {
      job: null,
      telemetry: { ...preview.telemetry, oilPressureWarning: true },
      company: null,
      latestIncoming: msg({ thread: 'fleet', kind: 'oil_pressure_warn', alertTone: 'critical' }),
    })
    expect(criticalFleet[0]).toBe('call_roadside')

    const usedTruckReplies = buildContextQuickReplies('company', {
      job: null,
      telemetry: null,
      company: createPreviewCompany(true),
      latestIncoming: msg({ thread: 'company', kind: 'company_used_truck', alertTone: 'info' }),
    })
    expect(usedTruckReplies[0]).toBe('open_used_trucks')

    const lateDispatch = buildContextQuickReplies('dispatch', {
      job: preview.job,
      telemetry: preview.telemetry,
      company: null,
      latestIncoming: msg({ thread: 'dispatch', kind: 'schedule_late', alertTone: 'critical' }),
    })
    expect(lateDispatch[0]).toBe('call_shipper')
  })
})
