import {execFile, spawn} from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import {promisify} from 'node:util'
import {config} from '../../config.js'

const exec = promisify(execFile)

export async function ffmpegAvailable() {
  try {
    await exec(config.ffmpegPath, ['-version'], {timeout: 5000})
    return true
  } catch {
    return false
  }
}

export async function probeVideo(file) {
  try {
    const {stdout} = await exec(
      config.ffprobePath,
      ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file],
      {timeout: 20000}
    )
    const info = JSON.parse(stdout)
    const video = (info.streams || []).find((s) => s.codec_type === 'video')
    const audio = (info.streams || []).find((s) => s.codec_type === 'audio')
    return {
      duration: Number(info.format?.duration) || null,
      width: video?.width ?? null,
      height: video?.height ?? null,
      videoCodec: video?.codec_name ?? null,
      audioCodec: audio?.codec_name ?? null,
      available: true,
    }
  } catch {
    return readMp4Header(file)
  }
}

// Fallback when ffprobe is missing: read the MP4 boxes for duration and size.
async function readMp4Header(file) {
  try {
    const handle = await fs.open(file, 'r')
    const stat = await handle.stat()
    const buffer = Buffer.alloc(Math.min(stat.size, 4 * 1024 * 1024))
    await handle.read(buffer, 0, buffer.length, 0)
    await handle.close()

    let duration = null
    const mvhd = buffer.indexOf('mvhd')
    if (mvhd > 0) {
      const version = buffer[mvhd + 4]
      if (version === 0) {
        const timescale = buffer.readUInt32BE(mvhd + 16)
        const durationUnits = buffer.readUInt32BE(mvhd + 20)
        duration = timescale ? durationUnits / timescale : null
      } else {
        const timescale = buffer.readUInt32BE(mvhd + 24)
        const durationUnits = Number(buffer.readBigUInt64BE(mvhd + 28))
        duration = timescale ? durationUnits / timescale : null
      }
    }

    let width = null
    let height = null
    const tkhd = buffer.indexOf('tkhd')
    if (tkhd > 0) {
      const version = buffer[tkhd + 4]
      const offset = tkhd + (version === 1 ? 92 : 80)
      if (offset + 8 <= buffer.length) {
        width = Math.round(buffer.readUInt32BE(offset) / 65536)
        height = Math.round(buffer.readUInt32BE(offset + 4) / 65536)
      }
    }
    return {duration, width, height, videoCodec: null, audioCodec: null, available: false}
  } catch {
    return {duration: null, width: null, height: null, videoCodec: null, audioCodec: null, available: false}
  }
}

/**
 * Makes the video playable in mobile browsers: H.264 High/Main + AAC in MP4
 * with the index at the front. Skips work when ffmpeg is missing.
 * @param {{input: string, output: string, probe: object, onProgress?: (p:number, stage: string)=>void}} options
 */
export function optimizeVideo({input, output, probe, onProgress}) {
  return new Promise(async (resolve) => {
    const needsWork = !probe.available || probe.videoCodec !== 'h264'
    if (!needsWork || !(await ffmpegAvailable())) {
      resolve({transcoded: false, videoPath: input, width: probe.width, height: probe.height})
      return
    }

    onProgress?.(82, 'Обработка видео (H.264/AAC)')
    const args = [
      '-y',
      '-i', input,
      '-c:v', 'libx264',
      '-profile:v', 'main',
      '-level', '4.1',
      '-preset', 'veryfast',
      '-crf', '23',
      '-pix_fmt', 'yuv420p',
      '-c:a', 'aac',
      '-b:a', '128k',
      '-movflags', '+faststart',
      '-max_muxing_queue_size', '1024',
      output,
    ]

    const child = spawn(config.ffmpegPath, args, {stdio: ['ignore', 'ignore', 'pipe']})
    let stderr = ''
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString()
      if (stderr.length > 20000) stderr = stderr.slice(-20000)
    })
    child.on('exit', async (code) => {
      if (code === 0) {
        const next = await probeVideo(output)
        resolve({transcoded: true, videoPath: output, width: next.width, height: next.height})
      } else {
        await fs.rm(output, {force: true}).catch(() => {})
        resolve({transcoded: false, videoPath: input, width: probe.width, height: probe.height, warning: stderr.split('\n').slice(-3).join(' ')})
      }
    })
    child.on('error', () => resolve({transcoded: false, videoPath: input, width: probe.width, height: probe.height}))
  })
}

export const videoFileName = (transcoded) => (transcoded ? 'video-h264.mp4' : 'video.mp4')

export function filePath(dir, name) {
  return path.join(dir, name)
}
