# Payload Website Template

This is the official [Payload Website Template](https://github.com/payloadcms/payload/blob/3.x/templates/website). Use it to power websites, blogs, or portfolios from small to enterprise. This repo includes a fully-working backend, enterprise-grade admin panel, and a beautifully designed, production-ready website.

This template is right for you if you are working on:

- A personal or enterprise-grade website, blog, or portfolio
- A content publishing platform with a fully featured publication workflow
- Exploring the capabilities of Payload

Core features:

- [Pre-configured Payload Config](#how-it-works)
- [Authentication](#users-authentication)
- [Access Control](#access-control)
- [Layout Builder](#layout-builder)
- [Draft Preview](#draft-preview)
- [Live Preview](#live-preview)
- [On-demand Revalidation](#on-demand-revalidation)
- [SEO](#seo)
- [Redirects](#redirects)
- [Jobs and Scheduled Publishing](#jobs-and-scheduled-publish)
- [Website](#website)

## Quick Start

To spin up this example locally, follow these steps:

### Clone

If you have not done so already, you need to have standalone copy of this repo on your machine. If you've already cloned this repo, skip to [Development](#development).

Use the `create-payload-app` CLI to clone this template directly to your machine:

```bash
pnpx create-payload-app my-project -t website
```

### Development

1. First [clone the repo](#clone) if you have not done so already
1. `cd my-project && cp .env.example .env` to copy the example environment variables
1. `pnpm install && pnpm dev` to install dependencies and start the dev server
1. open `http://localhost:3000` to open the app in your browser

That's it! Changes made in `./src` will be reflected in your app. Follow the on-screen instructions to login and create your first admin user. Then check out [Production](#production) once you're ready to build and serve your app, and [Deployment](#deployment) when you're ready to go live.

## How it works

The Payload config is tailored specifically to the needs of most websites. It is pre-configured in the following ways:

### Collections

See the [Collections](https://payloadcms.com/docs/configuration/collections) docs for details on how to extend this functionality.

- #### Users (Authentication)

  Users are auth-enabled collections that have access to the admin panel and unpublished content. See [Access Control](#access-control) for more details.

  For additional help, see the official [Auth Example](https://github.com/payloadcms/payload/tree/3.x/examples/auth) or the [Authentication](https://payloadcms.com/docs/authentication/overview#authentication-overview) docs.

- #### Pages

  All pages are layout builder enabled so you can generate unique layouts for each page using layout-building blocks, see [Layout Builder](#layout-builder) for more details. Pages are also draft-enabled so you can preview them before publishing them to your website, see [Draft Preview](#draft-preview) for more details.

- #### Media

  This is the uploads enabled collection used by pages and projects to contain media like images, videos, downloads, and other assets. It features pre-configured sizes, focal point and manual resizing to help you manage your pictures.

- #### Projects

  The work and project entries rendered on the homepage. Each entry's optional **URL** field is an absolute `http://` or `https://` address; when set, the corresponding **Selected work** card links to it in a new tab, and when empty the card stays static.

- #### Experience

  The experience timeline rendered on the homepage.

### Globals

See the [Globals](https://payloadcms.com/docs/configuration/globals) docs for details on how to extend this functionality.

- `Header`

  The data required by the header on your front-end like nav links.

- `Footer`

  Same as above but for the footer of your site.

## Access control

Basic access control is setup to limit access to various content based based on publishing status.

- `users`: Users can access the admin panel and create or edit content.
- `pages`: Everyone can access published pages, but only users can create, update, or delete them.

For more details on how to extend this functionality, see the [Payload Access Control](https://payloadcms.com/docs/access-control/overview#access-control) docs.

## Admin two-factor authentication

The admin login accepts an authenticator app (TOTP, RFC 6238) as an optional
second step. A user without an enrolment signs in exactly as before; a user who
has enrolled must present a current six-digit code, or one of their recovery
codes, in the same request as the password. The check runs in
`users.hooks.beforeLogin`, after the password is verified and before Payload
signs a token, so there is no half-authenticated session to use against the REST
or GraphQL API. API-key requests (the notification bot) do not use the local
strategy and are unaffected. Because GraphQL's login mutation has no field for
the code, an enrolled user signs in through the admin or `POST
/api/users/login` with `{ "email", "password", "totp" }`.

### Enrolling

Open `/admin/totp` from the sidebar (or visit it directly) and choose **Set up
authenticator**. The page shows a QR code and a manual key, both generated for
that user; enter the current code to turn the factor on, then save the ten
recovery codes it shows. The codes are displayed once — only salted hashes are
stored. Replacing the recovery codes or turning the factor off requires a
current **authenticator** code, so neither a stolen open session nor a stolen
unused recovery code can remove the factor. Recovery codes are accepted at login
only; a management action refuses one before verifying it, so trying does not
burn the code. Someone who has lost their authenticator signs in with a recovery
code and then uses the break-glass switch or the clear command below.

The authenticator secret leaves the server exactly once, in the setup response
to the user who is enrolling. It is stored encrypted with AES-256-GCM (key
derived with HKDF from `TOTP_ENCRYPTION_KEY`, or from `PAYLOAD_SECRET` when that
is unset), the two collections that hold it (`totp-credentials`,
`totp-recovery-codes`) refuse every REST and GraphQL operation and are hidden in
the admin, and no handler logs a secret or a code. Changing the key material in
use makes stored secrets unreadable; the remedy is the clear command below and
re-enrolment.

### Rate limiting

`/api/users/login` keeps its existing per-address limit (ten attempts per ten
minutes, shared through MongoDB; see `src/proxy.ts`). Wrong authenticator or
recovery codes additionally count against the account: after the collection's
`maxLoginAttempts` (Payload's default is five) the second factor locks for its
`lockTime` (ten minutes by default), and even a correct code is refused until
the lock expires. A correct code clears the count. A wrong code is answered with
401 like a wrong password, and the failed attempt is written outside the login
transaction so a rolled-back login cannot erase it.

### Break-glass: never locked out

Two independent escapes exist. Use them for a lost phone, a lost recovery-code
sheet, or to bootstrap the first admin when `TOTP_REQUIRED` is on.

1. **Login-boundary switch.** Set `TOTP_BREAK_GLASS=1` on the CMS and restart
   it. Every login then skips the second factor (an enrolled user's password is
   enough) and each skipped login writes a `[totp] break-glass active …` warning
   with the user id, so the window is auditable in the log. Stored enrolments
   are untouched; unset the variable and restart to restore the factor. Only the
   exact value `1` enables it.

2. **Clear one user's factor.** `scripts/clear-totp.mjs` is plain Node and
   talks to MongoDB directly, so it works in the production image. Run it
   inside the container, which already carries the same database environment
   variables as the CMS:

   ```bash
   # dry run: shows the enrolment and any password lock
   podman exec rossmoney-cms node /app/payload-cms/scripts/clear-totp.mjs --email admin@example.com
   # delete it, and clear Payload's password lockout for that account
   podman exec rossmoney-cms node /app/payload-cms/scripts/clear-totp.mjs --email admin@example.com --apply
   # or select by document id
   podman exec rossmoney-cms node /app/payload-cms/scripts/clear-totp.mjs --id 665f00000000000000000000 --apply
   ```

   From a development checkout the same script is
   `pnpm --filter payload-cms run clear:totp -- --email admin@example.com`.
   `clear:totp:payload` runs the older `scripts/clear-totp.ts`, which loads the
   Payload config through tsx and therefore needs `next`. It is useful while
   developing the hooks, but it **cannot run in the production image**: the
   Next.js standalone output prunes `next`, so it fails with
   `ERR_MODULE_NOT_FOUND: .../next/cache`. Use the `.mjs` command there.

   The command removes the encrypted secret, the replay and failure counters,
   and every recovery code. It is a dry run unless `--apply` is passed and is
   safe to run more than once. Restart is not needed.

### Requiring the second factor for everyone

Set `TOTP_REQUIRED=1` to refuse a password login from any user without a
confirmed enrolment. It is **off** in this change. Enrol users first, or
bootstrap with `TOTP_BREAK_GLASS=1`, sign in, enrol at `/admin/totp`, then remove
the break-glass value and restart.

| Variable | Effect |
| --- | --- |
| `TOTP_ENCRYPTION_KEY` | Key material for the encrypted secret. `openssl rand -base64 32`. Optional; falls back to `PAYLOAD_SECRET`. Changing it orphans existing enrolments. |
| `TOTP_ISSUER` | Name shown in authenticator apps. Defaults to `Ross Money CMS`. |
| `TOTP_BREAK_GLASS` | `1` disables the second factor at login (logged per use). Unset in normal operation. |
| `TOTP_REQUIRED` | `1` refuses logins without an enrolment. Unset in normal operation. |

What is deliberately not included: passkeys/WebAuthn, "remember this device",
and SMS. Recovery codes are the only backup factor, and they only sign you in —
they cannot replace the codes or turn the factor off. A lost authenticator is
therefore handled by the break-glass switch or the CLI clear command, not from
inside the session a recovery code opens.

Two paths are worth knowing about because they cannot carry the code:

- Payload's bundled "forgot password" screen resets the password and then runs
  the same `beforeLogin` hook, so an enrolled user cannot complete it without a
  code. Use `TOTP_BREAK_GLASS=1` for that reset, or clear the factor with the CLI
  and re-enrol afterwards. This is fail-closed on purpose: the mailbox alone must
  not produce a session that skips the second factor.
- API keys are a machine credential and do not pass through the local login
  strategy, so they are not gated by TOTP. The notification bot's key keeps
  working; revoke it if it is ever exposed.

## Layout Builder

Create unique page layouts for any type of content using a powerful layout builder. This template comes pre-configured with the following layout building blocks:

- Hero
- Content
- Media
- Call To Action
- Archive

Each block is fully designed and built into the front-end website that comes with this template. See [Website](#website) for more details.

## Lexical editor

A deep editorial experience that allows complete freedom to focus just on writing content without breaking out of the flow with support for Payload blocks, media, links and other features provided out of the box. See [Lexical](https://payloadcms.com/docs/rich-text/overview) docs.

## Draft Preview

All pages are draft-enabled so you can preview them before publishing them to your website. To do this, pages use [Versions](https://payloadcms.com/docs/configuration/collections#versions) with `drafts` set to `true`. This means that when you create a new page, it will be saved as a draft and will not be visible on your website until you publish it. This also means that you can preview your draft before publishing it to your website. To do this, we automatically format a custom URL which redirects to your front-end to securely fetch the draft version of your content.

Since the front-end of this template is statically generated, this also means that pages will need to be regenerated as changes are made to published documents. To do this, we use an `afterChange` hook to regenerate the front-end when a document has changed and its `_status` is `published`.

For more details on how to extend this functionality, see the official [Draft Preview Example](https://github.com/payloadcms/payload/tree/3.x/examples/draft-preview).

## Live preview

In addition to draft previews you can also enable live preview to view your end resulting page as you're editing content with full support for SSR rendering. See [Live preview docs](https://payloadcms.com/docs/live-preview/overview) for more details.

## On-demand Revalidation

We've added hooks to collections and globals so that all of your pages, footer, or header changes will automatically be updated in the frontend via on-demand revalidation supported by Nextjs.

> Note: if an image has been changed, for example it's been cropped, you will need to republish the page it's used on in order to be able to revalidate the Nextjs image cache.

## SEO

This template comes pre-configured with the official [Payload SEO Plugin](https://payloadcms.com/docs/plugins/seo) for complete SEO control from the admin panel. All SEO data is fully integrated into the front-end website that comes with this template. See [Website](#website) for more details.

## Redirects

If you are migrating an existing site or moving content to a new URL, you can use the `redirects` collection to create a proper redirect from old URLs to new ones. This will ensure that proper request status codes are returned to search engines and that your users are not left with a broken link. This template comes pre-configured with the official [Payload Redirects Plugin](https://payloadcms.com/docs/plugins/redirects) for complete redirect control from the admin panel. All redirects are fully integrated into the front-end website that comes with this template. See [Website](#website) for more details.

## Jobs and Scheduled Publish

We have configured [Scheduled Publish](https://payloadcms.com/docs/versions/drafts#scheduled-publish) which uses the [jobs queue](https://payloadcms.com/docs/jobs-queue/jobs) in order to publish or unpublish your content on a scheduled time. The tasks are run on a cron schedule and can also be run as a separate instance if needed.

> Note: When deployed on Vercel, depending on the plan tier, you may be limited to daily cron only.

## Website

This template includes a beautifully designed, production-ready front-end built with the [Next.js App Router](https://nextjs.org), served right alongside your Payload app in a instance. This makes it so that you can deploy both your backend and website where you need it.

Core features:

- [Next.js App Router](https://nextjs.org)
- [TypeScript](https://www.typescriptlang.org)
- [React Hook Form](https://react-hook-form.com)
- [Payload Admin Bar](https://github.com/payloadcms/payload/tree/3.x/packages/admin-bar)
- [TailwindCSS styling](https://tailwindcss.com/)
- [shadcn/ui components](https://ui.shadcn.com/)
- User Accounts and Authentication
- Publication workflow
- Dark mode
- Pre-made layout building blocks
- SEO
- Redirects
- Live preview

### Cache

Although Next.js includes a robust set of caching strategies out of the box, Payload Cloud proxies and caches all files through Cloudflare using the [Official Cloud Plugin](https://www.npmjs.com/package/@payloadcms/payload-cloud). This means that Next.js caching is not needed and is disabled by default. If you are hosting your app outside of Payload Cloud, you can easily reenable the Next.js caching mechanisms by removing the `no-store` directive from all fetch requests in `./src/app/_api` and then removing all instances of `export const dynamic = 'force-dynamic'` from pages files, such as `./src/app/(pages)/[slug]/page.tsx`. For more details, see the official [Next.js Caching Docs](https://nextjs.org/docs/app/building-your-application/caching).

## Development

To spin up this example locally, follow the [Quick Start](#quick-start). Then [Seed](#seed) the database with a few pages and projects.

### Tests

`pnpm test:int` needs a MongoDB server: set `MONGODB_URI` (or `DATABASE_URL`/`DEV_MONGO_URI`). The run uses a throwaway database on that server and drops it at the end, so the database named in the URI is never read or written. Locally and in the browser-smoke job (which starts its own `mongo:9` container) a URI is present, so the suite runs; Vercel's CI task runs the `ci`-tagged Turborepo tasks (`lint` and `test:int`) but supplies no database, and with no URI configured the entry point prints one `[test:int] SKIPPING the integration suite` line naming `MONGODB_URI` and exits 0 — a missing environment is a loud skip, not a red check, so a green `test:int` in that task means "not run", never "passed". `tests/int/test-int-skip.int.spec.ts` pins that behaviour so the skip cannot be deleted silently.

#### Live ArchView check

`tests/int/architecture-live.int.spec.ts` is skipped unless `ARCHVIEW_LIVE_URL` is set to the root of a reachable ArchView instance. When it is set, the spec calls the same client path the architecture pages use and checks the shape a real instance returns: the expected top-level keys, a non-empty `nodes` and `services` array, and an `updatedAt` that parses.

```bash
ARCHVIEW_LIVE_URL=https://archview.example.net \
ARCHVIEW_LIVE_CLIENT_ID=replace-with-client-id \
ARCHVIEW_LIVE_CLIENT_SECRET=replace-with-client-secret \
ARCHVIEW_LIVE_TOKEN_URL=https://tenant.example.com/oauth/token \
ARCHVIEW_LIVE_AUDIENCE=https://archview.example.net/api \
ARCHVIEW_LIVE_SCOPE=archview:read \
pnpm --filter payload-cms run test:int architecture-live
```

The credential variables are optional and may be omitted for an instance that accepts anonymous reads; when any of `ARCHVIEW_LIVE_CLIENT_ID`, `ARCHVIEW_LIVE_CLIENT_SECRET` or `ARCHVIEW_LIVE_TOKEN_URL` is set, all three are required. `ARCHVIEW_LIVE_AUDIENCE` and `ARCHVIEW_LIVE_SCOPE` are optional overrides.

This test needs network access and, for a protected deployment, machine credentials. Run it locally or on a schedule, never as part of the pull-request gate. It is skipped by default, so `pnpm test:int` and CI stay offline.

### Working with Postgres

Postgres and other SQL-based databases follow a strict schema for managing your data. In comparison to our MongoDB adapter, this means that there's a few extra steps to working with Postgres.

Note that often times when making big schema changes you can run the risk of losing data if you're not manually migrating it.

#### Local development

Ideally we recommend running a local copy of your database so that schema updates are as fast as possible. By default the Postgres adapter has `push: true` for development environments. This will let you add, modify and remove fields and collections without needing to run any data migrations.

If your database is pointed to production you will want to set `push: false` otherwise you will risk losing data or having your migrations out of sync.

#### Migrations

[Migrations](https://payloadcms.com/docs/database/migrations) are essentially SQL code versions that keeps track of your schema. When deploy with Postgres you will need to make sure you create and then run your migrations.

Locally create a migration

```bash
pnpm payload migrate:create
```

This creates the migration files you will need to push alongside with your new configuration.

On the server after building and before running `pnpm start` you will want to run your migrations

```bash
pnpm payload migrate
```

This command will check for any migrations that have not yet been run and try to run them and it will keep a record of migrations that have been run in the database.

### Docker

Alternatively, you can use [Docker](https://www.docker.com) to spin up this template locally. To do so, follow these steps:

1. Follow [steps 1 and 2 from above](#development), the docker-compose file will automatically use the `.env` file in your project root
1. Next run `docker-compose up`
1. Follow [steps 4 and 5 from above](#development) to login and create your first admin user

That's it! The Docker instance will help you get up and running quickly while also standardizing the development environment across your teams.

### Seed

To seed the database with a few pages and projects you can click the 'seed database' link from the admin panel.

The seed script will also create a demo user for demonstration purposes only:

- Demo Author
  - Email: `demo-author@payloadcms.com`
  - Password: `password`

> NOTICE: seeding the database is destructive because it drops your current database to populate a fresh one from the seed template. Only run this command if you are starting a new project or can afford to lose your current data.

## Media backfill after a database refresh

A refreshed development database contains media rows whose files live on the
production deployment. The Vercel Blob adapter rebuilds every media URL from the
document's filename, so editing the stored `url` does nothing; the bytes have to
exist in the blob store at that pathname.

`POST /api/media/backfill` copies those files from the public site into the
store. It is admin-only: anonymous callers receive `404`, a signed-in user from
another auth collection receives `403`, and every response carries
`Cache-Control: private, no-store`.

- Body (optional): `{ "source": string, "dryRun": boolean }`.
- `source` defaults to `MEDIA_SOURCE`, then to the public site's `/media`
  prefix. It must be HTTPS and its host must be the public site; anything else
  is rejected.
- Without `BLOB_READ_WRITE_TOKEN` the route answers `503`. Local-disk
  deployments do not need it.
- Files already in the store are skipped. Missing originals are downloaded and
  uploaded with the source's content type. Generated image-size variants are
  attempted the same way and reported as `skipped` when the source does not
  serve them, so an old upload without a size does not fail the run.
- A dry run performs the store lookups and reports exactly what it would upload
  without fetching or writing anything.
- Calls are idempotent, use bounded concurrency and per-file timeouts, and are
  safe to repeat while the site is serving.

```bash
curl -X POST https://www.example.com/api/media/backfill \
  -H "Authorization: JWT $PAYLOAD_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"dryRun": true}'
```

The response is
`{ "ok": boolean, "uploaded": string[], "skipped": string[], "failed": [{ "filename": string, "error": string }] }`.
`uploaded` lists the pathnames written (or, in a dry run, the ones that would
be written).

The nightly dev sync calls this endpoint with its import credentials after
restoring the production dump, so the dev blob store matches the refreshed rows.

## Dev preview gate

The Vercel `dev` deployment is a public preview. `DEV_GATE=1` restricts the
browsable site to clients that are on the fleet's WireGuard VPN. Set
`DEV_GATE=1` and `DEV_GATE_HOST` (the WireGuard endpoint's public DNS name) on
the Vercel preview target only; when they are unset (production, local
development, tests) the gate does nothing. Neither value is committed, and any
`DEV_GATE` other than exactly `1` leaves the gate off.

The gate is Next.js middleware. Next 16 renamed the `middleware.ts` convention
to `proxy.ts`, so the hook is `src/proxy.ts` and the logic lives in
`src/utilities/devGate.ts`. Do not add a second `middleware.ts`: Next 16 treats
the two files together as a build error.

When enabled, a request is allowed if the client address is:

- one of the addresses `DEV_GATE_HOST` currently resolves to (resolved
  server-side, cached for a few minutes; the address is never hard-coded), or
- an entry in `DEV_GATE_ALLOW`, an optional comma-separated list with no
  quoting, for example `203.0.113.10,198.51.100.0/24`.

`DEV_GATE_HOST` is required when the gate is on. Without it the gate fails
closed and only `DEV_GATE_ALLOW` entries get through.

`DEV_GATE_ALLOW` accepts a single IPv4 or IPv6 address (`203.0.113.10`,
`2001:db8::1`) or a CIDR block (`198.51.100.0/24`, `2001:db8::/32`). Whitespace
around each entry is trimmed and empty entries are ignored. A malformed entry
matches nothing and is skipped, so it can neither grant access nor crash the
middleware. Unset or empty means only the resolved VPN endpoint address is
allowed. Use TEST-NET addresses in documentation, not real ones.

Everyone else receives a `307` to the live home page. The target is the
canonical public origin (`DEFAULT_SITE_URL` in `src/utilities/siteURL.ts`;
`https://www.example.com` in these notes), not the preview host. The path is
deliberately not preserved: most preview paths do not exist on the live site,
and a 404 would be a worse landing than the home page.

The client address is the **first** entry of `x-forwarded-for`, which Vercel
sets after terminating TLS. Later entries are proxies. A missing or blank
header is not allowed; the gate does not fall back to another header or to a
shared proxy address. Spoofed headers are not a concern only when the gate is
set on a platform that overwrites `x-forwarded-for`; do not enable it on a
server where clients can set that header themselves.

**A split-tunnel peer does not get through.** WireGuard only routes the
tunnel's own subnets, so the outside world sees the peer's ordinary public
address, not the VPN endpoint's. Only a full-tunnel peer presents the VPN
address and passes the check. Give a split-tunnel device an entry in
`DEV_GATE_ALLOW` if it needs access.

### What it costs

- One DNS lookup per warm function instance per three minutes (the resolved
  addresses are cached; concurrent cold requests share one lookup).
- A failed lookup is cached for 30 seconds and fails closed: only
  `DEV_GATE_ALLOW` entries get through until resolution recovers.
- A request-time address comparison. A visitor who is not allowed is redirected
  before the router, database or rate limiters run.
- No extra service, dependency or database read.

### Paths that are never gated

`/api/*`, `/_next/*`, `/media/*` and public files with an asset extension
(images, fonts, the sitemap, `robots.txt`, `security.txt`, and so on) are
exempt.

This is intentional, not an oversight. The nightly dev sync authenticates
against this site's API from another host whose address is not the VPN's, and
gating `/api` would break that refresh. The media backfill also runs against
the API and reads `/media`; gating either would leave the refreshed database
pointing at files the dev store cannot fill. Do not "fix" the exemption by
gating every path: it breaks automation. Only the browsable pages (including
`/admin`) are gated.

## Production

To run Payload in production, you need to build and start the Admin panel. To do so, follow these steps:

1. Invoke the `next build` script by running `pnpm build` or `npm run build` in your project root. This creates a `.next` directory with a production-ready admin bundle.
1. Finally run `pnpm start` or `npm run start` to run Node in production and serve Payload from the `.build` directory.
1. When you're ready to go live, see Deployment below for more details.

### Deploying to Vercel

This template can also be deployed to Vercel for free. You can get started by choosing the Vercel DB adapter during the setup of the template or by manually installing and configuring it:

```bash
pnpm add @payloadcms/db-vercel-postgres
```

```ts
// payload.config.ts
import { vercelPostgresAdapter } from '@payloadcms/db-vercel-postgres'

export default buildConfig({
  // ...
  db: vercelPostgresAdapter({
    pool: {
      connectionString: process.env.POSTGRES_URL || '',
    },
  }),
  // ...
```

We also support Vercel's blob storage:

```bash
pnpm add @payloadcms/storage-vercel-blob
```

```ts
// payload.config.ts
import { vercelBlobStorage } from '@payloadcms/storage-vercel-blob'

export default buildConfig({
  // ...
  plugins: [
    vercelBlobStorage({
      collections: {
        [Media.slug]: true,
      },
      token: process.env.BLOB_READ_WRITE_TOKEN || '',
    }),
  ],
  // ...
```

There is also a simplified [one click deploy](https://github.com/payloadcms/payload/tree/3.x/templates/with-vercel-postgres) to Vercel should you need it.

### Self-hosting

Before deploying your app, you need to:

1. Ensure your app builds and serves in production. See [Production](#production) for more details.
2. You can then deploy Payload as you would any other Node.js or Next.js application either directly on a VPS, DigitalOcean's Apps Platform, via Coolify or more. More guides coming soon.

You can also deploy your app manually, check out the [deployment documentation](https://payloadcms.com/docs/production/deployment) for full details.

## Questions

If you have any issues or questions, reach out to us on [Discord](https://discord.com/invite/payload) or start a [GitHub discussion](https://github.com/payloadcms/payload/discussions).
