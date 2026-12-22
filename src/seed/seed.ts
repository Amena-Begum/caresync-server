/**
 * Demo data for CareSync:  npm run seed
 * Wipes the CareSync database, then loads departments, clinics, accounts, five months of visits and
 * 45 days of open slots. Passwords come from SEED_*_PASSWORD in .env.
 */
import { randomBytes } from "node:crypto";
import { hashPassword } from "better-auth/crypto";
import mongoose, { Types } from "mongoose";
import { connectDB } from "../config/db.js";
import { env } from "../config/env.js";
import { Appointment } from "../models/Appointment.js";
import { Clinic, Department, Ticket, Usage } from "../models/Catalog.js";
import { Doctor } from "../models/Doctor.js";
import { Payment } from "../models/Payment.js";
import { Review, refreshRating } from "../models/Review.js";
import { Slot } from "../models/Slot.js";
import { User } from "../models/User.js";
import { newReference } from "../modules/appointments/booking.service.js";
import { dhakaNow, toMinutes } from "../utils/time.js";
import { CASES, CLINICS, DEPARTMENTS, DOCTORS, PATIENTS, REVIEWS } from "./data.js";

const DAY = 86_400_000;
const dayAt = (offset: number) => dhakaNow(new Date(Date.now() + offset * DAY)).date;
const at = (date: string, time: string) => new Date(`${date}T${time}:00+06:00`);
const weekday = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();

// Same numbers on every run, so screenshots and tests stay stable
let seedValue = 20261222;
const random = () => {
  seedValue = (seedValue * 1103515245 + 12345) % 2147483648;
  return seedValue / 2147483648;
};
const pick = <T>(list: T[]) => list[Math.floor(random() * list.length)];

const TIMES: [string, string][] = [["09:00", "09:30"], ["10:00", "10:30"], ["11:15", "11:45"], ["15:00", "15:30"], ["17:00", "17:30"], ["18:30", "19:00"], ["20:00", "20:30"]];

async function createUser(data: Record<string, unknown>, passwordHash: string, createdAt: Date) {
  const _id = new Types.ObjectId();
  await mongoose.connection.collection("users").insertOne({ _id, emailVerified: true, image: null, isSuspended: false, phone: "", bio: "", city: "", savedDoctors: [], ...data, createdAt, updatedAt: createdAt });
  await mongoose.connection.collection("account").insertOne({ accountId: String(_id), providerId: "credential", userId: _id, password: passwordHash, createdAt, updatedAt: createdAt });
  return _id;
}

