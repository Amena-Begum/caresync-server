import type { AuthUser } from "../../middleware/auth.js";
import { Doctor, type DoctorDoc } from "../../models/Doctor.js";

/**
 * The doctor record behind a signed-in operator. Someone who joined with Google, or was promoted
 * by an admin, has none yet, so an empty pending profile is created on first use.
 */
export async function ownDoctor(user: AuthUser): Promise<DoctorDoc> {
  const doctor = await Doctor.findOneAndUpdate(
    { userId: user.id },
    { $setOnInsert: { userId: user.id, name: user.name, image: user.image } },
    { upsert: true, returnDocument: "after", setDefaultsOnInsert: true },
  ).lean<DoctorDoc>();
  return doctor!;
}
