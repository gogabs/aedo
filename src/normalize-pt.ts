// Brazilian Portuguese text normalization for TTS.
// Turns numbers, abbreviations, symbols and roman numerals into words so the
// voice model reads them the way a human narrator would.

const UNITS = ['zero', 'um', 'dois', 'três', 'quatro', 'cinco', 'seis', 'sete', 'oito', 'nove',
  'dez', 'onze', 'doze', 'treze', 'catorze', 'quinze', 'dezesseis', 'dezessete', 'dezoito', 'dezenove']
const UNITS_F = ['zero', 'uma', 'duas']
const TENS = ['', '', 'vinte', 'trinta', 'quarenta', 'cinquenta', 'sessenta', 'setenta', 'oitenta', 'noventa']
const HUNDREDS = ['', 'cento', 'duzentos', 'trezentos', 'quatrocentos', 'quinhentos',
  'seiscentos', 'setecentos', 'oitocentos', 'novecentos']
const HUNDREDS_F = ['', 'cento', 'duzentas', 'trezentas', 'quatrocentas', 'quinhentas',
  'seiscentas', 'setecentas', 'oitocentas', 'novecentas']

function below1000(n: number, fem = false): string {
  if (n === 0) return ''
  if (n === 100) return 'cem'
  const h = Math.floor(n / 100)
  const rest = n % 100
  const parts: string[] = []
  if (h) parts.push((fem ? HUNDREDS_F : HUNDREDS)[h])
  if (rest) {
    if (rest < 20) parts.push(fem && rest < 3 ? UNITS_F[rest] : UNITS[rest])
    else {
      const t = Math.floor(rest / 10), u = rest % 10
      parts.push(u ? `${TENS[t]} e ${fem && u < 3 ? UNITS_F[u] : UNITS[u]}` : TENS[t])
    }
  }
  return parts.join(' e ')
}

const SCALES: [bigint, string, string][] = [
  [1_000_000_000_000n, 'trilhão', 'trilhões'],
  [1_000_000_000n, 'bilhão', 'bilhões'],
  [1_000_000n, 'milhão', 'milhões'],
]

/** Cardinal number in words. `fem` gives "uma/duas/duzentas". */
export function numberToWords(input: number | bigint, fem = false): string {
  let n = BigInt(input)
  if (n < 0n) return 'menos ' + numberToWords(-n, fem)
  if (n === 0n) return 'zero'
  const groups: string[] = []
  let lastGroup = 0
  for (const [value, sing, plural] of SCALES) {
    if (n >= value) {
      const q = n / value
      groups.push(`${numberToWords(q)} ${q === 1n ? sing : plural}`)
      n %= value
    }
  }
  if (n >= 1000n) {
    const th = Number(n / 1000n)
    groups.push(th === 1 ? 'mil' : `${below1000(th, fem)} mil`)
    n %= 1000n
  }
  if (n > 0n) {
    lastGroup = Number(n)
    groups.push(below1000(lastGroup, fem))
  }
  if (groups.length === 1) return groups[0]
  // "e" joins the last group when it is < 100 or a round hundred (mil e cem, mil e vinte)
  const last = groups[groups.length - 1]
  const useE = lastGroup > 0 && (lastGroup < 100 || lastGroup % 100 === 0)
  const head = groups.slice(0, -1)
  // Scales above thousand take a comma-free "e" only before the final group.
  return useE ? `${head.join(' ')} e ${last}` : `${head.join(' ')} ${last}`
}

const ORD_UNITS = ['', 'primeiro', 'segundo', 'terceiro', 'quarto', 'quinto', 'sexto', 'sétimo', 'oitavo', 'nono']
const ORD_TENS = ['', 'décimo', 'vigésimo', 'trigésimo', 'quadragésimo', 'quinquagésimo',
  'sexagésimo', 'septuagésimo', 'octogésimo', 'nonagésimo']
const ORD_HUNDREDS = ['', 'centésimo', 'ducentésimo', 'trecentésimo', 'quadringentésimo', 'quingentésimo',
  'sexcentésimo', 'septingentésimo', 'octingentésimo', 'noningentésimo']

