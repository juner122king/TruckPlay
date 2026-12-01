import { type GameActionAnswer, type GameActionKind, isInHost, postToHost } from '../../shared/host'

/**
 * Shared Host GameAction RPC plumbing (mirrors maps/routeChange.ts).
 * Used by both PhoneApp (roadside/hazards/garage/desktop) and FreightApp (QuickSave job-market refresh)
 * with a single monotonically increasing request ID space so answers never collide.
 */

let nextActionId = 1
const pendingActions = new Map<
  number,
  { resolve: (answer: GameActionAnswer) => void; timer: ReturnType<typeof setTimeout> }
>()

const ACTION_TIMEOUT_MS = 4000

/** Receives a `gameActionAnswer` message from the host and settles its awaiting promise. */
export function receiveGameActionAnswer(id: number, answer: GameActionAnswer): void {
  const entry = pendingActions.get(id)
  if (!entry) return
  pendingActions.delete(id)
  clearTimeout(entry.timer)
  entry.resolve(answer)
}

/** Triggers an in-game action through the host & plugin bridge. */
export function triggerGameAction(action: GameActionKind, autoConfirm = false): Promise<GameActionAnswer> {
  if (!isInHost()) {
    return Promise.resolve('done')
  }
  const id = nextActionId++
  return new Promise<GameActionAnswer>((resolve) => {
    const timer = setTimeout(() => {
      if (pendingActions.delete(id)) resolve('noAnswer')
    }, ACTION_TIMEOUT_MS)
    pendingActions.set(id, { resolve, timer })
    postToHost({ type: 'gameAction', id, action, autoConfirm })
  })
}

/** Requests a Freight Market snapshot refresh (optionally firing the bound Quick Save key). */
export function requestJobMarketRefresh(triggerQuickSave = true): Promise<GameActionAnswer> {
  if (!isInHost()) {
    return Promise.resolve('done')
  }
  const id = nextActionId++
  return new Promise<GameActionAnswer>((resolve) => {
    const timer = setTimeout(() => {
      if (pendingActions.delete(id)) resolve('noAnswer')
    }, ACTION_TIMEOUT_MS)
    pendingActions.set(id, { resolve, timer })
    postToHost({ type: 'refreshJobMarket', id, triggerQuickSave })
  })
}
