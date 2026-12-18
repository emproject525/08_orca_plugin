import { existsSync } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { basename, isAbsolute, join, relative, resolve } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import type { ChildRepo, RepoInfo, RepoResult, ResolveInput, WorkspaceChoice } from '../shared/protocol.ts'
import { createGit, type Git } from './git.ts'
import { readHead } from './log.ts'
import { operationInProgress } from './rebase.ts'

export interface Workspace {
  id: string
  path: string
}

export interface ListedWorkspace {
  id: string
  name: string
  path: string
  branch: string | null
  hostId: string | null
}

interface Context {
  workspaceId?: string
  branch: string
  displayName: string
  terminals?: { id: string; title?: string }[]
}

export type Match = { workspace: ListedWorkspace } | { remote: true } | { ambiguous: ListedWorkspace[] } | null

const shortBranch = (branch: string | null | undefined) => (branch ?? '').replace(/^refs\/heads\//, '')
const slashes = (path: string) => path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
const isLocal = (w: ListedWorkspace) => (!w.hostId || w.hostId === 'local') && existsSync(w.path)

/** True when `text` names `path` (Windows or MSYS spelling), not just a longer sibling path. */
export function mentions(text: string, path: string): boolean {
  const forms = [path]
  const drive = /^([a-z]):(\/.*)?$/.exec(path)
  if (drive) forms.push(`/${drive[1]}${drive[2] ?? ''}`)
  // A WSL shell shows `/home/me/repo` or `~/repo` for `\\wsl.localhost\<distro>\home\me\repo`.
  const wsl = /^\/\/wsl(?:\.localhost|\$)\/[^/]+(\/.*)$/.exec(path)
  if (wsl) {
    forms.push(wsl[1])
    const home = /^\/(?:home\/[^/]+|root)(\/.*)$/.exec(wsl[1])
    if (home) forms.push(`~${home[1]}`)
  }
  for (const form of forms) {
    for (let at = text.indexOf(form); at >= 0; at = text.indexOf(form, at + 1)) {
      if (!/[\w.-]/.test(text[at + form.length] ?? '')) return true
    }
  }
  return false
}

/**
 * Picks the listed workspace that `workspace.readContext` describes: by its `workspaceId` when Orca
 * sends one. Older Orca sends no id, so same-named workspaces are told apart by branch, then by the
 * paths their terminal titles show (shells usually print their cwd there), then by `prefer`.
 */
export function matchWorkspace(context: Context, workspaces: ListedWorkspace[], prefer?: string | null): Match {
  const byId = context.workspaceId ? workspaces.find((w) => w.id === context.workspaceId) : undefined
  if (byId) return isLocal(byId) ? { workspace: byId } : { remote: true }
  const named = workspaces.filter((w) => w.name === context.displayName)
  let pool = named.length ? named : workspaces.filter((w) => basename(w.path) === context.displayName)
  const sameBranch = pool.filter((w) => shortBranch(w.branch) === shortBranch(context.branch))
  if (sameBranch.length) pool = sameBranch
  const local = pool.filter(isLocal)
  if (!local.length) return pool.length ? { remote: true } : null
  if (local.length === 1) return { workspace: local[0] }

  const titles = (context.terminals ?? []).map((t) => slashes(t.title ?? '')).filter(Boolean)
  const shown = local.filter((w) => titles.some((title) => mentions(title, slashes(w.path))))
  if (shown.length === 1) return { workspace: shown[0] }
  const preferred = local.find((w) => w.id === prefer)
  if (preferred) return { workspace: preferred }
  return { ambiguous: shown.length ? shown : local }
}

let lastChoice: string | null = null

export async function focusedWorkspace(
  orca: OrcaWorkerApi,
  prefer?: string | null
): Promise<Workspace | { reason: string; choices?: WorkspaceChoice[] }> {
  const context = (await orca.host.call('workspace.readContext', {})) as Context | null
  if (!context) return { reason: 'Open a workspace to see its Git log.' }
  const { workspaces } = (await orca.host.call('workspace.list', {})) as { workspaces: ListedWorkspace[] }
  const match = matchWorkspace(context, workspaces, prefer ?? lastChoice)
  if (!match) return { reason: `Workspace "${context.displayName}" was not found.` }
  if ('remote' in match) return { reason: 'Remote workspaces (SSH, WSL, paired hosts) are not supported yet.' }
  if ('ambiguous' in match) {
    return {
      reason: `Several workspaces are named "${context.displayName}". Pick the one you are in:`,
      choices: match.ambiguous.map(({ id, name, path, branch }) => ({ id, name, path: path.replace(/(.)[\\/]+$/, '$1'), branch: shortBranch(branch) }))
    }
  }
  lastChoice = match.workspace.id
  return { id: match.workspace.id, path: match.workspace.path }
}

export async function toplevel(path: string, gitPath: string): Promise<string | null> {
  const result = await createGit(path, gitPath).run(['rev-parse', '--show-toplevel'])
  return result.ok ? resolve(result.stdout.trim()) : null
}

export async function describeRepo(git: Git, root: string, workspaceId: string | null): Promise<RepoInfo> {
  const [head, operation] = await Promise.all([readHead(git), operationInProgress(git)])
  return { root, name: basename(root), workspaceId, head, operation }
}

const SKIP = new Set(['node_modules', 'dist', 'build', 'out', 'target', 'vendor'])
const MAX_CHILDREN = 200

/**
 * Git repositories below `folder` (which is not one itself), following symlinks, up to `depth`
 * levels. A repository's own subfolders are not searched; hidden and build folders are skipped.
 */
export async function findChildRepos(folder: string, gitPath: string, depth: number): Promise<ChildRepo[]> {
  const found = new Map<string, ChildRepo>()
  const visit = async (dir: string, left: number): Promise<void> => {
    if (left <= 0 || found.size >= MAX_CHILDREN) return
    const names = await readdir(dir).catch(() => [] as string[])
    const dirs: string[] = []
    for (const name of names.sort((a, b) => a.localeCompare(b))) {
      if (name.startsWith('.') || SKIP.has(name)) continue
      const path = join(dir, name)
      if (await stat(path).then((info) => info.isDirectory(), () => false)) dirs.push(path)
    }
    await Promise.all(
      dirs.map(async (path) => {
        if (existsSync(join(path, '.git'))) {
          const root = await toplevel(path, gitPath)
          if (root && !found.has(root)) found.set(root, { root, label: relative(folder, path).replace(/\\/g, '/') })
          return
        }
        await visit(path, left - 1)
      })
    )
  }
  await visit(folder, depth)
  return [...found.values()].sort((a, b) => a.label.localeCompare(b.label))
}

export async function resolveRepo(
  orca: OrcaWorkerApi,
  gitPath: string,
  input: ResolveInput,
  depth = 2
): Promise<RepoResult & { git?: Git }> {
  let path: string
  let workspaceId: string | null = null
  let container: string | null = null
  if (input.root) {
    if (!isAbsolute(input.root) || !existsSync(input.root)) return { ok: false, reason: `${input.root} no longer exists.` }
    path = input.root
    if (input.container && isAbsolute(input.container) && existsSync(input.container)) container = input.container
  } else {
    const workspace = await focusedWorkspace(orca, input.workspaceId)
    if ('reason' in workspace) return { ok: false, ...workspace }
    path = workspace.path
    workspaceId = workspace.id
  }
  let root = await toplevel(path, gitPath)
  if (!root && !input.root) container = path
  const children = container ? await findChildRepos(container, gitPath, depth) : undefined
  if (!root) {
    if (!children?.length) return { ok: false, reason: `${basename(path)} is not a Git repository and holds none.` }
    const want = container ? input.picks?.[container] : undefined
    root = children.find((child) => child.root === want)?.root ?? children[0].root
  }
  const git = createGit(root, gitPath)
  return {
    ok: true,
    repo: await describeRepo(git, root, workspaceId),
    ...(container && children?.length ? { container, children } : {}),
    git
  }
}
