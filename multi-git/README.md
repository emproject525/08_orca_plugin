# Multi Git for Orca

A personal fork of [Git Log for Orca](https://github.com/emamalet/Orca-git-log-panel) by Emilien
MAMALET, for **folder workspaces that hold several Git repositories**, such as a folder of
symlinks to related projects.

The commit graph, branch tree, filters, details pane, diff viewer and history rewriting (squash,
fixup, reword, interactive rebase, cherry-pick, revert, reset, push) all come from Git Log; see
[its README](https://github.com/emamalet/Orca-git-log-panel#readme) for how they work. This
document only covers what Multi Git changes.

## What Multi Git changes

- **Child repository picker.** When the focused workspace is not a Git repository, the panel
  searches the folders below it (following symlinks; hidden, `node_modules` and build folders are
  skipped) and shows a repository dropdown at the left of the toolbar. The last pick is remembered
  per folder, and an editor tab opened from the panel keeps the dropdown.
- **Click to preview a diff.** A single click on a changed file shows its diff in one reused
  preview tab; clicking another file replaces that tab's content. A double-click (or Enter) opens
  the file in a tab of its own, as before. The clicked file stays highlighted.
- **Uncommitted changes.** A Changes chip next to the branch chip counts the files with
  uncommitted changes. Click it to list them in the details pane, Unstaged (untracked files
  included) and Staged, as folder trees; click a file to preview its diff, double-click to keep it
  in a tab. It only shows the changes: stage and commit in Orca or a terminal.
- **Follows the focused workspace by id.** The panel finds the focused workspace by the id Orca
  gives it, so switching between workspaces that share a name and branch (several repositories all
  called "main" on branch main) shows the right repository.
- **No Date filter.** The toolbar keeps the text, Branch, User and Paths filters.
- **Tab files stay out of the way.** The small files behind diff and log tabs live in the
  workspace's `.orca-multi-git/` folder, which gets a `.ignore` so Orca's file and text search skip
  it (also outside Git repositories). Only the most recent pinned diff tab files are kept.
- **Own names.** Plugin id `multi-git`, panel "Multi Git", file types `.mgitlog` and `.mgitdiff`,
  so it can be installed next to Git Log.

## Settings

| Setting | Default | What it does |
| --- | --- | --- |
| Child repository search depth | 2 | How many folder levels below a non-Git workspace are searched for repositories (1–4). |
| Diff tab files kept | 10 | How many double-click diff tab files are kept in `.orca-multi-git/`; older ones are deleted. The preview file is always kept. |
| Git executable | `git` | From Git Log. |
| Commits per page | 300 | From Git Log. |

## Install

```sh
# from GitHub
orca plugin install https://github.com/emproject525/08_orca_plugin/tree/main/multi-git

# from a checkout, as a development plugin (edits apply without reinstalling)
orca plugin dev load ./multi-git
```

The plugin runs `git` on your machine, so Orca asks you to approve it.

## Development

```sh
node scripts/check-release.mjs   # version and CHANGELOG are in step
orca plugin validate .
orca plugin test .
```

## License

MIT, see [LICENSE](LICENSE). Based on Git Log for Orca, © 2026 Emilien MAMALET; changes
© 2026 emproject525. The icon (a pixel-art "M") was made for Multi Git.
