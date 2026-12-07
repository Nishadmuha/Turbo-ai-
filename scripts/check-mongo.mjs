import { MongoClient } from 'mongodb';
import { normalizeMongoConfig, safeMongoError } from '../server/mongo-config.mjs';

// Read-only: verify the exact connection and collection read needed by prerender.
// Never log the URI, user, host, document contents, or raw driver error.
let client;
try {
  const { uri, name } = normalizeMongoConfig(process.env.MONGODB_URI, process.env.MONGODB_DB || 'turbo_ai_cms');
  client = new MongoClient(uri, { serverSelectionTimeoutMS: 10000, maxPoolSize: 1 });
  await client.connect();
  await client.db(name).collection('cms_entries').findOne({ kind: 'blog' }, { projection: { _id: 1 } });
  console.log('MongoDB connection and blog-read permissions verified. No data was changed.');
} catch (error) {
  console.error(safeMongoError(error, 'MongoDB check failed').message);
  process.exitCode = 1;
} finally {
  await client?.close().catch(() => {});
}
