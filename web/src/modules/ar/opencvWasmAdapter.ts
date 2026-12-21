// OpenCV WASM skeleton adapter (экспериментальный прототип, не реализован).
//
// Этот адаптер регистрируется только чтобы лаборатория, админ-панель и
// документация могли ссылаться на него по одному идентификатору и на
// документированный набор алгоритмов. Он не генерирует фейковых углов,
// фейковых соответствий признаков и фейковых homography.
//
// Планируемый алгоритмический остов (документирован, не реализован):
//   - ORB feature detection (cv.ORB detector, cv.DescriptorExtractor)
//   - сопоставление дескрипторов (cv.BFMatcher / cv.FlannBasedMatcher)
//   - RANSAC и homography (cv.findHomography + cv.RANSAC)
//   - Lucas–Kanade optical flow для frame-to-frame отслеживания
//     (cv.calcOpticalFlowPyrLK)
//   - автоматическое повторное обнаружение изображения при потере отслеживания
//   - выполнение в Web Worker с загрузкой opencv.js (WASM)
//   - при необходимости WebGL2 для обработки кадра и визуализации
//
// Почему это скелет:
//   - готового production-файла opencv.js в репозитории нет,
//   - сборка OpenCV.js требует Emscripten и выбирается локально,
//   - wasm-ar (EdwardLu2018) — инструкционный проект 2020 года, требует свою
//     сборку OpenCV WASM, и его лицензия зависит от выбранной сборки OpenCV.
//
// Поэтому здесь — только контракт.

import type {AREngineSession} from './engineAdapter'
import type {ARSessionOptions} from './engineAdapter'
import type {TrackingResult, Vec3AndQuat} from './types'

export class OpenCVWasmSession implements AREngineSession {
  private options: ARSessionOptions
  private running = false
  private trackingResult: TrackingResult | null = null

  constructor(options: ARSessionOptions) {
    this.options = options
  }

  async start(): Promise<void> {
    throw new Error(
      'OpenCV WASM адаптер — прототип, не реализован. ' +
        'Для работы нужна локальная сборка opencv.js (WASM), Web Worker и ' +
        'реализация ORB + сопоставление дескрипторов + RANSAC homography + ' +
        'Lucas–Kanade optical flow + повторное обнаружение изображения.'
    )
  }

  stop(): void {
    this.running = false
    this.trackingResult = null
  }

  pause(): void {
    this.running = false
  }

  resume(): void {
    this.running = true
  }

  setSmoothing(_settings: Record<string, unknown>): void {
    // Реализация должна использовать свои фильтры поверх homography / точек
    // на основе Optical Flow, а не pose-based One Euro-фильтр.
  }

  tracking(): TrackingResult | null {
    return this.trackingResult
  }

  /** В реальной реализации сюда будет возвращаться homography из
   *  cv.findHomography() (3x3 матрица, 9 чисел). Скелет не вычитает и не
   *  интерпретирует камеру, не придумывает координаты и не имитирует
   *  распознавание.
   */
  private setHomography(homography: number[]): void {
    if (homography.length < 9) {
      this.trackingResult = {
        name: this.options.target.name,
        pose: null as Vec3AndQuat | null,
        homography: null,
        width: 1,
        height: 1,
      }
      return
    }
    this.trackingResult = {
      name: this.options.target.name,
      pose: null as Vec3AndQuat | null,
      homography: homography.slice(0, 9),
      width: 1,
      height: 1,
    }
  }
}
