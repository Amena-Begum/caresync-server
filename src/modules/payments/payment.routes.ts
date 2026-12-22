import express, { Router, type Response } from "express";
import { env } from "../../config/env.js";
import { verifyJWT, verifyPatient } from "../../middleware/auth.js";
import { Appointment, type AppointmentDoc } from "../../models/Appointment.js";
import { Payment, type PaymentDoc } from "../../models/Payment.js";
import { assertObjectId, conflict, notFound } from "../../utils/http.js";
import { confirmPaidBooking, holdSlot, newTransactionId } from "../appointments/booking.service.js";
import { createCheckout, validatePayment } from "./sslcommerz.js";

export const paymentRouter = Router();

/** Records an unpaid transaction, then opens the gateway page for it. */
export async function startCheckout(appointment: AppointmentDoc) {
  const transactionId = newTransactionId();
  const url = await createCheckout(appointment, transactionId);
  await Payment.create({
    transactionId,
    appointmentId: appointment._id,
    appointmentRef: appointment.reference,
    patientId: appointment.patientId,
    patientName: appointment.patientName,
    doctorId: appointment.doctorId,
    doctorName: appointment.doctorName,
    amount: appointment.fee,
  });
  return { url, transactionId };
}

/** GET /api/payments/mine — the patient's payment history. */
paymentRouter.get("/mine", verifyJWT, verifyPatient, async (req, res) => {
  const data = await Payment.find({ patientId: req.user!.id }).sort({ createdAt: -1 }).limit(100).populate("appointmentId", "reference date startTime endTime mode doctorTitle doctorLicense clinicName status").lean();
  res.json({ success: true, data });
});

/** GET /api/payments/by-transaction/:id — what the result page and the PDF receipt show. */
paymentRouter.get("/by-transaction/:transactionId", verifyJWT, async (req, res) => {
  const payment = await Payment.findOne({ transactionId: String(req.params.transactionId) }).lean<PaymentDoc>();
  if (!payment || (String(payment.patientId) !== req.user!.id && req.user!.role !== "admin")) throw notFound("Payment not found.");
  const appointment = await Appointment.findById(payment.appointmentId).lean();
  res.json({ success: true, data: { payment, appointment } });
});

/** POST /api/payments/retry/:appointmentId — pay for a booking whose first payment failed. */
paymentRouter.post("/retry/:appointmentId", verifyJWT, verifyPatient, async (req, res) => {
  const id = assertObjectId(req.params.appointmentId, "appointment id");
  const appointment = await Appointment.findOne({ _id: id, patientId: req.user!.id }).lean<AppointmentDoc>();
  if (!appointment) throw notFound("Appointment not found.");
  if (appointment.status !== "pending") throw conflict("Only a pending appointment can be paid for.");
  await holdSlot(appointment.slotId, appointment._id);
  res.json({ success: true, ...(await startCheckout(appointment)) });
});

// ------------------------------------------------------------------ SSLCommerz callbacks

const form = express.urlencoded({ extended: false });
const goto = (res: Response, page: "success" | "fail" | "cancel", tran?: string, reason?: string) => {
  const query = new URLSearchParams({ ...(tran && { tran }), ...(reason && { reason }) });
  res.redirect(303, `${env.clientUrls()[0]}/payment/${page}?${query}`);
};

/** Validates with the gateway, checks the amount against our own record, then confirms. */
async function settle(body: Record<string, unknown>) {
  const payment = await Payment.findOne({ transactionId: String(body.tran_id ?? "") }).lean<PaymentDoc>();
  if (!payment) return { result: "unknown" as const };
  if (payment.status === "Paid") return { result: payment.outcome === "refund-due" ? ("refund-due" as const) : ("confirmed" as const), payment };
  if (!body.val_id) return { result: "invalid" as const, payment };

  const v = await validatePayment(String(body.val_id));
  const amount = Number(v.currency_amount ?? v.amount);
  const genuine = ["VALID", "VALIDATED"].includes(v.status) && v.tran_id === payment.transactionId && Math.abs(amount - payment.amount) < 1 && (v.currency_type ?? "BDT") === "BDT";
  if (!genuine) return { result: "invalid" as const, payment };
  const result = await confirmPaidBooking(payment, { validationId: v.val_id, bankTransactionId: v.bank_tran_id ?? "", method: v.card_type ?? "" });
  return { result, payment };
}

paymentRouter.post("/success", form, async (req, res) => {
  const tran = String(req.body?.tran_id ?? "");
  try {
    const { result } = await settle(req.body ?? {});
    if (result === "confirmed") return goto(res, "success", tran);
    return goto(res, "fail", tran, result === "refund-due" ? "slot-taken" : "not-verified");
  } catch (err) {
    console.error("Payment confirmation failed:", err);
    return goto(res, "fail", tran, "not-verified");
  }
});

/** Server-to-server notification: confirms the booking even if the patient closed the browser. */
paymentRouter.post("/ipn", form, async (req, res) => {
  const { result } = await settle(req.body ?? {});
  res.json({ success: true, result });
});

async function markUnpaid(tran: string, outcome: "failed" | "cancelled") {
  await Payment.updateOne({ transactionId: tran, status: "Unpaid" }, { outcome });
}

paymentRouter.post("/fail", form, async (req, res) => {
  const tran = String(req.body?.tran_id ?? "");
  await markUnpaid(tran, "failed");
  goto(res, "fail", tran);
});
paymentRouter.post("/cancel", form, async (req, res) => {
  const tran = String(req.body?.tran_id ?? "");
  await markUnpaid(tran, "cancelled");
  goto(res, "cancel", tran);
});
