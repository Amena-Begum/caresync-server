import { Schema, model, type InferSchemaType, type Types } from "mongoose";

export const APPOINTMENT_STATUS = ["pending", "confirmed", "in-progress", "completed", "cancelled"] as const;
export type AppointmentStatus = (typeof APPOINTMENT_STATUS)[number];

const appointmentSchema = new Schema(
  {
    reference: { type: String, required: true, unique: true },
    patientId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    patientName: { type: String, required: true },
    patientEmail: { type: String, required: true },
    contactPhone: { type: String, required: true },
    doctorId: { type: Schema.Types.ObjectId, ref: "Doctor", required: true },
    doctorName: { type: String, required: true },
    doctorTitle: { type: String, default: "" },
    doctorLicense: { type: String, default: "" },
    department: { type: String, default: "" },
    clinicName: { type: String, default: "" },
    slotId: { type: Schema.Types.ObjectId, ref: "Slot", required: true },
    date: { type: String, required: true },
    startTime: { type: String, required: true },
    endTime: { type: String, required: true },
    mode: { type: String, required: true },
    fee: { type: Number, required: true },
    symptoms: { type: String, required: true },
    medicalHistory: { type: String, default: "" },
    status: { type: String, enum: APPOINTMENT_STATUS, default: "pending" },
    paymentStatus: { type: String, enum: ["Unpaid", "Paid"], default: "Unpaid" },
    // true from the moment payment is confirmed; backs the unique index that stops double booking
    slotLocked: { type: Boolean, default: false },
    meetingUrl: { type: String, default: "" },
    attendance: { type: String, enum: ["unmarked", "present", "absent"], default: "unmarked" },
    diagnosis: { type: String, default: "" },
    prescription: [{ _id: false, medicine: String, dosage: String, frequency: String, duration: String }],
    prescribedAt: { type: Date, default: null },
    notes: { type: String, default: "" },
    attachments: [{ _id: false, label: String, url: String }],
    cancelReason: { type: String, default: "" },
    isReviewed: { type: Boolean, default: false },
    completedAt: { type: Date, default: null },
  },
  { collection: "appointments", timestamps: true, versionKey: false },
);
appointmentSchema.index({ doctorId: 1, date: 1, startTime: 1 }, { unique: true, partialFilterExpression: { slotLocked: true }, name: "no_double_booking" });
appointmentSchema.index({ patientId: 1, createdAt: -1 });
appointmentSchema.index({ doctorId: 1, status: 1, date: 1 });

export type AppointmentDoc = InferSchemaType<typeof appointmentSchema> & { _id: Types.ObjectId };
export const Appointment = model("Appointment", appointmentSchema);
