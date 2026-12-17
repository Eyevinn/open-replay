import { beforeEach, describe, expect, it } from 'vitest'
import { registerNextSource, resetSignInState, saveSignInState, takeRestoredNext, takeRestoredRoute } from './signinState'

beforeEach(() => {
  sessionStorage.clear()
  resetSignInState()
  window.location.hash = ''
})

describe('what is on screen across a whole-page sign-in', () => {
  it('saves the route and the Next positions, and hands them back once', () => {
    window.location.hash = '#/replay/g-1/marks'
    registerNextSource(() => ({ p1: 2 }))
    registerNextSource(() => ({ p2: null }))
    saveSignInState()
    resetSignInState() // the page left; a new one starts
    expect(takeRestoredRoute()).toBe('#/replay/g-1/marks')
    expect(takeRestoredRoute()).toBeNull()
    expect(takeRestoredNext('p1')).toBe(2)
    expect(takeRestoredNext('p1')).toBeUndefined()
    expect(takeRestoredNext('p2')).toBeNull()
    expect(takeRestoredNext('p3')).toBeUndefined()
    expect(sessionStorage.getItem('open-replay-signin-state')).toBeNull()
  })

  it('a source that stopped is not asked', () => {
    const off = registerNextSource(() => ({ p1: 1 }))
    off()
    saveSignInState()
    resetSignInState()
    expect(takeRestoredNext('p1')).toBeUndefined()
  })

  it('ignores a snapshot that is not readable or not a route', () => {
    sessionStorage.setItem('open-replay-signin-state', '{nope')
    expect(takeRestoredRoute()).toBeNull()
    resetSignInState()
    sessionStorage.setItem('open-replay-signin-state', JSON.stringify({ route: 'https://elsewhere.example/', nexts: { p: -1, q: 'x' } }))
    expect(takeRestoredRoute()).toBeNull()
    expect(takeRestoredNext('p')).toBeUndefined()
    expect(takeRestoredNext('q')).toBeUndefined()
  })

  it('a restore with nothing saved is nothing', () => {
    expect(takeRestoredRoute()).toBeNull()
    expect(takeRestoredNext('p1')).toBeUndefined()
  })
})
