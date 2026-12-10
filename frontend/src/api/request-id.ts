// A new random ID (UUID v4) for request_id / submission_id. See attempt.ts for keeping one
// per user action.

import { randomUUID } from 'expo-crypto';

export function newRequestId(): string {
  return randomUUID();
}
