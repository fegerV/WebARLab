// HTTP helpers for tests: login, project upload and status polling.
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {DEFAULT_ADMIN_PASSWORD, fixtureVideo} from './server.mjs'
import {createTargetImage, createY4m} from './fixtures.mjs'

export function cookieFrom(response) {
  return (response.headers.get('set-cookie') || '').split(';')[0]
}

export async function login(base, username = 'admin', password = DEFAULT_ADMIN_PASSWORD) {
  const response = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: {'content-type': 'application/json'},
    body: JSON.stringify({username, password}),
  })
  if (!response.ok) throw new Error(`login failed: ${response.status} ${await response.text()}`)
  return cookieFrom(response)
}

export async function uploadProject(base, cookie, {imagePath, videoPath = fixtureVideo, title = 'Test project'}) {
  const form = new FormData()
  form.append('title', title)
  form.append('image', new Blob([await fsp.readFile(imagePath)], {type: 'image/png'}), 'target.png')
  form.append('video', new Blob([await fsp.readFile(videoPath)], {type: 'video/mp4'}), path.basename(videoPath))
  const response = await fetch(`${base}/api/projects`, {method: 'POST', headers: {cookie}, body: form})
  const data = await response.json().catch(() => ({}))
  if (response.status !== 201) throw new Error(`upload failed: ${response.status} ${JSON.stringify(data)}`)
  return data.project
}

export async function waitProject(base, cookie, id, {timeoutMs = 90000} = {}) {
  const deadline = Date.now() + timeoutMs
  let last = null
  while (Date.now() < deadline) {
    const response = await fetch(`${base}/api/projects/${id}`, {headers: {cookie}})
    if (response.ok) {
      last = (await response.json()).project
      if (last.status !== 'compiling') return last
    }
    await new Promise((resolve) => setTimeout(resolve, 400))
  }
  throw new Error(`project ${id} is still compiling: ${JSON.stringify(last)}`)
}

// Creates the image target fixture, the fake camera stream and one ready project.
export async function prepareProject(base) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'vportal-artifacts-'))
  const imagePath = path.join(dir, 'target.png')
  const y4mPath = path.join(dir, 'fake-camera.y4m')
  await createTargetImage(imagePath)
  await createY4m(imagePath, y4mPath, {frames: 90})
  const cookie = await login(base)
  const created = await uploadProject(base, cookie, {imagePath, title: 'Automated test project'})
  const project = await waitProject(base, cookie, created.id)
  if (project.status !== 'ready') {
    throw new Error(`project is not ready: ${project.status} ${project.error || ''}`)
  }
  return {dir, imagePath, y4mPath, cookie, project}
}
