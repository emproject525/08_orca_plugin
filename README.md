# Orca plugins

Custom [Orca](https://www.onorca.dev) plugins. Each folder is one plugin with its own
`orca-plugin.json`.

| Plugin | Folder | Description |
| --- | --- | --- |
| Multi Git | [`multi-git/`](multi-git/) | Git log for folder workspaces holding several repositories: child repository picker, commit graph, changed files as a folder tree, click-to-preview diffs. |

## Install a plugin from this repository

```sh
# straight from GitHub (pinned to the commit it installs)
orca plugin install https://github.com/emproject525/08_orca_plugin/tree/main/multi-git

# local checkout
orca plugin install ./multi-git

# development (code edits apply without reinstalling)
orca plugin dev load ./multi-git
```
