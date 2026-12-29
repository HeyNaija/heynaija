import { expect, type Locator, test } from '@playwright/test'
import { newMember } from '../lib/members.ts'
import { png } from '../lib/png.ts'
import { expectNoHorizontalScroll, expectOnScreen, expectQuoteFrame } from '../lib/layout.ts'

/** The button that slides a row of pictures is over its own side of the row, halfway down. */
async function expectAtSide(row: Locator, side: 'prev' | 'next') {
  const frame = (await row.boundingBox())!
  const button = (await row.locator(`.is-${side}`).boundingBox())!
  const gap = side === 'prev' ? button.x - frame.x : frame.x + frame.width - (button.x + button.width)
  expect(Math.abs(gap - 8)).toBeLessThanOrEqual(1)
  expect(Math.abs(button.y + button.height / 2 - (frame.y + frame.height / 2))).toBeLessThanOrEqual(1)
}

test('posts an image with a description and opens it full screen @mobile', async ({ browser }) => {
  const { page, handle, context } = await newMember(browser, 'snapper')
  await page.goto('/')
  const box = page.getByRole('textbox', { name: 'New post' })
  await box.click()
  const text = `Sunset in Lekki, from ${handle}`
  await box.fill(text)

  // The image button opens a hidden file input; set the file on it directly.
  await page.locator('#compose input[type="file"]:not([accept*="video"])').setInputFiles({
    name: 'sunset.png',
    mimeType: 'image/png',
    buffer: png(),
  })
  const alt = 'Green and pale green halves, a stand-in for a sunset'
  await page.getByLabel('Description of image 1').fill(alt)

  // The image uploads and is processed in a background job; Post waits for it.
  const submit = page.getByRole('button', { name: 'Post', exact: true })
  await expect(submit).toBeEnabled({ timeout: 45_000 })
  await submit.click()

  const article = page.locator('article', { hasText: text }).first()
  await expect(article.getByRole('img', { name: alt })).toBeVisible({ timeout: 30_000 })

  const url = page.url()
  await article.getByRole('link', { name: new RegExp(`^View image 1 of 1: ${alt}`) }).click()
  const viewer = page.getByRole('dialog', { name: 'Image' })
  await expect(viewer).toBeVisible()
  await expect(viewer.getByRole('img', { name: alt })).toBeVisible()
  await expectOnScreen(viewer.getByRole('button', { name: 'Close', exact: true }))
  await expect(page).toHaveURL(url)
  await page.keyboard.press('Escape')
  await expect(viewer).toBeHidden()
  await expect(page).toHaveURL(url)
  await context.close()
})

test('two tall images sit side by side, whole @mobile', async ({ browser }) => {
  const { page, handle, context } = await newMember(browser, 'pair')
  await page.goto('/')
  const text = `Before and after, from ${handle}`
  await page.getByRole('textbox', { name: 'New post' }).fill(text)
  await page.locator('#compose input[type="file"]:not([accept*="video"])').setInputFiles([0, 1].map((i) => ({
    name: `tall-${i}.png`, mimeType: 'image/png', buffer: png(800, 1000),
  })))
  const submit = page.getByRole('button', { name: 'Post', exact: true })
  await expect(submit).toBeEnabled({ timeout: 45_000 })
  await submit.click()
  const grid = page.locator('article', { hasText: text }).first().locator('.post-images')
  await expect(grid.locator('.post-image')).toHaveCount(2)
  await expect(grid.locator('.post-images-track')).toHaveCount(0)
  for (const tile of await grid.locator('.post-image').all()) {
    const box = (await tile.boundingBox())!
    expect(Math.abs(box.width / box.height - 0.8)).toBeLessThan(0.03)
  }
  await context.close()
})

