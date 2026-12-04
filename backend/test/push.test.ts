import { describe, expect, it } from 'vitest';
import { fcmMessage } from '../src/lib/push.js';

describe('push payloads', () => {
  it('are data-only, with the text in the data, so the app builds the notification', () => {
    const m = fcmMessage('tok', { title: 'New order', body: 'SC-1 is waiting', data: { type: 'order', orderId: 'o1' }, ttlSeconds: 600 });
    expect(m).toEqual({ token: 'tok', data: { type: 'order', orderId: 'o1', title: 'New order', body: 'SC-1 is waiting' }, android: { priority: 'high', ttl: '600s' } });
    expect(fcmMessage('tok', { title: '', body: '', data: { type: 'job_gone', orderId: 'o1' }, silent: true }).data).toEqual({ type: 'job_gone', orderId: 'o1' });
  });
});
