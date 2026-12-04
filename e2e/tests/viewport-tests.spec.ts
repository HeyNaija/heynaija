import { expect, test } from '@playwright/test'
import { newMember } from '../lib/members.ts'

/** Viewport smoke tests for emoji picker placement - PR #203 */
test.describe('emoji picker viewport', () => {
  for (const { name, viewport } of [
    { name: 'small phone', viewport: { width: 320, height: 640 } },
    { name: 'iPhone SE', viewport: { width: 375, height: 667 } },
    { name: 'iPhone 14', viewport: { width: 412, height: 839 } },
    { name: 'tablet', viewport: { width: 768, height: 1024 } },
    { name: 'desktop', viewport: { width: 1920, height: 1080 } },
  ]) {
    test(`opens inside viewport on ${name}`, async ({ browser }) => {
      const { page, context } = await newMember(browser, `viewport${name.replace(/\s/g, '')}`, { viewport })
      await page.goto('/')
      const box = page.getByRole('textbox', { name: 'New post' })
      await box.click()
      const toggle = page.getByRole('button', { name: 'Emoji', exact: true })
      await toggle.click()
      const picker = page.getByRole('dialog', { name: 'Emoji' })
      await expect(picker).toBeVisible()
      // Verify picker stays within viewport bounds
      const { bottom, right } = await picker.evaluate((el) => el.getBoundingClientRect().toJSON())
      expect(bottom).toBeLessThanOrEqual(viewport.height)
      expect(right).toBeLessThanOrEqual(viewport.width)
      // Close picker with Escape
      await box.press('Escape')
      await expect(picker).toBeHidden()
      await context.close()
    })
  }
})