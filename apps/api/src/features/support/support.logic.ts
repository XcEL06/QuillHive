/**
 * Pure support-ticket logic: status transitions, public-intake detection,
 * SLA aging. Kept free of DB/Express so it is unit-testable.
 */

export const SUPPORT_STATUSES = ["open", "pending", "resolved", "closed"] as const;
export type SupportStatus = (typeof SUPPORT_STATUSES)[number];

/**
 * Allowed admin status transitions. Same-status is an idempotent no-op.
 * closed -> open is the explicit admin reopen; every other move out of
 * closed/resolved must go through open so the queue state stays honest.
 */
const TRANSITIONS: Record<SupportStatus, SupportStatus[]> = {
  open: ["pending", "resolved", "closed"],
  pending: ["open", "resolved", "closed"],
  resolved: ["open", "closed"],
  closed: ["open"],
};

export function canTransitionStatus(from: string, to: string): boolean {
  if (from === to) return SUPPORT_STATUSES.includes(from as SupportStatus);
  return (TRANSITIONS[from as SupportStatus] ?? []).includes(to as SupportStatus);
}

/** Owner-driven transitions: close own ticket, or reopen a closed/resolved one. */
export function canOwnerTransitionStatus(from: string, to: string): boolean {
  if (to === "closed") return ["open", "pending", "resolved"].includes(from);
  if (to === "open") return ["closed", "resolved"].includes(from);
  return false;
}

/** Status after the ticket owner replies: resolved reopens, closed is final. */
export function statusAfterOwnerReply(status: string): SupportStatus | null {
  if (status === "closed") return null; // caller rejects with 409
  return "open";
}

/**
 * Public contact/appeal/DMCA submissions are stored as tickets owned by the
 * support owner account, with the customer's details in the first message.
 * Detect that shape so an admin reply is emailed to the customer instead of
 * notifying the owner about their own ticket.
 */
export function parsePublicIntakeEmail(firstMessage: string): string | null {
  if (!/^(Name:|APPEAL\b|DMCA TAKEDOWN\b)/i.test(firstMessage)) return null;
  const labelled = firstMessage.match(/^Email:\s*([^\s]+@[^\s]+)$/im)?.[1];
  const contact = firstMessage.match(/^Contact:\s*.*?([^\s<>]+@[^\s<>]+)/im)?.[1];
  const email = (labelled ?? contact ?? "").replace(/^[<]+|[>.,;]+$/g, "").toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}

export function isPublicIntakeMessage(firstMessage: string): boolean {
  return /^(Name:|APPEAL\b|DMCA TAKEDOWN\b)/i.test(firstMessage);
}

/** First-response / resolution targets by severity, in hours. */
export const SUPPORT_SLA_HOURS: Record<string, number> = {
  urgent: 4,
  high: 24,
  normal: 72,
  low: 168,
};

export interface TicketAging {
  ageHours: number;
  slaHours: number;
  slaBreached: boolean;
}

export function ticketAging(
  ticket: { severity: string; status: string; createdAt: Date | string },
  now: Date = new Date(),
): TicketAging {
  const created = new Date(ticket.createdAt).getTime();
  const ageHours = Math.max(0, Math.round(((now.getTime() - created) / 3_600_000) * 10) / 10);
  const slaHours = SUPPORT_SLA_HOURS[ticket.severity] ?? SUPPORT_SLA_HOURS.normal;
  const active = ticket.status === "open" || ticket.status === "pending";
  return { ageHours, slaHours, slaBreached: active && ageHours > slaHours };
}
