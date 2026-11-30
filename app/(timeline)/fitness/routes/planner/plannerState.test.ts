import {
  PLANNER_HISTORY_LIMIT,
  PlannerAction,
  PlannerLeg,
  PlannerPoint,
  PlannerRoute,
  PlannerState,
  canRedo,
  canUndo,
  createPlannerState,
  plannerReducer
} from '@/app/(timeline)/fitness/routes/planner/plannerState'
import { PLANNED_ROUTE_LIMITS } from '@/lib/fitness/plannedRoute/types'

const pt = (n: number): PlannerPoint => ({ lat: n, lng: n })
const snapped: PlannerLeg = { kind: 'snapped' }
const straight: PlannerLeg = { kind: 'straight' }
const file: PlannerLeg = { kind: 'file', id: 'a', reversed: false }

const route = (n: number, legs?: PlannerLeg[]): PlannerRoute => ({
  sport: 'ride',
  points: Array.from({ length: n }, (_, i) => pt(i)),
  legs: legs ?? Array.from({ length: Math.max(n - 1, 0) }, () => snapped)
})

const stateOf = (r: PlannerRoute, manual = false) =>
  createPlannerState({ route: r, manual })

const run = (state: PlannerState, action: PlannerAction) => {
  const next = plannerReducer(state, action)
  expect(next.present.legs).toHaveLength(
    Math.max(next.present.points.length - 1, 0)
  )
  return next
}

describe('createPlannerState', () => {
  it('starts empty on a ride with no history', () => {
    expect(createPlannerState()).toEqual({
      past: [],
      present: { sport: 'ride', points: [], legs: [] },
      future: [],
      manual: false
    })
  })

  it('honours the sport, route and manual options', () => {
    expect(createPlannerState({ sport: 'run' }).present.sport).toBe('run')
    expect(createPlannerState({ manual: true }).manual).toBe(true)
    expect(stateOf(route(2)).present.points).toHaveLength(2)
  })
})

describe('addPoint', () => {
  it('adds the first point without a leg', () => {
    const next = run(createPlannerState(), { type: 'addPoint', point: pt(1) })
    expect(next.present.points).toEqual([pt(1)])
    expect(next.present.legs).toEqual([])
  })

  it.each([
    { description: 'a snapped leg by default', manual: false, leg: snapped },
    {
      description: 'a straight leg in manual mode',
      manual: true,
      leg: straight
    }
  ])('appends $description', ({ manual, leg }) => {
    const next = run(stateOf(route(1), manual), {
      type: 'addPoint',
      point: pt(5)
    })
    expect(next.present.legs).toEqual([leg])
  })

  it('is ignored at the waypoint limit', () => {
    const state = stateOf(route(PLANNED_ROUTE_LIMITS.maxWaypoints))
    expect(plannerReducer(state, { type: 'addPoint', point: pt(1) })).toBe(
      state
    )
  })
})

describe('movePoint', () => {
  it('replaces both neighbouring legs, including file legs', () => {
    const state = stateOf(route(4, [file, file, file]))
    const next = run(state, { type: 'movePoint', index: 1, point: pt(9) })
    expect(next.present.points[1]).toEqual(pt(9))
    expect(next.present.legs).toEqual([snapped, snapped, file])
  })

  it.each([
    { description: 'first point', index: 0, legs: [snapped, file, file] },
    { description: 'last point', index: 3, legs: [file, file, snapped] }
  ])('changes only the one leg next to the $description', ({ index, legs }) => {
    const state = stateOf(route(4, [file, file, file]))
    const next = run(state, { type: 'movePoint', index, point: pt(9) })
    expect(next.present.legs).toEqual(legs)
  })

  it('uses straight legs in manual mode', () => {
    const next = run(stateOf(route(3), true), {
      type: 'movePoint',
      index: 1,
      point: pt(9)
    })
    expect(next.present.legs).toEqual([straight, straight])
  })

  it.each([-1, 3, 1.5])('ignores the invalid index %s', (index) => {
    const state = stateOf(route(3))
    expect(
      plannerReducer(state, { type: 'movePoint', index, point: pt(9) })
    ).toBe(state)
  })
})

