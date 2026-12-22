# CareSync API (Server)

REST API for **CareSync**, a telehealth and specialist booking platform. It handles doctors, slots, bookings, SSLCommerz payments, consultations, analytics and the AI Health Assistant.

- **Live API:** https://caresync-telehealth-api.vercel.app
- **Live website:** https://caresync-telehealth.vercel.app
- **Server repository:** https://github.com/Amena-Begum/caresync-server
- **Client repository:** https://github.com/Amena-Begum/caresync-client

## Test credentials

| Role | Email | Password |
| --- | --- | --- |
| Admin | `admin@caresync.com` | `Admin@1234` |
| Doctor / Operator | `doctor@caresync.com` | `Doctor@1234` |
| Patient | `patient@caresync.com` | `Patient@1234` |

## Technical challenges

1. **Aggregation pipeline.** `GET /api/analytics/operator` uses `$match`, `$group` and `$project` for total revenue, monthly appointment volume and average patient rating of the logged-in doctor.
2. **Double-booking prevention.** The doctor, date and time are checked before a booking is saved, the slot is claimed atomically, and a partial unique index (`no_double_booking`) refuses a second active booking even when two requests arrive together. The loser gets a clean `409`.
3. **Role-based token middleware.** Private routes verify a short-lived JWT (signature, issuer, audience, expiry) and load the role from MongoDB. Missing or invalid tokens get `401`, wrong roles and suspended accounts get `403`.
4. **Compound query.** `GET /api/doctors` combines search, department, location, min/max fee and visit type with sorting and server-side `.skip()` / `.limit()` pagination.

## Endpoints

| Area | Routes |
| --- | --- |
| Public | `GET /api/home`, `/api/departments`, `/api/clinics`, `/api/doctors`, `/api/doctors/:id`, `POST /api/contact`, `POST /api/ai/chat` |
| Slots (doctor) | `GET, POST /api/slots`, `PATCH, DELETE /api/slots/:id` |
| Appointments | `POST /api/appointments`, `GET /mine`, `GET /queue`, `GET /:id`, `PATCH /:id/cancel`, `PATCH /:id/consultation`, `POST /:id/review` |
| Payments | `GET /api/payments/mine`, `POST /retry/:appointmentId`, SSLCommerz callbacks `POST /success`, `/fail`, `/cancel`, `/ipn` |
| Analytics | `GET /api/analytics/operator`, `GET /api/admin/analytics` |
| Admin | `/api/admin/doctors`, `/users`, `/departments`, `/appointments`, `/transactions`, `/tickets` |
| Profile | `GET, PATCH /api/users/me`, `/api/users/saved`, `GET, PUT /api/doctors/me` |

Payments are confirmed only after the server validates them with SSLCommerz and compares amount and currency. A slot is held for 20 minutes while the patient pays.

## Technology

Express 5, TypeScript, MongoDB Atlas with Mongoose, Zod, jose, SSLCommerz Sandbox, Google Gemini. Code is organised by module in `src/modules`.

## Local setup

```bash
git clone https://github.com/Amena-Begum/caresync-server.git
cd caresync-server
npm install
cp .env.example .env   # fill in the values
npm run seed           # demo data. Clears the database named in DB_NAME first
npm run dev            # http://localhost:5000
npm test               # needs the API running
```

`JWT_SECRET`, `MONGODB_URI` and `DB_NAME` must match the client. All secrets stay in environment variables; see `.env.example` for the list.
