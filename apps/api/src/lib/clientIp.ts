import type { Request } from "express";

/**
 * The client IP as resolved by Express. app.ts sets `trust proxy` to 1 in
 * production, so req.ip already accounts for exactly one trusted proxy hop.
 * Never read x-forwarded-for directly: when the app is reachable without
 * that proxy (or with a different hop count) the header is attacker
 * controlled and rate limits / lockouts keyed on it are spoofable.
 */
export function getClientIp(req: Pick<Request, "ip" | "socket">): string {
  return req.ip || req.socket?.remoteAddress || "unknown";
}
