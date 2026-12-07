import { MongoClient } from 'mongodb';
import { normalizeMongoConfig, safeMongoError } from './mongo-config.mjs';

export async function connectDatabase(uri = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017', name = process.env.MONGODB_DB || 'turbo_ai_cms') {
  let client;
  try {
    const config = normalizeMongoConfig(uri, name);
    name = config.name;
    client = new MongoClient(config.uri, { serverSelectionTimeoutMS: 5000, maxPoolSize: 10, minPoolSize: 0, maxIdleTimeMS: 60000 });
    await client.connect();
  }
  catch (error) {
    await client?.close().catch(() => {});
    throw safeMongoError(error, 'MongoDB connection failed');
  }
  const db = client.db(name);
  try { await Promise.all([
    db.collection('cms_entries').createIndex({ kind: 1, slug: 1 }, { unique: true }),
    db.collection('cms_entries').createIndex({ id: 1 }, { unique: true }),
    db.collection('cms_users').createIndex({ email: 1 }, { unique: true }),
    db.collection('cms_sessions').createIndex({ tokenHash: 1 }, { unique: true }),
    db.collection('cms_sessions').createIndex({ expires: 1 }, { expireAfterSeconds: 0 }),
    db.collection('cms_settings').createIndex({ key: 1 }, { unique: true }),
    db.collection('cms_media').createIndex({ path: 1 }),
    db.collection('cms_rate_limits').createIndex({ resetTime: 1 }, { expireAfterSeconds: 0 }),
  ]); }
  catch (error) { await client.close().catch(() => {}); throw safeMongoError(error, 'MongoDB schema initialization failed'); }
  return { client, db };
}
