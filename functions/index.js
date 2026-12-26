// Morning brief for Charlie's Crew Board.
// Twice a day it asks Cloudbeds for today's check-outs, arrivals, tomorrow's
// bookings and overdue stays, and writes them to Firestore at brief/today.
// The app's Today screen shows that document. No money figures are written:
// balances are checked against the bank before anyone talks to a guest.

const { onSchedule } = require("firebase-functions/v2/scheduler");
const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { defineSecret } = require("firebase-functions/params");
const admin = require("firebase-admin");

admin.initializeApp();
const db = admin.firestore();

const CLOUDBEDS_KEY = defineSecret("CLOUDBEDS_API_KEY");
const PROPERTY = "25676";
const API = "https://api.cloudbeds.com/api/v1.2/getReservations";
const TZ = "Australia/Brisbane";
const OWNERS = ["admin@gladstonebackpackers.com", "luke@totalwelding.com.au"];

// YYYY-MM-DD in Brisbane time
function day(offset = 0) {
  const d = new Date(Date.now() + offset * 864e5);
  return d.toLocaleDateString("en-CA", { timeZone: TZ });
}

async function cloudbeds(params) {
  const q = new URLSearchParams({ propertyID: PROPERTY, pageSize: "100", ...params });
  const r = await fetch(`${API}?${q}`, { headers: { "x-api-key": CLOUDBEDS_KEY.value() } });
  if (!r.ok) throw new Error(`Cloudbeds ${r.status}`);
  const j = await r.json();
  if (!j.success) throw new Error(`Cloudbeds: ${j.message || "failed"}`);
  return j.data || [];
}

function guest(r) {
  const people = Number(r.adults || 0) + Number(r.children || 0);
  const nights = Math.round((new Date(r.endDate) - new Date(r.startDate)) / 864e5);
  return {
    name: r.guestName,
    people,
    nights,
    from: r.sourceName || "",
    start: r.startDate,
    end: r.endDate,
    status: r.status,
  };
}

const live = (r) => r.status !== "canceled" && r.status !== "no_show";

async function buildBrief() {
  const today = day(0);
  const tomorrow = day(1);
  const [arrivingNow, leaving, inHouse] = await Promise.all([
    cloudbeds({ checkInFrom: today, checkInTo: tomorrow }),
    cloudbeds({ checkOutFrom: today, checkOutTo: today }),
    cloudbeds({ status: "checked_in" }),
  ]);

  const brief = {
    date: today,
    leaving: leaving.filter((r) => live(r) && r.status !== "checked_out").map(guest),
    left: leaving.filter((r) => r.status === "checked_out").length,
    arriving: arrivingNow.filter((r) => live(r) && r.startDate === today).map(guest),
    tomorrow: arrivingNow.filter((r) => live(r) && r.startDate === tomorrow).map(guest),
    overdue: inHouse.filter((r) => r.endDate < today).map(guest),
    inHouse: inHouse.length,
    updated: admin.firestore.FieldValue.serverTimestamp(),
  };
  await db.doc("brief/today").set(brief);
  await db.doc(`brief/${today}`).set(brief);
  return brief;
}

// 6:00am and 2:00pm Brisbane: before breakfast, and before check-ins open
exports.morningBrief = onSchedule(
  { schedule: "0 6,14 * * *", timeZone: TZ, region: "australia-southeast1", secrets: [CLOUDBEDS_KEY] },
  async () => { await buildBrief(); }
);

// "Refresh" button for managers in the app
exports.refreshBrief = onCall(
  { region: "australia-southeast1", secrets: [CLOUDBEDS_KEY] },
  async (req) => {
    const email = (req.auth && req.auth.token.email || "").toLowerCase();
    let ok = OWNERS.includes(email);
    if (!ok && email) {
      const m = await db.doc("access/members").get();
      const me = ((m.exists && m.data().members) || {})[email];
      ok = !!me && me.role === "manager";
    }
    if (!ok) throw new HttpsError("permission-denied", "Managers only");
    const b = await buildBrief();
    return { leaving: b.leaving.length, arriving: b.arriving.length };
  }
);
