import type { FileChange, FileDiff } from '../shared/protocol.ts'
import { parseUnifiedDiff } from './diff.ts'
import type { Git } from './git.ts'

/** The "commit" of uncommitted changes: git's own null id. Each file's `stage` says which side. */
export const WORKTREE = '0000000000000000000000000000000000000000'

const STAGED = new Set(['M', 'A', 'D', 'R', 'C', 'T'])
const UNSTAGED = new Set(['M', 'A', 'D', 'T'])
/** Both-sides codes of a merge conflict (`git status` short format). */
const CONFLICT = new Set(['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU'])

/** Parses `git status --porcelain=v1 -z` into staged, then unstaged (conflicts and untracked included). */
export function parseStatus(stdout: string): FileChange[] {
  const staged: FileChange[] = []
  const unstaged: FileChange[] = []
  const tokens = stdout.split('\0')
  for (let i = 0; i < tokens.length; ) {
    const entry = tokens[i++]
    if (!entry || entry.length < 4) continue
    const x = entry[0]
    const y = entry[1]
    const path = entry.slice(3)
    const oldPath = x === 'R' || x === 'C' ? tokens[i++] : undefined
    if (x === '!') continue
    if (x === '?') {
      unstaged.push({ status: 'A', path, stage: 'untracked' })
    } else if (CONFLICT.has(x + y)) {
      unstaged.push({ status: 'U', path, stage: 'unstaged' })
    } else {
      if (STAGED.has(x)) staged.push({ status: x, path, ...(oldPath ? { oldPath } : {}), stage: 'staged' })
      if (UNSTAGED.has(y)) unstaged.push({ status: y, path, stage: 'unstaged' })
    }
  }
  return [...staged, ...unstaged]
}

/** The uncommitted changes of the repository. Takes no lock, so it never rewrites the index. */
export async function readChanges(git: Git): Promise<FileChange[]> {
  return parseStatus(await git.out(['--no-optional-locks', 'status', '--porcelain=v1', '-z', '--untracked-files=all']))
}

const literal = (path: string) => `:(literal)${path}`

/** The uncommitted changes of one file: staged (HEAD → index), unstaged (index → files), untracked or conflicted. */
export async function readWorktreeDiff(git: Git, file: FileChange, wholeFile = false): Promise<FileDiff> {
  const { path, oldPath, stage } = file
  if (!path || typeof path !== 'string') throw new Error('Missing file path.')
  const options = ['--no-ext-diff', '--no-textconv', '-M', `-U${wholeFile ? 1_000_000 : 3}`]
  const paths = [...(oldPath && oldPath !== path ? [literal(oldPath)] : []), literal(path)]
  let stdout: string
  if (stage === 'untracked') {
    // --no-index exits 1 when the files differ, which is always here.
    const result = await git.run(['diff', '--no-index', ...options, '--', '/dev/null', path])
    if (result.code !== 0 && result.code !== 1) throw new Error(result.stderr.trim() || 'git diff failed')
    stdout = result.stdout
  } else if (stage === 'staged') {
    stdout = await git.out(['diff', '--cached', ...options, '--', ...paths])
  } else if (file.status === 'U') {
    // A conflicted file: against HEAD, so its conflict markers show as added lines.
    stdout = await git.out(['diff', ...options, 'HEAD', '--', ...paths])
  } else {
    stdout = await git.out(['diff', ...options, '--', ...paths])
  }
  return { path, ...(oldPath ? { oldPath } : {}), ...parseUnifiedDiff(stdout) }
}
