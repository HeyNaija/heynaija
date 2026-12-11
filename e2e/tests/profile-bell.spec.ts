import { expect, test } from '@playwright/test'
import { newMember, post } from '../lib/members.ts'

// The bell on profiles (docs/adr/0047). Who is told and who is not (blocks,
// mutes, minors, the hourly cap) is tested in the API (members/bells.test.ts).

test('someone who follows a member rings the bell on their profile and is told about each new post', async ({ browser }) => {
  const author = await newMember(browser, 'belled')
  const reader = await newMember(browser, 'ringer')
  const page = reader.page
  const ring = page.getByRole('button', { name: `Turn on the bell to be told about each new post from @${author.handle}` })

  // No bell until you follow them.
  await page.goto(`/u/${author.handle}`)
  await expect(ring).toHaveCount(0)
  await page.getByRole('main').getByRole('button', { name: 'Follow', exact: true }).click()
  await expect(ring).toBeVisible()
  await expect(ring).toHaveAttribute('aria-pressed', 'false')

  await ring.click()
  await expect(page.getByRole('region', { name: 'Notifications' })).toContainText('Bell on.')
  const on = page.getByRole('button', { name: new RegExp(`^Bell on: you are told about each new post from @${author.handle}`) })
  await expect(on).toHaveAttribute('aria-pressed', 'true')

  // Their new post is a notification that opens it.
  const text = `Fresh from ${author.handle}`
  await post(author.page, text)
  await page.goto('/notifications')
  const item = page.getByRole('main').getByRole('listitem').filter({ hasText: text })
  await expect(item).toContainText(`@${author.handle} posted`)
  await item.getByRole('link').first().click()
  await expect(page).toHaveURL(/\/p\//)
  await expect(page.getByRole('main')).toContainText(text)

  // Turned off, the next post is not one.
  await page.goto(`/u/${author.handle}`)
  await on.click()
  await expect(page.getByRole('region', { name: 'Notifications' })).toContainText('Bell off.')
  await expect(ring).toHaveAttribute('aria-pressed', 'false')
  const quiet = `Quiet one from ${author.handle}`
  await post(author.page, quiet)
  await page.goto('/notifications')
  await expect(page.getByRole('main')).not.toContainText(quiet)

  // Unfollowing takes the bell away; the member themselves never sees one.
  await page.goto(`/u/${author.handle}`)
  await page.getByRole('main').getByRole('button', { name: 'Following' }).click()
  await expect(ring).toHaveCount(0)
  await author.page.goto(`/u/${author.handle}`)
  await expect(author.page.getByRole('button', { name: /bell/i })).toHaveCount(0)

  await author.context.close()
  await reader.context.close()
})

test('Settings has a box for new posts from bells', async ({ browser }) => {
  const member = await newMember(browser, 'bellset')
  await member.page.goto('/settings')
  await expect(member.page.getByRole('checkbox', { name: 'Someone whose bell you turned on makes a new post' })).toBeChecked()
  await member.context.close()
})
