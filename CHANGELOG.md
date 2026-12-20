# История изменений

Формат: [Keep a Changelog](https://keepachangelog.com/ru/1.1.0/).
Нумерация версий: [Semantic Versioning](https://semver.org/lang/ru/), правила — в
[docs/VERSIONING.md](docs/VERSIONING.md).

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

- FFmpeg-транкодирование не проверено локально (FFmpeg на машине
  разработчика не установлен).
- Трекинг проверен только на подставной камере; реальные устройства — в
  планах (см. `docs/ROADMAP.md`).
- Сборка Docker-образа не проверена локально (Docker-демон недоступен).
