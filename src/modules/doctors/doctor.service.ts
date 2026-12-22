import type { PipelineStage } from "mongoose";
import { z } from "zod";
import { Doctor, PUBLIC_DOCTOR } from "../../models/Doctor.js";
import { MODES } from "../../models/Slot.js";
import { escapeRegex, pageParams, validate } from "../../utils/http.js";
import { upcomingFilter } from "../../utils/time.js";

const num = z.preprocess((v) => (v === "" || v === undefined ? undefined : Number(v)), z.number().min(0).optional());

const querySchema = z.object({
  search: z.string().trim().max(80).optional(),
  department: z.string().trim().max(60).optional(),
  location: z.string().trim().max(60).optional(),
  minFee: num,
  maxFee: num,
  mode: z.enum(MODES).optional().catch(undefined),
  sort: z.enum(["rating", "fee-asc", "fee-desc", "experience"]).catch("rating"),
});

const SORTS: Record<string, Record<string, 1 | -1>> = {
  rating: { rating: -1, reviewCount: -1, _id: 1 },
  "fee-asc": { fee: 1, _id: 1 },
  "fee-desc": { fee: -1, _id: 1 },
  experience: { experienceYears: -1, _id: 1 },
};

/** Technical challenge 4: compound filters, sorting and server-side skip/limit pagination. */
export async function searchDoctors(query: Record<string, unknown>) {
  const q = validate(querySchema, query);
  const { page, limit, skip } = pageParams(query, 6, 24);

  const filter: Record<string, unknown> = { ...PUBLIC_DOCTOR };
  const and: Record<string, unknown>[] = [];
  if (q.department) filter.department = q.department;
  if (q.location) {
    const rx = new RegExp(escapeRegex(q.location), "i");
    and.push({ $or: [{ city: rx }, { address: rx }] });
  }
  if (q.minFee !== undefined || q.maxFee !== undefined) {
    filter.fee = { ...(q.minFee !== undefined && { $gte: q.minFee }), ...(q.maxFee !== undefined && { $lte: q.maxFee }) };
  }
  // every word has to match somewhere, so "cardiologist dhaka" works in one box
  for (const word of (q.search ?? "").split(/\s+/).filter(Boolean).slice(0, 6)) {
    const rx = new RegExp(escapeRegex(word), "i");
    and.push({ $or: ["name", "title", "department", "conditions", "clinicName", "city", "qualifications"].map((f) => ({ [f]: rx })) });
  }
  if (and.length) filter.$and = and;

  const openSlots: PipelineStage.Lookup = {
    $lookup: {
      from: "slots",
      let: { id: "$_id" },
      pipeline: [
        {
          $match: {
            $expr: { $eq: ["$doctorId", "$$id"] },
            $and: [upcomingFilter(), { $or: [{ status: "available" }, { status: "held", heldUntil: { $lt: new Date() } }] }],
            ...(q.mode && { mode: q.mode }),
          },
        },
        { $sort: { date: 1, startMin: 1 } },
        { $project: { date: 1, startTime: 1, mode: 1, fee: 1 } },
      ],
      as: "open",
    },
  };
  const shape: PipelineStage[] = [
    { $addFields: { nextSlot: { $first: "$open" }, openSlotCount: { $size: "$open" } } },
    { $project: { open: 0, documents: 0, rejectionReason: 0, bio: 0 } },
  ];

  // Filtering by mode depends on slots, so that lookup has to run before paging. Otherwise it only runs for one page.
  const paged: PipelineStage[] = [{ $sort: SORTS[q.sort] }, { $skip: skip }, { $limit: limit }];
  if (q.mode) {
    const base: PipelineStage[] = [{ $match: filter }, openSlots, { $match: { "open.0": { $exists: true } } }];
    const [items, count] = await Promise.all([
      Doctor.aggregate([...base, ...paged, ...shape]),
      Doctor.aggregate<{ n: number }>([...base, { $count: "n" }]),
    ]);
    return { items, page, limit, total: count[0]?.n ?? 0 };
  }
  const [items, total] = await Promise.all([Doctor.aggregate([{ $match: filter }, ...paged, openSlots, ...shape]), Doctor.countDocuments(filter)]);
  return { items, page, limit, total };
}
