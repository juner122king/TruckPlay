import { cabClock } from '../../../shared/host'
import type { MapLabel } from '../../maps/mapData'
import { type Destination, nameOf } from '../../maps/places'
import { addNearestStop } from '../../maps/quickStop'
import { usePhone } from '../../state/phone'
import { formatDistance, type MessageAction, type MessageActionState, useSimulation } from '../../state/simulation'
import { go, useLive } from '../../state/store'
import type { Strings } from '../../state/strings'
import { useUsedTrucks } from '../freight/usedTrucks'
import { buildDefaultContacts, buildTripContacts } from '../phone/phoneLogic'

export interface ActionExecutionFeedback {
  status: 'loading' | 'ok' | 'error'
  text: string
  actionState?: MessageActionState
}

export interface ActionExecutionContext {
  places: readonly Destination[] | null | undefined
  labels?: readonly MapLabel[]
  strings: Strings
  mph: boolean
  isZh: boolean
  usingPreview: boolean
  messageId?: string
  persistToStore?: boolean
}

export function messageActionLabel(action: MessageAction, strings: Strings, compact = false): string {
  const a = strings.messages.actions
  switch (action.kind) {
    case 'addStop':
      if (action.stopType === 'fuel') return compact ? a.addFuelShort : a.addFuelStop
      if (action.stopType === 'rest') return compact ? a.addRestShort : a.addRestStop
      return compact ? a.addServiceShort : a.addServiceStop
    case 'openApp':
      if (action.app === 'freight') return action.freightTab === 'used' ? a.openUsedTrucks : a.openFreight
      if (action.app === 'calendar') return a.openCalendar
      return a.viewOnMap
    case 'callContact':
      if (action.target === 'roadside') return compact ? a.callRoadsideShort : a.callRoadside
      if (action.target === 'bank') return a.callBank
      if (action.target === 'receiver') return a.callReceiver
      return a.callShipper
  }
}

/** Executes a structured message action (add GPS stop, open linked Cabin app, or place a Phone call). */
export async function executeMessageAction(
  action: MessageAction,
  ctx: ActionExecutionContext,
): Promise<ActionExecutionFeedback> {
  const { places, labels, strings, mph, isZh, usingPreview, messageId, persistToStore = true } = ctx
  const liveNow = useLive.getState()
  const stamp = liveNow.telemetry ? cabClock(liveNow.telemetry, liveNow.clockShift) : usingPreview ? 3780 : 0

  if (action.kind === 'openApp') {
    if (action.app === 'freight' && action.freightTab) {
      useUsedTrucks.getState().setPendingNavigation(action.freightTab, action.offerId ?? null)
    }
    go({ type: 'openApp', app: action.app })
    return { status: 'ok', text: messageActionLabel(action, strings, true) }
  }

  if (action.kind === 'callContact') {
    const defaults = buildDefaultContacts(liveNow.truck, strings)
    const trip = buildTripContacts(liveNow.job, labels, isZh, strings)
    const contact =
      action.target === 'shipper'
        ? (trip.find((c) => c.kind === 'shipper') ?? trip[0] ?? defaults[0])
        : action.target === 'receiver'
          ? (trip.find((c) => c.kind === 'receiver') ?? trip[0] ?? defaults[0])
          : (defaults.find((c) => c.kind === action.target) ?? defaults[0])
    if (contact) {
      usePhone.getState().startCall(contact, stamp, {
        direction: 'outgoing',
        suggestedAction: action.suggestedAction,
      })
      go({ type: 'openApp', app: 'phone' })
      return { status: 'ok', text: strings.messages.actions.actionDoneCall }
    }
    return { status: 'error', text: strings.messages.actions.stopFailed }
  }

  // `addStop` action: adds nearest GPS waypoint and persists completion state to the message store.
  if (usingPreview && !liveNow.telemetry) {
    const sampleName =
      action.stopType === 'fuel' ? 'Shell A12' : action.stopType === 'rest' ? 'Autohof Venlo' : 'DAF Service'
    const sampleMeters = 29_000
    const text = strings.messages.actions.addedStopDistance(sampleName, formatDistance(sampleMeters / 1000, mph))
    const actionState: MessageActionState = {
      status: 'done',
      placeName: sampleName,
      distanceMeters: sampleMeters,
      summary: text,
      updatedAt: Date.now(),
    }
    return { status: 'ok', text, actionState }
  }

  const result = await addNearestStop(places, action.stopType, {
    telemetry: liveNow.telemetry,
    route: liveNow.route,
    routeNext: liveNow.routeNext,
    job: liveNow.job,
  })
  if (result.status === 'added' && result.place) {
    const generic = strings.destinations.kinds[result.place.kind]
    const placeName = nameOf(result.place, generic)
    const feedbackText =
      typeof result.distanceMeters === 'number'
        ? strings.messages.actions.addedStopDistance(placeName, formatDistance(result.distanceMeters / 1000, mph))
        : strings.messages.actions.addedStop(placeName)
    const actionState: MessageActionState = {
      status: 'done',
      placeName,
      distanceMeters: result.distanceMeters,
      summary: feedbackText,
      updatedAt: Date.now(),
    }
    if (persistToStore && messageId) {
      useSimulation.getState().setMessageActionState(messageId, actionState)
    }
    return { status: 'ok', text: feedbackText, actionState }
  }

  return {
    status: 'error',
    text: result.status === 'noPlaces' ? strings.messages.actions.stopNoPlaces : strings.messages.actions.stopFailed,
  }
}
