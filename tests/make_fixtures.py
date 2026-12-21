"""Builds a small Portuguese test EPUB and a short WAV for browser tests."""
import math, struct, sys, wave, zipfile
from pathlib import Path

out = Path(sys.argv[1])
(out / 'fixtures').mkdir(parents=True, exist_ok=True)
(out / 'browser').mkdir(parents=True, exist_ok=True)

chapters = [
    ('Capítulo I', [
        'Era uma vez, no século XIX, uma pequena cidade à beira do rio. O Sr. Almeida abria a padaria às 6h30 todos os dias.',
        '— Bom dia, Dra. Helena! — disse ele, sorrindo. Ela respondeu com um aceno e seguiu pela Av. Central.',
        'Naquele ano de 1887, o pão custava R$ 0,50, uma fortuna para muitos. Cerca de 45% das famílias comiam apenas uma vez ao dia.',
        'Ninguém sabia, mas tudo estava prestes a mudar…',
    ]),
    ('Capítulo II', [
        'D. Pedro II visitou a cidade em 25/12/1888. Foi o 1º monarca a pisar ali.',
        'As crianças correram 3 km para vê-lo passar. Algumas esperaram 2 horas sob o sol.',
        'Quando a carruagem chegou, o silêncio tomou conta da praça. E então, de repente, todos aplaudiram.',
    ]),
    ('Capítulo III', [
        'Ela disse que era <s>amor</s> só amizade. Era <strong>muito</strong> importante, e <em>todos</em> sabiam.',
        'Ele leu a <span class="tachado">carta inteira</span> e guardou o <mark>recado</mark>.',
        '<blockquote><p>A vida é breve.</p></blockquote>',
        '<ul><li>Pão</li><li>Leite</li></ul>',
        '<table><tr><th>Ano</th><th>Preço</th></tr><tr><td>1887</td><td>R$ 0,50</td></tr></table>',
        '<img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" alt="Mapa da cidade"/>',
        'Fim do capítulo, entre 10-12 de maio, com 3x mais gente.',
    ]),
]

def xhtml(title, paras):
    body = ''.join(p if p.startswith('<') else f'<p>{p}</p>' for p in paras)
    return f'''<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="pt-BR" xml:lang="pt-BR">
<head><title>{title}</title><link rel="stylesheet" type="text/css" href="estilo.css"/></head>
<body><h1>{title}</h1>{body}<p>Uma nota<a epub:type="noteref" href="#n1"><sup>1</sup></a> no fim.</p>
<aside epub:type="footnote" id="n1"><p>Texto da nota que não deve ser lido.</p></aside></body></html>'''

with zipfile.ZipFile(out / 'fixtures' / 'teste.epub', 'w') as z:
    z.writestr(zipfile.ZipInfo('mimetype'), 'application/epub+zip', compress_type=zipfile.ZIP_STORED)
    z.writestr('META-INF/container.xml', '''<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
<rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>''')
    items = ''.join(f'<item id="c{i}" href="c{i}.xhtml" media-type="application/xhtml+xml"/>' for i in range(len(chapters)))
    spine = ''.join(f'<itemref idref="c{i}"/>' for i in range(len(chapters)))
    z.writestr('OEBPS/content.opf', f'''<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:identifier id="id">aedo-teste</dc:identifier><dc:title>A Cidade do Rio</dc:title>
<dc:creator>Autor de Teste</dc:creator><dc:language>pt-BR</dc:language>
<meta property="dcterms:modified">2026-01-01T00:00:00Z</meta></metadata>
<manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="css" href="estilo.css" media-type="text/css"/>{items}</manifest>
<spine>{spine}</spine></package>''')
    nav = ''.join(f'<li><a href="c{i}.xhtml">{t}</a></li>' for i, (t, _) in enumerate(chapters))
    z.writestr('OEBPS/nav.xhtml', f'''<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Sumário</title></head>
<body><nav epub:type="toc"><ol>{nav}</ol></nav></body></html>''')
    z.writestr('OEBPS/estilo.css', '.tachado { text-decoration: line-through; }')
    for i, (t, ps) in enumerate(chapters):
        z.writestr(f'OEBPS/c{i}.xhtml', xhtml(t, ps))

sr = 24000
with wave.open(str(out / 'browser' / 'beep.wav'), 'wb') as w:
    w.setnchannels(1); w.setsampwidth(2); w.setframerate(sr)
    n = int(sr * 0.35)
    w.writeframes(b''.join(struct.pack('<h', int(6000 * math.sin(2 * math.pi * 440 * i / sr) * (1 - i / n))) for i in range(n)))
print('ok')
