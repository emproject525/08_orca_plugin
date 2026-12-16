// Entry of a diff editor tab: its document names the commit and files to show. The preview tab's
// document is rewritten on every click in the panel, so the tab re-renders whenever it changes.
import type { DiffTabRequest } from '../shared/protocol.ts'
import { errorMessage, orca } from './api.ts'
import { openDiff, type DiffMode } from './diff.ts'
import { h } from './dom.ts'

const PREFS_KEY = 'multi-git.prefs.diff'

let shown: string | null = null
let rendered = false
let error: HTMLElement | null = null

function show(text: string): void {
  if (text === shown) return
  shown = text
  let req: DiffTabRequest
  try {
    req = JSON.parse(text)
    if (!req?.root || !req.hash || !Array.isArray(req.files) || !req.files.length) throw new Error('This diff file is incomplete.')
  } catch (reason) {
    error?.remove()
    error = h('div', { class: 'diff-note error' }, `Cannot show this diff: ${errorMessage(reason)}`)
    document.body.append(error)
    return
  }
  error?.remove()
  error = null
  let prefs: { mode?: DiffMode; wholeFile?: boolean } = {}
  try {
    prefs = JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}')
  } catch {
    prefs = {}
  }
  openDiff({
    root: req.root,
    hash: req.hash,
    files: req.files,
    index: req.index,
    mode: prefs.mode,
    wholeFile: prefs.wholeFile,
    embedded: true,
    noFocus: rendered,
    onPrefs: (mode, wholeFile) => localStorage.setItem(PREFS_KEY, JSON.stringify({ mode, wholeFile }))
  })
  rendered = true
}

const doc = orca.document!
if (doc.onDidChange) doc.onDidChange((next) => show(next.content.text ?? ''))
else void doc.get().then((next) => show(next.content.text ?? ''))
