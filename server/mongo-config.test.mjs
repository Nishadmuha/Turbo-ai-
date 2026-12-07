import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { MongoClient } from 'mongodb';
import { normalizeMongoConfig, mongoFailure, safeMongoError } from './mongo-config.mjs';
import { connectDatabase } from './db.mjs';
import { loadMongoBlogSnapshot } from '../scripts/cms-build-snapshot.mjs';

const uri = 'mongodb+srv://user:encoded%40password@example.invalid/';

test('dashboard config tolerates surrounding whitespace and a single quote pair without changing credentials', () => {
  for (const value of [uri, `  ${uri}\n`, `"${uri}"`, `'${uri}'`]) {
    assert.deepEqual(normalizeMongoConfig(value, ' "turbo_ai_cms" '), { uri, name: 'turbo_ai_cms' });
  }
  assert.deepEqual(normalizeMongoConfig('mongodb://127.0.0.1:27017'), { uri: 'mongodb://127.0.0.1:27017', name: 'turbo_ai_cms' });
});

test('invalid dashboard assignments and database names produce useful errors without echoing values', async () => {
  for (const value of [`MONGODB_URI="${uri}"`, `"${uri}`, `${uri}"`, `https://private-user:private-password@private.invalid`, `""${uri}""`]) {
    assert.throws(() => normalizeMongoConfig(value), error => error.code === 'MONGO_URI_FORMAT' && !error.message.includes('private') && !error.message.includes('password'));
    await assert.rejects(loadMongoBlogSnapshot({ MONGODB_URI: value }), error => error.code === 'MONGO_URI_FORMAT' && !error.message.includes('encoded%40password') && !error.message.includes('private.invalid'));
  }
  assert.throws(() => normalizeMongoConfig(' "" '), error => error.code === 'MONGO_URI_MISSING');
  await assert.rejects(connectDatabase(uri, 'private/invalid-name'), error => error.code === 'MONGO_DATABASE_NAME' && !error.message.includes('private/invalid-name'));
});

test('diagnostics identify driver failure categories without logging raw error content', () => {
  const cases = [
    [{ code: 18 }, 'MONGO_AUTHENTICATION'],
    [{ codeName: 'AuthenticationFailed' }, 'MONGO_AUTHENTICATION'],
    [{ code: 13 }, 'MONGO_PERMISSIONS'],
    [{ name: 'MongoParseError' }, 'MONGO_URI_FORMAT'],
    [{ code: 'ENOTFOUND' }, 'MONGO_DNS'],
    [{ code: 'ESERVFAIL' }, 'MONGO_DNS'],
    [{ code: 'ERR_TLS_CERT_ALTNAME_INVALID' }, 'MONGO_TLS'],
    [{ code: 'CERT_HAS_EXPIRED' }, 'MONGO_TLS'],
    [{ code: 'ETIMEDOUT' }, 'MONGO_NETWORK'],
    [{ name: 'MongoServerSelectionError' }, 'MONGO_NETWORK'],
    [{ name: 'UnexpectedFailure', code: 'private-error-code' }, 'MONGO_UNAVAILABLE'],
  ];
  for (const [details, code] of cases) {
    const original = Object.assign(new Error(`Cannot connect using ${uri}`), details);
    const result = safeMongoError(original, 'CMS database check failed');
    assert.equal(result.code, code);
    assert.ok(result.message.includes(`[${code}]`));
    assert.ok(!result.message.includes('encoded%40password'));
    assert.ok(!result.message.includes('example.invalid'));
    assert.ok(!result.message.includes('private-error-code'));
    assert.equal(result.cause, undefined);
  }
});

test('nested topology diagnostics prefer a specific error over a timeout wrapper and terminate on cycles', () => {
  const dns = { code: 'ENOTFOUND', message: uri };
  const root = { name: 'MongoServerSelectionError', reason: { servers: new Map([['private-host', { error: dns }]]) } };
  dns.cause = root;
  assert.equal(mongoFailure(root).code, 'MONGO_DNS');
  root.reason.servers.set('another-private-host', { error: { code: 18 } });
  assert.equal(mongoFailure(root).code, 'MONGO_AUTHENTICATION');
  assert.ok(!JSON.stringify(mongoFailure(root)).includes('private-host'));
  const chain = {};
  let current = chain;
  for (let index = 0; index < 10000; index += 1) current = current.cause = {};
  assert.equal(mongoFailure(chain).code, 'MONGO_UNAVAILABLE');
});

test('quoted hosting settings connect at runtime and build only published blog content', async () => {
  // This fixture never reads MONGODB_URI or writes to the configured Atlas database.
  const localUri = 'mongodb://127.0.0.1:27017';
  const name = `turbo_mongo_config_test_${randomUUID().replaceAll('-', '')}`;
  const fixture = new MongoClient(localUri, { serverSelectionTimeoutMS: 3000 });
  let runtime;
  try {
    await fixture.connect();
    await fixture.db(name).collection('cms_entries').insertMany([
      { id: 'public', kind: 'blog', status: 'published', slug: 'public-article', body: 'Published body' },
      { id: 'draft', kind: 'blog', status: 'draft', slug: 'private-draft', body: 'Private body' },
    ]);
    runtime = await connectDatabase(` "${localUri}" `, ` '${name}' `);
    assert.equal(runtime.db.databaseName, name);
    const snapshot = await loadMongoBlogSnapshot({ MONGODB_URI: `"${localUri}"`, MONGODB_DB: `'${name}'` });
    assert.deepEqual(snapshot.map(entry => entry.id), ['public']);
    assert.equal(snapshot[0].body, 'Published body');
  } finally {
    await runtime?.client.close();
    assert.ok(name.startsWith('turbo_mongo_config_test_'));
    await fixture.db(name).dropDatabase();
    await fixture.close();
  }
});
