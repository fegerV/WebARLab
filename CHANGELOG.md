# История изменений

Формат: [Keep a Changelog](https://keepachangelog.com/ru/1.1.0/).
Нумерация версий: [Semantic Versioning](https://semver.org/lang/ru/), правила — в
[docs/VERSIONING.md](docs/VERSIONING.md).

## [1.0.1] — 2026-12-20

### Исправлено

- Видео уже H.264/AAC без `faststart` больше не пропускается: сервер
  перепаковывает файл с `moov` в начале без перекодирования.
- Видео H.264 с пиксельным форматом 4:4:4 или 10 бит, а также со звуком не
  AAC (например, MP3) теперь перекодируются в H.264 Main + AAC. Раньше они
  сохранялись как есть и могли не играть на мобильных браузерах.
- Если FFmpeg не установлен или не смог обработать файл, сервер сообщает об
  этом: предупреждение пишется в журнал при запуске и в поле
  `video.warning` проекта, а админка показывает его в карточке проекта.
- При перекодировании берутся только первый видеопоток и звук (если он
  есть); служебные дорожки MOV отбрасываются.
- В форме загрузки можно выбрать MOV; текст ошибки говорит «MP4 или MOV».

### Добавлено

- Колонка `video_warning` в таблице `projects` с автоматической миграцией
  старых баз при запуске.
- Поле `video.warning` в API и типе `Project`.
- Проверка тракта FFmpeg на локальной установке: H.264/AAC faststart,
  H.264 без faststart, H.264 4:4:4, H.264 10 бит, H.264 + MP3, видео без
  звука, HEVC/MOV, сервер без FFmpeg.

## [1.0.0] — 2026-12-20

Первая версия экспериментальной лаборатории V-Portal WebAR Lab.

### Добавлено

- Открытый движок 8th Wall 0.1.0 (MIT) с локальной раздачей файлов из
  `web/dist/external`; Image Targets без SLAM, ARCore, ARKit и WebXR.
- Прототип (`proto/`) с проверкой реального Image Tracking на подставной
  камере в headless Chrome.
- Сервер: Fastify, SQLite (better-sqlite3), модули `auth`, `media-storage`,
  `image-target-compiler`, `video-processor`, `ar-engine-adapter`,
  `project-api`.
- Компиляция Image Target в отдельном процессе через
  `@8thwall/image-target-cli` с эвристической оценкой пригодности изображения.
- REST API: авторизация, проекты, QR-коды, публичные AR-эндпоинты.
- Админ-панель (Vue 3 + TypeScript + Vite): вход, проекты, загрузка
  JPG/PNG/WebP и MP4, прогресс обработки, ошибки, QR-код, редактирование и
  удаление.
- WebAR-проигрыватель `/ar/{code}`: привязка видео к портрету, звук,
  повторный захват без перезапуска видео, экспериментальный режим
  воспроизведения по центру при потере цели.
- Лаборатория `/lab`: FPS, время первого и повторного захвата, потери,
  дрожание, координаты углов, браузер и ОС, поддержка WebGL/WebAssembly/SIMD/
  WebGPU, сглаживание, экспорт JSON и CSV.
- Docker: `Dockerfile`, `docker-compose.yml`, `Caddyfile` (Caddy + HTTPS),
  `.dockerignore`.
- Документация: `README.md`, `docs/ARCHITECTURE.md`, `docs/API.md`,
  `docs/USER-GUIDE.md`, `docs/HTTPS.md`, `docs/DEPENDENCIES.md`,
  `docs/LIMITATIONS.md`, `docs/COMPARISON.md`, `docs/TESTING-ANDROID-iOS.md`,
  `docs/VERSIONING.md`, `docs/ROADMAP.md`.

### Ограничения

- FFmpeg-транкодирование в версии 1.0.0 не проверено локально (FFmpeg на
  машине разработчика не установлен). Проверено в 1.0.1.
- Трекинг проверен только на подставной камере; реальные устройства — в
  планах (см. `docs/ROADMAP.md`).
- Сборка Docker-образа не проверена локально (Docker-демон недоступен).
