import { getAtlasFrames } from './graphics/frameCache'
export const RALLY_POINT_SHEET_ID = 'ui/rally-point-flag'

const RALLY_POINT_FRAME_COUNT = 6

export function getRallyPointFrames<TTexture>(textures: Record<string, TTexture>, direction = 0): TTexture[] {
  const start = direction * RALLY_POINT_FRAME_COUNT
  return getAtlasFrames(textures, start, start + RALLY_POINT_FRAME_COUNT)
}
