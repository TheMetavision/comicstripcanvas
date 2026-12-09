/**
 * shipping-sweep — stall detector for open parcels (the logic).
 *
 * Run hourly by netlify/functions/shipping-sweep.mts, which supplies the real
 * Sanity client, the team-alert sender and the stamp; tests supply fakes.
 * Logic as supplied (validated against the order schema and real order data);
 * what changed when it was installed is wiring only:
 *   - Sanity client, alert sender and stamp are passed in, not built here
 *     (the client is shipping-deps.mts's, the one shipping-event-background
 *     uses; no environment variables of its own).
 *   - Commissions are swept too: Pixel8 ships print commissions by Sendcloud
 *     (PX- refs), so the query covers both types and reads a commission's
 *     orderRef as its orderNumber.
 *   - It returns the tally; the function turns it into a Response.
 *   - refFor(order) names the order in subjects and logs (default: the
 *     query's orderNumber), so each site can use its own reference style.
 *   - query: a site whose shipment data lives elsewhere (Comic Strip Canvas
 *     keeps it under order.shipment) passes its own GROQ, projected into
 *     exactly the shape OPEN_ORDERS returns. Default: OPEN_ORDERS.
 *     This file is identical on every brand site; keep it that way.
 *
 * WHY THIS EXISTS
 * ---------------
 * shipping-event only runs when Sendcloud sends a webhook. A stalled parcel
 * sends nothing, so it is invisible to it by construction. P8-XLR5CIKB reached
 * labelCreated on 2 Dec 2026 and had no carrier scan for the six days after;
 * nothing alerted, because there was no event to alert on.
 *
 * This sweeps the orders that are still open and alerts on the absence.
 * On the thresholds in shipping-status.mjs, that parcel would have flagged on
 * 4 Dec rather than being found by hand on the 8th.
 *
 * Dedupe: shipmentResult.parcels[].stallAlertedAt (schema: shippingFields.ts).
 * It re-arms itself: a parcel alerts again only if a carrier event has arrived
 * since the last alert, so there is nothing to clear by hand.
 */

import { classify, checkStalled } from './shipping-status.mjs';

/**
 * States that mean the parcel is still in play and worth sweeping.
 *
 * `exception` has to be in here. The old classifier did not just send an email
 * — it wrote `exception` into shipmentResult.state and parcels[].status.
 * Sweeping only label_created/in_transit would make every parcel the old bug
 * touched permanently invisible to the stall check, which is the exact blind
 * spot this function exists to close.
 *
 * Double-alerting is prevented per parcel instead: a parcel whose CURRENT
 * status genuinely alerts is skipped below, so a real exception is still the
 * webhook path's job, not this one's.
 */
export const OPEN_STATES = ['label_created', 'in_transit', 'exception'];

export const OPEN_ORDERS = /* groq */ `
*[_type in ["order", "commission"]
  && !(_id in path("drafts.**"))
  && shipmentResult.state in $openStates
  && test != true
]{
  _id,
  _type,
  test,
  "orderNumber": coalesce(orderNumber, orderRef),
  customerName,
  customerEmail,
  "state": shipmentResult.state,
  "labelCreatedAt": shipmentResult.labelCreatedAt,
  "dispatchedAt": shipmentResult.dispatchedAt,
  "parcels": shipmentResult.parcels[]{
    parcelRef, carrier, trackingNumber, trackingUrl,
    status, statusText, test, stallAlertedAt
  },
  "events": shipmentResult.events[]{ at, parcelRef, status, statusCode, carrierStatus }
}`;

/**
 * Newest tracking event for one parcel, shaped for classify().
 * The schema stores the pieces separately: `status` is the Sendcloud status
 * name, `statusCode` the numeric id, `carrierStatus` the carrier's own text.
 */
function latestEventFor(order, parcelRef) {
  const events = (order.events || [])
    .filter((e) => String(e?.parcelRef ?? '') === String(parcelRef) && e?.at)
    .sort((a, b) => new Date(b.at) - new Date(a.at));
  return events[0] ?? null;
}

export function categoriseParcel(order, parcel) {
  const ev = latestEventFor(order, parcel.parcelRef);

  const result = classify({
    parcel: {
      status: {
        id: ev?.statusCode ?? null,
        message: ev?.status ?? parcel.statusText ?? parcel.status ?? '',
        carrier_message: ev?.carrierStatus ?? '',
      },
    },
  });

  // Last time the carrier told us anything about this parcel. If it has never
  // been scanned, the clock runs from when the label was bought.
  const lastEventAt = ev?.at ?? order.labelCreatedAt ?? order.dispatchedAt ?? null;

  return { result, lastEventAt, event: ev };
}

