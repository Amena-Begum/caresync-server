/**
 * End-to-end checks against a running API and a seeded database:  npm test
 * Every record a test creates is removed again.
 */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { SignJWT } from "jose";
import mongoose from "mongoose";
import { connectDB } from "../src/config/db.js";
import { env, JWT_AUDIENCE, JWT_ISSUER } from "../src/config/env.js";
import { Appointment, type AppointmentDoc } from "../src/models/Appointment.js";
import { Doctor } from "../src/models/Doctor.js";
import { Payment, type PaymentDoc } from "../src/models/Payment.js";
import { Slot } from "../src/models/Slot.js";
import { User } from "../src/models/User.js";
import { confirmPaidBooking, holdSlot } from "../src/modules/appointments/booking.service.js";

const API = process.env.TEST_API_URL ?? "http://localhost:5000";
const tokens: Record<string, string> = {};
const created: string[] = [];

const sign = (id: string, secret = env.jwtSecret(), expires = "5m") =>
  new SignJWT({}).setProtectedHeader({ alg: "HS256" }).setSubject(id).setIssuer(JWT_ISSUER).setAudience(JWT_AUDIENCE).setIssuedAt().setExpirationTime(expires).sign(secret);

async function call(path: string, who?: string, method = "GET", body?: unknown) {
  const res = await fetch(`${API}${path}`, {
    method,
    redirect: "manual",
    headers: { ...(who && { Authorization: `Bearer ${tokens[who] ?? who}` }), ...(body !== undefined && { "Content-Type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

before(async () => {
  await connectDB();
  for (const [key, email] of [["admin", "admin@caresync.com"], ["doctor", "doctor@caresync.com"], ["patient", "patient@caresync.com"], ["patient2", "rezaul.haque@example.com"], ["pending", "zarin.tasnim@example.com"]]) {
    tokens[key] = await sign(String((await User.findOne({ email }).lean())!._id));
  }
});
after(async () => {
  for (const id of created) {
    await Payment.deleteMany({ appointmentId: id });
    await Slot.updateMany({ appointmentId: id }, { status: "available", heldUntil: null, appointmentId: null });
    await Appointment.deleteOne({ _id: id });
  }
  await mongoose.disconnect();
});

const freeSlot = (skip = 0) => Slot.findOne({ status: "available" }).sort({ date: -1, _id: 1 }).skip(skip).lean();

test("challenge 3: private routes answer 401 and 403", async () => {
  for (const path of ["/api/appointments/mine", "/api/slots", "/api/admin/users", "/api/analytics/operator"]) assert.equal((await call(path)).status, 401, path);
  assert.equal((await call("/api/slots", "not-a-token")).status, 401);
  const id = String((await User.findOne({ role: "admin" }).lean())!._id);
  assert.equal((await call("/api/admin/users", await sign(id, new TextEncoder().encode("wrong-secret")))).status, 401);
  assert.equal((await call("/api/admin/users", "patient")).status, 403);
  assert.equal((await call("/api/admin/users", "doctor")).status, 403);
  assert.equal((await call("/api/slots", "patient")).status, 403);
  assert.equal((await call("/api/appointments/mine", "doctor")).status, 403);
  assert.equal((await call("/api/admin/users", "admin")).status, 200);
});

test("challenge 4: compound filters, sorting and pagination", async () => {
  const { json } = await call("/api/doctors?location=dhaka&minFee=1000&maxFee=1800&sort=fee-asc&limit=2&page=1");
  assert.equal(json.data.length, 2);
  assert.ok(json.meta.total >= 3 && json.meta.totalPages >= 2);
  assert.ok(json.data[0].fee <= json.data[1].fee);
  const second = (await call("/api/doctors?location=dhaka&minFee=1000&maxFee=1800&sort=fee-asc&limit=2&page=2")).json;
  assert.notEqual(second.data[0]._id, json.data[0]._id);
  const cardio = (await call("/api/doctors?department=cardiology")).json;
  assert.ok(cardio.data.every((d: { department: string }) => d.department === "cardiology"));
  assert.ok((await call("/api/doctors?search=migraine")).json.data.length >= 1, "search by condition");
  assert.equal((await call("/api/doctors?search=.*(")).json.data.length, 0, "regex characters are plain text");
  assert.ok(cardio.data.every((d: object) => !("documents" in d)), "license papers stay private");
});

test("challenge 1: operator analytics match the raw records", async () => {
  const { json } = await call("/api/analytics/operator", "doctor");
  const doctor = await Doctor.findOne({ name: json.data.doctor.name }).lean();
  const rows = await Appointment.find({ doctorId: doctor!._id, paymentStatus: "Paid", status: { $ne: "cancelled" } }).lean();
  assert.equal(json.data.totals.appointments, rows.length);
  assert.equal(json.data.totals.revenue, rows.reduce((n, r) => n + r.fee, 0));
  assert.equal(json.data.monthly.reduce((n: number, m: { appointments: number }) => n + m.appointments, 0), rows.length);
  assert.ok(json.data.rating.average > 0);
});

test("challenge 2: two patients racing for one slot, only one wins", async () => {
  const slot = await freeSlot();
  const body = { slotId: String(slot!._id), contactPhone: "+880 1711 000 000", symptoms: "Automated double booking test" };
  const results = await Promise.all([call("/api/appointments", "patient", "POST", body), call("/api/appointments", "patient2", "POST", body)]);
  results.forEach((r) => r.json.appointmentId && created.push(r.json.appointmentId));
  assert.deepEqual(results.map((r) => r.status).sort(), [201, 409], JSON.stringify(results.map((r) => r.json)));
  assert.match(results.find((r) => r.status === 201)!.json.url, /sslcommerz/);
});

test("challenge 2: a confirmed slot can never be booked or confirmed again", async () => {
  const slot = await freeSlot(1);
  const body = { slotId: String(slot!._id), contactPhone: "+880 1711 000 000", symptoms: "Automated confirmed slot test" };
  const first = await call("/api/appointments", "patient", "POST", body);
  created.push(first.json.appointmentId);
  // The same patient trying again in another tab is told it is their own hold
  assert.match((await call("/api/appointments", "patient", "POST", body)).json.message, /already holding this time/);
  const payment = (await Payment.findOne({ appointmentId: first.json.appointmentId }).lean<PaymentDoc>())!;
  const paid = { validationId: "test", bankTransactionId: "test", method: "test" };
  assert.equal(await confirmPaidBooking(payment, paid), "confirmed");
  assert.equal(await confirmPaidBooking((await Payment.findById(payment._id).lean<PaymentDoc>())!, paid), "confirmed", "a repeated callback changes nothing");
  const again = await call("/api/appointments", "patient2", "POST", body);
  assert.equal(again.status, 409);
  assert.match(again.json.message, /booked/);

  // even a direct database write is stopped by the unique index
  const { _id, ...copy } = (await Appointment.findById(first.json.appointmentId).lean<AppointmentDoc>())!;
  await assert.rejects(Appointment.create({ ...copy, reference: `T-${_id}` }), /E11000/);
  await assert.rejects(holdSlot(slot!._id, new mongoose.Types.ObjectId()), /booked/);
  assert.equal((await call(`/api/appointments/${first.json.appointmentId}/cancel`, "patient", "PATCH")).status, 409, "confirmed visits cannot be cancelled by the patient");
});

test("patients cannot open each other's records; cancelling frees the slot", async () => {
  const slot = await freeSlot(2);
  const booked = await call("/api/appointments", "patient", "POST", { slotId: String(slot!._id), contactPhone: "+880 1711 000 000", symptoms: "Automated cancel test" });
  created.push(booked.json.appointmentId);
  assert.equal((await call(`/api/appointments/${booked.json.appointmentId}`, "patient2")).status, 404);
  assert.equal((await call(`/api/appointments/${booked.json.appointmentId}/cancel`, "patient2", "PATCH")).status, 404);
  assert.equal((await call(`/api/appointments/${booked.json.appointmentId}/cancel`, "patient", "PATCH")).status, 200);
  assert.equal((await Slot.findById(slot!._id).lean())!.status, "available");
});

test("slots: overlap is refused and identity comes from the token", async () => {
  const day = new Date(Date.now() + 80 * 86_400_000).toISOString().slice(0, 10);
  const slot = { date: day, startTime: "17:00", endTime: "18:00", fee: 900, mode: "Online" };
  const made = await call("/api/slots", "doctor", "POST", { ...slot, doctorId: "000000000000000000000000", doctorName: "Someone Else" });
  assert.equal(made.status, 201, made.json.message);
  try {
    assert.equal(made.json.data.doctorName, "Dr. Farhana Rahman");
    assert.equal((await call("/api/slots", "doctor", "POST", slot)).status, 409);
    assert.equal((await call("/api/slots", "doctor", "POST", { ...slot, startTime: "17:30", endTime: "18:30" })).status, 409);
    const burst = { ...slot, startTime: "20:00", endTime: "20:30" };
    const both = await Promise.all([call("/api/slots", "doctor", "POST", burst), call("/api/slots", "doctor", "POST", { ...burst, startTime: "20:10", endTime: "20:40" })]);
    assert.deepEqual(both.map((r) => r.status).sort(), [201, 409], "overlapping slots sent together");
    assert.equal((await call("/api/slots", "doctor", "POST", { ...slot, date: "2020-01-01" })).status, 400);
    assert.equal((await call("/api/slots", "pending", "POST", slot)).status, 403, "unapproved doctors cannot open slots");
  } finally {
    await Slot.deleteMany({ date: day, status: "available" });
  }
});

test("a forged payment callback confirms nothing", async () => {
  const slot = await freeSlot(3);
  const booked = await call("/api/appointments", "patient", "POST", { slotId: String(slot!._id), contactPhone: "+880 1711 000 000", symptoms: "Automated forged payment test" });
  created.push(booked.json.appointmentId);
  const res = await fetch(`${API}/api/payments/success`, { method: "POST", redirect: "manual", body: new URLSearchParams({ tran_id: booked.json.transactionId, val_id: "forged-1", status: "VALID" }) });
  assert.equal(res.status, 303);
  assert.match(res.headers.get("location")!, /\/payment\/fail/);
  assert.equal((await Appointment.findById(booked.json.appointmentId).lean())!.status, "pending");
});

test("medical details stay between patient and doctor", async () => {
  const visit = (await Appointment.findOne({ status: "completed" }).lean())!;
  assert.equal((await call(`/api/appointments/${visit._id}`, "admin")).status, 404);
  const { data } = (await call("/api/admin/appointments", "admin")).json;
  for (const field of ["symptoms", "medicalHistory", "diagnosis", "prescription", "notes"]) assert.ok(!(field in data[0]), field);
});

test("admins cannot lock themselves out, unknown routes are 404", async () => {
  const id = String((await User.findOne({ email: "admin@caresync.com" }).lean())!._id);
  assert.equal((await call(`/api/admin/users/${id}`, "admin", "PATCH", { role: "patient", isSuspended: true })).status, 409);
  assert.equal((await call("/api/nothing")).status, 404);
  assert.equal((await call("/api/doctors/xyz")).status, 400);
});
