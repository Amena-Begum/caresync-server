import { Schema, model, type InferSchemaType, type Types } from "mongoose";

const paymentSchema = new Schema(
  {
    transactionId: { type: String, required: true, unique: true },
    appointmentId: { type: Schema.Types.ObjectId, ref: "Appointment", required: true, index: true },
    appointmentRef: { type: String, required: true },
    patientId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    patientName: { type: String, required: true },
    doctorId: { type: Schema.Types.ObjectId, ref: "Doctor", required: true },
    doctorName: { type: String, required: true },
    amount: { type: Number, required: true },
    currency: { type: String, default: "BDT" },
    gateway: { type: String, default: "SSLCommerz" },
    status: { type: String, enum: ["Paid", "Unpaid"], default: "Unpaid" },
    outcome: { type: String, enum: ["initiated", "paid", "failed", "cancelled", "refund-due"], default: "initiated" },
    validationId: { type: String, default: "" },
    bankTransactionId: { type: String, default: "" },
    method: { type: String, default: "" },
    paidAt: { type: Date, default: null },
  },
  { collection: "payments", timestamps: true, versionKey: false },
);
paymentSchema.index({ status: 1, createdAt: -1 });

export type PaymentDoc = InferSchemaType<typeof paymentSchema> & { _id: Types.ObjectId };
export const Payment = model("Payment", paymentSchema);
