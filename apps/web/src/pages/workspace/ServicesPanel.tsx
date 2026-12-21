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
  creator?: { id: number; displayName: string; username: string; avatarUrl: string | null } | null;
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
  const [commissionFor, setCommissionFor] = useState<Listing | null>(null);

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

  // Availability / withdraw forms
  const [rate, setRate] = useState("");
  const [hours, setHours] = useState("");
  const [rateCurrency, setRateCurrency] = useState("USD");
  const [availabilityPublic, setAvailabilityPublic] = useState(true);
  const [withdrawAmount, setWithdrawAmount] = useState("");
  const [withdrawCurrency, setWithdrawCurrency] = useState("USD");
  const [withdrawMethod, setWithdrawMethod] = useState("bank_transfer");
  const [payoutDetails, setPayoutDetails] = useState("");

  const load = useCallback(async () => {
    if (!creatorIncomeEnabled) { setLoading(false); return; }
    setLoading(true);
    setError("");
    try {
      const params = new URLSearchParams({ limit: "30" });
      if (query.trim()) params.set("q", query.trim());
      const res = await apiFetch(`/api/services?${params}`);
      if (!res.ok) throw new Error(t("workspace.services.loadFailed", "Could not load services."));
      const data = await res.json();
      setListings(Array.isArray(data) ? data : []);
      if (user) {
        const [mine, balance] = await Promise.all([
          apiFetch("/api/services/me").then((r) => (r.ok ? r.json() : [])).catch(() => []),
          apiFetch("/api/payments/earnings/balance").then((r) => (r.ok ? r.json() : null)).catch(() => null),
        ]);
        setMyListings(Array.isArray(mine) ? mine : []);
        setBalances(Array.isArray(balance?.balances) ? balance.balances : []);
        setWithdrawals(Array.isArray(balance?.withdrawRequests) ? balance.withdrawRequests : []);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t("workspace.services.loadFailed", "Could not load services."));
    } finally {
      setLoading(false);
    }
  }, [query, user, t, creatorIncomeEnabled]);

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

  const createListing = async () => {
    try {
      const res = await apiFetch("/api/services", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: title.trim(),
          description: description.trim(),
          category: category.trim(),
          pricingModel: "fixed",
          priceFrom: price ? Number(price) : undefined,
          currency: currency.toUpperCase(),
          skills: skills.split(",").map((s) => s.trim()).filter(Boolean),
          deliverables: [],
          portfolioUrls: [],
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error ?? `Request failed (${res.status})`);
      toast({ title: t("workspace.services.created", "Service listing created") });
      setShowCreate(false);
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
      if (!res.ok) throw new Error(`Request failed (${res.status})`);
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
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.link) throw new Error(data?.error ?? `Request failed (${res.status})`);
      window.location.href = data.link;
    } catch (err) { fail(err); setBusyId(null); }
  };

  const sendCommission = async () => {
    if (!commissionFor) return;
    setBusyId(commissionFor.id);
    try {
      const res = await apiFetch(`/api/services/${commissionFor.id}/commission`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: commissionTitle.trim(),
          description: commissionDescription.trim(),
          budget: commissionBudget ? Number(commissionBudget) : undefined,
          currency: commissionFor.currency,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error ?? `Request failed (${res.status})`);
      toast({ title: t("workspace.services.commissionSent", "Commission request sent") });
      setCommissionFor(null);
      setCommissionTitle(""); setCommissionDescription(""); setCommissionBudget("");
    } catch (err) { fail(err); } finally { setBusyId(null); }
  };

  const saveAvailability = async () => {
    try {
      const res = await apiFetch("/api/users/me/availability", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          status: "available",
          ratePerHour: rate ? Number(rate) : undefined,
          hoursPerWeek: hours ? Number(hours) : undefined,
          currency: rateCurrency.toUpperCase(),
          isPublic: availabilityPublic,
        }),
      });
      if (!res.ok) throw new Error(`Request failed (${res.status})`);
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
      if (!res.ok) throw new Error(data?.error ?? `Request failed (${res.status})`);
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
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("workspace.services.search", "Search services…")}
            className="h-9 pl-9 text-sm"
          />
        </div>
        {user && (
          <Button size="sm" className="h-9 gap-1.5" onClick={() => setShowCreate((v) => !v)}>
            <Plus className="h-4 w-4" /> {t("workspace.services.create", "Offer a service")}
          </Button>
        )}
      </div>

      {showCreate && (
        <Card className="space-y-3 p-4">
          <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder={t("workspace.services.titlePlaceholder", "Service title")} />
          <Textarea value={description} onChange={(e) => setDescription(e.target.value)} placeholder={t("workspace.services.descriptionPlaceholder", "Describe what you deliver (at least 20 characters)")} rows={3} />
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Input value={category} onChange={(e) => setCategory(e.target.value)} placeholder={t("workspace.services.category", "Category")} />
            <Input value={price} onChange={(e) => setPrice(e.target.value)} type="number" min="0" step="0.01" placeholder={t("workspace.services.price", "Fixed price")} />
            <Input value={currency} onChange={(e) => setCurrency(e.target.value)} maxLength={3} aria-label={t("workspace.services.currency", "Currency")} />
            <Input value={skills} onChange={(e) => setSkills(e.target.value)} placeholder={t("workspace.services.skills", "Skills, comma separated")} />
          </div>
          <Button size="sm" onClick={() => void createListing()}>
            {t("workspace.services.publish", "Publish listing")}
          </Button>
        </Card>
      )}

      {error && (
        <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive" role="alert">
          {error} <Button variant="outline" size="sm" className="ml-2" onClick={() => void load()}>{t("common.retry", "Retry")}</Button>
        </div>
      )}

      {loading && listings.length === 0 ? (
        <p className="py-6 text-sm text-muted-foreground">{t("common.loading", "Loading…")}</p>
      ) : listings.length === 0 && !error ? (
        <Card className="p-10 text-center">
          <Store className="mx-auto mb-3 h-8 w-8 text-muted-foreground" />
          <p className="text-sm text-muted-foreground">{t("workspace.services.empty", "No services listed yet.")}</p>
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
                  </Link>
                )}
                <span className="ml-auto text-sm font-semibold">
                  {listing.priceFrom != null ? money(listing.currency, listing.priceFrom) : t("workspace.services.negotiable", "Negotiable")}
                </span>
              </div>
              {user && listing.creatorId !== user.id && (
                <div className="flex gap-2">
                  {listing.pricingModel === "fixed" && listing.priceFrom != null && (
                    <Button size="sm" className="flex-1" disabled={busyId === listing.id} onClick={() => void checkout(listing)}>
                      {busyId === listing.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : t("workspace.services.buy", "Buy now")}
                    </Button>
                  )}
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

      {user && myListings.length > 0 && (
        <Card className="space-y-2 p-4">
          <h3 className="text-sm font-semibold">{t("workspace.services.mine", "My listings")}</h3>
          {myListings.map((listing) => (
            <div key={listing.id} className="flex flex-wrap items-center gap-2 text-sm">
              <span className="min-w-0 flex-1 truncate">{listing.title}</span>
              <Badge variant="outline" className="text-[10px]">
                {listing.isActive === false ? t("workspace.services.inactive", "Inactive") : t("workspace.services.active", "Active")}
              </Badge>
              <Button size="sm" variant="outline" disabled={busyId === listing.id} onClick={() => void toggleListing(listing)}>
                {listing.isActive === false ? t("workspace.services.activate", "Activate") : t("workspace.services.deactivate", "Deactivate")}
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
            <Input value={withdrawAmount} onChange={(e) => setWithdrawAmount(e.target.value)} type="number" min="0" step="0.01" placeholder={t("workspace.services.amount", "Amount")} />
            <Input value={withdrawCurrency} onChange={(e) => setWithdrawCurrency(e.target.value)} maxLength={3} aria-label={t("workspace.services.currency", "Currency")} />
            <select value={withdrawMethod} onChange={(e) => setWithdrawMethod(e.target.value)} className="h-10 rounded-md border border-input bg-background px-2 text-sm" aria-label={t("workspace.services.method", "Payout method")}>
              <option value="bank_transfer">{t("workspace.services.bankTransfer", "Bank transfer")}</option>
              <option value="mobile_money">{t("workspace.services.mobileMoney", "Mobile money")}</option>
              <option value="paypal">PayPal</option>
              <option value="other">{t("workspace.services.other", "Other")}</option>
            </select>
            <Input value={payoutDetails} onChange={(e) => setPayoutDetails(e.target.value)} placeholder={t("workspace.services.payoutDetails", "Payout details")} />
          </div>
          <Button size="sm" onClick={() => void requestWithdraw()}>
            {t("workspace.services.requestWithdraw", "Request withdrawal")}
          </Button>
          {withdrawals.length > 0 && (
            <ul className="space-y-1 text-xs text-muted-foreground">
              {withdrawals.map((request) => (
                <li key={request.id} className="flex justify-between gap-2">
                  <span>{money(request.currency, request.amount)} · {request.method}</span>
                  <span className="font-medium">{request.status}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}

      {user && (
        <Card className="space-y-3 p-4">
          <h3 className="text-sm font-semibold">{t("workspace.services.availability", "Your availability & rate")}</h3>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Input value={rate} onChange={(e) => setRate(e.target.value)} type="number" min="0" step="0.01" placeholder={t("workspace.services.ratePerHour", "Rate / hour")} />
            <Input value={rateCurrency} onChange={(e) => setRateCurrency(e.target.value)} maxLength={3} aria-label={t("workspace.services.currency", "Currency")} />
            <Input value={hours} onChange={(e) => setHours(e.target.value)} type="number" min="1" max="80" placeholder={t("workspace.services.hoursPerWeek", "Hours / week")} />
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
