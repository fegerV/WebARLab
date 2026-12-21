# Автоматические тесты

Проверяют REST API и реальный Image Tracking с подставной камерой.
Запускаются одной командой после сборки:

```bash
npm run build
npm test
```

`npm test` возвращает код 0, если все проверки прошли, и 1, если есть
ошибки или тесты не смогли запуститься.

## Что делает `npm test`

1. Проверяет, что сборка `web/dist` и файлы движка на месте.
2. Запускает настоящий сервер (`server/src/index.js`) на свободном порту
   127.0.0.1 с временным каталогом `DATA_DIR` во временной папке системы.
   База данных и медиа создаются с нуля и удаляются после теста.
3. Генерирует тестовые данные:
   - изображение-цель 720×960 (детерминированный узор, `sharp`);
   - поток подставной камеры Y4M 1280×720, в центре которого это
     изображение;
   - тестовый ролик `tests/fixtures/test.mp4` (H.264 Main + AAC, 180×320).
4. Загружает проект через `POST /api/projects` и ждёт статус `ready`.
5. Выполняет проверки API.
6. Запускает headless Chrome с подставной камерой и проверяет трекинг.
7. Останавливает сервер и удаляет временные файлы.

FFmpeg для тестов не нужен: тестовый ролик уже в формате H.264/AAC.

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

## Проверка трекинга (8)

Headless Chrome запускается с флагами:

```
--use-fake-device-for-media-stream
--use-fake-ui-for-media-stream
--use-file-for-fake-video-capture=<y4m>
--use-angle=swiftshader --enable-unsafe-swiftshader
```

Страница `/ar/{code}` открывается по HTTP на `127.0.0.1` (браузер считает
этот адрес безопасным для камеры). Тест нажимает «Оживить портрет» и
проверяет:

- конфиг загружен, кнопка появилась;
- движок 8th Wall загружен с локального сервера (`/external/xr.js`);
- создан AR-холст `#vportal-canvas`;
- камера запущена (fake device), статус в интерфейсе меняется;
- движок нашёл цель: статус «Портрет найден» (обычно 12–16 с с учётом
  запуска движка; лимит 60 с);
- видео воспроизводится (`readyState >= 2`, `currentTime > 0`);
- нет сетевых запросов на другие адреса, кроме тестового сервера.

Если трекинг не сработал, в консоль печатается хвост логов Chrome, а снимок
экрана сохраняется во временный каталог артефактов.

## Требования и настройки

- Node.js 22 или новее.
- Google Chrome или Chromium. Если браузер не найден в стандартном месте,
  задайте путь: `CHROME_PATH=/path/to/chrome npm test`.
  На Linux и macOS Chrome ищется в `PATH` и `/Applications`.
- Если Chrome не найден, `npm test` выводит `SKIP` для трекинга и завершается
  успешно; API-проверки при этом выполняются.
- Переменные: `CHROME_PATH` — путь к браузеру.

## Отдельные команды

```bash
npm run test:api       # только API (сервер поднимается сам)
npm run test:tracking  # только трекинг (сервер поднимается сам)
node tests/run.mjs --api-only
node tests/run.mjs --tracking-only
```

## Структура

| Файл | Назначение |
| --- | --- |
| `tests/run.mjs` | Оркестратор: сервер, проект, оба набора проверок |
| `tests/api.test.mjs` | Проверки REST API |
| `tests/tracking.test.mjs` | Проверка трекинга в headless Chrome |
| `tests/lib/server.mjs` | Запуск сервера с временными данными |
| `tests/lib/client.mjs` | Вход, загрузка проекта, ожидание готовности |
| `tests/lib/fixtures.mjs` | Генерация изображения-цели и Y4M-потока |
| `tests/lib/cdp.mjs` | Запуск Chrome и работа через DevTools Protocol |
| `tests/lib/report.mjs` | Вывод PASS/FAIL/SKIP и итог |
| `tests/fixtures/test.mp4` | Тестовый ролик H.264/AAC |
| `tests/docker/container-check.mjs` | Проверки внутри контейнера |
| `.github/workflows/docker-check.yml` | Сборка образа и проверки в GitHub Actions |

## Проверка Docker-образа

Локально образ не проверяется: нужен работающий Docker.
Проверка идёт в GitHub Actions, файл `.github/workflows/docker-check.yml`.
Запуск: вкладка **Actions** → **Docker check** → **Run workflow**.

Что делает запуск:

1. `docker build` собирает образ из `Dockerfile`.
2. Запускает контейнер с переменными `ADMIN_PASSWORD`, `SECURE_COOKIES=false`.
3. Ждёт ответа `/api/health`.
4. Проверяет `ffmpeg -version` и `ffprobe -version` внутри контейнера.
5. Запускает `tests/docker/container-check.mjs` внутри контейнера:
   файлы движка, вход в админку, создание проекта, Image Target,
   обработка видео, ответы `/api/ar/:code`.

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
[docs/TESTING-ANDROID-iOS.md](TESTING-ANDROID-iOS.md).
