# Архитектура и модули

Сервис разделён на независимые модули. Замена AR-движка, проигрывателя или
хранилища не требует переработки остальных частей.

## Общая схема

```
Телефон (браузер / WebView)
   │  HTTPS
   ▼
Caddy (443) ──► Fastify (3000, только внутри сети)
                  ├─ /api/...        Project API (в т.ч. /api/engines)
                  ├─ /external/...   рантаймы движков (8th Wall, MindAR)
                  ├─ /media/...      фото и видео проектов
                  ├─ /targets/...    собранные артефакты целей
                  └─ /               собранный web (Vue)
```

Хранение: SQLite `data/app.db`, файлы в `data/media/{code}` и
`data/targets/{code}`, временные файлы в `data/tmp`.

## Реестр AR-движков

Единственный источник правды для идентификаторов, версий, лицензий,
возможностей и доступности рантайма —
`server/src/modules/ar-engine-adapter/index.js`. Проигрыватель, лаборатория,
админка и API используют только его (`GET /api/engines`, `getAdapter(id)`).

| id | Версия | Режим трекинга | Формат цели | Компиляция | Статус |
| --- | --- | --- | --- | --- | --- |
| `8thwall-oss` | 0.1.0 (компилятор 1.0.0) | `pose` | `8thwall-image-target-json` | сервер (`worker.js`) | `ready`, если есть `web/dist/external/xr.js` и `xr-tracking.js` |
| `mindar` | 1.2.5 (компилятор 1.2.5) | `pose` | `mindar-mind` (`.mind`) | браузер администратора (`mindar-image.prod.js`), загрузка `PUT .../targets/mindar` | `ready`, если есть `web/dist/external/mindar/*` |
| `opencv-wasm` | 0.1.0-exp | `homography` | `vportal-planar-features-json` (`target-features.json`) | сервер (`feature-worker.js`) | `experimental` всегда; причина в `statusReason` |

Статусы:

- `ready` — рантайм на месте, движок можно выбирать по умолчанию и открывать
  в проигрывателе при готовой цели;
- `experimental` — движок работает, но имеет задокументированные ограничения
  (для `opencv-wasm`: нет 3D-позы, только гомография);
- `unavailable` — нет локальных файлов рантайма; движок нельзя выбрать по
  умолчанию и использовать для публичного просмотра, API вернёт
  `409 ENGINE_UNAVAILABLE` с причиной.

Сервер никогда не подменяет движок молча: `GET /api/ar/:code?engine=<id>`
возвращает `404 ENGINE_UNKNOWN` для неизвестного id, `409 TARGET_NOT_READY`
для движка без готового артефакта цели и `409 ENGINE_UNAVAILABLE` для
недоступного рантайма.

### Клиентский контракт

`web/src/modules/ar/engineAdapter.ts` описывает:

- `AREngineAdapter`: `id`, `name`, `version`, `license`, `trackingMode`,
  `status`, `statusReason`, `capabilities`, `createSession(options)`;
- `AREngineSession`: `start()`, `stop()`, `pause()`, `resume()`,
  `setSmoothing()`, `tracking()`; события передаются через `callbacks`:
  `onTargetFound`, `onTargetUpdated`, `onTargetLost`, `onFrame`, `onCorners`,
  `onCameraStatus`, `onError`, `onEngineLog`;
- `TrackingResult`: `pose` (3D-поза, если движок её отдаёт) или `homography`
  (3×3, только для движков с `trackingMode: 'homography'`), а также `width` и
  `height` цели. Адаптер с гомографией не возвращает 3D-позу и не синтезирует
  её из гомографии.

`web/src/modules/ar/engineRegistry.ts` загружает адаптеры динамическим
`import()` (`loadAdapter(id)`, `createEngineSession(id, options)`), поэтому
переключение движка не требует перезагрузки сервера. Каждая сессия при
`stop()` освобождает MediaStream, WebGL-контекст, текстуры, обработчики и
таймеры; повторный `start()` во время активной сессии отклоняется.

### Адаптеры

