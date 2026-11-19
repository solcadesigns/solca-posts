#!/usr/bin/env python3
"""
scripts/sprint_s2611_visuals.py · Solca · 17 nov 2026

Visuales del sprint LinkedIn 23 nov 2026 – 15 ene 2027 (prefijo de campaña s2611).

Fuente de verdad del texto:
  estrategia-linkedin/sprint-dic-2026/piezas/LEER-sprint-23nov-15ene-v2.md
Las láminas de los carruseles se escriben aquí con estructura (título, párrafos,
viñetas...) y el script COMPRUEBA, antes de renderizar, que el texto de cada lámina
coincide palabra por palabra con el v2. Si el v2 cambia y esto no, el script falla.

Produce:
  - Posts con imagen: PNG 1200x1200.
  - Carruseles: PNG por lámina + PDF 1080x1350.
  - Solca Insight: portada PNG 1280x720 (en _docs/covers/).
  - S1-C y S4-B: copia de las imágenes de Oscar (borradores/*.png).
  - S6-B: video MP4 vertical 1080x1920, sin voz ni música (pista de audio en silencio
    para compatibilidad).

Salida: _docs/linkedin-visuales/<slug>/ y _docs/covers/<slug>.png
Slug: s2611-<pieza>-<fecha>, p. ej. s2611-s2c-2026-12-03.

Uso:
  /usr/bin/python3 scripts/sprint_s2611_visuals.py              # todo
  /usr/bin/python3 scripts/sprint_s2611_visuals.py --solo s7b s7e
  # Regenerar con cifras (JSON con las claves; los porcentajes se calculan si faltan):
  /usr/bin/python3 scripts/sprint_s2611_visuals.py --solo s7b --cifras-s7b cifras-s7b.json
      claves: CO_TOTAL CO_INDUSTRIA MX_TOTAL MX_INDUSTRIA CL_TOTAL CL_INDUSTRIA
              AR_TOTAL AR_INDUSTRIA PE_TOTAL PE_INDUSTRIA ES_TOTAL ES_INDUSTRIA
              (opcional *_PCT, p. ej. "CO_PCT": "64%")
  /usr/bin/python3 scripts/sprint_s2611_visuals.py --solo s7e --cifras-s7e votos.json
      claves: LLAMADA TECNICA PANEL INGLES (votos de cada opción)
  /usr/bin/python3 scripts/sprint_s2611_visuals.py --solo s1b --cifras-s1b s1b.json
      claves: FECHA ("16 nov 2026") AR_TOTAL AR_INDUSTRIA MX_TOTAL MX_INDUSTRIA
"""
from __future__ import annotations

import argparse
import calendar
import json
import math
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent                                   # website/
SOLCA = ROOT.parent                                  # solca/
V2 = SOLCA / 'estrategia-linkedin' / 'sprint-dic-2026' / 'piezas' / 'LEER-sprint-23nov-15ene-v2.md'
BORR = SOLCA / 'estrategia-linkedin' / 'borradores'
OUT = ROOT / '_docs' / 'linkedin-visuales'
COVERS = ROOT / '_docs' / 'covers'

# ── Paleta Solca (TOOLS_REGISTRY §5.1, igual que generate-linkedin-carousel.py) ──
NAVY = (31, 58, 95)
NAVY_DARK = (24, 42, 68)
NAVY_DEEP = (18, 33, 56)
ORANGE = (231, 124, 60)
CREAM = (245, 240, 230)
CREAM_DIM = (200, 192, 176)
WHITE = (255, 255, 255)
LINE = (74, 92, 118)

FONT_DIR = Path('/System/Library/Fonts/Supplemental')
FONTS = {
    'b': [FONT_DIR / 'Arial Bold.ttf', Path('/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf')],
    'r': [FONT_DIR / 'Arial.ttf', Path('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf')],
    'i': [FONT_DIR / 'Arial Italic.ttf', Path('/usr/share/fonts/truetype/dejavu/DejaVuSans-Oblique.ttf')],
}
_FCACHE: dict = {}


def font(size: int, style: str = 'b') -> ImageFont.FreeTypeFont:
    size = max(10, int(round(size)))
    key = (size, style)
    if key not in _FCACHE:
        for p in FONTS[style]:
            if p.exists():
                _FCACHE[key] = ImageFont.truetype(str(p), size)
                break
        else:
            raise FileNotFoundError(f'Sin fuente para estilo {style}')
    return _FCACHE[key]


# Registro de todo el texto dibujado: se revisa al final (sin "ATS", sin "gratis").
DRAWN: list[str] = []
NBSP = ' '
ON, OFF = '\x01', '\x02'          # tramo en naranja dentro de un texto


def plain(t: str) -> str:
    return t.replace(ON, '').replace(OFF, '').replace(NBSP, ' ')


def tw(d, text, f) -> int:
    b = d.textbbox((0, 0), text, font=f)
    return b[2] - b[0]


def text(d, xy, t, f, fill):
    DRAWN.append(plain(t))
    d.text(xy, t.replace(NBSP, ' '), font=f, fill=fill)


# ── Texto enriquecido con tramos naranjas y ajuste de línea ──────────────────

def tokens(t: str, base=CREAM, hi=ORANGE):
    """Parte en palabras con color. Los marcadores [ ... ] no se cortan."""
    t = re.sub(r'\[[^\]]*\]', lambda m: m.group(0).replace(' ', NBSP), t)
    out, color = [], base
    word, wcolor = '', base
    for ch in t:
        if ch == ON:
            if word:
                out.append((word, wcolor)); word = ''
            color = hi; continue
        if ch == OFF:
            if word:
                out.append((word, wcolor)); word = ''
            color = base; continue
        if ch == ' ':
            if word:
                out.append((word, wcolor)); word = ''
            out.append((' ', color)); continue
        if not word:
            wcolor = color
        elif wcolor != color:
            out.append((word, wcolor)); word = ''; wcolor = color
        word += ch
    if word:
        out.append((word, wcolor))
    # Fusiona en "palabras" separadas por espacios (una palabra puede tener tramos de color)
    words, cur = [], []
    for w, c in out:
        if w == ' ':
            if cur:
                words.append(cur); cur = []
        else:
            cur.append((w, c))
    if cur:
        words.append(cur)
    return words


def rich_wrap(d, t, f, max_w, base=CREAM, hi=ORANGE):
    sp = tw(d, ' ', f)
    lines, cur, cw = [], [], 0
    for word in tokens(t, base, hi):
        ww = sum(tw(d, s.replace(NBSP, ' '), f) for s, _ in word)
        add = ww if not cur else sp + ww
        if cur and cw + add > max_w:
            lines.append(cur); cur, cw = [word], ww
        else:
            cur.append(word); cw += add
    if cur:
        lines.append(cur)
    return lines


def line_w(d, line, f):
    sp = tw(d, ' ', f)
    return sum(sum(tw(d, s.replace(NBSP, ' '), f) for s, _ in w) for w in line) + sp * (len(line) - 1)


def draw_line(d, x, y, line, f):
    sp = tw(d, ' ', f)
    cx = x
    for i, word in enumerate(line):
        if i:
            cx += sp
        for s, c in word:
            s2 = s.replace(NBSP, ' ')
            d.text((cx, y), s2, font=f, fill=c)
            cx += tw(d, s2, f)


def rich_block(d, x, y, t, f, max_w, base=CREAM, lh=1.32, align='left', draw=True, hi=ORANGE):
    """Dibuja (o mide) un párrafo enriquecido. Devuelve la altura usada."""
    lines = rich_wrap(d, t, f, max_w, base, hi)
    step = int(f.size * lh)
    if draw:
        DRAWN.append(plain(t))
        for i, ln in enumerate(lines):
            lx = x
            if align == 'center':
                lx = x + (max_w - line_w(d, ln, f)) // 2
            draw_line(d, lx, y + i * step, ln, f)
    return len(lines) * step


def fit_block(d, t, max_w, max_h, start, minimum, style='b', lh=1.2):
    s = start
    while s > minimum:
        f = font(s, style)
        if rich_block(d, 0, 0, t, f, max_w, lh=lh, draw=False) <= max_h:
            return f
        s -= 2
    return font(minimum, style)


# ── Piezas comunes ───────────────────────────────────────────────────────────

def header(d, W, kicker, right='', y=64, size=24, margin=80):
    d.rectangle([margin, y + 4, margin + 18, y + 22], fill=ORANGE)
    text(d, (margin + 32, y), kicker, font(size), CREAM)
    if right:
        f = font(size - 4)
        text(d, (W - margin - tw(d, right, f), y + 2), right, f, CREAM_DIM)


