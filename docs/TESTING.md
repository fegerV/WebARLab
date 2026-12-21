# Автоматические тесты

Проверяют алгоритмы плоского трекера, REST API, реестр движков и цели,
резервное копирование и реальный Image Tracking с подставной камерой для всех
трёх движков. Запускаются одной командой после сборки:

```bash
npm run build
npm test
```

`npm test` возвращает код 0, если все проверки прошли, и 1, если есть
ошибки или тесты не смогли запуститься. Полный прогон 2026-12-21:
**80 PASS, 0 FAIL, 0 SKIP** (vision 6, API 27, движки и цели 19, резервное
копирование 5, трекинг 23).

## Что делает `npm test`

1. Проверяет, что сборка `web/dist` и файлы движков на месте.
2. Запускает настоящий сервер (`server/src/index.js`) на свободном порту
   127.0.0.1 с временным каталогом `DATA_DIR` во временной папке системы.
   База данных и медиа создаются с нуля и удаляются после теста.
3. Генерирует тестовые данные:
   - изображение-цель 720×960 (детерминированный узор, `sharp`);
   - поток подставной камеры Y4M 1280×720, в центре которого это
     изображение;
   - тестовый ролик `tests/fixtures/test.mp4` (H.264 Main + AAC, 180×320).
4. Загружает проект через `POST /api/projects` и ждёт статус `ready`
   (вместе с ним сервер собирает цели `8thwall-oss` и `opencv-wasm`).
5. Выполняет наборы проверок (см. ниже).
6. Запускает headless Chrome с подставной камерой и проверяет трекинг всех
   трёх движков.
7. Останавливает сервер и удаляет временные файлы.

FFmpeg для тестов не нужен: тестовый ролик уже в формате H.264/AAC.

## Алгоритмы плоского трекера (6, без браузера)

`tests/vision.test.mjs`, запускается и отдельно: `npm run test:vision`.

- `feature-worker.js` (дочерний процесс) компилирует цель
  `vportal-planar-features-v1`: статус 0, 398 ключевых точек, 360×480.
- Артефакт содержит формат, размеры, дескрипторы BRIEF-256 (8 слов
  `Uint32Array` на точку).
- FAST/BRIEF + сопоставление + RANSAC на кадре подставной камеры: 246
  ключевых точек кадра, 103 пары, 52 инлайера, гомография построена.
- Проверка четырёх углов возвращает выпуклый четырёхугольник цели
  (около `(153,20) (327,20) (327,251) (153,252)`).
- Оптический поток Лукаса–Канады отслеживает сдвиг кадра на 5 px и уточняет
  гомографию: 39/48 валидных точек, 39 инлайеров, `dx = 5.00`.
- Пустой кадр не даёт ложного распознавания (0 ключевых точек, 0 пар).

## Проверки API (27)

- `GET /api/health`, `GET /api/admin/status`.
- Защита: `GET /api/projects` без входа → 401; `GET /api/auth/me`.
- Вход: неверный пароль → 401; `POST /api/auth/logout` закрывает сессию.
- Статика: `/` отдаёт HTML, SPA-маршрут `/ar/:code`, файлы движка
  `/external/xr.js` и `/external/xr-tracking.js`.
- Ошибки: неизвестный `/api/...` → 404 JSON, несуществующий проект → 404.
- Валидация загрузки: без фото → 400; видео не MP4/MOV → 400.
- Проект: статус `ready`, оценка изображения, размеры и длительность видео.
- Медиа: изображение, видео с `Range` → 206 и `Content-Range`.
- QR-коды PNG и SVG.
- Публичные AR-эндпоинты: конфиг `/api/ar/:code` (локальные URL движка и
  чанка SLAM), Image Target JSON и изображение цели, исходное изображение,
  видео 200/206, счётчик просмотров, неизвестный код → 404.
- `PATCH` настроек, `POST /recompile` (202, повторный запуск 409, итог
  `ready`), `DELETE` проекта.

## Движки и цели (19)

`tests/engines.test.mjs`, отдельно: `npm run test:engines`.

- `GET /api/engines`: три движка с явными статусами
  (`8thwall-oss: ready`, `mindar: ready`, `opencv-wasm: experimental`),
  версиями, лицензиями, режимами трекинга, форматами, режимами компиляции и
  `statusReason`.
- Локальные файлы MindAR 1.2.5 (`mindar-image-three.prod.js`,
  `mindar-image.prod.js`) отдаются сервером (200).
- `/api/ar/:code?engine=unknown` → `404 ENGINE_UNKNOWN`.
- `/api/ar/:code?engine=mindar` без `.mind` → `409 TARGET_NOT_READY` (без
  молчаливой подмены движка).
