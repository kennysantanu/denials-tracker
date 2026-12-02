import { expect, signIn, test } from './fixtures';

test('admin sees the disabled backups note and no Backups nav item', async ({ page }) => {
	await signIn(page, 'admin');
	await page.goto('/setting/admin/backups');

	await expect(page.getByRole('heading', { name: 'Backups' })).toBeVisible();
	await expect(page.getByText('Database, then Backups')).toBeVisible();
	await expect(page.getByRole('link', { name: 'Supabase dashboard' })).toBeVisible();
	await expect(page.getByRole('link', { name: 'Supabase dashboard' })).toHaveAttribute(
		'href',
		/^https:\/\/supabase\.com\/dashboard/
	);
	await expect(page.getByRole('button', { name: 'Back up now' })).toHaveCount(0);
	await expect(page.getByRole('link', { name: 'Backups' })).toHaveCount(0);
});

test('reader cannot open the backups page', async ({ page }) => {
	await signIn(page, 'reader');
	const response = await page.request.get('/setting/admin/backups', { maxRedirects: 0 });
	expect(response.status()).toBe(403);
});

test('admin cannot trigger a backup when the screen is off', async ({ page }) => {
	await signIn(page, 'admin');
	const response = await page.request.post('/api/v1/backups/run', { maxRedirects: 0 });
	expect(response.status()).toBe(404);
});

test('reader cannot trigger a backup', async ({ page }) => {
	await signIn(page, 'reader');
	const response = await page.request.post('/api/v1/backups/run', { maxRedirects: 0 });
	expect(response.status()).toBe(403);
});