def footer(d, W, H, left='', margin=80, size=20):
    d.line([(margin, H - 92), (W - margin, H - 92)], fill=ORANGE, width=1)
    fr = font(22)
    t = 'solcaciencia.com'
    rx = W - margin - tw(d, t, fr)
    text(d, (rx, H - 72), t, fr, ORANGE)
    if left:
        f = fit_block(d, left, rx - margin - 30, 56, size, 15, 'r', lh=1.25)
        rich_block(d, margin, H - 76, left, f, rx - margin - 30, base=CREAM_DIM, lh=1.25)
    d.rectangle([0, H - 12, W, H], fill=ORANGE)


def garland(d, W, y=30, margin=80):
    """Acento festivo discreto: hilera de puntos."""
    x, i = margin, 0
    while x < W - margin:
        r = 5 if i % 3 == 0 else 3
        c = ORANGE if i % 3 == 0 else CREAM_DIM
        d.ellipse([x - r, y - r, x + r, y + r], fill=c)
        x += 26; i += 1


def save(img, path: Path):
    path.parent.mkdir(parents=True, exist_ok=True)
    img.save(path, 'PNG', optimize=True)
    print('  ', path.relative_to(ROOT))
    return path


def canvas(W, H):
    img = Image.new('RGB', (W, H), NAVY)
    return img, ImageDraw.Draw(img)


def title_two(d, W, l1, l2, y=130, margin=80, start=64, max_h=170):
    """Título en dos tonos (blanco + naranja) con ajuste automático."""
    t = f'{l1} {ON}{l2}{OFF}' if l2 else l1
    f = fit_block(d, t, W - 2 * margin, max_h, start, 34)
    return y + rich_block(d, margin, y, t, f, W - 2 * margin, base=WHITE, lh=1.15)


# ── Iconos simples (línea) ───────────────────────────────────────────────────

