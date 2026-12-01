import assert from 'node:assert/strict'
import { webkit } from 'playwright'

const origin = new URL(process.argv[2]).origin
const browser = await webkit.launch()

try {
  const page = await browser.newPage({
    viewport: { width: 1200, height: 900 },
    deviceScaleFactor: 1,
    colorScheme: 'light',
    reducedMotion: 'reduce',
    serviceWorkers: 'block',
  })
  await page.route('**/*', route =>
    new URL(route.request().url()).origin === origin
      ? route.continue()
      : route.abort(),
  )
  await page.routeWebSocket('**/*', socket => socket.close())
  await page.goto(`${origin}/#/welcome`)
  const wordmark = page.getByRole('img', { name: 'Rapture', exact: true })
  await wordmark.waitFor({ state: 'visible' })
  await page.waitForFunction(() => document.body.dataset.themeMode === 'dark')

  const artwork = await wordmark.evaluate(async image => {
    await Promise.all([image.decode(), document.fonts.ready])
    const canvas = document.createElement('canvas')
    canvas.width = image.naturalWidth
    canvas.height = image.naturalHeight
    const ctx = canvas.getContext('2d')
    ctx.drawImage(image, 0, 0)
    const alpha = [0.04, 0.96].flatMap(y =>
      [0.04, 0.96].map(
        x =>
          ctx.getImageData(canvas.width * x, canvas.height * y, 1, 1).data[3],
      ),
    )
    return { src: new URL(image.currentSrc).pathname, alpha }
  })
  console.log(JSON.stringify({ wordmark: artwork }))
  assert.deepEqual(
    artwork.alpha,
    [0, 0, 0, 0],
    'Wordmark corners must be transparent',
  )
  assert.match(artwork.src, /^\/assets\/wordmark-dark-[\w-]+\.png$/)
  assert(await page.locator('[data-test="welcome-tagline"]').isVisible())
  assert(await page.locator('[data-test="btn-create-account"]').isVisible())
  const box = await wordmark.boundingBox()
  const screenshot = await page.screenshot({
    path: process.env.RAPTURE_SCREENSHOT,
  })

  // Read pixels from WebKit's screenshot in a blank document, separate from the app's CSP.
  const reader = await browser.newPage()
  const rendered = await reader.evaluate(
    async ({ screenshot, box }) => {
      const image = new Image()
      image.src = 'data:image/png;base64,' + screenshot
      await image.decode()
      const canvas = document.createElement('canvas')
      canvas.width = image.naturalWidth
      canvas.height = image.naturalHeight
      const ctx = canvas.getContext('2d')
      ctx.drawImage(image, 0, 0)
      const pixel = (x, y) => Array.from(ctx.getImageData(x, y, 1, 1).data)
      const corners = [0.1, 0.9].flatMap(y => {
        const atY = box.y + box.height * y
        return [0.05, 0.95].map(x => ({
          artwork: pixel(box.x + box.width * x, atY),
          page: pixel(x < 0.5 ? box.x - 5 : box.x + box.width + 5, atY),
        }))
      })
      const width = Math.floor(box.width)
      const height = Math.floor(box.height)
      const rgb = ctx.getImageData(box.x, box.y, width, height).data
      let crestPixels = 0
      let textPixels = 0
      for (let index = 0; index < rgb.length; index += 4) {
        if (rgb[index] < 140 || rgb[index + 1] < 105) continue
        const column = (index / 4) % width
        if (column < width / 3) crestPixels += 1
        else textPixels += 1
      }
      return { corners, crestPixels, textPixels }
    },
    { screenshot: screenshot.toString('base64'), box },
  )

  for (const { artwork, page } of rendered.corners)
    assert.deepEqual(
      artwork,
      page,
      'Rendered wordmark margins must match the page',
    )
  assert(rendered.crestPixels > 500, 'Expected the gold crest to render')
  assert(rendered.textPixels > 500, 'Expected the ivory lettering to render')
  console.log(JSON.stringify({ ...rendered, browser: 'webkit', origin }))
} finally {
  await browser.close()
}
