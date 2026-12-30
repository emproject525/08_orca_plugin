import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import type { RepoResult } from '../shared/protocol.ts'
import { checkRewrite, dirtyFiles, runAction } from './actions.ts'
import { createGit, type Git } from './git.ts'
import { readDetails, readLogPage, readRefs, readSelectionFiles } from './log.ts'
import { checkPush } from './push.ts'
import { focusedWorkspace, resolveRepo, toplevel, type ListedWorkspace, type Workspace } from './repo.ts'
import { readFileDiff } from './diff.ts'
import { readChanges, readWorktreeDiff, WORKTREE } from './changes.ts'
import { DIFF_DIR, ensureAnchorDir, KEEP_DEFAULT, pickWorkspace, validDiffRequest, writeDiffAnchor } from './difftab.ts'
import { createPatch } from './patch.ts'
import { watchRepo, type RepoWatcher } from './watch.ts'

/** The log editor tab's file, inside the plugin's folder so its `.ignore` hides it from search. */
export const ANCHOR = `${DIFF_DIR}/Log.mgitlog`

let orcaApi: OrcaWorkerApi
const repos = new Map<string, Git>()
const watchers = new Map<string, Promise<RepoWatcher | null>>()

async function setting<T>(key: string, fallback: T): Promise<T> {
  try {
    const value = await orcaApi.settings.get(key)
    return (value ?? fallback) as T
  } catch {
    return fallback
  }
}

const gitPath = () => setting('gitPath', 'git').then((path) => (typeof path === 'string' && path.trim()) || 'git')

/** A git runner for a root a panel sends back; only roots this worker resolved are accepted. */
async function gitFor(root: unknown): Promise<Git> {
  if (typeof root !== 'string' || !root) throw new Error('Missing repository.')
  const known = repos.get(root)
  if (known) return known
  const path = await gitPath()
  if (resolve(root) !== root || (await toplevel(root, path)) !== root) throw new Error(`${root} is not a Git repository.`)
  const git = createGit(root, path)
  repos.set(root, git)
  return git
}

/** Adds `pattern` to the repository's info/exclude so the anchor never shows as untracked. */
async function exclude(git: Git, root: string, pattern: string): Promise<void> {
  const file = resolve(root, (await git.out(['rev-parse', '--git-path', 'info/exclude'])).trim())
  const current = existsSync(file) ? readFileSync(file, 'utf8') : ''
  if (current.split(/\r?\n/).includes(pattern)) return
  mkdirSync(dirname(file), { recursive: true })
  appendFileSync(file, `${current && !current.endsWith('\n') ? '\n' : ''}${pattern}\n`)
}

async function openTab(input: { workspaceId?: string; root?: string; container?: string } = {}): Promise<{ ok: boolean; reason?: string }> {
  const workspace = await focusedWorkspace(orcaApi, input.workspaceId)
  if ('reason' in workspace) return { ok: false, reason: workspace.reason }
  const path = await gitPath()
  if (input.root) await gitFor(input.root)
  const root = input.root ?? (await toplevel(workspace.path, path))
  if (!root) return { ok: false, reason: 'This workspace is not a Git repository.' }
  const container = typeof input.container === 'string' && input.container ? input.container : undefined
  ensureAnchorDir(workspace.path)
  writeFileSync(join(workspace.path, ANCHOR), `${JSON.stringify({ root, workspaceId: workspace.id, ...(container ? { container } : {}) }, null, 2)}\n`)
  if (inside(root, workspace.path)) await exclude(createGit(root, path), root, `${DIFF_DIR}/`)
  await orcaApi.host.call('editor.open', { workspaceId: workspace.id, path: ANCHOR })
  return { ok: true }
}