export function ordinalToWords(n: number, fem = false): string {
  if (n <= 0 || n >= 1000) return numberToWords(n, fem)
  const parts = [ORD_HUNDREDS[Math.floor(n / 100)], ORD_TENS[Math.floor(n / 10) % 10], ORD_UNITS[n % 10]]
    .filter(Boolean)
  return parts.map(p => fem ? p.replace(/o$/, 'a') : p).join(' ')
}

const ROMAN: Record<string, number> = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 }
export function romanToNumber(s: string): number | null {
  if (!/^M{0,4}(CM|CD|D?C{0,3})(XC|XL|L?X{0,3})(IX|IV|V?I{0,3})$/.test(s) || !s) return null
  let total = 0
  for (let i = 0; i < s.length; i++) {
    const v = ROMAN[s[i]], next = ROMAN[s[i + 1]] ?? 0
    total += v < next ? -v : v
  }
  return total
}

// Abbreviations: [regex source, replacement]. Applied before sentence-final dots matter.
const ABBREVIATIONS: [RegExp, string][] = [
  [/\bSr\.(?=\s)/g, 'senhor'],
  [/\bSra\.(?=\s)/g, 'senhora'],
  [/\bSrta\.(?=\s)/g, 'senhorita'],
  [/\bSrs\.(?=\s)/g, 'senhores'],
  [/\bSras\.(?=\s)/g, 'senhoras'],
  [/\bDr\.(?=\s)/g, 'doutor'],
  [/\bDra\.(?=\s)/g, 'doutora'],
  [/\bDrs\.(?=\s)/g, 'doutores'],
  [/\bProf\.(?=\s)/g, 'professor'],
  [/\bProfa\.(?=\s)/g, 'professora'],
  [/\bProfª\.?(?=\s)/g, 'professora'],
  [/\bExmo\.(?=\s)/g, 'excelentíssimo'],
  [/\bExma\.(?=\s)/g, 'excelentíssima'],
  [/\bV\.\s?Exa\.(?=\s|$)/g, 'vossa excelência'],
  [/\bV\.\s?Sa\.(?=\s|$)/g, 'vossa senhoria'],
  [/\bSto\.(?=\s)/g, 'santo'],
  [/\bSta\.(?=\s)/g, 'santa'],
  [/\bS\.\s(?=[A-ZÁÉÍÓÚ][a-z])/g, 'são '],
  [/\bD\.\s(?=[A-ZÁÉÍÓÚ][a-z])/g, 'dom '],
  [/\bAv\.(?=\s)/g, 'avenida'],
  [/\bR\.(?=\s[A-ZÁÉÍÓÚ])/g, 'rua'],
  [/\bp\.\s?ex\./g, 'por exemplo'],
  [/\betc\./g, 'etcétera.'],
  [/\bpágs\.\s?(?=\d)/g, 'páginas '],
  [/\bpág\.\s?(?=\d)/g, 'página '],
  [/\bpág\.(?=\s)/g, 'página'],
  [/\bpp?\.\s(?=\d)/g, 'página '],
  [/\bcap\.(?=\s)/g, 'capítulo'],
  [/\bvol\.(?=\s)/g, 'volume'],
  [/\bed\.(?=\s)/g, 'edição'],
  [/\bobs\.(?=\s)/gi, 'observação'],
  [/\bn\.?\s?[ºo°]\s?(?=\d)/g, 'número '],
  [/\bN\.?\s?[ºo°]\s?(?=\d)/g, 'número '],
  [/\ba\.C\./g, 'antes de Cristo'],
  [/\bd\.C\./g, 'depois de Cristo'],
  [/\bséc\.(?=\s)/g, 'século'],
  [/\bapto?\.(?=\s)/g, 'apartamento'],
  [/\btel\.(?=\s)/g, 'telefone'],
]

