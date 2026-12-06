import { ApiError } from '../api/errors';
import type { en } from '../i18n/locales/en';

export type MessageErrorKey = keyof typeof en.messages.errors;

/** What to tell the user when asking, accepting or declining failed. */
export function describeRequestFailure(error: unknown): MessageErrorKey {
  if (!(error instanceof ApiError)) return 'unexpected';
  switch (error.code) {
    case 'not_found':
      return 'notPossible';
    case 'invalid_state':
      return 'changed';
    case 'request_limit_reached':
      return 'limit';
    case 'rate_limited':
      return 'rateLimited';
    case 'network_error':
      return 'network';
    default:
      return 'unexpected';
  }
}
