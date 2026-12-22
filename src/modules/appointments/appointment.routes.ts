import { Types } from "mongoose";
import { Router } from "express";
import { z } from "zod";
import { type AuthUser, verifyJWT, verifyOperator, verifyPatient } from "../../middleware/auth.js";
import { Appointment, APPOINTMENT_STATUS, type AppointmentDoc, type AppointmentStatus } from "../../models/Appointment.js";
import { Doctor, PUBLIC_DOCTOR, type DoctorDoc } from "../../models/Doctor.js";
import { Payment } from "../../models/Payment.js";
import { Review, refreshRating } from "../../models/Review.js";
import { Slot } from "../../models/Slot.js";
import { User } from "../../models/User.js";
import { assertObjectId, badRequest, conflict, notFound, validate } from "../../utils/http.js";
import { ownDoctor } from "../doctors/own-doctor.js";
import { startCheckout } from "../payments/payment.routes.js";
import { holdSlot, newReference, releaseSlot } from "./booking.service.js";

export const appointmentRouter = Router();
appointmentRouter.use(verifyJWT);

const bookingSchema = z.object({
  slotId: z.string(),
  contactPhone: z.string().trim().regex(/^\+?[\d\s-]{8,18}$/, "Please enter a valid phone number."),
  symptoms: z.string().trim().min(10, "Describe your symptoms in at least 10 characters.").max(1500),
  medicalHistory: z.string().trim().max(1500).default(""),
});

/** POST /api/appointments — holds the slot, saves a pending booking and opens the payment page. */
appointmentRouter.post("/", verifyPatient, async (req, res) => {
  const body = validate(bookingSchema, req.body);
  const user = req.user!;
  const slot = await Slot.findById(assertObjectId(body.slotId, "slot id")).lean();
  if (!slot) throw notFound("This slot is no longer offered.");
  const doctor = await Doctor.findOne({ _id: slot.doctorId, ...PUBLIC_DOCTOR }).lean<DoctorDoc>();
  if (!doctor) throw notFound("This specialist is not taking appointments.");

  const _id = new Types.ObjectId();
  await holdSlot(slot._id, _id, req.user!.id);
  try {
    const created = await Appointment.create({
      _id,
      reference: newReference(),
      patientId: user.id,
      patientName: user.name,
      patientEmail: user.email,
      contactPhone: body.contactPhone,
      doctorId: doctor._id,
      doctorName: doctor.name,
      doctorTitle: doctor.title,
      doctorLicense: doctor.licenseNumber,
      department: doctor.department,
      clinicName: slot.clinicName || doctor.clinicName,
      slotId: slot._id,
      date: slot.date,
      startTime: slot.startTime,
      endTime: slot.endTime,
      mode: slot.mode,
      fee: slot.fee,
      symptoms: body.symptoms,
      medicalHistory: body.medicalHistory,
    });
    if (!user.doc.phone) await User.updateOne({ _id: user.id }, { phone: body.contactPhone });
    const checkout = await startCheckout(created.toObject() as AppointmentDoc);
    res.status(201).json({ success: true, appointmentId: String(_id), ...checkout });
  } catch (err) {
    await Appointment.deleteOne({ _id, status: "pending" });
    await releaseSlot(slot._id, _id);
    throw err;
  }
});

/** GET /api/appointments/mine — the patient's own appointments. */
appointmentRouter.get("/mine", verifyPatient, async (req, res) => {
  const data = await Appointment.aggregate([
    { $match: { patientId: new Types.ObjectId(req.user!.id) } },
    { $lookup: { from: "doctors", localField: "doctorId", foreignField: "_id", as: "doctor", pipeline: [{ $project: { image: 1 } }] } },
    { $addFields: { doctorImage: { $first: "$doctor.image" } } },
    { $project: { doctor: 0 } },
    { $sort: { date: -1, startTime: -1 } },
  ]);
  res.json({ success: true, data });
});

/** GET /api/appointments/queue?status=&date= — the specialist's patient queue. */
appointmentRouter.get("/queue", verifyOperator, async (req, res) => {
  const me = await ownDoctor(req.user!);
  const filter: Record<string, unknown> = { doctorId: me._id, paymentStatus: "Paid", status: { $ne: "cancelled" } };
  if (APPOINTMENT_STATUS.includes(req.query.status as AppointmentStatus)) filter.status = req.query.status;
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(req.query.date ?? ""))) filter.date = req.query.date;
  const data = await Appointment.aggregate([
    { $match: filter },
    { $lookup: { from: "users", localField: "patientId", foreignField: "_id", as: "patient", pipeline: [{ $project: { image: 1 } }] } },
    { $addFields: { patientImage: { $first: "$patient.image" } } },
    { $project: { patient: 0 } },
    { $sort: { date: 1, startTime: 1 } },
  ]);
  res.json({ success: true, data });
});

/** Loads an appointment only for its patient or its doctor. Admins use /api/admin/appointments, which leaves out medical details. */
async function accessible(id: string, user: AuthUser | undefined) {
  const appointment = await Appointment.findById(assertObjectId(id, "appointment id")).lean<AppointmentDoc>();
  if (!appointment || !user) throw notFound("Appointment not found.");
  if (String(appointment.patientId) === user.id) return appointment;
  if (user.role === "operator" && appointment.paymentStatus === "Paid") {
    const me = await ownDoctor(user);
    if (String(me._id) === String(appointment.doctorId)) return appointment;
  }
  throw notFound("Appointment not found.");
}

