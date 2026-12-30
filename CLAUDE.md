# Morrow

A class timetable for one class, on Cloudflare Workers with a D1 database, in production and used every day. Allen owns this repository and the Cloudflare account. The design is in [design.md](design.md); change it in the same commit as the look.

## Working here

- `npm run test-site` runs the app on this machine with its own empty database and test accounts at `/test-login`. It never touches production.
- CI checks the dependency allowlist, `npm audit`, strict TypeScript typechecking, `node:test` unit tests, Next.js static export, and Worker bundle size (no separate linter is configured). `server/` is the secondary bot and holds its own tests. It runs elsewhere, but CI has a parallel `server` job (Node 24: dependency allowlist, `npm ci`, audit, tests), so changes there are checked too; run `npm run test:server` locally when touching it.
- No label wraps by itself. Shorten the words until they fit at 320 px.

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
