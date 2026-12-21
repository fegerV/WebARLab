# Зависимости и лицензии

Все внешние зависимости распакованы в корневой `node_modules` и являются
открытыми (MIT, BSD, Apache 2.0 или LGPL) либо поставляются вместе с движком.
Во время AR-сессии внешние сетевые запросы не выполняются.

## Компоненты проекта

| Компонент | Версия | Лицензия | Примечание |
| --- | --- | --- | --- |
| 8th Wall Engine (open source) | 0.1.0 (точно закреплена) | MIT | Image Targets, без SLAM; контрольный движок `8thwall-oss` |
| @8thwall/image-target-cli | 1.0.0 (точно закреплена) | MIT | Компиляция Image Target 8th Wall в дочернем процессе |
| MindAR (image tracking) | 1.2.5 | MIT | Бандлы `mindar-image-three.prod.js` и `mindar-image.prod.js` лежат в репозитории (`web/vendor/mindar`) и раздаются с нашего сервера; компилятор `.mind` работает в браузере администратора |
| Three.js | 0.180 | MIT | 3D-слой видео поверх отслеживания; `CSS3DRenderer` для MindAR |
| Vue 3 | 3.5 | MIT | Админ-панель, проигрыватель, лаборатория |
| Vite | 6.x | MIT | Сборка (включая Web Worker как отдельный ES-модуль) |
| vue-router | 4.x | MIT | Маршруты |
| @vitejs/plugin-vue | 5.x | MIT | Vue-плагин для Vite |
| @types/three | 0.187 | MIT | Типы Three.js |
| Fastify | 5.x | MIT | Backend API |
| @fastify/cookie, @fastify/multipart, @fastify/static, @fastify/rate-limit | 8–11 | MIT | Fastify плагины |
| better-sqlite3 | 12 | MIT | SQLite (WAL) |
| qrcode | 1.5 | MIT | QR-коды |
| sharp | 0.34 | MIT | Обработка изображений (зависимость image-target-cli и feature-worker) |
| FFmpeg | N-130365 (локально) | LGPL/GPL | Оптимизация видео; в Docker ставится из пакетов Debian (`ffmpeg`), локально — сборка BtbN `win64-gpl` (`libx264`, `aac`) |
| Плоский трекер V-Portal | 0.1.0-exp | MIT | Собственный JS-код: `server/src/modules/vision/features.js`, `web/src/modules/ar/opencv/trackerWorker.ts`; идентификатор `opencv-wasm` сохранён, но готовой сборки OpenCV.js WASM в окружении нет |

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
по собственному адресу сервера: рантаймы 8th Wall (`/external/xr.js`,
`/external/xr-tracking.js`), MindAR (`/external/mindar/*`), воркер
`/assets/trackerWorker-*.js`, цели, медиа и API. Проверено автоматическими
тестами: при запуске и работе проигрывателя для каждого из трёх движков нет
сетевых запросов на другие адреса, кроме тестового сервера.