async function seed() {
  const [admin, doctor, patient] = ["ADMIN", "DOCTOR", "PATIENT"].map((k) => process.env[`SEED_${k}_PASSWORD`]);
  if (!admin || !doctor || !patient) throw new Error("Set SEED_ADMIN_PASSWORD, SEED_DOCTOR_PASSWORD and SEED_PATIENT_PASSWORD first");
  await connectDB();
  if (env.dbName() !== mongoose.connection.db!.databaseName || !/caresync/i.test(env.dbName())) throw new Error("Refusing to seed: this is not a CareSync database");

  console.log(`Resetting "${env.dbName()}"…`);
  const names = ["users", "account", "session", "verification", "doctors", "slots", "appointments", "payments", "reviews", "departments", "clinics", "tickets", "ai_usage"];
  await Promise.all(names.map((n) => mongoose.connection.collection(n).deleteMany({})));
  await Promise.all([User, Doctor, Slot, Appointment, Payment, Review, Department, Clinic, Ticket, Usage].map((m) => (m as unknown as { syncIndexes(): Promise<unknown> }).syncIndexes()));

  for (const d of DEPARTMENTS) await Department.create({ ...d, isActive: true });
  await Clinic.insertMany(CLINICS);

  const [adminHash, doctorHash, patientHash] = await Promise.all([admin, doctor, patient].map((p) => hashPassword(p)));
  const old = (days: number) => new Date(Date.now() - days * DAY);
  await createUser({ name: "CareSync Admin", email: "admin@caresync.com", role: "admin", city: "Dhaka" }, adminHash, old(200));

  const patients: ((typeof PATIENTS)[number] & { _id: Types.ObjectId })[] = [];
  for (const [i, p] of PATIENTS.entries()) patients.push({ ...p, _id: await createUser({ ...p, role: "patient" }, patientHash, old(170 - i * 6)) });

  const site = env.clientUrls().find((u) => u.startsWith("https")) ?? process.env.SEED_SITE_URL ?? env.clientUrls()[0];
  const doctors: ((typeof DOCTORS)[number] & { _id: Types.ObjectId })[] = [];
  for (const [i, d] of DOCTORS.entries()) {
    const joined = d.status ? old(3 + i / 4) : old(190 - i * 3);
    const userId = await createUser({ name: d.name, email: d.email, role: "operator", image: d.photo, city: d.city, bio: d.bio }, doctorHash, joined);
    const approved = !d.status;
    const doc = await Doctor.create({
      userId, name: d.name, image: d.photo, title: d.title, department: d.department, licenseNumber: d.license, clinicName: d.clinic, city: d.city, address: d.address, fee: d.fee,
      experienceYears: d.years, qualifications: d.qualifications, conditions: d.conditions, languages: d.languages, bio: d.bio,
      documents: [{ label: "BMDC registration (sample)", url: `${site}/samples/bmdc-certificate.svg` }],
      verificationStatus: d.status ?? "approved", isVerified: approved, rejectionReason: d.reason ?? "", createdAt: joined,
    });
    if (approved) doctors.push({ ...d, _id: doc._id });
  }

  const slots: Record<string, unknown>[] = [];
  const appointments: Record<string, unknown>[] = [];
  const payments: Record<string, unknown>[] = [];
  const reviews: Record<string, unknown>[] = [];

  const visit = (doc: (typeof doctors)[number], person: (typeof patients)[number], date: string, [start, end]: [string, string], status: "completed" | "confirmed", modeOnline: boolean) => {
    const slotId = new Types.ObjectId();
    const _id = new Types.ObjectId();
    const c = pick(CASES[doc.department]);
    const paidAt = status === "completed" ? new Date(at(date, start).getTime() - (1 + random() * 4) * DAY) : new Date(Date.now() - random() * 2 * DAY);
    const mode = modeOnline ? "Online" : "In-Person";
    const reference = newReference();
    const base = { doctorId: doc._id, doctorName: doc.name, clinicName: doc.clinic, date, startTime: start, endTime: end, fee: doc.fee, mode };
    slots.push({ _id: slotId, ...base, startMin: toMinutes(start), endMin: toMinutes(end), status: "booked", appointmentId: _id });
    const done = status === "completed";
    // Each patient reviews a doctor once, and no comment repeats under the same doctor
    const mine = reviews.filter((r) => String(r.doctorId) === String(doc._id));
    const fresh = REVIEWS.filter(([r, text]) => r >= (doc.quality >= 4.7 ? 4 : 3) && !mine.some((m) => m.comment === text));
    const reviewed = done && fresh.length > 0 && !mine.some((m) => String(m.patientId) === String(person._id)) && random() < 0.7;
    appointments.push({
      _id, reference, ...base, slotId, patientId: person._id, patientName: person.name, patientEmail: person.email, contactPhone: person.phone, doctorTitle: doc.title, doctorLicense: doc.license,
      department: doc.department, symptoms: c.symptoms, medicalHistory: c.history, status, paymentStatus: "Paid", slotLocked: true,
      meetingUrl: modeOnline ? `https://meet.jit.si/CareSync-${randomBytes(9).toString("base64url")}` : "",
      attendance: done ? "present" : "unmarked", diagnosis: done ? c.diagnosis : "", notes: done ? c.notes : "",
      prescription: done ? c.rx.map(([medicine, dosage, frequency, duration]) => ({ medicine, dosage, frequency, duration })) : [],
      prescribedAt: done && c.rx.length ? at(date, end) : null, completedAt: done ? at(date, end) : null, isReviewed: reviewed, createdAt: paidAt, updatedAt: done ? at(date, end) : paidAt,
    });
    payments.push({
      transactionId: `CSTX${paidAt.getTime().toString(36).toUpperCase()}${randomBytes(4).toString("hex").toUpperCase()}`, appointmentId: _id, appointmentRef: reference, patientId: person._id, patientName: person.name,
      doctorId: doc._id, doctorName: doc.name, amount: doc.fee, currency: "BDT", gateway: "SSLCommerz", status: "Paid", outcome: "paid", validationId: "seed", bankTransactionId: `SEED${randomBytes(5).toString("hex")}`,
      method: pick(["BKASH-BKash", "VISA-Dutch Bangla", "NAGAD-Nagad", "MASTER-City Bank"]), paidAt, createdAt: paidAt, updatedAt: paidAt,
    });
    if (reviewed) {
      const [rating, comment] = pick(fresh);
      const when = new Date(at(date, end).getTime() + 5 * 3_600_000);
      reviews.push({ appointmentId: _id, doctorId: doc._id, doctorName: doc.name, patientId: person._id, patientName: person.name, rating, comment, createdAt: when, updatedAt: when });
    }
  };

  const taken = new Set<string>();
  // Past visits over five months, a little busier every month
  for (let offset = -150; offset < 0; offset++) {
    const date = dayAt(offset);
    if (weekday(date) === 5) continue; // Friday is the weekly holiday
    const perDay = 1 + (random() < (150 + offset) / 170 ? 1 : 0);
    for (let n = 0; n < perDay; n++) {
      const doc = random() < 0.24 ? doctors[0] : pick(doctors);
      const time = pick(TIMES);
      const key = `${doc._id}${date}${time[0]}`;
      if (taken.has(key)) continue;
      taken.add(key);
      visit(doc, pick(patients), date, time, "completed", random() < 0.55);
    }
  }

  // The next 45 days: open slots, a few of them already booked
  for (const [i, doc] of doctors.entries()) {
    for (let offset = 1; offset <= 45; offset++) {
      const date = dayAt(offset);
      const day = weekday(date);
      if (day === 5 || (day + i) % 3 === 0) continue;
      for (const [t, time] of TIMES.entries()) {
        if ((t + offset + i) % 2) continue;
        const online = (t + i) % 3 !== 0;
        if (offset < 7 && random() < 0.16) {
          visit(doc, i === 0 && random() < 0.4 ? patients[0] : pick(patients.slice(1)), date, time, "confirmed", online);
          continue;
        }
        slots.push({ _id: new Types.ObjectId(), doctorId: doc._id, doctorName: doc.name, clinicName: doc.clinic, date, startTime: time[0], endTime: time[1], startMin: toMinutes(time[0]), endMin: toMinutes(time[1]), fee: doc.fee, mode: online ? "Online" : "In-Person", status: "available" });
      }
    }
  }
  // The demo patient always has something ahead
  visit(doctors[4], patients[0], dayAt(2), ["13:00", "13:30"], "confirmed", true);
  // and the demo doctor always has a queue, at hours outside the regular grid
  for (const [offset, person, start, end] of [[1, 0, "12:00", "12:30"], [2, 2, "13:00", "13:30"], [4, 3, "16:00", "16:30"], [6, 5, "12:00", "12:30"]] as const) visit(doctors[0], patients[person], dayAt(offset), [start, end], "confirmed", offset !== 2);

  await Slot.insertMany(slots);
  await Appointment.insertMany(appointments);
  await Payment.insertMany(payments);
  await Review.insertMany(reviews);
  for (const d of doctors) await refreshRating(d._id);
  await User.updateOne({ _id: patients[0]._id }, { savedDoctors: [doctors[0]._id, doctors[4]._id] });
  await Ticket.create({ ticketNumber: "CST-204518", name: "Joy Barua", email: "joy.barua@example.com", subject: "Changing my appointment time", message: "I booked an evening visit but my shift changed. Can the clinic move me to a morning slot next week?" });

  console.log(`Seeded ${doctors.length} doctors, ${patients.length} patients, ${slots.length} slots, ${appointments.length} appointments, ${reviews.length} reviews.`);
  await mongoose.disconnect();
}

seed().catch(async (err) => {
  console.error(err);
  await mongoose.disconnect();
  process.exit(1);
});
