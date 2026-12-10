# Deploying anabaptistarts.com

The site runs on Cloudflare Workers. The database is D1 and uploads are in R2. The code lives on GitHub. Nothing depends on Codex, Vercel or Supabase.

## What lives where

| Piece | Where | Name |
|---|---|---|
| Code | GitHub | `Finesse-Web-Solutions/anabaptistperspectives` |
| Worker (the site) | Cloudflare Workers | `anabaptist-perspectives` |
| Database | Cloudflare D1 | `anabaptist-perspectives` (binding `DB`) |
| Uploads | Cloudflare R2 | `anabaptist-perspectives-media` (binding `BUCKET`) |
| Domain | Cloudflare zone `anabaptistarts.com` | Attached to the Worker as a custom domain |
| Secrets | Worker secrets | `BETTER_AUTH_SECRET`, `ADMIN_EMAILS`, `ADMIN_SETUP_TOKEN_HASH`, `ADMIN_SETUP_EXPIRES` |

All of it is set up in `wrangler.production.jsonc`. The other two Wrangler files (`wrangler.jsonc`, `wrangler.preview.jsonc`) are for local development only.

Imported episode and essay images stay on `media.anabaptistperspectives.org`. Audio stays on Captivate and video on YouTube.

## Deploy a change

Sign in once with `npx wrangler login`, using the Cloudflare account that owns the Worker. Then:

```bash
npm ci
npm run check
npx wrangler deploy --config wrangler.production.jsonc
```

`npm run check` builds the Worker into `dist/` and type-checks it. `wrangler deploy` uploads `dist/server/index.js` and goes live in a few seconds. Roll back with `npx wrangler rollback --config wrangler.production.jsonc`.

## Database migrations

Migrations are in `drizzle/` and are additive only. Never edit one that has been applied. Apply new ones before deploying code that needs them:

```bash
npx wrangler d1 migrations apply DB --remote --config wrangler.production.jsonc
```

## Secrets

Set or change a secret with `npx wrangler secret put NAME --config wrangler.production.jsonc`. Keep `BETTER_AUTH_SECRET` the same across deploys; changing it signs everyone out.

- `ADMIN_EMAILS`: comma-separated list of the addresses allowed to sign in to Studio. The first one is the account the setup link creates.
- `ADMIN_SETUP_TOKEN_HASH` and `ADMIN_SETUP_EXPIRES`: the one-time setup link. To issue a new link, generate a random token of at least 32 bytes, store only its SHA-256 hex digest in `ADMIN_SETUP_TOKEN_HASH`, set `ADMIN_SETUP_EXPIRES` to an ISO time a few days out, and send the person `https://anabaptistarts.com/admin/setup#token=<token>`. Each link works once, and only while no account exists for that email.

Never commit a raw token, password or recovery code.

## Backups

```bash
npx wrangler d1 export anabaptist-perspectives --remote --output backup.sql --config wrangler.production.jsonc
```

R2 uploads can be copied with `npx wrangler r2 object get` or any S3-compatible tool using an R2 API token.

## Handing the site over

Everything above can move to another owner without changing code:

1. **GitHub:** transfer the repository (Settings > Transfer ownership).
2. **Domain:** move the `anabaptistarts.com` zone to the new owner's Cloudflare account. If the domain is registered at Cloudflare Registrar, transfer the registration too.
3. **Data:** in the new account, create a D1 database and an R2 bucket, put their names and IDs in `wrangler.production.jsonc`, apply the migrations, then load a D1 export (`wrangler d1 execute --remote --file backup.sql`) and copy the R2 objects.
4. **Worker:** deploy from the new account, set fresh secrets, and attach the custom domain (the `routes` entry in `wrangler.production.jsonc` does this on deploy).
5. **Clean up:** delete the old Worker, database and bucket from the previous account.

## Search engines

The site sends `noindex, nofollow` on every page while it is a review copy (`src/routes/__root.tsx`). Remove that before launch.
