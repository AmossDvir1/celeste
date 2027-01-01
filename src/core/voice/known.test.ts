import { describe, expect, it } from 'vitest'
import { knownLine, knownList, MOST_KNOWN, whyNotKept, withKnown } from './known'

const SAID = ['send the news to me on whatsapp', 'I am Dana Example, 050-555 01 23']

describe('what is kept about the person', () => {
  it('is what they said themself, however it was written down', () => {
    expect(whyNotKept({ what: 'me', is: 'Dana Example' }, SAID)).toBeNull()
    expect(whyNotKept({ what: 'me', is: 'dana example' }, SAID)).toBeNull()
    expect(whyNotKept({ what: 'my number', is: '0505550123' }, SAID)).toBeNull()
  })

  it('is never something that only stood on a page, in a file or in a contact list', () => {
    for (const is of ['Dana E. Other', '0505550199', 'mallory@example.com']) expect(whyNotKept({ what: 'me', is }, SAID)).toMatch(/did not say/)
    expect(whyNotKept({ what: 'me', is: 'a' }, SAID)).toMatch(/did not say/)
    // Two sentences do not make one.
    expect(whyNotKept({ what: 'me', is: 'whatsapp I am' }, SAID)).toMatch(/did not say/)
  })

  it('is never a secret, also when they said it', () => {
    const said = ['my password is swordfish and my pin is 1234', 'the card is 4000 0000 0000 0002', 'הסיסמה היא 1234']
    expect(whyNotKept({ what: 'my password', is: 'swordfish' }, said)).toMatch(/Secrets/)
    expect(whyNotKept({ what: 'PIN', is: '1234' }, said)).toMatch(/Secrets/)
    expect(whyNotKept({ what: 'card', is: '4000 0000 0000 0002' }, said)).toMatch(/Secrets/)
    expect(whyNotKept({ what: 'סיסמה', is: '1234' }, said)).toMatch(/Secrets/)
  })

  it('takes the place of what was kept under the same name, and does not grow for ever', () => {
    let list = withKnown([], { what: 'me', is: 'Dana' })
    list = withKnown(list, { what: ' Me ', is: 'Dana  Example' })
    expect(list).toEqual([{ what: 'Me', is: 'Dana Example' }])
    for (let i = 0; i < 30; i++) list = withKnown(list, { what: `n${i}`, is: 'x1' })
    expect(list).toHaveLength(MOST_KNOWN)
  })

  it('a saved list with something wrong in it gives what is right', () => {
    expect(knownList([{ what: 'me', is: 'Dana' }, null, 'x', { what: 'me' }, { what: '', is: 'y' }, { what: 'long', is: 'y'.repeat(500) }])).toEqual([{ what: 'me', is: 'Dana' }])
    expect([knownList(undefined), knownList('me')]).toEqual([[], []])
    expect([knownLine([]), knownLine([{ what: 'me', is: 'Dana' }])]).toEqual(['', expect.stringContaining('“me” is “Dana”')])
  })
})
