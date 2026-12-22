import { Router } from "express";
import { z } from "zod";
import { verifyAdmin, verifyJWT } from "../../middleware/auth.js";
import { Appointment, APPOINTMENT_STATUS, type AppointmentStatus } from "../../models/Appointment.js";
import { Department, Ticket } from "../../models/Catalog.js";
import { Doctor, VERIFICATION } from "../../models/Doctor.js";
import { Payment } from "../../models/Payment.js";
import { ROLES, User, type Role } from "../../models/User.js";
import { assertObjectId, badRequest, conflict, escapeRegex, notFound, pageParams, validate } from "../../utils/http.js";
import { dhakaNow } from "../../utils/time.js";

export const adminRouter = Router();
adminRouter.use(verifyJWT, verifyAdmin);

const searchOr = (value: unknown, fields: string[]) => {
  const text = String(value ?? "").trim().slice(0, 80);
  if (!text) return {};
  const rx = new RegExp(escapeRegex(text), "i");
  return { $or: fields.map((f) => ({ [f]: rx })) };
};
const meta = (page: number, limit: number, total: number) => ({ page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) });

/** GET /api/admin/analytics — platform revenue, users, active appointments and top specialties. */
adminRouter.get("/analytics", async (_req, res) => {
  const today = dhakaNow().date;
  const [revenue, users, active, top, pendingDoctors, statuses, openTickets] = await Promise.all([
    Payment.aggregate([
      { $match: { status: "Paid", outcome: "paid" } },
      {
        $facet: {
          total: [{ $group: { _id: null, amount: { $sum: "$amount" }, count: { $sum: 1 } } }, { $project: { _id: 0 } }],
          monthly: [
            { $group: { _id: { $dateToString: { date: "$paidAt", format: "%Y-%m", timezone: "Asia/Dhaka" } }, revenue: { $sum: "$amount" }, payments: { $sum: 1 } } },
            { $project: { _id: 0, month: "$_id", revenue: 1, payments: 1 } },
            { $sort: { month: 1 } },
          ],
        },
      },
    ]),
    User.aggregate([{ $group: { _id: "$role", count: { $sum: 1 } } }, { $project: { _id: 0, role: "$_id", count: 1 } }]),
    Appointment.countDocuments({ status: { $in: ["confirmed", "in-progress"] }, date: { $gte: today } }),
    Appointment.aggregate([
      { $match: { paymentStatus: "Paid", status: { $ne: "cancelled" } } },
      { $group: { _id: "$department", appointments: { $sum: 1 }, revenue: { $sum: "$fee" } } },
      { $lookup: { from: "departments", localField: "_id", foreignField: "slug", as: "d" } },
      { $project: { _id: 0, department: { $ifNull: [{ $first: "$d.name" }, "$_id"] }, appointments: 1, revenue: 1 } },
      { $sort: { appointments: -1, revenue: -1 } },
      { $limit: 6 },
    ]),
    Doctor.countDocuments({ verificationStatus: "pending" }),
    Appointment.aggregate([{ $group: { _id: "$status", count: { $sum: 1 } } }, { $project: { _id: 0, status: "$_id", count: 1 } }]),
    Ticket.countDocuments({ status: "open" }),
  ]);
  res.json({
    success: true,
    data: {
      revenue: revenue[0]?.total[0] ?? { amount: 0, count: 0 },
      monthly: revenue[0]?.monthly ?? [],
      users: { total: users.reduce((n, u) => n + u.count, 0), byRole: users },
      activeAppointments: active,
      topSpecialties: top,
      pendingDoctors,
      openTickets,
      statuses,
    },
  });
});

// ------------------------------------------------------------------ Doctors

adminRouter.get("/doctors", async (req, res) => {
  const { page, limit, skip } = pageParams(req.query, 10);
  const filter: Record<string, unknown> = searchOr(req.query.search, ["name", "licenseNumber", "clinicName", "city", "department"]);
  if (VERIFICATION.includes(req.query.status as (typeof VERIFICATION)[number])) filter.verificationStatus = req.query.status;
  const [data, total, counts] = await Promise.all([
    Doctor.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).populate("userId", "email phone").lean(),
    Doctor.countDocuments(filter),
    Doctor.aggregate([{ $group: { _id: "$verificationStatus", count: { $sum: 1 } } }]),
  ]);
  res.json({ success: true, data, meta: { ...meta(page, limit, total), counts: Object.fromEntries(counts.map((c) => [c._id, c.count])) } });
});

