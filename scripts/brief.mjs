// Today from Cloudbeds — run by GitHub Actions at 6am and 2pm Brisbane.
// Asks Cloudbeds for today's check-outs, arrivals, tomorrow's bookings and
// overdue stays, and writes them to Firestore at brief/today for the Today
// screen. No money figures: balances are checked against the bank first.
// Needs two GitHub secrets: CLOUDBEDS_API_KEY and FIREBASE_SERVICE_ACCOUNT.
import admin from "firebase-admin";

const PROPERTY = "25676";
const API = "https://api.cloudbeds.com/api/v1.2/getReservations";
const TZ = "Australia/Brisbane";
const KEY = process.env.CLOUDBEDS_API_KEY;
const SA = process.env.FIREBASE_SERVICE_ACCOUNT;
if (!KEY || !SA) { console.error("Missing CLOUDBEDS_API_KEY or FIREBASE_SERVICE_ACCOUNT secret"); process.exit(1); }

admin.initializeApp({ credential: admin.credential.cert(JSON.parse(SA)) });
const db = admin.firestore();

const day = (o = 0) => new Date(Date.now() + o * 864e5).toLocaleDateString("en-CA", { timeZone: TZ });

async function cloudbeds(params) {
  const q = new URLSearchParams({ propertyID: PROPERTY, pageSize: "100", ...params });
  const r = await fetch(`${API}?${q}`, { headers: { "x-api-key": KEY } });
  if (!r.ok) throw new Error(`Cloudbeds ${r.status}`);
  const j = await r.json();
  if (!j.success) throw new Error(`Cloudbeds: ${j.message || "failed"}`);
  return j.data || [];
}

const guest = (r) => ({
  name: r.guestName,
  people: Number(r.adults || 0) + Number(r.children || 0),
  nights: Math.round((new Date(r.endDate) - new Date(r.startDate)) / 864e5),
  from: r.sourceName || "",
  start: r.startDate, end: r.endDate, status: r.status,
});
const live = (r) => r.status !== "canceled" && r.status !== "no_show";

const today = day(0), tomorrow = day(1);
const [arr, leaving, inHouse] = await Promise.all([
  cloudbeds({ checkInFrom: today, checkInTo: tomorrow }),
  cloudbeds({ checkOutFrom: today, checkOutTo: today }),
  cloudbeds({ status: "checked_in" }),
]);
const brief = {
  date: today,
  leaving: leaving.filter((r) => live(r) && r.status !== "checked_out").map(guest),
  left: leaving.filter((r) => r.status === "checked_out").length,
  arriving: arr.filter((r) => live(r) && r.startDate === today).map(guest),
  tomorrow: arr.filter((r) => live(r) && r.startDate === tomorrow).map(guest),
  overdue: inHouse.filter((r) => r.endDate < today).map(guest),
  inHouse: inHouse.length,
  updated: admin.firestore.FieldValue.serverTimestamp(),
};
await db.doc("brief/today").set(brief);
await db.doc(`brief/${today}`).set(brief);
console.log(`Brief ${today}: ${brief.leaving.length} leaving, ${brief.arriving.length} arriving, ${brief.tomorrow.length} tomorrow, ${brief.overdue.length} overdue`);
