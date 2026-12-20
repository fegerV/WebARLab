# REST API

Базовый адрес — `PUBLIC_BASE_URL` (например, `https://ar.example.ru`).
Формат ответов — JSON. Ошибки возвращаются в виде `{"message": "..."}` с
кодом HTTP 4xx/5xx.

## Авторизация

Панель и управляющие эндпоинты требуют cookie `vp_session`, которую выдаёт
`POST /api/auth/login`. Cookie `HttpOnly`, `SameSite=Lax`; флаг `Secure`
зависит от `SECURE_COOKIES` (для HTTPS — `true`).

| Метод | Путь | Доступ | Описание |
| --- | --- | --- | --- |
| GET | `/api/health` | публичный | `{ok: true, time}` |
| GET | `/api/admin/status` | публичный | `{hasAdmin}` — есть ли администратор |
| POST | `/api/auth/login` | публичный | Тело `{username, password}`. Лимит 8 попыток за 5 минут |
| POST | `/api/auth/logout` | публичный | Удаляет сессию |
| GET | `/api/auth/me` | админ | `{username}` |

## Проекты (админ)

| Метод | Путь | Описание |
| --- | --- | --- |
| GET | `/api/projects` | `{projects: [...]}` |
| GET | `/api/projects/:id` | `{project}` |
| POST | `/api/projects` | Создать проект: `multipart/form-data` |
| PATCH | `/api/projects/:id` | Изменить `title`, `description`, `soundDefault`, `centerFallbackDefault` |
| POST | `/api/projects/:id/recompile` | Пересобрать Image Target (202) |
| DELETE | `/api/projects/:id` | Удалить проект и файлы |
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
`centerFallbackDefault`, `views`, `arUrl`, `labUrl`, `qrUrl`, `createdAt`,
`updatedAt`.

## Публичные AR-эндпоинты

Доступны без входа, только для проектов в статусе `ready`.

| Метод | Путь | Описание |
| --- | --- | --- |
| GET | `/api/ar/:code` | Конфиг проигрывателя: проект, движок, цель, видео. Лимит 120 запросов/мин |
| GET | `/api/ar/:code/target` | JSON Image Target (URL `imagePath` уже подставлен) |
| GET | `/api/ar/:code/target-image` | Изображение цели (luminance) |
| GET | `/api/ar/:code/image` | Исходное изображение |
| GET | `/api/ar/:code/video` | Видео, поддержка `Range` (206) |
| GET | `/api/ar/:code/qr.png` | QR-код на страницу `/ar/:code` |
| POST | `/api/ar/:code/view` | Увеличить счётчик просмотров. Лимит 30 запросов/мин |

Коды проектов — 10 случайных символов; перебор ограничен rate-limit.

## Статические каталоги

| Путь | Каталог |
| --- | --- |
| `/external/...` | `web/dist/external` — файлы движка 8th Wall |
| `/media/...` | `data/media` — фото и видео проектов |
| `/targets/...` | `data/targets` — собранные Image Targets |
| `/` | `web/dist` — SPA; остальные GET-маршруты отдают `index.html` |

Поле `video.transcoded` равно `true`, если сервер подготовил оптимизированный
файл (`video-h264.mp4`): перекодировал или перепаковал с `faststart`.
Поле `video.warning` содержит текст предупреждения (например, FFmpeg не
найден или не смог обработать файл) либо `null`.

## Коды ошибок

| Код | Когда |
| --- | --- |
| 400 | Нет обязательных полей, неверный тип файла, не multipart |
| 401 | Нет или истекла сессия, неверный логин/пароль |
| 404 | Проект или цель не найдены; проект ещё не `ready` |
| 409 | Компиляция уже идёт |
| 413 | Файл больше лимита |
| 429 | Превышен лимит запросов |
| 500 | Внутренняя ошибка (текст не раскрывается) |
