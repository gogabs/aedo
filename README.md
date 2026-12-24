# Aedo

Leitor de livros acessível, feito em Tauri 2, pensado para leitores de tela.

- **Renderização:** [foliate-js](https://github.com/johnfactotum/foliate-js): o HTML do livro aparece como foi feito. EPUB, MOBI/AZW3, FB2, CBZ.
- **Navegação por parágrafo**, marcadores e sons de interface.

## Interface e teclado

- **Barra de ferramentas** (topo): voltar à biblioteca, adicionar marcador, configurações.
- **Navegação** (rodapé): barra lateral, capítulo anterior/próximo, página anterior/próxima, posição no livro.
- **Barra lateral** com abas: Sumário, Sobre (metadados) e Marcadores.
- **Livro** (`<main>`): só o conteúdo.

Teclas no livro: `↑`/`↓` parágrafo anterior/próximo (passa de capítulo) · `←`/`→` páginas ou capítulos, conforme Configurações → Leitura → Setas Esquerda e Direita · `Page Up`/`Page Down` páginas · `M` marcador no parágrafo com foco.

## Leitores de tela

- Os parágrafos do capítulo são focáveis (`tabindex="-1"`). Assim, ao passar do modo de navegação para o modo de foco (NVDA+espaço), o foco vai para o parágrafo onde o cursor virtual estava, e não para o documento.
- O parágrafo com foco ganha `role="cell"` enquanto está focado (`src/book-nav.ts`). O NVDA lê o texto de uma célula focada sem dizer o papel; com o papel normal, ele diria "… parágrafo". Títulos, itens de lista, citações e imagens mantêm o papel deles.
- Ao virar a página ou mudar de capítulo com o foco no livro, o foco vai para o primeiro parágrafo da nova página.

Marcadores são elementos focáveis (`<span role="note" aria-label="Marcador">`) inseridos no HTML do livro. Escolher um na barra lateral leva o foco até ele; `↓` entra no parágrafo marcado. Esses elementos têm `data-aedo`, que o código de CFI do foliate (`epubcfi.js`, alterado) ignora, então a posição salva e os marcadores não se deslocam.

## Sons

Sons de interface (`src/sounds.ts`): a maioria é sintetizada na hora (Web Audio); virar página e mudar de capítulo usam `src/sounds/page.ogg` e `chapter-start.ogg`. Em Configurações → Sons: liga/desliga geral e um volume para cada grupo (página, capítulos, sinais); mexer num volume toca uma amostra do grupo.

## Desenvolvimento

```powershell
npm install
npm run tauri dev      # app completo
npm run dev            # só a interface no navegador, com backend simulado (tests/browser/tauri-mock.js)
```

Se o caminho da pasta do projeto for muito longo, o linker do Windows falha (LNK1104). Use uma pasta curta ou `$env:CARGO_TARGET_DIR = "C:\t\aedo"`.

## Empacotar

```powershell
npx tauri build
powershell -ExecutionPolicy Bypass -File scripts\package-portable.ps1
```

O primeiro comando gera o instalador em `src-tauri\target\release\bundle\nsis\`; o segundo, o zip portátil em `instalador\`. A cada push na `main`, o GitHub Actions faz os dois e publica na release "Aedo (última versão)".

Versões anteriores liam em voz alta com o OmniVoice. Ao abrir, o Aedo apaga o que esse motor deixou: modelos (~1,3 GB), vozes, áudio gerado e a configuração.
