// A note's anchor is a span of an assistant reply's markdown source, found again from the text the terminal copied.

export type Span = { start: number; end: number }
export type Anchored = { id: string; at: number; agent: string }

// .invalid never resolves: a ctrl or cmd click, which opens the link, goes nowhere.
const HREF = 'https://notes-keeping.invalid/note/'
// Markup the terminal draws as styling, and whitespace, which wrapping and copying change; both sides skip them.
const SKIPPED = /[\s*_`~|\\]/
const FENCE = /^[ \t]*(```|~~~)/
// A line's bullet, heading, quote or task marker; the terminal draws some as other glyphs (•) and a reply opens with ⏺.
const PREFIX = /^[ \t]*(?:>[ \t]?|#{1,6}[ \t]+|(?:[-*+•⏺]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?)*/
const LINK = /\[([^\]\n]*)\]\(([^)\s]+)\)/g
// Runs a span must hold whole or not cut: a code span, emphasis, strikethrough, a link.
const RUNS = [/`[^`\n]+`/g, /(\*\*|__|~~)(?=\S)[^\n]*?\S\1/g, /(?<![*\w])\*(?=[^\s*])[^\n*]*?[^\s*]\*(?![*\w])/g, LINK]

export function hrefOf(id: string): string {
  return `${HREF}${id}`
}

export function noteOf(href: string): string | undefined {
  return href.startsWith(HREF) ? href.slice(HREF.length) : undefined
}

type Line = { start: number; body: number; end: number; isCode: boolean; isFence: boolean }

function lines(text: string): Line[] {
  const out: Line[] = []
  let isCode = false
  let start = 0
  for (const line of text.split('\n')) {
    const isFence = FENCE.test(line)
    out.push({ start, body: start + (PREFIX.exec(line)?.[0].length ?? 0), end: start + line.length, isCode: isCode || isFence, isFence })
    if (isFence) isCode = !isCode
    start += line.length + 1
  }
  return out
}

// The characters the terminal shows, less SKIPPED, each with its index in `text`.
function keyed(text: string): { key: string; at: number[] } {
  const dropped = new Set<number>()
  for (const m of text.matchAll(LINK)) {
    dropped.add(m.index)
    for (let i = m.index + 1 + (m[1]?.length ?? 0); i < m.index + m[0].length; i++) dropped.add(i)
  }
  let key = ''
  const at: number[] = []
  for (const line of lines(text)) {
    // A fence line is not on screen; the code between fences is, so a selection can run through it.
    if (line.isFence) continue
    for (let i = line.body; i < line.end; i++) {
      const ch = text[i] ?? ''
      if (dropped.has(i) || SKIPPED.test(ch)) continue
      key += ch
      at.push(i)
    }
  }
  return { key, at }
}

export function locate(source: string, selection: string): Span[] {
  const want = keyed(selection).key
  if (want === '') return []
  const { key, at } = keyed(source)
  const out: Span[] = []
  for (let i = key.indexOf(want); i >= 0; i = key.indexOf(want, i + want.length)) {
    out.push({ start: at[i] ?? 0, end: (at[i + want.length - 1] ?? 0) + 1 })
  }
  return out
}

// Widens [start, end) until no run on the line is cut by it.
function widen(source: string, line: Line, start: number, end: number): Span {
  const text = source.slice(line.body, line.end)
  const runs = RUNS.flatMap(re => [...text.matchAll(re)].map(m => ({ start: line.body + m.index, end: line.body + m.index + m[0].length })))
  let span = { start, end }
  for (let moved = true; moved; ) {
    moved = false
    for (const run of runs) {
      const cuts = (span.start > run.start && span.start < run.end) || (span.end > run.start && span.end < run.end)
      if (cuts) {
        span = { start: Math.min(span.start, run.start), end: Math.max(span.end, run.end) }
        moved = true
      }
    }
  }
  return span
}

// One segment per line the span covers, past the line's prefix, trimmed, out of fenced code.
function segments(source: string, span: Span): Span[] {
  const out: Span[] = []
  for (const line of lines(source)) {
    if (line.isCode || line.end <= span.start || line.start >= span.end) continue
    let start = Math.max(span.start, line.body)
    let end = Math.min(span.end, line.end)
    while (start < end && /\s/.test(source[start] ?? '')) start++
    while (end > start && /\s/.test(source[end - 1] ?? '')) end--
    if (start < end) out.push(widen(source, line, start, end))
  }
  return out
}

// `span` less the taken ranges, each piece trimmed.
function uncovered(source: string, span: Span, taken: readonly Span[]): Span[] {
  let pieces = [span]
  for (const other of taken) {
    pieces = pieces.flatMap(piece =>
      other.start >= piece.end || other.end <= piece.start ? [piece] : [{ start: piece.start, end: other.start }, { start: other.end, end: piece.end }],
    )
  }
  return pieces.flatMap(({ start, end }) => {
    while (start < end && /\s/.test(source[start] ?? '')) start++
    while (end > start && /\s/.test(source[end - 1] ?? '')) end--
    return start < end ? [{ start, end }] : []
  })
}

type Link = Span & { label: string; href: string; also: string[] }

// Each note's span as a markdown link to its note. Text an earlier note holds stays that note's; a note left with no
// text of its own is listed in `also` of the link covering it.
function linksOf(source: string, notes: readonly Anchored[]): Link[] {
  const links: Link[] = []
  for (const note of notes) {
    const spans = locate(source, note.agent)
    // `at` counts earlier notes on the same text, which may outnumber its occurrences.
    const span = spans[Math.min(note.at, spans.length - 1)]
    if (span === undefined) continue
    for (const seg of segments(source, span)) {
      const pieces = uncovered(source, seg, links)
      if (pieces.length === 0) links.find(link => seg.start < link.end && link.start < seg.end)?.also.push(note.id)
      for (const piece of pieces) {
        const label = source.slice(piece.start, piece.end).replace(LINK, '$1')
        links.push({ ...piece, label, href: hrefOf(note.id), also: [] })
      }
    }
  }
  return links.sort((a, b) => a.start - b.start)
}

export type MarkedPart = { text: string; note?: string; also?: string[] }

// Markdown pieces around each noted span, and the note spans themselves. The UI keeps ordinary pieces as Markdown
// (including its normal blue links) and draws the lines holding note spans itself, the spans in magenta.
export function markedParts(source: string, notes: readonly Anchored[]): MarkedPart[] {
  const out: MarkedPart[] = []
  let at = 0
  for (const link of linksOf(source, notes)) {
    if (link.start > at) out.push({ text: source.slice(at, link.start) })
    out.push({ text: link.label, note: noteOf(link.href), also: link.also })
    at = link.end
  }
  if (at < source.length) out.push({ text: source.slice(at) })
  return out
}

export function marked(source: string, notes: readonly Anchored[]): string {
  const links = linksOf(source, notes)
  let out = source
  for (const link of links.sort((a, b) => b.start - a.start)) {
    out = `${out.slice(0, link.start)}[${link.label.replace(/[[\]]/g, '\\$&')}](${link.href})${out.slice(link.end)}`
  }
  return out
}

export type Inline = { text: string; weight?: 'bold'; italic?: true; strikethrough?: true; color?: 'permission' }

// Code span, bold, strikethrough, italic, link, escape. Underscores inside a word stay text.
const INLINE =
  /`([^`\n]+)`|(\*\*|(?<!\w)__)(?=\S)(.*?\S)\2|~~(?=\S)(.*?\S)~~|(?<![*\w])\*(?=[^\s*])([^\n*]*?[^\s*])\*(?![*\w])|(?<!\w)_(?=[^\s_])([^\n_]*?[^\s_])_(?!\w)|\[([^\]\n]*)\]\([^)\s]+\)|\\([\\*_`~|[\]])/g

// Inline markdown as the terminal shows it, for a line drawn outside the engine's markdown.
export function inline(text: string, style: Omit<Inline, 'text'> = {}): Inline[] {
  const out: Inline[] = []
  let at = 0
  for (const m of text.matchAll(INLINE)) {
    const [all, code, , bold, struck, star, under, label, escaped] = m
    if (m.index > at) out.push({ ...style, text: text.slice(at, m.index) })
    at = m.index + all.length
    if (code !== undefined) out.push({ ...style, color: 'permission', text: code })
    else if (bold !== undefined) out.push(...inline(bold, { ...style, weight: 'bold' }))
    else if (struck !== undefined) out.push(...inline(struck, { ...style, strikethrough: true }))
    else if (label !== undefined) out.push(...inline(label, style))
    else if (escaped !== undefined) out.push({ ...style, text: escaped })
    else out.push(...inline(star ?? under ?? '', { ...style, italic: true }))
  }
  if (at < text.length) out.push({ ...style, text: text.slice(at) })
  return out
}
