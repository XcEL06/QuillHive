import { useCallback, useEffect, useState } from "react";
import { Link } from "wouter";
import { apiFetch } from "@/lib/api";
import { useT } from "@/lib/i18n";
import { useFeature } from "@/lib/features";
import { useAuthStore } from "@/store/auth";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { getInitials } from "@/lib/utils";
import { statusLabel } from "./labels";
import { AiBadge, resolveIsAi } from "@/components/trust/AiBadge";
import { Loader2, Plus, Search, Store, Wallet } from "lucide-react";

interface Listing {
  id: number;
  creatorId: number;
  title: string;
  description: string;
  category: string;
  pricingModel: string;
  priceFrom: number | null;
  priceTo: number | null;
  currency: string;
  deliveryDays: number | null;
  skills: string;
  isActive?: boolean;
  creator?: { id: number; displayName: string; username: string; avatarUrl: string | null; isAi?: boolean; trustBadge?: { isAi?: boolean } | null } | null;
}

interface Balance {
  currency: string;
  pendingCents: number;
  availableCents: number;
  withdrawableCents: number;
  reservedCents: number;
}

interface WithdrawRequest {
  id: number;
  amount: number;
  currency: string;
  method: string;
  status: string;
  createdAt: string;
}

const money = (currency: string, amount: number) => `${currency} ${amount.toFixed(2)}`;
const cents = (currency: string, value: number) => money(currency, value / 100);

function parseSkills(skills: string): string[] {
  try {
    const parsed = JSON.parse(skills) as unknown;
    return Array.isArray(parsed) ? parsed.filter((s): s is string => typeof s === "string") : [];
  } catch {
    return [];
  }
}

