# Зависимости и лицензии

Все внешние зависимости распакованы в корневой `node_modules` и являются
открытыми (MIT, BSD, Apache 2.0 или LGPL) либо поставляются вместе с движком.

## Компоненты проекта

| Компонент | Версия | Лицензия | Примечание |
| --- | --- | --- | --- |
| 8th Wall Engine (open source) | 0.1.0 | MIT | Image Targets, без SLAM |
| @8thwall/image-target-cli | 1.0.0 | MIT | Компиляция Image Target |
| Three.js | 0.180 | MIT | 3D-слой видео поверх отслеживания |
| Vue 3 | 3.5 | MIT | Админ-панель, проигрыватель, лаборатория |
| Vite | 6.x | MIT | Сборка |
| vue-router | 4.x | MIT | Маршруты |
| @vitejs/plugin-vue | 5.x | MIT | Vue-плагин для Vite |
| @types/three | 0.180 | MIT | Типы Three.js |
| Fastify | 5.x | MIT | Backend API |
| @fastify/cookie, @fastify/multipart, @fastify/static, @fastify/rate-limit | 8–10 | MIT | Fastify плагины |
| better-sqlite3 | 12 | MIT | SQLite |
| qrcode | 1.5 | MIT | QR-коды |
| sharp | 0.34 | MIT | Обработка изображений (зависимость image-target-cli) |
| FFmpeg | N-130365 (локально) | LGPL/GPL | Оптимизация видео; в Docker ставится из пакетов Debian (`ffmpeg`), локально — сборка BtbN `win64-gpl` (`libx264`, `aac`) |

## Попутные открытые зависимости движка

- WebAssembly runtime движка: open source (MIT как часть репозитория).
- Заданные в движке ресурсы: GLB сцены, модели, media-worker.

## Скрытые/закрытые

- Модуль SLAM (`xr-slam.js`) не входит в открытый движок; он доступен
  только в бинарной сборке (лицензия XR Engine Binary).
- Расширенная WebXR реализация для Android/iOS не используется в основном
  сценарии.

## Внешние запросы в рантайме

Никаких внешних CDN, облачных API или ключей не требуется. Все запросы идут
по собственному адресу сервера. Проверено: при запуске и работе игрока
загружаются только локальные файлы.