/** GET /api/appointments/:id — doctors also get the patient's earlier visits to them. */
appointmentRouter.get("/:id", async (req, res) => {
  const appointment = await accessible(String(req.params.id), req.user);
  const [payment, history] = await Promise.all([
    Payment.findOne({ appointmentId: appointment._id }).sort({ status: 1, createdAt: -1 }).lean(),
    req.user!.role === "operator"
      ? Appointment.find({ patientId: appointment.patientId, doctorId: appointment.doctorId, status: "completed", _id: { $ne: appointment._id } })
          .sort({ date: -1 })
          .limit(10)
          .select("date symptoms medicalHistory diagnosis prescription notes")
          .lean()
      : [],
  ]);
  res.json({ success: true, data: { appointment, payment, history } });
});

/** PATCH /api/appointments/:id/cancel — a patient can cancel while the booking is still pending. */
appointmentRouter.patch("/:id/cancel", verifyPatient, async (req, res) => {
  const id = assertObjectId(req.params.id, "appointment id");
  const appointment = await Appointment.findOneAndUpdate(
    { _id: id, patientId: req.user!.id, status: "pending" },
    { status: "cancelled", cancelReason: "Cancelled by the patient." },
    { returnDocument: "after" },
  ).lean<AppointmentDoc>();
  if (!appointment) {
    if (await Appointment.exists({ _id: id, patientId: req.user!.id })) throw conflict("Only pending appointments can be cancelled. For a confirmed visit, please contact support.");
    throw notFound("Appointment not found.");
  }
  await releaseSlot(appointment.slotId, appointment._id);
  await Payment.updateMany({ appointmentId: appointment._id, status: "Unpaid" }, { outcome: "cancelled" });
  res.json({ success: true, data: appointment, message: "Appointment cancelled. The slot is open again." });
});

const consultSchema = z.object({
  status: z.enum(["confirmed", "in-progress", "completed"]).optional(),
  attendance: z.enum(["unmarked", "present", "absent"]).optional(),
  diagnosis: z.string().trim().max(500).optional(),
  notes: z.string().trim().max(4000).optional(),
  prescription: z
    .array(
      z.object({
        medicine: z.string().trim().min(1, "Every prescription line needs a medicine name.").max(120),
        dosage: z.string().trim().max(60),
        frequency: z.string().trim().max(60),
        duration: z.string().trim().max(60),
      }),
    )
    .max(20)
    .optional(),
  attachments: z.array(z.object({ label: z.string().trim().min(1).max(80), url: z.url().startsWith("https://") })).max(6).optional(),
});
const STEP: Record<string, number> = { confirmed: 0, "in-progress": 1, completed: 2 };

/** PATCH /api/appointments/:id/consultation — attendance, progress, prescription and notes. */
appointmentRouter.patch("/:id/consultation", verifyOperator, async (req, res) => {
  const body = validate(consultSchema, req.body);
  const appointment = await accessible(String(req.params.id), req.user);
  if (appointment.status === "cancelled" || appointment.status === "pending") throw conflict("This appointment is not confirmed.");

  const update: Record<string, unknown> = { ...body };
  if (body.status && body.status !== appointment.status) {
    if (STEP[body.status] !== STEP[appointment.status] + 1) throw conflict("Progress moves one step at a time: Pending, In-Progress, then Completed.");
    if (body.status === "completed") update.completedAt = new Date();
  }
  if (body.prescription?.length) {
    if (!(body.diagnosis ?? appointment.diagnosis)) throw badRequest("Add a diagnosis before issuing a prescription.");
    if (JSON.stringify(body.prescription) !== JSON.stringify(appointment.prescription)) update.prescribedAt = new Date();
  }
  const data = await Appointment.findOneAndUpdate({ _id: appointment._id, status: appointment.status }, update, { returnDocument: "after" }).lean();
  if (!data) throw conflict("This appointment changed in the meantime. Please reload.");
  res.json({ success: true, data, message: body.status === "completed" && appointment.status !== "completed" ? "Consultation completed." : "Consultation saved." });
});

const reviewSchema = z.object({
  rating: z.coerce.number().int().min(1, "Choose a rating.").max(5),
  comment: z.string().trim().min(10, "Write at least 10 characters.").max(600),
});

/** POST /api/appointments/:id/review — one review per completed consultation. */
appointmentRouter.post("/:id/review", verifyPatient, async (req, res) => {
  const body = validate(reviewSchema, req.body);
  const appointment = await accessible(String(req.params.id), req.user);
  if (appointment.status !== "completed") throw conflict("You can review a specialist after the consultation is completed.");
  if (appointment.isReviewed) throw conflict("You have already reviewed this consultation.");
  await Review.create({
    ...body,
    appointmentId: appointment._id,
    doctorId: appointment.doctorId,
    doctorName: appointment.doctorName,
    patientId: req.user!.id,
    patientName: req.user!.name,
    patientImage: req.user!.image,
  });
  await Appointment.updateOne({ _id: appointment._id }, { isReviewed: true });
  await refreshRating(appointment.doctorId);
  res.status(201).json({ success: true, message: "Thank you. Your feedback is now on the specialist's profile." });
});
