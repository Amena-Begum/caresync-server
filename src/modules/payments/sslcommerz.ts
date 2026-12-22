import { env } from "../../config/env.js";
import type { AppointmentDoc } from "../../models/Appointment.js";
import { HttpError } from "../../utils/http.js";

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  try {
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(20_000) });
    return (await res.json()) as T;
  } catch {
    throw new HttpError(502, "The payment gateway did not answer. Please try again.");
  }
}

/** Opens an SSLCommerz hosted checkout and returns the page the patient is sent to. */
export async function createCheckout(appointment: AppointmentDoc, transactionId: string) {
  const { storeId, storePassword, baseUrl } = env.sslcommerz();
  const callback = (name: string) => `${env.serverUrl()}/api/payments/${name}`;
  const body = new URLSearchParams({
    store_id: storeId,
    store_passwd: storePassword,
    total_amount: appointment.fee.toFixed(2),
    currency: "BDT",
    tran_id: transactionId,
    success_url: callback("success"),
    fail_url: callback("fail"),
    cancel_url: callback("cancel"),
    ipn_url: callback("ipn"),
    product_name: `Consultation with ${appointment.doctorName}`,
    product_category: "Healthcare",
    product_profile: "non-physical-goods",
    shipping_method: "NO",
    num_of_item: "1",
    cus_name: appointment.patientName,
    cus_email: appointment.patientEmail,
    cus_phone: appointment.contactPhone,
    cus_add1: "Dhaka",
    cus_city: "Dhaka",
    cus_postcode: "1200",
    cus_country: "Bangladesh",
  });
  const json = await call<{ status: string; failedreason?: string; GatewayPageURL?: string }>(`${baseUrl}/gwprocess/v4/api.php`, { method: "POST", body });
  if (json.status !== "SUCCESS" || !json.GatewayPageURL) {
    console.error("SSLCommerz init failed:", json.failedreason);
    throw new HttpError(502, "The payment page could not be opened. Please try again.");
  }
  return json.GatewayPageURL;
}

export interface Validation {
  status: string;
  tran_id: string;
  amount: string;
  currency_type?: string;
  currency_amount?: string;
  val_id: string;
  bank_tran_id?: string;
  card_type?: string;
}

/** Asks SSLCommerz itself whether a payment is real. The browser's word is never enough. */
export function validatePayment(validationId: string) {
  const { storeId, storePassword, baseUrl } = env.sslcommerz();
  const query = new URLSearchParams({ val_id: validationId, store_id: storeId, store_passwd: storePassword, format: "json", v: "1" });
  return call<Validation>(`${baseUrl}/validator/api/validationserverAPI.php?${query}`);
}
