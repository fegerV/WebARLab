# REST API

Базовый адрес — `PUBLIC_BASE_URL` (например, `https://ar.example.ru`).
Формат ответов — JSON. Ошибки возвращаются в виде
`{"message": "...", "code": "..."}`; поле `code` присутствует у ошибок 4xx,
если у неё есть машиночитаемый код (см. раздел «Коды ошибок»).

## Авторизация

Панель и управляющие эндпоинты требуют cookie `vp_session`, которую выдаёт
`POST /api/auth/login`. Cookie `HttpOnly`, `SameSite=Lax`; флаг `Secure`
зависит от `SECURE_COOKIES` (для HTTPS — `true`).

| Метод | Путь | Доступ | Описание |
| --- | --- | --- | --- |
| GET | `/api/health` | публичный | `{ok: true, time}` |
| GET | `/api/admin/status` | публичный | `{hasAdmin}` — есть ли администратор |
| GET | `/api/engines` | публичный | `{engines: [...]}` — реестр AR-движков (см. ниже) |
| POST | `/api/auth/login` | публичный | Тело `{username, password}`. Лимит 8 попыток за 5 минут |
| POST | `/api/auth/logout` | публичный | Удаляет сессию |
| GET | `/api/auth/me` | админ | `{username}` |
| POST | `/api/auth/password` | админ | Смена пароля: `{currentPassword, newPassword}`. Лимит 10 попыток за 15 минут |

`POST /api/auth/password`:

- неверный текущий пароль → `401`;
- новый пароль короче 12 символов или совпадает с текущим → `400`;
- успех → `200 {ok: true, username}`; все сессии пользователя отзываются,
  текущему браузеру выдаётся новая cookie сессии; проекты, медиа и цели не
  затрагиваются. Удалять `data/app.db` для смены пароля не нужно.

## AR-движки

`GET /api/engines` возвращает массив описаний:

```json
{
  "engines": [
    {
      "id": "8thwall-oss",
      "name": "8th Wall (open source, MIT)",
      "version": "0.1.0",
      "license": "MIT",
      "trackingMode": "pose",
      "status": "ready",
      "statusReason": null,
      "description": "...",
      "targetFormat": "8thwall-image-target-json",
      "targetExtension": ".json",
      "compileMode": "server",
      "scriptUrl": "/external/xr.js",
      "chunks": {"slam": "/external/xr-tracking.js"},
      "runtimeDir": "/external/",
      "compilerVersion": "1.0.0",
      "capabilities": {
        "imageTargets": true, "slam": false, "face": true, "sky": true,
        "keyRequired": false, "cloudRequired": false,
        "runtimeSmoothing": false, "targetQualityApi": false,
        "cameraInfo": false, "frameLatency": false
      }
    }
  ]
}
```

- `id`: `8thwall-oss` | `mindar` | `opencv-wasm`.
- `status`: `ready` | `experimental` | `unavailable`.
- `statusReason`: причина статуса (для `experimental` и `unavailable`), иначе
  `null`.
- `trackingMode`: `pose` (3D-поза) или `homography` (только 2D-гомография).
- `compileMode`: `server` (цель собирает сервер) или `client` (цель собирается
  в браузере администратора и загружается через `PUT .../targets/mindar`).
- `capabilities.runtimeSmoothing` — движок принимает настройки сглаживания;
  `cameraInfo` — движок сообщает реальное разрешение камеры; `frameLatency` —
  доступна измеримая задержка обработки кадра.

## Проекты (админ)

| Метод | Путь | Описание |
| --- | --- | --- |
| GET | `/api/projects` | `{projects: [...]}` |
| GET | `/api/projects/:id` | `{project}` |
| POST | `/api/projects` | Создать проект: `multipart/form-data` |
| PATCH | `/api/projects/:id` | Изменить `title`, `description`, `soundDefault`, `centerFallbackDefault`, `defaultEngine` |
| POST | `/api/projects/:id/recompile` | Пересобрать цель 8th Wall (202) |
| DELETE | `/api/projects/:id` | Удалить проект, цели и файлы |
| GET | `/api/projects/:id/image` | Исходное изображение |
| GET | `/api/projects/:id/video` | Видео |
| GET | `/api/projects/:id/qr.png` | QR-код PNG (`?size=256..1200`) |
| GET | `/api/projects/:id/qr.svg` | QR-код SVG |

Поля `multipart` для `POST /api/projects`:

- `image` (обязательно) — JPG, PNG или WebP, до `MAX_IMAGE_MB` (15 МБ).
- `video` (обязательно) — MP4 или MOV, до `MAX_VIDEO_MB` (200 МБ).
  Сервер сохраняет файл как `video.mp4`; MOV принимается по сигнатуре
  контейнера ISO BMFF.