/** True when `path` is `root` or lies below it. */
function inside(root: string, path: string): boolean {
  const rel = relative(root, path)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

export default function activate(orca: OrcaWorkerApi): void {
  orcaApi = orca

  orca.panels.handle('repo.resolve', async (input): Promise<RepoResult> => {
    const depth = Math.min(4, Math.max(1, Math.floor(Number(await setting('scanDepth', 2))) || 2))
    const result = await resolveRepo(orca, await gitPath(), input ?? {}, depth)
    if (!result.ok) return result
    const { git, ...rest } = result
    if (git) repos.set(result.repo.root, git)
    return rest
  })

  orca.panels.handle('repo.refs', async ({ root }) => readRefs(await gitFor(root)))

  orca.panels.handle('repo.watch', async ({ root }) => {
    const git = await gitFor(root)
    if (!watchers.has(root)) {
      watchers.set(
        root,
        watchRepo(git, root, () => orca.panels.post('repo.changed', { root })).catch(() => null)
      )
    }
    return { ok: (await watchers.get(root)) !== null }
  })

  orca.panels.handle('log.page', async ({ root, filter, skip, limit }) => {
    const pageSize = Number(limit ?? (await setting('pageSize', 300)))
    const size = Math.min(2000, Math.max(1, Number.isFinite(pageSize) ? Math.floor(pageSize) : 300))
    return readLogPage(await gitFor(root), filter ?? {}, Math.max(0, Math.floor(Number(skip) || 0)), size)
  })

  orca.panels.handle('commit.details', async ({ root, hash }) => readDetails(await gitFor(root), hash))

  orca.panels.handle('file.diff', async ({ root, hash, path, oldPath, base, tip, stage, wholeFile }) => {
    const git = await gitFor(root)
    if (hash === WORKTREE) return readWorktreeDiff(git, { status: 'M', path, ...(oldPath ? { oldPath } : {}), stage }, Boolean(wholeFile))
    return readFileDiff(git, hash, path, oldPath, Boolean(wholeFile), base || tip ? { base: String(base), tip: String(tip) } : undefined)
  })

  orca.panels.handle('worktree.changes', async ({ root }) => ({ files: await readChanges(await gitFor(root)) }))

  orca.panels.handle('selection.files', async ({ root, hashes }) => ({ files: await readSelectionFiles(await gitFor(root), hashes) }))

  orca.panels.handle('repo.dirty', async ({ root }) => ({ files: await dirtyFiles(await gitFor(root)) }))

  orca.panels.handle('push.check', async ({ root, remote, remoteBranch }) =>
    checkPush(await gitFor(root), typeof remote === 'string' ? remote : undefined, typeof remoteBranch === 'string' ? remoteBranch : undefined)
  )

  orca.panels.handle('patch.create', async ({ root, hashes, path, overwrite }) =>
    createPatch(await gitFor(root), root, hashes, path, Boolean(overwrite))
  )

  orca.panels.handle('action.check', async ({ root, kind, hashes }) => checkRewrite(await gitFor(root), kind, hashes))

  orca.panels.handle('action.run', async ({ root, action }) => {
    const result = await runAction(await gitFor(root), action)
    orca.panels.post('repo.changed', { root })
    return result
  })

  orca.panels.handle('tab.open', (input) => openTab(input ?? {}))

  orca.panels.handle('diff.openTab', async (input) => {
    const req = validDiffRequest(input)
    const git = await gitFor(req.root)
    const { workspaces } = (await orca.host.call('workspace.list', {})) as { workspaces: ListedWorkspace[] }
    let workspace: Workspace | null = pickWorkspace(workspaces, req.root, req.workspaceId)
    if (!workspace) {
      const focused = await focusedWorkspace(orca, req.workspaceId)
      if ('reason' in focused) return { ok: false, reason: focused.reason }
      workspace = focused
    }
    const keep = Math.min(100, Math.max(1, Math.floor(Number(await setting('keepDiffTabs', KEEP_DEFAULT))) || KEEP_DEFAULT))
    const path = writeDiffAnchor(workspace.path, req, keep)
    if (inside(req.root, workspace.path)) await exclude(git, req.root, `${DIFF_DIR}/`)
    await orca.host.call('editor.open', { workspaceId: workspace.id, path })
    return { ok: true }
  })

  orca.commands.register('open-tab', async () => {
    const result = await openTab()
    if (!result.ok) orca.log(`open-tab: ${result.reason}`)
    return result
  })
}

export function deactivate(): void {
  for (const watcher of watchers.values()) void watcher.then((w) => w?.close())
  watchers.clear()
}
