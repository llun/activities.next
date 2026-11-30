import {
  PLANNED_ROUTE_LIMITS,
  PlannedRouteSport
} from '@/lib/fitness/plannedRoute/types'

export interface PlannerPoint {
  lat: number
  lng: number
}

export type PlannerLeg =
  | { kind: 'snapped' }
  | { kind: 'straight' }
  | { kind: 'file'; id: string; reversed: boolean }

export interface PlannerRoute {
  sport: PlannedRouteSport
  points: PlannerPoint[]
  legs: PlannerLeg[]
}

export interface PlannerState {
  past: PlannerRoute[]
  present: PlannerRoute
  future: PlannerRoute[]
  manual: boolean
}

export const PLANNER_HISTORY_LIMIT = 100

export type PlannerAction =
  | { type: 'addPoint'; point: PlannerPoint }
  | { type: 'movePoint'; index: number; point: PlannerPoint }
  | {
      type: 'insertPoint'
      legIndex: number
      point: PlannerPoint
      legs: [PlannerLeg, PlannerLeg]
    }
  | { type: 'deletePoint'; index: number }
  | { type: 'endAt'; index: number }
  | { type: 'setLegStraight'; legIndex: number; straight: boolean }
  | { type: 'reverse' }
  | { type: 'clear' }
  | { type: 'setSport'; sport: PlannedRouteSport }
  | { type: 'setManual'; manual: boolean }
  | { type: 'replace'; route: PlannerRoute }
  | { type: 'reset'; route: PlannerRoute }
  | { type: 'undo' }
  | { type: 'redo' }

export const createPlannerState = (
  options: {
    route?: PlannerRoute
    manual?: boolean
    sport?: PlannedRouteSport
  } = {}
): PlannerState => ({
  past: [],
  present: options.route ?? {
    sport: options.sport ?? 'ride',
    points: [],
    legs: []
  },
  future: [],
  manual: options.manual ?? false
})

export const canUndo = (state: PlannerState) => state.past.length > 0
export const canRedo = (state: PlannerState) => state.future.length > 0

const commit = (state: PlannerState, present: PlannerRoute): PlannerState => ({
  ...state,
  past: [...state.past, state.present].slice(-PLANNER_HISTORY_LIMIT),
  present,
  future: []
})

const isIndex = (index: number, length: number) =>
  Number.isInteger(index) && index >= 0 && index < length

const replaceAt = <T>(items: T[], index: number, ...next: T[]) => [
  ...items.slice(0, index),
  ...next,
  ...items.slice(index + 1)
]

export const plannerReducer = (
  state: PlannerState,
  action: PlannerAction
): PlannerState => {
  const route = state.present
  const { points, legs } = route
  const newLeg = (): PlannerLeg => ({
    kind: state.manual ? 'straight' : 'snapped'
  })

  switch (action.type) {
    case 'addPoint': {
      if (points.length >= PLANNED_ROUTE_LIMITS.maxWaypoints) return state
      return commit(state, {
        ...route,
        points: [...points, action.point],
        legs: points.length > 0 ? [...legs, newLeg()] : legs
      })
    }
    case 'movePoint': {
      if (!isIndex(action.index, points.length)) return state
      const nextLegs = [...legs]
      for (const legIndex of [action.index - 1, action.index]) {
        if (legIndex >= 0 && legIndex < nextLegs.length) {
          nextLegs[legIndex] = newLeg()
        }
      }
      return commit(state, {
        ...route,
        points: replaceAt(points, action.index, action.point),
        legs: nextLegs
      })
    }
    case 'insertPoint': {
      if (
        !isIndex(action.legIndex, legs.length) ||
        points.length >= PLANNED_ROUTE_LIMITS.maxWaypoints
      ) {
        return state
      }
      return commit(state, {
        ...route,
        points: [
          ...points.slice(0, action.legIndex + 1),
          action.point,
          ...points.slice(action.legIndex + 1)
        ],
        legs: replaceAt(legs, action.legIndex, ...action.legs)
      })
    }
    case 'deletePoint': {
      const { index } = action
      if (!isIndex(index, points.length)) return state
      let nextLegs: PlannerLeg[]
      if (index === 0) nextLegs = legs.slice(1)
      else if (index === points.length - 1) nextLegs = legs.slice(0, -1)
      else {
        nextLegs = [
          ...legs.slice(0, index - 1),
          newLeg(),
          ...legs.slice(index + 1)
        ]
      }
      return commit(state, {
        ...route,
        points: replaceAt(points, index),
        legs: nextLegs
      })
    }
    case 'endAt': {
      if (
        !isIndex(action.index, points.length) ||
        action.index === points.length - 1
      ) {
        return state
      }
      return commit(state, {
        ...route,
        points: points.slice(0, action.index + 1),
        legs: legs.slice(0, action.index)
      })
    }
    case 'setLegStraight': {
      if (!isIndex(action.legIndex, legs.length)) return state
      const kind = action.straight ? 'straight' : 'snapped'
      if (legs[action.legIndex].kind === kind) return state
      return commit(state, {
        ...route,
        legs: replaceAt<PlannerLeg>(legs, action.legIndex, { kind })
      })
    }
    case 'reverse': {
      if (points.length < 2) return state
      return commit(state, {
        ...route,
        points: [...points].reverse(),
        legs: [...legs]
          .reverse()
          .map((leg) =>
            leg.kind === 'file' ? { ...leg, reversed: !leg.reversed } : leg
          )
      })
    }
    case 'clear': {
      if (points.length === 0) return state
      return commit(state, { ...route, points: [], legs: [] })
    }
    case 'setSport': {
      if (action.sport === route.sport) return state
      return commit(state, { ...route, sport: action.sport })
    }
    case 'setManual': {
      if (action.manual === state.manual) return state
      return { ...state, manual: action.manual }
    }
    case 'replace':
      return commit(state, action.route)
    case 'reset':
      return { ...state, past: [], present: action.route, future: [] }
    case 'undo': {
      if (state.past.length === 0) return state
      return {
        ...state,
        past: state.past.slice(0, -1),
        present: state.past[state.past.length - 1],
        future: [state.present, ...state.future]
      }
    }
    case 'redo': {
      if (state.future.length === 0) return state
      return {
        ...state,
        past: [...state.past, state.present],
        present: state.future[0],
        future: state.future.slice(1)
      }
    }
  }
}