- `eighthWallAdapter.ts` — контрольный движок. Загружает `/external/xr.js`,
  затем чанк `slam` (`/external/xr-tracking.js`), без которого
  `XR8.XrController` равен `null`; создаёт пайплайн `XrController` +
  `Threejs`, накладывает видео на плоскость цели, переживает потерю и
  повторный захват цели, поддерживает паузу и остановку.
- `mindarAdapter.ts` — `MindARThree` из `mindar-image-three.prod.js`. Перед
  загрузкой бандла задаёт `window.THREE` и `window.CSS3DRenderer_js` из
  `three/examples/jsm/renderers/CSS3DRenderer.js` (встроенная заглушка бандла
  иначе падает). Поза — `anchor.group.matrix` (4×4), сглаживание — параметры
  фильтра MindAR (`filterMinCF`, `filterBeta`, `warmupTolerance`,
  `missTolerance`).
- `opencvWasmAdapter.ts` + `opencv/trackerWorker.ts` — экспериментальный
  плоский трекер. Видео-кадр уменьшается до 480 px по ширине и передаётся в
  Web Worker; воркер выполняет детектирование FAST-9 + повёрнутый BRIEF-256,
  сопоставление с дескрипторами цели (Хэмминг, ratio test), RANSAC-гомографию,
  проверку четырёх углов; между детекциями точки сопровождаются пирамидальным
  Лукасом–Канадой; при потере — повторное детектирование. Наложение видео —
  WebGL-шейдер по четырём углам (`PerspectiveVideoRenderer`). Алгоритмы лежат
  в `server/src/modules/vision/features.js` и общие для серверного
  `feature-worker.js` и браузерного воркера (Vite собирает его как отдельный
  ES-модуль).

## Сервер (`server/src`)

| Модуль | Файлы | Ответственность |
| --- | --- | --- |
| Конфигурация | `config.js` | Переменные окружения, пути, лимиты |
| БД | `db.js` | Схема SQLite, WAL, миграции (`video_warning`, `default_engine`, `project_targets`) |
| Auth | `modules/auth/index.js` | Администратор, scrypt, сессии в cookie, смена пароля с отзывом сессий |
| Media Storage | `modules/media-storage/index.js` | Проверка файлов по сигнатурам, коды проектов, каталоги |
| Image Target Compiler | `modules/image-target-compiler/` | `worker.js` — 8th Wall Image Target в дочернем процессе; `feature-worker.js` — `target-features.json` для плоского трекера; `quality.js` — эвристическая оценка изображения |
| Vision | `modules/vision/features.js` | FAST-9, BRIEF-256, сопоставление, RANSAC-гомография, проверка углов, пирамидальный Лукас–Канада |
| Video Processor | `modules/video-processor/index.js` | `ffprobe`, `faststart`, перепаковка или H.264/AAC, предупреждение без FFmpeg |
| AR Engine Adapter | `modules/ar-engine-adapter/index.js` | Реестр движков, статусы, публичный конфиг проигрывателя, URL целей и чанков |
| Project API | `modules/project-api/index.js` | REST API, QR-коды, цели по движкам, публичные AR-эндпоинты, rate-limit |
| Backup | `scripts/backup.mjs` | Снимок SQLite (`VACUUM INTO`), копия `media/` и `targets/`, `manifest.json`, проверка и восстановление |

Точка входа — `server/src/index.js`: подключает плагины, статические
каталоги, API, SPA-фолбэк для маршрутов `/ar/:code`, `/lab`, `/admin/*`.

## Модель данных

`projects` — по-прежнему один проект = одно исходное изображение + одно видео
(+ `default_engine`, `quality_report`, `video_warning`, ...). Старые колонки
`target_json`/`target_name` сохранены для совместимости.

`project_targets` — независимые артефакты целей, по одному на пару
`(project_id, engine_id)`:

| Поле | Назначение |
| --- | --- |
| `engine_id` | `8thwall-oss`, `mindar`, `opencv-wasm` |
| `engine_version`, `compiler_version` | Версия движка и компилятора на момент сборки |
| `format` | Формат артефакта (`8thwall-image-target-json`, `mindar-mind`, `vportal-planar-features-json`) |
| `file_path` | Файл относительно `data/targets/{code}` |
| `status`, `error` | `ready` / `compiling` / `error` и текст ошибки |
| `checksum` | sha256 артефакта |
| `source_image_hash` | sha256 исходного изображения, из которого собран артефакт |
| `meta_json` | Ширина, высота, число ключевых точек, компилятор и т.п. |
| `created_at`, `updated_at` | Даты создания и обновления |

