/* global URL, fetch, console */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import { once } from 'node:events';
import process from 'node:process';
import puppeteer from 'puppeteer';

// Exercise each hosting policy in Chromium. Intercept every external request;
// these checks send no analytics events or other requests to Google.
const config = JSON.parse(await readFile(new URL('../vercel.json', import.meta.url), 'utf8'));
const policies = [
  ['Vercel', config.headers.find(item => item.source === '/(.*)').headers.find(item => item.key === 'Content-Security-Policy').value],
  ['Netlify headers', (await readFile(new URL('../public/_headers', import.meta.url), 'utf8')).match(/Content-Security-Policy:\s*([^\r\n]+)/)[1]],
  ['Netlify config', (await readFile(new URL('../netlify.toml', import.meta.url), 'utf8')).match(/Content-Security-Policy\s*=\s*"([^"]+)"/)[1]],
];
const allowed = [
  'https://www.google-analytics.com/g/collect',
  'https://region1.google-analytics.com/g/collect',
  'https://www.google.com/g/collect',
  'https://www.googletagmanager.com/test-csp',
];
const forbidden = ['https://unrelated.example.test/collect', 'https://www.google.com.example.test/collect'];
const liveOrigin = process.argv[2] ? new URL(process.argv[2]) : null;
if (liveOrigin) {
  assert.equal(liveOrigin.protocol, 'https:', 'The live check requires HTTPS.');
  assert.equal(liveOrigin.username + liveOrigin.password + liveOrigin.search + liveOrigin.hash, '', 'Use a public origin without credentials, query, or fragment.');
  assert.equal(liveOrigin.pathname, '/', 'Use the deployment origin without a path.');
}

async function checkPage(browser, name, url) {
  const page = await browser.newPage();
  const firstParty = new URL(url).origin;
  const outbound = [];
  await page.setRequestInterception(true);
  page.on('request', request => {
    if (new URL(request.url()).origin === firstParty) return request.continue();
    outbound.push(request.url());
    // Do not load tracking code or transmit even synthetic collection events.
    return request.respond({ status: 200, contentType: 'text/plain', headers: { 'Access-Control-Allow-Origin': '*' }, body: '' });
  });
  try {
    const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
    assert.equal(response.status(), 200, `${name}: page is accessible`);
    assert.ok(response.headers()['content-security-policy'], `${name}: enforced CSP is present`);
    const results = await page.evaluate(async urls => Promise.all(urls.map(async url => {
      try { return { url, ok: (await fetch(url, { method: url.includes('/g/collect') ? 'POST' : 'GET' })).ok }; }
      catch { return { url, ok: false }; }
    })), [...allowed, `${firstParty}/api/cms/health`, ...forbidden]);
    for (const result of results) assert.equal(result.ok, !forbidden.includes(result.url), `${name}: ${result.url}`);
    for (const target of allowed) assert.ok(outbound.includes(target), `${name}: collection request allowed`);
    for (const target of forbidden) assert.ok(!outbound.includes(target), `${name}: unrelated destination blocked before request`);
    console.log(`${name}: Google collection and CMS connections allowed; unrelated destinations blocked.`);
  } finally { await page.close(); }
}
let policy;
const server = http.createServer((req, res) => {
  res.setHeader('Content-Security-Policy', policy);
  if (req.url === '/api/cms/health') {
    res.setHeader('Content-Type', 'application/json');
    res.end('{"ok":true}');
  } else {
    res.setHeader('Content-Type', 'text/html');
    res.end('<!doctype html><html lang="en"><title>CSP check</title><body>CSP check</body></html>');
  }
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = `http://127.0.0.1:${server.address().port}`;
let browser;
try {
  browser = await puppeteer.launch({ headless: true });
  for (const [name, value] of policies) {
    policy = value;
    for (const directive of ["default-src 'self'", "frame-ancestors 'none'", "base-uri 'self'", 'upgrade-insecure-requests']) {
      assert.ok(policy.split(';').map(part => part.trim()).includes(directive), `${name}: ${directive} retained`);
    }
    const connections = policy.split(';').find(part => part.trim().startsWith('connect-src ')).trim().split(/\s+/).slice(1);
    for (const target of ['https://www.google-analytics.com', 'https://www.google.com', 'https://*.google-analytics.com']) {
      assert.ok(connections.includes(target), `${name}: explicit collection hosts and regional Analytics hosts retained`);
    }
    await checkPage(browser, name, origin);
  }
  if (liveOrigin) {
    // Test the actual documents so all response headers and any meta-CSP apply.
    // A fresh browser profile avoids a stale page or service-worker cache.
    for (const path of ['/', '/admin/login']) {
      await checkPage(browser, `Live ${path}`, new URL(path, liveOrigin).href);
    }
  }
} finally {
  await browser?.close();
  server.close();
  await once(server, 'close');
}
