// The estate-wide stall sweep, wired to CSC's own shipment fields.

import test from 'node:test';
import assert from 'node:assert/strict';
import { runShippingSweep, OPEN_STATES } from '../netlify/functions/_shared/shipping-sweep.mjs';
import { CSC_OPEN_ORDERS, cscStampPath } from '../netlify/functions/shipping-sweep.mjs';
import { stallAlertEmail } from '../netlify/functions/_shared/shipping-emails.mjs';

const quiet = { log() {}, warn() {}, error() {} };

// What CSC_OPEN_ORDERS returns for an order labelled 2 Dec and never scanned.
const open = (over = {}) => ({
  _id: 'order.cs_live_x', _type: 'order', orderNumber: 'CSC-3001', customerName: 'Grace', customerEmail: 'grace@example.com',
  state: 'label_created', labelCreatedAt: '2026-12-02T20:27:24Z', dispatchedAt: null,
  parcels: [{ parcelRef: '1', carrier: 'royal_mailv2', trackingNumber: 'RM1', status: 'pre_transit' }],
  events: [{ at: '2026-12-02T20:27:24Z', parcelRef: '1', status: 'Ready to send', statusCode: 1000 }],
  ...over,
});

test('CSC query reads order.shipment and takes the shared open states', () => {
  assert.match(CSC_OPEN_ORDERS, /shipment\.status in \$openStates/);
  assert.match(CSC_OPEN_ORDERS, /"parcels": shipment\.parcels\[\]/);
  assert.doesNotMatch(CSC_OPEN_ORDERS, /shipmentResult/);
});

test('a CSC label never scanned alerts once past 48h and is stamped under shipment', async () => {
  const alerts = [];
  const stamps = [];
  const r = await runShippingSweep({
    sanity: { fetch: async (q, p) => { assert.equal(q, CSC_OPEN_ORDERS); assert.deepEqual(p.openStates, OPEN_STATES); return [open()]; } },
    query: CSC_OPEN_ORDERS,
    sendTeamAlert: async (a) => alerts.push(a), stamp: async (...a) => stamps.push(a),
    now: new Date('2026-12-04T21:00:00Z'), log: quiet,
  });
  assert.equal(r.tally.alerted, 1);
  assert.equal(alerts[0].subject, 'CSC-3001: parcel 1 has not moved');
  assert.deepEqual(stamps, [['order.cs_live_x', '1', '2026-12-04T21:00:00.000Z']]);
  assert.equal(cscStampPath('1'), 'shipment.parcels[parcelRef=="1"].stallAlertedAt');
});

test('stall email: team address, escaped lines, Studio link', () => {
  const m = stallAlertEmail({ _id: 'order.cs_live_x', test: false }, { subject: 'CSC-3001: parcel 1 has not moved', lines: ['no scan <b>'] });
  assert.equal(m.to.length, 1);
  assert.match(m.subject, /⚠ CSC-3001: parcel 1 has not moved/);
  assert.match(m.html, /&lt;b&gt;/);
  assert.match(m.html, /type=order/);
});
