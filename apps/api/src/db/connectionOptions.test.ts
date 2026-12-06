import { describe, expect, it } from 'vitest';
import type { DatabaseConfig } from '../config/env.js';
import { connectionOptions } from './connectionOptions.js';

const base: DatabaseConfig = {
  host: 'db.example',
  port: 4000,
  database: 'meet_sync',
  user: 'app',
  password: 'secret',
  ssl: false,
};

describe('connectionOptions', () => {
  it('connects without TLS when ssl is off (local development)', () => {
    const options = connectionOptions(base);
    expect(options).toMatchObject({
      host: 'db.example',
      port: 4000,
      database: 'meet_sync',
      user: 'app',
      password: 'secret',
      charset: 'utf8mb4',
      timezone: 'Z',
    });
    expect(options.ssl).toBeUndefined();
  });

  it('requires TLS 1.2 or later and a valid certificate when ssl is on', () => {
    expect(connectionOptions({ ...base, ssl: true }).ssl).toEqual({
      minVersion: 'TLSv1.2',
      rejectUnauthorized: true,
    });
  });
});