const doctorAction = z.discriminatedUnion("action", [
  z.object({ action: z.literal("approve") }),
  z.object({ action: z.literal("reject"), reason: z.string().trim().min(5, "Tell the doctor why (at least 5 characters).").max(400) }),
  z.object({ action: z.literal("badge"), value: z.boolean() }),
  z.object({ action: z.literal("suspend"), value: z.boolean() }),
]);

/** PATCH /api/admin/doctors/:id — approve, reject, toggle the badge, suspend or reactivate. */
adminRouter.patch("/doctors/:id", async (req, res) => {
  const body = validate(doctorAction, req.body);
  const doctor = await Doctor.findById(assertObjectId(req.params.id, "doctor id"));
  if (!doctor) throw notFound("Doctor not found.");
  let message = "";
  switch (body.action) {
    case "approve":
      if (!doctor.licenseNumber || !doctor.department || !doctor.fee) throw conflict("This profile is incomplete: license number, department and fee are needed first.");
      doctor.set({ verificationStatus: "approved", isVerified: true, rejectionReason: "" });
      message = `${doctor.name} is approved and now listed.`;
      break;
    case "reject":
      doctor.set({ verificationStatus: "rejected", isVerified: false, rejectionReason: body.reason });
      message = `${doctor.name}'s application was rejected.`;
      break;
    case "badge":
      if (doctor.verificationStatus !== "approved") throw conflict("Only approved doctors can carry the verified badge.");
      doctor.set({ isVerified: body.value });
      message = body.value ? "Verified badge added." : "Verified badge removed.";
      break;
    case "suspend":
      doctor.set({ isSuspended: body.value });
      await User.updateOne({ _id: doctor.userId }, { isSuspended: body.value, updatedAt: new Date() });
      message = body.value ? `${doctor.name} is suspended.` : `${doctor.name} is active again.`;
      break;
  }
  await doctor.save();
  res.json({ success: true, data: doctor, message });
});

// ------------------------------------------------------------------ Users

adminRouter.get("/users", async (req, res) => {
  const { page, limit, skip } = pageParams(req.query, 10);
  const filter: Record<string, unknown> = searchOr(req.query.search, ["name", "email", "phone"]);
  if (ROLES.includes(req.query.role as Role)) filter.role = req.query.role;
  const [data, total] = await Promise.all([User.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).select("-savedDoctors").lean(), User.countDocuments(filter)]);
  res.json({ success: true, data, meta: meta(page, limit, total) });
});

const userSchema = z.object({ role: z.enum(ROLES), isSuspended: z.boolean() });

adminRouter.patch("/users/:id", async (req, res) => {
  const id = assertObjectId(req.params.id, "user id");
  const body = validate(userSchema, req.body);
  if (id === req.user!.id) throw conflict("You cannot change your own role or suspend yourself.");
  const user = await User.findByIdAndUpdate(id, { ...body, updatedAt: new Date() }, { returnDocument: "after" }).select("-savedDoctors").lean();
  if (!user) throw notFound("User not found.");
  // Someone who is no longer an active operator must also leave the public directory
  await Doctor.updateOne({ userId: id }, { isSuspended: body.isSuspended || body.role !== "operator" });
  res.json({ success: true, data: user, message: `${user.name} updated.` });
});

// ------------------------------------------------------------------ Departments

const departmentSchema = z.object({
  name: z.string().trim().min(3, "Enter a department name.").max(60),
  icon: z.string().trim().max(40).default("stethoscope"),
  description: z.string().trim().min(20, "Describe the department in at least 20 characters.").max(300),
  conditions: z.array(z.string().trim().min(1).max(60)).max(15).default([]),
  isActive: z.boolean().default(true),
});
const slugify = (name: string) => name.toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

