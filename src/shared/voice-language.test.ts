import { describe, expect, it } from 'vitest'
import { lettersOf, mayBeForeign, mayStray, spokenIn, strays, tongue } from './voice-language'

describe('the languages of voice control', () => {
  it('Hebrew and English are known, also when both are in one sentence', () => {
    for (const s of ['הסוללה על 80 אחוז', 'Your battery is at 80 percent.', 'פתחתי את Spotify', 'Playing Yesterday by The Beatles.', 'It’s on.', 'The email is from Zoë about “La vie en rose”.']) expect(tongue(s), s).toBe('known')
  })

  it('any other one is found, by its letters or by its small words', () => {
    for (const s of ['Батарея заряжена на 80 процентов.', 'البطارية عند 80 بالمئة', '电池电量为百分之八十', 'バッテリーは80%です', 'La batería está al 80 por ciento, no hay que cargarla.', 'Votre batterie est à 80 pour cent, vous ne devez pas la charger.', 'Ihr Akku ist bei 80 Prozent, Sie müssen ihn nicht laden.'])
      expect(tongue(s), s).toBe('foreign')
  })

  it('a name alone is in no language, and neither is a number', () => {
    for (const s of ['La vie en rose', 'Despacito', 'Für Elise', '80%', '', '…']) expect(tongue(s), s).toBe('unsure')
    expect(tongue('Playing “Калинка” for you now.')).toBe('known')
  })

  it('its first words are waited for only until that is clear', () => {
    expect(mayBeForeign('Your')).toBe(false)
    expect(mayBeForeign('הסו')).toBe(false)
    expect(mayBeForeign('Bat')).toBe(true)
    expect(mayBeForeign('Батарея')).toBe(true)
    expect(mayBeForeign('80%')).toBe(false)
    expect(mayBeForeign('Miles Davis Quintet Kind Blue Green Freddie Freeloader')).toBe(false)
  })

  it('tells which of the two they spoke, and is silent when that is not clear', () => {
    for (const s of ['Open the settings.', 'Bring Lightroom to the front', 'what is new']) expect(spokenIn(s)).toBe('English')
    for (const s of ['תפתח את Lightroom', 'פתח Google Chrome', 'מה השעה', 'תחפש בגוגל Grand Hotel parking']) expect(spokenIn(s)).toBe('Hebrew')
    for (const s of ['', '80', 'Spotify', 'How do you say good morning in Hebrew?', 'תגיד את זה באנגלית', 'Где моя почта сейчас']) expect(spokenIn(s)).toBeNull()
  })

  it('an answer in the other one is found, and names in it are no reason', () => {
    expect(strays('הסוללה על 80 אחוז.', 'English')).toBe(true)
    expect(strays('The battery is at 80 percent.', 'Hebrew')).toBe(true)
    expect(strays('The last one is from דנה כהן, about the invoice.', 'English')).toBe(false)
    expect(strays('השיר הוא Take Five של Dave Brubeck Quartet', 'Hebrew')).toBe(false)
    expect(strays('Take Five', 'Hebrew')).toBe(false)
    expect(strays('הסוללה על 80 אחוז.', null)).toBe(false)
    // While it speaks, only until the words of theirs are the most.
    expect(mayStray('דנה', 'English')).toBe(true)
    expect(mayStray('דנה wrote to you', 'English')).toBe(false)
    expect(mayStray('Spotify', 'Hebrew')).toBe(true)
    expect(mayStray('Spotify פתוח', 'Hebrew')).toBe(false)
    expect(mayStray('80', 'Hebrew')).toBe(false)
  })

  it('the log has the letters, and never the words', () => {
    expect(['מה המצב', 'open gmail', 'תפתח את gmail', 'открой почту', '', '12'].map(lettersOf)).toEqual(['hebrew', 'english', 'both', 'foreign', 'none', 'none'])
  })
})
