/**
 * Client-side group avatar resize/compression (`C2`).
 *
 * Produces an E2E-encrypted-roster-compatible `{ mimeType: 'image/webp' | 'image/png', dataBase64 }`
 * bounded to <= 256x256 px and <= 24 KiB decoded bytes.
 */
import {
  GROUP_AVATAR_MAX_BYTES,
  type GroupAvatar,
} from '@frank/cashweb/groups/group-crypto'

const MAX_DIMENSION = 256

function dataUrlToAvatar(dataUrl: string): GroupAvatar | null {
  const match = /^data:(image\/webp|image\/png);base64,([A-Za-z0-9+/=]+)$/.exec(
    dataUrl,
  )
  if (!match) return null
  const mimeType = match[1] as 'image/webp' | 'image/png'
  const dataBase64 = match[2]!
  const padding = dataBase64.endsWith('==')
    ? 2
    : dataBase64.endsWith('=')
      ? 1
      : 0
  const decodedBytes = (dataBase64.length / 4) * 3 - padding
  if (decodedBytes <= 0 || decodedBytes > GROUP_AVATAR_MAX_BYTES) return null
  return { mimeType, dataBase64 }
}

/**
 * Resize and compress a user-selected image `File` / `Blob` into a `GroupAvatar`
 * (WebP preferred, PNG fallback, <= 256x256, <= 24 KiB).
 */
export async function compressGroupAvatarFile(
  file: Blob,
): Promise<GroupAvatar> {
  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    throw new Error('Image processing is unavailable in this environment')
  }
  const objectUrl = URL.createObjectURL(file)
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image()
      el.onload = () => resolve(el)
      el.onerror = () => reject(new Error('Invalid image file'))
      el.src = objectUrl
    })
    const dimensions = [MAX_DIMENSION, 192, 128, 96]
    const qualities = [0.82, 0.65, 0.5, 0.35]
    for (const dim of dimensions) {
      const scale = Math.min(1, dim / Math.max(img.width || 1, img.height || 1))
      const width = Math.max(1, Math.round((img.width || dim) * scale))
      const height = Math.max(1, Math.round((img.height || dim) * scale))
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const ctx = canvas.getContext('2d')
      if (!ctx) throw new Error('Canvas 2D context unavailable')
      ctx.clearRect(0, 0, width, height)
      ctx.drawImage(img, 0, 0, width, height)
      for (const quality of qualities) {
        const webp = dataUrlToAvatar(canvas.toDataURL('image/webp', quality))
        if (webp) return webp
      }
      const png = dataUrlToAvatar(canvas.toDataURL('image/png'))
      if (png) return png
    }
    throw new Error('Group avatar exceeds the 24 KiB limit')
  } finally {
    URL.revokeObjectURL(objectUrl)
  }
}
