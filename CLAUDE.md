# Morrow

A class timetable for one class, on Cloudflare Workers with a D1 database, in production and used every day. Allen owns this repository and the Cloudflare account. The design is in [design.md](design.md); change it in the same commit as the look.

## Working here

- `npm run test-site` runs the app on this machine with its own empty database and test accounts at `/test-login`. It never touches production.
- CI checks the dependency allowlist, `npm audit`, strict TypeScript typechecking, `node:test` unit tests, Next.js static export, and Worker bundle size (no separate linter is configured). `server/` is the secondary bot and holds its own tests. It runs elsewhere, but CI has a parallel `server` job (Node 24: dependency allowlist, `npm ci`, audit, tests), so changes there are checked too; run `npm run test:server` locally when touching it.
- No label wraps by itself. Shorten the words until they fit at 320 px.
- Run the local checks before committing: `node scripts/check-deps.mjs`, `npm run typecheck`, `npm run typecheck:web`, `npm test`, `npm run build:web`, and `npm run check:bundle` (plus `npm run test:server` when touching `server/`).
- **Supply chain**: Prefer native TypeScript, CSS, SVG, and Web APIs over adding third-party packages (e.g., native SVG + WAAPI for Mo instead of Lottie or Rive WASM). Discuss provenance, license, and risk before introducing any new dependency. Keep `.npmrc` (`ignore-scripts=true`, `save-exact=true`) and strict SHA-256 CSP intact (never add `'unsafe-eval'` or `'wasm-unsafe-eval'`). Never commit keys, passwords, or tokens.
- **Design restraint and layout**: Favor surgical refinement over ground-up rewrites, and avoid visual clutter or gratuitous animation. Verify Apple HIG fundamentals (optical vs. geometric centering, concentric radii, >= 44 px touch targets, safe areas, >= 4.5:1 contrast in light and dark modes) across phone, tablet (portrait and landscape), and desktop viewports. Animate only `transform` and `opacity` and respect `prefers-reduced-motion`.
- **LINE Flex cards and AI replies**: Build Flex cards through `worker/src/services/lineFlexTheme.ts` (`mega` size, explicit surfaces, clean zh-TW line wrapping without orphan characters, omit internal group IDs outside `/群組ID`). Restrict AI Q&A cards to pre-designed templates with whitelisted CTAs (never let an LLM output raw Flex JSON), keep unmentioned passive group replies as plain text, and never send raw chain-of-thought (`thoughts`) to LINE groups.

## Committing

- Draft the commit plan and messages for Jonathan's approval before running `git commit` or `git push`.
- Keep one complete matter per commit and split unrelated changes. Update `design.md` in the same commit as visual or motion changes.
- **Title**: One of `Feat:`, `Fix:`, `Docs:`, `Test:`, or `Chore:` followed by one English sentence (at most 72 characters, no trailing period, no brackets) describing what is different after the change, not which files changed.
- **Body**: English, lines at most 72 characters. Start with one sentence stating what the change means for users or maintainers, then a blank line, then one line per change starting with `Added`, `Fixed`, `Changed`, `Corrected`, or `Removed`.
- **Trailer**: End with a blank line and a single `Co-Authored-By:` line; confirm the model name with Jonathan before committing.
- **Sync and safety**: Run `git fetch origin` before pushing and rebase cleanly onto the latest `origin/main` if new commits arrived (re-running checks afterward). Never force-push without explicit approval. After pushing, compare local `HEAD` and `origin/main` to verify they match.

## Deploying

Allen's site has real members and data, so waiting for Jonathan's yes for a deploy means getting confirmation before merging or pushing to `main`.

Merging or pushing to `main` triggers `.github/workflows/deploy.yml`, which runs checks, applies pending migrations with `npm run db:migrate:remote`, deploys the Cloudflare Worker and static assets, and runs `npm run verify:deploy`. Changes in `server/` merged to `main` also trigger an automatic Render redeploy (`smartreminder-cwaw.onrender.com`).

When a change adds files in `migrations/`, read them first, tell Allen, and back up D1 from Jonathan's Mac **before** merging to `main`, because `deploy.yml` applies remote migrations automatically on merge.

### Backups, manual deploys, and rollbacks

Every `wrangler` command below needs the token in front of it, as in the first one. The API token is in the macOS Keychain of Jonathan's Mac, under the name `Allen-Cloudflare-API-Token`. Read it only inside the command that uses it, so it never reaches a file, a log or a conversation:

```sh
CLOUDFLARE_API_TOKEN="$(security find-generic-password -s Allen-Cloudflare-API-Token -w)" npx wrangler whoami
```

1. Back up the database to a folder outside the repository, because it holds names: `npx wrangler d1 export morrow-db --remote --output <file>`.
2. Check or apply remote migrations manually when needed: `npx wrangler d1 migrations list morrow-db --remote`, then `apply`. Tell Allen before changing the database.
3. For a manual deploy from the newest green `main`: `npm run build:web`, then `npm run deploy`.
4. Open the site, sign in, and check the timetable. For an emergency rollback: `npx wrangler rollback`.
