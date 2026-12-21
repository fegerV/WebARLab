# V-Portal WebAR Lab

Self-hosted experimental laboratory for augmented reality: it overlays prepared
MP4/MOV videos on top of uploaded photographs and prints ("Image Targets") and
lets you compare several image-tracking engines on the same device and the same
portrait. No Google ARCore, no Apple ARKit and no mandatory WebXR are used for
the main portrait tracking scenario.

All resources (JavaScript, engine runtimes, image targets, photos, videos,
fonts, icons) are served from the same server. There are no required CDN or
cloud dependencies, and during an AR session the page makes no external
requests.

## AR engines

One project = one source image + one video, but every project can have several
independent tracking artifacts, one per engine:

| Engine id | Engine / version | License | Tracking mode | Target artifact | Status |
| --- | --- | --- | --- | --- | --- |
| `8thwall-oss` | 8th Wall open source engine 0.1.0 + `@8thwall/image-target-cli` 1.0.0 | MIT | `pose` (3D position, rotation, scale) | 8th Wall Image Target JSON + luminance image, compiled on the server | `ready` (control engine) |
| `mindar` | MindAR 1.2.5 (image tracking, Three.js), vendored bundles | MIT | `pose` (4×4 target plane matrix) | `.mind` (MindAR compiler 1.2.5), compiled locally in the admin's browser and uploaded | `ready` |
| `opencv-wasm` | V-Portal planar tracker 0.1.0-exp (FAST-9 + rotated BRIEF-256 + RANSAC homography + Lucas–Kanade flow in a Web Worker) | MIT (implementation) | `homography` (2D only, no 3D pose) | `target-features.json` (`vportal-planar-features-v1`), compiled on the server | `experimental` |

- The registry lives in `server/src/modules/ar-engine-adapter/index.js`; the
  player, the lab and the API all use it (`GET /api/engines`).
- The player selects an engine with `/ar/{code}?engine=<id>`. Without the
  parameter the project's `defaultEngine` is used. The API never silently
  switches engines: an unknown id gives `404 ENGINE_UNKNOWN`, an engine without
  a built target gives `409 TARGET_NOT_READY`, an engine without local runtime
  files gives `409 ENGINE_UNAVAILABLE`.
- `opencv-wasm` keeps the id from the original specification, but there is no
  ready OpenCV.js WASM build in the offline environment this version was built
  in. The pipeline is therefore implemented in our own JavaScript (inside a Web
  Worker) and honestly marked `experimental`; it returns only a 2D homography
  and never fabricates a 3D pose from it. See
  [docs/LIMITATIONS.md](docs/LIMITATIONS.md).

## Tech stack

- Frontend: Vue 3 + TypeScript + Vite, Three.js 0.180 for the 3D layer.
- AR engines: 8th Wall open source 0.1.0 (MIT), MindAR 1.2.5 (MIT, vendored in
  `web/vendor/mindar`), V-Portal planar tracker (own JS, Web Worker).
- Backend: Node.js + Fastify 5 + SQLite (better-sqlite3).
- Image Target compilers: `@8thwall/image-target-cli` (server child process),
  MindAR compiler (admin browser, `mindar-image.prod.js`), feature worker
  (server child process, `feature-worker.js`).
- Video: local files; FFmpeg optimizes the video to H.264/AAC MP4 with
  faststart when available.
- QR codes: `qrcode` (MIT).
- Deployment: Docker Compose + Caddy (HTTPS).

## Requirements

- Node.js 22 or newer (the tests and the server were verified on Node 24.12).
- npm.
- ffmpeg and ffprobe (optional, for video optimization; the server works
  without them and shows a warning in the admin panel).
- Google Chrome or Chromium (only for the automated tracking tests).
- Docker (only for Docker Compose / image builds).

## Install (local)

1. Install dependencies (the `web` postinstall script copies the 8th Wall
   runtime from `node_modules` and the vendored MindAR bundles into
   `web/public/external`):

```bash
npm install
```

2. Create your environment from the example:

```bash
cp .env.example .env
```

Set `ADMIN_PASSWORD` (at least 12 characters) and, for a public URL,
`PUBLIC_BASE_URL`. To get HTTPS, use the instructions in
[docs/HTTPS.md](docs/HTTPS.md).

3. Build the web app (also re-copies the engine files):

```bash
npm run build
```

4. Start the server:

```bash
node server/src/index.js
```

