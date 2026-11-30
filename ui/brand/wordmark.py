"""Gera ui/brand/powerhouse-lab.svg: raio + POWERHOUSE LAB em contorno vetorial (nunca texto digitado,
como no guia da mini). Fonte: Inter ExtraBold (800), a fonte de texto proposta no guia da mini.

Uso: python3 ui/brand/wordmark.py <inter-latin-800-normal.woff2>
(o arquivo vem de `npm pack @fontsource/inter`, pasta files/). Requer fonttools e brotli.
"""
import sys
from pathlib import Path
from fontTools.ttLib import TTFont
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen

TEXT = "POWERHOUSE LAB"
CAP = 100.0          # altura das maiúsculas no desenho
TRACK = 0.06         # espaçamento entre letras, em fração da altura das maiúsculas
GAP = 34.0           # respiro entre o raio e a palavra
# Raio geométrico de cantos vivos, com o mesmo peso das letras e um pouco mais alto que elas (de -14 a 114).
BOLT = "M38 -14 H84 L64 32 H94 L24 114 L40 62 H6 Z"
BOLT_LEFT, BOLT_RIGHT = 6.0, 94.0

font = TTFont(sys.argv[1])
cap_units = font["OS/2"].sCapHeight
s = CAP / cap_units
cmap, glyphs, hmtx = font.getBestCmap(), font.getGlyphSet(), font["hmtx"]
x = BOLT_RIGHT + GAP
paths = []
for i, ch in enumerate(TEXT):
    name = cmap[ord(ch)]
    if ch != " ":
        pen = SVGPathPen(glyphs)
        glyphs[name].draw(TransformPen(pen, (s, 0, 0, -s, x, CAP)))
        paths.append(pen.getCommands())
    x += hmtx[name][0] * s + (TRACK * CAP if i < len(TEXT) - 1 else 0)
width = x
svg = (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{BOLT_LEFT} -14 {width - BOLT_LEFT:.1f} 128" role="img" aria-label="Powerhouse Lab">'
       f'<path fill="currentColor" d="{BOLT}"/><path fill="currentColor" d="{" ".join(paths)}"/></svg>')
out = Path(__file__).with_name("powerhouse-lab.svg")
out.write_text(svg)
print(out, f"{len(svg)/1024:.1f} KB", f"proporção {(width-BOLT_LEFT)/128:.2f}:1")
