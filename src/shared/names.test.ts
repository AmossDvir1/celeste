import { describe, expect, it } from 'vitest'
import { isOfSite, namesOfSite, nearest, soundsLike } from './names'

const APPS = ['GoStrich', 'Google', 'Google Maps', 'Spotify', 'WhatsApp', 'Waze', 'Moovit', 'Wolt', 'Instagram', 'YouTube', 'Gmail', 'Calendar', 'Camera', 'Gallery', 'Settings', 'Notes', 'Strava', 'Duolingo', 'Netflix', 'Shazam', 'Messages', 'Contacts', 'Edge', 'Teams', 'Notion', 'Todoist', 'Uber', 'Bit', 'PayBox', 'Canva', 'כאן', 'הארץ']

describe('a name that was only heard', () => {
  it.each([
    ['Go Stretch', 'GoStrich'],
    ['Ostrich', 'GoStrich'],
    ['Go Strick', 'GoStrich'],
    ['Ghost Rich', 'GoStrich'],
    ['Move it', 'Moovit'],
    ['Volt', 'Wolt'],
    ['Todo list', 'Todoist'],
    ['Dual lingo', 'Duolingo'],
    ['Shasam', 'Shazam'],
    ['Canvas', 'Canva'],
    ['הרץ', 'הארץ']
  ])('“%s” is %s', (heard, app) => {
    const { sure, near } = nearest(heard, APPS)
    expect(near[0]).toBe(app)
    // Three of four letters are too few to be sure.
    expect(sure).toBe(heard !== 'הרץ')
  })

  it.each([
    ['Gostridge', 'GoStrich'],
    ['Ways', 'Waze'],
    ['Pay books', 'PayBox']
  ])('“%s” could be %s, so it has to be asked about', (heard, app) => {
    const { sure, near } = nearest(heard, APPS)
    expect(sure).toBe(false)
    expect(near).toContain(app)
  })

  it.each(['Banking', 'Excel', 'Photoshop', 'Reddit', 'Twitter', 'Pinterest', 'Weather', 'Signal', 'Amazon', 'Bolt', 'Viber', 'Threads', 'Word', 'Radio', 'Files', ''])('“%s” is not there, and nothing else is taken for it', (heard) => {
    expect(nearest(heard, APPS).sure).toBe(false)
  })

  it('two that sound alike are never chosen between', () => {
    expect(nearest('Knotes', ['Notes', 'Note S'])).toEqual({ sure: false, near: ['Notes', 'Note S'] })
  })

  it('the same name twice is one name, and there are three at most', () => {
    expect(nearest('Go Stretch', ['GoStrich', 'GoStrich'])).toEqual({ sure: true, near: ['GoStrich'] })
    expect(nearest('Note', ['Notea', 'Noteb', 'Notec', 'Noted']).near).toHaveLength(3)
  })

  it('names without a letter are like nothing', () => {
    expect(soundsLike('…', '!')).toBe(0)
  })
})

describe('a program and the site of the same name', () => {
  it.each([
    ['lightroom.adobe.com', 'Adobe Lightroom Classic', true],
    ['https://www.spotify.com/', 'Spotify', true],
    ['web.whatsapp.com', 'WhatsApp', true],
    ['www.notion.so', 'Notion Beta', true],
    ['visualstudio.com', 'Visual Studio', true],
    ['google.com', 'Google Chrome', false],
    ['youtube.com', 'YouTube Music', false],
    ['adobe.com', 'Adobe Photoshop 2026', false],
    ['mail.google.com', 'Mail', false],
    ['github.com', 'GitHub Desktop', true]
  ])('%s and %s: %s', (site, program, same) => {
    expect(isOfSite(program, namesOfSite(site))).toBe(same)
  })
  it('a certain page is a page, and what is no address stands for nothing', () => {
    for (const s of ['youtube.com/results?search_query=x', 'spotify.com/account', 'spotify.com?x=1', 'my notes', '']) expect(namesOfSite(s), s).toEqual([])
  })
})
