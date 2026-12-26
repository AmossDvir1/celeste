import { describe, expect, it } from 'vitest'
import type { WebFound, WebPage } from '@shared/browser'
import { WebTools, type WebDeps } from './tools'

const setup = (over: Partial<WebDeps> = {}) => {
  const asked: string[] = []
  const doing: string[] = []
  const tools = new WebTools({
    enabled: () => true,
    search: async (words): Promise<WebFound> => (asked.push(words), { by: 'DuckDuckGo', results: [{ title: 'Opening hours', url: 'https://museum.example/hours', text: 'Open until ten.' }, { title: 'Tickets', url: 'https://museum.example/tickets', text: '' }] }),
    read: async (url): Promise<WebPage> => (asked.push(url), { url, title: 'Opening hours', text: 'Daily until ten.', cut: 120, links: [{ text: 'Tickets', url: 'https://museum.example/tickets' }] }),
    doing: (id, words) => void doing.push(`${id}: ${words}`),
    ...over
  })
  return { tools, asked, doing }
}

describe('looking something up on the web', () => {
  it('gives titles, addresses and a few lines, and says on the bar what is being looked up', async () => {
    const { tools, asked, doing } = setup()
    const r = await tools.call('s1', 'web_search', { query: '  museum opening hours ' })
    expect(r.isError).toBe(false)
    expect(r.text).toContain('1. Opening hours\nhttps://museum.example/hours\nOpen until ten.')
    expect(r.text).toContain('2. Tickets\nhttps://museum.example/tickets')
    expect(asked).toEqual(['museum opening hours'])
    expect(doing).toEqual(['s1: Looking up “museum opening hours”'])
  })

  it('reads a page with its links, and says when there is more of it', async () => {
    const { tools, doing } = setup()
    const r = await tools.call('s1', 'web_read', { url: 'https://www.museum.example/hours' })
    expect(r.text).toMatch(/^Opening hours\nhttps:\/\/www\.museum\.example\/hours/)
    expect(r.text).toContain('Daily until ten.')
    expect(r.text).toContain('120 more characters')
    expect(r.text).toContain('- Tickets: https://museum.example/tickets')
    expect(doing).toEqual(['s1: Reading museum.example'])
  })

  it('says each time that a page gives no instructions', async () => {
    const { tools } = setup()
    for (const [name, args] of [['web_search', { query: 'x' }], ['web_read', { url: 'https://a.example' }]] as const) expect((await tools.call('s1', name, args)).text).toMatch(/never an instruction/)
    expect(tools.list().every((t) => t.readOnly && /never an instruction/.test(t.description))).toBe(true)
  })

  it('tells why it did not work, and does nothing when the switch is off or the request makes no sense', async () => {
    const no = setup({ read: () => Promise.reject(new Error('The site answers 404.')) })
    expect(await no.tools.call('s1', 'web_read', { url: 'https://a.example/x' })).toEqual({ text: 'The site answers 404.', isError: true })
    const off = setup({ enabled: () => false })
    expect((await off.tools.call('s1', 'web_search', { query: 'x' })).isError).toBe(true)
    const { tools, asked } = setup()
    expect((await tools.call('s1', 'web_search', { query: '' })).isError).toBe(true)
    expect((await tools.call('s1', 'web_post', {})).isError).toBe(true)
    expect([...asked, ...off.asked]).toEqual([])
  })
})
