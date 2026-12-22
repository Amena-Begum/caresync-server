import { Usage } from "../models/Catalog.js";
import { HttpError } from "./http.js";

/** Fixed-window limit kept in MongoDB, because serverless instances do not share memory. */
export async function rateLimit(name: string, max: number, windowMinutes: number, message: string) {
  const size = windowMinutes * 60_000;
  const window = Math.floor(Date.now() / size);
  const usage = await Usage.findOneAndUpdate(
    { key: `${name}:${window}` },
    { $inc: { count: 1 }, $setOnInsert: { expiresAt: new Date((window + 1) * size) } },
    { upsert: true, returnDocument: "after" },
  ).lean();
  if ((usage?.count ?? 0) > max) throw new HttpError(429, message);
}
