import { Router } from "express";
import { z } from "zod";
import { verifyJWT, verifyOperator } from "../../middleware/auth.js";
import { Department } from "../../models/Catalog.js";
import { Doctor, HIDE_PRIVATE, PUBLIC_DOCTOR } from "../../models/Doctor.js";
import { Review } from "../../models/Review.js";
import { Slot } from "../../models/Slot.js";
import { assertObjectId, badRequest, notFound, validate } from "../../utils/http.js";
import { upcomingFilter } from "../../utils/time.js";
import { ownDoctor } from "./own-doctor.js";
import { searchDoctors } from "./doctor.service.js";

export const doctorRouter = Router();

/** GET /api/doctors?search=&department=&location=&minFee=&maxFee=&mode=&sort=&page=&limit= */
doctorRouter.get("/", async (req, res) => {
  const { items, page, limit, total } = await searchDoctors(req.query);
  res.json({ success: true, data: items, meta: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) } });
});

/** GET /api/doctors/me — the signed-in specialist's own profile, documents included. */
doctorRouter.get("/me", verifyJWT, verifyOperator, async (req, res) => {
  res.json({ success: true, data: await ownDoctor(req.user!) });
});

const list = (max: number) => z.array(z.string().trim().min(1).max(80)).max(max);
const profileSchema = z.object({
  title: z.string().trim().min(3, "Please enter your specialty title.").max(80),
  department: z.string().trim().min(1, "Please choose a department."),
  licenseNumber: z.string().trim().min(4, "Please enter your BMDC / license number.").max(40),
  clinicName: z.string().trim().min(2, "Please enter your clinic or hospital.").max(100),
  city: z.string().trim().min(2, "Please enter your city.").max(60),
  address: z.string().trim().max(160).default(""),
  fee: z.coerce.number().min(100, "The fee must be at least ৳100.").max(20000, "The fee looks too high."),
  experienceYears: z.coerce.number().int().min(0).max(60),
  qualifications: list(10).min(1, "Add at least one qualification."),
  conditions: list(15).default([]),
  languages: list(6).default([]),
  bio: z.string().trim().min(40, "Write at least 40 characters about your practice.").max(1200),
  documents: z.array(z.object({ label: z.string().trim().min(1).max(60), url: z.url().startsWith("https://") })).max(6).default([]),
});

/** PUT /api/doctors/me — saves the profile. New credentials go back to the admins for review. */
doctorRouter.put("/me", verifyJWT, verifyOperator, async (req, res) => {
  const body = validate(profileSchema, req.body);
  if (!(await Department.exists({ slug: body.department, isActive: true }))) throw badRequest("Please choose a valid department.");
  const me = await ownDoctor(req.user!);
  const credentialsChanged = me.licenseNumber !== body.licenseNumber;
  const resubmitted = me.verificationStatus === "rejected";
  const review = credentialsChanged || resubmitted ? { verificationStatus: "pending", isVerified: false, rejectionReason: "" } : {};
  const data = await Doctor.findByIdAndUpdate(me._id, { ...body, ...review }, { returnDocument: "after", runValidators: true }).lean();
  await Slot.updateMany({ doctorId: me._id, status: { $ne: "booked" } }, { clinicName: body.clinicName });
  res.json({
    success: true,
    data,
    message: Object.keys(review).length ? "Saved. An admin will review your credentials." : "Professional profile saved.",
  });
});

/** GET /api/doctors/:id — public profile with upcoming slots and reviews. */
doctorRouter.get("/:id", async (req, res) => {
  const id = assertObjectId(req.params.id, "doctor id");
  const doctor = await Doctor.findOne({ _id: id, ...PUBLIC_DOCTOR }, HIDE_PRIVATE).lean();
  if (!doctor) throw notFound("This specialist is not available on CareSync.");
  const [slots, reviews, department] = await Promise.all([
    Slot.find({ doctorId: id, ...upcomingFilter() }).sort({ date: 1, startMin: 1 }).select("date startTime endTime fee mode status heldUntil").lean(),
    Review.find({ doctorId: id }).sort({ createdAt: -1 }).limit(12).select("patientName patientImage rating comment createdAt").lean(),
    Department.findOne({ slug: doctor.department }).select("name slug icon").lean(),
  ]);
  const now = Date.now();
  const shown = slots.map(({ heldUntil, ...s }) => ({
    ...s,
    status: s.status === "held" && (!heldUntil || heldUntil.getTime() < now) ? "available" : s.status,
  }));
  res.json({ success: true, data: { doctor, slots: shown, reviews, department } });
});
