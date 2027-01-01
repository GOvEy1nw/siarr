import type { Api } from '@jellyfin/sdk'
import type { BaseItemDto } from '@jellyfin/sdk/lib/generated-client/models/base-item-dto'
import type { TrickplayInfoDto } from '@jellyfin/sdk/lib/generated-client/models/trickplay-info-dto'

type Chapter = { name: string; start: number; image?: string }
export type Timeline = { chapters: Chapter[]; sheets: BaseItemDto['Trickplay'] }

export function timelineFor(api: Api, item: BaseItemDto): Timeline {
  const id = item.Id
  const duration = item.RunTimeTicks ?? 0
  const chapters = (item.Chapters ?? []).flatMap<Chapter>((chapter, index) => {
    const ticks = chapter.StartPositionTicks
    if (!id || ticks == null || !Number.isFinite(ticks) || ticks < 0 || (duration > 0 && ticks >= duration)) return []
    // Jellyfin's image index is the original array position, even after filtering and sorting.
    const image = chapter.ImageTag ? api.getUri('Items/' + encodeURIComponent(id) + '/Images/Chapter/' + index, {
      tag: chapter.ImageTag, maxWidth: 400, maxHeight: 225, format: 'Webp', quality: 75
    }) : undefined
    return [{ name: chapter.Name?.trim() || 'Chapter ' + (index + 1), start: ticks / 10_000_000, image }]
  }).sort((a, b) => a.start - b.start)
  return { chapters: chapters.filter((c, i) => !i || c.start !== chapters[i - 1].start), sheets: item.Trickplay }
}

function usable(sheet: TrickplayInfoDto): sheet is Required<Omit<TrickplayInfoDto, 'Bandwidth'>> {
  return !!sheet && [sheet.Width, sheet.Height, sheet.TileWidth, sheet.TileHeight, sheet.Interval, sheet.ThumbnailCount]
    .every(n => n != null && Number.isSafeInteger(n) && n > 0)
}

const MAX_TRICKPLAY_SHEETS = 256

export function navigationFor(api: Api, itemId: string, sourceId: string, timeline: Timeline) {
  const { chapters, sheets } = timeline
  // Only match this file. A different cut can have an entirely different timeline.
  const key = sourceId.replace(/-/g, '').toLowerCase()
  const source = Object.keys(sheets ?? {}).find(id => id === sourceId ||
    (/^[0-9a-f]{32}$/.test(key) && id.replace(/-/g, '').toLowerCase() === key))
  const sheet = Object.values(source ? sheets?.[source] ?? {} : {}).filter(usable)
    .sort((a, b) => a.Width - b.Width)[0]
  const tileUri = (width: number, index: number) =>
    api.getUri('Videos/' + encodeURIComponent(itemId) + '/Trickplay/' + width + '/' + index + '.jpg',
      { mediaSourceId: sourceId })
  // ponytail: cap trickplay prefetch at 256 tile sheets per item -> raise if ultra-long streams exceed ~21h.
  const trickplayUrls = sheet
    ? Array.from(
        { length: Math.min(MAX_TRICKPLAY_SHEETS, Math.ceil(sheet.ThumbnailCount / (sheet.TileWidth * sheet.TileHeight))) },
        (_, index) => tileUri(sheet.Width, index)
      )
    : []
  return {
    chapters,
    trickplayUrls,
    chapterAt(time: number) {
      if (!Number.isFinite(time)) return
      for (let i = chapters.length - 1; i >= 0; i--) {
        if (chapters[i].start <= time) return chapters[i]
      }
    },
    previewAt(time: number) {
      if (!sheet || !Number.isFinite(time) || time < 0) return
      const { Width: width, Height: height, TileWidth: columns, TileHeight: rows } = sheet
      const frame = Math.min(sheet.ThumbnailCount - 1, Math.floor(time * 1000 / sheet.Interval))
      const index = Math.floor(frame / (columns * rows))
      const uri = tileUri(width, index)
      return { uri, width, height, columns, rows, column: frame % columns, row: Math.floor(frame / columns) % rows }
    }
  }
}
