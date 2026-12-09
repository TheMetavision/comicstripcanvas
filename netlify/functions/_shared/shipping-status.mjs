/**
 * Sendcloud parcel-status classifier (name first, id only as a fallback).
 *
 * Used by tracking-status.mjs, which maps these categories onto the kinds the
 * shipping code stores, for shipping-event-background (via shipping-events.mjs)
 * and by shipping-sweep (the stall check). The webhook arrives at
 * POST /api/shipping-event, forwarded by the metavision-shipping service.
 *
 * WHY THIS EXISTS
 * ---------------
 * On 8 Dec 2026 two Pixel8 parcels raised "parcel 1 has a delivery problem".
 * The function's own logs show what it decided:
 *
 *   shipping-event: P8-oL9LIiLT parcel 1 1000  pre_transit
 *   shipping-event: P8-oL9LIiLT parcel 1 91    in_transit first scan
 *   shipping-event: P8-oL9LIiLT parcel 1 3     in_transit
 *   shipping-event: P8-oL9LIiLT parcel 1 62990 exception   <-- wrong
 *
 * Status 62990 renders as "At sorting centre", which is a documented normal
 * transit milestone in Sendcloud's own status list. The old id table
 * (tracking-status.mjs) listed it explicitly as `[62990, 'exception'] //
 * Refused by recipient` -- a guessed id, not a fall-through. 62991, 62992 and
 * 62996 in the same table were guesses too. Both false alarms also had an
 * empty "Carrier says" field: an exception was declared with no exception to
 * describe.
 *
 * WHY IT CLASSIFIES ON NAME, NOT ID
 * ---------------------------------
 * Sendcloud does not publish its status ID table. Their API docs document only
 * four IDs by example (3, 4, 5, 6); the full list is only available from the
 * live endpoint, and five-digit carrier-mapped codes like 62990 are not
 * documented at all. What IS documented is the complete set of 35 status NAMES,
 * and Sendcloud sends the name in the webhook alongside the ID.
 *
 * So this classifies on the name and uses the ID only as a fallback. That
 * removes the whole class of bug: a new carrier code arriving tomorrow still
 * carries a known name and classifies correctly, instead of falling into a
 * default branch.
 *
 * CAVEAT, PLEASE SANITY-CHECK
 * ---------------------------
 * Sendcloud's docs list the 35 names but explicitly do NOT say which are
 * problems. The grouping below is my reading of their descriptions, not a
 * documented classification. The ones worth your eye are DELAYED and AT_CUSTOMS
 * (I have deliberately made neither alert) and the PROBLEM set.
 *
 * Logic as supplied (validated against the order schema and real order data);
 * only these header comments were changed when it was installed.
 */

export const Category = {
  PRE_TRANSIT: 'pre_transit',
  IN_TRANSIT: 'in_transit',
  OUT_FOR_DELIVERY: 'out_for_delivery',
  AT_CUSTOMS: 'at_customs',
  AWAITING_COLLECTION: 'awaiting_collection',
  DELIVERED: 'delivered',
  DELAYED: 'delayed',
  RETURNING: 'returning',
  CANCELLED: 'cancelled',
  INFO: 'info',
  PROBLEM: 'problem',
  UNKNOWN: 'unknown',
};

/** Flip to true if you decide you do want to hear about carrier delays. */
export const ALERT_ON_DELAY = false;

/**
 * The 35 documented Sendcloud status names -> category.
 * Names are taken verbatim from Sendcloud's status list; the categories are my
 * reading. Note Sendcloud itself is inconsistent about centre/center, so the
 * normaliser below folds both spellings.
 */
