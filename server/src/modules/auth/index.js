import crypto from 'node:crypto'
import {db} from '../../db.js'
import {config} from '../../config.js'

const SCRYPT_N = 16384
const SCRYPT_R = 8
const SCRYPT_P = 1
const KEYLEN = 64

export function hashPassword(password) {
  const salt = crypto.randomBytes(16)
  const hash = crypto.scryptSync(password, salt, KEYLEN, {N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P})
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString('base64')}$${hash.toString('base64')}`
}

export function verifyPassword(password, stored) {
  try {
    const [scheme, n, r, p, saltB64, hashB64] = String(stored).split('$')
    if (scheme !== 'scrypt') return false
    const salt = Buffer.from(saltB64, 'base64')
    const expected = Buffer.from(hashB64, 'base64')
    const actual = crypto.scryptSync(password, salt, expected.length, {
      N: Number(n),
      r: Number(r),
      p: Number(p),
    })
    return crypto.timingSafeEqual(expected, actual)
  } catch {
    return false
  }
}

// Creates the first administrator from env values. Does nothing if a user exists.
export function ensureAdminUser() {
  const existing = db.prepare('SELECT COUNT(*) AS count FROM users').get()
  if (existing.count > 0) return {created: false}
  if (!config.adminPassword) {
    return {created: false, warning: 'ADMIN_PASSWORD is not set, no admin user created'}
  }
  if (config.adminPassword.length < 10) {
    return {created: false, warning: 'ADMIN_PASSWORD is shorter than 10 characters'}
  }
  db.prepare('INSERT INTO users (username, password_hash, created_at) VALUES (?, ?, ?)').run(
    config.adminUsername,
    hashPassword(config.adminPassword),
    Date.now()
  )
  return {created: true}
}

const hashToken = (token) => crypto.createHash('sha256').update(token).digest('hex')

export function createSession(userId) {
  const token = crypto.randomBytes(32).toString('base64url')
  const now = Date.now()
  const expiresAt = now + config.sessionTtlHours * 3600 * 1000
  db.prepare(
    'INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)'
  ).run(hashToken(token), userId, now, expiresAt)
  return {token, expiresAt}
}

export function readSession(token) {
  if (!token) return null
  const row = db
    .prepare(
      `SELECT s.token_hash, s.expires_at, u.id AS user_id, u.username
       FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`
    )
    .get(hashToken(token))
  if (!row) return null
  if (row.expires_at < Date.now()) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(row.token_hash)
    return null
  }
  return {userId: row.user_id, username: row.username}
}

export function destroySession(token) {
  if (!token) return
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token))
}

export function findUserByUsername(username) {
  return db.prepare('SELECT * FROM users WHERE username = ?').get(username)
}

/** Changes the password of an existing user without touching projects or files. */
export function updatePassword(userId, newPassword) {
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(newPassword), userId)
}

/** Revokes every session of a user (optionally keeping one token hash). */
export function destroyUserSessions(userId, keepToken = null) {
  if (keepToken) {
    db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?').run(userId, hashToken(keepToken))
  } else {
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId)
  }
}

export function findUserById(id) {
  return db.prepare('SELECT * FROM users WHERE id = ?').get(id)
}

export const SESSION_COOKIE = 'vp_session'

export function cookieOptions() {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.secureCookies,
    path: '/',
  }
}
