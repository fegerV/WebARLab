// Prototype static HTTPS server (self-signed cert) so a phone can open the page.
import https from 'node:https'
import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'

const dir = path.dirname(fileURLToPath(import.meta.url))
const root = path.join(dir, 'public')
const port = Number(process.env.PORT) > 0 ? Number(process.env.PORT) : 8443

const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
}

https
  .createServer(
    {key: fs.readFileSync(path.join(dir, 'certs/key.pem')), cert: fs.readFileSync(path.join(dir, 'certs/cert.pem'))},
    (req, res) => {
      const url = decodeURIComponent(req.url.split('?')[0])
      let file = path.join(root, url === '/' ? 'index.html' : url)
      if (!file.startsWith(root)) {
        res.writeHead(403).end('forbidden')
        return
      }
      fs.stat(file, (err, stat) => {
        if (!err && stat.isDirectory()) file = path.join(root, 'index.html')
        if (!fs.existsSync(file)) {
          res.writeHead(404).end('not found')
          return
        }
        res.writeHead(200, {
          'content-type': types[path.extname(file)] || 'application/octet-stream',
          'cache-control': 'no-store',
        })
        fs.createReadStream(file).pipe(res)
      })
    }
  )
  .listen(port, '0.0.0.0', () => console.log(`proto: https://localhost:${port}/`))
