import { Router } from "express";
import { z } from "zod";
import { attachUserIfPresent } from "../../middleware/auth.js";
import { Department } from "../../models/Catalog.js";
import { Doctor, PUBLIC_DOCTOR } from "../../models/Doctor.js";
import { HttpError, validate } from "../../utils/http.js";
import { rateLimit } from "../../utils/rate-limit.js";
import { askAssistant, hasRedFlag, type Triage } from "./assistant.service.js";

export const aiRouter = Router();

const schema = z.object({
  messages: z
    .array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().trim().min(1).max(2000) }))
    .min(1)
    .max(24)
    .refine((m) => m[m.length - 1].role === "user", "The last message must come from you."),
});

export const DISCLAIMER = "This is general guidance from an AI, not a diagnosis. It does not replace professional medical advice.";

/** POST /api/ai/chat — triage reply, recommended department and matching CareSync specialists. */
aiRouter.post("/chat", attachUserIfPresent, async (req, res) => {
  const { messages } = validate(schema, req.body);
  await rateLimit(`ai:${req.user?.id ?? req.ip}`, 25, 15, "You have asked a lot of questions in a short time. Please take a break for a few minutes.");

  const flagged = hasRedFlag(messages[messages.length - 1].content);
  let triage: Triage;
  try {
    triage = await askAssistant(messages);
  } catch (err) {
    console.error("AI assistant failed:", (err as Error).message);
    if (!flagged) throw new HttpError(503, "The AI assistant is busy right now. Please try again in a moment, or browse the departments.");
    triage = { reply: "What you describe can be serious. Please call 999 or go to the nearest emergency department now. Do not wait for an online appointment.", department: null, urgency: "emergency", suggestions: [] };
  }
  if (flagged) triage.urgency = "emergency";

  const [department, doctors] = triage.department
    ? await Promise.all([
        Department.findOne({ slug: triage.department }).select("name slug icon").lean(),
        Doctor.find({ ...PUBLIC_DOCTOR, department: triage.department }).sort({ rating: -1, reviewCount: -1 }).limit(3).select("name title image fee rating reviewCount city clinicName isVerified department").lean(),
      ])
    : [null, []];
  res.json({ success: true, data: { ...triage, department, doctors, disclaimer: DISCLAIMER } });
});
