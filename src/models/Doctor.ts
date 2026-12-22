import { Schema, model, type InferSchemaType, type Types } from "mongoose";

export const VERIFICATION = ["pending", "approved", "rejected"] as const;

const doctorSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, unique: true },
    name: { type: String, required: true, trim: true },
    image: { type: String, default: null },
    title: { type: String, default: "", trim: true },
    department: { type: String, default: "", index: true }, // department slug
    licenseNumber: { type: String, default: "", trim: true },
    documents: [{ _id: false, label: String, url: String }],
    clinicName: { type: String, default: "", trim: true },
    city: { type: String, default: "", trim: true },
    address: { type: String, default: "", trim: true },
    fee: { type: Number, default: 0, min: 0 },
    experienceYears: { type: Number, default: 0, min: 0 },
    qualifications: { type: [String], default: [] },
    conditions: { type: [String], default: [] },
    languages: { type: [String], default: [] },
    bio: { type: String, default: "", trim: true },
    verificationStatus: { type: String, enum: VERIFICATION, default: "pending" },
    rejectionReason: { type: String, default: "" },
    isVerified: { type: Boolean, default: false },
    isSuspended: { type: Boolean, default: false },
    rating: { type: Number, default: 0 },
    reviewCount: { type: Number, default: 0 },
  },
  { collection: "doctors", timestamps: true, versionKey: false },
);
doctorSchema.index({ verificationStatus: 1, isSuspended: 1, department: 1, fee: 1 });
doctorSchema.index({ rating: -1, reviewCount: -1 });

export type DoctorDoc = InferSchemaType<typeof doctorSchema> & { _id: Types.ObjectId };
export const Doctor = model("Doctor", doctorSchema);

/** Only approved, active specialists are ever shown or bookable. */
export const PUBLIC_DOCTOR = { verificationStatus: "approved", isSuspended: false } as const;
/** License papers stay between the doctor and the admins. */
export const HIDE_PRIVATE = { documents: 0, rejectionReason: 0 } as const;
