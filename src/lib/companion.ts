/**
 * 小V 手记 — things XiaoV noticed on its own and decided are worth keeping.
 *
 * One localStorage key per note (same append-only pattern as ctx.knowledge /
 * ctx.sessions), shared by every window of the app. XiaoV writes notes while
 * it watches captures / selections / chats; the drawer in the XiaoV window
 * lists and manages them, and recent notes are injected into XiaoV's preamble
 * so it can refer back to them in conversation.
 */
export type CompanionNoteKind = 'term' | 'knowledge' | 'summary' | 'reminder' | 'todo'

export interface CompanionNote {
  id: string
  ts: number
  kind: CompanionNoteKind
  title: string
  body: string
  /** Where the note came from, e.g. "截屏 · 翻译". */
  source?: string
}

const PREFIX = 'vb.companion.note.'
const MAX_NOTES = 80
export const NOTE_KINDS: CompanionNoteKind[] = ['term', 'knowledge', 'summary', 'reminder', 'todo']

function scanKeys(): Array<{ key: string; ts: number }> {
  const out: Array<{ key: string; ts: number }> = []
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i)
    if (!key || !key.startsWith(PREFIX)) continue
    const ts = parseInt(key.slice(PREFIX.length), 36)
    out.push({ key, ts: Number.isFinite(ts) ? ts : 0 })
  }
  return out.sort((a, b) => b.ts - a.ts)
}

function read(key: string): CompanionNote | null {
  try {
    const raw = localStorage.getItem(key)
    return raw ? JSON.parse(raw) as CompanionNote : null
  } catch {
    return null
  }
}

export function listNotes(): CompanionNote[] {
  return scanKeys()
    .map(({ key }) => read(key))
    .filter((n): n is CompanionNote => !!n)
    .sort((a, b) => b.ts - a.ts)
}

export function addNote(input: {
  kind?: string
  title: string
  body?: string
  source?: string
}): { note: CompanionNote; added: boolean } | null {
  const title = String(input.title || '').replace(/\s+/g, ' ').trim().slice(0, 80)
  const body = String(input.body || '').replace(/\s+/g, ' ').trim().slice(0, 600)
  if (!title) return null
  const kind: CompanionNoteKind = NOTE_KINDS.includes(input.kind as CompanionNoteKind)
    ? input.kind as CompanionNoteKind
    : 'knowledge'

  // Skip near-duplicates written in the last 24h (same title, or same body).
  const existing = listNotes()
  const dup = existing.find(n =>
    Date.now() - n.ts < 24 * 60 * 60 * 1000 &&
    (n.title === title || (body && n.body === body))
  )
  if (dup) return { note: dup, added: false }

  const now = Date.now()
  const note: CompanionNote = {
    id: `${now.toString(36)}${Math.random().toString(36).slice(2, 8)}`,
    ts: now,
    kind,
    title,
    body,
    source: input.source?.slice(0, 60),
  }
  try {
    localStorage.setItem(`${PREFIX}${now.toString(36)}.${Math.random().toString(36).slice(2, 6)}`, JSON.stringify(note))
  } catch { /* ignore quota errors */ }

  for (const { key } of scanKeys().slice(MAX_NOTES)) {
    try { localStorage.removeItem(key) } catch { /* ignore */ }
  }
  return { note, added: true }
}

export function deleteNote(id: string): void {
  for (const { key } of scanKeys()) {
    const n = read(key)
    if (n?.id === id) {
      try { localStorage.removeItem(key) } catch { /* ignore */ }
      return
    }
  }
}

export function clearNotes(): void {
  for (const { key } of scanKeys()) {
    try { localStorage.removeItem(key) } catch { /* ignore */ }
  }
}

/** Compact text lines for the system preamble and prompts. */
export function recentNotesText(limit = 8): string {
  return listNotes().slice(0, limit).map(n => {
    const d = new Date(n.ts)
    const stamp = `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
    return `[${n.kind}] ${n.title}${n.body ? `：${n.body}` : ''}（${stamp}${n.source ? `，来自${n.source}` : ''}）`
  }).join('\n')
}