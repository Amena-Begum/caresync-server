import { Router } from "express";
import { Clinic, Department } from "../../models/Catalog.js";
import { Doctor, PUBLIC_DOCTOR } from "../../models/Doctor.js";
import { Review } from "../../models/Review.js";
import { Slot, freeSlotFilter } from "../../models/Slot.js";
import { upcomingFilter } from "../../utils/time.js";

export const catalogRouter = Router();

/** GET /api/departments — active departments with a live count of their specialists. */
catalogRouter.get("/departments", async (_req, res) => {
  const data = await Department.aggregate([
    { $match: { isActive: true } },
    {
      $lookup: {
        from: "doctors",
        let: { slug: "$slug" },
        pipeline: [
          { $match: { ...PUBLIC_DOCTOR, $expr: { $eq: ["$department", "$$slug"] } } },
          { $group: { _id: null, count: { $sum: 1 }, minFee: { $min: "$fee" } } },
        ],
        as: "stats",
      },
    },
    {
      $project: {
        name: 1, slug: 1, icon: 1, description: 1, conditions: 1, createdAt: 1,
        doctorCount: { $ifNull: [{ $first: "$stats.count" }, 0] },
        minFee: { $ifNull: [{ $first: "$stats.minFee" }, null] },
      },
    },
    { $sort: { createdAt: 1, _id: 1 } },
  ]);
  res.json({ success: true, data });
});

/** GET /api/clinics — partner hospitals, clinics and diagnostic centers. */
catalogRouter.get("/clinics", async (_req, res) => {
  res.json({ success: true, data: await Clinic.find().sort({ kind: -1, name: 1 }).lean() });
});

/** GET /api/home — everything the home page needs in one request. */
catalogRouter.get("/home", async (_req, res) => {
  const [featured, reviews, open, specialists, cities, openSlotCount] = await Promise.all([
    Doctor.find({ ...PUBLIC_DOCTOR, isVerified: true }).sort({ rating: -1, reviewCount: -1 }).limit(4).select("-documents -rejectionReason").lean(),
    Review.find({ rating: { $gte: 4 } }).sort({ createdAt: -1 }).limit(8).select("patientName patientImage doctorName rating comment createdAt").lean(),
    Slot.aggregate([
      { $match: { $and: [upcomingFilter(), freeSlotFilter()] } },
      { $sort: { date: 1, startMin: 1 } },
      // one slot per doctor and day keeps the hero strip varied
      { $group: { _id: { doctorId: "$doctorId", date: "$date" }, slot: { $first: "$$ROOT" } } },
      { $replaceRoot: { newRoot: "$slot" } },
      { $lookup: { from: "doctors", localField: "doctorId", foreignField: "_id", as: "doctor" } },
      { $unwind: "$doctor" },
      { $match: { "doctor.verificationStatus": "approved", "doctor.isSuspended": false } },
      { $sort: { date: 1, startMin: 1 } },
      { $limit: 14 },
      { $project: { date: 1, startTime: 1, endTime: 1, fee: 1, mode: 1, doctorId: 1, doctorName: 1, department: "$doctor.department", image: "$doctor.image", city: "$doctor.city" } },
    ]),
    Doctor.countDocuments(PUBLIC_DOCTOR),
    Doctor.distinct("city", PUBLIC_DOCTOR),
    Slot.countDocuments({ $and: [upcomingFilter(), freeSlotFilter()] }),
  ]);
  res.json({ success: true, data: { featured, reviews, openSlots: open, stats: { specialists, cities, openSlots: openSlotCount } } });
});
