# Настройка HTTPS

Сервис должен работать по HTTPS, потому что камера в мобильных браузерах
доступна только в защищённом контексте.

## Вариант 1: Docker Compose с Caddy (рекомендуется)

В репозитории есть `Caddyfile`. Он проксирует запросы на `app:3000` и
получает сертификат Let's Encrypt для адреса из переменной `SITE_ADDRESS`.
Домен задаётся переменными в `.env`:

```
ADMIN_PASSWORD=change-me-please-12
SITE_ADDRESS=ar.example.ru
PUBLIC_BASE_URL=https://ar.example.ru
```

Затем:

```bash
docker compose up --build -d
```

Что проверить:

- A-запись домена `SITE_ADDRESS` указывает на публичный IP сервера.
- Порты 80 и 443 доступны снаружи; Caddy слушает только их.
- `PUBLIC_BASE_URL` использует тот же хост, что и `SITE_ADDRESS`.

Если домен недоступен извне, Caddy не сможет пройти ACME. Для локального
теста можно задать `SITE_ADDRESS=localhost` и `PUBLIC_BASE_URL=https://localhost`,
но телефону понадобится доверять внутреннему CA Caddy.

## Вариант 2: nginx + certbot

1. Запустите только сервис `app` (без caddy).
2. Поставьте nginx перед приложением, например:

```nginx
server {
  listen 443 ssl;
  server_name ar.example.ru;
  ssl_certificate /etc/letsencrypt/live/ar.example.ru/fullchain.pem;
  ssl_certificate_key /etc/letsencrypt/live/ar.example.ru/privkey.pem;
  location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
  }
}
```

3. Обновите `PUBLIC_BASE_URL=https://ar.example.ru` и перезапустите сервер.

## Вариант 3: самоподписанный сертификат (LAN / тестирование)

1. Установите mkcert:

```bash
brew install mkcert   # macOS
# или: apt install mkcert
```

2. Сгенерируйте сертификат:

```bash
mkcert -install
mkcert localhost 127.0.0.1
```

3. Запустите сервер и откройте страницу по адресу
   `https://localhost:8443`. Android Chrome принимает самоподписанный
   сертификат для localhost.