- `title` — название (по умолчанию «Без названия»).
- `description` — описание.
- `soundDefault` — `"false"` отключает звук по умолчанию.
- `centerFallbackDefault` — `"true"` включает режим по центру по умолчанию.

Объект проекта: `id`, `code`, `title`, `description`, `status`
(`compiling` / `ready` / `error`), `progress`, `stage`, `error`, `quality`
(оценка 0–100, части и советы), `image` (`url`, `width`, `height`), `video`
(`url`, `width`, `height`, `duration`, `transcoded`, `warning`), `soundDefault`,
`centerFallbackDefault`, `defaultEngine`, `targets` (массив артефактов, см.
ниже), `views`, `arUrl`, `labUrl`, `qrUrl`, `createdAt`, `updatedAt`.

`PATCH /api/projects/:id` с `defaultEngine`:

- неизвестный движок → `400`;
- движок `unavailable` → `409`;
- у движка нет готовой цели (`error` или нет артефакта) → `409`;
- успех → `200 {project}`; публичный `/api/ar/:code` без `?engine` начнёт
  отдавать этот движок.

## Цели по движкам

Один проект может иметь несколько независимых артефактов цели — по одному на
движок.

| Метод | Путь | Доступ | Описание |
| --- | --- | --- | --- |
| GET | `/api/projects/:id/targets` | админ | `{targets: [...]}` |
| POST | `/api/projects/:id/targets/compile-all` | админ | Собрать все поддерживаемые цели (202) |
| POST | `/api/projects/:id/targets/:engine/compile` | админ | Собрать/пересобрать цель движка (202) |
| PUT | `/api/projects/:id/targets/mindar?width=&height=` | админ | Загрузить готовый `.mind` (тело `application/octet-stream`, до 50 МБ) |

Объект артефакта цели (`targets[]` и `project.targets[]`):

```json
{
  "engineId": "opencv-wasm",
  "engineName": "OpenCV WASM (экспериментальный)",
  "engineVersion": "0.1.0-exp",
  "compilerVersion": "0.1.0-exp",
  "format": "vportal-planar-features-json",
  "status": "ready",
  "error": null,
  "checksum": "sha256...",
  "sourceImageHash": "sha256...",
  "meta": {"width": 360, "height": 480, "keypoints": 398},
  "fileUrl": "/api/ar/<code>/target.features.json",
  "createdAt": 1790000000000,
  "updatedAt": 1790000000000
}
```

`status`: `compiling` | `ready` | `error`. `meta` зависит от движка: для
`opencv-wasm` — `width`, `height`, `keypoints`; для `mindar` — `width`,
`height`, `compiler`, `compiledIn`; для `8thwall-oss` — `meta` может быть
`null`.

`POST /api/projects/:id/targets/compile-all` возвращает
`{queued: [...], skipped: [...], project}`:

- в `queued` — движки с `compileMode: "server"`, поставленные в очередь;
- в `skipped` — `unavailable` движки (с причиной) и движки с
  `compileMode: "client"` (`clientCompile: true`, причина — компиляция в
  браузере администратора).

`POST /api/projects/:id/targets/:engine/compile`:

- неизвестный движок → `404`;
- движок `unavailable` → `409`;
- `compileMode: "client"` (MindAR) → `422` с кодом `CLIENT_COMPILE_REQUIRED`;
- компиляция этого движка уже идёт → `409`;
- успех → `202 {project}`; результат появляется в `project.targets` со
  статусом `ready` или `error` (с текстом ошибки).

`PUT /api/projects/:id/targets/mindar`:

- тело — бинарный `.mind` (не multipart), `Content-Type:
  application/octet-stream`; допустимый размер 512 байт … 50 МБ;
- проверяется, что это не HTML/JSON и что в файле есть `matchingData` и
  `trackingData`; иначе `400`;
- успех → `200 {project}`; артефакт сохраняется как `data/targets/{code}/target.mind`,
  в `project_targets` пишутся `engine_version`, `compiler_version`,
  `format: "mindar-mind"`, `checksum`, `source_image_hash`.

## Публичные AR-эндпоинты

Доступны без входа, только для проектов в статусе `ready`.

