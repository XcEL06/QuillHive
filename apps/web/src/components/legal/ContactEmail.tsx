import { Link } from "wouter";

/** Mailto link when a monitored mailbox exists, else the contact form. */
export function ContactEmail({ email, className }: { email: string; className?: string }) {
  if (email) {
    return <a href={`mailto:${email}`} className={className ?? "text-primary hover:underline"}>{email}</a>;
  }
  return <Link href="/contact" className={className ?? "text-primary hover:underline"}>our contact form</Link>;
}
