import { Schema, model, type InferSchemaType, type Types } from "mongoose";

export const MODES = ["In-Person", "Online"] as const;

const slotSchema = new Schema(
  {
    doctorId: { type: Schema.Types.ObjectId, ref: "Doctor", required: true },
    doctorName: { type: String, required: true },
    clinicName: { type: String, default: "" },
    date: { type: String, required: true },
    startTime: { type: String, required: true },
    endTime: { type: String, required: true },
    startMin: { type: Number, required: true },
    endMin: { type: Number, required: true },
    fee: { type: Number, required: true, min: 0 },
    mode: { type: String, enum: MODES, required: true },
    // held: a patient is on the payment page; the hold expires by itself
    status: { type: String, enum: ["available", "held", "booked"], default: "available" },
    heldUntil: { type: Date, default: null },
    appointmentId: { type: Schema.Types.ObjectId, ref: "Appointment", default: null },
  },
  { collection: "slots", timestamps: true, versionKey: false },
);
slotSchema.index({ doctorId: 1, date: 1, startTime: 1 }, { unique: true });
slotSchema.index({ date: 1, startMin: 1, status: 1 });

export type SlotDoc = InferSchemaType<typeof slotSchema> & { _id: Types.ObjectId };
export const Slot = model("Slot", slotSchema);

/** A slot is free when nobody booked it and no payment hold is still running. */
export const freeSlotFilter = (now = new Date()) => ({ $or: [{ status: "available" as const }, { status: "held" as const, heldUntil: { $lt: now } }] });
