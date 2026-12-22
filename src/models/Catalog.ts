import { Schema, model } from "mongoose";

const departmentSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, unique: true },
    slug: { type: String, required: true, unique: true },
    icon: { type: String, default: "stethoscope" },
    description: { type: String, required: true, trim: true },
    conditions: { type: [String], default: [] },
    isActive: { type: Boolean, default: true },
  },
  { collection: "departments", timestamps: true, versionKey: false },
);
export const Department = model("Department", departmentSchema);

const clinicSchema = new Schema(
  {
    name: { type: String, required: true },
    kind: { type: String, enum: ["Hospital", "Clinic", "Diagnostic Center"], required: true },
    city: { type: String, required: true },
    address: { type: String, required: true },
    phone: { type: String, required: true },
    hours: { type: String, required: true },
    departments: { type: [String], default: [] },
    services: { type: [String], default: [] },
  },
  { collection: "clinics", versionKey: false },
);
export const Clinic = model("Clinic", clinicSchema);

const ticketSchema = new Schema(
  {
    ticketNumber: { type: String, required: true, unique: true },
    name: String,
    email: String,
    subject: String,
    message: String,
    status: { type: String, enum: ["open", "resolved"], default: "open" },
  },
  { collection: "tickets", timestamps: true, versionKey: false },
);
export const Ticket = model("Ticket", ticketSchema);

/** Counts requests per visitor for the AI assistant; Mongo removes old windows itself. */
const usageSchema = new Schema({ key: { type: String, unique: true }, count: Number, expiresAt: Date }, { collection: "ai_usage", versionKey: false });
usageSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
export const Usage = model("Usage", usageSchema);
