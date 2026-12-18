import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './main.ts'
import { matchWorkspace, mentions } from './repo.ts'

const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()

function fixture(): string {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'git-log-worker-')))
  sh(root, 'init', '-q', '-b', 'main')
  sh(root, 'config', 'user.name', 'Tester')
  sh(root, 'config', 'user.email', 'tester@example.com')
  sh(root, 'config', 'core.autocrlf', 'false')
  for (const name of ['one', 'two', 'three']) {
    writeFileSync(join(root, `${name}.txt`), name)
    sh(root, 'add', '.')
    sh(root, 'commit', '-qm', name)
  }
  return root
}

function host(root: string) {
  return mockHost({
    results: {
      'workspace.readContext': { branch: 'main', displayName: 'demo', terminals: [] },
      'workspace.list': {
        workspaces: [
          { id: 'remote', kind: 'worktree', name: 'demo', path: '/nowhere/demo', branch: 'main', hostId: 'ssh-1' },
          { id: 'wt-1', kind: 'worktree', name: 'demo', path: root, branch: 'refs/heads/main', hostId: null }
        ],
        truncated: false
      },
      'editor.open': { opened: true }
    }
  })
}

test('resolves the focused workspace, pages the log and opens the editor tab', async () => {
  const root = fixture()
  try {
    const h = host(root)
    const worker = await mountWorker(main, { host: h })
    const resolved = await worker.request('repo.resolve', {})
    assert.equal(resolved.ok, true)
    assert.equal(resolved.ok && resolved.repo.root, root)
    assert.equal(resolved.ok && resolved.repo.workspaceId, 'wt-1')
    assert.equal(resolved.ok && resolved.repo.head.branch, 'main')

    const page = await worker.request('log.page', { root, filter: {}, skip: 0, limit: 2 })
    assert.deepEqual(page.commits.map((c: { subject: string }) => c.subject), ['three', 'two'])
    assert.equal(page.hasMore, true)

    const [newest, middle] = page.commits
    const run = await worker.request('action.run', { root, action: { kind: 'drop', hashes: [middle.hash] } })
    assert.equal(run.ok, true, run.message)
    assert.equal(run.previousHead, newest.hash)
    assert.deepEqual(worker.posts.at(-1), { event: 'repo.changed', payload: { root } })

    assert.deepEqual(await worker.request('tab.open', {}), { ok: true })
    assert.deepEqual(h.callsOf('editor.open'), [{ workspaceId: 'wt-1', path: main.ANCHOR }])
    assert.equal(JSON.parse(readFileSync(join(root, main.ANCHOR), 'utf8')).root, root)
    assert.match(readFileSync(join(root, '.git', 'info', 'exclude'), 'utf8'), /^\.orca-multi-git\/$/m)
    assert.equal(readFileSync(join(root, '.orca-multi-git', '.ignore'), 'utf8').trim().split('\n').at(-1), '*')
    assert.equal(sh(root, 'status', '--porcelain'), '')

    await assert.rejects(worker.request('log.page', { root: tmpdir(), filter: {}, skip: 0 }))
    assert.deepEqual(worker.refusals, [])
    await worker.deactivate()
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('a folder workspace lists its child repositories, symlinked ones included, and honours a pick', async () => {
  const one = fixture()
  const two = fixture()
  const folder = realpathSync.native(mkdtempSync(join(tmpdir(), 'multi-git-folder-')))
  try {
    writeFileSync(join(folder, 'CLAUDE.md'), 'notes')
    symlinkSync(one, join(folder, 'alpha'))
    mkdirSync(join(folder, 'group'))
    symlinkSync(two, join(folder, 'group', 'beta'))
    mkdirSync(join(folder, 'node_modules', 'pkg'), { recursive: true })
    const h = mockHost({
      results: {
        'workspace.readContext': { branch: '', displayName: 'dvs', terminals: [] },
        'workspace.list': { workspaces: [{ id: 'ws', kind: 'folder', name: 'dvs', path: folder, branch: null, hostId: null }], truncated: false },
        'editor.open': { opened: true }
      }
    })
    const worker = await mountWorker(main, { host: h })

    const first = await worker.request('repo.resolve', {})
    assert.ok(first.ok)
    assert.equal(first.ok && first.container, folder)
    assert.deepEqual(first.ok && first.children, [
      { root: one, label: 'alpha' },
      { root: two, label: 'group/beta' }
    ])
    assert.equal(first.ok && first.repo.root, one)
    assert.equal(first.ok && first.repo.workspaceId, 'ws')

    const picked = await worker.request('repo.resolve', { picks: { [folder]: two } })
    assert.equal(picked.ok && picked.repo.root, two)

    const page = await worker.request('log.page', { root: two, filter: {}, skip: 0 })
    assert.equal(page.commits.length, 3)

    const again = await worker.request('repo.resolve', { root: two, container: folder })
    assert.equal(again.ok && again.repo.root, two)
    assert.equal(again.ok && again.children?.length, 2)

    assert.deepEqual(await worker.request('tab.open', { root: two, container: folder }), { ok: true })
    assert.deepEqual(JSON.parse(readFileSync(join(folder, main.ANCHOR), 'utf8')), { root: two, workspaceId: 'ws', container: folder })
    assert.ok(!existsSync(join(two, '.git', 'info', 'exclude')) || !/mgitlog/.test(readFileSync(join(two, '.git', 'info', 'exclude'), 'utf8')))
    await worker.deactivate()
  } finally {
    for (const dir of [folder, one, two]) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('a folder workspace without repositories says so', async () => {
  const folder = realpathSync.native(mkdtempSync(join(tmpdir(), 'multi-git-empty-')))
  try {
    const worker = await mountWorker(main, {
      host: mockHost({
        results: {
          'workspace.readContext': { branch: '', displayName: 'empty', terminals: [] },
          'workspace.list': { workspaces: [{ id: 'e', kind: 'folder', name: 'empty', path: folder, branch: null, hostId: null }], truncated: false }
        }
      })
    })
    const resolved = await worker.request('repo.resolve', {})
    assert.equal(resolved.ok, false)
    assert.match(resolved.ok ? '' : resolved.reason, /not a Git repository and holds none/)
    await worker.deactivate()
  } finally {
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('a workspace that only exists on a remote host is reported as unsupported', async () => {
  const worker = await mountWorker(main, {
    host: mockHost({
      results: {
        'workspace.readContext': { branch: 'main', displayName: 'demo', terminals: [] },
        'workspace.list': {
          workspaces: [{ id: 'r', kind: 'worktree', name: 'demo', path: '/home/me/demo', branch: 'main', hostId: 'ssh-1' }],
          truncated: false
        }
      }
    })
  })
  const resolved = await worker.request('repo.resolve', {})
  assert.equal(resolved.ok, false)
  assert.match(resolved.ok ? '' : resolved.reason, /Remote workspaces/)
  await worker.deactivate()
})

test('same-named workspaces are told apart by terminal titles, then by a previous choice', () => {
  const a = realpathSync.native(mkdtempSync(join(tmpdir(), 'git-log-a-')))
  const b = realpathSync.native(mkdtempSync(join(tmpdir(), 'git-log-b-')))
  mkdirSync(`${a}-sibling`)
  try {
    const list = [
      { id: 'a', name: 'main', path: a.replace(/\\/g, '/'), branch: 'main', hostId: 'local' },
      { id: 'a2', name: 'main', path: `${a}-sibling`, branch: 'main', hostId: 'local' },
      { id: 'b', name: 'main', path: b, branch: 'main', hostId: 'local' },
      { id: 'other', name: 'main', path: b, branch: 'feature', hostId: 'local' }
    ]
    const msys = (p: string) => p.replace(/\\/g, '/').replace(/^([A-Za-z]):/, (_m, d: string) => `/${d.toLowerCase()}`)
    const context = (title: string) => ({ branch: 'main', displayName: 'main', terminals: [{ id: 't', title }] })

    assert.deepEqual(matchWorkspace(context(`MINGW64:${msys(b)}`), list), { workspace: list[2] })
    assert.deepEqual(matchWorkspace(context(`pwsh ${a}`), list), { workspace: list[0] })
    const unclear = matchWorkspace(context('Copilot'), list)
    assert.ok(unclear && 'ambiguous' in unclear)
    assert.deepEqual(unclear.ambiguous.map((w) => w.id), ['a', 'a2', 'b'])
    assert.deepEqual(matchWorkspace(context('Copilot'), list, 'b'), { workspace: list[2] })
    // Orca's own workspace id wins over titles and over a previous choice.
    const withId = { ...context(`pwsh ${a}`), workspaceId: 'a2' }
    assert.deepEqual(matchWorkspace(withId, list, 'b'), { workspace: list[1] })
  } finally {
    rmSync(a, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    rmSync(`${a}-sibling`, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    rmSync(b, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('terminal titles from a WSL shell name WSL workspaces by their Linux path', () => {
  const repo = '//wsl.localhost/ubuntu/home/me/xerox/tnr-auto'
  assert.ok(mentions('me@pc: ~/xerox/tnr-auto', repo))
  assert.ok(mentions('me@pc: /home/me/xerox/tnr-auto', repo))
  assert.ok(mentions('vim', '//wsl$/ubuntu/home/me/xerox/tnr-auto') === false)
  assert.ok(!mentions('me@pc: ~/xerox/tnr-auto-2', repo))
})