import cors from "cors";
import express, { type RequestHandler } from "express";
import { connectDB } from "./config/db.js";
import { env } from "./config/env.js";
import { errorHandler, notFoundHandler } from "./middleware/error.js";
import { adminRouter } from "./modules/admin/admin.routes.js";
import { aiRouter } from "./modules/ai/ai.routes.js";
import { analyticsRouter } from "./modules/analytics/analytics.routes.js";
import { appointmentRouter } from "./modules/appointments/appointment.routes.js";
import { catalogRouter } from "./modules/catalog/catalog.routes.js";
import { doctorRouter } from "./modules/doctors/doctor.routes.js";
import { paymentRouter } from "./modules/payments/payment.routes.js";
import { slotRouter } from "./modules/slots/slot.routes.js";
import { supportRouter } from "./modules/support/support.routes.js";
import { userRouter } from "./modules/users/user.routes.js";

const withDatabase: RequestHandler = async (_req, _res, next) => {
  await connectDB();
  next();
};

export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1);
  app.use((_req, res, next) => {
    res.set({ "X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY", "Referrer-Policy": "no-referrer" });
    next();
  });

  const allowed = env.clientUrls();
  app.use(
    cors({
      origin(origin, callback) {
        // Server-to-server calls (Next.js server components, SSLCommerz) send no Origin header
        if (!origin || allowed.includes(origin.replace(/\/$/, ""))) return callback(null, true);
        callback(null, false);
      },
      credentials: true,
      methods: ["GET", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"],
      allowedHeaders: ["Content-Type", "Authorization"],
    }),
  );

  app.get("/", (_req, res) => {
    res.json({ success: true, name: "CareSync API", status: "running", docs: "See the README for every endpoint." });
  });
  app.get("/api/health", (_req, res) => {
    res.json({ success: true, status: "ok", time: new Date().toISOString() });
  });

  app.use(express.json({ limit: "1mb" }));
  app.use("/api", withDatabase);

  app.use("/api/doctors", doctorRouter);
  app.use("/api/slots", slotRouter);
  app.use("/api/appointments", appointmentRouter);
  app.use("/api/payments", paymentRouter);
  app.use("/api/analytics", analyticsRouter);
  app.use("/api/ai", aiRouter);
  app.use("/api/users", userRouter);
  app.use("/api/admin", adminRouter);
  app.use("/api/contact", supportRouter);
  app.use("/api", catalogRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