def ic_folder(d, x, y, s, c=ORANGE):
    w = max(3, s // 22)
    d.rectangle([x, y + s * .2, x + s * .4, y + s * .3], outline=c, width=w)
    d.rounded_rectangle([x, y + s * .28, x + s, y + s * .85], radius=6, outline=c, width=w)
    d.line([(x + s * .2, y + s * .52), (x + s * .8, y + s * .52)], fill=c, width=w)
    d.line([(x + s * .2, y + s * .66), (x + s * .65, y + s * .66)], fill=c, width=w)


def ic_pin(d, x, y, s, c=ORANGE):
    w = max(3, s // 22)
    d.ellipse([x + s * .2, y + s * .05, x + s * .8, y + s * .65], outline=c, width=w)
    d.line([(x + s * .25, y + s * .48), (x + s * .5, y + s * .95)], fill=c, width=w)
    d.line([(x + s * .75, y + s * .48), (x + s * .5, y + s * .95)], fill=c, width=w)
    d.line([(x + s * .38, y + s * .35), (x + s * .47, y + s * .45), (x + s * .64, y + s * .24)], fill=c, width=w)


def ic_screen(d, x, y, s, c=ORANGE):
    w = max(3, s // 22)
    d.rounded_rectangle([x, y + s * .1, x + s, y + s * .7], radius=6, outline=c, width=w)
    d.line([(x + s * .5, y + s * .7), (x + s * .5, y + s * .85)], fill=c, width=w)
    d.line([(x + s * .3, y + s * .88), (x + s * .7, y + s * .88)], fill=c, width=w)
    for i, ww in enumerate([.6, .45, .7]):
        d.line([(x + s * .15, y + s * (.25 + i * .13)), (x + s * (.15 + ww * .7), y + s * (.25 + i * .13))], fill=c, width=w)


def ic_alert(d, x, y, s, c=ORANGE):
    w = max(3, s // 22)
    d.polygon([(x + s * .5, y + s * .05), (x + s * .98, y + s * .9), (x + s * .02, y + s * .9)], outline=c, width=w)
    d.line([(x + s * .5, y + s * .35), (x + s * .5, y + s * .62)], fill=c, width=w + 1)
    d.ellipse([x + s * .46, y + s * .72, x + s * .54, y + s * .8], fill=c)


def ic_doc(d, x, y, s, c=ORANGE):
    w = max(3, s // 22)
    d.rounded_rectangle([x + s * .15, y, x + s * .85, y + s], radius=8, outline=c, width=w)
    for i in range(5):
        ww = .5 if i % 2 else .38
        d.line([(x + s * .27, y + s * (.18 + i * .15)), (x + s * (.27 + ww), y + s * (.18 + i * .15))], fill=c, width=w)


def ic_check(d, x, y, s, c=ORANGE):
    w = max(3, s // 8)
    d.line([(x, y + s * .55), (x + s * .38, y + s * .9), (x + s, y + s * .1)], fill=c, width=w, joint='curve')


# ════════════════════════════════════════════════════════════════════════════
# 1) Imágenes 1200x1200
# ════════════════════════════════════════════════════════════════════════════
S = 1200
M = 80


def cards_grid(d, items, x0, y0, w, h, cols, gap=26, title_size=34, body_size=29, icons=None):
    rows = math.ceil(len(items) / cols)
    cw = (w - (cols - 1) * gap) // cols
    ch = (h - (rows - 1) * gap) // rows
    for i, (title, body) in enumerate(items):
        r, c = divmod(i, cols)
        x, y = x0 + c * (cw + gap), y0 + r * (ch + gap)
        d.rounded_rectangle([x, y, x + cw, y + ch], radius=18, fill=NAVY_DARK)
        d.rectangle([x, y, x + cw, y + 8], fill=ORANGE)
        ty = y + 34
        if icons:
            icons[i](d, x + 30, ty, 64)
            ty += 90
        ft = fit_block(d, title, cw - 60, 90, title_size, 22)
        ty += rich_block(d, x + 30, ty, title, ft, cw - 60, base=WHITE, lh=1.15) + 14
        fb = fit_block(d, body, cw - 60, y + ch - ty - 26, body_size, 16, 'r', lh=1.3)
        rich_block(d, x + 30, ty, body, fb, cw - 60, base=CREAM, lh=1.3)


S1B_DEFAULT = {'FECHA': '16 nov 2026', 'AR_TOTAL': 492, 'AR_INDUSTRIA': 447, 'MX_TOTAL': 417, 'MX_INDUSTRIA': 289}


def img_s1b(path, p=None):
    p = {**S1B_DEFAULT, **(p or {})}
    img, d = canvas(S, S)
    header(d, S, 'ESTUDIOS CLÍNICOS EN RECLUTAMIENTO')
    y = title_two(d, S, 'Estudios clínicos reclutando,', f'al {p["FECHA"]}')
    y += 20
    rich_block(d, M, y, 'Estudios intervencionales con al menos un sitio en el país.', font(28, 'r'), S - 2 * M, base=CREAM_DIM)
    rows = [('Argentina', p['AR_TOTAL'], p['AR_INDUSTRIA']), ('México', p['MX_TOTAL'], p['MX_INDUSTRIA'])]
    mx = max(r[1] for r in rows)
    bw, by = S - 2 * M, 420
    for name, tot, ind in rows:
        pct = round(100 * ind / tot)
        text(d, (M, by), name, font(40), WHITE)
        tt = f'{tot:,} reclutando'
        text(d, (S - M - tw(d, tt, font(34)), by + 4), tt, font(34), CREAM)
        ty = by + 64
        full = int(bw * tot / mx)
        d.rounded_rectangle([M, ty, M + full, ty + 90], radius=12, fill=LINE)
        d.rounded_rectangle([M, ty, M + int(full * ind / tot), ty + 90], radius=12, fill=ORANGE)
        lbl = f'{ind:,} de industria ({pct}%)'
        text(d, (M + 24, ty + 26), lbl, font(32), NAVY_DEEP)
        by += 240
    # leyenda
    ly = by - 10
    d.rectangle([M, ly + 6, M + 26, ly + 32], fill=ORANGE)
    text(d, (M + 40, ly + 4), 'Patrocinio de la industria', font(24, 'r'), CREAM)
    d.rectangle([M + 420, ly + 6, M + 446, ly + 32], fill=LINE)
    text(d, (M + 460, ly + 4), 'Otros patrocinadores', font(24, 'r'), CREAM)
    footer(d, S, S, 'Fuente: ClinicalTrials.gov, API v2. Un estudio multinacional cuenta en cada país donde tiene sitio.')
    return save(img, path)


def img_s2e(path):
    img, d = canvas(S, S)
    header(d, S, 'CLINICAL TRIAL COORDINATOR I · CRO')
    y = title_two(d, S, 'Qué harías en el puesto:', 'cuatro bloques de tareas')
    items = [
        ('Expedientes', 'Revisar el eTMF y el archivo del investigador, y documentar hallazgos.'),
        ('Activación de sitios', 'Obtener documentos de los sitios y apoyar los envíos regulatorios y a comités de ética.'),
        ('Sistemas', 'Mantener al día los sistemas del estudio y los registros de proveedores.'),
        ('Riesgos', 'Comunicar riesgos al equipo del proyecto.'),
    ]
    cards_grid(d, items, M, y + 50, S - 2 * M, S - 160 - (y + 50), 2, icons=[ic_folder, ic_pin, ic_screen, ic_alert])
    footer(d, S, S, 'Basado en una vacante pública de Clinical Trial Coordinator I, México, oct 2026.')
    return save(img, path)


def img_s3c(path):
    img, d = canvas(S, S)
    header(d, S, 'DESARROLLO PROFESIONAL EN EL DOCTORADO')
    t = (f'En 10 instituciones de EE. UU., participar en actividades de desarrollo profesional '
         f'{ON}no se asoció con tardar más en titularse ni con publicar menos.{OFF}')
    f = fit_block(d, t, S - 2 * M, 420, 62, 36)
    y = 150 + rich_block(d, M, 150, t, f, S - 2 * M, base=WHITE, lh=1.18)
    cards = [('Tiempo de titulación', 'Sin diferencias entre quienes participaron y quienes no (datos de 1,742 personas).'),
             ('Publicaciones', 'Sin diferencias en publicaciones totales ni como primer autor (1,698 personas).')]
    cards_grid(d, cards, M, max(y + 60, 640), S - 2 * M, 300, 2)
    footer(d, S, S, 'Fuente: Brandt y colaboradores, PLoS Biology (2021). Programa BEST de los NIH, EE. UU.')
    return save(img, path)


def img_s3e(path):
    img, d = canvas(S, S)
    header(d, S, 'BUENAS PRÁCTICAS CLÍNICAS · ICH E6(R3)')
    title_two(d, S, 'E6(R3) en', 'tres fechas')
    pts = [('6 ene 2025', 'ICH adopta E6(R3).'),
           ('23 jul 2025', 'Vigente en la Unión Europea: principios y Anexo 1.'),
           ('1 dic 2025', 'Argentina: Disposición ANMAT 7516/25, estudios de farmacología clínica con fines registrales.')]
    lx, y0, step = M + 30, 330, 165
    d.line([(lx, y0 + 20), (lx, y0 + step * 2 + 20)], fill=ORANGE, width=4)
    for i, (date, desc) in enumerate(pts):
        y = y0 + i * step
        d.ellipse([lx - 18, y + 2, lx + 18, y + 38], fill=ORANGE)
        text(d, (lx + 50, y - 2), date, font(40), ORANGE)
        rich_block(d, lx + 50, y + 52, desc, font(29, 'r'), S - M - lx - 50, base=CREAM)
    by = 840
    d.rounded_rectangle([M, by, S - M, by + 170], radius=18, outline=ORANGE, width=3)
    text(d, (M + 34, by + 26), 'IDEA CENTRAL', font(22), ORANGE)
    rich_block(d, M + 34, by + 66, 'Un enfoque basado en riesgo y proporcionado.', font(40), S - 2 * M - 68, base=WHITE)
    footer(d, S, S, 'Fuentes: ICH, EMA, ANMAT.')
    return save(img, path)


def img_s5c(path):
    img, d = canvas(S, S)
    garland(d, S)
    header(d, S, 'TU CALENDARIO 2027')
    title_two(d, S, '10 días al año', 'para tu desarrollo profesional', start=60, max_h=150)
    meses = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto',
             'Septiembre', 'Octubre', 'Noviembre', 'Diciembre']
    marked = {1, 2, 3, 4, 5, 6, 9, 10, 11, 12}   # 10 meses con un día marcado (ejemplo)
    gx, gy, gap = M, 330, 18
    cw = (S - 2 * M - 3 * gap) // 4
    chh = 185
    n = 0
    for i in range(12):
        r, c = divmod(i, 4)
        x, y = gx + c * (cw + gap), gy + r * (chh + gap)
        d.rounded_rectangle([x, y, x + cw, y + chh], radius=12, fill=NAVY_DARK)
        text(d, (x + 16, y + 12), meses[i], font(22), CREAM)
        weeks = calendar.monthcalendar(2027, i + 1)
        cell = (cw - 32) // 7
        target = None
        if (i + 1) in marked:
            # segundo viernes del mes, solo como ejemplo visual
            fr = [w[4] for w in weeks if w[4]]
            target = fr[1]
        for wi, wk in enumerate(weeks):
            for di, day in enumerate(wk):
                if not day:
                    continue
                cx = x + 16 + di * cell
                cy = y + 50 + wi * 21
                if day == target:
                    d.rectangle([cx, cy, cx + cell - 5, cy + 16], fill=ORANGE); n += 1
                else:
                    d.rectangle([cx, cy, cx + cell - 5, cy + 16], fill=LINE)
    assert n == 10
    rich_block(d, M, 960, 'Repartidos como te funcione. Diez casillas marcadas como ejemplo.', font(26, 'r'), S - 2 * M, base=CREAM_DIM)
    footer(d, S, S, 'Concordat to Support the Career Development of Researchers, Reino Unido, 2019.')
    return save(img, path)


def numbered_rows(d, rows, y0, h, gap=24):
    rh = (h - (len(rows) - 1) * gap) // len(rows)
    for i, (num, title, body) in enumerate(rows):
        y = y0 + i * (rh + gap)
        d.rounded_rectangle([M, y, S - M, y + rh], radius=18, fill=NAVY_DARK)
        d.rectangle([M, y, M + 8, y + rh], fill=ORANGE)
        text(d, (M + 40, y + (rh - 90) // 2), num, font(84), ORANGE)
        tx = M + 160
        ft = fit_block(d, title, S - M - tx - 30, 90, 40, 26)
        th = rich_block(d, 0, 0, title, ft, S - M - tx - 30, lh=1.15, draw=False)
        fb = font(27, 'r')
        bh = rich_block(d, 0, 0, body, fb, S - M - tx - 30, lh=1.3, draw=False)
        ty = y + (rh - th - 12 - bh) // 2
        ty += rich_block(d, tx, ty, title, ft, S - M - tx - 30, base=WHITE, lh=1.15) + 12
        rich_block(d, tx, ty, body, fb, S - M - tx - 30, base=CREAM, lh=1.3)


def img_s5e(path):
    img, d = canvas(S, S)
    garland(d, S)
    header(d, S, 'ENTREVISTA EN FARMA O EN UNA CRO')
    y = title_two(d, S, 'Una entrevista de enero,', 'preparada en vacaciones', start=62)
    numbered_rows(d, [
        ('1', 'Tu CV junto a la vacante', 'Qué requisitos cubres y cuáles no se reflejan en tu CV.'),
        ('2', 'La empresa y el rol', 'Qué hace el puesto, qué estudios o productos maneja la empresa y en qué países opera.'),
        ('3', 'La llamada inicial, en voz alta', 'Por qué te interesa el rol, tus expectativas y tu disponibilidad. Sin memorizar un guion.'),
    ], y + 50, S - 140 - (y + 50))
    footer(d, S, S, 'Tres tareas concretas y tiempo para descansar.')
    return save(img, path)


def img_s6e(path):
    img, d = canvas(S, S)
    header(d, S, 'PREPARA TU ENTREVISTA DE ENERO')
    y = title_two(d, S, 'Tu CV es el guion', 'de tu entrevista')
    by = y + 50 + max(0, (S - 140 - (y + 50) - 710) // 2)
    d.rounded_rectangle([M, by, S - M, by + 190], radius=18, fill=CREAM)
    text(d, (M + 34, by + 22), 'UNA LÍNEA DE TU CV · EJEMPLO HIPOTÉTICO', font(20), ORANGE)
    rich_block(d, M + 34, by + 62, '«Coordiné la logística de muestras de un estudio multicéntrico».',
               font(36), S - 2 * M - 68, base=NAVY_DEEP, lh=1.2)
    ay = by + 190
    for x in (S // 2 - 330, S // 2, S // 2 + 330):
        d.line([(x, ay + 10), (x, ay + 50)], fill=ORANGE, width=4)
        d.polygon([(x - 12, ay + 46), (x + 12, ay + 46), (x, ay + 62)], fill=ORANGE)
    items = [('a) Pregunta probable', 'Plazos, comunicación con otros centros, manejo de desviaciones.'),
             ('b) Tu ejemplo (3-4 frases)', 'Situación, qué hiciste y resultado.'),
             ('c) Conexión con el rol', 'Cómo responde a lo que pide el puesto.')]
    cards_grid(d, items, M, ay + 80, S - 2 * M, min(440, S - 140 - (ay + 80)), 3, gap=22, title_size=34, body_size=30)
    footer(d, S, S, 'Si no puedes explicar una línea con un ejemplo, revísala.')
    return save(img, path)


S7E_OPTS = [('LLAMADA', 'Llamada inicial'), ('TECNICA', 'Entrevista técnica'),
            ('PANEL', 'Panel con el equipo'), ('INGLES', 'Entrevista en inglés')]


def img_s7e(path, votes=None):
    img, d = canvas(S, S)
    header(d, S, 'RESULTADOS DE LA ENCUESTA')
    y = title_two(d, S, '¿Qué ronda te cuesta', 'más preparar?')
    total = sum(votes.values()) if votes else None
    mxv = max(votes.values()) if votes else None
    by = y + 70
    bw = S - 2 * M
    for key, label in S7E_OPTS:
        text(d, (M, by), label, font(36), WHITE)
        ty = by + 56
        if votes:
            v = votes[key]
            pct = round(100 * v / total) if total else 0
            d.rounded_rectangle([M, ty, M + bw, ty + 70], radius=12, fill=NAVY_DARK)
            w = max(16, int((bw - 260) * v / mxv)) if mxv else 16
            d.rounded_rectangle([M, ty, M + w, ty + 70], radius=12, fill=ORANGE if v == mxv else LINE)
            lbl = f'{pct}% · {v} votos' if v != 1 else f'{pct}% · 1 voto'
            text(d, (M + w + 20, ty + 18), lbl, font(30), CREAM)
        else:
            d.rounded_rectangle([M, ty, M + bw, ty + 70], radius=12, outline=LINE, width=3)
            text(d, (M + 24, ty + 18), '[% · votos · al 4 ene]', font(30), ORANGE)
        by += 175
    n = f'{total}' if votes else '[N]'
    footer(d, S, S, f'Encuesta de LinkedIn, 17 dic 2026, {n} votos; no representativa.')
    return save(img, path)


def img_s8e(path):
    img, d = canvas(S, S)
    header(d, S, 'PRIMERA ENTREVISTA EN UNA CRO')
    y = title_two(d, S, 'Antes de la llamada,', '¿cuánto sabes de la empresa?', start=60)
    top, bot = y + 50, S - 140
    half = (S - 2 * M - 30) // 2
    # Izquierda
    d.rounded_rectangle([M, top, M + half, bot], radius=18, fill=NAVY_DARK)
    rich_block(d, M + 34, top + 34, 'Lo que la CRO sabe de ti:', font(32), half - 68, base=CREAM)
    ic_doc(d, M + half // 2 - 90, top + 190, 180)
    t = 'tu CV'
    text(d, (M + (half - tw(d, t, font(64))) // 2, top + 420), t, font(64), ORANGE)
    # Derecha
    x2 = M + half + 30
    d.rounded_rectangle([x2, top, S - M, bot], radius=18, fill=CREAM)
    rich_block(d, x2 + 34, top + 34, 'Lo que conviene que sepas de la CRO:', font(32), half - 68, base=NAVY_DEEP)
    yy = top + 170
    for it in ['Tamaño', 'Países', 'Tipo de estudios', 'El puesto']:
        ic_check(d, x2 + 36, yy + 6, 34)
        text(d, (x2 + 92, yy), it, font(38), NAVY_DEEP)
        yy += 92
    footer(d, S, S, 'Referencia: informes anuales y comunicados de resultados de la empresa.')
    return save(img, path)


def img_s8c(path):
    img, d = canvas(S, S)
    header(d, S, 'PRÁCTICAS DURANTE EL DOCTORADO')
    t = f'{ON}12 semanas{OFF} fuera de la academia'
    f = fit_block(d, t, S - 2 * M, 160, 76, 40)
    y = 140 + rich_block(d, M, 140, t, f, S - 2 * M, base=WHITE, lh=1.12)
    rich_block(d, M, y + 14, 'Programa PIPS, Cambridge Biosciences DTP (BBSRC).', font(28, 'r'), S - 2 * M, base=CREAM_DIM)
    sy = y + 90
    d.line([(M, sy), (S - M, sy)], fill=LINE, width=2)
    text(d, (M, sy + 36), 'Una versión pequeña desde LATAM', font(44), ORANGE)
    rows = ['Colaborar en un proyecto con un hospital o un centro de investigación clínica.',
            'Apoyar a un comité, por ejemplo de ética o de bioseguridad, si su reglamento lo permite.',
            'Hacer entrevistas informativas con dos o tres personas del rol que te interesa.']
    ry = sy + 120
    rh = (S - 150 - ry - 2 * 20) // 3
    for i, r in enumerate(rows):
        yy = ry + i * (rh + 20)
        d.rounded_rectangle([M, yy, S - M, yy + rh], radius=16, fill=NAVY_DARK)
        text(d, (M + 30, yy + (rh - 52) // 2), f'0{i + 1}', font(46), ORANGE)
        fb = fit_block(d, r, S - 2 * M - 150, rh - 30, 32, 20, 'r', lh=1.25)
        bh = rich_block(d, 0, 0, r, fb, S - 2 * M - 150, lh=1.25, draw=False)
        rich_block(d, M + 120, yy + (rh - bh) // 2, r, fb, S - 2 * M - 150, base=CREAM, lh=1.25)
    footer(d, S, S, 'Las posibilidades dependen del lugar.')
    return save(img, path)


# ════════════════════════════════════════════════════════════════════════════
# 2) Carruseles 1080x1350
# ════════════════════════════════════════════════════════════════════════════
CW, CH = 1080, 1350
CM = 80

BASE = {'title': 54, 'cover': 66, 'p': 36, 'small': 29, 'bullet': 35, 'item': 33, 'label': 26,
        'quote': 35, 'big': 70, 'link': 40, 'check': 40}


def _block(d, kind, t, y, s, draw):
    x, w = CM, CW - 2 * CM
    g = int(28 * s)
    if kind in ('title', 'cover'):
        f = font(BASE[kind] * s)
        return rich_block(d, x, y, t, f, w, base=WHITE, lh=1.18, draw=draw) + int(14 * s)
    if kind == 'p':
        return rich_block(d, x, y, t, font(BASE['p'] * s, 'r'), w, base=CREAM, lh=1.34, draw=draw)
    if kind == 'small':
        return rich_block(d, x, y, t, font(BASE['small'] * s, 'r'), w, base=CREAM_DIM, lh=1.32, draw=draw)
    if kind == 'label':
        f = font(BASE['label'] * s)
        if draw:
            text(d, (x, y), t, f, ORANGE)
        return int(f.size * 1.25)
    if kind == 'big':
        return rich_block(d, x, y, t, font(BASE['big'] * s), w, base=ORANGE, lh=1.12, draw=draw)
    if kind == 'bullet':
        f = font(BASE['bullet'] * s, 'r')
        ind = int(58 * s)
        if draw:
            DRAWN.append('→')
            d.text((x, y), '→', font=font(BASE['bullet'] * s), fill=ORANGE)
        return rich_block(d, x + ind, y, t, f, w - ind, base=CREAM, lh=1.32, draw=draw)
    if kind == 'item':
        f = font(BASE['item'] * s, 'r')
        h = rich_block(d, x + int(34 * s), y, t, f, w - int(34 * s), base=CREAM, lh=1.32, draw=draw, hi=ORANGE)
        if draw:
            d.rectangle([x, y + 4, x + int(8 * s), y + h - int(10 * s)], fill=ORANGE)
        return h
    if kind in ('quote', 'quote_dim'):
        pad = int(30 * s)
        f = font(BASE['quote'] * s, 'r')
        base = WHITE if kind == 'quote' else CREAM_DIM
        h = rich_block(d, 0, 0, t, f, w - 2 * pad - 10, lh=1.32, draw=False) + 2 * pad - int(f.size * .32)
        if draw:
            if kind == 'quote':
                d.rounded_rectangle([x, y, x + w, y + h], radius=16, fill=NAVY_DARK)
                d.rectangle([x, y, x + int(10 * s), y + h], fill=ORANGE)
            else:
                d.rounded_rectangle([x, y, x + w, y + h], radius=16, outline=LINE, width=3)
            rich_block(d, x + pad + 10, y + pad - 2, t, f, w - 2 * pad - 10, base=base, lh=1.32)
        return h
    if kind == 'link':
        f = font(BASE['link'] * s)
        bw_ = tw(d, t, f) + int(80 * s)
        h = int(f.size * 2.1)
        if draw:
            bx = x + (w - bw_) // 2
            d.rounded_rectangle([bx, y, bx + bw_, y + h], radius=h // 2, fill=ORANGE)
            text(d, (bx + int(40 * s), y + int(f.size * .5)), t, f, NAVY_DEEP)
        return h
    if kind == 'check':
        f = font(BASE['check'] * s)
        if draw:
            ic_check(d, x, y + int(8 * s), int(34 * s))
        return rich_block(d, x + int(62 * s), y, t, f, w - int(62 * s), base=WHITE, lh=1.2, draw=draw)
    raise ValueError(kind)


def _layout(d, blocks, s, y, draw):
    gap = int(28 * s)
    for i, (k, t) in enumerate(blocks):
        y += _block(d, k, t, y, s, draw)
        if i < len(blocks) - 1:
            nk = blocks[i + 1][0]
            y += int(12 * s) if (k == 'label' or nk == 'check' and k == 'check') else gap
    return y


def render_slide(blocks, source, kicker, page, path, center=False):
    img, d = canvas(CW, CH)
    header(d, CW, kicker, page, y=60, size=22)
    top, bottom = 170, CH - 130
    if source:
        fs = font(24, 'r')
        sh = rich_block(d, 0, 0, source, fs, CW - 2 * CM, lh=1.3, draw=False)
        bottom -= sh + 30
    s = 1.4
    while s > 0.55:
        h = _layout(d, blocks, s, 0, False)
        if h <= bottom - top:
            break
        s -= 0.03
    else:
        raise RuntimeError(f'No cabe la lámina {path.name}')
    # Centrado vertical (algo por encima del centro óptico) en todas las láminas.
    y = top + max(0, (bottom - top - h) // 2 - (0 if center else 40))
    _layout(d, blocks, s, y, True)
    if source:
        rich_block(d, CM, bottom + 20, source, font(24, 'r'), CW - 2 * CM, base=CREAM_DIM, lh=1.3)
    footer(d, CW, CH)
    save(img, path)
    return path


def slide_text(blocks, source):
    parts = [('→ ' + t if k == 'bullet' else t) for k, t in blocks] + ([source] if source else [])
    return ' '.join(plain(p) for p in parts)


def norm(t):
    return re.sub(r'\s+', ' ', t).strip()


def v2_laminas(heading_prefix):
    """Devuelve {n: texto} de las láminas de la pieza cuyo encabezado empieza con heading_prefix."""
    md = V2.read_text()
    sec = md.split(f'## {heading_prefix}', 1)[1].split('\n## ', 1)[0]
    blk = sec.split('Láminas:', 1)[1].split('```text', 1)[1].split('```', 1)[0]
    out = {}
    for m in re.finditer(r'Lámina (\d+): (.*?)(?=\nLámina \d+: |\Z)', blk, re.S):
        out[int(m.group(1))] = norm(m.group(2))
    return out


def build_carousel(slug, heading, kicker, slides, fixes=None):
    """slides: lista de dicts {blocks, source, center}. Comprueba contra el v2 y renderiza."""
    v2 = v2_laminas(heading)
    assert len(v2) == len(slides), f'{slug}: v2 tiene {len(v2)} láminas, script {len(slides)}'
    for i, sl in enumerate(slides, 1):
        exp = v2[i]
        for a, b in (fixes or {}).get(i, []):
            assert a in exp, f'{slug} lámina {i}: arreglo esperado no encontrado: {a!r}'
            exp = exp.replace(a, b)
        got = norm(slide_text(sl['blocks'], sl.get('source')))
        if norm(exp) != got:
            raise AssertionError(f'{slug} lámina {i} no coincide con v2:\nV2:  {norm(exp)}\nSCR: {got}')
    out = OUT / slug
    out.mkdir(parents=True, exist_ok=True)
    for old in out.glob('slide-*.png'):
        old.unlink()
    pngs = []
    n = len(slides)
    for i, sl in enumerate(slides, 1):
        pngs.append(render_slide(sl['blocks'], sl.get('source'), kicker, f'{i} / {n}',
                                 out / f'slide-{i:02d}.png', center=sl.get('center', False)))
    pdf = out / f'{slug}.pdf'
    ims = [Image.open(p).convert('RGB') for p in pngs]
    ims[0].save(pdf, 'PDF', save_all=True, append_images=ims[1:], resolution=72)
    print('  ', pdf.relative_to(ROOT))
    return pdf


def C(*blocks, source=None, center=False):
    return {'blocks': list(blocks), 'source': source, 'center': center}


VITAE = 'Fuente: Vitae, Researcher Development Framework (versión 2010)'


def car_s2c():
    slides = [
        C(('cover', f'De tu tesis a tu CV: {ON}cuatro categorías{OFF} para identificar habilidades y escribir qué hiciste, cómo y con qué resultado.'), center=True),
        C(('title', 'Empieza por las tareas, no por «solo tengo mi tesis».'),
          ('p', 'El posgrado no equivale a experiencia en la industria, pero permite desarrollar habilidades que puedes aplicar en otros equipos.'),
          ('small', 'Los ejemplos siguientes son ilustrativos: sustituye N y X por datos reales y conserva solo lo que puedas demostrar.')),
        C(('title', f'{ON}A ·{OFF} Conocimiento y capacidades intelectuales.'),
          ('quote', '«Analicé N muestras comparando resultados entre condiciones e identifiqué los patrones que sustentaron las conclusiones de la tesis».'),
          source=VITAE),
        C(('title', f'{ON}B ·{OFF} Efectividad personal.'),
          ('quote', '«Organicé N actividades de la tesis con un calendario de prioridades y completé los entregables en X meses».'),
          source=VITAE),
        C(('title', f'{ON}C ·{OFF} Gobernanza y organización de la investigación.'),
          ('quote', '«Coordiné el protocolo de mi tesis ante el comité de ética y mantuve registros trazables durante X meses».'),
          source=VITAE),
        C(('title', f'{ON}D ·{OFF} Compromiso, influencia e impacto.'),
          ('quote', '«Capacité a N estudiantes en procedimientos del laboratorio mediante sesiones prácticas y verifiqué que los ejecutaran de forma autónoma».'),
          source=VITAE),
        C(('title', 'Revisa tu tesis desde los cuatro dominios.'),
          ('p', 'Elige una tarea y descríbela con esta fórmula:'),
          ('big', 'verbo + qué + cómo + resultado.'),
          ('small', 'El enlace al revisor de CV está en el texto del post.'), center=True),
    ]
    return build_carousel('s2611-s2c-2026-12-03', 'S2-C', 'SOLCA CIENCIA · DE TU TESIS A TU CV', slides)


BA_PIE = 'Vacante pública, portal oficial de la empresa, consultada el 16 nov 2026.'


def car_s3b():
    slides = [
        C(('cover', f'Postular a todo lo que dice “CRA I” puede hacerte pasar por alto {ON}requisitos distintos.{OFF}'),
          ('p', 'Dos vacantes para comparar dónde postular y qué destacar.'),
          ('small', 'CRA: Clinical Research Associate (asociado de investigación clínica).'), center=True),
        C(('title', 'Antes de adaptar tu CV, separa dos listas.'),
          ('bullet', f'{ON}Mínimos:{OFF} lo que debes cumplir para estar calificado.'),
          ('bullet', f'{ON}Deseables:{OFF} lo que puedes demostrar para ser más competitivo.'),
          ('p', 'El mismo título no implica los mismos requisitos.')),
        C(('title', f'Buenos Aires · {ON}mínimos{OFF} (selección):'),
          ('bullet', 'Seis meses en un rol relacionado, como coordinación de estudios.'),
          ('bullet', 'Fluidez en inglés y en el idioma local de la oficina.'),
          ('bullet', 'Licencia de conducir vigente.'), source=BA_PIE),
        C(('title', f'Buenos Aires · {ON}deseables{OFF} (selección):'),
          ('bullet', 'Un año más en un campo relacionado, incluidos laboratorio, investigación y análisis de datos.'),
          ('bullet', 'Seis meses de monitoreo en sitio.'),
          ('bullet', 'Conocer ICH GCP y un sistema de gestión de ensayos (CTMS).'), source=BA_PIE),
        C(('title', f'Bogotá · {ON}requisitos{OFF} (selección):'),
          ('bullet', 'Al menos un año como CRA en monitoreo en sitio.'),
          ('bullet', 'Conocer ICH-GCP.'),
          ('bullet', 'Inglés excelente.'),
          ('bullet', 'Viajar cerca de 60% del tiempo.'), source=BA_PIE),
        C(('title', 'Antes de postular:'),
          ('bullet', 'Comprueba si cumples los mínimos de esa vacante.'),
          ('bullet', 'Identifica cuáles de los deseables puedes demostrar.'),
          ('bullet', 'Destácalos en tu CV con ejemplos de tu trabajo.'),
          ('small', 'La experiencia de laboratorio no sustituye la mínima requerida.')),
        C(('cover', f'El “I” {ON}no significa lo mismo{OFF} en ambas vacantes.'),
          ('p', 'Primero revisa si cumples los mínimos. Después, muestra qué más aportas.'),
          ('small', 'Revisa tu CV y compara requisitos de otras vacantes en los enlaces del post.'), center=True),
    ]
    fixes = {3: [('Pie: ', '')], 4: [('Pie: igual.', BA_PIE)], 5: [('Pie: igual.', BA_PIE)]}
    return build_carousel('s2611-s3b-2026-12-10', 'S3-B', 'SOLCA CIENCIA · CRA I', slides, fixes)


def _paso(n, name, inst, plantilla, ej_label, ejemplo, extra=None):
    b = [('title', f'{ON}Paso {n} ·{OFF} {name}'), ('p', inst),
         ('label', 'Plantilla:'), ('quote', plantilla), ('label', ej_label)]
    b.append(('quote_dim', ejemplo) if ejemplo.startswith('«') else ('p', ejemplo))
    if extra:
        b.append(('small', extra))
    return C(*b)


def car_s4c():
    slides = [
        C(('cover', f'{ON}Cinco pasos{OFF} para explorar carreras fuera de la academia.'),
          ('p', 'Prepara en una tarde el primer borrador de tu plan de desarrollo individual (IDP, individual development plan).'), center=True),
        C(('title', '¿Qué reúne un IDP?'),
          ('big', 'Habilidades, intereses, valores, opciones y metas.'),
          ('p', 'En 2003, FASEB (Federación de Sociedades Estadounidenses de Biología Experimental) propuso un marco de IDP para posdocs; myIDP lo amplió para doctorado y posdoc.'),
          source='Fuente: myIDP, AAAS/Science Careers'),
        _paso(1, 'Habilidades.', 'Anota qué haces bien y cómo puedes demostrarlo.',
              '«Sé hacer ___; lo demuestro con\u00a0___».', 'Ejemplo:',
              '«Sé analizar datos; lo demuestro con el análisis de mi tesis».'),
        _paso(2, 'Intereses y valores.', 'Identifica qué trabajo te da energía y qué condiciones te importan.',
              '«Me interesa ___ y valoro ___».', 'Ejemplo:',
              '«Me interesa interpretar evidencia y valoro tener claridad sobre mis responsabilidades».'),
        _paso(3, 'Tres trayectorias posibles.', 'Elige tres opciones para explorar, sin tener que decidir todavía.',
              '«Quiero conocer ___, ___ y ___».', 'Ejemplo:',
              '«Quiero conocer investigación clínica, farmacovigilancia y asuntos médicos».',
              'Son tres opciones entre muchas otras.'),
        _paso(4, 'Dos o tres metas.', 'Define acciones concretas para los próximos meses.',
              '«Antes de ___, haré ___».', 'Ejemplo:',
              '«Antes de marzo, tendré dos conversaciones con personas del rol y ajustaré mi CV».'),
        _paso(5, 'Fecha de revisión.', 'Agenda cuándo volverás al documento y, si tienes asesor, compártelo.',
              '«Lo revisaré el ___ con ___».', 'Ejemplo de seguimiento:',
              'cada trimestre, revisar qué aprendí y qué opciones sigo explorando.'),
        C(('cover', 'Tu primer borrador:'),
          ('big', 'habilidades, intereses, valores, tres opciones, metas y una fecha de revisión.'),
          ('small', 'Para explorar opciones en el paso 3, encuentra el quiz de rol en el texto del post.'), center=True),
    ]
    return build_carousel('s2611-s4c-2026-12-16', 'S4-C', 'SOLCA CIENCIA · PLAN DE DESARROLLO (IDP)', slides)


S7B_KEYS = ['CO', 'MX', 'CL', 'AR', 'PE', 'ES']
CTG = 'Fuente: API oficial de ClinicalTrials.gov, 2 ene 2027.'


def s7b_values(cifras):
    """Devuelve dict clave -> texto (cifra o marcador visible) y si está completo."""
    vals = {}
    for k in S7B_KEYS:
        for suf in ('TOTAL', 'INDUSTRIA', 'PCT'):
            key = f'{k}_{suf}'
            v = (cifras or {}).get(key)
            if v is None and suf == 'PCT' and cifras and cifras.get(f'{k}_TOTAL') and cifras.get(f'{k}_INDUSTRIA') is not None:
                v = f"{round(100 * int(cifras[f'{k}_INDUSTRIA']) / int(cifras[f'{k}_TOTAL']))}%"
            if v is None:
                vals[key] = f'[{key}{NBSP}·{NBSP}al{NBSP}2{NBSP}ene]'
            else:
                vals[key] = f'{int(v):,}' if isinstance(v, int) else str(v)
    complete = not any(v.startswith('[') for v in vals.values())
    return vals, complete


def car_s7b(cifras=None):
    v, complete = s7b_values(cifras)
    o = lambda k: f'{ON}{v[k]}{OFF}'
    slides = [
        C(('cover', 'Colombia: una pista para orientar tu búsqueda.'),
          ('p', f'De los {o("CO_TOTAL")} estudios clínicos intervencionales que reclutaban, {o("CO_INDUSTRIA")} tenían a la industria como patrocinador principal:'),
          ('big', f'{v["CO_PCT"]}.'), source=CTG, center=True),
        C(('title', 'México y Chile.'),
          ('item', f'{ON}México:{OFF} {o("MX_TOTAL")} estudios intervencionales reclutando; {o("MX_INDUSTRIA")} con la industria como patrocinador principal ({o("MX_PCT")}).'),
          ('item', f'{ON}Chile:{OFF} {o("CL_TOTAL")} reclutando; {o("CL_INDUSTRIA")} con patrocinador principal de industria ({o("CL_PCT")}).'),
          ('small', 'Estudios con al menos un sitio en cada país.'), source=CTG),
        C(('title', 'Argentina y Perú.'),
          ('item', f'{ON}Argentina:{OFF} {o("AR_TOTAL")} estudios intervencionales reclutando; {o("AR_INDUSTRIA")} con la industria como patrocinador principal ({o("AR_PCT")}).'),
          ('item', f'{ON}Perú:{OFF} {o("PE_TOTAL")} reclutando; {o("PE_INDUSTRIA")} con patrocinador principal de industria ({o("PE_PCT")}).'),
          ('small', 'Estudios con al menos un sitio en cada país.'), source=CTG),
        C(('title', 'España.'),
          ('p', f'{o("ES_TOTAL")} estudios intervencionales reclutando con al menos un sitio en el país. De ellos, {o("ES_INDUSTRIA")} tenían a la industria como patrocinador principal ({o("ES_PCT")}).'),
          ('small', 'Los nombres de los patrocinadores son un punto de partida para elegir qué portales de empleo explorar.'), source=CTG),
        C(('title', f'Un caso concreto: {ON}PSI.{OFF}'),
          ('p', 'Esta organización de investigación por contrato (CRO) abrió oficina en Ciudad de México en mayo de 2026.'),
          source='Fuente: comunicado de PSI, 12 may 2026.'),
        C(('title', 'Puestos de entrada frecuentes.'),
          ('item', f'{ON}Coordinación de estudios en sitio (Clinical Research Coordinator):{OFF} coordina las actividades del protocolo en el centro.'),
          ('item', f'{ON}Asistente de ensayos clínicos (Clinical Trial Assistant, CTA):{OFF} apoya la documentación y la administración del estudio.'),
          ('item', f'{ON}Inicio de estudios (study start-up):{OFF} gestiona requisitos regulatorios y éticos para activar centros.')),
        C(('title', 'Cómo interpretar los números.'),
          ('item', 'Un estudio multinacional cuenta en cada país donde tiene sitio.'),
          ('item', 'ClinicalTrials.gov es un registro de EE. UU. y no incluye estudios registrados solo en registros nacionales.'),
          ('item', f'{ON}El número de estudios no equivale al número de vacantes.{OFF}')),
        C(('title', 'Revisa la experiencia que pide cada puesto.'),
          ('p', 'El monitoreo (Clinical Research Associate, CRA) verifica el cumplimiento del protocolo, la normativa y la calidad de los datos; buena parte de sus vacantes pide experiencia previa.'),
          ('p', 'Explora también coordinación, asistencia e inicio de estudios, entre muchas otras opciones.')),
        C(('cover', 'De las empresas a las vacantes.'),
          ('p', 'Consulta qué publican en tu país:'), ('link', 'solcaciencia.com/vacantes'),
          ('p', 'Antes de postular, revisa tu CV sin costo:'), ('link', 'solcaciencia.com/revisar-cv'), center=True),
    ]
    fixes = {9: [('solcaciencia.com/vacantes · Antes', 'solcaciencia.com/vacantes Antes')]}
    if complete:
        # Con cifras reales no se compara contra los marcadores del v2: se sustituyen en lo esperado.
        fixes = {**fixes}
        for i in range(1, 5):
            fixes.setdefault(i, [])
        for key, val in v.items():
            marker = f'[{key} · al 2 ene]'
            for i in range(1, 5):
                fixes[i].append((marker, val)) if marker in v2_laminas('S7-B')[i] else None
    return build_carousel('s2611-s7b-2027-01-04', 'S7-B', 'SOLCA CIENCIA · QUIÉN CONTRATA EN ENERO', slides, fixes), complete


def car_s8b():
    def ad(title, antes, despues, nota=None, prose=False):
        b = [('title', title), ('label', 'Antes:'),
             ('p', antes) if prose else ('quote_dim', antes),
             ('label', 'Después:'), ('p', despues) if prose else ('quote', despues)]
        if nota:
            b.append(('small', nota))
        return C(*b)
    slides = [
        C(('cover', f'{ON}Cuatro cambios{OFF} para que tu CV muestre la relación entre tu experiencia y un puesto de ensayos clínicos.'),
          ('p', 'Antes → después de un CV hipotético: una persona con maestría en biotecnología.'),
          ('small', 'Cambia el documento, no la trayectoria.'), center=True),
        ad('Resumen.',
           '«Maestría en biotecnología. Busco una oportunidad para crecer profesionalmente en la industria».',
           '«Maestría en biotecnología. Experiencia en documentación de protocolos, gestión de registros y coordinación con otros laboratorios. Objetivo: asistente de ensayos clínicos (Clinical Trial Assistant, CTA)».'),
        ad('Experiencia.', '«Responsable de experimentos de expresión de proteínas».',
           '«Documenté procedimientos de expresión de proteínas, coordiné el intercambio de muestras con otros laboratorios y entregué protocolos versionados y registros experimentales».'),
        ad('Orden.', 'el CV abre con congresos y cursos; la experiencia queda al final.',
           'abre con experiencia y habilidades relacionadas con el puesto. Los congresos se resumen en una sección posterior.', prose=True),
        ad('Lenguaje.', '«Expresión recombinante, inducción y purificación por afinidad».',
           '«Documentación de procedimientos de expresión y purificación de proteínas, control de versiones de protocolos y seguimiento de pendientes con laboratorios colaboradores».',
           nota='El «después» describe tareas del ejemplo hipotético: no son equivalencias automáticas.'),
        C(('title', '¿Qué hace un asistente de ensayos clínicos (CTA)?'),
          ('p', 'Da apoyo administrativo y operativo al equipo del estudio.'),
          ('p', 'Entre sus funciones: mantener documentación y archivos del ensayo, coordinar comunicaciones y dar seguimiento a tareas conforme a los procedimientos.')),
        C(('title', 'El cambio está en el documento:'),
          ('check', 'Objetivo explícito.'), ('check', 'Tareas concretas.'),
          ('check', 'Información priorizada.'), ('check', 'Lenguaje relacionado con el puesto.'),
          ('small', 'Documentar investigación académica no equivale a tener experiencia en ensayos clínicos. Estos cambios no garantizan llamadas ni empleo.')),
        C(('cover', 'Revisa tu propio CV sin costo con el revisor de CV:'),
          ('link', 'solcaciencia.com/revisar-cv'), center=True),
    ]
    return build_carousel('s2611-s8b-2027-01-13', 'S8-B', 'SOLCA CIENCIA · CV ANTES Y DESPUÉS', slides)


# ════════════════════════════════════════════════════════════════════════════
# 3) Portadas Solca Insight 1280x720
# ════════════════════════════════════════════════════════════════════════════

def v2_title(heading):
    md = V2.read_text()
    sec = md.split(f'## {heading}', 1)[1].split('\n## ', 1)[0]
    return norm(sec.split('Título:', 1)[1].split('```text', 1)[1].split('```', 1)[0])


def cover(slug, heading, keyword, cards, series=None):
    title = v2_title(heading)
    W, H = 1280, 720
    img, d = canvas(W, H)
    kick = 'SOLCA INSIGHT' + (f'  ·  {series}' if series else '')
    header(d, W, kick, y=64, size=26)
    t = title.replace(keyword, f'{ON}{keyword}{OFF}', 1) if keyword else title
    if keyword:
        assert keyword in title, f'{slug}: keyword {keyword!r} no está en el título'
    tw_max = 720
    f = fit_block(d, t, tw_max, 430, 72, 36)
    th = rich_block(d, 0, 0, t, f, tw_max, lh=1.16, draw=False)
    rich_block(d, 80, 140 + (470 - th) // 2, t, f, tw_max, base=WHITE, lh=1.16)
    # tarjetas
    cx, cw = 870, 330
    n = len(cards)
    gap = 22
    chh = min(120, (470 - (n - 1) * gap) // n)
    y0 = 140 + (470 - (n * chh + (n - 1) * gap)) // 2
    for i, lab in enumerate(cards):
        y = y0 + i * (chh + gap)
        d.rounded_rectangle([cx, y, cx + cw, y + chh], radius=10, fill=NAVY_DARK)
        num = f'{i + 1:02d}'
        fn = font(40 if n > 3 else 46)
        text(d, (cx + 26, y + (chh - fn.size) // 2 - 4), num, fn, ORANGE)
        lx = cx + 26 + tw(d, num, fn) + 22
        fl = fit_block(d, lab, cx + cw - lx - 20, chh - 20, 32, 18)
        lh_ = rich_block(d, 0, 0, lab, fl, cx + cw - lx - 20, lh=1.1, draw=False)
        rich_block(d, lx, y + (chh - lh_) // 2 - 2, lab, fl, cx + cw - lx - 20, base=WHITE, lh=1.1)
    ff = font(28)
    text(d, (W - 80 - tw(d, 'solcaciencia.com', ff), H - 70), 'solcaciencia.com', ff, ORANGE)
    d.rectangle([0, H - 10, W, H], fill=ORANGE)
    return save(img, COVERS / f'{slug}.png')


COVER_SPECS = [
    ('s2611-s1v-2026-11-27', 'S1-V', 'buscador de Solca', ['País y nivel', 'Sin nivel en el título', 'Bancos de talento', 'Ajusta tu CV'], None),
    ('s2611-s2v-2026-12-04', 'S2-V', 'CV científico', ['Resumen inicial', 'Logros', 'Extensión y publicaciones'], None),
    ('s2611-s3v-2026-12-11', 'S3-V', '"preferred"', ['Indispensable', 'Deseable', 'Cuatro pasos'], None),
    ('s2611-s4v-2026-12-18', 'S4-V', 'lo que dicen las vacantes', ['Países', 'Roles y nivel', 'Requisitos'], 'RESUMEN ANUAL 2026 · 1 DE 3'),
    ('s2611-s5v-2026-12-25', 'S5-V', '“codificar eventos adversos”', ['MedDRA', 'Cinco niveles', 'Qué mostrar en tu CV'], None),
    ('s2611-s6v-2027-01-01', 'S6-V', 'plan de enero', ['Rol objetivo', 'Tres vacantes', 'Ajuste del CV', 'Semana tipo'], None),
    ('s2611-s7v-2027-01-08', 'S7-V', 'roles de entrada', ['De dónde salen los datos', 'Tres roles de entrada', 'Tu búsqueda'], 'RESUMEN ANUAL 2026 · 2 DE 3'),
    ('s2611-s8v-2027-01-15', 'S8-V', 'quienes buscan empleo', ['Revisor de CV', 'Quiz de rol', 'Encuesta del sitio'], 'RESUMEN ANUAL 2026 · 3 DE 3'),
]


# ════════════════════════════════════════════════════════════════════════════
# 4) Video S6-B 1080x1920
# ════════════════════════════════════════════════════════════════════════════

def v2_guion(heading='S6-B'):
    md = V2.read_text()
    sec = md.split(f'## {heading}', 1)[1].split('\n## ', 1)[0]
    g = sec.split('Guion (texto en pantalla y voz):', 1)[1].split('```text', 1)[1].split('```', 1)[0]
    scenes = []
    for m in re.finditer(r'Escena (\d+) \((\d+) s\)\nPantalla: (.*?)\nVoz: (.*?)(?=\n\nEscena|\s*\Z)', g, re.S):
        scenes.append({'n': int(m.group(1)), 'guion_s': int(m.group(2)),
                       'pantalla': m.group(3).strip(), 'voz': norm(m.group(4))})
    return scenes


def scene_duration(sc):
    # Lectura cómoda de subtítulo (~16 caracteres/s) más 1.5 s para el titular; mínimo 4 s.
    return max(4.0, round(len(sc['voz']) / 16 + 1.5, 1))


def video_frame(sc, i, n, path):
    VW, VH = 1080, 1920
    img, d = canvas(VW, VH)
    header(d, VW, 'SOLCA CIENCIA', f'{i} / {n}', y=110, size=30, margin=90)
    # progreso por escenas
    seg = (VW - 180 - (n - 1) * 10) / n
    for k in range(n):
        x = 90 + k * (seg + 10)
        d.rounded_rectangle([x, 175, x + seg, 183], radius=4, fill=ORANGE if k < i else LINE)
    pant = sc['pantalla']
    is_url = pant.startswith('solcaciencia.com')
    m = re.match(r'(\d+)\. (.*)', pant)
    pant_t = m.group(2) if m else pant
    fnum = font(200)
    num_h = 230 if m else 0
    if is_url:
        s_ = 80
        while tw(d, pant_t, font(s_)) > VW - 160 and s_ > 30:
            s_ -= 2
        f = font(s_)
    else:
        f = fit_block(d, pant_t, VW - 180, 420, 96, 52)
    th = rich_block(d, 0, 0, pant_t, f, VW - 180, lh=1.15, draw=False)
    fs = fit_block(d, sc['voz'], VW - 240, 560, 52, 36, 'r', lh=1.32)
    sh = rich_block(d, 0, 0, sc['voz'], fs, VW - 240, lh=1.32, draw=False)
    gap = 90
    group = num_h + th + gap + sh + 80
    # Grupo centrado en la zona segura (deja libre la franja inferior que tapa la interfaz).
    y = max(260, (VH - group) // 2 - 80)
    if m:
        text(d, (90, y - 30), m.group(1), fnum, ORANGE)
        y += num_h
    rich_block(d, 90, y, pant_t, f, VW - 180, base=ORANGE if is_url else WHITE, lh=1.15,
               align='center' if is_url else 'left')
    y += th + gap
    box_y = y
    d.rounded_rectangle([60, box_y, VW - 60, box_y + sh + 80], radius=24, fill=NAVY_DEEP)
    d.rectangle([60, box_y + 24, 68, box_y + sh + 56], fill=ORANGE)
    rich_block(d, 120, box_y + 40, sc['voz'], fs, VW - 240, base=CREAM, lh=1.32)
    ft = font(30)
    t = 'solcaciencia.com'
    text(d, ((VW - tw(d, t, ft)) // 2, VH - 150), t, ft, ORANGE)
    d.rectangle([0, VH - 16, VW, VH], fill=ORANGE)
    return save(img, path)


def video_s6b():
    slug = 's2611-s6b-2026-12-28'
    out = OUT / slug
    out.mkdir(parents=True, exist_ok=True)
    scenes = v2_guion()
    assert len(scenes) == 7, f'guion S6-B: {len(scenes)} escenas'
    n = len(scenes)
    frames, durs = [], []
    for i, sc in enumerate(scenes, 1):
        frames.append(video_frame(sc, i, n, out / f'escena-{i:02d}.png'))
        durs.append(scene_duration(sc))
    X = 0.3  # fundido de entrada y salida al color de fondo en cada escena (sin superponer textos)
    total = sum(durs)
    if total > 60:
        k = 59.5 / total
        durs = [max(4.0, math.floor(dd * k * 10) / 10) for dd in durs]
        total = sum(durs)
    total = round(total, 2)
    assert 30 <= total <= 60, f'duración {total}'
    cmd = ['ffmpeg', '-y', '-loglevel', 'error']
    for fpath, dd in zip(frames, durs):
        cmd += ['-loop', '1', '-t', f'{dd}', '-framerate', '30', '-i', str(fpath)]
    cmd += ['-f', 'lavfi', '-t', f'{total}', '-i', 'anullsrc=channel_layout=stereo:sample_rate=44100']
    fc = []
    for i, dd in enumerate(durs):
        fin = '' if i == 0 else f'fade=t=in:st=0:d={X}:color=0x1f3a5f,'
        fc.append(f'[{i}:v]{fin}fade=t=out:st={dd - X:.2f}:d={X}:color=0x1f3a5f,setsar=1[c{i}]')
    fc.append(''.join(f'[c{i}]' for i in range(n)) + f'concat=n={n}:v=1:a=0,format=yuv420p[vout]')
    mp4 = out / f'{slug}.mp4'
    cmd += ['-filter_complex', ';'.join(fc), '-map', '[vout]', '-map', f'{n}:a',
            '-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-r', '30',
            '-c:a', 'aac', '-b:a', '64k', '-shortest', '-movflags', '+faststart', str(mp4)]
    subprocess.run(cmd, check=True)
    print('  ', mp4.relative_to(ROOT), f'({total:.1f} s; escenas {durs})')
    return mp4, total, durs


# ════════════════════════════════════════════════════════════════════════════
# 5) Imágenes de Oscar (S1-C, S4-B)
# ════════════════════════════════════════════════════════════════════════════

def copy_oscar(src_name, slug):
    dst = OUT / slug / f'{slug}.png'
    dst.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(BORR / src_name, dst)
    print('  ', dst.relative_to(ROOT), '(copia)')
    return dst


# ════════════════════════════════════════════════════════════════════════════

def p_img(slug):
    return OUT / slug / f'{slug}.png'


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--solo', nargs='*', help='piezas: s1b s1c s2e s3c s3e s4b s5c s5e s6e s7e s8e s8c s2c s3b s4c s7b s8b covers video')
    ap.add_argument('--cifras-s7b')
    ap.add_argument('--cifras-s7e')
    ap.add_argument('--cifras-s1b')
    a = ap.parse_args()
    want = set(a.solo or [])
    on = lambda k: not want or k in want
    load = lambda p: json.loads(Path(p).read_text()) if p else None

    if on('s1b'): img_s1b(p_img('s2611-s1b-2026-11-23'), load(a.cifras_s1b))
    if on('s1c'): copy_oscar('2026-11-empatico-tu-carrera-no-termina.png', 's2611-s1c-2026-11-26')
    if on('s2e'): img_s2e(p_img('s2611-s2e-2026-11-30'))
    if on('s3c'): img_s3c(p_img('s2611-s3c-2026-12-07'))
    if on('s3e'): img_s3e(p_img('s2611-s3e-2026-12-09'))
    if on('s4b'): copy_oscar('2026-11-caso-preclinica-a-clinica.png', 's2611-s4b-2026-12-14')
    if on('s5c'): img_s5c(p_img('s2611-s5c-2026-12-21'))
    if on('s5e'): img_s5e(p_img('s2611-s5e-2026-12-24'))
    if on('s6e'): img_s6e(p_img('s2611-s6e-2026-12-31'))
    if on('s7e'): img_s7e(p_img('s2611-s7e-2027-01-06'), load(a.cifras_s7e))
    if on('s8e'): img_s8e(p_img('s2611-s8e-2027-01-11'))
    if on('s8c'): img_s8c(p_img('s2611-s8c-2027-01-14'))
    if on('s2c'): car_s2c()
    if on('s3b'): car_s3b()
    if on('s4c'): car_s4c()
    if on('s7b'):
        _, complete = car_s7b(load(a.cifras_s7b))
        print('   S7-B', 'con cifras' if complete else 'con marcadores visibles')
    if on('s8b'): car_s8b()
    if on('covers'):
        for slug, head, kw, cards, series in COVER_SPECS:
            cover(slug, head, kw, cards, series)
    if on('video'): video_s6b()

    bad = [t for t in DRAWN if re.search(r'\bATS\b', t) or re.search(r'gratis', t, re.I)]
    assert not bad, f'Texto prohibido en visuales: {bad}'
    print('OK · sin "ATS" ni "gratis" en el texto dibujado')


if __name__ == '__main__':
    main()