| Метод | Путь | Описание |
| --- | --- | --- |
| GET | `/api/ar/:code` | Конфиг проигрывателя: проект, движок, цель, видео. `?engine=<id>` — явный выбор движка. Лимит 120 запросов/мин |
| GET | `/api/ar/:code/target` | JSON Image Target 8th Wall (URL `imagePath` уже подставлен) |
| GET | `/api/ar/:code/target.mind` | Артефакт цели MindAR (`.mind`) |
| GET | `/api/ar/:code/target.features.json` | Артефакт цели плоского трекера (`vportal-planar-features-v1`) |
| GET | `/api/ar/:code/target-image` | Изображение цели (luminance для 8th Wall; исходное изображение для остальных; `?engine=`) |
| GET | `/api/ar/:code/image` | Исходное изображение |
| GET | `/api/ar/:code/video` | Видео, поддержка `Range` (206) |
| GET | `/api/ar/:code/qr.png` | QR-код на страницу `/ar/:code` |
| POST | `/api/ar/:code/view` | Увеличить счётчик просмотров. Лимит 30 запросов/мин |

`GET /api/ar/:code` без `?engine` использует `project.defaultEngine` (для
старых проектов без значения — `8thwall-oss`). Сервер не подменяет движок
молча:

- неизвестный `?engine` → `404`, `code: "ENGINE_UNKNOWN"`;
- движок без локальных файлов рантайма → `409`, `code: "ENGINE_UNAVAILABLE"`;
- у движка нет готовой цели (нет артефакта, `error` или `compiling`) →
  `409`, `code: "TARGET_NOT_READY"`.

Ответ `GET /api/ar/:code`:

```json
{
  "project": {
    "code": "a1b2c3d4e5", "title": "...", "description": "...", "targetName": "...",
    "image": {"url": "/api/ar/<code>/image", "width": 720, "height": 960},
    "soundDefault": true, "centerFallbackDefault": false,
    "defaultEngine": "8thwall-oss"
  },
  "engine": {
    "id": "mindar", "adapter": "mindar", "name": "MindAR", "version": "1.2.5",
    "license": "MIT", "trackingMode": "pose", "status": "ready",
    "targetFormat": "mindar-mind", "compileMode": "client",
    "scriptUrl": "https://<host>/external/mindar/mindar-image-three.prod.js",
    "compilerUrl": "https://<host>/external/mindar/mindar-image.prod.js",
    "chunks": {}, "runtimeDir": "https://<host>/external/mindar/",
    "capabilities": {"imageTargets": true, "...": true},
    "target": {"jsonUrl": "/api/ar/<code>/target.mind", "url": "/api/ar/<code>/target.mind",
               "imageUrl": "/api/ar/<code>/target-image?engine=mindar",
               "name": "...", "format": "mindar-mind"}
  },
  "target": {"jsonUrl": "...", "url": "...", "imageUrl": "...", "name": "...",
             "format": "mindar-mind", "width": 720, "height": 960, "checksum": "sha256..."},
  "video": {"url": "/api/ar/<code>/video", "width": 720, "height": 1280, "duration": 12.5}
}
```

Коды проектов — 10 случайных символов; перебор ограничен rate-limit.

## Статические каталоги

| Путь | Каталог |
| --- | --- |
| `/external/...` | `web/dist/external` — рантаймы движков: `xr.js`, `xr-tracking.js`, `mindar/mindar-image.prod.js`, `mindar/mindar-image-three.prod.js` |
| `/media/...` | `data/media` — фото и видео проектов |
| `/targets/...` | `data/targets` — собранные артефакты целей |
| `/` | `web/dist` — SPA; остальные GET-маршруты отдают `index.html` |

Поле `video.transcoded` равно `true`, если сервер подготовил оптимизированный
файл (`video-h264.mp4`): перекодировал или перепаковал с `faststart`.
Поле `video.warning` содержит текст предупреждения (например, FFmpeg не
найден или не смог обработать файл) либо `null`.

## Коды ошибок

| HTTP | `code` | Когда |
| --- | --- | --- |
| 400 | — | Нет обязательных полей, неверный тип файла, не multipart, неверный `.mind`, неизвестный `defaultEngine`, короткий пароль |
| 401 | — | Нет или истекла сессия, неверный логин/пароль или текущий пароль |
| 404 | `ENGINE_UNKNOWN` | Неизвестный `?engine` в `/api/ar/:code` |
| 404 | — | Проект или цель не найдены; проект ещё не `ready` |
| 409 | `ENGINE_UNAVAILABLE` | Движок недоступен (нет локальных файлов рантайма) |
| 409 | `TARGET_NOT_READY` | У выбранного движка нет готовой цели |
| 409 | — | Компиляция уже идёт; движок нельзя выбрать по умолчанию; у проекта нет изображения |
| 413 | — | Файл больше лимита |
| 422 | `CLIENT_COMPILE_REQUIRED` | Серверная компиляция движка с `compileMode: "client"` (MindAR) |
| 429 | — | Превышен лимит запросов |
| 500 | — | Внутренняя ошибка (текст не раскрывается) |
