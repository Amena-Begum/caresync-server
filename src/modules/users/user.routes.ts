import { Router } from "express";
import { z } from "zod";
import { verifyJWT, verifyPatient } from "../../middleware/auth.js";
import { Doctor, PUBLIC_DOCTOR } from "../../models/Doctor.js";
import { Slot } from "../../models/Slot.js";
import { User } from "../../models/User.js";
import { assertObjectId, notFound, validate } from "../../utils/http.js";

export const userRouter = Router();
userRouter.use(verifyJWT);

const publicUser = "name email image role phone bio city createdAt";

userRouter.get("/me", async (req, res) => {
  res.json({ success: true, data: await User.findById(req.user!.id).select(publicUser).lean() });
});

const profileSchema = z.object({
  name: z.string().trim().min(2, "Please enter your full name.").max(60),
  phone: z.string().trim().regex(/^(\+?[\d\s-]{8,18})?$/, "Please enter a valid phone number."),
  bio: z.string().trim().max(500, "Keep the bio under 500 characters."),
  city: z.string().trim().max(60),
  image: z.union([z.url().startsWith("https://", "The photo link must start with https://"), z.literal(""), z.null()]),
});

/** PATCH /api/users/me — the My Profile page. Role and status cannot be changed here. */
userRouter.patch("/me", async (req, res) => {
  const body = validate(profileSchema, req.body);
  const image = body.image || null;
  const data = await User.findByIdAndUpdate(req.user!.id, { ...body, image, updatedAt: new Date() }, { returnDocument: "after" }).select(publicUser).lean();
  if (req.user!.role === "operator") {
    const doctor = await Doctor.findOneAndUpdate({ userId: req.user!.id }, { name: body.name, image }).select("_id").lean();
    if (doctor) await Slot.updateMany({ doctorId: doctor._id }, { doctorName: body.name });
  }
  res.json({ success: true, data, message: "Profile updated." });
});

/** Saved specialists (wishlist) */
userRouter.get("/saved", verifyPatient, async (req, res) => {
  const ids = req.user!.doc.savedDoctors ?? [];
  const data = await Doctor.find({ _id: { $in: ids }, ...PUBLIC_DOCTOR }).select("-documents -rejectionReason -bio").lean();
  res.json({ success: true, data, ids: ids.map(String) });
});
userRouter.put("/saved/:doctorId", verifyPatient, async (req, res) => {
  const id = assertObjectId(req.params.doctorId, "doctor id");
  if (!(await Doctor.exists({ _id: id, ...PUBLIC_DOCTOR }))) throw notFound("Specialist not found.");
  await User.updateOne({ _id: req.user!.id }, { $addToSet: { savedDoctors: id } });
  res.json({ success: true, message: "Saved to your specialists." });
});
userRouter.delete("/saved/:doctorId", verifyPatient, async (req, res) => {
  await User.updateOne({ _id: req.user!.id }, { $pull: { savedDoctors: assertObjectId(req.params.doctorId, "doctor id") } });
  res.json({ success: true, message: "Removed from your specialists." });
});