export function ServicesPanel() {
  const t = useT();
  const { toast } = useToast();
  const { user } = useAuthStore();
  const creatorIncomeEnabled = useFeature("creator_income_enabled");
  const [listings, setListings] = useState<Listing[]>([]);
  const [myListings, setMyListings] = useState<Listing[]>([]);
  const [balances, setBalances] = useState<Balance[]>([]);
  const [withdrawals, setWithdrawals] = useState<WithdrawRequest[]>([]);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busyId, setBusyId] = useState<number | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [editing, setEditing] = useState<Listing | null>(null);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const PAGE_SIZE = 12;
  const [commissionFor, setCommissionFor] = useState<Listing | null>(null);
  // Payment provider choice for Buy now. Availability comes from the
  // server (/api/payments/status): an unconfigured provider is disabled
  // with the reason shown, never a dead button. Flutterwave is the
  // Nigeria/Africa route (NGN etc.); Stripe is international cards for
  // USD/GBP/EUR-priced services.
  const [provider, setProvider] = useState<"flutterwave" | "stripe">("flutterwave");
  const [providers, setProviders] = useState<{
    flutterwave: { configured: boolean; currencies: string[] };
    stripe: { configured: boolean; currencies: string[] };
  } | null>(null);

  // Create-listing form
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [category, setCategory] = useState("");
  const [price, setPrice] = useState("");
  const [currency, setCurrency] = useState("USD");
  const [skills, setSkills] = useState("");

  // Commission form
  const [commissionTitle, setCommissionTitle] = useState("");
  const [commissionDescription, setCommissionDescription] = useState("");
  const [commissionBudget, setCommissionBudget] = useState("");
  const [commissionDeadline, setCommissionDeadline] = useState("");

  // Availability / withdraw forms
  const [rate, setRate] = useState("");
  const [hours, setHours] = useState("");
  const [rateCurrency, setRateCurrency] = useState("USD");
  const [availabilityPublic, setAvailabilityPublic] = useState(true);
  const [availabilityStatus, setAvailabilityStatus] = useState("available");
  const [withdrawAmount, setWithdrawAmount] = useState("");
  const [withdrawCurrency, setWithdrawCurrency] = useState("USD");
  const [withdrawMethod, setWithdrawMethod] = useState("bank_transfer");
  const [payoutDetails, setPayoutDetails] = useState("");

  const load = useCallback(async () => {
    if (!creatorIncomeEnabled) { setLoading(false); return; }
    setLoading(true);
    setError("");
    try {
      const params = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String((page - 1) * PAGE_SIZE) });
      if (query.trim()) params.set("q", query.trim());
      const res = await apiFetch(`/api/services?${params}`);
      if (!res.ok) throw new Error(t("workspace.services.loadFailed", "Could not load services."));
      const data = await res.json();
      void apiFetch("/api/payments/status")
        .then((r) => (r.ok ? r.json() : null))
        .then((status) => {
          if (!status?.providers) return;
          setProviders(status.providers);
          if (!status.providers.flutterwave?.configured && status.providers.stripe?.configured) {
            setProvider("stripe");
          }
        })
        .catch(() => {});
      setListings(Array.isArray(data?.listings) ? data.listings : Array.isArray(data) ? data : []);
      setTotal(Number(data?.total ?? 0));
      if (user) {
        const [mine, balance, availability] = await Promise.all([
          apiFetch("/api/services/me?limit=50").then((r) => (r.ok ? r.json() : null)).catch(() => null),
          apiFetch("/api/payments/earnings/balance").then((r) => (r.ok ? r.json() : null)).catch(() => null),
          apiFetch("/api/users/me/availability").then((r) => (r.ok ? r.json() : null)).catch(() => null),
        ]);
        setMyListings(Array.isArray(mine?.listings) ? mine.listings : Array.isArray(mine) ? mine : []);
        // Load saved availability values into the form (was: blank form
        // that silently overwrote status on save).
        if (availability && availability.status && availability.status !== "unknown") {
          setAvailabilityStatus(availability.status);
          setRate(availability.ratePerHour != null ? String(availability.ratePerHour) : "");
          setHours(availability.hoursPerWeek != null ? String(availability.hoursPerWeek) : "");
          setRateCurrency(availability.currency || "USD");
          setAvailabilityPublic(availability.isPublic !== false);
        }
        setBalances(Array.isArray(balance?.balances) ? balance.balances : []);
        setWithdrawals(Array.isArray(balance?.withdrawRequests) ? balance.withdrawRequests : []);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t("workspace.services.loadFailed", "Could not load services."));
    } finally {
      setLoading(false);
    }
  }, [query, page, user, t, creatorIncomeEnabled]);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 250);
    return () => window.clearTimeout(timer);
  }, [load]);

  if (!creatorIncomeEnabled) {
    return (
      <Card className="p-8 text-center">
        <Store className="mx-auto mb-3 h-8 w-8 text-muted-foreground" />
        <p className="text-sm text-muted-foreground">
          {t("workspace.services.disabled", "Services and creator payments are currently disabled.")}
        </p>
      </Card>
    );
  }

  const fail = (err: unknown) =>
    toast({
      title: t("workspace.services.actionFailed", "Something went wrong"),
      description: err instanceof Error ? err.message : undefined,
      variant: "destructive",
    });

  const startEdit = (listing: Listing) => {
    setEditing(listing);
    setShowCreate(true);
    setTitle(listing.title);
    setDescription(listing.description);
    setCategory(listing.category);
    setPrice(listing.priceFrom != null ? String(listing.priceFrom) : "");
    setCurrency(listing.currency || "USD");
    setSkills(parseSkills(listing.skills).join(", "));
  };

  const deleteListing = async (listing: Listing) => {
    if (!window.confirm(t("ui.deleteExistingCommissionRequestsKeepTheir", "Delete \"{{v1}}\"? Existing commission requests keep their history but lose the listing link.", { v1: listing.title }))) return;
    setBusyId(listing.id);
    try {
      const res = await apiFetch(`/api/services/${listing.id}`, { method: "DELETE" });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(typeof data?.error === "string" ? data.error : "Something went wrong. Please try again.");
      toast({ title: t("workspace.services.deleted", "Service listing deleted") });
      await load();
    } catch (err) { fail(err); } finally { setBusyId(null); }
  };

  const createListing = async () => {
    const priceValue = price.trim() ? Number(price) : undefined;
    if (title.trim().length < 5) return fail(new Error("Title needs at least 5 characters."));
    if (description.trim().length < 20) return fail(new Error("Description needs at least 20 characters."));
    if (category.trim().length < 2) return fail(new Error("Add a category."));
    if (priceValue === undefined || !Number.isFinite(priceValue) || priceValue <= 0) {
      return fail(new Error("A fixed-price listing needs a positive price."));
    }
    if (!/^[A-Za-z]{3}$/.test(currency.trim())) return fail(new Error("Currency must be a 3-letter code."));
    try {
      const res = await apiFetch(editing ? `/api/services/${editing.id}` : "/api/services", {
        method: editing ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: title.trim(),
          description: description.trim(),
          category: category.trim(),
          pricingModel: "fixed",
          priceFrom: priceValue,
          currency: currency.toUpperCase(),
          skills: skills.split(",").map((s) => s.trim()).filter(Boolean),
          deliverables: [],
          portfolioUrls: [],
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(typeof data?.error === "string" ? data.error : "Something went wrong. Please try again.");
      toast({ title: editing ? t("workspace.services.updated", "Service listing updated") : t("workspace.services.created", "Service listing created") });
      setShowCreate(false);
      setEditing(null);
      setTitle(""); setDescription(""); setCategory(""); setPrice(""); setSkills("");
      await load();
    } catch (err) { fail(err); }
  };

  const toggleListing = async (listing: Listing) => {
    setBusyId(listing.id);
    try {
      const res = await apiFetch(`/api/services/${listing.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isActive: listing.isActive === false }),
      });
      if (!res.ok) throw new Error("Something went wrong. Please try again.");
      await load();
    } catch (err) { fail(err); } finally { setBusyId(null); }
  };

  const checkout = async (listing: Listing) => {
    setBusyId(listing.id);
    try {
      const res = await apiFetch("/api/payments/service/initiate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          serviceListingId: listing.id,
          redirectUrl: `${window.location.origin}/payments/complete`,
          provider,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.link) throw new Error(typeof data?.error === "string" ? data.error : "Something went wrong. Please try again.");
      window.location.href = data.link;
    } catch (err) { fail(err); setBusyId(null); }
  };

  const sendCommission = async () => {
    if (!commissionFor) return;
    if (commissionTitle.trim().length < 5) return fail(new Error("Commission title needs at least 5 characters."));
    if (commissionDescription.trim().length < 20) return fail(new Error("Brief needs at least 20 characters."));
    const budgetValue = commissionBudget.trim() ? Number(commissionBudget) : undefined;
    if (budgetValue !== undefined && (!Number.isFinite(budgetValue) || budgetValue <= 0)) {
      return fail(new Error("Budget must be a positive amount."));
    }
    const deadlineDate = commissionDeadline ? new Date(`${commissionDeadline}T23:59:59`) : null;
    if (deadlineDate && (Number.isNaN(deadlineDate.getTime()) || deadlineDate <= new Date())) {
      return fail(new Error("Deadline must be in the future."));
    }
    setBusyId(commissionFor.id);
    try {
      const res = await apiFetch(`/api/services/${commissionFor.id}/commission`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: commissionTitle.trim(),
          description: commissionDescription.trim(),
          budget: budgetValue,
          currency: commissionFor.currency,
          deadline: deadlineDate ? deadlineDate.toISOString() : undefined,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(typeof data?.error === "string" ? data.error : "Something went wrong. Please try again.");
      toast({ title: t("workspace.services.commissionSent", "Commission request sent") });
      setCommissionFor(null);
      setCommissionTitle(""); setCommissionDescription(""); setCommissionBudget(""); setCommissionDeadline("");
    } catch (err) { fail(err); } finally { setBusyId(null); }
  };

  const saveAvailability = async () => {
    const rateValue = rate.trim() ? Number(rate) : undefined;
    const hoursValue = hours.trim() ? Number(hours) : undefined;
    if (rateValue !== undefined && (!Number.isFinite(rateValue) || rateValue <= 0)) {
      return fail(new Error("Rate must be a positive amount."));
    }
    if (rateValue !== undefined && !/^[A-Za-z]{3}$/.test(rateCurrency.trim())) {
      return fail(new Error("Currency must be a 3-letter code."));
    }
    if (hoursValue !== undefined && (!Number.isInteger(hoursValue) || hoursValue < 1 || hoursValue > 80)) {
      return fail(new Error("Hours per week must be between 1 and 80."));
    }
    try {
      const res = await apiFetch("/api/users/me/availability", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          status: availabilityStatus,
          ratePerHour: rateValue,
          hoursPerWeek: hoursValue,
          currency: rateCurrency.toUpperCase(),
          isPublic: availabilityPublic,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(typeof data?.error === "string" ? data.error : "Something went wrong. Please try again.");
      toast({ title: t("workspace.services.availabilitySaved", "Availability saved") });
    } catch (err) { fail(err); }
  };

  const requestWithdraw = async () => {
    try {
      const res = await apiFetch("/api/payments/earnings/withdraw", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          amount: Number(withdrawAmount),
          currency: withdrawCurrency.toUpperCase(),
          method: withdrawMethod,
          payoutDetails: payoutDetails.trim(),
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(typeof data?.error === "string" ? data.error : "Something went wrong. Please try again.");
      toast({
        title: t("workspace.services.withdrawRequested", "Withdrawal requested"),
        description: t(
          "workspace.services.withdrawNote",
          "Withdrawals are processed manually by the QuillHive team. You will be notified when yours is approved and paid.",
        ),
      });
      setWithdrawAmount(""); setPayoutDetails("");
      await load();
    } catch (err) { fail(err); }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-48 flex-1">
          <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(e) => { setQuery(e.target.value); setPage(1); }}
            placeholder={t("workspace.services.search", "Search services…")}
            className="h-9 pl-9 text-sm"
          />
        </div>
        {user && (
          <Button size="sm" className="h-9 gap-1.5" onClick={() => { setEditing(null); setTitle(""); setDescription(""); setCategory(""); setPrice(""); setSkills(""); setShowCreate((v) => !v); }}>
            <Plus className="h-4 w-4" /> {t("workspace.services.create", "Offer a service")}
          </Button>
        )}
      </div>

      {showCreate && (
        <Card className="space-y-3 p-4">
          <div>
            <h3 className="text-sm font-semibold">{editing ? t("workspace.services.editTitle", "Edit your service") : t("workspace.services.createTitle", "Offer a service")}</h3>
            <p className="mt-1 text-xs text-muted-foreground">{t("workspace.services.createHint", "Say what you deliver, set one fixed price, and publish. Buyers pay through QuillHive; earnings are released when the work is completed.")}</p>
          </div>
          <Input aria-label={t("workspace.services.titlePlaceholder", "Service title")} value={title} onChange={(e) => setTitle(e.target.value)} placeholder={t("workspace.services.titlePlaceholder", "Service title")} />
          <Textarea aria-label={t("workspace.services.descriptionPlaceholder", "Describe what you deliver (at least 20 characters)")} value={description} onChange={(e) => setDescription(e.target.value)} placeholder={t("workspace.services.descriptionPlaceholder", "Describe what you deliver (at least 20 characters)")} rows={3} />
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Input aria-label={t("workspace.services.category", "Category")} value={category} onChange={(e) => setCategory(e.target.value)} placeholder={t("workspace.services.category", "Category")} />
            <Input aria-label={t("workspace.services.price", "Fixed price")} value={price} onChange={(e) => setPrice(e.target.value)} type="number" min="0" step="0.01" placeholder={t("workspace.services.price", "Fixed price")} />
            <Input value={currency} onChange={(e) => setCurrency(e.target.value)} maxLength={3} aria-label={t("workspace.services.currency", "Currency")} />
            <Input aria-label={t("workspace.services.skills", "Skills, comma separated")} value={skills} onChange={(e) => setSkills(e.target.value)} placeholder={t("workspace.services.skills", "Skills, comma separated")} />
          </div>
          <div className="flex gap-2">
            <Button size="sm" onClick={() => void createListing()}>
              {editing ? t("workspace.services.saveChanges", "Save changes") : t("workspace.services.publish", "Publish listing")}
            </Button>
            {editing && (
              <Button size="sm" variant="outline" onClick={() => { setEditing(null); setShowCreate(false); }}>
                {t("common.cancel", "Cancel")}
              </Button>
            )}
          </div>
        </Card>
      )}

      <fieldset className="space-y-1">
        <legend className="text-xs font-medium text-muted-foreground">
          {t("workspace.services.payWith", "Pay with")}
        </legend>
        <div className="flex flex-wrap gap-2">
          {(["flutterwave", "stripe"] as const).map((option) => {
            const configured = providers ? providers[option].configured : option === "flutterwave";
            return (
              <button
                key={option}
                type="button"
                disabled={!configured}
                aria-pressed={provider === option}
                onClick={() => setProvider(option)}
                className={`rounded-lg border px-3 py-2 text-left text-sm disabled:opacity-40 ${provider === option ? "border-amber-400 bg-amber-400/10 text-foreground" : "border-border text-muted-foreground"}`}
              >
                <span className="font-medium capitalize">{option}</span>
                {!configured && <span> ({t("workspace.services.notConfigured", "not configured")})</span>}
                <span className="block text-[11px] text-muted-foreground">
                  {option === "flutterwave"
                    ? t("workspace.services.flutterwaveHint", "Nigeria/Africa (NGN, GHS, KES…) and international")
                    : t("workspace.services.stripeHint", "International cards · USD/GBP/EUR services")}
                </span>
              </button>
            );
          })}
        </div>
        {providers && !providers.flutterwave.configured && !providers.stripe.configured && (
          <p className="text-xs text-muted-foreground">
            {t("workspace.services.noProvider", "Payments are not configured yet, so services cannot be bought right now.")}
          </p>
        )}
      </fieldset>

      {error && (
        <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive" role="alert">
          {error} <Button variant="outline" size="sm" className="ml-2" onClick={() => void load()}>{t("common.retry", "Retry")}</Button>
        </div>
      )}

      {loading && listings.length === 0 ? (
        <p className="py-6 text-sm text-muted-foreground">{t("common.loading", "Loading…")}</p>
      ) : listings.length === 0 && !error ? (
        <Card className="p-6 text-center">
          <Store className="mx-auto mb-3 h-8 w-8 text-muted-foreground" />
          <p className="text-sm text-muted-foreground">
            {query.trim()
              ? t("workspace.services.emptyFiltered", "No services match your search.")
              : t("workspace.services.empty", "No services listed yet.")}
          </p>
          {query.trim() ? (
            <Button variant="outline" size="sm" className="mt-3" onClick={() => { setQuery(""); setPage(1); }}>
              {t("workspace.services.clearSearch", "Clear search")}
            </Button>
          ) : user ? (
            <Button variant="outline" size="sm" className="mt-3" onClick={() => setShowCreate(true)}>
              {t("workspace.services.create", "Offer a service")}
            </Button>
          ) : null}
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {listings.map((listing) => (
            <Card key={listing.id} className="flex flex-col gap-2 p-4">
              <div className="flex items-start justify-between gap-2">
                <h4 className="text-sm font-semibold">{listing.title}</h4>
                <Badge variant="outline" className="shrink-0 text-[10px]">{listing.category}</Badge>
              </div>
              <p className="line-clamp-3 text-xs text-muted-foreground">{listing.description}</p>
              {parseSkills(listing.skills).length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {parseSkills(listing.skills).slice(0, 5).map((skill) => (
                    <span key={skill} className="rounded-full bg-primary/10 px-1.5 py-0.5 text-[10px] text-primary">{skill}</span>
                  ))}
                </div>
              )}
              <div className="mt-auto flex flex-wrap items-center gap-2 pt-1">
                {listing.creator && (
                  <Link href={`/profile/${listing.creator.username}`} className="flex items-center gap-1.5 text-xs font-medium hover:text-primary">
                    <Avatar className="h-6 w-6">
                      {listing.creator.avatarUrl ? <AvatarImage src={listing.creator.avatarUrl} alt="" /> : null}
                      <AvatarFallback className="text-[9px]">{getInitials(listing.creator.displayName || listing.creator.username)}</AvatarFallback>
                    </Avatar>
                    {listing.creator.displayName || listing.creator.username}
                    <AiBadge isAi={resolveIsAi(listing.creator)} />
                  </Link>
                )}
                <span className="ml-auto text-sm font-semibold">
                  {listing.priceFrom != null ? money(listing.currency, listing.priceFrom) : t("workspace.services.negotiable", "Negotiable")}
                </span>
              </div>
              {user && listing.creatorId !== user.id && (
                <div className="flex gap-2">
                  {listing.pricingModel === "fixed" && listing.priceFrom != null && (() => {
                    const info = providers?.[provider];
                    const currencyOk = !info || info.currencies.includes(listing.currency.toUpperCase());
                    const usable = (!info || info.configured) && currencyOk;
                    return (
                      <span className="flex flex-1 flex-col gap-1">
                        <Button size="sm" className="w-full" disabled={busyId === listing.id || !usable} onClick={() => void checkout(listing)}>
                          {busyId === listing.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : t("workspace.services.buy", "Buy now")}
                        </Button>
                        {!currencyOk && (
                          <span className="text-[11px] text-muted-foreground">
                            {provider === "stripe"
                              ? t("workspace.services.stripeCurrencyNote", "Stripe is for USD/GBP/EUR services — choose Flutterwave for this currency.")
                              : t("workspace.services.providerCurrencyNote", "This provider does not take this currency.")}
                          </span>
                        )}
                      </span>
                    );
                  })()}
                  <Button
                    size="sm"
                    variant="outline"
                    className="flex-1"
                    onClick={() => { setCommissionFor(listing); setCommissionTitle(listing.title); }}
                  >
                    {t("workspace.services.commission", "Request commission")}
                  </Button>
                </div>
              )}
              {commissionFor?.id === listing.id && (
                <div className="space-y-2 border-t border-border pt-3">
                  <Input value={commissionTitle} onChange={(e) => setCommissionTitle(e.target.value)} placeholder={t("workspace.services.commissionTitle", "Commission title")} />
                  <Textarea value={commissionDescription} onChange={(e) => setCommissionDescription(e.target.value)} placeholder={t("workspace.services.commissionBrief", "Brief (at least 20 characters)")} rows={3} />
                  <Input value={commissionBudget} onChange={(e) => setCommissionBudget(e.target.value)} type="number" min="0" step="0.01" placeholder={`${t("workspace.services.budget", "Budget")} (${listing.currency})`} />
                  <label className="block text-xs text-muted-foreground">
                    {t("workspace.services.deadline", "Deadline (optional)")}
                    <Input value={commissionDeadline} onChange={(e) => setCommissionDeadline(e.target.value)} type="date" className="mt-1" />
                  </label>
                  <div className="flex gap-2">
                    <Button size="sm" disabled={busyId === listing.id} onClick={() => void sendCommission()}>
                      {t("workspace.services.send", "Send request")}
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => setCommissionFor(null)}>
                      {t("common.cancel", "Cancel")}
                    </Button>
                  </div>
                </div>
              )}
            </Card>
          ))}
        </div>
      )}

      {total > PAGE_SIZE && (
        <div className="flex items-center justify-center gap-2">
          <Button variant="outline" size="sm" disabled={page <= 1 || loading} onClick={() => setPage(p => Math.max(1, p - 1))}>{t("common.previous", "Previous")}</Button>
          <span className="text-xs text-muted-foreground">{t("ui.page", "Page")} {page} {t("ui.of", "of")} {Math.ceil(total / PAGE_SIZE)} · {total} {t("ui.services", "services")}</span>
          <Button variant="outline" size="sm" disabled={page >= Math.ceil(total / PAGE_SIZE) || loading} onClick={() => setPage(p => p + 1)}>{t("common.next", "Next")}</Button>
        </div>
      )}

      {user && myListings.length > 0 && (
        <Card className="space-y-2 p-4">
          <h3 className="text-sm font-semibold">{t("workspace.services.mine", "My listings")}</h3>
          {myListings.map((listing) => (
            <div key={listing.id} className="flex flex-wrap items-center gap-2 text-sm">
              <span className="min-w-0 flex-1 truncate">{listing.title}</span>
              <Badge variant="outline" className="text-[10px]">
                {listing.isActive === false ? t("workspace.services.inactive", "Inactive") : t("workspace.services.active", "Active")}
              </Badge>
              <Button size="sm" variant="outline" disabled={busyId === listing.id} onClick={() => startEdit(listing)}>
                {t("workspace.services.edit", "Edit")}
              </Button>
              <Button size="sm" variant="outline" disabled={busyId === listing.id} onClick={() => void toggleListing(listing)}>
                {listing.isActive === false ? t("workspace.services.activate", "Activate") : t("workspace.services.deactivate", "Deactivate")}
              </Button>
              <Button size="sm" variant="ghost" className="text-destructive" disabled={busyId === listing.id} onClick={() => void deleteListing(listing)}>
                {t("workspace.services.delete", "Delete")}
              </Button>
            </div>
          ))}
        </Card>
      )}

      {user && (
        <Card className="space-y-3 p-4">
          <h3 className="flex items-center gap-2 text-sm font-semibold">
            <Wallet className="h-4 w-4" /> {t("workspace.services.balance", "Creator balance")}
          </h3>
          <p className="text-xs text-muted-foreground">
            {t(
              "workspace.services.balanceNote",
              "Earnings from paid services are held pending while work is in progress and released to your balance when the buyer completes it. Withdrawals are processed manually by the QuillHive team — there is no automatic payout yet.",
            )}
          </p>
          {balances.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("workspace.services.noEarnings", "No earnings yet.")}</p>
          ) : balances.map((balance) => (
            <div key={balance.currency} className="grid grid-cols-3 gap-2 text-center">
              <div className="rounded-xl bg-muted/40 p-3">
                <p className="text-[10px] uppercase text-muted-foreground">{t("workspace.services.pending", "Pending")}</p>
                <p className="text-sm font-bold">{cents(balance.currency, balance.pendingCents)}</p>
              </div>
              <div className="rounded-xl bg-muted/40 p-3">
                <p className="text-[10px] uppercase text-muted-foreground">{t("workspace.services.available", "Available")}</p>
                <p className="text-sm font-bold">{cents(balance.currency, balance.availableCents)}</p>
              </div>
              <div className="rounded-xl bg-muted/40 p-3">
                <p className="text-[10px] uppercase text-muted-foreground">{t("workspace.services.withdrawable", "Withdrawable")}</p>
                <p className="text-sm font-bold">{cents(balance.currency, balance.withdrawableCents)}</p>
              </div>
            </div>
          ))}
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Input aria-label={t("workspace.services.amount", "Amount")} value={withdrawAmount} onChange={(e) => setWithdrawAmount(e.target.value)} type="number" min="0" step="0.01" placeholder={t("workspace.services.amount", "Amount")} />
            <Input value={withdrawCurrency} onChange={(e) => setWithdrawCurrency(e.target.value)} maxLength={3} aria-label={t("workspace.services.currency", "Currency")} />
            <select value={withdrawMethod} onChange={(e) => setWithdrawMethod(e.target.value)} className="h-10 rounded-md border border-input bg-background px-2 text-sm" aria-label={t("workspace.services.method", "Payout method")}>
              <option value="bank_transfer">{t("workspace.services.bankTransfer", "Bank transfer")}</option>
              <option value="mobile_money">{t("workspace.services.mobileMoney", "Mobile money")}</option>
              <option value="paypal">PayPal</option>
              <option value="other">{t("workspace.services.other", "Other")}</option>
            </select>
            <Input aria-label={t("workspace.services.payoutDetails", "Payout details")} value={payoutDetails} onChange={(e) => setPayoutDetails(e.target.value)} placeholder={t("workspace.services.payoutDetails", "Payout details")} />
          </div>
          <Button size="sm" onClick={() => void requestWithdraw()}>
            {t("workspace.services.requestWithdraw", "Request withdrawal")}
          </Button>
          {withdrawals.length > 0 && (
            <ul className="space-y-1 text-xs text-muted-foreground">
              {withdrawals.map((request) => (
                <li key={request.id} className="flex justify-between gap-2">
                  <span>{money(request.currency, request.amount)} · {statusLabel(request.method)}</span>
                  <span className="font-medium">{statusLabel(request.status)}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}

      {user && (
        <Card className="space-y-3 p-4">
          <h3 className="text-sm font-semibold">{t("workspace.services.availability", "Your availability & rate")}</h3>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
            <select value={availabilityStatus} onChange={(e) => setAvailabilityStatus(e.target.value)} className="h-10 rounded-md border border-input bg-background px-2 text-sm" aria-label={t("workspace.services.availabilityStatus", "Availability status")}>
              <option value="available">{t("workspace.services.available", "Available")}</option>
              <option value="open_to_opportunities">{t("settings.hireMeButton", "Open to opportunities")}</option>
              <option value="busy">{t("ui.busy", "Busy")}</option>
              <option value="unavailable">{t("ui.unavailable", "Unavailable")}</option>
            </select>
            <Input aria-label={t("workspace.services.ratePerHour", "Rate / hour")} value={rate} onChange={(e) => setRate(e.target.value)} type="number" min="0" step="0.01" placeholder={t("workspace.services.ratePerHour", "Rate / hour")} />
            <Input value={rateCurrency} onChange={(e) => setRateCurrency(e.target.value)} maxLength={3} aria-label={t("workspace.services.currency", "Currency")} />
            <Input aria-label={t("workspace.services.hoursPerWeek", "Hours / week")} value={hours} onChange={(e) => setHours(e.target.value)} type="number" min="1" max="80" placeholder={t("workspace.services.hoursPerWeek", "Hours / week")} />
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={availabilityPublic} onChange={(e) => setAvailabilityPublic(e.target.checked)} />
              {t("workspace.services.publicAvailability", "Show publicly")}
            </label>
          </div>
          <Button size="sm" variant="outline" onClick={() => void saveAvailability()}>
            {t("workspace.services.saveAvailability", "Save availability")}
          </Button>
        </Card>
      )}
    </div>
  );
}
