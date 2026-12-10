import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { withFeaturedImageAlt } from './entry-images.mjs';
import { validateEntry } from './validation.mjs';
import { connectDatabase } from './db.mjs';
import { createApp } from './app.mjs';
import { tokenHash } from './security.mjs';
import { loadMongoBlogSnapshot, snapshotResponse } from '../scripts/cms-build-snapshot.mjs';

test('explicit featured-image descriptions and intentional blanks need no media lookup and never mutate inputs', async () => {
  const custom = Object.freeze({ id: 'custom', hero_image: '/image.png', hero_image_alt: 'Context specific to this article' });
  const decorative = Object.freeze({ id: 'decorative', hero_image: '/image.png', hero_image_alt: '' });
  const source = Object.freeze([custom, decorative, null]);
  const result = await withFeaturedImageAlt({ collection() { throw new Error('Explicit descriptions must not require media access.'); } }, source);
  assert.deepEqual(result, source);
  assert.notEqual(result, source);
  assert.notEqual(result[0], custom);
  assert.notEqual(result[1], decorative);
});

test('featured-image description validation accepts 500 characters, preserves blank, and rejects oversized or non-text values', () => {
  const base = { kind: 'blog', slug: 'image-description', title: 'Image description', status: 'draft' };
  assert.equal(validateEntry({ ...base, hero_image_alt: 'a'.repeat(500) }).hero_image_alt.length, 500);
  assert.equal(validateEntry({ ...base, hero_image_alt: '   ' }).hero_image_alt, '');
  assert.equal(validateEntry({ ...base, hero_image_alt: '  A useful description  ' }).hero_image_alt, 'A useful description');
  for (const value of ['a'.repeat(501), 42, {}, []]) {
    assert.throws(() => validateEntry({ ...base, hero_image_alt: value }), error => error.status === 400 && /500/.test(error.message));
  }
});