- `GET /api/projects/:id/targets`: цели 8th Wall (JSON) и `opencv-wasm`
  (признаки) с версиями движка/компилятора, форматом, контрольными суммами и
  хешем исходного изображения; у `opencv-wasm` 398 ключевых точек.
- `/api/ar/:code?engine=opencv-wasm` → конфиг гомографического трекера,
  `/api/ar/:code/target.features.json` → `vportal-planar-features-v1`.
- `POST .../targets/mindar/compile` → `422 CLIENT_COMPILE_REQUIRED`;
  неизвестный движок → 404.
- `POST .../targets/opencv-wasm/compile` → 202, цель пересобрана (`ready`).
- `PUT .../targets/mindar` с мусором → 400, цель не становится готовой
  (`/api/ar/:code?engine=mindar` по-прежнему 409).
- `POST .../targets/compile-all` → 202: `queued = 8thwall-oss, opencv-wasm`,
  `skipped = mindar (clientCompile)`; пересборка 8th Wall завершается `ready`.
- `PATCH defaultEngine`: `mindar` без `.mind` → 409, неизвестный → 400,
  `opencv-wasm` → 200 и `/api/ar/:code` без `?engine` отдаёт `opencv-wasm`;
  возврат `8thwall-oss`.
- `POST /api/auth/password`: неверный текущий пароль → 401, короткий новый →
  400, успешная смена → 200, старая сессия → 401, новая сессия → 200,
  проект доступен (данные не потеряны); пароль восстанавливается, новая
  сессия действительна.

## Резервное копирование (5)

`tests/backup.test.mjs`, отдельно: `npm run test:backup`.

- `backup` создаёт согласованный снимок SQLite (`VACUUM INTO`), копирует
  `media/` и `targets/`, пишет `manifest.json` (`vportal-backup-v1`) с
  контрольными суммами и размерами файлов.
- `verify` подтверждает целостность БД (`integrity_check`) и контрольные
  суммы файлов.
- `restore` восстанавливает БД и файлы в новый каталог и проверяет
  целостность и число проектов/целей.
- Повреждённая копия (изменённый файл) отклоняется и `verify`, и `restore`.
- `restore` в непустой каталог без `--force` отклоняется; с `--force`
  выполняется и создаёт страховочную копию `<data>.pre-restore-<ts>`.

## Проверка трекинга с подставной камерой (23)

Headless Chrome запускается с флагами:

```
--use-fake-device-for-media-stream
--use-fake-ui-for-media-stream
--use-file-for-fake-video-capture=<y4m>
--use-angle=swiftshader --enable-unsafe-swiftshader
```

Страница `/ar/{code}` открывается по HTTP на `127.0.0.1` (браузер считает
этот адрес безопасным для камеры). Все результаты ниже — **виртуальная
камера**, не физические Android/iPhone.

### 8th Wall (`/ar/{code}`) — 7 проверок

- конфиг загружен; камера запущена (fake device), статус в HUD меняется;
- движок нашёл цель: «Портрет найден» (4.8 с с учётом запуска движка и
  загрузки чанка `slam`, лимит 60 с);
- движок 8th Wall загружен с локального сервера (`/external/xr.js`),
  запросов к внешним адресам нет;
- создан AR-холст `#vportal-canvas`;
- видео воспроизводится (`readyState >= 2`, `currentTime > 0`).

### opencv-wasm (`/ar/{code}?engine=opencv-wasm`) — 7 проверок

- конфиг загружен, в интерфейсе предупреждение об экспериментальном движке;
- камера запущена, статус в HUD;
- цель найдена за 0.4 с (детектирование FAST/BRIEF + RANSAC в Web Worker);
- созданы WebGL-оверлей `canvas.vp-ar-overlay` и видеокамера
  `video.vp-ar-camera`;
- Web Worker трекера загружен с локального сервера
  (`/assets/trackerWorker-*.js`);
- видео воспроизводится; внешних запросов нет.

### MindAR (`/ar/{code}?engine=mindar`) — 8 проверок + компиляция цели

Перед проверкой тест входит в админку, открывает страницу проекта и нажимает
«Собрать .mind» / «Пересобрать .mind»: локальный компилятор MindAR в браузере
собирает `.mind` (около 714 КБ) и загружает его на сервер
(`PUT /api/projects/:id/targets/mindar`). Тест ждёт статус `ready` до 180 с;
если компиляция не удалась, проверка честно падает с текстом ошибки.

- цель `.mind` скомпилирована и загружена;
- конфиг загружен; камера запущена, статус в HUD;
- цель найдена за 9.9 с (включая загрузку `.mind` и прогрев MindAR);
- рантайм MindAR 1.2.5 загружен локально, `MindARThree` создан;
- камера и WebGL-холст MindAR созданы;
- видео воспроизводится; внешних запросов нет.