Миграция при запуске (`db.js`):

1. `ALTER TABLE projects ADD COLUMN ...` для `video_warning` и
   `default_engine`, если их нет.
2. Для проектов со старым `target_json` создаётся строка `project_targets` с
   `engine_id = '8thwall-oss'`, форматом `8thwall-image-target-json`,
   контрольной суммой существующего JSON и хешем изображения
   (`INSERT OR IGNORE`). Коды проектов и QR-коды не меняются; при
   отсутствии `default_engine` API использует `8thwall-oss`.

Несовместимые форматы не смешиваются: у каждого движка свой файл
(`target.json` + `luminance.*`, `target.mind`, `target-features.json`) и свой
эндпоинт выдачи.

## Поток данных проекта

1. Админ загружает фото и видео (`POST /api/projects`).
2. `media-storage` проверяет файлы, `video-processor` читает метаданные.
3. В очереди компиляции: `worker.js` собирает 8th Wall Image Target,
   `feature-worker.js` — `target-features.json` для `opencv-wasm`; каждый
   результат пишется в `project_targets` (UPSERT). Статус проекта:
   `compiling` → `ready` или `error`.
4. Цель MindAR (`.mind`) собирается отдельно в браузере администратора на
   странице проекта (`mindar-image.prod.js` → `compileImageTargets` →
   `exportData` → `PUT /api/projects/:id/targets/mindar`).
5. Телефон открывает `/ar/{code}` (или `?engine=<id>`), получает конфиг
   (`GET /api/ar/:code`), артефакт выбранного движка, изображение и видео;
   адаптер находит портрет и накладывает видео.

## Очередь компиляции

Компиляция запускается в дочерних процессах с таймаутом
`COMPILE_TIMEOUT_MS`, временные файлы удаляются после завершения, повторный
запрос во время активной компиляции получает `409`. Задачи
`opencv-wasm` выполняются в собственной очереди (`${id}:opencv-wasm`) и не
блокируют повторную сборку `8thwall-oss`.

## Резервное копирование

`scripts/backup.mjs`:

- `backup` — `VACUUM INTO` для согласованного снимка SQLite (WAL не мешает),
  копирование `media/` и `targets/`, запись `manifest.json` (формат
  `vportal-backup-v1`, размеры и sha256 каждого файла, счётчики);
- `verify` — сверка контрольных сумм и списка файлов, `PRAGMA
  integrity_check`, число проектов;
- `restore` — требует `--force` для непустого каталога данных, делает
  страховочную копию `<data>.pre-restore-<timestamp>`, удаляет устаревшие
  `-wal`/`-shm`, копирует файлы обратно и проверяет целостность.

## Замена или добавление AR-движка

1. Реализовать `AREngineAdapter` и `AREngineSession` в
   `web/src/modules/ar/`.
2. Зарегистрировать адаптер в `web/src/modules/ar/engineRegistry.ts`.
3. Описать движок в `server/src/modules/ar-engine-adapter/index.js`
   (версия, лицензия, режим трекинга, формат цели, режим компиляции, файлы
   рантайма, возможности).
4. Если движку нужен новый формат цели — добавить ветку в `targetUrls`,
   эндпоинт выдачи и сборку артефакта.

API, админ-панель, хранилище и лаборатория при этом не меняются, если новый
адаптер возвращает те же события (`onTargetFound`, `onTargetLost`,
`onFrame`, `onCorners`, `onCameraStatus`, `onError`).

## Будущие клиенты

Один сервер может обслуживать браузер, Android- и iOS-приложение: все
клиенты используют один и тот же REST API и публичные AR-эндпоинты. Для
упаковки в приложение подходит Capacitor с `server.url` на HTTPS-адрес
сервиса (см. `docs/TESTING-ANDROID-iOS.md`).
