import "dotenv/config";

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

const trimSlash = (url: string) => url.trim().replace(/\/$/, "");

// Read lazily so a missing optional value never crashes the whole API on cold start.
export const env = {
  port: () => Number(process.env.PORT) || 5000,
  clientUrls: () => (process.env.CLIENT_URL ?? "http://localhost:3000").split(",").map(trimSlash).filter(Boolean),
  serverUrl: () => trimSlash(process.env.SERVER_URL ?? "http://localhost:5000"),
  mongoUri: () => required("MONGODB_URI"),
  dbName: () => process.env.DB_NAME || "caresync",
  jwtSecret: () => new TextEncoder().encode(required("JWT_SECRET")),
  geminiKey: () => process.env.GEMINI_API_KEY || "",
  sslcommerz: () => ({
    storeId: required("SSLCZ_STORE_ID"),
    storePassword: required("SSLCZ_STORE_PASSWORD"),
    baseUrl: process.env.SSLCZ_IS_LIVE === "true" ? "https://securepay.sslcommerz.com" : "https://sandbox.sslcommerz.com",
  }),
};

export const JWT_ISSUER = "caresync-client";
export const JWT_AUDIENCE = "caresync-api";
