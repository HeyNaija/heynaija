import { expect, test } from '@playwright/test'

// What members are told while Keke may read the conversation it is mentioned in (flag kekeThreads, on in
// development; ADR 0060). The answers themselves need a model, so they are tested in the API and by keke:try.
test('Keke’s page says what it reads of a conversation, what it never reads, and how to keep posts out @mobile', async ({ page }) => {
  await page.goto('/about/keke#conversation')
  const conversation = page.getByRole('region', { name: 'The conversation you ask it in' })
  await expect(conversation).toContainText('The first post, and the 10 posts directly above your question.')
  await expect(conversation).toContainText('The 15 oldest and the 15 newest of the other replies.')
  await expect(conversation).toContainText('That leaves out circles, Gists, posts marked sensitive and posts by members under 18.')
  await expect(conversation).toContainText('It does not say who is winning or has won an election.')
  await expect(conversation.getByRole('link', { name: 'Keke’s profile' })).toHaveAttribute('href', '/u/keke')
  const pages = page.getByRole('region', { name: 'What it answers from' })
  await expect(pages).not.toContainText('not other posts')
  await expect(page.getByRole('region', { name: 'What is sent, and to whom' })).toContainText('never their name or handle')
})