Если трекинг не сработал, в консоль печатается хвост логов Chrome, а снимок
экрана сохраняется во временный каталог артефактов.

## Требования и настройки

- Node.js 22 или новее (проверено на Node 24.12; если `node` в `PATH`
  указывает на другую версию, `better-sqlite3` может не загрузиться —
  запускайте тем Node, для которого ставились зависимости).
- Google Chrome или Chromium. Если браузер не найден в стандартном месте,
  задайте путь: `CHROME_PATH=/path/to/chrome npm test`.
  На Linux и macOS Chrome ищется в `PATH` и `/Applications`.
- Если Chrome не найден, `npm test` выводит `SKIP` для трекинга и завершается
  успешно; остальные наборы при этом выполняются.
- Переменные: `CHROME_PATH` — путь к браузеру.

## Отдельные команды

```bash
npm run test:vision    # алгоритмы трекера (без сервера и браузера)
npm run test:api       # только API (сервер поднимается сам)
npm run test:engines   # реестр движков, цели, смена пароля
npm run test:backup    # резервное копирование и восстановление
npm run test:tracking  # только трекинг (сервер поднимается сам)
node tests/run.mjs --api-only
node tests/run.mjs --tracking-only
node tests/run.mjs --vision-only
```

## Структура

| Файл | Назначение |
| --- | --- |
| `tests/run.mjs` | Оркестратор: сервер, проект, все наборы проверок |
| `tests/vision.test.mjs` | Алгоритмы плоского трекера (feature-worker, FAST/BRIEF/RANSAC, LK) |
| `tests/api.test.mjs` | Проверки REST API |
| `tests/engines.test.mjs` | Реестр движков, цели по движкам, `.mind`, смена пароля |
| `tests/backup.test.mjs` | backup / verify / restore |
| `tests/tracking.test.mjs` | Трекинг в headless Chrome для трёх движков |
| `tests/lib/server.mjs` | Запуск сервера с временными данными |
| `tests/lib/client.mjs` | Вход, загрузка проекта, ожидание готовности |
| `tests/lib/fixtures.mjs` | Генерация изображения-цели и Y4M-потока |
| `tests/lib/cdp.mjs` | Запуск Chrome и работа через DevTools Protocol |
| `tests/lib/report.mjs` | Вывод PASS/FAIL/SKIP и итог |
| `tests/fixtures/test.mp4` | Тестовый ролик H.264/AAC |
| `tests/docker/container-check.mjs` | Проверки внутри контейнера |
| `.github/workflows/docker-check.yml` | Сборка образа и проверки в GitHub Actions |

## Проверка Docker-образа

Локально образ не проверяется: нужен работающий Docker. Проверка идёт в
GitHub Actions, файл `.github/workflows/docker-check.yml`.
Запуск: вкладка **Actions** → **Docker check** → **Run workflow**.

Что делает запуск:

1. `docker build` собирает образ из `Dockerfile` (перед `vite build`
   выполняется `node web/scripts/copy-engine.mjs`, поэтому в
   `web/dist/external` попадают 8th Wall и MindAR).
2. Запускает контейнер с переменными `ADMIN_PASSWORD`, `SECURE_COOKIES=false`.
3. Ждёт ответа `/api/health`.
4. Проверяет `ffmpeg -version` и `ffprobe -version` внутри контейнера.
5. Запускает `tests/docker/container-check.mjs` внутри контейнера:
   файлы движков (`/external/xr.js`, `/external/xr-tracking.js`,
   `/external/mindar/*`), `GET /api/engines` (три движка), вход в админку,
   создание проекта, Image Target, обработка видео, ответы `/api/ar/:code`.

Если шаг упал, в логе печатаются логи контейнера.

Тот же скрипт можно запустить на своём сервере с Docker:

```bash
docker build -t vportal:check .
docker run -d --name vportal -p 3000:3000 \
  -e PUBLIC_BASE_URL=http://127.0.0.1:3000 \
  -e ADMIN_PASSWORD=test-admin-password-1 -e SECURE_COOKIES=false \
  vportal:check
docker cp tests/docker/container-check.mjs vportal:/app/container-check.mjs
docker cp tests/fixtures/test.mp4 vportal:/tmp/test.mp4
docker exec -e BASE_URL=http://127.0.0.1:3000 -e VIDEO_PATH=/tmp/test.mp4 \
  vportal node /app/container-check.mjs
```

Проверка на реальных телефонах описана в
[docs/TESTING-ANDROID-iOS.md](TESTING-ANDROID-iOS.md). Результаты
виртуальных измерений и их отличия от натурных — в
[docs/COMPARISON.md](COMPARISON.md) и [docs/LIMITATIONS.md](LIMITATIONS.md).