/** Words that, before a roman numeral, make it a number ("Capítulo IV"). */
const ROMAN_CONTEXT = /\b(cap[ií]tulo|parte|livro|s[ée]culo|tomo|volume|ato|cena|canto|se[cç][aã]o|ep[ií]sodio|lição|fase)\s+([IVXLCDM]+)\b/gi
/** Regnal names: "D. Pedro II", "Luís XIV", "Papa João XXIII" → ordinal. */
const REGNAL = /\b([A-ZÁÉÍÓÚ][a-záéíóúâêôãõç]+)\s+([IVXLC]{2,}|I)\b(?![.'’]\w)/g

const UNITS_AFTER_NUMBER: [RegExp, string, string][] = [
  [/^km$/i, 'quilômetro', 'quilômetros'],
  [/^m$/, 'metro', 'metros'],
  [/^cm$/, 'centímetro', 'centímetros'],
  [/^mm$/, 'milímetro', 'milímetros'],
  [/^kg$/i, 'quilo', 'quilos'],
  [/^g$/, 'grama', 'gramas'],
  [/^mg$/, 'miligrama', 'miligramas'],
  [/^l$/i, 'litro', 'litros'],
  [/^ml$/i, 'mililitro', 'mililitros'],
  [/^km\/h$/i, 'quilômetro por hora', 'quilômetros por hora'],
]

function parseIntPt(s: string): bigint {
  return BigInt(s.replace(/\./g, ''))
}

/** "3,5" → "três vírgula cinco"; "1.234" → "mil duzentos e trinta e quatro". */
function numberTokenToWords(token: string, fem = false): string {
  const [int, dec] = token.split(',')
  const intWords = numberToWords(parseIntPt(int), fem)
  if (dec === undefined) return intWords
  // Read decimals as a number unless they have leading zeros ("0,05" → "zero vírgula zero cinco").
  const decWords = /^0/.test(dec)
    ? dec.split('').map(d => UNITS[+d]).join(' ')
    : numberToWords(BigInt(dec))
  return `${intWords} vírgula ${decWords}`
}

function money(intPart: string, cents: string | undefined): string {
  const reais = parseIntPt(intPart)
  const c = cents ? parseInt(cents.padEnd(2, '0').slice(0, 2), 10) : 0
  const parts: string[] = []
  if (reais > 0n || c === 0) {
    const w = numberToWords(reais)
    // "um milhão de reais", "dois milhões de reais"
    const de = /(milhão|milhões|bilhão|bilhões|trilhão|trilhões)$/.test(w) ? ' de' : ''
    parts.push(`${w}${de} ${reais === 1n ? 'real' : 'reais'}`)
  }
  if (c > 0) parts.push(`${numberToWords(c)} ${c === 1 ? 'centavo' : 'centavos'}`)
  return parts.join(' e ')
}

const NUM = String.raw`\d{1,3}(?:\.\d{3})+(?:,\d+)?|\d+(?:,\d+)?`

export function normalizePt(input: string): string {
  let s = input

  // Unicode cleanup
  s = s.replace(/­/g, '')              // soft hyphen
    .replace(/[​-‍﻿]/g, '')  // zero-width
    .replace(/…/g, '...')
    .replace(/[“”«»„]/g, '"')
    .replace(/[‘’‚]/g, "'")
    .replace(/\s+/g, ' ')
    .trim()

  // Footnote markers like [1], [12], (*), *, †
  s = s.replace(/\[\d{1,3}\]/g, '').replace(/[*†‡]+/g, '')

  // Dialogue dashes at the start ("— Olá") and em-dash incisos become commas/pauses.
  s = s.replace(/^[—–-]\s*/, '')
  s = s.replace(/([.!?…])\s*[—–]\s*/g, '$1 ')   // "— Olá! — disse ele" → "Olá! disse ele"
  s = s.replace(/\s*[—–]\s*$/, '')
  s = s.replace(/\s[—–]\s/g, ', ').replace(/([^\s\d])[—–]([^\s\d])/g, '$1, $2')

  for (const [re, rep] of ABBREVIATIONS) s = s.replace(re, rep)

  // Roman numerals
  s = s.replace(ROMAN_CONTEXT, (m, word: string, roman: string) => {
    const n = romanToNumber(roman.toUpperCase())
    return n ? `${word} ${numberToWords(n)}` : m
  })
  s = s.replace(REGNAL, (m, name: string, roman: string) => {
    const n = romanToNumber(roman)
    if (!n || n > 40) return m
    // Common words that are not names
    if (/^(Capítulo|Parte|Livro|Século|Eu|Ele|Ela)$/i.test(name)) return m
    // Portuguese reads regnal numbers as ordinals up to 10, cardinals after.
    return `${name} ${n <= 10 ? ordinalToWords(n) : numberToWords(n)}`
  })
  // A sentence that is just a roman numeral (chapter headings: "IV", "XII.")
  s = s.replace(/^([IVXLCDM]+)\.?$/, (m, roman: string) => {
    const n = romanToNumber(roman)
    return n ? numberToWords(n) : m
  })

  // Decimal point written the English way: 1.5, 3.14 (thousands always have 3 digits after the dot)
  s = s.replace(/\b(\d+)\.(\d{1,2}|\d{4,})\b/g, (_m, a: string, b: string) => `${a},${b}`)
  // Money: R$ 1.234,56
  s = s.replace(new RegExp(String.raw`R\$\s?(\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d{1,2}))?`, 'g'),
    (_m, i: string, c?: string) => money(i, c))
  s = s.replace(new RegExp(String.raw`US\$\s?(${NUM})`, 'g'),
    (_m, n: string) => `${numberTokenToWords(n)} dólares`)

  // Time: 10h30, 10h, 14:30h
  s = s.replace(/\b(\d{1,2})[h:](\d{2})h?\b/g, (_m, h: string, mi: string) =>
    `${numberToWords(+h, true)} ${+h === 1 ? 'hora' : 'horas'}${+mi ? ` e ${numberToWords(+mi)}` : ''}`)
  s = s.replace(/\b(\d{1,2})h\b/g, (_m, h: string) =>
    `${numberToWords(+h, true)} ${+h === 1 ? 'hora' : 'horas'}`)

  // Dates: 25/12/1999 → 25 de dezembro de 1999
  const MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho',
    'agosto', 'setembro', 'outubro', 'novembro', 'dezembro']
  s = s.replace(/\b(\d{1,2})\/(\d{1,2})\/(\d{2,4})\b/g, (m, d: string, mo: string, y: string) => {
    const month = MONTHS[+mo - 1]
    if (!month || +d < 1 || +d > 31) return m
    const day = +d === 1 ? 'primeiro' : numberToWords(+d)
    return `${day} de ${month} de ${numberToWords(+y)}`
  })
  // "1º de maio"
  s = s.replace(/\b1[º°o]\s+de\s+/g, 'primeiro de ')

  // Temperatures: 20°C (a bare ° is usually an ordinal in Brazilian books, handled below)
  s = s.replace(new RegExp(String.raw`(${NUM})\s?°\s?C\b`, 'g'), (_m, n: string) => `${numberTokenToWords(n)} graus Celsius`)

  // Ordinals: 1º, 2ª, 3.º
  s = s.replace(/\b(\d{1,3})\.?\s?([ºª°])/g, (_m, n: string, g: string) =>
    ordinalToWords(+n, g === 'ª'))

  // Percent
  s = s.replace(new RegExp(String.raw`(${NUM})\s?%`, 'g'),
    (_m, n: string) => `${numberTokenToWords(n)} por cento`)

  // Units after numbers: 10 km, 5kg
  s = s.replace(new RegExp(String.raw`(${NUM})\s?(km\/h|km|cm|mm|kg|mg|ml|m|g|l)\b`, 'gi'),
    (m, n: string, unit: string) => {
      const found = UNITS_AFTER_NUMBER.find(([re]) => re.test(unit))
      if (!found) return m
      const one = n === '1'
      return `${numberTokenToWords(n)} ${one ? found[1] : found[2]}`
    })


  // Decades: "anos 90", "1990s"
  s = s.replace(/\b(\d{2,4})s\b/g, (_m, n: string) => `anos ${numberToWords(+n)}`)

  // Month/year: 12/2020 → dezembro de dois mil e vinte
  s = s.replace(/\b(\d{1,2})\/(\d{4})\b/g, (m, mo: string, y: string) => {
    const month = MONTHS[+mo - 1]
    return month ? `${month} de ${numberToWords(+y)}` : m
  })
  // Simple fractions: 1/2, 3/4
  s = s.replace(/\b(\d{1,2})\/(\d{1,2})\b/g, (_m, a: string, b: string) => {
    const FR: Record<string, [string, string]> = { 2: ['meio', 'meios'], 3: ['terço', 'terços'], 4: ['quarto', 'quartos'] }
    const f = FR[b]
    return f ? `${numberToWords(+a)} ${+a === 1 ? f[0] : f[1]}` : `${numberToWords(+a)} sobre ${numberToWords(+b)}`
  })

  // Ranges and scores: 10-20, 1990–1995, 2x1, 3 x 1
  // "entre 10-12" → "entre dez e doze", otherwise "dez a doze"
  s = s.replace(/(\bentre\s+)?\b(\d+)\s?[-–]\s?(\d+)\b/gi, (_m, entre: string | undefined, a: string, b: string) =>
    `${entre ?? ''}${numberToWords(BigInt(a))} ${entre ? 'e' : 'a'} ${numberToWords(BigInt(b))}`)
  s = s.replace(/\b(\d+)\s?x\s?(\d+)\b/g, (_m, a: string, b: string) => `${numberToWords(BigInt(a))} a ${numberToWords(BigInt(b))}`)
  // Multipliers: 3x mais
  s = s.replace(/\b(\d+)x\b/g, (_m, a: string) => `${numberToWords(BigInt(a))} vezes`)


  // Negative numbers: "-5", "−3"
  s = s.replace(new RegExp(String.raw`(^|\s)[-−](${NUM})`, 'g'), (_m, pre: string, n: string) => `${pre}menos ${numberTokenToWords(n)}`)

  // Plain numbers. Grammatical gender is unknown, so feminine is used only
  // when the next word is a common feminine noun.
  s = s.replace(new RegExp(String.raw`(?<![\w,])(${NUM})(?=(\s+\p{L}+)?)`, 'gu'),
    (m, n: string, _g, offset: number, whole: string) => {
      const after = whole.slice(offset + m.length).match(/^\s+(\p{L}+)/u)?.[1] ?? ''
      const fem = /^(horas?|pessoas?|vezes|semanas?|páginas?|coisas?|mulheres|crianças|casas|libras|léguas|milhas|toneladas|garrafas|cartas|noites|horas|moedas|filhas|irmãs|meninas|palavras|linhas|portas|janelas)$/i
        .test(after)
      return numberTokenToWords(n, fem)
    })

  // Last resort: no digit may reach the voice model, it reads them unpredictably.
  // Digits glued to letters ("COVID19", "A4", "B12") are read as a number.
  s = s.replace(/\d+/g, (d: string, offset: number, whole: string) => {
    const words = d.length > 15 ? d.split('').map(x => UNITS[+x]).join(' ') : numberToWords(BigInt(d))
    const before = whole[offset - 1] ?? ' ', after = whole[offset + d.length] ?? ' '
    return `${/[\p{L}]/u.test(before) ? ' ' : ''}${words}${/[\p{L}]/u.test(after) ? ' ' : ''}`
  })

  // Symbols
  s = s.replace(/\s&\s/g, ' e ')
    .replace(/§\s?/g, 'parágrafo ')
    .replace(/(\w)\s?@\s?(\w)/g, '$1 arroba $2')
    .replace(/\s\+\s/g, ' mais ')
    .replace(/\s=\s/g, ' igual a ')
    .replace(/[_~^|<>{}\\]/g, ' ')

  // Collapse repeated punctuation that confuses prosody
  s = s.replace(/\.{4,}/g, '...').replace(/([!?]){2,}/g, '$1').replace(/\s+([,.;:!?])/g, '$1')
  s = s.replace(/\s+/g, ' ').trim()
  return s
}
