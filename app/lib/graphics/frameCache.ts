// Atlas dictionaries are immutable after loading. Weak keys invalidate the
// index when Assets replaces an atlas without retaining unloaded textures.
const atlasIndexes = new WeakMap<object, { names: string[]; byFrame: Map<number, string> }>()

export function getAtlasIndex(textures: object): { names: string[]; byFrame: Map<number, string> } {
  let index = atlasIndexes.get(textures)
  if (!index) {
    const frame = (name: string) => parseInt(name.split('_')[0], 10)
    const names = Object.keys(textures).sort((a, b) => frame(a) - frame(b))
    const byFrame = new Map<number, string>()
    for (const name of names) {
      const number = frame(name)
      // Match the old stable sort + find, including duplicate frame numbers.
      if (!Number.isNaN(number) && !byFrame.has(number)) byFrame.set(number, name)
    }
    index = { names, byFrame }
    atlasIndexes.set(textures, index)
  }
  return index
}

export function getSortedTextureNames(textures: object): readonly string[] {
  return getAtlasIndex(textures).names
}

const sequences = new WeakMap<object, Map<string, unknown[]>>()

export function getAtlasFrames<T>(textures: Record<string, T>, start = 0, end?: number): T[] {
  let ranges = sequences.get(textures)
  if (!ranges) {
    ranges = new Map()
    sequences.set(textures, ranges)
  }
  const key = `${start}:${end ?? ''}`
  let frames = ranges.get(key) as T[] | undefined
  if (!frames) {
    frames = getSortedTextureNames(textures)
      .slice(start, end)
      .map(name => textures[name])
    ranges.set(key, frames)
  }
  // Preserve the public API's independently mutable arrays.
  return frames.slice()
}
