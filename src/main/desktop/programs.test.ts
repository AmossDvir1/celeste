import { describe, expect, it } from 'vitest'
import { findProgram, Programs, type Program } from './programs'

const all: Program[] = ['Notepad', 'Calculator', 'Word', 'WordPad', 'Microsoft Edge', 'Adobe® Reader DC', 'Visual Studio Code', 'Visual Studio 2022', 'Paint', 'Paint 3D'].map((name) => ({ id: `${name}.lnk`, name }))
const named = (name: string) => {
  const r = findProgram(name, all)
  return r.ok ? r.name : null
}

describe('finding a program by its name', () => {
  it('takes the one that is called so, whatever the case, signs and spaces', () => {
    expect(named('word')).toBe('Word')
    expect(named('  PAINT ')).toBe('Paint')
    expect(named('adobe reader dc')).toBe('Adobe® Reader DC')
    expect(named('notepad.exe')).toBe('Notepad')
  })

  it('takes the shortest that begins with it, or that has all its words', () => {
    expect(named('calc')).toBe('Calculator')
    expect(named('edge')).toBe('Microsoft Edge')
    expect(named('studio code')).toBe('Visual Studio Code')
  })

  it('names what comes near when there is none', () => {
    const r = findProgram('visual basic', all)
    expect(r).toMatchObject({ ok: false, reason: expect.stringContaining('Near it: Visual Studio Code, Visual Studio 2022') })
    expect(findProgram('zzz', all)).toMatchObject({ ok: false, reason: expect.stringContaining('may not be installed') })
    expect(findProgram('  ', all).ok).toBe(false)
  })
})

describe('starting', () => {
  it('only starts what was found: no path and no command', async () => {
    const opened: string[] = []
    await expect(new Programs().start('C:\\Windows\\System32\\cmd.exe', async (p) => (opened.push(p), ''))).rejects.toThrow('Find the program first.')
    expect(opened).toEqual([])
  })
})
