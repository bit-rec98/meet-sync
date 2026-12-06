import type { ConnectionOptions } from 'mysql2/promise';
import type { DatabaseConfig } from '../config/env.js';

/**
 * Connection settings shared by the API, the migration command and the tests, so TLS cannot be
 * on for one and quietly off for another. With `ssl`, the server's certificate must be valid for
 * the host and signed by a CA Node trusts; there is no option to skip that check.
 */
export function connectionOptions(config: DatabaseConfig): ConnectionOptions {
  return {
    host: config.host,
    port: config.port,
    database: config.database,
    user: config.user,
    password: config.password,
    charset: 'utf8mb4',
    timezone: 'Z', // all DATETIME values are UTC
    ...(config.ssl ? { ssl: { minVersion: 'TLSv1.2', rejectUnauthorized: true } } : {}),
  };
}
