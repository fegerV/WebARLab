// Multi-engine API tests: engine registry, per-engine targets, .mind upload
// validation, default engine switching and safe password change.
import {cookieFrom, login} from './lib/client.mjs'
import {createReporter, delay} from './lib/report.mjs'
import {DEFAULT_ADMIN_PASSWORD} from './lib/server.mjs'

export async function runEngineTests(base, ctx, report = createReporter('engines')) {
  const {project, cookie} = ctx
  const code = project.code
  const json = async (url, init) => {
    const response = await fetch(`${base}${url}`, init)
    let data = null
    try {
      data = await response.json()
    } catch {
      // Not JSON.
    }
    return {response, data}
  }

  const waitTarget = async (engineId, timeoutMs = 60000) => {
    const deadline = Date.now() + timeoutMs
    let last = null
    while (Date.now() < deadline) {
      const {data} = await json(`/api/projects/${project.id}/targets`, {headers: {cookie}})
      last = data?.targets?.find((target) => target.engineId === engineId) || null
      if (last && last.status !== 'compiling') return last
      await delay(300)
    }
    return last
  }

  // ---- engine registry ------------------------------------------------------
  {
    const {response, data} = await json('/api/engines')
    const engines = data?.engines || []
    const byId = Object.fromEntries(engines.map((engine) => [engine.id, engine]))
    const ok =
      response.status === 200 &&
      engines.length === 3 &&
      byId['8thwall-oss']?.status === 'ready' &&
      byId['8thwall-oss']?.license === 'MIT' &&
      byId['8thwall-oss']?.trackingMode === 'pose' &&
      byId.mindar?.status === 'ready' &&
      byId.mindar?.version === '1.2.5' &&
      byId.mindar?.compileMode === 'client' &&
      byId.mindar?.scriptUrl === '/external/mindar/mindar-image-three.prod.js' &&
      byId['opencv-wasm']?.status === 'experimental' &&
      byId['opencv-wasm']?.trackingMode === 'homography' &&
      Boolean(byId['opencv-wasm']?.statusReason)
    report.check(
      'GET /api/engines -> 3 движка с явными статусами и возможностями',
      ok,
      engines.map((engine) => `${engine.id}:${engine.status}`).join(', ')
    )
  }
  {
    const mindarScript = await fetch(`${base}/external/mindar/mindar-image-three.prod.js`)
    const mindarCompiler = await fetch(`${base}/external/mindar/mindar-image.prod.js`)
    report.check(
      'локальные файлы MindAR 1.2.5 отдаются сервером',
      mindarScript.status === 200 && mindarCompiler.status === 200,
      `runtime=${mindarScript.status} compiler=${mindarCompiler.status}`
    )
  }

  // ---- explicit engine selection, no silent fallback ------------------------
  {
    const {response, data} = await json(`/api/ar/${code}?engine=unknown-engine`)
    report.check(
      'GET /api/ar/:code?engine=unknown -> 404 ENGINE_UNKNOWN',
      response.status === 404 && data?.code === 'ENGINE_UNKNOWN',
      `status=${response.status} code=${data?.code}`
    )
  }
  {
    const {response, data} = await json(`/api/ar/${code}?engine=mindar`)
    report.check(
      'GET /api/ar/:code?engine=mindar без .mind -> 409 TARGET_NOT_READY (без подмены движка)',
      response.status === 409 && data?.code === 'TARGET_NOT_READY',
      `status=${response.status} code=${data?.code} message=${data?.message}`
    )
  }

  // ---- targets list and OpenCV-compatible feature target --------------------
  await waitTarget('opencv-wasm')
  const targets = (await json(`/api/projects/${project.id}/targets`, {headers: {cookie}})).data?.targets || []
  {
    const eighth = targets.find((target) => target.engineId === '8thwall-oss')
    const opencv = targets.find((target) => target.engineId === 'opencv-wasm')
    report.check(
      'цели проекта: 8th Wall (JSON) и opencv-wasm (признаки) с версиями и контрольными суммами',
      eighth?.status === 'ready' &&
        eighth?.format === '8thwall-image-target-json' &&
        Boolean(eighth?.checksum) &&
        Boolean(eighth?.sourceImageHash) &&
        opencv?.status === 'ready' &&
        opencv?.format === 'vportal-planar-features-json' &&
        Boolean(opencv?.checksum) &&
        Number(opencv?.meta?.keypoints) > 40,
      `8th=${eighth?.status} opencv=${opencv?.status} keypoints=${opencv?.meta?.keypoints}`
    )
  }
  {
    const {response, data} = await json(`/api/ar/${code}?engine=opencv-wasm`)
    const ok =
      response.status === 200 &&
      data?.engine?.id === 'opencv-wasm' &&
      data?.engine?.status === 'experimental' &&
      data?.engine?.trackingMode === 'homography' &&
      data?.target?.format === 'vportal-planar-features-json' &&
      data?.target?.jsonUrl === `/api/ar/${code}/target.features.json`
    report.check('GET /api/ar/:code?engine=opencv-wasm -> конфиг гомографического трекера', ok, `status=${response.status} engine=${data?.engine?.id} target=${data?.target?.jsonUrl}`)
    const features = await fetch(`${base}/api/ar/${code}/target.features.json`)
    const artifact = await features.json().catch(() => null)
    report.check(
      'GET /api/ar/:code/target.features.json -> vportal-planar-features-v1 с дескрипторами',
      features.status === 200 &&
        artifact?.format === 'vportal-planar-features-v1' &&
        Array.isArray(artifact?.keypoints) &&
        artifact.keypoints.length > 40 &&
        typeof artifact.keypoints[0]?.desc === 'string',
      `status=${features.status} keypoints=${artifact?.keypoints?.length}`
    )
  }

  // ---- compile endpoints ----------------------------------------------------
  {
    const mindar = await json(`/api/projects/${project.id}/targets/mindar/compile`, {method: 'POST', headers: {cookie}})
    report.check(
      'POST /api/projects/:id/targets/mindar/compile -> 422 CLIENT_COMPILE_REQUIRED',
      mindar.response.status === 422 && mindar.data?.code === 'CLIENT_COMPILE_REQUIRED',
      `status=${mindar.response.status} code=${mindar.data?.code}`
    )
    const unknown = await json(`/api/projects/${project.id}/targets/nope/compile`, {method: 'POST', headers: {cookie}})
    report.check('POST /api/projects/:id/targets/unknown/compile -> 404', unknown.response.status === 404)
  }
  {
    const before = await waitTarget('opencv-wasm')
    const started = await json(`/api/projects/${project.id}/targets/opencv-wasm/compile`, {
      method: 'POST',
      headers: {cookie},
    })
    const after = await waitTarget('opencv-wasm')
    report.check(
      'POST /api/projects/:id/targets/opencv-wasm/compile -> 202 и цель пересобрана',
      started.response.status === 202 && after?.status === 'ready' && Boolean(after?.checksum) && Boolean(before?.checksum),
      `status=${started.response.status} target=${after?.status}`
    )
  }
  {
    const invalid = await fetch(`${base}/api/projects/${project.id}/targets/mindar`, {
      method: 'PUT',
      headers: {cookie, 'content-type': 'application/octet-stream'},
      body: Buffer.from('this is definitely not a .mind file '.repeat(40)),
    })
    const invalidData = await invalid.json().catch(() => ({}))
    const check = await json(`/api/ar/${code}?engine=mindar`)
    report.check(
      'PUT /api/projects/:id/targets/mindar с мусором -> 400, цель не становится готовой',
      invalid.status === 400 && check.response.status === 409 && check.data?.code === 'TARGET_NOT_READY',
      `status=${invalid.status} message=${invalidData?.message} ar=${check.response.status}`
    )
  }
  {
    const upload = await json(`/api/projects/${project.id}/targets/compile-all`, {
      method: 'POST',
      headers: {cookie},
    })
    const queued = upload.data?.queued || []
    const skipped = upload.data?.skipped || []
    const mindarSkipped = skipped.find((item) => item.engineId === 'mindar')
    report.check(
      'POST /api/projects/:id/targets/compile-all -> 202: серверные движки в очереди, MindAR помечен clientCompile',
      upload.response.status === 202 &&
        queued.includes('opencv-wasm') &&
        queued.includes('8thwall-oss') &&
        Boolean(mindarSkipped?.clientCompile),
      `status=${upload.response.status} queued=${queued.join(',')} skipped=${skipped.map((s) => s.engineId).join(',')}`
    )
    // Wait for the 8th Wall recompilation started by compile-all.
    const deadline = Date.now() + 60000
    let ready = false
    while (Date.now() < deadline) {
      const {data} = await json(`/api/projects/${project.id}`, {headers: {cookie}})
      if (data?.project?.status === 'ready') {
        ready = true
        break
      }
      await delay(400)
    }
    report.check('пересборка 8th Wall через compile-all завершилась ready', ready)
  }

  // ---- default engine -------------------------------------------------------
  {
    const notReady = await json(`/api/projects/${project.id}`, {
      method: 'PATCH',
      headers: {cookie, 'content-type': 'application/json'},
      body: JSON.stringify({defaultEngine: 'mindar'}),
    })
    report.check(
      'PATCH defaultEngine=mindar без .mind -> 409',
      notReady.response.status === 409,
      `status=${notReady.response.status} message=${notReady.data?.message}`
    )
    const unknown = await json(`/api/projects/${project.id}`, {
      method: 'PATCH',
      headers: {cookie, 'content-type': 'application/json'},
      body: JSON.stringify({defaultEngine: 'nope'}),
    })
    report.check('PATCH defaultEngine=unknown -> 400', unknown.response.status === 400)

    const switched = await json(`/api/projects/${project.id}`, {
      method: 'PATCH',
      headers: {cookie, 'content-type': 'application/json'},
      body: JSON.stringify({defaultEngine: 'opencv-wasm'}),
    })
    const ar = await json(`/api/ar/${code}`)
    report.check(
      'PATCH defaultEngine=opencv-wasm -> игрок без параметра engine получает выбранный движок',
      switched.response.status === 200 &&
        switched.data?.project?.defaultEngine === 'opencv-wasm' &&
        ar.response.status === 200 &&
        ar.data?.engine?.id === 'opencv-wasm',
      `patch=${switched.response.status} ar.engine=${ar.data?.engine?.id}`
    )
    const restored = await json(`/api/projects/${project.id}`, {
      method: 'PATCH',
      headers: {cookie, 'content-type': 'application/json'},
      body: JSON.stringify({defaultEngine: '8thwall-oss'}),
    })
    const arRestored = await json(`/api/ar/${code}`)
    report.check(
      'PATCH defaultEngine=8thwall-oss возвращает контрольный движок',
      restored.response.status === 200 && arRestored.data?.engine?.id === '8thwall-oss',
      `ar.engine=${arRestored.data?.engine?.id}`
    )
  }

  // ---- safe password change -------------------------------------------------
  {
    const extraCookie = await login(base)
    const wrong = await json('/api/auth/password', {
      method: 'POST',
      headers: {cookie: extraCookie, 'content-type': 'application/json'},
      body: JSON.stringify({currentPassword: 'wrong-password-123', newPassword: 'a-new-long-password-1'}),
    })
    const short = await json('/api/auth/password', {
      method: 'POST',
      headers: {cookie: extraCookie, 'content-type': 'application/json'},
      body: JSON.stringify({currentPassword: DEFAULT_ADMIN_PASSWORD, newPassword: 'short'}),
    })
    const changed = await fetch(`${base}/api/auth/password`, {
      method: 'POST',
      headers: {cookie: extraCookie, 'content-type': 'application/json'},
      body: JSON.stringify({currentPassword: DEFAULT_ADMIN_PASSWORD, newPassword: 'new-admin-password-123'}),
    })
    const newCookie = cookieFrom(changed)
    const oldSession = await fetch(`${base}/api/auth/me`, {headers: {cookie: extraCookie}})
    const freshSession = await fetch(`${base}/api/auth/me`, {headers: {cookie: newCookie}})
    const projectsStillThere = await fetch(`${base}/api/projects/${project.id}`, {headers: {cookie: newCookie}})
    report.check(
      'POST /api/auth/password: проверка текущего пароля, длины, отзыв сессий, проекты сохранены',
      wrong.response.status === 401 &&
        short.response.status === 400 &&
        changed.status === 200 &&
        oldSession.status === 401 &&
        freshSession.status === 200 &&
        projectsStillThere.status === 200,
      `wrong=${wrong.response.status} short=${short.response.status} changed=${changed.status} oldSession=${oldSession.status} project=${projectsStillThere.status}`
    )

    // Restore the original password for the following test suites.
    const restored = await fetch(`${base}/api/auth/password`, {
      method: 'POST',
      headers: {cookie: newCookie, 'content-type': 'application/json'},
      body: JSON.stringify({currentPassword: 'new-admin-password-123', newPassword: DEFAULT_ADMIN_PASSWORD}),
    })
    const restoredCookie = cookieFrom(restored)
    const check = await fetch(`${base}/api/auth/me`, {headers: {cookie: restoredCookie}})
    report.check(
      'пароль восстановлен, новая сессия действительна',
      restored.status === 200 && check.status === 200,
      `restore=${restored.status} me=${check.status}`
    )
    if (restored.status === 200) ctx.cookie = restoredCookie
  }

  return report
}
