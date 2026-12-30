# Morrow (Antigravity / Gemini Instructions)

Read and follow [CLAUDE.md](CLAUDE.md) and [design.md](design.md) before making any changes. They are the single source of truth for Morrow's architecture, supply-chain rules, design restraint, commit format, and deployment safeguards.

## Cloud / Antigravity-Specific Checks

- **Verify git author before committing**: Cloud VMs may fall back to `/etc/gitconfig` (`Antigravity <noreply@github.com>`), which GitHub renders as `@web-flow`. Run `gh auth status` and verify `git config user.name` and `git config user.email` before creating commits so `Author` is not `noreply@github.com`.
- **Confirm `Co-Authored-By` before committing**: Ask Jonathan which model name to place in the `Co-Authored-By:` trailer when presenting the commit draft.
- **Respect shared `main` auto-deploy**: Never commit, push, or force-push without Jonathan's explicit approval. Always run `git fetch origin`, rebase onto the latest `origin/main` if Allen pushed new commits, re-run verification checks, and compare local `HEAD` with `origin/main` after pushing.
