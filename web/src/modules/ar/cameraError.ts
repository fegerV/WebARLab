/** Human-readable camera error messages shared by all adapters. */
export function describeCameraError(error: unknown): string {
  const name = (error as {name?: string})?.name || ''
  const message = (error as {message?: string})?.message || String(error)
  if (!window.isSecureContext) {
    return 'Камера доступна только по HTTPS. Откройте страницу по защищённому адресу.'
  }
  if (name === 'NotAllowedError' || /permission|denied/i.test(message)) {
    return 'Доступ к камере запрещён. Разрешите камеру в настройках браузера и обновите страницу.'
  }
  if (name === 'NotFoundError' || /no.*camera|not found|requested device not found/i.test(message)) {
    return 'Камера не найдена на этом устройстве.'
  }
  if (name === 'NotReadableError' || /could not start|in use|track start/i.test(message)) {
    return 'Камера занята другим приложением. Закройте его и попробуйте снова.'
  }
  if (name === 'OverconstrainedError') {
    return 'Камера не поддерживает запрошенные параметры.'
  }
  return `Не удалось запустить камеру: ${message}`
}