adminRouter.get("/departments", async (_req, res) => {
  const data = await Department.aggregate([
    { $lookup: { from: "doctors", localField: "slug", foreignField: "department", as: "doctors" } },
    { $addFields: { doctorCount: { $size: "$doctors" } } },
    { $project: { doctors: 0 } },
    { $sort: { createdAt: 1, _id: 1 } },
  ]);
  res.json({ success: true, data });
});
adminRouter.post("/departments", async (req, res) => {
  const body = validate(departmentSchema, req.body);
  const slug = slugify(body.name);
  if (!slug) throw badRequest("Use letters or numbers in the name.");
  if (await Department.exists({ $or: [{ slug }, { name: body.name }] })) throw conflict("This department already exists.");
  res.status(201).json({ success: true, data: await Department.create({ ...body, slug }), message: `${body.name} added.` });
});
adminRouter.patch("/departments/:id", async (req, res) => {
  const body = validate(departmentSchema, req.body);
  // The slug stays the same because doctors and shared links point to it
  const data = await Department.findByIdAndUpdate(assertObjectId(req.params.id, "department id"), body, { returnDocument: "after" }).lean();
  if (!data) throw notFound("Department not found.");
  res.json({ success: true, data, message: `${data.name} updated.` });
});
adminRouter.delete("/departments/:id", async (req, res) => {
  const department = await Department.findById(assertObjectId(req.params.id, "department id"));
  if (!department) throw notFound("Department not found.");
  const used = await Doctor.countDocuments({ department: department.slug });
  if (used) throw conflict(`${used} specialist${used > 1 ? "s belong" : " belongs"} to this department. Hide it instead of deleting it.`);
  await department.deleteOne();
  res.json({ success: true, message: `${department.name} deleted.` });
});

// ------------------------------------------------------------------ Bookings, transactions, tickets

adminRouter.get("/appointments", async (req, res) => {
  const { page, limit, skip } = pageParams(req.query, 10);
  const filter: Record<string, unknown> = searchOr(req.query.search, ["reference", "patientName", "doctorName", "clinicName"]);
  if (APPOINTMENT_STATUS.includes(req.query.status as AppointmentStatus)) filter.status = req.query.status;
  // Admins oversee bookings, not medical details
  const [data, total] = await Promise.all([
    Appointment.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).select("-symptoms -medicalHistory -diagnosis -prescription -notes -attachments -meetingUrl").lean(),
    Appointment.countDocuments(filter),
  ]);
  res.json({ success: true, data, meta: meta(page, limit, total) });
});

adminRouter.get("/transactions", async (req, res) => {
  const { page, limit, skip } = pageParams(req.query, 10);
  const filter: Record<string, unknown> = searchOr(req.query.search, ["transactionId", "appointmentRef", "patientName", "doctorName"]);
  if (req.query.status === "Paid" || req.query.status === "Unpaid") filter.status = req.query.status;
  const [data, total] = await Promise.all([Payment.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(), Payment.countDocuments(filter)]);
  res.json({ success: true, data, meta: meta(page, limit, total) });
});

adminRouter.get("/tickets", async (req, res) => {
  const { page, limit, skip } = pageParams(req.query, 10);
  const filter: Record<string, unknown> = searchOr(req.query.search, ["ticketNumber", "name", "email", "subject"]);
  const [data, total] = await Promise.all([Ticket.find(filter).sort({ status: 1, createdAt: -1 }).skip(skip).limit(limit).lean(), Ticket.countDocuments(filter)]);
  res.json({ success: true, data, meta: meta(page, limit, total) });
});
adminRouter.patch("/tickets/:id", async (req, res) => {
  const { status } = validate(z.object({ status: z.enum(["open", "resolved"]) }), req.body);
  const data = await Ticket.findByIdAndUpdate(assertObjectId(req.params.id, "ticket id"), { status }, { returnDocument: "after" }).lean();
  if (!data) throw notFound("Ticket not found.");
  res.json({ success: true, data, message: status === "resolved" ? "Ticket resolved." : "Ticket reopened." });
});