describe('insertPoint', () => {
  it('splits a leg into the two given legs', () => {
    const state = stateOf(route(3, [snapped, straight]))
    const next = run(state, {
      type: 'insertPoint',
      legIndex: 0,
      point: pt(9),
      legs: [straight, snapped]
    })
    expect(next.present.points.map((p) => p.lat)).toEqual([0, 9, 1, 2])
    expect(next.present.legs).toEqual([straight, snapped, straight])
  })

  it('ignores an invalid leg index and the waypoint limit', () => {
    const state = stateOf(route(3))
    const action = {
      type: 'insertPoint' as const,
      point: pt(9),
      legs: [snapped, snapped] as [PlannerLeg, PlannerLeg]
    }
    expect(plannerReducer(state, { ...action, legIndex: 2 })).toBe(state)
    const full = stateOf(route(PLANNED_ROUTE_LIMITS.maxWaypoints))
    expect(plannerReducer(full, { ...action, legIndex: 0 })).toBe(full)
  })
})

describe('deletePoint', () => {
  it.each([
    {
      description: 'first point',
      index: 0,
      lats: [1, 2, 3],
      legs: [straight, file]
    },
    {
      description: 'last point',
      index: 3,
      lats: [0, 1, 2],
      legs: [snapped, straight]
    },
    {
      description: 'middle point',
      index: 1,
      lats: [0, 2, 3],
      legs: [snapped, file]
    }
  ])('removes the $description', ({ index, lats, legs }) => {
    const state = stateOf(route(4, [snapped, straight, file]))
    const next = run(state, { type: 'deletePoint', index })
    expect(next.present.points.map((p) => p.lat)).toEqual(lats)
    expect(next.present.legs).toEqual(legs)
  })

  it('joins a middle point with a straight leg in manual mode', () => {
    const next = run(stateOf(route(3), true), { type: 'deletePoint', index: 1 })
    expect(next.present.legs).toEqual([straight])
  })

  it('removes a lone point and ignores an invalid index', () => {
    const next = run(stateOf(route(1)), { type: 'deletePoint', index: 0 })
    expect(next.present.points).toEqual([])
    const state = stateOf(route(2))
    expect(plannerReducer(state, { type: 'deletePoint', index: 2 })).toBe(state)
  })
})

describe('endAt', () => {
  it('keeps the points and legs up to the index', () => {
    const next = run(stateOf(route(4, [snapped, straight, snapped])), {
      type: 'endAt',
      index: 2
    })
    expect(next.present.points).toHaveLength(3)
    expect(next.present.legs).toEqual([snapped, straight])
  })

  it('is a no-op at the last point or for an invalid index', () => {
    const state = stateOf(route(3))
    expect(plannerReducer(state, { type: 'endAt', index: 2 })).toBe(state)
    expect(plannerReducer(state, { type: 'endAt', index: 5 })).toBe(state)
  })
})

describe('setLegStraight', () => {
  it('switches a leg between straight and snapped', () => {
    const straightened = run(stateOf(route(3)), {
      type: 'setLegStraight',
      legIndex: 1,
      straight: true
    })
    expect(straightened.present.legs).toEqual([snapped, straight])
    const back = run(straightened, {
      type: 'setLegStraight',
      legIndex: 1,
      straight: false
    })
    expect(back.present.legs).toEqual([snapped, snapped])
  })

  it('replaces a file leg', () => {
    const next = run(stateOf(route(2, [file])), {
      type: 'setLegStraight',
      legIndex: 0,
      straight: true
    })
    expect(next.present.legs).toEqual([straight])
  })

  it('is a no-op when the kind already matches or the index is invalid', () => {
    const state = stateOf(route(3))
    expect(
      plannerReducer(state, {
        type: 'setLegStraight',
        legIndex: 0,
        straight: false
      })
    ).toBe(state)
    expect(
      plannerReducer(state, {
        type: 'setLegStraight',
        legIndex: 2,
        straight: true
      })
    ).toBe(state)
  })
})

describe('reverse', () => {
  it('reverses points and legs and flips file legs', () => {
    const next = run(stateOf(route(3, [file, straight])), { type: 'reverse' })
    expect(next.present.points.map((p) => p.lat)).toEqual([2, 1, 0])
    expect(next.present.legs).toEqual([
      straight,
      { kind: 'file', id: 'a', reversed: true }
    ])
  })

  it('is a no-op with fewer than two points', () => {
    const state = stateOf(route(1))
    expect(plannerReducer(state, { type: 'reverse' })).toBe(state)
  })
})