const NAME_MAP = new Map(Object.entries({
  // --- before it moves ---
  'no label': Category.PRE_TRANSIT,
  'ready to send': Category.PRE_TRANSIT,
  'being announced': Category.PRE_TRANSIT,
  'announced': Category.PRE_TRANSIT,

  // --- moving normally ---
  'shipment picked up by driver': Category.IN_TRANSIT,
  'en route to sorting centre': Category.IN_TRANSIT,   // documented id 3
  'at sorting centre': Category.IN_TRANSIT,            // what 62990 renders as
  'being sorted': Category.IN_TRANSIT,
  'sorted': Category.IN_TRANSIT,                       // documented id 5
  'parcel en route': Category.IN_TRANSIT,
  'driver en route': Category.OUT_FOR_DELIVERY,

  // --- normal for international, but can stall; watched, not alerted ---
  'at customs': Category.AT_CUSTOMS,

  // --- waiting on the customer ---
  'awaiting customer pickup': Category.AWAITING_COLLECTION,

  // --- done ---
  'delivered': Category.DELIVERED,
  'shipment collected by customer': Category.DELIVERED,

  // --- late but not broken (see ALERT_ON_DELAY) ---
  'delivery delayed': Category.DELAYED,                // documented id 4

  // --- coming back ---
  'returned to sender': Category.RETURNING,

  // --- cancelled ---
  'cancelled': Category.CANCELLED,
  'cancelled upstream': Category.CANCELLED,
  'cancellation request': Category.INFO,
  'submitting cancellation request': Category.INFO,

  // --- informational, no action ---
  'delivery address changed': Category.INFO,
  'delivery date changed': Category.INFO,
  'delivery method changed': Category.INFO,
  'not sorted': Category.INFO,                         // documented id 6

  // --- genuine problems: these alert on the name alone ---
  'address invalid': Category.PROBLEM,
  'announced: not collected': Category.PROBLEM,        // the "never handed over" case
  'announcement failed': Category.PROBLEM,
  'delivery attempt failed': Category.PROBLEM,
  'error collecting': Category.PROBLEM,
  'exception': Category.PROBLEM,
  'refused by recipient': Category.PROBLEM,
  'unable to deliver': Category.PROBLEM,
  'return payment failed': Category.PROBLEM,
  'waiting for the return payment': Category.PROBLEM,
}));

/**
 * Fallback for events that arrive with no usable status name.
 * Only IDs confirmed from production logs or Sendcloud's documented examples.
 * Anything not here classifies as UNKNOWN, which is quiet.
 *
 * To fill this out properly against your own account:
 *   curl -u "$SENDCLOUD_PUBLIC_KEY:$SENDCLOUD_SECRET_KEY" \
 *     https://panel.sendcloud.sc/api/v2/parcels/statuses
 */
const ID_MAP = new Map([
  [1001, Category.PRE_TRANSIT],   // confirmed: order data, "Being announced"
  [1000, Category.PRE_TRANSIT],   // confirmed: logs + order data, "Ready to send"
  [91, Category.IN_TRANSIT],      // confirmed: logs + order data, "Parcel en route"
  [3, Category.IN_TRANSIT],       // confirmed: logs + docs "En route to sorting center"
  [62990, Category.IN_TRANSIT],   // confirmed: logs + renders as "At sorting centre"
  [4, Category.DELAYED],          // docs example "Delivery delayed"
  [5, Category.IN_TRANSIT],       // docs example "Sorted"
  [6, Category.INFO],             // docs example "Not sorted"
]);

/** A parcel announced but never scanned by the carrier. */
export const STALLED_PRE_TRANSIT_HOURS = 48;
/** A parcel that has gone quiet mid-network. */
export const STALLED_IN_TRANSIT_HOURS = 96;
/** Customs holds legitimately take longer. */
export const STALLED_AT_CUSTOMS_HOURS = 240;

const ALERTING = new Set([Category.PROBLEM, Category.RETURNING, Category.CANCELLED]);
const TERMINAL = new Set([Category.DELIVERED, Category.CANCELLED]);

const nonEmpty = (v) =>
  typeof v === 'string' && !['', '-', '—', 'null', 'undefined'].includes(v.trim().toLowerCase());

function normaliseName(raw) {
  if (typeof raw !== 'string') return '';
  return raw
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\bcenter\b/g, 'centre')   // Sendcloud mixes both spellings
    .replace(/[.!]+$/, '');
}

/**
 * Classify one Sendcloud webhook event.
 *
 * @param {object} event  the webhook payload, or its parcel object
 * @returns {{statusId: number|null, statusName: string, category: string,
 *            alert: boolean, reason: string, review: boolean}}
 *   alert  - true only for something a human should act on now
 *   review - true when neither the name nor the ID was recognised
 */
