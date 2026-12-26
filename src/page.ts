import type { Page } from 'playwright';

/** What a person would read on the page, with spacing evened out so that two readings can be compared. */
export const pageText = async (page: Page) => (await page.locator('body').innerText()).replace(/[ \t]+/g, ' ').trim();