describe('clear', () => {
  it('removes every point and leg but keeps the sport', () => {
    const state = stateOf({ ...route(3), sport: 'run' })
    const next = run(state, { type: 'clear' })
    expect(next.present).toEqual({ sport: 'run', points: [], legs: [] })
    expect(canUndo(next)).toBe(true)
  })

  it('is a no-op when already empty', () => {
    const state = createPlannerState()
    expect(plannerReducer(state, { type: 'clear' })).toBe(state)
  })
})

describe('setSport', () => {
  it('changes only the sport', () => {
    const state = stateOf(route(3))
    const next = run(state, { type: 'setSport', sport: 'run' })
    expect(next.present).toEqual({ ...state.present, sport: 'run' })
    expect(canUndo(next)).toBe(true)
  })

  it('is a no-op for the same sport', () => {
    const state = stateOf(route(3))
    expect(plannerReducer(state, { type: 'setSport', sport: 'ride' })).toBe(
      state
    )
  })
})

describe('setManual', () => {
  it('flips manual without a history step', () => {
    let state = run(stateOf(route(2)), { type: 'addPoint', point: pt(7) })
    state = run(state, { type: 'undo' })
    const next = run(state, { type: 'setManual', manual: true })
    expect(next.manual).toBe(true)
    expect(next.past).toBe(state.past)
    expect(next.future).toBe(state.future)
    expect(next.present).toBe(state.present)
  })

  it('is a no-op when unchanged', () => {
    const state = createPlannerState()
    expect(plannerReducer(state, { type: 'setManual', manual: false })).toBe(
      state
    )
  })
})

describe('replace and reset', () => {
  it('replace is a history step', () => {
    const state = stateOf(route(2))
    const next = run(state, { type: 'replace', route: route(4) })
    expect(next.present.points).toHaveLength(4)
    expect(next.past).toEqual([state.present])
  })

  it('reset empties the history', () => {
    let state = run(stateOf(route(2)), { type: 'addPoint', point: pt(7) })
    state = run(state, { type: 'undo' })
    const next = run(state, { type: 'reset', route: route(3) })
    expect(next.past).toEqual([])
    expect(next.future).toEqual([])
    expect(next.present.points).toHaveLength(3)
  })
})

describe('history', () => {
  it('undoes and redoes steps', () => {
    let state = createPlannerState()
    state = run(state, { type: 'addPoint', point: pt(1) })
    state = run(state, { type: 'addPoint', point: pt(2) })
    expect(canUndo(state)).toBe(true)
    expect(canRedo(state)).toBe(false)
    state = run(state, { type: 'undo' })
    expect(state.present.points).toEqual([pt(1)])
    expect(canRedo(state)).toBe(true)
    state = run(state, { type: 'redo' })
    expect(state.present.points).toEqual([pt(1), pt(2)])
    expect(canRedo(state)).toBe(false)
  })

  it('keeps manual across undo and redo', () => {
    let state = run(createPlannerState(), { type: 'addPoint', point: pt(1) })
    state = run(state, { type: 'setManual', manual: true })
    expect(run(state, { type: 'undo' }).manual).toBe(true)
  })

  it('clears the future on a new step', () => {
    let state = run(createPlannerState(), { type: 'addPoint', point: pt(1) })
    state = run(state, { type: 'undo' })
    state = run(state, { type: 'addPoint', point: pt(2) })
    expect(state.future).toEqual([])
  })

  it('returns the same state when there is nothing to undo or redo', () => {
    const state = createPlannerState()
    expect(plannerReducer(state, { type: 'undo' })).toBe(state)
    expect(plannerReducer(state, { type: 'redo' })).toBe(state)
  })

  it('drops the oldest step beyond the limit', () => {
    let state = createPlannerState()
    for (let i = 0; i < PLANNER_HISTORY_LIMIT + 5; i += 1) {
      state = run(state, { type: 'setSport', sport: i % 2 ? 'run' : 'ride' })
      state = run(state, { type: 'addPoint', point: pt(i) })
      state = run(state, { type: 'clear' })
    }
    expect(state.past).toHaveLength(PLANNER_HISTORY_LIMIT)
  })
})
