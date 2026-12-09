import { createClient } from '@sanity/client';
import { Resend } from 'resend';
import { runShippingSweep } from './_shared/shipping-sweep.mjs';
import { sendEmail, stallAlertEmail } from './_shared/shipping-emails.mjs';
import { shippingEnabled } from './_shared/shipping-client.mjs';

/**
 * shipping-sweep.mjs -- scheduled hourly (netlify.toml)
 * --------------------------------------------------------------------------
 * Finds parcels the carrier has gone quiet on -- a stall sends no webhook, so
 * shipping-event can never see one -- and emails the team once per stall.
 * Logic: _shared/shipping-sweep.mjs (identical on every brand site);
 * thresholds and classifier: _shared/shipping-status.mjs.
 *
 * Wiring, all as shipping-event-background has it:
 *   Sanity   the same client (project lwbwahym, SANITY_WRITE_TOKEN). No
 *            variables of its own.
 *   Query    CSC keeps its shipment under order.shipment (not shipmentResult),
 *            so this passes its own query, projected into the shape the
 *            shared sweep expects.
 *   Alert    shipping-emails.mjs sendEmail + stallAlertEmail: same Resend
 *            sender and TEAM_EMAIL as the parcel alert. A failed send throws,
 *            so the parcel is not stamped and the next run tries again.
 *   Stamp    shipment.parcels[parcelRef=="…"].stallAlertedAt, a server field
 *            under shipment (studio/lib/guarded-publish.mjs keeps it on publish).
 *
 * Does nothing unless SHIPPING_ENABLED is "true". No `config.path`; the
 * schedule is in netlify.toml. Locally: netlify functions:invoke shipping-sweep
 */

export const CSC_OPEN_ORDERS = /* groq */ `
*[_type == "order"
  && !(_id in path("drafts.**"))
  && shipment.status in $openStates
  && test != true
]{
  _id,
  _type,
  test,
  orderNumber,
  customerName,
  customerEmail,
  "state": shipment.status,
  "labelCreatedAt": shipment.labelCreatedAt,
  "dispatchedAt": shipment.dispatchedAt,
  "parcels": shipment.parcels[]{
    parcelRef, carrier, trackingNumber, trackingUrl,
    status, statusText, test, stallAlertedAt
  },
  "events": shipment.events[]{ at, parcelRef, status, statusCode, carrierStatus }
}`;

export const cscStampPath = (parcelRef) =>
  `shipment.parcels[parcelRef==${JSON.stringify(String(parcelRef))}].stallAlertedAt`;

let resendClient;
const getResend = () => {
  if (resendClient) return resendClient;
  if (!process.env.RESEND_API_KEY) return null;
  return (resendClient = new Resend(process.env.RESEND_API_KEY));
};

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export default async () => {
  if (!shippingEnabled()) return json({ skipped: 'SHIPPING_ENABLED is off' });
  if (!process.env.SANITY_WRITE_TOKEN) {
    console.error('shipping-sweep: SANITY_WRITE_TOKEN is not set, nothing swept');
    return json({ error: 'misconfigured' }, 500);
  }
  const sanity = createClient({
    projectId: 'lwbwahym', dataset: 'production', apiVersion: '2026-04-11',
    token: process.env.SANITY_WRITE_TOKEN, useCdn: false,
  });

  const sendTeamAlert = async ({ subject, lines, order }) => {
    const sent = await sendEmail(getResend(), stallAlertEmail(order, { subject, lines }));
    if (!sent.ok) throw new Error(sent.error);
  };
  const stamp = (orderId, parcelRef, iso) =>
    sanity.patch(orderId).set({ [cscStampPath(parcelRef)]: iso }).commit();

  const r = await runShippingSweep({ sanity, sendTeamAlert, stamp, query: CSC_OPEN_ORDERS });
  return r.ok ? json(r.tally) : json({ error: r.error }, 500);
};
