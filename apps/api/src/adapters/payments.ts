import { AppError, type PaymentProvider } from "@app/core";

/**
 * Placeholder for the local payment provider. Implement the three methods against the
 * provider's API; nothing else in the codebase needs to change.
 */
export function localPaymentProvider(env: Env): PaymentProvider {
  void env.PAYMENT_API_KEY;
  return {
    id: "local",
    async createCheckout() {
      throw new AppError("internal", "payment provider not configured");
    },
    async parseWebhook() {
      throw new AppError("bad_request", "payment provider not configured");
    },
    async payout() {
      throw new AppError("internal", "payment provider not configured");
    },
  };
}
