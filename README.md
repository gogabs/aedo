# Aedo

Leitor de livros com leitura contínua por voz neural (OmniVoice), feito em Tauri 2.

- **Renderização:** [foliate-js](https://github.com/johnfactotum/foliate-js) — o HTML do livro aparece como foi feito. EPUB, MOBI/AZW3, FB2, CBZ.
- **Voz:** [omnivoice.cpp](https://github.com/ServeurpersoCom/omnivoice.cpp) (`tts-server`) rodando em CPU como processo filho, só em `127.0.0.1`.
- **Cache:** cada trecho vira um WAV em `%LOCALAPPDATA%\app.aedo.reader\cache`, com nome = hash de (idioma, voz, texto normalizado). O que já foi gerado toca na hora, mesmo em outra sessão.

## Como funciona a leitura

1. O capítulo é dividido em frases (`src/segment.ts`), cada uma com sua posição no DOM. Junto vem o que deve ser falado além do texto:
   - formatação: `riscado … fim de riscado`, e o mesmo para negrito, itálico, marcado e sublinhado. Vale para as tags (`<s>`, `<del>`, `<b>`, `<em>`…), estilo inline e classes do CSS do livro;
   - estruturas: "Tabela com duas linhas e três colunas … Fim da tabela", listas, citações, figuras, quadros, imagens (pelo texto alternativo) e separadores.
   Cada item se liga e desliga na aba Voz da barra lateral.
2. O texto passa pelo normalizador pt-BR (`src/normalize-pt.ts`): números, datas, horas, dinheiro, ordinais, intervalos, placares, frações, temperaturas, algarismos romanos, abreviações, travessões, notas de rodapé. Nenhum algarismo chega ao motor: o que sobrar vira palavra.
3. Frases curtas viram trechos de ~140–320 caracteres (`src/chunk.ts`); títulos ficam sozinhos.
4. Ao abrir o livro, a página atual e os dois capítulos seguintes entram na fila; ao dar play, o que falta do capítulo vai para o início dela.
5. O player toca trecho por trecho, destacando a frase (CSS Custom Highlight API) e virando a página sozinho.

## Sons

Sons de interface (`src/sounds.ts`): a maioria é sintetizada na hora (Web Audio); virar página e início/fim de capítulo usam `src/sounds/page.ogg`, `chapter-start.ogg` e `chapter-end.ogg`. Na leitura contínua, a virada de capítulo é: som de fim, 5 s de silêncio, som de início, voz. Em Configurações → Sons: liga/desliga geral e um volume para cada grupo (página, capítulos, sinais); mexer num volume toca uma amostra do grupo.

## Interface e teclado

- **Barra de ferramentas** (topo): voltar à biblioteca, ler em voz alta, adicionar marcador, configurações.
- **Navegação** (rodapé): barra lateral, capítulo anterior/próximo, página anterior/próxima, posição no livro.
- **Barra lateral** com abas: Sumário, Sobre (metadados), Voz (narrador, velocidade, qualidade, o que anunciar, gerar adiantado) e Marcadores.
- **Livro** (`<main>`): só o conteúdo.

Teclas no livro: `↑`/`↓` parágrafo anterior/próximo (passa de capítulo) · `←`/`→` páginas · `espaço` lê/pausa, começando no parágrafo com foco · `M` marcador no parágrafo com foco · `[`/`]` frase anterior/próxima · duplo clique numa frase lê dali.

Marcadores são elementos focáveis (`<span role="note" aria-label="Marcador">`) inseridos no HTML do livro. Escolher um na barra lateral leva o foco até ele; `↓` entra no parágrafo marcado. Esses elementos têm `data-aedo`, que o código de CFI do foliate (`epubcfi.js`, alterado) ignora, então a posição salva e os marcadores não se deslocam.
## Montar o motor de voz (uma vez)

```powershell
powershell -ExecutionPolicy Bypass -File scripts\build-engine.ps1 -Vulkan
```

Compila o `tts-server.exe` com Vulkan (precisa do Vulkan SDK; sem `-Vulkan`, só CPU), aplica `scripts/omnivoice-aedo.patch` (cada pedido escolhe os passos de geração e se quer o fade nas pontas) e baixa `omnivoice-base-Q8_0.gguf` + `omnivoice-tokenizer-F32.gguf` (~1,4 GB) para `%LOCALAPPDATA%\app.aedo.reader\omnivoice\`, onde o app procura por padrão.

Medido num Ryzen 5 5600G (frase de 7,6 s):

| Passos | CPU | GPU integrada (Vulkan) |
|---|---|---|
| 32 | 60 s | 24,5 s |
| 16 | 31 s | 12,5 s |
| 8 | 17 s | 6,5 s |

Padrões do app: GPU integrada, 16 passos ao ouvir e 32 ao gerar o livro em segundo plano. 8 passos acompanha a leitura, mas a qualidade cai muito, então não é oferecido.

O patch também desliga o fade de 100 ms + 100 ms de silêncio que o omnivoice.cpp aplica nas pontas de cada pedido (fica só uma rampa de 10 ms contra estalos), e dá 5% + 6 quadros de folga na estimativa de duração, que às vezes saía curta e cortava a última sílaba (`OV_DURATION_SCALE` / `OV_DURATION_PAD` ajustam).

Vozes: quatro narradores vêm junto (`voices/`, embutidos no executável e registrados como vozes clonadas a cada início do motor). Foram gerados por voice design do OmniVoice e servem de referência; não há mais o modo automático, que trocava de voz a cada trecho. Ao abrir um livro, o Aedo já enfileira a geração da página atual até dois capítulos à frente.

Frases curtas são agrupadas em trechos de ~140–320 caracteres (`src/chunk.ts`); títulos ficam sozinhos. O destaque avança frase a frase dentro do trecho, estimado pelo tamanho do texto.

Licença dos pesos: o modelo OmniVoice é CC-BY-NC (uso não comercial).

## Voz clonada

Configurações → Voz → Adicionar voz clonada: um WAV de 3–10 s de alguém falando português, sem música, e a transcrição exata. Sem voz clonada, o modelo escolhe uma voz (ou use "Estilo", ex.: `female, low pitch`), mas a clonagem é o modo mais estável e é o que dá o sotaque brasileiro.

## Desenvolvimento

```powershell
npm install
npm run tauri dev      # app completo
npm run dev            # só a interface no navegador, com backend simulado (tests/browser/tauri-mock.js)
npm test               # testes do normalizador
```

Se o caminho da pasta do projeto for muito longo, o linker do Windows falha (LNK1104). Use uma pasta curta ou `$env:CARGO_TARGET_DIR = "C:\t\aedo"`.

## Próximos passos

- Converter o cache para Opus (WAV 24 kHz ≈ 170 MB/hora; Opus ≈ 10 MB/hora).
- Medir a velocidade real na CPU e ajustar o tamanho dos trechos enviados ao modelo.
- PDF (o foliate-js suporta via pdf.js; falta testar o layout fixo).
- Marcadores, anotações e biblioteca com capas.

## Empacotar

```powershell
powershell -ExecutionPolicy Bypass -File scripts\build-engine.ps1 -Bundle -Vulkan
npx tauri build
```

O primeiro comando gera dois motores portáteis em `src-tauri\engine\` (Vulkan e só CPU, sem instruções específicas deste processador e sem depender do runtime do Visual C++). O segundo gera o instalador em `src-tauri\target\release\bundle\nsis\`. O instalador não leva os modelos (~1,4 GB): na primeira vez que o Aedo abre, ele os baixa do Hugging Face e avisa o progresso. Se o motor Vulkan não iniciar, o app usa o de CPU.