export function classify(event) {
  const parcel = event?.parcel ?? event ?? {};
  const status = parcel.status ?? {};

  const rawId = status.id ?? parcel.status_id ?? null;
  const statusId = rawId === null || rawId === '' || Number.isNaN(Number(rawId))
    ? null
    : Number(rawId);

  const statusName = status.message ?? parcel.status_message ?? parcel.parent_status ?? '';
  const key = normaliseName(statusName);

  // The carrier's own exception text, if any. Empty on both 8 Dec false alarms.
  const carrierMessage = [
    parcel.carrier_message,
    parcel.exception_message,
    status.carrier_message,
    event?.carrier_message,
  ].find(nonEmpty) ?? '';
  const hasCarrierProblem = nonEmpty(carrierMessage);

  const byName = NAME_MAP.get(key);
  const category = byName ?? (statusId !== null ? ID_MAP.get(statusId) : undefined);
  const matchedOn = byName ? 'name' : category ? 'id' : 'none';

  if (category === undefined) {
    // This is where the old bug lived. An unrecognised status is not a problem.
    return {
      statusId,
      statusName,
      category: Category.UNKNOWN,
      alert: hasCarrierProblem,
      reason: hasCarrierProblem
        ? `unrecognised status ${statusId ?? '?'} "${statusName}", but carrier reported: ${carrierMessage}`
        : `unrecognised status ${statusId ?? '?'} "${statusName}" — logged for review, not alerted`,
      review: true,
    };
  }

  if (category === Category.DELAYED) {
    return {
      statusId,
      statusName,
      category,
      alert: ALERT_ON_DELAY || hasCarrierProblem,
      reason: hasCarrierProblem ? `delayed: ${carrierMessage}` : 'carrier reports a delay',
      review: false,
    };
  }

  if (ALERTING.has(category)) {
    return {
      statusId,
      statusName,
      category,
      alert: true,
      reason: hasCarrierProblem
        ? `${statusName} — carrier reported: ${carrierMessage}`
        : statusName || category,
      review: false,
    };
  }

  // Normal progress. A real carrier exception message still overrides it.
  return {
    statusId,
    statusName,
    category,
    alert: hasCarrierProblem,
    reason: hasCarrierProblem
      ? `${category} but carrier reported: ${carrierMessage}`
      : `${category} (matched on ${matchedOn})`,
    review: false,
  };
}

/**
 * The alert that was actually missing: a parcel that has gone quiet.
 *
 * A stall is the ABSENCE of events, so no webhook will ever fire for it — this
 * has to run on a schedule over open parcels: shipping-sweep.
 *
 * @param {{category: string, lastEventAt: string|Date}} parcel
 * @param {Date} [now]
 */
export function checkStalled(parcel, now = new Date()) {
  const { category, lastEventAt } = parcel;
  if (!lastEventAt) return { stalled: false, hours: null, reason: 'no last event timestamp' };
  if (TERMINAL.has(category)) return { stalled: false, hours: null, reason: category };

  const hours = (now.getTime() - new Date(lastEventAt).getTime()) / 36e5;

  const limit =
    category === Category.PRE_TRANSIT ? STALLED_PRE_TRANSIT_HOURS
    : category === Category.AT_CUSTOMS ? STALLED_AT_CUSTOMS_HOURS
    : STALLED_IN_TRANSIT_HOURS;

  if (hours <= limit) return { stalled: false, hours, reason: 'within limit' };

  const whole = Math.floor(hours);
  return {
    stalled: true,
    hours,
    reason:
      category === Category.PRE_TRANSIT
        ? `label created ${whole}h ago with no carrier scan — parcel may not have been collected`
        : category === Category.AT_CUSTOMS
          ? `held at customs for ${whole}h`
          : `no carrier scan for ${whole}h — parcel may be stalled in the network`,
  };
}

/** Subject line for an alert, so transit noise never reaches the inbox. */
export function alertSubject(ref, parcelNo, result) {
  switch (result.category) {
    case Category.RETURNING: return `${ref}: parcel ${parcelNo} is being returned to sender`;
    case Category.CANCELLED: return `${ref}: parcel ${parcelNo} shipment was cancelled`;
    case Category.DELAYED:   return `${ref}: parcel ${parcelNo} is delayed`;
    default:                 return `${ref}: parcel ${parcelNo} has a delivery problem`;
  }
}
