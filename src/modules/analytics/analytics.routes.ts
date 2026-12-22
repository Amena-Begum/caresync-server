import { Router } from "express";
import type { Types } from "mongoose";
import { verifyJWT, verifyOperator } from "../../middleware/auth.js";
import { Appointment } from "../../models/Appointment.js";
import { Review } from "../../models/Review.js";
import { ownDoctor } from "../doctors/own-doctor.js";

export const analyticsRouter = Router();

async function operatorStats(doctorId: Types.ObjectId) {
  const [volume, ratings] = await Promise.all([
    Appointment.aggregate([
      { $match: { doctorId, paymentStatus: "Paid", status: { $ne: "cancelled" } } },
      {
        $facet: {
          totals: [
            { $group: { _id: "$doctorId", appointments: { $sum: 1 }, revenue: { $sum: "$fee" }, completed: { $sum: { $cond: [{ $eq: ["$status", "completed"] }, 1, 0] } }, patients: { $addToSet: "$patientId" } } },
            { $project: { _id: 0, appointments: 1, revenue: 1, completed: 1, patients: { $size: "$patients" } } },
          ],
          monthly: [
            { $group: { _id: { $substrBytes: ["$date", 0, 7] }, appointments: { $sum: 1 }, revenue: { $sum: "$fee" } } },
            { $project: { _id: 0, month: "$_id", appointments: 1, revenue: 1 } },
            { $sort: { month: 1 } },
          ],
          byMode: [{ $group: { _id: "$mode", count: { $sum: 1 }, revenue: { $sum: "$fee" } } }, { $project: { _id: 0, mode: "$_id", count: 1, revenue: 1 } }, { $sort: { mode: 1 } }],
          byStatus: [{ $group: { _id: "$status", count: { $sum: 1 } } }, { $project: { _id: 0, status: "$_id", count: 1 } }],
        },
      },
    ]),
    Review.aggregate([
      { $match: { doctorId } },
      { $group: { _id: "$rating", count: { $sum: 1 } } },
      { $group: { _id: null, count: { $sum: "$count" }, sum: { $sum: { $multiply: ["$_id", "$count"] } }, spread: { $push: { rating: "$_id", count: "$count" } } } },
      { $project: { _id: 0, count: 1, spread: 1, average: { $round: [{ $divide: ["$sum", "$count"] }, 2] } } },
    ]),
  ]);
  return {
    totals: volume[0]?.totals[0] ?? { appointments: 0, revenue: 0, completed: 0, patients: 0 },
    monthly: volume[0]?.monthly ?? [],
    byMode: volume[0]?.byMode ?? [],
    byStatus: volume[0]?.byStatus ?? [],
    rating: ratings[0] ?? { average: 0, count: 0, spread: [] },
  };
}

/** Technical challenge 1. GET /api/analytics/operator — revenue, monthly volume and ratings. */
analyticsRouter.get("/operator", verifyJWT, verifyOperator, async (req, res) => {
  const me = await ownDoctor(req.user!);
  const feedback = await Review.find({ doctorId: me._id }).sort({ createdAt: -1 }).limit(5).select("patientName rating comment createdAt").lean();
  res.json({
    success: true,
    data: { ...(await operatorStats(me._id)), feedback, doctor: { name: me.name, verificationStatus: me.verificationStatus, isVerified: me.isVerified, rejectionReason: me.rejectionReason } },
  });
});
