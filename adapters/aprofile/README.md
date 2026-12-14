# aprofile export adapter

`corgi-refresh` is the [aprofile](https://github.com/rhuss/aprofile) export target adapter for
Corgi: it reads aprofile's export document on stdin, translates it into Corgi's machine-wide
account inventory and pipes it to `corgi account refresh -i - --readonly aprofile`. The
launcher then lists your aprofile profiles, each starting through its wrapper, with one row
per flavor (started with `APROFILE_FLAVOR`, so the wrapper applies the flavor's model and
effort). aprofile runs it automatically after every profile change; it never knows Corgi's
format, and this adapter never runs aprofile.

Requires `jq` and a corgi build with [tals/corgi#273](https://github.com/tals/corgi/pull/273)
and [#285](https://github.com/tals/corgi/pull/285) (any build from upstream/main after
2026-12-12; `--readonly` is the flag that needs #285).

## Install

Configure the target in aprofile's settings (`~/.config/aprofile/settings.yaml`), pointing at
this script's absolute path:

```yaml
exports:
  corgi:
    - /path/to/corgi-extensions/adapters/aprofile/corgi-refresh
```

Mark the profiles you want in the launcher (the flag sets the complete list):

```sh
aprofile edit claude/work --export-to corgi
aprofile sync
```

`aprofile export corgi` prints what would be sent; `aprofile doctor` reports a marked profile
without a settings entry.

## Behavior

- Profiles of harnesses Corgi has no sign-in for (today opencode) are skipped, so one profile
  can never get the whole inventory rejected. Every other marked profile becomes an account
  keyed `<harness>/<name>`, its label, its wrapper as the absolute command, its yolo, and one
  launch per flavor with the flavor's label and effective yolo.
- Accounts whose `dir` is not an aprofile profile folder are copied over unchanged, so a push
  never drops what others registered; a hand-registered account for an aprofile folder is
  replaced by the profile's own entry, so the folder never appears twice.
- The push uses `--readonly aprofile`, so Corgi never writes `accounts.json` (including its
  model auto-upgrades; not that this adapter sends models). Manage agents shows a notice
  naming aprofile; its override button unlocks Corgi edits until the next push.
- The adapter keeps its own state under `$XDG_STATE_HOME/corgi-extensions/`: the record of
  the last push (`last-push.corgi.json`) and the profile dirs it owns (`owned.json`). When
  Corgi's `accounts.json` differs from the last-push record (you used the override and edited
  there), the next push prints what it would overwrite, names the `aprofile edit`/
  `aprofile flavor` command that would adopt the change, and refuses. `corgi-refresh --force`
  pushes anyway after printing the same diff; that is also the repair path after a first
  install or a Corgi reset. The owned-dirs record is what makes unmarking a profile remove
  its account: omission from the document means removal, across pushes.
- Exits quietly when `corgi` is not installed, so aprofile on another machine without Corgi
  stays silent.
