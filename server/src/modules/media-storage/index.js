import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import sharp from 'sharp'
import {paths} from '../../config.js'

const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'

export function generateCode(length = 10) {
  const bytes = crypto.randomBytes(length)
  let code = ''
  for (let i = 0; i < length; i++) code += ALPHABET[bytes[i] % ALPHABET.length]
  return code
}

export const mediaDir = (code) => path.join(paths.media, code)
export const targetDir = (code) => path.join(paths.targets, code)

export async function ensureDirs(code) {
  await fs.mkdir(mediaDir(code), {recursive: true})
  await fs.mkdir(targetDir(code), {recursive: true})
}

export async function readHead(file, bytes = 32) {
  const handle = await fs.open(file, 'r')
  try {
    const buffer = Buffer.alloc(bytes)
    const {bytesRead} = await handle.read(buffer, 0, bytes, 0)
    return buffer.subarray(0, bytesRead)
  } finally {
    await handle.close()
  }
}

// Validates that the file is a real JPEG / PNG / WebP and returns its metadata.
export async function inspectImage(file) {
  const head = await readHead(file, 12)
  const isJpeg = head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff
  const isPng = head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  const isWebp = head.subarray(0, 4).toString('ascii') === 'RIFF' && head.subarray(8, 12).toString('ascii') === 'WEBP'
  if (!isJpeg && !isPng && !isWebp) {
    const error = new Error('Файл изображения не является JPG, PNG или WebP')
    error.statusCode = 400
    throw error
  }
  const meta = await sharp(file).metadata()
  if (!meta.width || !meta.height) {
    const error = new Error('Не удалось прочитать размеры изображения')
    error.statusCode = 400
    throw error
  }
  const format = meta.format === 'jpeg' ? 'jpg' : meta.format
  return {format, ext: format, mime: `image/${meta.format}`, width: meta.width, height: meta.height}
}

// Validates the MP4 container (ISO base media file format).
export async function inspectVideo(file) {
  const head = await readHead(file, 12)
  const brand = head.subarray(4, 8).toString('ascii')
  if (brand !== 'ftyp') {
    const error = new Error('Видеофайл не является MP4 или MOV')
    error.statusCode = 400
    throw error
  }
  return {mime: 'video/mp4'}
}

export async function moveFile(from, to) {
  await fs.rm(to, {force: true})
  try {
    await fs.rename(from, to)
  } catch {
    await fs.copyFile(from, to)
    await fs.rm(from, {force: true})
  }
}

export async function removeProjectFiles(code) {
  await fs.rm(mediaDir(code), {recursive: true, force: true})
  await fs.rm(targetDir(code), {recursive: true, force: true})
}

export function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex')
}
