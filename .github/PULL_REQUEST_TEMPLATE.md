## Change

Describe the resulting behavior and why it is needed.

Related issue, if any:

For a suspected security vulnerability, follow the security reporting policy in
`.github/SECURITY.md` before opening a public pull request.

## Verification

For a bug fix, give reproduction steps and the result after the change. List the checks run,
the operating system, and any failures or checks you could not run.

- Windows: the full `scripts/check.py` check, or `scripts/check.py --since origin/main` for a
  change only under `frontend/` or `docs/` or to a root `.md` file. Name any test reported as
  flaky.
- Linux: `scripts/linux_check.py` in Docker, with `--suite package` or `--suite compile` for
  installer or compilation changes.
- Changes under `desktop/`: the Linux check's `desktop` suite. The Windows desktop e2e runs before
  a release (CONTRIBUTING.md, "Release a version").
- Documentation alone: the checks `AGENTS.md`, "Repository rules", names for it, in place of the
  Windows and Linux lines above.
- From the Project Owner's own sessions: the head commit that was reviewed, the fresh session's
  verdict on it, and each check's exit code on that commit.

See `AGENTS.md` for the commands. Update the documentation that describes any changed behavior.
Remove tokens, API keys, private paths, notes and conversation content from evidence.

## Contribution rights

- [ ] Third-party material, its licenses and any restrictions are identified.
- [ ] Each external rights holder has posted the acceptance required by CONTRIBUTING.md for the
      current head commit, or an authorized representative covers those rights.

Ticking these boxes does not accept the CLA; post the acceptance comment described in
CONTRIBUTING.md.

Acceptance comment links, or explanation that this is the Project Owner's own work:
