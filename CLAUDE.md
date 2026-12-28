# Morrow

A class timetable for one class, on Cloudflare Workers with a D1 database, in production and used every day. Allen owns this repository and the Cloudflare account. The design is in [design.md](design.md); change it in the same commit as the look.

## Working here

- `npm run test-site` runs the app on this machine with its own empty database and test accounts at `/test-login`. It never touches production.
- CI checks the dependency allowlist, `npm audit`, strict TypeScript typechecking, `node:test` unit tests, Next.js static export, and Worker bundle size (no separate linter is configured). `server/` is the secondary bot and holds its own tests. It runs elsewhere, but CI has a parallel `server` job (Node 24: dependency allowlist, `npm ci`, audit, tests), so changes there are checked too; run `npm run test:server` locally when touching it.
- No label wraps by itself. Shorten the words until they fit at 320 px.

## Deploying

Allen's site has real members and data, so a deploy waits for Jonathan's yes for that one deploy. Every `wrangler` command below needs the token in front of it, as in the first one.

The API token is in the macOS Keychain of Jonathan's Mac, under the name `Allen-Cloudflare-API-Token`. Read it only inside the command that uses it, so it never reaches a file, a log or a conversation:

```sh
CLOUDFLARE_API_TOKEN="$(security find-generic-password -s Allen-Cloudflare-API-Token -w)" npx wrangler whoami
```

1. Start from the newest `main`, with CI green.
2. Back up the database to a folder outside the repository, because it holds names: `npx wrangler d1 export morrow-db --remote --output <file>`.
3. When there are new files in `migrations/`, read them first: `npx wrangler d1 migrations list morrow-db --remote`, then `apply`. Tell Allen before changing the database.
4. `npm run build:web`, then `npm run deploy`.
5. Open the site, sign in, and check the timetable. To go back: `npx wrangler rollback`.