test('API reads and build snapshots inherit legacy media descriptions while preserving per-post overrides and stored records', async () => {
  // Never use the configured Atlas URI or credentials for mutation tests.
  const uri = 'mongodb://127.0.0.1:27017';
  const name = `turbo_entry_images_test_${randomUUID().replaceAll('-', '')}`;
  const { db, client } = await connectDatabase(uri, name);
  let server;
  try {
    const image = '/api/cms/media/files/11111111-1111-4111-8111-111111111111.png';
    await db.collection('cms_media').insertOne({ id: 'shared-image', path: image, alt: 'Description from the original image library', data: 'private image bytes' });
    const common = { kind: 'blog', status: 'published', title: 'Article with an image', body: 'Article content', hero_image: image, published_at: '2026-12-01', updated_at: '2026-12-01' };
    await db.collection('cms_entries').insertMany([
      { ...common, id: 'legacy', slug: 'legacy' },
      { ...common, id: 'custom', slug: 'custom', hero_image_alt: 'This post explains a specific dashboard' },
      { ...common, id: 'decorative', slug: 'decorative', hero_image_alt: '' },
      { ...common, id: 'unmatched', slug: 'unmatched', hero_image: 'https://images.example.test/not-in-library.jpg' },
      { ...common, id: 'draft', slug: 'private-draft', status: 'draft' },
    ]);
    const storedEntries = await db.collection('cms_entries').find().sort({ id: 1 }).toArray();
    const storedMedia = await db.collection('cms_media').find().toArray();
    const expected = new Map([
      ['legacy', 'Description from the original image library'],
      ['custom', 'This post explains a specific dashboard'],
      ['decorative', ''], ['unmatched', ''],
    ]);
    const session = randomBytes(32).toString('hex');
    await db.collection('cms_users').insertOne({ id: 'editor', email: 'editor@example.test', role: 'editor', disabled: false });
    await db.collection('cms_sessions').insertOne({ tokenHash: tokenHash(session), userId: 'editor', expires: new Date(Date.now() + 60000) });
    const origin = 'https://editor.example.test';
    const app = await createApp({ db, uploadDir: null, origins: [origin], secure: false, allowLocalBuild: false });
    server = createServer(app).listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = `http://127.0.0.1:${server.address().port}/api/cms`;
    async function request(path, { authenticated = false, method = 'GET', body } = {}) {
      const response = await fetch(`${base}${path}`, {
        method,
        headers: { ...(authenticated ? { Cookie: `turbo_cms_session=${session}` } : {}), ...(body ? { Origin: origin, 'X-CMS-Request': '1', 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      return { status: response.status, body: await response.json() };
    }
    const listing = await request('/entries?kind=blog');
    assert.equal(listing.status, 200);
    assert.deepEqual(new Set(listing.body.map(row => row.id)), new Set(expected.keys()));
    for (const row of listing.body) {
      assert.equal(row.hero_image_alt, expected.get(row.id));
      assert.equal(row.body, undefined);
      assert.equal(row.data, undefined);
      const article = await request(`/entries/blog/${row.slug}`);
      assert.equal(article.body.hero_image_alt, expected.get(row.id));
      assert.equal(article.body.body, 'Article content');
    }
    assert.equal((await request('/entries/blog/private-draft')).body, null);
    assert.equal((await request('/entries/blog/missing')).body, null);
    const adminList = await request('/admin/entries?kind=blog', { authenticated: true });
    assert.equal(adminList.status, 200);
    assert.equal(adminList.body.entries.find(row => row.id === 'legacy').hero_image_alt, expected.get('legacy'));
    assert.equal(adminList.body.entries.find(row => row.id === 'draft').hero_image_alt, expected.get('legacy'));
    const adminArticle = await request('/admin/entries/legacy', { authenticated: true });
    assert.equal(adminArticle.body.hero_image_alt, expected.get('legacy'));

    const snapshot = await loadMongoBlogSnapshot({ MONGODB_URI: uri, MONGODB_DB: name });
    assert.deepEqual(new Map(snapshot.map(row => [row.id, row.hero_image_alt])), expected);
    const prerenderedList = snapshotResponse(snapshot, '/api/cms/entries', new URLSearchParams('kind=blog'));
    assert.equal(prerenderedList.body.find(row => row.id === 'legacy').hero_image_alt, expected.get('legacy'));
    assert.deepEqual(await db.collection('cms_entries').find().sort({ id: 1 }).toArray(), storedEntries, 'Reading or prerendering must not rewrite old posts.');
    assert.deepEqual(await db.collection('cms_media').find().toArray(), storedMedia, 'Resolving a post description must not modify media records.');

    const saved = await request('/admin/entries/legacy', { authenticated: true, method: 'PUT', body: { ...adminArticle.body, hero_image_alt: 'Updated only for this article' } });
    assert.equal(saved.status, 200);
    assert.equal(saved.body.hero_image_alt, 'Updated only for this article');
    assert.equal((await request('/entries/blog/legacy')).body.hero_image_alt, 'Updated only for this article');
    assert.equal((await request('/entries/blog/custom')).body.hero_image_alt, expected.get('custom'));
    const olderEditor = { ...saved.body, title: 'Edited in an older cached editor' };
    delete olderEditor.hero_image_alt;
    const olderSave = await request('/admin/entries/legacy', { authenticated: true, method: 'PUT', body: olderEditor });
    assert.equal(olderSave.status, 200);
    assert.equal(olderSave.body.hero_image_alt, 'Updated only for this article', 'Clients that omit the new field must preserve the saved override.');
    assert.equal((await db.collection('cms_entries').findOne({ id: 'legacy' })).hero_image_alt, 'Updated only for this article');
    const blank = await request('/admin/entries/legacy', { authenticated: true, method: 'PUT', body: { ...saved.body, hero_image_alt: '' } });
    assert.equal(blank.status, 200);
    assert.equal((await request('/entries/blog/legacy')).body.hero_image_alt, '', 'An explicit blank must not restore the media description.');
    const invalid = await request('/admin/entries/legacy', { authenticated: true, method: 'PUT', body: { ...saved.body, hero_image_alt: 'a'.repeat(501) } });
    assert.equal(invalid.status, 400);
    assert.equal((await db.collection('cms_entries').findOne({ id: 'legacy' })).hero_image_alt, '', 'Rejected updates must leave the saved description intact.');
    assert.deepEqual(await db.collection('cms_media').find().toArray(), storedMedia, 'Per-post edits must not change a shared image description.');
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    assert.ok(db.databaseName.startsWith('turbo_entry_images_test_'), 'Refusing to drop a non-test database.');
    await db.dropDatabase();
    await client.close();
  }
});