5. Open the admin panel: `http://localhost:3000/admin/login`.

The first administrator is created from `ADMIN_USERNAME`/`ADMIN_PASSWORD` in
`.env` only when the users table is empty. **Do not delete `data/app.db` to
reset the password** — that erases projects and targets. Change the password in
the admin panel: **Настройки** (`/admin/settings`, `POST /api/auth/password`).
All other sessions are revoked, the current browser gets a fresh session, and
projects, media and targets are preserved.

## Admin panel

- `/admin/projects` — project list with per-engine target status pills.
- `/admin/projects/:id` — project editor:
  - choose the project's default engine (`defaultEngine`) among engines with a
    ready target;
  - target table per engine: status, error reason, engine and compiler version,
    format, keypoints metadata, checksum, dates;
  - actions: "Собрать" / "Пересобрать" for a chosen engine, "Собрать все
    поддерживаемые" (`POST /api/projects/:id/targets/compile-all`), "Собрать
    .mind" for MindAR (local browser compilation with progress), open preview
    (`/ar/{code}?engine=<id>`), open lab (`/lab?code=...&engine=<id>`), open
    the target artifact file;
  - unavailable engines are shown with the reason and cannot be selected.
- `/admin/engines` — "AR-движки": name, version, license, tracking mode,
  capabilities, real runtime status, status reason, runtime/compiler URLs.
- `/admin/settings` — safe password change.

## Docker Compose

Set the values in `.env` first:

```
ADMIN_PASSWORD=change-me-please-12
PUBLIC_BASE_URL=https://ar.example.ru
SITE_ADDRESS=ar.example.ru
```

- `ADMIN_PASSWORD` is required; compose refuses to start without it.
- `SITE_ADDRESS` is the domain that points to this host. Caddy uses the
  `Caddyfile` from the repository to proxy to `app:3000` and obtains a Let's
  Encrypt certificate for this domain automatically.
- `PUBLIC_BASE_URL` is the public HTTPS address used in QR codes. It must use
  the same host as `SITE_ADDRESS`.

Then start the stack:

```bash
docker compose up --build -d
```

The `app` container is not published on the host. Only Caddy listens on ports
80 and 443. Data (SQLite database, media, image targets) is kept in the named
volume `vportal-data`, mounted at `/app/data`.

For a local test without a real domain, set `SITE_ADDRESS=localhost` and
`PUBLIC_BASE_URL=https://localhost` (Caddy uses its internal CA; phones must
trust it or use a real domain).

The image build copies the 8th Wall runtime from `node_modules` and the
vendored MindAR bundles into `web/public/external` before `vite build`
(`RUN node web/scripts/copy-engine.mjs && npm run build -w web`), so
`/external/xr.js`, `/external/xr-tracking.js` and `/external/mindar/*` are
present in the image. The Docker daemon was not available on the machine this
version was prepared on, so the image build is verified by GitHub Actions
(`.github/workflows/docker-check.yml`), not locally.

## Backup and restore

Do not back up `data/` by copying files while the server is running: SQLite in
WAL mode needs a consistent snapshot. Use the script:

```bash
node scripts/backup.mjs backup --data ./data --out ./backups
node scripts/backup.mjs verify ./backups/backup-<timestamp>
node scripts/backup.mjs restore ./backups/backup-<timestamp> --data ./data --force
```

- `backup` makes a consistent SQLite snapshot with `VACUUM INTO`, copies
  `media/` and `targets/`, and writes `manifest.json` (format
  `vportal-backup-v1`, file list with sha256 and size, project/media/target
  counts).
- `verify` checks checksums, extra files, `PRAGMA integrity_check` and the
  project count.
- `restore` refuses to overwrite a non-empty data directory without `--force`,
  makes a safety copy `<data>.pre-restore-<timestamp>` first, removes stale
  `-wal`/`-shm` files, copies the backup back and verifies it.
- In Docker Compose, run the script inside the `app` container against
  `/app/data` and a mounted backup directory.

## Tests

Build the web app first, then run all checks with one command:

```bash
npm run build
npm test
```

`npm test` runs five suites: planar tracker algorithms (no browser), REST API,
engines/targets API, backup/restore, and tracking in headless Chrome with a fake
camera for all three engines (8th Wall, opencv-wasm, MindAR — MindAR first
compiles a real `.mind` target in the admin page). It needs Google Chrome or
Chromium; set `CHROME_PATH` if Chrome is not in a standard location. See
[docs/TESTING.md](docs/TESTING.md).

