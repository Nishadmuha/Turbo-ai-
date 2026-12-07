const failures = {
  MONGO_URI_MISSING: 'MONGODB_URI is empty. Add the database URL to the hosting environment.',
  MONGO_URI_FORMAT: 'MONGODB_URI must contain only a mongodb:// or mongodb+srv:// URL. Do not include the variable name or an entire .env file.',
  MONGO_DATABASE_NAME: 'MONGODB_DB must contain only letters, numbers, underscores, or hyphens.',
  MONGO_AUTHENTICATION: 'Database authentication failed. Check the database username, password, and authSource in the hosting connection string.',
  MONGO_PERMISSIONS: 'The database user is not authorized for this operation. Check its permissions for the configured database.',
  MONGO_DNS: 'The database hostname could not be resolved. Check the Atlas connection hostname, cluster status, and hosting DNS access.',
  MONGO_TLS: 'The database TLS connection failed. Check certificate trust and network interception; keep TLS verification enabled.',
  MONGO_NETWORK: 'A database server could not be reached or selected. Check Atlas Network Access for the hosting build and runtime environments, cluster availability, and outbound connectivity.',
  MONGO_UNAVAILABLE: 'The database operation failed. Check the hosting connection settings, database permissions, and Atlas network access.',
};

class MongoConfigError extends Error {
  constructor(code) { super(failures[code]); this.code = code; }
}

// Dashboard values are sometimes copied directly from quoted .env assignments.
// Remove one surrounding quote pair only; never modify the credentials inside.
function envValue(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  return trimmed.length >= 2 && ['"', "'"].includes(trimmed[0]) && trimmed.at(-1) === trimmed[0]
    ? trimmed.slice(1, -1).trim() : trimmed;
}

export function normalizeMongoConfig(uri, name = 'turbo_ai_cms') {
  uri = envValue(uri);
  name = envValue(name);
  if (!uri) throw new MongoConfigError('MONGO_URI_MISSING');
  if (!/^mongodb(?:\+srv)?:\/\/\S+$/.test(uri) || ['"', "'"].includes(uri.at(-1))) throw new MongoConfigError('MONGO_URI_FORMAT');
  if (!/^[a-zA-Z0-9_-]+$/.test(name)) throw new MongoConfigError('MONGO_DATABASE_NAME');
  return { uri, name };
}

// Driver errors can wrap useful codes several layers down in a topology's
// server descriptions. Inspect bounded metadata only, never raw error messages.
export function mongoFailure(error) {
  const queue = [error];
  const visited = new Set();
  const found = new Set();
  while (queue.length && visited.size < 32) {
    const current = queue.shift();
    if (!current || typeof current !== 'object' || visited.has(current)) continue;
    visited.add(current);
    const { name, code, codeName } = current;
    if (current instanceof MongoConfigError) found.add(code);
    if (code === 18 || codeName === 'AuthenticationFailed' || name === 'MongoAuthenticationError') found.add('MONGO_AUTHENTICATION');
    if (code === 13 || codeName === 'Unauthorized') found.add('MONGO_PERMISSIONS');
    if (['MongoParseError', 'MongoInvalidArgumentError'].includes(name)) found.add('MONGO_URI_FORMAT');
    if (['ENOTFOUND', 'ENODATA', 'EAI_AGAIN', 'ESERVFAIL'].includes(code)) found.add('MONGO_DNS');
    if (['CERT_HAS_EXPIRED', 'ERR_TLS_CERT_ALTNAME_INVALID', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'SELF_SIGNED_CERT_IN_CHAIN', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'ERR_SSL_TLSV1_ALERT_INTERNAL_ERROR', 'ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION', 'ERR_SSL_CERTIFICATE_VERIFY_FAILED', 'ERR_SSL_WRONG_VERSION_NUMBER'].includes(code)) found.add('MONGO_TLS');
    if (['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ETIMEOUT', 'ENETUNREACH', 'EHOSTUNREACH'].includes(code) || ['MongoNetworkError', 'MongoNetworkTimeoutError', 'MongoServerSelectionError', 'MongoOperationTimeoutError'].includes(name)) found.add('MONGO_NETWORK');
    for (const child of [current.cause, current.reason, current.error, current.errorResponse]) {
      if (child && queue.length < 32) queue.push(child);
    }
    if (current.servers instanceof Map) {
      for (const server of current.servers.values()) {
        if (queue.length >= 32) break;
        queue.push(server);
      }
    }
  }
  const code = ['MONGO_URI_MISSING', 'MONGO_DATABASE_NAME', 'MONGO_AUTHENTICATION', 'MONGO_PERMISSIONS', 'MONGO_URI_FORMAT', 'MONGO_DNS', 'MONGO_TLS', 'MONGO_NETWORK'].find(item => found.has(item)) || 'MONGO_UNAVAILABLE';
  return { code, message: failures[code] };
}

export function safeMongoError(error, context) {
  const failure = mongoFailure(error);
  return Object.assign(new Error(`${context}: [${failure.code}] ${failure.message} Connection details have been omitted.`), { code: failure.code });
}
