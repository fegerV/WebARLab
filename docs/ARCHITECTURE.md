# Архитектура и модули

Сервис разделён на независимые модули. Замена AR-движка, проигрывателя или
хранилища не требует переработки остальных частей.

## Общая схема

```
Телефон (браузер / WebView)
   │  HTTPS
   ▼
Caddy (443) ──► Fastify (3000, только внутри сети)
                  ├─ /api/...        Project API
                  ├─ /external/...   файлы движка 8th Wall (локально)
                  ├─ /media/...      фото и видео проектов
                  ├─ /targets/...    собранные Image Targets
                  └─ /               собранный web (Vue)
```

Хранение: SQLite `data/app.db`, файлы в `data/media/{code}` и
`data/targets/{code}`, временные файлы в `data/tmp`.

## Сервер (`server/src`)

| Модуль | Файлы | Ответственность |
| --- | --- | --- |
| Конфигурация | `config.js` | Переменные окружения, пути, лимиты |
| БД | `db.js` | Схема SQLite, WAL, создание таблиц |
| Auth | `modules/auth/index.js` | Администратор, scrypt, сессии в cookie |
| Media Storage | `modules/media-storage/index.js` | Проверка файлов по сигнатурам, коды проектов, каталоги |
| Image Target Compiler | `modules/image-target-compiler/` | Запуск `@8thwall/image-target-cli` в отдельном процессе (`worker.js`), таймаут, оценка пригодности (`quality.js`) |
| Video Processor | `modules/video-processor/index.js` | `ffprobe` (или запасной разбор заголовка MP4/MOV), проверка `faststart`, перепаковка или H.264/AAC, предупреждение без FFmpeg |
| AR Engine Adapter | `modules/ar-engine-adapter/index.js` | Описание движка и публичный конфиг проигрывателя, URL чанков |
| Project API | `modules/project-api/index.js` | REST API, QR-коды, публичные AR-эндпоинты, rate-limit |

Точка входа — `server/src/index.js`: подключает плагины, статические
каталоги, API, SPA-фолбэк для маршрутов `/ar/:code`, `/lab`, `/admin/*`.

## Клиент (`web/src`)

| Модуль | Файлы | Ответственность |
| --- | --- | --- |
| AR Engine Adapter | `modules/ar/engineAdapter.ts`, `modules/ar/eighthWallAdapter.ts` | Контракт `AREngineAdapter` / `AREngineSession` и реализация для 8th Wall |
| Tracking Controller | `modules/ar/trackingController.ts` | Сглаживание позы (One Euro), т.к. движок не даёт настроек сглаживания |
| Video Player | `modules/ar/videoPlayer.ts` | `<video>`, текстура, резервный режим по центру экрана |
| Diagnostics | `modules/diagnostics/metrics.ts`, `exporter.ts` | Сбор показателей, определение возможностей браузера, экспорт JSON/CSV |
| API-клиент | `api/client.ts` | Обёртка над fetch, обработка ошибок |
| Экраны | `views/` | Вход, проекты, редактор, проигрыватель `/ar/:code`, лаборатория `/lab` |

## Замена AR-движка

1. Реализовать `AREngineAdapter` и `AREngineSession` в
   `web/src/modules/ar/`.
2. Описать движок в `server/src/modules/ar-engine-adapter/index.js`
   (URL скрипта, чанки, ресурсы).
3. Выбрать адаптер через `AR_ENGINE_ADAPTER` в `.env`.

API, админ-панель, хранилище и лаборатория при этом не меняются, если новый
адаптер возвращает те же коллбэки (`onTargetFound`, `onTargetLost`,
`onFrame`, `onCorners`, `onError`, `onCameraStatus`).

## Поток данных проекта

1. Админ загружает фото и видео (`POST /api/projects`).
2. `media-storage` проверяет файлы, `video-processor` читает метаданные.
3. `image-target-compiler` в дочернем процессе собирает Image Target и
   считает эвристическую оценку изображения.
4. Статус проекта: `compiling` → `ready` или `error`.
5. Телефон открывает `/ar/{code}`, получает конфиг (`GET /api/ar/:code`),
   цель, изображение и видео; движок находит портрет и накладывает видео.

## Будущие клиенты

Один сервер может обслуживать браузер, Android- и iOS-приложение: все
клиенты используют один и тот же REST API и публичные AR-эндпоинты. Для
упаковки в приложение подходит Capacitor с `server.url` на HTTPS-адрес
сервиса (см. `docs/TESTING-ANDROID-iOS.md`).
