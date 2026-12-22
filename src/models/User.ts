import { Schema, model, type InferSchemaType, type Types } from "mongoose";

export const ROLES = ["patient", "operator", "admin"] as const;
export type Role = (typeof ROLES)[number];

// Better Auth owns this collection ("users") and creates the documents at sign-up. The API reads
// it and updates only the profile fields below, so versionKey and timestamps stay off.
const userSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, lowercase: true, trim: true },
    emailVerified: { type: Boolean, default: false },
    image: { type: String, default: null },
    role: { type: String, enum: ROLES, default: "patient" },
    isSuspended: { type: Boolean, default: false },
    phone: { type: String, default: "", trim: true },
    bio: { type: String, default: "", trim: true },
    city: { type: String, default: "", trim: true },
    savedDoctors: [{ type: Schema.Types.ObjectId, ref: "Doctor" }],
    createdAt: { type: Date, default: () => new Date() },
    updatedAt: { type: Date, default: () => new Date() },
  },
  { collection: "users", versionKey: false, timestamps: false },
);
userSchema.index({ role: 1, createdAt: -1 });

export type UserDoc = InferSchemaType<typeof userSchema> & { _id: Types.ObjectId };
export const User = model("User", userSchema);
