import { randomInt } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { Ticket } from "../../models/Catalog.js";
import { rateLimit } from "../../utils/rate-limit.js";
import { validate } from "../../utils/http.js";

export const supportRouter = Router();

const schema = z.object({
  name: z.string().trim().min(2, "Please enter your name.").max(60),
  email: z.email("Please enter a valid email address."),
  subject: z.string().trim().min(3, "Please enter a subject.").max(120),
  message: z.string().trim().min(15, "Write at least 15 characters so we can help.").max(2000),
});

/** POST /api/contact — opens a support ticket. */
supportRouter.post("/", async (req, res) => {
  const body = validate(schema, req.body);
  await rateLimit(`contact:${req.ip}`, 5, 60, "You have sent several messages already. Please wait an hour or call the hotline.");
  const ticket = await Ticket.create({ ...body, ticketNumber: `CST-${randomInt(100000, 999999)}` });
  res.status(201).json({ success: true, ticketNumber: ticket.ticketNumber, message: `Ticket ${ticket.ticketNumber} opened.` });
});
