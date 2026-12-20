# V-Portal WebAR Lab

Self-hosted experimental service for augmented reality: it overlays prepared MP4/MOV
videos on top of uploaded photographs and prints ("Image Targets") using the
open source 8th Wall engine. No Google ARCore, no Apple ARKit and no mandatory
WebXR are used for the main portrait tracking scenario.

All resources (JavaScript, engine files, image targets, photos, videos, fonts,
icons) are served from the same server. There are no required CDN or cloud
dependencies.

## Tech stack

- Frontend: Vue 3 + TypeScript + Vite.
- AR engine: 8th Wall open source engine (MIT, version 0.1.0). Image Targets work
  without SLAM. Three.js is used for the 3D layer of the video on the target.
- Backend: Node.js + Fastify + SQLite (better-sqlite3).
- Image Target compiler: `@8thwall/image-target-cli` (MIT).
- Video: local files; FFmpeg optimizes the video to H.264/AAC MP4 with
  faststart when available. Already compatible files are kept, compatible
  files without faststart are remuxed, other files are transcoded.
- QR codes: `qrcode` (MIT).
- Deployment: Docker Compose.

## Requirements

- Node.js 22 or newer.
- npm.
- ffmpeg and ffprobe (optional, for video optimization; the server works
  without them and shows a warning in the admin panel).
- Docker (only for Docker Compose).

## Install (local)

1. Install dependencies:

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

3. Build the web app and copy the engine files:

```bash
npm run build -w web
```

4. Start the server:

```bash
node server/src/index.js
```

5. Open the admin panel: `http://localhost:3000/admin/login`.

The first administrator is created from `ADMIN_USERNAME`/`ADMIN_PASSWORD` in
`.env` when the database is empty. Change the password by deleting
`data/app.db` and restarting with a new `ADMIN_PASSWORD`.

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

## Tests

Build the web app first, then run all checks with one command:

```bash
npm run build
npm test
```

`npm test` starts the real server on a free port with a temporary data folder,
uploads a generated target image and a test MP4, checks the REST API, then
opens the AR player in headless Chrome with a fake camera and waits for the
real engine to find the target. It needs Google Chrome or Chromium; set
`CHROME_PATH` if Chrome is not in a standard location. See
[docs/TESTING.md](docs/TESTING.md).

Separate suites: `npm run test:api`, `npm run test:tracking`.

## Modules

| Module | Location | Purpose |
| --- | --- | --- |
| AR Engine Adapter | `web/src/modules/ar/engineAdapter.ts`, `web/src/modules/ar/eighthWallAdapter.ts` | Engine contract and 8th Wall implementation |
| Tracking Controller | `web/src/modules/ar/trackingController.ts` | Smoothing of engine poses (app-side; the engine does not expose smoothing) |
| Video Player | `web/src/modules/ar/videoPlayer.ts` | Video element, texture source and center-mode overlay |
| Diagnostics | `web/src/modules/diagnostics/*` | Lab metrics, capabilities, JSON/CSV export |
| Image Target Compiler | `server/src/modules/image-target-compiler/*` | Runs `@8thwall/image-target-cli` applyCrop in a child process, adds an image suitability estimate |
| Media Storage | `server/src/modules/media-storage/*` | Project files, code generation, image/video validation |
| Video Processor | `server/src/modules/video-processor/*` | ffprobe metadata, faststart check, remux or H.264/AAC transcode, warning when FFmpeg is missing |
| Project API | `server/src/modules/project-api/index.js` | REST API, auth, projects, QR codes |
| AR adapter metadata | `server/src/modules/ar-engine-adapter/index.js` | Engine descriptors and public player config |

The AR engine can be replaced without changing the API, admin panel or lab:
only the adapter registration in
`server/src/modules/ar-engine-adapter/index.js` and the adapter
implementation in `web/src/modules/ar/` would change.

## Version

Current version: `1.1.0` (root, `server` and `web` `package.json`).
The version policy is in [docs/VERSIONING.md](docs/VERSIONING.md), the change
history is in [CHANGELOG.md](CHANGELOG.md), and the plan is in
[docs/ROADMAP.md](docs/ROADMAP.md).

## Docs

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) - architecture, modules, data flow, how to replace the AR engine.
- [docs/API.md](docs/API.md) - REST API reference: auth, projects, public AR endpoints, errors.
- [docs/USER-GUIDE.md](docs/USER-GUIDE.md) - admin panel, AR player and `/lab` guide.
- [docs/HTTPS.md](docs/HTTPS.md) - HTTPS setup (Caddy in Docker, nginx, mkcert).
- [docs/DEPENDENCIES.md](docs/DEPENDENCIES.md) - dependency list and licenses.
- [docs/LIMITATIONS.md](docs/LIMITATIONS.md) - technical limitations.
- [docs/COMPARISON.md](docs/COMPARISON.md) - comparison with the native V-Portal on ARCore.
- [docs/TESTING.md](docs/TESTING.md) - automated API tests and fake-camera tracking test (`npm test`).
- [docs/TESTING-ANDROID-iOS.md](docs/TESTING-ANDROID-iOS.md) - how to test on Android and iPhone.
- [docs/VERSIONING.md](docs/VERSIONING.md) - versioning rules and release process.
- [docs/ROADMAP.md](docs/ROADMAP.md) - development roadmap.
- [CHANGELOG.md](CHANGELOG.md) - change history.