for (const count of [2, 3, 4]) {
  test(`${count} mixed-shape images lie in a row and the viewer stays usable @mobile`, async ({ browser }) => {
    const { page, handle, context } = await newMember(browser, `pics${count}`)
    try {
      await page.goto('/')
      const text = `${count} photos from ${handle}`
      await page.getByRole('textbox', { name: 'New post' }).fill(text)
      const shapes = [[400, 1000], [1280, 360], [600, 600], [360, 900]]
      await page.locator('#compose input[type="file"]:not([accept*="video"])').setInputFiles(shapes.slice(0, count).map(([width, height], i) => ({
        name: `photo-${i}.png`, mimeType: 'image/png', buffer: png(width, height),
      })))
      const alts = Array.from({ length: count }, (_, i) => i === 0 ? 'Portrait photo. '.repeat(60) : `Photo ${i + 1}`)
      for (let i = 0; i < count; i++) await page.getByLabel(`Description of image ${i + 1}`).fill(alts[i]!)
      await expectNoHorizontalScroll(page.locator('#compose'))
      const submit = page.getByRole('button', { name: 'Post', exact: true })
      await expect(submit).toBeEnabled({ timeout: 45_000 })
      await submit.click()

      const article = page.locator('article', { hasText: text }).first()
      await expect(article).toBeVisible()
      const id = (await article.getAttribute('id'))!.replace('post-', '')
      const grid = article.locator('.post-images')
      await grid.scrollIntoViewIfNeeded()
      const tiles = grid.locator('.post-image')
      await expect(tiles).toHaveCount(count)
      const bounds = (await grid.boundingBox())!
      const boxes = await tiles.evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().toJSON() as DOMRect))
      // Every picture is as tall as the row, 4px apart, starting in line with the text.
      expect(Math.abs(boxes[0]!.x - bounds.x)).toBeLessThanOrEqual(1)
      boxes.forEach((box, i) => {
        expect(box.width).toBeGreaterThan(20)
        expect(Math.abs(box.height - bounds.height)).toBeLessThanOrEqual(1)
        if (i > 0) expect(Math.abs(box.x - boxes[i - 1]!.right - 4)).toBeLessThanOrEqual(1)
      })
      // A tall and a wide picture do not fit side by side, nor do three or four: the row slides, and the page does not.
      const track = grid.locator('.post-images-track')
      const slid = () => track.evaluate((node) => Math.round(node.scrollLeft))
      expect(await track.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeGreaterThan(20)
      await expectNoHorizontalScroll(grid)
      const last = grid.getByRole('link').last()
      await last.focus()
      await page.keyboard.press('Shift+Tab')
      await page.keyboard.press('Tab')
      await expect(last).toBeFocused()
      await expect.poll(() => last.evaluate((node) => {
        const box = node.getBoundingClientRect()
        return box.left >= -1 && box.right <= document.documentElement.clientWidth + 1
      })).toBe(true)
      expect(await slid()).toBeGreaterThan(20)
      await track.evaluate((node) => node.scrollTo({ left: 0, behavior: 'instant' }))
      if (test.info().project.name === 'desktop') {
        // With a mouse there is a button at the end there is more at, and it does not open the post.
        await grid.hover()
        await expect(grid.locator('.is-prev')).toBeHidden()
        await expectAtSide(grid, 'next')
        await grid.locator('.is-next').click()
        await expect.poll(slid).toBeGreaterThan(20)
        await expect(grid.locator('.is-prev')).toBeVisible()
        await expectAtSide(grid, 'prev')
        await expect(page.getByRole('dialog')).toHaveCount(0)
        expect(new URL(page.url()).pathname).toBe('/')
        await track.evaluate((node) => node.scrollTo({ left: 0, behavior: 'instant' }))
      }

      // The feed used to override these buttons' positions and scroll the dialog.
      await grid.getByRole('link').first().click()
      const viewer = page.getByRole('dialog')
      await expect(viewer).toHaveAccessibleName(`Image 1 of ${count}`)
      for (const label of ['Close', 'Previous image', 'Next image']) {
        await expectOnScreen(viewer.getByRole('button', { name: label, exact: true }))
      }
      await expect.poll(() => viewer.evaluate((node) => node.scrollHeight <= node.clientHeight && node.scrollWidth <= node.clientWidth)).toBe(true)
      await expectOnScreen(viewer.getByRole('img', { name: alts[0], exact: true }))
      await viewer.getByRole('button', { name: 'Previous image' }).click()
      await expect(viewer).toHaveAccessibleName(`Image ${count} of ${count}`)
      await viewer.getByRole('button', { name: 'Next image' }).click()
      await expect(viewer).toHaveAccessibleName(`Image 1 of ${count}`)

      const stage = (await viewer.locator('.image-viewer-stage').boundingBox())!
      const x = stage.x + stage.width / 2
      const y = stage.y + stage.height / 2
      await page.mouse.move(x + 80, y)
      await page.mouse.down()
      await page.mouse.move(x - 80, y, { steps: 10 })
      await page.mouse.up()
      await expect(viewer).toHaveAccessibleName(`Image 2 of ${count}`)
      await page.keyboard.press('ArrowLeft')
      await expect(viewer).toHaveAccessibleName(`Image 1 of ${count}`)
      await viewer.getByRole('button', { name: 'Close', exact: true }).click()
      await expect(viewer).toBeHidden()

      // The same images also work on the focused post, outside the feed layout.
      await page.goto(`/p/${id}`)
      await page.getByRole('link', { name: new RegExp(`^View image ${count} of ${count}`) }).click()
      await expect(page.getByRole('dialog')).toHaveAccessibleName(`Image ${count} of ${count}`)
      await expectOnScreen(page.getByRole('button', { name: 'Close', exact: true }))
      await page.keyboard.press('Escape')
      await expect(page.getByRole('dialog')).toBeHidden()

      if (count === 4) {
        await page.locator(`#post-${id}`).getByLabel('Repost or quote (0 reposts)', { exact: true }).click()
        await page.getByRole('link', { name: 'Quote', exact: true }).click()
        const preview = page.locator('#compose .quoted-post')
        await expectQuoteFrame(preview)
        await expect(preview.locator('.quoted-post-images img')).toHaveCount(4)
        const frame = (await preview.locator('.quoted-post-images').boundingBox())!
        for (const image of await preview.locator('.quoted-post-images img').all()) {
          const tile = (await image.boundingBox())!
          expect(tile.width).toBeGreaterThan(20)
          expect(tile.x + tile.width).toBeLessThanOrEqual(frame.x + frame.width + 1)
          expect(tile.y + tile.height).toBeLessThanOrEqual(frame.y + frame.height + 1)
        }
        await page.getByRole('textbox', { name: 'New post' }).fill(`Four photos quoted by ${handle}`)
        await page.getByRole('button', { name: 'Post', exact: true }).click()
        await page.waitForURL(/\/p\/[0-9a-f-]+$/)
        await expectQuoteFrame(page.locator('article.is-focused .quoted-post'))
        await expect(page.locator('article.is-focused .quoted-post-images img')).toHaveCount(4)
      }
    } finally {
      await context.close()
    }
  })
}
