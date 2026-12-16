# Instructions for AI coding agents

Multi Git, an Orca plugin (see `orca-plugin.json`) forked from emamalet/Orca-git-log-panel (MIT;
keep the original copyright line in `LICENSE`). A `trusted-worker` in `src/worker/` runs `git`;
the UI in `src/ui/` is vanilla TypeScript with no build step. The plugin lives in the `multi-git/`
folder of a repository that collects several plugins: run the commands below from this folder.

## Mandatory for every change that will reach `main`

1. Bump `version` in **both** `orca-plugin.json` and `package.json` to the same, greater value
   (patch = fix, minor = feature, major = breaking change).
2. Add a new entry at the **top** of `CHANGELOG.md`: `## X.Y.Z — YYYY-MM-DD`, a blank line, then
   one English paragraph describing the change for users.
3. Describe user-visible changes in `README.md`, which covers only what Multi Git changes; the
   features inherited from Git Log are documented upstream.

## Before finishing

```sh
node scripts/check-release.mjs   # must print "Release check OK"
orca plugin validate .
orca plugin test .
```

Keep the plugin free of runtime dependencies and keep changes focused.
