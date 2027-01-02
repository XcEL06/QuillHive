import { useCallback, useEffect, useState } from "react";
import { Link } from "wouter";
import { apiFetch } from "@/lib/api";
import { useT } from "@/lib/i18n";
import { FlutterwaveProblemLines, type FlutterwaveProblem } from "@/components/payments/PaymentStatusCard";
import { useFeature } from "@/lib/features";
import { useAuthStore } from "@/store/auth";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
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
    flutterwave: { configured: boolean; currencies: string[]; diagnostics?: { problems?: FlutterwaveProblem[] } };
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

  // Withdraw form (availability is edited in the Talent tab only)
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
        const [mine, balance] = await Promise.all([
          apiFetch("/api/services/me?limit=50").then((r) => (r.ok ? r.json() : null)).catch(() => null),
          apiFetch("/api/payments/earnings/balance").then((r) => (r.ok ? r.json() : null)).catch(() => null),
        ]);
        setMyListings(Array.isArray(mine?.listings) ? mine.listings : Array.isArray(mine) ? mine : []);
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
      if (!res.ok || !data?.link) throw new Error(typeof data?.message === "string" ? data.message : "Checkout could not be started. You have not been charged, please try again.");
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
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
        <div className="w-full min-w-0 flex-1 space-y-1.5">
          <Label htmlFor="services-search">{t("workspace.services.search", "Search services…")}</Label>
          <div className="relative">
            <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              id="services-search"
              value={query}
              onChange={(e) => { setQuery(e.target.value); setPage(1); }}
              placeholder={t("workspace.services.search", "Search services…")}
              className="h-10 pl-9 text-sm"
            />
          </div>
        </div>
        {user && (
          <Button size="sm" className="h-10 w-full gap-1.5 sm:w-auto" onClick={() => { setEditing(null); setTitle(""); setDescription(""); setCategory(""); setPrice(""); setSkills(""); setShowCreate((v) => !v); }}>
            <Plus className="h-4 w-4" /> {t("workspace.services.create", "Offer a service")}
          </Button>
        )}
      </div>

      {showCreate && (
        <Card className="space-y-5 p-5 sm:p-6">
          <div>
            <h3 className="text-sm font-semibold">{editing ? t("workspace.services.editTitle", "Edit your service") : t("workspace.services.createTitle", "Offer a service")}</h3>
            <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">{t("workspace.services.createHint", "Say what you deliver, set one fixed price, and publish. Buyers pay QuillHive through the payment gateway; your earnings stay pending in QuillHive's ledger (not third-party escrow) and become available when the work is completed, then payout is manual.")}</p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="service-title">{t("workspace.services.titlePlaceholder", "Service title")}</Label>
            <Input id="service-title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder={t("workspace.services.titlePlaceholder", "Service title")} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="service-description">{t("workspace.services.descriptionPlaceholder", "Describe what you deliver (at least 20 characters)")}</Label>
            <Textarea id="service-description" value={description} onChange={(e) => setDescription(e.target.value)} placeholder={t("workspace.services.descriptionPlaceholder", "Describe what you deliver (at least 20 characters)")} rows={4} />
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="service-category">{t("workspace.services.category", "Category")}</Label>
              <Input id="service-category" value={category} onChange={(e) => setCategory(e.target.value)} placeholder={t("workspace.services.category", "Category")} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="service-price">{t("workspace.services.price", "Fixed price")}</Label>
              <Input id="service-price" value={price} onChange={(e) => setPrice(e.target.value)} type="number" min="0" step="0.01" placeholder={t("workspace.services.price", "Fixed price")} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="service-currency">{t("workspace.services.currency", "Currency")}</Label>
              <Input id="service-currency" value={currency} onChange={(e) => setCurrency(e.target.value)} maxLength={3} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="service-skills">{t("workspace.services.skills", "Skills, comma separated")}</Label>
              <Input id="service-skills" value={skills} onChange={(e) => setSkills(e.target.value)} placeholder={t("workspace.services.skills", "Skills, comma separated")} />
            </div>
          </div>
          <div className="flex flex-col gap-3 sm:flex-row">
            <Button size="sm" className="w-full sm:w-auto" onClick={() => void createListing()}>
              {editing ? t("workspace.services.saveChanges", "Save changes") : t("workspace.services.publish", "Publish listing")}
            </Button>
            {editing && (
              <Button size="sm" variant="outline" className="w-full sm:w-auto" onClick={() => { setEditing(null); setShowCreate(false); }}>
                {t("common.cancel", "Cancel")}
              </Button>
            )}
          </div>
        </Card>
      )}

      <fieldset className="space-y-2">
        <legend className="text-xs font-medium text-muted-foreground">
          {t("workspace.services.payWith", "Pay with")}
        </legend>
        <div className="flex flex-col gap-3 sm:flex-row">
          {(["flutterwave", "stripe"] as const).map((option) => {
            const configured = providers ? providers[option].configured : option === "flutterwave";
            return (
              <button
                key={option}
                type="button"
                disabled={!configured}
                aria-pressed={provider === option}
                onClick={() => setProvider(option)}
                className={`flex-1 rounded-lg border px-4 py-3 text-left text-sm disabled:opacity-40 ${provider === option ? "border-amber-400 bg-amber-400/10 text-foreground" : "border-border text-muted-foreground"}`}
              >
                <span className="font-medium capitalize">{option}</span>
                {!configured && <span> ({t("workspace.services.notConfigured", "not configured")})</span>}
                <span className="mt-1 block text-[11px] leading-relaxed text-muted-foreground">
                  {option === "flutterwave"
                    ? t("workspace.services.flutterwaveHint", "Nigeria/Africa (NGN, GHS, KES…) and international")
                    : t("workspace.services.stripeHint", "International cards · USD/GBP/EUR services")}
                </span>
              </button>
            );
          })}
        </div>
        {providers && !providers.flutterwave.configured && (providers.flutterwave.diagnostics?.problems?.length ?? 0) > 0 && (
          <FlutterwaveProblemLines problems={providers.flutterwave.diagnostics?.problems} />
        )}
        {providers && !providers.flutterwave.configured && !providers.stripe.configured && (
          <p className="text-xs text-muted-foreground">
            {t("workspace.services.noProvider", "Payments are not configured yet, so services cannot be bought right now.")}
          </p>
        )}
      </fieldset>

      {error && (
        <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-5 text-sm leading-relaxed text-destructive sm:p-6" role="alert">
          {error} <Button variant="outline" size="sm" className="ml-2" onClick={() => void load()}>{t("common.retry", "Retry")}</Button>
        </div>
      )}

      {loading && listings.length === 0 ? (
        <p className="py-6 text-sm text-muted-foreground">{t("common.loading", "Loading…")}</p>
      ) : listings.length === 0 && !error ? (
        <Card className="p-6 text-center sm:p-8">
          <Store className="mx-auto mb-3 h-8 w-8 text-muted-foreground" />
          <p className="text-sm text-muted-foreground">
            {query.trim()
              ? t("workspace.services.emptyFiltered", "No services match your search.")
              : t("workspace.services.empty", "No services listed yet.")}
          </p>
          {query.trim() ? (
            <Button variant="outline" size="sm" className="mt-4 w-full sm:w-auto" onClick={() => { setQuery(""); setPage(1); }}>
              {t("workspace.services.clearSearch", "Clear search")}
            </Button>
          ) : user ? (
            <Button variant="outline" size="sm" className="mt-4 w-full sm:w-auto" onClick={() => setShowCreate(true)}>
              {t("workspace.services.create", "Offer a service")}
            </Button>
          ) : null}
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          {listings.map((listing) => (
            <Card key={listing.id} className="flex flex-col gap-3 p-5 sm:p-6">
              <div className="flex items-start justify-between gap-3">
                <h4 className="text-sm font-semibold">{listing.title}</h4>
                <Badge variant="outline" className="shrink-0 text-[10px]">{listing.category}</Badge>
              </div>
              <p className="line-clamp-3 text-xs leading-relaxed text-muted-foreground">{listing.description}</p>
              {parseSkills(listing.skills).length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {parseSkills(listing.skills).slice(0, 5).map((skill) => (
                    <span key={skill} className="rounded-full bg-primary/10 px-2 py-1 text-[10px] text-primary">{skill}</span>
                  ))}
                </div>
              )}
              <div className="mt-auto flex flex-wrap items-center gap-3 pt-2">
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
                <div className="flex flex-col gap-3">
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
                              ? t("workspace.services.stripeCurrencyNote", "Stripe is for USD/GBP/EUR services, choose Flutterwave for this currency.")
                              : t("workspace.services.providerCurrencyNote", "This provider does not take this currency.")}
                          </span>
                        )}
                      </span>
                    );
                  })()}
                  <Button
                    size="sm"
                    variant="outline"
                    className="w-full"
                    onClick={() => { setCommissionFor(listing); setCommissionTitle(listing.title); }}
                  >
                    {t("workspace.services.commission", "Request commission")}
                  </Button>
                </div>
              )}
              {commissionFor?.id === listing.id && (
                <div className="space-y-4 border-t border-border pt-4">
                  <div className="space-y-1.5">
                    <Label htmlFor={`commission-title-${listing.id}`}>{t("workspace.services.commissionTitle", "Commission title")}</Label>
                    <Input id={`commission-title-${listing.id}`} value={commissionTitle} onChange={(e) => setCommissionTitle(e.target.value)} placeholder={t("workspace.services.commissionTitle", "Commission title")} />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor={`commission-brief-${listing.id}`}>{t("workspace.services.commissionBrief", "Brief (at least 20 characters)")}</Label>
                    <Textarea id={`commission-brief-${listing.id}`} value={commissionDescription} onChange={(e) => setCommissionDescription(e.target.value)} placeholder={t("workspace.services.commissionBrief", "Brief (at least 20 characters)")} rows={4} />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor={`commission-budget-${listing.id}`}>{`${t("workspace.services.budget", "Budget")} (${listing.currency})`}</Label>
                    <Input id={`commission-budget-${listing.id}`} value={commissionBudget} onChange={(e) => setCommissionBudget(e.target.value)} type="number" min="0" step="0.01" placeholder={`${t("workspace.services.budget", "Budget")} (${listing.currency})`} />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor={`commission-deadline-${listing.id}`}>{t("workspace.services.deadline", "Deadline (optional)")}</Label>
                    <Input id={`commission-deadline-${listing.id}`} value={commissionDeadline} onChange={(e) => setCommissionDeadline(e.target.value)} type="date" />
                  </div>
                  <div className="flex flex-col gap-3 sm:flex-row">
                    <Button size="sm" className="w-full sm:w-auto" disabled={busyId === listing.id} onClick={() => void sendCommission()}>
                      {t("workspace.services.send", "Send request")}
                    </Button>
                    <Button size="sm" variant="outline" className="w-full sm:w-auto" onClick={() => setCommissionFor(null)}>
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
        <div className="flex flex-wrap items-center justify-center gap-3">
          <Button variant="outline" size="sm" disabled={page <= 1 || loading} onClick={() => setPage(p => Math.max(1, p - 1))}>{t("common.previous", "Previous")}</Button>
          <span className="text-xs text-muted-foreground">{t("ui.page", "Page")} {page} {t("ui.of", "of")} {Math.ceil(total / PAGE_SIZE)} · {total} {t("ui.services", "services")}</span>
          <Button variant="outline" size="sm" disabled={page >= Math.ceil(total / PAGE_SIZE) || loading} onClick={() => setPage(p => p + 1)}>{t("common.next", "Next")}</Button>
        </div>
      )}

      {user && myListings.length > 0 && (
        <Card className="space-y-3 p-5 sm:p-6">
          <h3 className="text-sm font-semibold">{t("workspace.services.mine", "My listings")}</h3>
          {myListings.map((listing) => (
            <div key={listing.id} className="flex flex-wrap items-center gap-3 py-1 text-sm">
              <span className="min-w-0 flex-1 basis-full truncate sm:basis-auto">{listing.title}</span>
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
        <Card className="space-y-5 p-5 sm:p-6">
          <h3 className="flex items-center gap-2 text-sm font-semibold">
            <Wallet className="h-4 w-4" /> {t("workspace.services.balance", "Creator balance")}
          </h3>
          <p className="text-xs leading-relaxed text-muted-foreground">
            {t(
              "workspace.services.balanceNote",
              "Buyers pay QuillHive through the payment gateway. Your earnings are recorded as pending in QuillHive's ledger (not third-party escrow) and move to your available balance when the buyer completes the work. Withdrawals are then processed manually by the QuillHive team, there is no automatic payout yet.",
            )}
          </p>
          {balances.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("workspace.services.noEarnings", "No earnings yet.")}</p>
          ) : balances.map((balance) => (
            <div key={balance.currency} className="grid grid-cols-1 gap-3 text-center sm:grid-cols-3">
              <div className="rounded-xl bg-muted/40 p-4">
                <p className="text-[10px] uppercase text-muted-foreground">{t("workspace.services.pending", "Pending")}</p>
                <p className="text-sm font-bold">{cents(balance.currency, balance.pendingCents)}</p>
              </div>
              <div className="rounded-xl bg-muted/40 p-4">
                <p className="text-[10px] uppercase text-muted-foreground">{t("workspace.services.available", "Available")}</p>
                <p className="text-sm font-bold">{cents(balance.currency, balance.availableCents)}</p>
              </div>
              <div className="rounded-xl bg-muted/40 p-4">
                <p className="text-[10px] uppercase text-muted-foreground">{t("workspace.services.withdrawable", "Withdrawable")}</p>
                <p className="text-sm font-bold">{cents(balance.currency, balance.withdrawableCents)}</p>
              </div>
            </div>
          ))}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="withdraw-amount">{t("workspace.services.amount", "Amount")}</Label>
              <Input id="withdraw-amount" value={withdrawAmount} onChange={(e) => setWithdrawAmount(e.target.value)} type="number" min="0" step="0.01" placeholder={t("workspace.services.amount", "Amount")} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="withdraw-currency">{t("workspace.services.currency", "Currency")}</Label>
              <Input id="withdraw-currency" value={withdrawCurrency} onChange={(e) => setWithdrawCurrency(e.target.value)} maxLength={3} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="withdraw-method">{t("workspace.services.method", "Payout method")}</Label>
              <select id="withdraw-method" value={withdrawMethod} onChange={(e) => setWithdrawMethod(e.target.value)} className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm">
              <option value="bank_transfer">{t("workspace.services.bankTransfer", "Bank transfer")}</option>
              <option value="mobile_money">{t("workspace.services.mobileMoney", "Mobile money")}</option>
              <option value="paypal">{t("workspace.payPal", "PayPal")}</option>
                <option value="other">{t("workspace.services.other", "Other")}</option>
              </select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="withdraw-payout-details">{t("workspace.services.payoutDetails", "Payout details")}</Label>
              <Input id="withdraw-payout-details" value={payoutDetails} onChange={(e) => setPayoutDetails(e.target.value)} placeholder={t("workspace.services.payoutDetails", "Payout details")} />
            </div>
          </div>
          <Button size="sm" className="w-full sm:w-auto" onClick={() => void requestWithdraw()}>
            {t("workspace.services.requestWithdraw", "Request withdrawal")}
          </Button>
          {withdrawals.length > 0 && (
            <ul className="space-y-2 text-xs text-muted-foreground">
              {withdrawals.map((request) => (
                <li key={request.id} className="flex flex-wrap justify-between gap-3">
                  <span>{money(request.currency, request.amount)} · {statusLabel(request.method)}</span>
                  <span className="font-medium">{statusLabel(request.status)}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}

      {user && (
        <Card className="space-y-3 p-5 sm:p-6">
          <h3 className="text-sm font-semibold">{t("workspace.services.availability", "Your availability & rate")}</h3>
          <p className="text-sm leading-relaxed text-muted-foreground">
            {t("workspace.services.availabilityInTalent", "Set your availability and rate in the Talent tab, where people looking to hire can find you.")}
          </p>
          <Button asChild size="sm" variant="outline" className="w-full sm:w-auto">
            <Link href="/workspace?tab=talent">{t("workspace.tabFindTalent", "Find Talent")}</Link>
          </Button>
        </Card>
      )}
    </div>
  );
}
