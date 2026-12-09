/* global URL, fetch, console */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import { once } from 'node:events';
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
    const page = await browser.newPage();
    const outbound = [];
    await page.setRequestInterception(true);
    page.on('request', request => {
      if (request.url().startsWith(origin)) return request.continue();
      outbound.push(request.url());
      return request.respond({ status: 200, contentType: 'text/plain', headers: { 'Access-Control-Allow-Origin': '*' }, body: 'intercepted' });
    });
    await page.goto(origin);
    const results = await page.evaluate(async urls => Promise.all(urls.map(async url => {
      try { return { url, ok: (await fetch(url)).ok }; }
      catch { return { url, ok: false }; }
    })), [...allowed, `${origin}/api/cms/health`, ...forbidden]);
    for (const result of results) assert.equal(result.ok, !forbidden.includes(result.url), `${name}: ${result.url}`);
    for (const url of allowed) assert.ok(outbound.includes(url), `${name}: collection request allowed`);
    for (const url of forbidden) assert.ok(!outbound.includes(url), `${name}: unrelated destination blocked before request`);
    await page.close();
    console.log(`${name}: Google collection and CMS connections allowed; unrelated destinations blocked.`);
  }
} finally {
  await browser?.close();
  server.close();
  await once(server, 'close');
}
