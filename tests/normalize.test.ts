import { test } from 'node:test'
import assert from 'node:assert/strict'
import { normalizePt, numberToWords, ordinalToWords, romanToNumber } from '../src/normalize-pt.ts'

test('cardinals', () => {
  const cases: [number, string][] = [
    [0, 'zero'], [1, 'um'], [16, 'dezesseis'], [21, 'vinte e um'], [100, 'cem'], [101, 'cento e um'],
    [200, 'duzentos'], [999, 'novecentos e noventa e nove'], [1000, 'mil'], [1001, 'mil e um'],
    [1100, 'mil e cem'], [1234, 'mil duzentos e trinta e quatro'], [1984, 'mil novecentos e oitenta e quatro'],
    [2000, 'dois mil'], [2026, 'dois mil e vinte e seis'], [21000, 'vinte e um mil'],
    [1_000_000, 'um milhão'], [2_500_000, 'dois milhões quinhentos mil'],
  ]
  for (const [n, w] of cases) assert.equal(numberToWords(n), w, String(n))
  assert.equal(numberToWords(2, true), 'duas')
  assert.equal(numberToWords(222, true), 'duzentas e vinte e duas')
})

test('ordinals and roman', () => {
  assert.equal(ordinalToWords(1), 'primeiro')
  assert.equal(ordinalToWords(23, true), 'vigésima terceira')
  assert.equal(romanToNumber('XIV'), 14)
  assert.equal(romanToNumber('MCMXCIX'), 1999)
  assert.equal(romanToNumber('IIII'), null)
})

test('normalize sentences', () => {
  const cases: [string, string][] = [
    ['— Bom dia, Sr. Almeida.', 'Bom dia, senhor Almeida.'],
    ['— Bom dia! — disse ele, sorrindo.', 'Bom dia! disse ele, sorrindo.'],
    ['Ele hesitou — não sabia o que dizer — e saiu.', 'Ele hesitou, não sabia o que dizer, e saiu.'],
    ['Capítulo IV', 'Capítulo quatro'],
    ['XII', 'doze'],
    ['No século XIX a cidade cresceu.', 'No século dezenove a cidade cresceu.'],
    ['D. Pedro II governou.', 'dom Pedro segundo governou.'],
    ['Custou R$ 1.250,50 ao todo.', 'Custou mil duzentos e cinquenta reais e cinquenta centavos ao todo.'],
    ['Chegou às 10h30.', 'Chegou às dez horas e trinta.'],
    ['Eram 2 horas da tarde.', 'Eram duas horas da tarde.'],
    ['Ele tinha 3 filhos.', 'Ele tinha três filhos.'],
    ['Cerca de 45% votaram.', 'Cerca de quarenta e cinco por cento votaram.'],
    ['Andou 5 km até lá.', 'Andou cinco quilômetros até lá.'],
    ['Nasceu em 25/12/1999.', 'Nasceu em vinte e cinco de dezembro de mil novecentos e noventa e nove.'],
    ['Foi o 1º colocado e a 2ª melhor.', 'Foi o primeiro colocado e a segunda melhor.'],
    ['Veja a pág. 32.', 'Veja a página trinta e dois.'],
    ['Ela sorriu[3] e saiu.', 'Ela sorriu e saiu.'],
    ['Era 3,5 vezes maior.', 'Era três vírgula cinco vezes maior.'],
    ['Ele esperou… e nada.', 'Ele esperou... e nada.'],
  ]
  for (const [input, expected] of cases) assert.equal(normalizePt(input), expected, input)
})

test('awkward numbers', () => {
  const cases: [string, string][] = [
    ['Fazia 20°C lá fora.', 'Fazia vinte graus Celsius lá fora.'],
    ['Leia as páginas 10-12.', 'Leia as páginas dez a doze.'],
    ['O time ganhou de 3x1.', 'O time ganhou de três a um.'],
    ['Era 3x mais caro.', 'Era três vezes mais caro.'],
    ['Pesava 1.5 kg.', 'Pesava um vírgula cinco quilos.'],
    ['Comeu 1/2 pizza.', 'Comeu um meio pizza.'],
    ['Nos 1990s tudo mudou.', 'Nos anos mil novecentos e noventa tudo mudou.'],
    ['Saiu em 12/2020.', 'Saiu em dezembro de dois mil e vinte.'],
    ['A pandemia de COVID-19 parou tudo.', 'A pandemia de COVID-dezenove parou tudo.'],
    ['Use papel A4.', 'Use papel A quatro.'],
    ['Fazia -5 graus.', 'Fazia menos cinco graus.'],
    ['Eram 1.000.000 de pessoas.', 'Eram um milhão de pessoas.'],
    ['Ano de 1887.', 'Ano de mil oitocentos e oitenta e sete.'],
  ]
  for (const [input, expected] of cases) assert.equal(normalizePt(input), expected, input)
  // Nothing numeric survives, whatever the input.
  for (const s of ['x2y3', '007', 'tel. 11 98765-4321', '3,14159', 'v1.2.3', '12345678901234567890', '1ª', '10:45:30'])
    assert.doesNotMatch(normalizePt(s), /\d/, s)
})
