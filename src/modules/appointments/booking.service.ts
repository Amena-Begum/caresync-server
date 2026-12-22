import { randomBytes } from "node:crypto";
import type { Types } from "mongoose";
import { Appointment, type AppointmentDoc } from "../../models/Appointment.js";
import { Payment, type PaymentDoc } from "../../models/Payment.js";
import { Slot, freeSlotFilter, type SlotDoc } from "../../models/Slot.js";
import { conflict } from "../../utils/http.js";
import { isPast } from "../../utils/time.js";

const HOLD_MINUTES = 20;
const TAKEN = "This time slot has just been booked by someone else. Please choose another one.";

export const newReference = () => `CS-${randomBytes(4).toString("hex").toUpperCase()}`;
export const newTransactionId = () => `CSTX${Date.now().toString(36).toUpperCase()}${randomBytes(4).toString("hex").toUpperCase()}`;

/**
 * Technical challenge 2. A booking is refused when the same doctor, date and time already has a
 * confirmed appointment. The slot is then claimed with one atomic update, so of two patients
 * pressing "pay" together only one gets through. The unique index on appointments is the last guard.
 */
export async function holdSlot(slotId: Types.ObjectId | string, appointmentId: Types.ObjectId, patientId?: string) {
  const slot = await Slot.findById(slotId).lean<SlotDoc>();
  if (!slot) throw conflict("This slot is no longer offered. Please choose another one.");
  if (isPast(slot.date, slot.startMin)) throw conflict("This slot has already started. Please choose a later one.");

  const booked = await Appointment.exists({
    doctorId: slot.doctorId,
    date: slot.date,
    startTime: slot.startTime,
    status: { $in: ["confirmed", "in-progress", "completed"] },
    _id: { $ne: appointmentId },
  });
  if (booked) throw conflict(TAKEN);

  const claimed = await Slot.findOneAndUpdate(
    { _id: slot._id, $or: [...freeSlotFilter().$or, { status: "held", appointmentId }] },
    { status: "held", heldUntil: new Date(Date.now() + HOLD_MINUTES * 60_000), appointmentId },
    { returnDocument: "before" },
  ).lean<SlotDoc>();
  if (!claimed && slot.status === "held" && patientId && (await Appointment.exists({ _id: slot.appointmentId, patientId, status: "pending" }))) throw conflict("You are already holding this time. Open My Appointments to finish the payment or cancel it.");
  if (!claimed) throw conflict(slot.status === "held" ? "Another patient is paying for this slot right now. Please choose another one or try again shortly." : TAKEN);

  // An earlier, unpaid booking whose hold ran out loses its place
  if (claimed.status === "held" && claimed.appointmentId && String(claimed.appointmentId) !== String(appointmentId)) {
    await Appointment.updateOne({ _id: claimed.appointmentId, status: "pending" }, { status: "cancelled", cancelReason: "Payment was not completed in time." });
  }
  return slot;
}

export async function releaseSlot(slotId: Types.ObjectId, appointmentId: Types.ObjectId) {
  await Slot.updateOne({ _id: slotId, appointmentId, status: "held" }, { status: "available", heldUntil: null, appointmentId: null });
}

export interface PaidDetails {
  validationId: string;
  bankTransactionId: string;
  method: string;
}

/**
 * Turns a gateway-validated payment into a confirmed appointment. The browser redirect and the
 * gateway's server notification can both call this, so it is safe to run twice.
 */
export async function confirmPaidBooking(payment: PaymentDoc, details: PaidDetails): Promise<"confirmed" | "refund-due"> {
  await Payment.updateOne({ _id: payment._id, status: "Unpaid" }, { ...details, status: "Paid", outcome: "paid", paidAt: new Date() });

  const appointment = await Appointment.findById(payment.appointmentId).lean<AppointmentDoc>();
  if (!appointment) return refundDue(payment);
  if (["confirmed", "in-progress", "completed"].includes(appointment.status)) {
    // A second successful payment for an appointment that is already paid must be returned
    const other = await Payment.exists({ appointmentId: appointment._id, _id: { $ne: payment._id }, outcome: "paid" });
    return other && payment.outcome !== "paid" ? refundDue(payment) : "confirmed";
  }

  // The hold may have run out while the patient was paying: take the slot only if it is still free
  const slot = await Slot.findOneAndUpdate(
    { _id: appointment.slotId, $or: [...freeSlotFilter().$or, { status: "held", appointmentId: appointment._id }, { status: "booked", appointmentId: appointment._id }] },
    { status: "booked", heldUntil: null, appointmentId: appointment._id },
  ).lean();
  if (!slot) return refundDue(payment, appointment._id);

  try {
    await Appointment.updateOne(
      { _id: appointment._id },
      {
        status: "confirmed",
        paymentStatus: "Paid",
        slotLocked: true,
        cancelReason: "",
        meetingUrl: appointment.mode === "Online" ? `https://meet.jit.si/CareSync-${randomBytes(9).toString("base64url")}` : "",
      },
    );
  } catch (err) {
    if ((err as { code?: number }).code === 11000) return refundDue(payment, appointment._id);
    throw err;
  }
  return "confirmed";
}

async function refundDue(payment: PaymentDoc, appointmentId?: Types.ObjectId): Promise<"refund-due"> {
  await Payment.updateOne({ _id: payment._id }, { outcome: "refund-due" });
  if (appointmentId) {
    await Appointment.updateOne({ _id: appointmentId }, { status: "cancelled", paymentStatus: "Paid", cancelReason: "The slot was taken before the payment arrived. A refund is due." });
  }
  return "refund-due";
}