/**
 * @param {object} deps
 * @param {object} deps.sanity          @sanity/client (fetch)
 * @param {Function} deps.sendTeamAlert ({ subject, lines, order }) => Promise; throws if not sent
 * @param {Function} deps.stamp         (orderId, parcelRef, iso) => Promise
 * @param {Function} [deps.refFor]   order => the reference shown in subjects and logs
 * @param {string}   [deps.query]    GROQ returning OPEN_ORDERS' shape; takes $openStates
 * @param {Date}   [deps.now]
 * @param {object} [deps.log]
 * @returns {Promise<{ok: boolean, tally?: object, error?: string}>}
 */
export async function runShippingSweep({ sanity, sendTeamAlert, stamp, now = new Date(), log = console, refFor = (o) => o.orderNumber, query = OPEN_ORDERS }) {
  let orders;
  try {
    orders = await sanity.fetch(query, { openStates: OPEN_STATES });
  } catch (err) {
    log.error(`shipping-sweep: query failed: ${err.message}`);
    return { ok: false, error: 'query failed' };
  }

  const tally = { orders: orders.length, parcels: 0, stalled: 0, alerted: 0, review: 0, skipped: 0 };
  const patches = [];

  for (const order of orders) {
    for (const parcel of order.parcels || []) {
      tally.parcels += 1;

      if (parcel.test === true) {
        tally.skipped += 1;
        continue;
      }

      const { result, lastEventAt, event } = categoriseParcel(order, parcel);

      if (result.review) {
        // Unmapped status. Not a problem, but worth adding to the classifier.
        tally.review += 1;
        log.log(
          `shipping-sweep: ${refFor(order)} parcel ${parcel.parcelRef} REVIEW ${result.reason}`
        );
      }

      // A parcel the webhook path already alerted on is not this function's job.
      if (result.alert) continue;

      const stall = checkStalled({ category: result.category, lastEventAt }, now);
      if (!stall.stalled) continue;

      tally.stalled += 1;

      // Dedupe, self-arming: only alert again if the carrier has said something
      // since the last alert.
      const alertedAt = parcel.stallAlertedAt ? new Date(parcel.stallAlertedAt) : null;
      const movedSince =
        alertedAt && lastEventAt ? new Date(lastEventAt) > alertedAt : false;
      if (alertedAt && !movedSince) continue;

      const subject = `${refFor(order)}: parcel ${parcel.parcelRef} has not moved`;
      const lines = [
        stall.reason,
        `State: ${result.category}${event?.status ? ` (${event.status})` : ''}`,
        `Last carrier event: ${lastEventAt ?? 'never'}`,
        `Carrier: ${parcel.carrier ?? 'unknown'}`,
        `Tracking: ${parcel.trackingNumber ?? 'none'}${parcel.trackingUrl ? ` ${parcel.trackingUrl}` : ''}`,
        `Customer: ${order.customerName ?? ''} <${order.customerEmail ?? ''}>`,
        'Nothing has been sent to the customer about this.',
      ];

      try {
        await sendTeamAlert({ subject, lines, order });
        tally.alerted += 1;
        patches.push({ orderId: order._id, parcelRef: parcel.parcelRef });
      } catch (err) {
        // Do not stamp stallAlertedAt if the alert did not go — otherwise the
        // stall is silently swallowed for good.
        log.error(
          `shipping-sweep: ${refFor(order)} parcel ${parcel.parcelRef} alert failed: ${err.message}`
        );
      }
    }
  }

  // Stamp only the parcels whose alert actually went out.
  for (const { orderId, parcelRef } of patches) {
    try {
      await stamp(orderId, parcelRef, now.toISOString());
    } catch (err) {
      log.error(`shipping-sweep: stamp failed for ${orderId}/${parcelRef}: ${err.message}`);
    }
  }

  log.log(`shipping-sweep: ${JSON.stringify(tally)}`);
  return { ok: true, tally };
}

/** The stamp path for one parcel: shipmentResult.parcels[parcelRef=="1"].stallAlertedAt */
export const stallStampPath = (parcelRef) =>
  `shipmentResult.parcels[parcelRef==${JSON.stringify(String(parcelRef))}].stallAlertedAt`;
