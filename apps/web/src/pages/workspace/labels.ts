import { useI18n } from "@/lib/i18n";
/**
 * Human-readable labels for Workspace enum values.
 * Raw API values (micro_contract, counter_offered, bank_transfer…)
 * must never reach the screen — users should not need to decode them.
 */

const JOB_TYPE_LABELS: Record<string, string> = {
  get freelance() { return useI18n.getState().t("ui.freelance", "Freelance"); },
  get micro_contract() { return useI18n.getState().t("ui.contract", "Contract"); },
  get full_time() { return useI18n.getState().t("ui.fullTime_c00a28", "Full-time"); },
  get collaboration() { return useI18n.getState().t("ui.collaboration", "Collaboration"); },
  get syndicate_funding() { return useI18n.getState().t("ui.funding", "Funding"); },
  get commission() { return useI18n.getState().t("ui.commission", "Commission"); },
};

const STATUS_LABELS: Record<string, string> = {
  get pending() { return useI18n.getState().t("groups.pending", "Pending"); },
  get accepted() { return useI18n.getState().t("ui.accepted", "Accepted"); },
  get rejected() { return useI18n.getState().t("ui.rejected", "Rejected"); },
  get cancelled() { return useI18n.getState().t("ui.withdrawnCancelled", "Withdrawn / cancelled"); },
  get completed() { return useI18n.getState().t("ui.completed", "Completed"); },
  get counter_offered() { return useI18n.getState().t("ui.counterOfferSent", "Counter-offer sent"); },
  get in_progress() { return useI18n.getState().t("ui.inProgress", "In progress"); },
  get payment_pending() { return useI18n.getState().t("ui.paymentPending", "Payment pending"); },
  get expired() { return useI18n.getState().t("ui.expired", "Expired"); },
  get available() { return useI18n.getState().t("workspace.services.available", "Available"); },
  get open_to_opportunities() { return useI18n.getState().t("settings.hireMeButton", "Open to opportunities"); },
  get busy() { return useI18n.getState().t("ui.busy", "Busy"); },
  get unavailable() { return useI18n.getState().t("ui.unavailable", "Unavailable"); },
  get bank_transfer() { return useI18n.getState().t("workspace.services.bankTransfer", "Bank transfer"); },
  get mobile_money() { return useI18n.getState().t("workspace.services.mobileMoney", "Mobile money"); },
  paypal: "PayPal",
  get other() { return useI18n.getState().t("profile.otherIdentity", "Other"); },
  get approved() { return useI18n.getState().t("ui.approved", "Approved"); },
  get paid() { return useI18n.getState().t("ui.paid_e0010a", "Paid"); },
  get failed() { return useI18n.getState().t("common.failed", "Failed"); },
};

/** Last-resort humanizer so an unknown enum still reads as plain words. */
export function humanizeValue(value: string | null | undefined): string {
  if (!value) return "";
  const words = value.replace(/[_-]+/g, " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : "";
}

export function jobTypeLabel(type: string | null | undefined): string {
  if (!type) return "";
  return JOB_TYPE_LABELS[type] ?? humanizeValue(type);
}

export function statusLabel(status: string | null | undefined): string {
  if (!status) return "";
  return STATUS_LABELS[status] ?? humanizeValue(status);
}
