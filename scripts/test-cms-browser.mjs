import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import puppeteer from 'puppeteer';
import { createServer } from 'vite';
import { connectDatabase } from '../server/db.mjs';
import { createApp } from '../server/app.mjs';
import { passwordHash } from '../server/security.mjs';

// This test deliberately ignores MONGODB_URI and never writes to Atlas.
const dbName = `turbo_ai_cms_browser_test_${randomUUID().replaceAll('-', '')}`;
const { db, client } = await connectDatabase('mongodb://127.0.0.1:27017', dbName);
const uploadDir = await mkdtemp(path.join(os.tmpdir(), 'turbo-cms-browser-'));
const origin = 'http://127.0.0.1:5178';
let testBuildRuns = 0;
// Exercise the refresh UI lifecycle without replacing the developer's current build.
const app = await createApp({ db, uploadDir, origins: [origin], secure: false, allowLocalBuild: true, runBuild: async () => { testBuildRuns += 1; } });
const api = app.listen(0, '127.0.0.1');
await once(api, 'listening');
process.env.VITE_CMS_PROVIDER = 'mongodb';
process.env.VITE_CMS_ENABLED = 'true';
process.env.VITE_CMS_API_URL = '/api/cms';
let vite;
let browser;
let visitor;
let cmsOffline = false;
let failedPublicImage = '';
const publicCmsRequests = [];
const editorWrites = [];
let releaseUpload;
try {
  const imageBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a4X8AAAAASUVORK5CYII=', 'base64');
  const fixtureImage = path.join(uploadDir, 'featured-test.png');
  const oversizedImage = path.join(uploadDir, 'too-large.png');
  const unsupportedImage = path.join(uploadDir, 'unsupported.svg');
  await Promise.all([
    writeFile(fixtureImage, imageBytes),
    writeFile(oversizedImage, Buffer.concat([imageBytes, Buffer.alloc(4 * 1024 * 1024)])),
    writeFile(unsupportedImage, '<svg xmlns="http://www.w3.org/2000/svg"></svg>'),
  ]);
  const password = randomUUID() + '-temporary';
  await db.collection('cms_users').insertOne({ id: randomUUID(), email: 'cms-browser-admin@example.test', role: 'admin', passwordHash: await passwordHash(password), disabled: false });
  vite = await createServer({ envFile: false, server: { host: '127.0.0.1', port: 5178, strictPort: true, hmr: false, watch: null, proxy: { '/api/cms': { target: `http://127.0.0.1:${api.address().port}`, changeOrigin: false } } } });
  await vite.listen();
  browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox', '--disable-setuid-sandbox'] });
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 1100 });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  visitor = await browser.newPage();
  await visitor.setViewport({ width: 1440, height: 1100 });
  visitor.on('pageerror', error => errors.push(error.message));
  visitor.on('console', async message => {
    if (message.type() === 'error' && message.text().includes('ErrorBoundary caught')) {
      const error = await message.args()[1]?.evaluate(value => String(value?.stack || value));
      errors.push(error || message.text());
      console.error('Public rendering error:', error);
    }
  });
  for (const tab of [page, visitor]) {
    tab.setDefaultTimeout(15000);
    await tab.setRequestInterception(true);
    tab.on('request', request => {
      const target = request.url();
      if (tab === page && /\/api\/cms\/admin\/(media|entries)/.test(target) && request.method() === 'POST') {
        editorWrites.push(target);
        if (target.endsWith('/admin/media') && releaseUpload) {
          releaseUpload(() => request.continue());
          releaseUpload = undefined;
          return;
        }
      }
      if (tab === visitor && target.includes('/api/cms/')) publicCmsRequests.push(target);
      if (tab === visitor && failedPublicImage && new URL(target).pathname === failedPublicImage) void request.abort();
      else if (tab === visitor && cmsOffline && target.includes('/api/cms/')) void request.abort();
      else if (/^https?:/.test(target) && new URL(target).origin !== origin) void request.abort();
      else void request.continue();
    });
  }
  async function fill(labelText, value) {
    await page.bringToFront();
    const handle = await page.evaluateHandle(text => {
      const label = [...document.querySelectorAll('label')].find(label => label.firstChild?.textContent.trim() === text);
      return label?.control || label?.querySelector('input,textarea,select');
    }, labelText);
    const input = handle.asElement();
    assert.ok(input, `Missing form field: ${labelText}`);
    if (await input.evaluate(element => element.tagName === 'SELECT')) await input.select(value);
    else { await input.evaluate(element => element.scrollIntoView({ behavior: 'instant', block: 'center' })); await input.click({ clickCount: 3 }); await page.keyboard.down('Control'); await page.keyboard.press('A'); await page.keyboard.up('Control'); await input.type(value); }
    await handle.dispose();
  }
  async function button(text) {
    await page.bringToFront();
    const handle = await page.evaluateHandle(text => [...document.querySelectorAll('button')].find(button => button.textContent.trim() === text), text);
    const element = handle.asElement(); assert.ok(element, `Missing button: ${text}`);
    await element.evaluate(element => element.scrollIntoView({ behavior: 'instant', block: 'center' }));
    const saved = text === 'Save draft' || text === 'Save & publish' ? page.waitForResponse(response => response.url().includes('/api/cms/admin/entries') && ['POST', 'PUT'].includes(response.request().method())) : null;
    await element.click(); await handle.dispose();
    if (saved) { const response = await saved; assert.ok(response.ok(), `Save failed: ${response.status()} ${await response.text()}`); }
  }
  await page.goto(`${origin}/admin/login`, { waitUntil: 'networkidle0' });
  console.log('CMS browser: signing in to isolated local test database.');
  await fill('Email', 'cms-browser-admin@example.test'); await fill('Password', password); await button('Sign in');
  await page.waitForFunction(() => location.pathname === '/admin/dashboard');
  await page.waitForSelector('.admin-workflow');
  for (const section of ['pages', 'products', 'industries', 'solutions']) assert.equal(await page.$(`nav[aria-label="Admin"] a[href="/admin/${section}"]`), null, `${section} must not be editable in the blog CMS.`);
  await page.goto(`${origin}/admin/products/new`, { waitUntil: 'networkidle0' });
  assert.equal(await page.$('form input[required]'), null, 'A direct product editor URL must not expose an editor.');
  console.log('CMS browser: creating a blog draft in the editor.');
  await page.goto(`${origin}/admin/blog/new`, { waitUntil: 'networkidle0' });
  await fill('Title', 'A practical enterprise AI update');
  await fill('Slug', 'cms-browser-article');
  await fill('Excerpt', 'An editable blog description from the SEO workspace.');
  await fill('Featured image URL', '/products/interstellar-one.jpg');
  const originalBody = '## A useful update\n\nThis article was written and published through the blog CMS.';
  await fill('Article (Markdown)', originalBody);
  const fileInputHandle = await page.evaluateHandle(() => [...document.querySelectorAll('label')].find(label => label.firstChild?.textContent.trim() === 'Upload featured image')?.control);
  const fileInput = fileInputHandle.asElement();
  assert.ok(fileInput, 'The article editor needs its own featured-image upload control.');
  const featuredAlt = 'A clear featured image description';
  const editedFeaturedAlt = 'An edited featured image description for this article';
  const inlineAlt = 'An article diagram with [clear] alt text';
  const editedInlineAlt = 'An edited article diagram description';
  await fill('Featured image alt text', featuredAlt);
  console.log('CMS browser: checking editor image validation and upload persistence.');
  for (const invalidFile of [oversizedImage, unsupportedImage]) {
    const writesBefore = editorWrites.length;
    await fileInput.uploadFile(invalidFile);
    await button('Upload & select image');
    await page.waitForFunction(() => [...document.querySelectorAll('[role="alert"]')].some(node => /4 MB|PNG|JPEG|WebP|AVIF|GIF/.test(node.textContent)));
    assert.equal(editorWrites.length, writesBefore, 'Invalid files must not upload or submit the article.');
  }
  await fileInput.uploadFile(fixtureImage);
  const uploadHeld = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('The editor did not start the featured-image upload.')), 15000);
    releaseUpload = continuation => { clearTimeout(timeout); resolve(continuation); };
  });
  const uploadResponse = page.waitForResponse(response => response.url().endsWith('/api/cms/admin/media') && response.request().method() === 'POST');
  await button('Upload & select image');
  const finishUpload = await uploadHeld;
  assert.ok(await page.$$eval('button', nodes => nodes.some(node => node.textContent.trim() === 'Save draft' && node.disabled)), 'Saving must wait for the selected image upload.');
  await fill('Excerpt', 'An editable blog description retained while the image uploads.');
  await finishUpload();
  const uploadedResponse = await uploadResponse;
  assert.equal(uploadedResponse.status(), 201);
  const uploaded = await uploadedResponse.json();
  const uploadedPath = uploaded.path;
  await page.waitForFunction(expected => [...document.querySelectorAll('input')].some(node => node.value === expected), {}, uploadedPath);
  assert.equal(await db.collection('cms_entries').countDocuments({}), 0, 'Uploading an image must not save or publish the draft.');
  const uploadedRecord = await db.collection('cms_media').findOne({ id: uploaded.id });
  assert.equal(uploadedRecord.alt, featuredAlt);
  assert.deepEqual(Buffer.from(uploadedRecord.data.buffer), imageBytes, 'Upload bytes must persist in MongoDB.');
  await page.waitForFunction(expected => [...document.querySelectorAll('img')].some(node => node.getAttribute('src') === expected && node.naturalWidth > 0), {}, uploadedPath);
  assert.ok(await page.$eval('select[aria-label="Choose hero image"]', (select, expected) => [...select.options].some(option => option.value === expected), uploadedPath), 'New uploads must appear immediately in the media library.');
  assert.equal(await page.$eval('textarea', node => node.value), 'An editable blog description retained while the image uploads.', 'Typing during upload must not be lost.');

  console.log('CMS browser: inserting a link into selected article text.');
  const articleInput = await page.evaluateHandle(() => [...document.querySelectorAll('label')].find(label => label.firstChild?.textContent.trim() === 'Article (Markdown)')?.control);
  assert.ok(articleInput.asElement());
  async function selectArticleText(text) {
    await articleInput.asElement().evaluate((textarea, selected) => {
      const start = textarea.value.indexOf(selected);
      if (start < 0) throw new Error('Selection fixture text was not found.');
      textarea.focus(); textarea.setSelectionRange(start, start + selected.length);
      textarea.dispatchEvent(new Event('select', { bubbles: true }));
      // Match moving from the selected article text to a toolbar control.
      textarea.blur();
    }, text);
  }
  await selectArticleText('blog CMS'); await button('Insert link');
  await fill('Link URL', 'https://example.test/cancelled'); await button('Cancel link');
  assert.equal(await articleInput.asElement().evaluate(node => node.value), originalBody, 'Cancelling a link must leave the article unchanged.');
  await selectArticleText('blog CMS'); await button('Insert link');
  const linkText = await page.evaluate(() => [...document.querySelectorAll('label')].find(label => label.firstChild?.textContent.trim() === 'Link text')?.control?.value);
  assert.equal(linkText, 'blog CMS', 'The selected article words must be prefilled as the link label.');
  await fill('Link URL', 'javascript:alert(1)'); await button('Add link');
  await page.waitForSelector('[role="alert"]');
  assert.equal(await articleInput.asElement().evaluate(node => node.value), originalBody, 'Unsafe link destinations must not alter the article.');
  const articleLink = 'https://example.test/resources/ai(strategy)?source=cms';
  await fill('Link URL', articleLink); await button('Add link');
  const linkedBody = await articleInput.asElement().evaluate(node => node.value);
  assert.notEqual(linkedBody, originalBody);
  assert.ok(linkedBody.startsWith('## A useful update\n\nThis article was written and published through the '), 'Link insertion must preserve surrounding text.');
  assert.equal(await db.collection('cms_entries').countDocuments({}), 0, 'Link toolbar actions must not accidentally submit the article.');
  await button('Show content preview');
  assert.equal(await page.$eval(`.prose a[href="${articleLink}"]`, node => node.textContent), 'blog CMS', 'A link with URL parentheses must render correctly in preview.');
  console.log('CMS browser: editing existing headings and enforcing heading hierarchy.');
  await selectArticleText('A useful update');
  await page.waitForFunction(() => document.querySelector('select[aria-label="Heading level"]')?.value === '2');
  const firstHeadingOptions = await page.$eval('select[aria-label="Heading level"]', select => [...select.options].map(option => ({ value: option.value, disabled: option.disabled })));
  assert.deepEqual(firstHeadingOptions.map(option => option.value), ['0', '1', '2', '3', '4', '5', '6']);
  assert.equal(firstHeadingOptions.find(option => option.value === '1').disabled, true, 'H1 belongs to the blog title.');
  assert.ok(firstHeadingOptions.filter(option => Number(option.value) > 2).every(option => option.disabled), 'A first heading must not skip H2.');
  await fill('Heading level', '0');
  assert.ok((await articleInput.asElement().evaluate(node => node.value)).startsWith('A useful update\n'), 'Paragraph selection must remove the existing heading marker.');
  await selectArticleText('A useful update'); await fill('Heading level', '2');
  assert.equal(await articleInput.asElement().evaluate(node => node.value), linkedBody, 'Editing an existing heading must preserve its text and surrounding article.');
  await fill('Article (Markdown)', `${linkedBody}\n\nOperational detail\n\nFurther detail\n\nFine detail\n\nDeep detail\n\nImage placement.`);
  for (const [text, depth] of [['Operational detail', 3], ['Further detail', 4], ['Fine detail', 5], ['Deep detail', 6]]) {
    await selectArticleText(text);
    await page.waitForFunction(level => !document.querySelector(`select[aria-label="Heading level"] option[value="${level}"]`)?.disabled, {}, depth);
    const options = await page.$eval('select[aria-label="Heading level"]', select => [...select.options].map(option => ({ value: Number(option.value), disabled: option.disabled })));
    assert.ok(options.filter(option => option.value > depth).every(option => option.disabled), `H${depth + 1} and deeper must wait for their parent heading.`);
    await fill('Heading level', String(depth));
    assert.ok((await articleInput.asElement().evaluate(node => node.value)).includes(`${'#'.repeat(depth)} ${text}`));
  }
  await selectArticleText('Operational detail'); await fill('Heading level', '2');
  assert.ok((await articleInput.asElement().evaluate(node => node.value)).includes('## Operational detail'), 'An existing H3 must be editable as H2.');
  await selectArticleText('Operational detail'); await fill('Heading level', '3');
  console.log('CMS browser: inserting and editing inline image alt text from the media library.');
  await selectArticleText('Image placement.'); await button('Insert image');
  const beforeCancelledImage = await articleInput.asElement().evaluate(node => node.value);
  await fill('Content image URL', '/cancelled-image.png'); await fill('Content image alt text', 'Cancelled image'); await button('Cancel image');
  assert.equal(await articleInput.asElement().evaluate(node => node.value), beforeCancelledImage, 'Cancelling image insertion must preserve the article.');
  await selectArticleText('Image placement.'); await button('Insert image');
  await page.select('select[aria-label="Choose uploaded content image"]', uploadedPath);
  assert.equal(await page.evaluate(() => [...document.querySelectorAll('label')].find(label => label.firstChild?.textContent.trim() === 'Content image alt text')?.control?.value), featuredAlt, 'A library image must prefill its media description.');
  await fill('Content image alt text', inlineAlt); await button('Insert image into article');
  assert.equal(await page.$eval('.prose img', node => node.alt), inlineAlt, 'Escaped brackets in image alt text must render correctly in preview.');
  const editImageValue = await page.$eval('select[aria-label="Choose content image to edit"]', select => select.options[1].value);
  await page.select('select[aria-label="Choose content image to edit"]', editImageValue);
  assert.equal(await page.evaluate(() => [...document.querySelectorAll('label')].find(label => label.firstChild?.textContent.trim() === 'Content image URL')?.control?.value), uploadedPath);
  await fill('Content image alt text', editedInlineAlt); await button('Update image');
  const richBody = await articleInput.asElement().evaluate(node => node.value);
  assert.ok(richBody.includes(editedInlineAlt));
  assert.equal(await page.$eval('.prose img', node => node.alt), editedInlineAlt);
  assert.equal(await page.evaluate(() => [...document.querySelectorAll('label')].find(label => label.firstChild?.textContent.trim() === 'Featured image alt text')?.control?.value), featuredAlt, 'Editing inline alt text must not overwrite featured alt text.');
  assert.equal(await page.evaluate(() => [...document.querySelectorAll('label')].find(label => label.firstChild?.textContent.trim() === 'Featured image URL')?.control?.value), uploadedPath, 'Inserting an article image must not change the featured image.');
  assert.equal(await db.collection('cms_entries').countDocuments({}), 0, 'Heading and image toolbar actions must not submit or publish the draft.');
  await articleInput.dispose();
  await mkdir('.cms-test-data/editor-upload-link', { recursive: true });
  await page.screenshot({ path: '.cms-test-data/editor-upload-link/desktop-editor.png', fullPage: true });
  await fill('Author', 'Turbo AI editorial team');
  await fill('SEO title', 'Blog CMS SEO test');
  await fill('SEO description', 'Search metadata saved by the SEO team in MongoDB.');
  assert.equal(await page.$eval('.admin-search-title', element => element.textContent), 'Blog CMS SEO test');
  await button('Save draft');
  await page.waitForFunction(() => /\/admin\/blog\/[a-f0-9-]+$/.test(location.pathname));
  await page.waitForFunction(() => document.body.textContent.includes('All changes saved'));
  const editorUrl = page.url();
  const recordId = new URL(editorUrl).pathname.split('/').pop();
  const stored = await db.collection('cms_entries').findOne({ id: recordId });
  assert.equal(stored.status, 'draft');
  assert.equal(stored.kind, 'blog');
  assert.equal(stored.seo_title, 'Blog CMS SEO test');
  assert.equal(stored.hero_image, uploadedPath, 'The uploaded featured image must survive a save.');
  assert.equal(stored.hero_image_alt, featuredAlt, 'Featured image alt text must persist on the article.');
  assert.equal(stored.body, richBody, 'The inserted link, headings, image, and edited inline alt text must survive a save.');
  await page.reload({ waitUntil: 'networkidle0' });
  assert.equal(await page.evaluate(() => [...document.querySelectorAll('label')].find(label => label.firstChild?.textContent.trim() === 'Featured image alt text')?.control?.value), featuredAlt, 'Featured image alt text must reload in the editor.');
  assert.equal(await page.evaluate(() => [...document.querySelectorAll('label')].find(label => label.firstChild?.textContent.trim() === 'Article (Markdown)')?.control?.value), richBody, 'Inline image alt text must reload with the saved article.');
  await fill('Featured image alt text', editedFeaturedAlt); await button('Save draft');
  await page.waitForFunction(() => document.body.textContent.includes('All changes saved'));
  const altEdited = await db.collection('cms_entries').findOne({ id: recordId });
  assert.equal(altEdited.hero_image_alt, editedFeaturedAlt, 'Featured image alt text must remain editable after saving.');
  assert.equal(altEdited.body, richBody, 'Editing featured alt text must not change inline image alt text.');
  assert.equal((await db.collection('cms_media').findOne({ id: uploaded.id })).alt, featuredAlt, 'Per-article alt edits must not overwrite the shared media description.');
  console.log('CMS browser: checking draft isolation and publishing.');
  await visitor.bringToFront();
  await visitor.goto(`${origin}/blog/cms-browser-article`, { waitUntil: 'networkidle0' });
  await visitor.waitForSelector('[data-not-found]');
  assert.equal(await visitor.$eval('h1', element => element.textContent), 'Page not found');
  await visitor.goto(`${origin}/blog/this-blog-does-not-exist`, { waitUntil: 'networkidle0' });
  await visitor.waitForSelector('[data-not-found]');
  assert.equal(await visitor.$eval('h1', element => element.textContent), 'Page not found', 'A healthy API must distinguish a missing blog from an outage.');
  await fill('Status', 'published'); await button('Save & publish');
  await page.waitForFunction(() => document.body.textContent.includes('Published changes saved.'));
  await visitor.bringToFront();
  await visitor.goto(`${origin}/blog/cms-browser-article`, { waitUntil: 'networkidle0' });
  await visitor.waitForSelector('main article');
  console.log('CMS browser: published article rendered; checking metadata.');
  await visitor.waitForSelector('meta[name="description"]');
  assert.equal(await visitor.$eval('h1', element => element.textContent), 'A practical enterprise AI update');
  assert.equal(await visitor.$$eval('main article h1', nodes => nodes.length), 1, 'The blog title must be the only article H1.');
  assert.deepEqual(await visitor.$$eval('main article .prose :is(h2,h3,h4,h5,h6)', nodes => nodes.map(node => node.tagName)), ['H2', 'H3', 'H4', 'H5', 'H6'], 'Published headings must retain their valid hierarchy.');
  assert.ok((await visitor.title()).includes('Blog CMS SEO test'));
  assert.ok(await visitor.$eval('article', element => element.textContent.includes('This article was written and published through the blog CMS.')));
  assert.equal(await visitor.$eval('meta[name="description"]', element => element.content), 'Search metadata saved by the SEO team in MongoDB.');
  assert.equal(await visitor.$eval(`article a[href="${articleLink}"]`, node => node.textContent), 'blog CMS', 'The saved link must render as a clickable public article link.');
  await visitor.waitForFunction(expected => [...document.querySelectorAll('main img')].some(node => node.getAttribute('src') === expected && node.naturalWidth > 0), {}, uploadedPath);
  const featuredImage = await visitor.$eval('[data-blog-featured-image]', node => ({ src: node.getAttribute('src'), alt: node.alt, loaded: node.naturalWidth > 0, fit: getComputedStyle(node).objectFit, width: node.getBoundingClientRect().width, height: node.getBoundingClientRect().height, inFigure: Boolean(node.closest('figure')), opacity: getComputedStyle(node).opacity }));
  assert.deepEqual({ src: featuredImage.src, alt: featuredImage.alt, loaded: featuredImage.loaded, fit: featuredImage.fit, inFigure: featuredImage.inFigure, opacity: featuredImage.opacity }, { src: uploadedPath, alt: editedFeaturedAlt, loaded: true, fit: 'contain', inFigure: true, opacity: '1' }, 'The uploaded featured image must render clearly in its own figure with saved alt text.');
  assert.ok(featuredImage.width > 0 && featuredImage.height > 0, 'The public featured image must have visible dimensions.');
  assert.equal(await visitor.$eval('main article .prose img', node => node.alt), editedInlineAlt, 'The saved inline image alt text must render publicly.');
  await visitor.screenshot({ path: '.cms-test-data/editor-upload-link/published-article.png', fullPage: true });
  console.log('CMS browser: retaining featured image markup during prerender and recovering failed visitor image loads.');
  const prerender = await browser.newPage();
  try {
    await prerender.evaluateOnNewDocument(() => { window.__TURBOAI_PRERENDER__ = true; });
    await prerender.setRequestInterception(true);
    prerender.on('request', request => {
      const target = request.url();
      if (new URL(target).pathname === uploadedPath || (/^https?:/.test(target) && new URL(target).origin !== origin)) void request.abort();
      else void request.continue();
    });
    const failedRequest = prerender.waitForRequest(request => new URL(request.url()).pathname === uploadedPath);
    await prerender.goto(`${origin}/blog/cms-browser-article`, { waitUntil: 'networkidle0' });
    await failedRequest;
    await prerender.waitForSelector('[data-blog-featured-image]');
    assert.deepEqual(await prerender.$eval('[data-blog-featured-image]', node => ({ src: node.getAttribute('src'), alt: node.alt, loaded: node.naturalWidth > 0 })), { src: uploadedPath, alt: editedFeaturedAlt, loaded: false }, 'Prerender must preserve image src and alt when a media server is unavailable during the build.');
    const prerenderHtml = await prerender.content();
    assert.ok(prerenderHtml.includes('data-blog-featured-image') && prerenderHtml.includes(uploadedPath) && prerenderHtml.includes(editedFeaturedAlt), 'The saved static HTML must retain the published featured image.');
    assert.equal(await prerender.$$eval('button', nodes => nodes.some(node => node.textContent.trim() === 'Retry image')), false, 'Build-time image failure must not persist a visitor error screen.');
  } finally { await prerender.close(); }
  failedPublicImage = uploadedPath;
  await visitor.bringToFront(); await visitor.setCacheEnabled(false);
  await visitor.reload({ waitUntil: 'networkidle0' });
  await visitor.waitForFunction(() => [...document.querySelectorAll('button')].some(node => node.textContent.trim() === 'Retry image'));
  assert.equal(await visitor.$('[data-blog-featured-image]'), null, 'A failed visitor image load must show the recovery state.');
  failedPublicImage = '';
  const imageRetry = await visitor.evaluateHandle(() => [...document.querySelectorAll('button')].find(node => node.textContent.trim() === 'Retry image'));
  await imageRetry.asElement().click(); await imageRetry.dispose();
  await visitor.waitForFunction(() => document.querySelector('[data-blog-featured-image]')?.naturalWidth > 0);
  assert.equal(await visitor.$eval('[data-blog-featured-image]', node => node.alt), editedFeaturedAlt, 'Retry must restore the visible image and its saved alt text.');
  await visitor.setCacheEnabled(true);
  await fill('Title', 'Updated enterprise AI article');
  await fill('Excerpt', 'The SEO team updated this article description.');
  await fill('Article (Markdown)', `# An updated article\n\nThe published article body can be edited without changing website pages.\n\n##### Detailed update\n\n![${editedInlineAlt}](<${uploadedPath}>)`);
  await fill('SEO title', 'Updated by the SEO team'); await button('Save & publish');
  await page.waitForFunction(() => document.body.textContent.includes('Published changes saved.'));
  await visitor.bringToFront();
  await visitor.reload({ waitUntil: 'networkidle0' });
  await visitor.waitForFunction(() => document.title.includes('Updated by the SEO team'));
  assert.equal(await visitor.$eval('main h1', element => element.textContent), 'Updated enterprise AI article');
  assert.equal(await visitor.$$eval('main article h1', nodes => nodes.length), 1, 'Pasted body H1 headings must not create another page title.');
  assert.deepEqual(await visitor.$$eval('main article .prose :is(h2,h3,h4,h5,h6)', nodes => nodes.map(node => node.tagName)), ['H2', 'H3'], 'Pasted headings must be normalized without skipped levels.');
  assert.equal(await visitor.$eval('[data-blog-featured-image]', node => node.alt), editedFeaturedAlt);
  assert.equal(await visitor.$eval('main article .prose img', node => node.alt), editedInlineAlt, 'Inline image alt text must survive later article edits.');
  assert.ok(await visitor.$eval('article', element => element.textContent.includes('The published article body can be edited without changing website pages.')));
  await visitor.goto(`${origin}/blog`, { waitUntil: 'networkidle0' });
  await visitor.waitForSelector('a[href="/blog/cms-browser-article"]');
  assert.ok(await visitor.$eval('main', element => element.textContent.includes('The SEO team updated this article description.')));
  await visitor.goto(`${origin}/blog/cms-browser-article`, { waitUntil: 'networkidle0' });
  await page.bringToFront();
  await page.goto(`${origin}/admin/settings`, { waitUntil: 'networkidle0' });
  await page.waitForFunction(() => [...document.querySelectorAll('button')].some(button => button.textContent.trim() === 'Refresh blog search pages' && !button.disabled));
  await button('Refresh blog search pages');
  await page.waitForFunction(() => document.body.textContent.includes('Local site files refreshed.'));
  assert.equal(testBuildRuns, 1, 'Refresh action must start exactly one server-side refresh.');
  await page.goto(`${origin}/admin/team`, { waitUntil: 'networkidle0' });
  console.log('CMS browser: creating and verifying the editor role.');
  const editorPassword = randomUUID() + '-temporary-editor';
  await fill('Email', 'cms-browser-editor@example.test'); await fill('Password', editorPassword); await button('Create account');
  await page.waitForFunction(() => document.body.textContent.includes('Team account created.'));
  await button('Log out');
  await page.waitForFunction(() => location.pathname === '/admin/login');
  await fill('Email', 'cms-browser-editor@example.test'); await fill('Password', editorPassword); await button('Sign in');
  await page.waitForFunction(() => location.pathname === '/admin/dashboard');
  await page.waitForSelector('.admin-workflow');
  assert.equal(await page.$('nav[aria-label="Admin"] a[href="/admin/team"]'), null);
  assert.equal(await page.$('nav[aria-label="Admin"] a[href="/admin/settings"]'), null);
  const denied = await page.evaluate(async () => (await fetch('/api/cms/admin/team')).status);
  assert.equal(denied, 403);
  await page.goto(editorUrl, { waitUntil: 'networkidle0' });
  await fill('SEO description', 'An editor can update SEO without administrator privileges.'); await button('Save & publish');
  await page.waitForFunction(() => document.body.textContent.includes('Published changes saved.'));
  await visitor.bringToFront();
  await visitor.reload({ waitUntil: 'networkidle0' });
  await visitor.waitForFunction(() => document.querySelector('meta[name="description"]')?.content === 'An editor can update SEO without administrator privileges.');
  await page.setViewport({ width: 390, height: 844 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'CMS editor must fit a narrow mobile viewport.');
  await page.screenshot({ path: '.cms-test-data/editor-upload-link/mobile-editor.png', fullPage: true });
  await button('Log out');
  await page.waitForFunction(() => location.pathname === '/admin/login');
  assert.equal((await page.evaluate(async () => fetch('/api/cms/admin/stats').then(response => response.status))), 401);
  console.log('CMS browser: verifying the website with the CMS completely unavailable.');
  cmsOffline = true;
  await visitor.bringToFront();
  publicCmsRequests.length = 0;
  for (const [route, expectedHeading] of [
    ['/', null], ['/about', null], ['/ai-engineering-software-development', null], ['/products/interstellar-one', 'INTERSTELLAR ONE'],
    ['/products/spectra-plus', 'SPECTRA PLUS'], ['/products/quantum-apex', 'QUANTUM APEX'],
    ['/products/orbit-core', 'ORBIT CORE'], ['/products/adrs', null], ['/industries/mining', 'AI for Mining'],
  ]) {
    console.log(`CMS offline check: ${route}`);
    await visitor.goto(`${origin}${route}`, { waitUntil: 'networkidle0' });
    await visitor.waitForSelector('main h1');
    assert.equal(await visitor.$('[data-cms-error], [data-not-found]'), null, `${route} must work without the CMS.`);
    const heading = await visitor.$eval('main h1', node => node.textContent.trim());
    assert.ok(heading && heading !== 'Content temporarily unavailable', `${route} must show authored content.`);
    if (expectedHeading) assert.equal(heading, expectedHeading);
    assert.ok(await visitor.title(), `${route} must retain its SEO title without the CMS.`);
    assert.ok(await visitor.$eval('meta[name="description"]', node => node.content.trim()), `${route} must retain its SEO description without the CMS.`);
    assert.equal(new URL(await visitor.$eval('link[rel="canonical"]', node => node.href)).pathname, route, `${route} must retain its canonical URL.`);
    if (route === '/') {
      assert.equal(await visitor.$$eval('#our-products .product-ecosystem-card', nodes => nodes.length), 6);
      assert.equal(await visitor.$eval('#our-products .product-ecosystem-card:last-child .product-ecosystem-name', node => node.textContent.trim()), 'SEISMIC AI');
      await visitor.click('nav[aria-label="Main navigation"] button[aria-label="Products menu"]');
      for (const slug of ['interstellar-one', 'spectra-plus', 'quantum-apex', 'orbit-core', 'adrs']) assert.ok(await visitor.$(`nav[aria-label="Main navigation"] a[href="/products/${slug}"]`), `${slug} must stay in navigation during a CMS outage.`);
      assert.equal(await visitor.$('nav[aria-label="Main navigation"] a[href="/products"]'), null);
      const finalProduct = await visitor.$eval('nav[aria-label="Main navigation"] button[aria-label="Products menu"]', button => {
        const link = [...button.parentElement.querySelectorAll('a')].at(-1);
        return { name: link.textContent.trim(), href: link.getAttribute('href') };
      });
      assert.deepEqual(finalProduct, { name: 'SEISMIC AI', href: 'https://seismicai.ca' }, 'SEISMIC AI must remain the final product during a CMS outage.');
    }
  }
  assert.deepEqual(publicCmsRequests, [], 'Non-blog website routes must not depend on any CMS API request.');
  await visitor.goto(`${origin}/blog/cms-browser-article`, { waitUntil: 'networkidle0' });
  await visitor.waitForSelector('[data-cms-error]');
  assert.equal(await visitor.$('[data-not-found]'), null, 'A blog API outage must not be presented as a missing page.');
  assert.ok(await visitor.$$eval('button', nodes => nodes.some(node => /retry|try again/i.test(node.textContent))), 'Blog article outage must offer retry.');
  cmsOffline = false;
  const retryArticle = await visitor.evaluateHandle(() => [...document.querySelectorAll('button')].find(node => /retry|try again/i.test(node.textContent)));
  await retryArticle.asElement().click(); await retryArticle.dispose();
  await visitor.waitForSelector('main article');
  assert.equal(await visitor.$eval('main h1', node => node.textContent), 'Updated enterprise AI article');
  cmsOffline = true;
  await visitor.goto(`${origin}/blog`, { waitUntil: 'networkidle0' });
  await visitor.waitForSelector('[role="alert"]');
  assert.ok(await visitor.$eval('main h1', node => /Insights/.test(node.textContent)), 'The blog index must keep its page heading during an outage.');
  assert.ok(await visitor.$$eval('button', nodes => nodes.some(node => /retry|try again/i.test(node.textContent))), 'Blog outage must offer retry.');
  cmsOffline = false;
  const retry = await visitor.evaluateHandle(() => [...document.querySelectorAll('button')].find(node => /retry|try again/i.test(node.textContent)));
  await retry.asElement().click(); await retry.dispose();
  await visitor.waitForSelector('a[href="/blog/cms-browser-article"]');
  assert.ok(publicCmsRequests.every(target => !/\/entries\/(page|product|industry|solution)\//.test(target) && !/[?&]kind=(page|product|industry|solution)/.test(target)), 'Only blog records may be requested publicly.');
  assert.deepEqual(errors, [], 'CMS workflow must have no uncaught browser errors.');
  console.log('Blog CMS browser workflow passed: real local MongoDB, featured-image upload/validation/alt persistence and public figure, heading hierarchy and editing, inline library image insertion/alt edits, safe selected-text links/preview/public rendering, draft isolation, publication and SEO edits, editor permissions, refresh, mobile, logout, main pages/products with CMS offline, and blog retry recovery. Atlas was not used.');
} catch (error) {
  if (visitor && !visitor.isClosed()) console.error('Public page diagnostic:', await visitor.evaluate(() => ({ url: location.href, metadata: [...document.head.querySelectorAll('title,meta,link[rel="canonical"],script[type="application/ld+json"]')].map(element => element.outerHTML), heading: document.querySelector('h1')?.textContent })).catch(() => 'Page closed'));
  console.error('Stored blog diagnostic:', await db.collection('cms_entries').find({}, { projection: { _id: 0, title: 1, status: 1, seo_title: 1, seo_description: 1 } }).toArray());
  throw error;
} finally {
  if (browser) await browser.close();
  if (vite) await vite.close();
  await new Promise(resolve => api.close(resolve));
  if (!db.databaseName.startsWith('turbo_ai_cms_browser_test_')) throw new Error('Refusing to delete a non-test database.');
  await db.dropDatabase(); await client.close();
  if (!path.resolve(uploadDir).startsWith(path.resolve(os.tmpdir()) + path.sep) || !path.basename(uploadDir).startsWith('turbo-cms-browser-')) throw new Error('Unexpected temporary upload directory.');
  await rm(uploadDir, { recursive: true, force: true });
}
