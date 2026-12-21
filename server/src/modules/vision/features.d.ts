export interface VisionKeypoint {
  u: number
  v: number
  level: number
  angle: number
  score: number
  desc: Uint32Array
}

export interface VisionMatch {
  tx: number
  ty: number
  fx: number
  fy: number
  distance: number
}

export interface VisionPoint {
  x: number
  y: number
}

export interface HomographyResult {
  H: number[]
  inliers: number
  mask: boolean[]
  inlierRatio: number
}

export function detectAndDescribe(
  gray: Uint8Array,
  width: number,
  height: number,
  options?: {maxFeatures?: number; threshold?: number; grid?: number}
): VisionKeypoint[]

export function serializeKeypoints(keypoints: VisionKeypoint[]): unknown[]
export function deserializeKeypoints(items: unknown[]): VisionKeypoint[]

export function matchKeypoints(
  targetKeypoints: VisionKeypoint[],
  frameKeypoints: VisionKeypoint[],
  options?: {ratio?: number; maxDistance?: number; maxMatches?: number}
): VisionMatch[]

export function computeHomography(src: VisionPoint[], dst: VisionPoint[]): number[] | null
export function projectPoint(H: number[], x: number, y: number): {x: number; y: number; w: number}

export function ransacHomography(
  src: VisionPoint[],
  dst: VisionPoint[],
  options?: {threshold?: number; iterations?: number; minInliers?: number}
): HomographyResult | null

export function validateCorners(
  H: number[],
  targetW: number,
  targetH: number,
  frameW: number,
  frameH: number
): VisionPoint[] | null

/**
 * Convert a homography from target pixels -> frame pixels to normalized
 * coordinates: target (u, v) in 0..1 -> frame (x, y) in 0..1.
 */
export function normalizeHomography(
  H: number[] | null,
  targetW: number,
  targetH: number,
  frameW: number,
  frameH: number
): number[] | null

export function trackPointsLK(
  prevGray: Uint8Array,
  currGray: Uint8Array,
  width: number,
  height: number,
  points: VisionPoint[],
  options?: {window?: number; iterations?: number; maxError?: number}
): {points: VisionPoint[]; valid: boolean[]}

export const VISION_CONSTANTS: {
  DESCRIPTOR_WORDS: number
  DESCRIPTOR_BYTES: number
  PYRAMID_SCALES: number[]
  FAST_RADIUS: number
  FAST_MARGIN: number
}
