# AGENTS.md

Operational notes for agents working in this repo. The design system itself is
documented in [`DESIGN.md`](./DESIGN.md); read that before changing anything
visual.

## Build and test

Run from the repo root:

```bash
pnpm install --frozen-lockfile
pnpm --filter payload-cms run dev
pnpm --filter payload-cms run build
pnpm --filter payload-cms run lint
pnpm --filter payload-cms run test:int
pnpm --filter payload-cms run lint:tokens
```

- `test:int` needs a MongoDB URI (`MONGODB_URI`, `DATABASE_URL` or `DEV_MONGO_URI`)
  and runs in a throwaway database on that server, dropped at the end. It never
  touches the database named in the URI.
- `lint` is [oxlint](https://oxc.rs/), configured by `payload-cms/.oxlintrc.json`
  (correctness rules plus react, react-hooks, nextjs, import, promise, vitest
  and jsx-a11y). `lint:fix` applies its safe fixes. ESLint is gone: its
  TypeScript parser cannot load TypeScript 7.
- `test:e2e` needs a running app on `http://localhost:3000` and a database; it
  is not part of `test:int`.
- The build uses Payload's no-op database adapter during the production build,
  so it does not need a live MongoDB.
- No new dependencies are needed for the token guard; it is plain Node.
- `node payload-cms/scripts/check-dockerfile-patches.mjs` compares
  `patchedDependencies` in `pnpm-workspace.yaml` with `payload-cms/Dockerfile`.
  Run it after touching either file: pnpm applies patches during install, so a
  patch the image's deps stage does not copy fails the build with
  `ERR_PNPM_PATCH_NOT_FOUND`. The lint workflow runs it too.

## Browser smoke and PR screenshots

`.github/workflows/browser-smoke.yml` runs on a GitHub-hosted `ubuntu-latest`
runner, for pull requests as well as `main`/`dev`, so pull-request code never
executes on the self-hosted `paseo` runner. The job starts a disposable MongoDB
container (`mongo:9`, on a kernel-chosen loopback port) and creates two databases
in it:

- smoke: `rossmoney_ci`;
- screenshots: `rossmoney_shots`, a second database so the screenshot server can
  never read what the smoke suite edited.

Both are created on first write and die with the container, so the job needs no
MongoDB URI secret and drops nothing by hand: `DEV_MONGO_URI`, `rossmoney_dev`,
`MEDIA_MIRROR` and the media mirror on the paseo VM are no longer involved.
`PAYLOAD_SEED=true` makes `onInit` refresh the default documents on every
startup: the databases are disposable, and this is what makes a pull request that
changes a seeded page show that change in its screenshot. Both start empty, so
both get the seeded sample CV and the seed's own images from
`src/endpoints/seed/`; nothing is downloaded from production.
`PAYLOAD_SEED_ADMIN_EMAIL`/`PAYLOAD_SEED_ADMIN_PASSWORD` create the
`dev@payloadcms.com` account the screenshot spec logs in as, because no copied
`rossmoney_dev` supplies it any more.
`ACKEE_ENABLED=false` is also set: the `/a` tracker rewrite targets the `ackee`
Docker service, which is not part of this job, so a rendered tracker would leave
a request hanging and stall the page's `load` event.

The two servers must not share a build directory. Next.js keeps its full route
cache inside `distDir`, so a render the smoke server cached against the smoke
database would be served by the screenshot server even though it points at its
own database. After the build the workflow copies `payload-cms/.next` to
`payload-cms/.next-screenshots` *before* the smoke run; the screenshot server
starts with `NEXT_DIST_DIR=.next-screenshots` (`SCREENSHOT_DIST_DIR` in
`playwright.screenshots.ts`), so it reads and writes only its own copy.

Screenshots are captured by `payload-cms/playwright.screenshots.ts` (separate
from `pnpm test:e2e`) after the smoke suite, against the throwaway screenshot
database and the isolated build, with `HOST_SAMPLER=off`. When `/cv` is captured
the spec also reads `/api/pages` from that server and compares the CV download
filename with the media document the database holds, so a stale render from the
smoke server fails the step instead of publishing the wrong image. The default
paths are `/` and `/admin/collections/host-samples`; a manual `workflow_dispatch`
can pass a comma-separated `paths` input.
`payload-cms/scripts/publish-screenshots.ts` checks both the PNGs and the
captured page text for secret-shaped material before uploading to BookStack; a
finding fails the job without uploading anything. Images attach to the page in
`BOOKSTACK_SCREENSHOT_PAGE_ID` as `gallery` images, and one marker comment on the
pull request is created or updated with the image URLs. That publish step is
currently disabled (`if: false`) in the workflow.

```bash
pnpm --filter payload-cms run screenshots
pnpm --filter payload-cms run screenshots:publish
```

## Server URL

Payload builds absolute URLs (media, password resets) from
`payload-cms/src/utilities/serverURL.ts`. Precedence: explicit `SERVER_URL` or
`NEXT_PUBLIC_SERVER_URL`, then `http://localhost:8082` everywhere except Vercel.
On Vercel the value is left unset — `VERCEL_URL` is the deployment's own
protected hostname, not the domain a person browses, so using it pointed the
admin's API requests and every media URL at a foreign origin. Unset keeps the
admin same-origin and media URLs relative; see `src/utilities/adminOrigin.ts`
for why that needs the small `src/proxy.ts` origin normalisation.

## Design-system rules

1. `payload-cms/src/styles/tokens.css` is the **only** place a colour, radius,
   spacing step, font size or shadow may be defined.
2. Components and stylesheets use tokens (`var(--token)`), never raw values.
3. A new colour means a new token first — primitive, then a semantic role.
4. Theme work edits primitives only. If a theme change needs a component edit,
   the token set is wrong.
5. Never add a raw `#hex`, `rgb()`, `rgba()` or `hsl()` outside `tokens.css`.
   `pnpm --dir payload-cms lint:tokens` enforces this; the only exceptions are
   the documented DOCX contract rules listed in `DESIGN.md`.
6. The public site is deliberately light in both OS themes. The dark token
   block exists for fidelity but is overridden by the local palette; do not
   "fix" that without a product decision.

## File map

| File | Responsibility |
| --- | --- |
| `payload-cms/src/styles/tokens.css` | All design values (primitives + semantics) |
| `payload-cms/src/app/(frontend)/globals.css` | Tailwind entry, `@theme` mapping, base and background layers |
| `payload-cms/src/app/(frontend)/local-styles.css` | Public component rules; reads tokens |
| `payload-cms/src/app/(frontend)/layout.tsx` | CSS import order: globals → tokens → local-styles |
| `payload-cms/src/app/api/og/route.tsx` | Dynamic 1200×630 Open Graph card |
| `payload-cms/src/utilities/ogImage.ts` | OG defaults, cache lifetime and URL builder |
| `payload-cms/src/utilities/ogTheme.ts` | OG card's mirror of the rendered token values |
| `payload-cms/public/og-fonts/` | Geist font assets for the OG card |
| `payload-cms/src/collections/ArchviewSnapshots.ts` | Last-known-good ArchView JSON cache (one row per key) |
| `payload-cms/src/utilities/architectureStore.ts` | Snapshot cache key, read, throttled in-place write |
| `payload-cms/tailwind.config.mjs` | Tailwind typography plugin overrides |
| `payload-cms/scripts/check-tokens.mjs` | Raw-colour guard and named exceptions |
| `payload-cms/src/app/(payload)/custom.scss` | Payload admin styling (leave alone) |

The old root `styles.css` duplicate has been removed; do not reintroduce it.

## Page templates

A page's `template` field decides which module in
`src/app/(frontend)/templates/` renders it. Adding a page needs no code change:
choose `Default` to render its title, eyebrow, lead and content blocks, or one
of the named templates. `src/utilities/pageTemplates.ts` is the single mapping;
keep its `PAGE_TEMPLATES` list in step with the template modules.

Pages created before the field existed have no value and fall back to the old
slug chain (`resolvePageTemplate`). Backfill those explicitly with:

```bash
pnpm --filter payload-cms run backfill:page-templates -- --apply
```

The helper is a dry run by default and only fills missing values. `onInit`
applies the same fill-in automatically to older databases; fresh seeds already
store templates. Never overwrite a template an editor has chosen.

## CV page

The CV page renders the media document its `cvFile` upload field points at. A
DOCX or PDF is converted once on upload and the HTML is stored on the media
document, so the viewer needs the populated relation, not a raw id.

`onInit` creates a small sample CV (`CV_SEED_FILENAME` in
`src/endpoints/seed/cv-page.ts`) and links it when the seeded page has no
document, so a fresh dev or CI database renders a CV instead of the "not
available" card. An editor's upload is never replaced, and the full seed
endpoint links the same document when it recreates the page. `renderPage`
resolves an id-only `cvFile` before rendering, so a shallow (depth 0) page still
reaches the viewer populated.

Next.js' full route cache lives inside the build directory, so the CI smoke
server and screenshot server must not share one. The workflow gives the
screenshot server its own copy (`.next-screenshots`), and the screenshot spec
asserts that the captured `/cv` download matches the media document the
screenshot database holds. That check is what catches a render leaking from
another server or database.

## ArchView snapshots and host usage

`loadArchitectureSnapshot` and `/api/architecture` write the complete, redacted
`/api/architecture` body to `archview-snapshots` after a successful live fetch,
one row per resolved source and project, replaced in place. A failed live fetch
reads that row and serves it; only a missing or older-than-30-day row falls back
to the degraded state. `ARCHVIEW_SNAPSHOT_MAX_AGE_DAYS` overrides the ceiling.
Writes are throttled to one a minute and skipped when the body is unchanged.

Source resolution does not require `ARCHVIEW_SECRET_KEY`: without a usable key
it reads the row's origin, project and id and omits the credentials. That is what
lets dev and CI render the cached snapshot. The key is still required for an
authenticated live fetch.

The admin host-usage view opens on the first source that has samples in the
selected range (one grouped query), falling back to the first source only when
none has samples. An explicit `?host=` that still exists is always honoured.

## Admin two-factor authentication

TOTP is optional per user and enforced in `users.hooks.beforeLogin`
(`src/utilities/totp/loginGate.ts`): an enrolled user must send a current code
with the password, so no token exists before the second factor is checked. The
stock login view cannot carry an extra field, so
`admin.components.views.login` is replaced by `components/admin/TotpLoginView`;
keep the `field-email`/`field-password` ids, they are what the Playwright
helpers fill. The enrolment screen is `/admin/totp`.

- Collections `totp-credentials` and `totp-recovery-codes` are closed to REST,
  GraphQL and the admin UI; only server code and the CLI touch them. The secret
  is AES-256-GCM encrypted (`TOTP_ENCRYPTION_KEY`, else `PAYLOAD_SECRET`);
  recovery codes are stored as salted hashes and used once.
- Recovery codes are accepted **at login only**. Regenerating them or disabling
  the factor requires a current authenticator code; a recovery code is refused
  before verification (so the refusal does not spend it). A user who lost the
  authenticator signs in with a recovery code, then the operator uses
  `TOTP_BREAK_GLASS=1` or `clear:totp` — the factor is never removable with a
  backup code alone.
- `TOTP_REQUIRED=1` refuses users without an enrolment. Off by default.
- Break-glass: `TOTP_BREAK_GLASS=1` skips the factor at login and logs each
  skip. Clear one user with the plain-Node script, which runs in the production
  image:
  `podman exec rossmoney-cms node /app/payload-cms/scripts/clear-totp.mjs --email <address> --apply`
  (dry run without `--apply`; local equivalent
  `pnpm --filter payload-cms run clear:totp -- --email <address> --apply`).
  `clear:totp:payload` (tsx) loads the Payload config and needs `next`, so it
  fails in the image with `ERR_MODULE_NOT_FOUND: .../next/cache`; keep it for
  development only.
- Tests: `tests/int/totp-core.int.spec.ts` (window, replay, hashing,
  encryption), `tests/int/totp-login.int.spec.ts` (login with/without a factor,
  recovery codes, lockout, break-glass, `TOTP_REQUIRED`),
  `tests/int/totp-clear-standalone.int.spec.ts` (the plain-Node clear command
  and its independence from Payload/next), and `tests/e2e/totp.e2e.spec.ts`
  (enrol then log in).

## Public repository: no real hosts or secrets in documentation

This repository is public. Documentation — `README.md`, any other `*.md`, and any `*.example` env
file — must never contain a real hostname, public IP address, channel/user/tenant/client id, API
key, token or password from the operator's deployment.

- Hosts: use `example.com` subdomains (`www.example.com`, `archview.example.com`, `host1.example.com`).
- Public IPs: use a TEST-NET address (`203.0.113.10`).
- Ids and secrets: use obviously fake values (`000000000000000000`, `replace-with-a-token`).
- Describe the shape ("the operator's own domain") rather than naming the real thing.
- When a code default is only a convenience and the deployment sets the variable explicitly, the
  default is documentation too: give it a placeholder.
