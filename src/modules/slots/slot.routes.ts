import { Router } from "express";
import { z } from "zod";
import { verifyJWT, verifyOperator } from "../../middleware/auth.js";
import type { DoctorDoc } from "../../models/Doctor.js";
import { MODES, Slot, freeSlotFilter } from "../../models/Slot.js";
import { assertObjectId, badRequest, conflict, forbidden, notFound, validate } from "../../utils/http.js";
import { dhakaNow, isPast, toMinutes } from "../../utils/time.js";
import { ownDoctor } from "../doctors/own-doctor.js";

export const slotRouter = Router();
slotRouter.use(verifyJWT, verifyOperator);

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use a valid time.");
const slotSchema = z
  .object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a valid date.").refine((d) => !Number.isNaN(Date.parse(d)), "Choose a valid date."),
    startTime: time,
    endTime: time,
    fee: z.coerce.number().min(100, "The fee must be at least ৳100.").max(20000, "The fee looks too high."),
    mode: z.enum(MODES, "Choose In-Person or Online."),
  })
  .refine((s) => toMinutes(s.endTime) - toMinutes(s.startTime) >= 10, { message: "The end time must be at least 10 minutes after the start.", path: ["endTime"] })
  .refine((s) => toMinutes(s.endTime) - toMinutes(s.startTime) <= 180, { message: "A single slot cannot be longer than 3 hours.", path: ["endTime"] })
  .refine((s) => !isPast(s.date, toMinutes(s.startTime)), { message: "This time has already passed.", path: ["startTime"] });

type SlotInput = z.infer<typeof slotSchema>;

/** Two slots collide when they overlap at all, not only when they start together. */
function overlapping(doctorId: DoctorDoc["_id"], s: SlotInput, exceptId?: string) {
  return Slot.findOne({
    doctorId,
    date: s.date,
    startMin: { $lt: toMinutes(s.endTime) },
    endMin: { $gt: toMinutes(s.startTime) },
    ...(exceptId && { _id: { $ne: exceptId } }),
  })
    .sort({ _id: 1 })
    .lean();
}

const clash = (s: { startTime: string; endTime: string }) => conflict(`You already have a slot from ${s.startTime} to ${s.endTime} on this day. Pick a time that does not overlap.`);

/** GET /api/slots?scope=upcoming|past */
slotRouter.get("/", async (req, res) => {
  const me = await ownDoctor(req.user!);
  const today = dhakaNow().date;
  const past = req.query.scope === "past";
  const slots = await Slot.find({ doctorId: me._id, date: past ? { $lt: today } : { $gte: today } })
    .sort(past ? { date: -1, startMin: -1 } : { date: 1, startMin: 1 })
    .limit(200)
    .lean();
  const now = Date.now();
  res.json({ success: true, data: slots.map((s) => (s.status === "held" && (s.heldUntil?.getTime() ?? 0) < now ? { ...s, status: "available" } : s)) });
});

/**
 * POST /api/slots — only date, times, fee and mode come from the form. The doctor id, doctor name
 * and clinic are taken from the account behind the token, never from the request body.
 */
slotRouter.post("/", async (req, res) => {
  const body = validate(slotSchema, req.body);
  const me = await ownDoctor(req.user!);
  if (me.verificationStatus !== "approved") throw forbidden("Your profile has to be approved by an admin before you can open slots.");
  const existing = await overlapping(me._id, body);
  if (existing) throw clash(existing);

  const slot = await Slot.create({
    ...body,
    startMin: toMinutes(body.startTime),
    endMin: toMinutes(body.endTime),
    doctorId: me._id,
    doctorName: me.name,
    clinicName: me.clinicName,
  });
  // Two requests at the same moment can both pass the first check. The older one wins.
  const other = await overlapping(me._id, body, String(slot._id));
  if (other && String(other._id) < String(slot._id)) {
    await slot.deleteOne();
    throw clash(other);
  }
  res.status(201).json({ success: true, data: slot, message: "Slot opened for booking." });
});

async function editable(doctorId: DoctorDoc["_id"], id: string) {
  const slot = await Slot.findOne({ _id: id, doctorId }).lean();
  if (!slot) throw notFound("Slot not found.");
  if (slot.status === "booked") throw conflict("A patient has booked this slot, so it can no longer be changed.");
  if (slot.status === "held" && (slot.heldUntil?.getTime() ?? 0) > Date.now()) throw conflict("A patient is paying for this slot right now. Try again in a few minutes.");
}

slotRouter.patch("/:id", async (req, res) => {
  const id = assertObjectId(req.params.id, "slot id");
  const body = validate(slotSchema, req.body);
  const me = await ownDoctor(req.user!);
  await editable(me._id, id);
  const existing = await overlapping(me._id, body, id);
  if (existing) throw clash(existing);
  const slot = await Slot.findOneAndUpdate(
    { _id: id, doctorId: me._id, ...freeSlotFilter() },
    { ...body, startMin: toMinutes(body.startTime), endMin: toMinutes(body.endTime), status: "available", heldUntil: null, appointmentId: null },
    { returnDocument: "after" },
  ).lean();
  if (!slot) throw conflict("A patient has just taken this slot.");
  res.json({ success: true, data: slot, message: "Slot updated." });
});

slotRouter.delete("/:id", async (req, res) => {
  const id = assertObjectId(req.params.id, "slot id");
  const me = await ownDoctor(req.user!);
  await editable(me._id, id);
  const gone = await Slot.findOneAndDelete({ _id: id, doctorId: me._id, ...freeSlotFilter() });
  if (!gone) throw badRequest("A patient has just taken this slot.");
  res.json({ success: true, message: "Slot removed." });
});