Separate suites:

```bash
npm run test:vision     # feature worker, FAST/BRIEF/RANSAC, Lucas-Kanade flow
npm run test:api        # REST API only
npm run test:engines    # engines registry, multi-target model, password change
npm run test:backup     # backup, verify, restore
npm run test:tracking   # headless Chrome + fake camera for all three engines
node tests/run.mjs --api-only | --tracking-only | --vision-only
```

All automated tracking results come from a **virtual (fake) camera** in
headless Chrome. They are never a substitute for physical Android/iPhone
trials; see [docs/TESTING-ANDROID-iOS.md](docs/TESTING-ANDROID-iOS.md) and
[docs/COMPARISON.md](docs/COMPARISON.md).

## Modules

| Module | Location | Purpose |
| --- | --- | --- |
| AR Engine Registry (server) | `server/src/modules/ar-engine-adapter/index.js` | Engine ids, versions, licenses, capabilities, runtime availability, public player config |
| AR Engine Adapter (client) | `web/src/modules/ar/engineAdapter.ts`, `engineRegistry.ts` | Contract `AREngineAdapter` / `AREngineSession`, dynamic ESM adapter loading |
| 8th Wall adapter | `web/src/modules/ar/eighthWallAdapter.ts` | Control engine: local runtime, `slam` chunk, pose, video overlay |
| MindAR adapter | `web/src/modules/ar/mindarAdapter.ts` | MindARThree session, `.mind` target, pose, filter settings |
| Planar tracker adapter | `web/src/modules/ar/opencvWasmAdapter.ts`, `web/src/modules/ar/opencv/trackerWorker.ts` | Experimental homography tracker in a Web Worker + WebGL quad overlay |
| Planar tracker algorithms | `server/src/modules/vision/features.js` | FAST-9, rotated BRIEF-256, matching, RANSAC homography, corner validation, pyramidal Lucas–Kanade (shared by the feature worker and the browser worker) |
| Diagnostics | `web/src/modules/diagnostics/*` | Metrics collector, trials storage (`trials.ts`), comparison summary, JSON/CSV export |
| Image Target Compiler | `server/src/modules/image-target-compiler/*` | 8th Wall target in a child process (`worker.js`), feature target in `feature-worker.js`, image quality estimate |
| Media Storage | `server/src/modules/media-storage/*` | Project files, code generation, image/video validation |
| Video Processor | `server/src/modules/video-processor/*` | ffprobe metadata, faststart check, remux or H.264/AAC transcode |
| Project API | `server/src/modules/project-api/index.js` | REST API, auth, password change, projects, targets, QR codes, public AR endpoints |
| Backup | `scripts/backup.mjs` | Consistent SQLite + media + targets backup, verification and safe restore |

## Version

Current version: `1.2.0` (root, `server` and `web` `package.json`).
The version policy is in [docs/VERSIONING.md](docs/VERSIONING.md), the change
history is in [CHANGELOG.md](CHANGELOG.md), and the plan is in
[docs/ROADMAP.md](docs/ROADMAP.md).

## Docs

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) - architecture, modules, engine registry, multi-target data model, data flow.
- [docs/API.md](docs/API.md) - REST API reference: auth, engines, projects, targets, public AR endpoints, error codes.
- [docs/USER-GUIDE.md](docs/USER-GUIDE.md) - admin panel, AR player and `/lab` guide.
- [docs/HTTPS.md](docs/HTTPS.md) - HTTPS setup (Caddy in Docker, nginx, mkcert).
- [docs/DEPENDENCIES.md](docs/DEPENDENCIES.md) - dependency list and licenses.
- [docs/LIMITATIONS.md](docs/LIMITATIONS.md) - technical limitations and honest status of each engine.
- [docs/COMPARISON.md](docs/COMPARISON.md) - engine comparison methodology, virtual-camera results and comparison with native ARCore.
- [docs/TESTING.md](docs/TESTING.md) - automated suites (`npm test`), backup checks and Docker checks.
- [docs/TESTING-ANDROID-iOS.md](docs/TESTING-ANDROID-iOS.md) - how to test on Android and iPhone.
- [docs/VERSIONING.md](docs/VERSIONING.md) - versioning rules and release process.
- [docs/ROADMAP.md](docs/ROADMAP.md) - development roadmap.
- [CHANGELOG.md](CHANGELOG.md) - change history.
