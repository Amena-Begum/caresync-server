import { Schema, Types, model } from "mongoose";
import { Doctor } from "./Doctor.js";

const reviewSchema = new Schema(
  {
    appointmentId: { type: Schema.Types.ObjectId, ref: "Appointment", required: true, unique: true },
    doctorId: { type: Schema.Types.ObjectId, ref: "Doctor", required: true, index: true },
    doctorName: { type: String, required: true },
    patientId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    patientName: { type: String, required: true },
    patientImage: { type: String, default: null },
    rating: { type: Number, required: true, min: 1, max: 5 },
    comment: { type: String, required: true, trim: true },
  },
  { collection: "reviews", timestamps: true, versionKey: false },
);
export const Review = model("Review", reviewSchema);

export async function refreshRating(doctorId: Types.ObjectId | string) {
  const id = new Types.ObjectId(String(doctorId));
  const [agg] = await Review.aggregate<{ avg: number; count: number }>([
    { $match: { doctorId: id } },
    { $group: { _id: null, avg: { $avg: "$rating" }, count: { $sum: 1 } } },
  ]);
  await Doctor.updateOne({ _id: id }, { rating: Math.round((agg?.avg ?? 0) * 10) / 10, reviewCount: agg?.count ?? 0 });
}
