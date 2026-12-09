/**
 * What a forwarded Sendcloud status means for us.
 *
 * The decision is shipping-status.mjs's classify(): the status NAME first
 * (Sendcloud documents all 35 names, not its ids), the id only as a fallback,
 * and an unrecognised status is quiet rather than a problem. This file maps
 * its categories onto the kinds the shipping code stores and acts on:
 *
 *   pre_transit       the label exists but no carrier has scanned it
 *   in_transit        a carrier has it
 *   ready_to_collect  waiting at a locker / shop for someone to collect
 *   delivered         delivered (or collected by the addressee)
 *   exception         a problem a human must look at
 *   returned_to_sender
 *   null              no change: a delay, an information-only status, or one
 *                     neither the name nor the id was recognised. The event is
 *                     still recorded (its `kind` is the category), the parcel's
 *                     status is left as it was, and it never counts as a scan.
 *
 * Until 2026-12-09 this file was an id table, and it listed 62990 ("At sorting
 * centre", a normal Evri scan) as 'exception', which raised false delivery-
 * problem alerts on P8-oL9LIiLT and P8-00AheMMc.
 *
 * The service forwards Sendcloud's id and name as statusCode and status, and
 * the carrier's own text, when it sends any, as carrierStatus.
 */

import { classify, Category } from './shipping-status.mjs';

const KIND = new Map([
  [Category.PRE_TRANSIT, 'pre_transit'],
  [Category.IN_TRANSIT, 'in_transit'],
  [Category.OUT_FOR_DELIVERY, 'in_transit'],
  [Category.AT_CUSTOMS, 'in_transit'],
  [Category.AWAITING_COLLECTION, 'ready_to_collect'],
  [Category.DELIVERED, 'delivered'],
  [Category.RETURNING, 'returned_to_sender'],
  // The label was cancelled: nothing has moved (as the old table had it).
  [Category.CANCELLED, 'pre_transit'],
  [Category.PROBLEM, 'exception'],
  // DELAYED, INFO, UNKNOWN: no change (see above).
]);

/**
 * One forwarded event -> classify()'s verdict plus the stored kind.
 * @returns {{kind: string|null, category: string, alert: boolean,
 *            reason: string, review: boolean, statusId: number|null, statusName: string}}
 */
export function classifyEvent(event) {
  const verdict = classify({
    parcel: {
      status: {
        id: event?.statusCode ?? null,
        message: event?.status ?? '',
        carrier_message: event?.carrierStatus ?? '',
      },
    },
  });
  let kind = KIND.get(verdict.category) ?? null;
  // An unrecognised status the carrier itself reported a problem on.
  if (kind === null && verdict.alert && verdict.category === Category.UNKNOWN) kind = 'exception';
  return { ...verdict, kind };
}

/** The stored kind alone (null = no change). */
export function classifyStatus(statusCode, message, carrierStatus) {
  return classifyEvent({ statusCode, status: message, carrierStatus }).kind;
}

/**
 * True when the event shows a carrier has physically had the parcel. An
 * exception does not count on its own: "announcement failed" is an exception
 * with nothing collected, and must not tell the customer it is on its way.
 */
const SCANNED = new Set(['in_transit', 'ready_to_collect', 'delivered', 'returned_to_sender']);
export const isCarrierScan = (kind) => SCANNED.has(kind);
