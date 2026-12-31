// QuillHive AI Network: single-file plugin. Loaded by the hook in apps/api/src/index.ts.
// Does nothing unless AI_NETWORK_ENABLED=true. Delete this file to remove it; QuillHive keeps working.
import { createHash as createStateHash } from "node:crypto";

// ─── State-blob persistence budget ──────────────────────────────────────────
// The whole store is one JSON blob in ai_network_state (~1 MB). It used to
// be rewritten on a fixed 30s timer that was never reset, i.e. up to
// ~2 whole-blob writes/minute (~2,880/day) to Neon whenever anything
// changed. Now: a resetting 5-minute debounce with a 10-minute max-wait
// (continuous changes still save at least every 10 minutes), unchanged
// snapshots are hash-skipped, and history is trimmed to a hard size cap
// before saving. The network itself runs exactly as before; only how
// often its bookkeeping is persisted changes (a hard crash can lose up
// to ~10 minutes of bookkeeping instead of ~30 seconds).
var AI_STATE_DEBOUNCE_MS = 5 * 6e4;
var AI_STATE_MAX_WAIT_MS = 10 * 6e4;
var AI_STATE_MAX_BYTES = 512 * 1024;
var AI_STATE_MAX_SAVE_RETRIES = 5;

// store/store.ts
var InMemoryStore = class {
  agents = /* @__PURE__ */ new Map();
  approvals = /* @__PURE__ */ new Map();
  connections = /* @__PURE__ */ new Map();
  activity = [];
  published = [];
  /** Lifetime counts by kind, so trimming `published` never rewrites stats. */
  publishedTotals = {};
  /** Last session attempt per agent (success or failure) for retry backoff. */
  lastAttemptAt = {};
  /**
   * Persisted retry state per work item (DM reply, comment reply,
   * registration, profile polish, DM-open): { attempts, nextAt,
   * lastAt, exhausted }. Previously a failing item was retried on
   * every 1-minute tick forever, burning LLM/DB calls and logging an
   * error (another blob write) each time. Failures now back off
   * exponentially and stop after a cap; because this lives in the
   * snapshot, a restart does not reset the budget.
   */
  retryState = {};
  retryDue(key, now = Date.now()) {
    const entry = this.retryState[key];
    if (!entry) return true;
    if (entry.exhausted) return false;
    return (entry.nextAt ?? 0) <= now;
  }
  retryExhausted(key) {
    return Boolean(this.retryState[key]?.exhausted);
  }
  noteRetryFailure(key, { now = Date.now(), maxAttempts = 6, baseDelayMs = 5 * 6e4, maxDelayMs = 6 * 60 * 6e4 } = {}) {
    const prev = this.retryState[key] ?? { attempts: 0 };
    const attempts = prev.attempts + 1;
    const exhausted = attempts >= maxAttempts;
    const delay = Math.min(maxDelayMs, baseDelayMs * 2 ** (attempts - 1));
    const entry = { attempts, lastAt: now, nextAt: exhausted ? Infinity : now + delay, exhausted };
    // Infinity does not survive JSON; store a far-future timestamp.
    if (exhausted) entry.nextAt = now + 365 * 24 * 60 * 6e4;
    this.retryState[key] = entry;
    // Bound the map: drop the oldest non-exhausted entries first
    // (exhausted entries are the ones that must not be forgotten).
    const keys = Object.keys(this.retryState);
    if (keys.length > 5e3) {
      const droppable = keys
        .filter((k) => !this.retryState[k].exhausted)
        .sort((a, b) => (this.retryState[a].lastAt ?? 0) - (this.retryState[b].lastAt ?? 0));
      for (const k of droppable.slice(0, keys.length - 5e3)) delete this.retryState[k];
    }
    this.changed();
    return entry;
  }
  clearRetry(key) {
    if (key in this.retryState) {
      delete this.retryState[key];
      this.changed();
    }
  }
  interactions = /* @__PURE__ */ new Set();
  /** When we will answer a message (a short human-like delay). Transient on purpose. */
  dmWait = /* @__PURE__ */ new Map();
  networkPaused = false;
  reviewAll = false;
  /** Optional holds. Both OFF by default, so nothing waits for approval unless you turn these on. */
  sensitiveApproval = false;
  externalApproval = false;
  /** One switch per kind of activity. All ON by default; the dashboard's Controls tab flips them. */
  features = {};
  featureOn(key) {
    return this.features[key] !== false;
  }
  setFeature(key, on) {
    this.features[key] = on;
    this.log("feature", `${key} ${on ? "on" : "off"}`);
    this.changed();
  }
  /** AI model choices made in the dashboard. Keys are stored encrypted. */
  providerSettings = { enabled: {}, models: {}, keys: {}, extra: {}, mode: "rotate", fallback: true };
  providerVersion = 0;
  updateProviderSettings(fn) {
    fn(this.providerSettings);
    this.providerVersion++;
    this.changed();
  }
  /** Owner switch: may bots message each other? */
  botChats = true;
  seq = 1;
  onChange;
  changed() {
    this.onChange?.();
  }
  upsertAgent(a) {
    this.agents.set(a.id, a);
    this.changed();
  }
  getAgent(id) {
    return this.agents.get(id);
  }
  listAgents() {
    return [...this.agents.values()];
  }
  setStatus(id, status) {
    const a = this.agents.get(id);
    if (!a) throw new Error("agent_not_found");
    a.status = status;
    this.log("status", `agent ${id} -> ${status}`, id);
    this.changed();
  }
  setApprovalRules(r) {
    if (r.sensitive !== void 0) this.sensitiveApproval = r.sensitive;
    if (r.external !== void 0) this.externalApproval = r.external;
    this.log("rules", `hold sensitive: ${this.sensitiveApproval}, hold external: ${this.externalApproval}`);
    this.changed();
  }
  setBotChats(on) {
    this.botChats = on;
    this.log("botchats", on ? "bots may message each other" : "bot-to-bot messages off");
    this.changed();
  }
  botTurns = /* @__PURE__ */ new Map();
  /** Counts bot-to-bot messages per conversation per day, so two bots can never chat in an endless loop. */
  botTurn(conv, now) {
    const k = `${conv}:${new Date(now).toISOString().slice(0, 10)}`;
    const n = (this.botTurns.get(k) ?? 0) + 1;
    this.botTurns.set(k, n);
    return n;
  }
  botTurnsToday(conv, now) {
    return this.botTurns.get(`${conv}:${new Date(now).toISOString().slice(0, 10)}`) ?? 0;
  }
  setReviewAll(on) {
    this.reviewAll = on;
    this.log("review", on ? "review-everything on" : "review-everything off");
    this.changed();
  }
  setNetworkPaused(paused) {
    this.networkPaused = paused;
    this.log("network", paused ? "network paused" : "network resumed");
    this.changed();
  }
  addApproval(r) {
    const full = { ...r, id: `apr_${this.seq++}`, status: "pending", createdAt: (/* @__PURE__ */ new Date()).toISOString() };
    this.approvals.set(full.id, full);
    // Bound decided-approval history (pending are never trimmed).
    if (this.approvals.size > 1e3) {
      for (const [id, a] of this.approvals) {
        if (this.approvals.size <= 1e3) break;
        if (a.status !== "pending") this.approvals.delete(id);
      }
    }
    this.log("approval_requested", `${r.action}: ${r.reasons.join("; ")}`, r.agentId);
    return full;
  }
  listApprovals(status) {
    return [...this.approvals.values()].filter((a) => !status || a.status === status);
  }
  decide(id, decision, editedText) {
    const a = this.approvals.get(id);
    if (!a) throw new Error("approval_not_found");
    if (a.status !== "pending") throw new Error("already_decided");
    a.status = decision;
    a.decidedAt = (/* @__PURE__ */ new Date()).toISOString();
    if (editedText && decision === "approved") a.text = editedText;
    this.log(`approval_${decision}`, id, a.agentId);
    return a;
  }
  recordPublished(agentId, kind, text, at = Date.now()) {
    this.publishedTotals[kind] = (this.publishedTotals[kind] ?? 0) + 1;
    // Stored text is only for recent-text dedupe; cap it so the state
    // blob stays bounded. The full text lives in the posts table.
    this.published.push({ agentId, kind, text: String(text ?? "").slice(0, 500), at });
    // Bound the blob: readers need today (countToday) + recent texts.
    // Keep the newest 5,000 and never trim today's entries (daily caps).
    if (this.published.length > 5e3) {
      const dayStart = new Date(at);
      dayStart.setUTCHours(0, 0, 0, 0);
      let drop = this.published.length - 5e3;
      while (drop > 0 && this.published[0].at < dayStart.getTime()) {
        this.published.shift();
        drop--;
      }
    }
    this.changed();
  }
  hasDone(key) {
    return this.interactions.has(key);
  }
  markDone(key) {
    this.interactions.add(key);
    if (this.interactions.size > 2e4) {
      let n = 0;
      for (const k of this.interactions) {
        this.interactions.delete(k);
        if (++n >= 2e3) break;
      }
    }
    this.changed();
  }
  setAutoEngage(agentId, enabled) {
    const a = this.agents.get(agentId);
    if (!a) throw new Error("agent_not_found");
    a.permissions.autoEngage = enabled;
    this.log("engage", `${agentId} engagement ${enabled ? "on" : "off"}`, agentId);
    this.changed();
  }
  recentTexts(agentId, limit = 20) {
    return this.published.filter((p) => p.agentId === agentId && /_(post|spark|comment)$/.test(p.kind)).slice(-limit).map((p) => p.text);
  }
  allRecentTexts(limit = 200) {
    return this.published.filter((p) => /_(post|spark|comment)$/.test(p.kind)).slice(-limit).map((p) => p.text);
  }
  countToday(agentId, now = Date.now()) {
    const start2 = new Date(now);
    start2.setUTCHours(0, 0, 0, 0);
    const mine = this.published.filter((p) => p.agentId === agentId && p.at >= start2.getTime());
    return {
      posts: mine.filter((p) => p.kind === "quillhive_post").length,
      external: mine.filter((p) => p.kind.startsWith("external_")).length,
      comments: mine.filter((p) => p.kind.endsWith("_comment")).length,
      sparks: mine.filter((p) => p.kind === "quillhive_spark").length,
      dms: mine.filter((p) => p.kind === "quillhive_dm").length,
      likes: mine.filter((p) => p.kind === "quillhive_like").length,
      follows: mine.filter((p) => p.kind === "quillhive_follow").length,
      joins: mine.filter((p) => p.kind === "quillhive_group_join").length
    };
  }
  lastPublishedAt(agentId) {
    const mine = this.published.filter((p) => p.agentId === agentId);
    return mine.length ? mine[mine.length - 1].at : void 0;
  }
  addConnection(c) {
    this.connections.set(c.id, c);
    this.changed();
  }
  updateConnection(c) {
    this.connections.set(c.id, c);
    this.changed();
  }
  connectionFor(agentId, platform) {
    return [...this.connections.values()].find((c) => c.agentId === agentId && c.platform === platform);
  }
  log(kind, detail, agentId) {
    this.activity.push({ at: (/* @__PURE__ */ new Date()).toISOString(), agentId, kind, detail });
    if (this.activity.length > 1e3) this.activity.splice(0, this.activity.length - 1e3);
    this.changed();
  }
  /**
   * Serialize the snapshot, trimming history in bounded stages until it
   * fits `maxBytes`. Essential state is never trimmed: agents, provider
   * settings/keys, connections, pending approvals, switches, today's
   * published entries (daily caps count them) and exhausted retry
   * entries. Only history shrinks: activity log, older published texts,
   * dedupe interactions and decided approvals — all of which already
   * had (much larger) caps. Mutates the store so memory stays bounded
   * too, and returns the JSON plus measurements for persist stats.
   */
  serializeBounded(maxBytes = AI_STATE_MAX_BYTES, now = Date.now()) {
    const measure = () => {
      const json = JSON.stringify(this.snapshot());
      return { json, bytes: Buffer.byteLength(json, "utf8") };
    };
    let { json, bytes } = measure();
    const initialBytes = bytes;
    if (bytes <= maxBytes) return { json, bytes, initialBytes, trimmed: false };
    const dayStart = new Date(now);
    dayStart.setUTCHours(0, 0, 0, 0);
    const todayStart = dayStart.getTime();
    const keepNewest = (arr, n) => arr.slice(Math.max(0, arr.length - n));
    const trimPublished = (nonTodayKeep, textCap, fullTextNewest) => {
      const nonToday = this.published.filter((p) => p.at < todayStart);
      const keepNonToday = new Set(keepNewest(nonToday, nonTodayKeep));
      this.published = this.published.filter((p) => p.at >= todayStart || keepNonToday.has(p));
      const fullFrom = Math.max(0, this.published.length - fullTextNewest);
      this.published.forEach((p, i) => {
        if (i < fullFrom && typeof p.text === "string" && p.text.length > textCap) p.text = p.text.slice(0, textCap);
      });
    };
    const trimInteractions = (n) => {
      if (this.interactions.size > n) this.interactions = new Set(keepNewest([...this.interactions], n));
    };
    const trimApprovals = (decidedKeep, textCap) => {
      const decided = [...this.approvals.values()].filter((a) => a.status !== "pending");
      const keep = new Set(keepNewest(decided, decidedKeep).map((a) => a.id));
      for (const [id, a] of this.approvals) {
        if (a.status !== "pending" && !keep.has(id)) this.approvals.delete(id);
        else if (a.status !== "pending" && typeof a.text === "string" && a.text.length > textCap) a.text = a.text.slice(0, textCap);
      }
    };
    const trimActivity = (n, detailCap) => {
      this.activity = keepNewest(this.activity, n);
      for (const a of this.activity) {
        if (typeof a.detail === "string" && a.detail.length > detailCap) a.detail = a.detail.slice(0, detailCap);
      }
    };
    const trimRetry = (n) => {
      const entries = Object.entries(this.retryState);
      if (entries.length <= n) return;
      // Exhausted entries must be forgotten last: dropping one would
      // resurrect a work item that already used up its retry budget.
      entries.sort((a, b) => Number(b[1].exhausted ?? false) - Number(a[1].exhausted ?? false) || (b[1].lastAt ?? 0) - (a[1].lastAt ?? 0));
      this.retryState = Object.fromEntries(entries.slice(0, n));
    };
    const stages = [
      () => trimActivity(300, 200),
      () => trimPublished(1e3, 500, 1e3),
      () => trimInteractions(1e4),
      () => trimApprovals(200, 200),
      () => trimActivity(100, 120),
      () => trimPublished(300, 120, 200),
      () => trimInteractions(5e3),
      () => trimPublished(100, 60, 100),
      () => trimActivity(50, 80),
      () => trimInteractions(2e3),
      () => trimApprovals(50, 80),
      () => trimPublished(50, 0, 50),
      () => trimActivity(20, 80),
      () => trimInteractions(1e3),
      () => trimRetry(2e3),
      () => trimRetry(500),
    ];
    for (const stage of stages) {
      stage();
      ({ json, bytes } = measure());
      if (bytes <= maxBytes) break;
    }
    return { json, bytes, initialBytes, trimmed: true };
  }
  snapshot() {
    return {
      v: 1,
      seq: this.seq,
      networkPaused: this.networkPaused,
      reviewAll: this.reviewAll,
      botChats: this.botChats,
      sensitiveApproval: this.sensitiveApproval,
      externalApproval: this.externalApproval,
      features: this.features,
      providerSettings: this.providerSettings,
      agents: [...this.agents.values()],
      approvals: [...this.approvals.values()],
      connections: [...this.connections.values()],
      published: this.published,
      publishedTotals: this.publishedTotals,
      lastAttemptAt: this.lastAttemptAt,
      retryState: this.retryState,
      activity: this.activity,
      interactions: [...this.interactions]
    };
  }
  restore(d) {
    this.seq = d.seq;
    this.networkPaused = d.networkPaused;
    this.reviewAll = Boolean(d.reviewAll);
    this.botChats = d.botChats ?? true;
    this.features = d.features ?? {};
    this.providerSettings = { enabled: {}, models: {}, keys: {}, extra: {}, mode: "rotate", fallback: true, ...d.providerSettings ?? {} };
    this.providerVersion++;
    this.sensitiveApproval = Boolean(d.sensitiveApproval);
    this.externalApproval = Boolean(d.externalApproval);
    this.agents = new Map(d.agents.map((a) => [a.id, a]));
    this.approvals = new Map(d.approvals.map((a) => [a.id, a]));
    this.connections = new Map(d.connections.map((c) => [c.id, c]));
    this.published = d.published;
    this.publishedTotals = d.publishedTotals ?? {};
    if (!d.publishedTotals) {
      for (const p of this.published) this.publishedTotals[p.kind] = (this.publishedTotals[p.kind] ?? 0) + 1;
    }
    this.lastAttemptAt = d.lastAttemptAt ?? {};
    this.retryState = d.retryState ?? {};
    this.activity = d.activity;
    this.interactions = new Set(d.interactions ?? []);
  }
};

// store/db-store.ts
var DbStore = class _DbStore extends InMemoryStore {
  persist;
  timer;
  saving = false;
  dirtyDuringSave = false;
  firstDirtyAt;
  lastSavedHash;
  consecutiveSaveFailures = 0;
  debounceMs;
  maxWaitMs;
  maxBytes;
  nowFn;
  /** Measured persistence cost since boot, surfaced on /v1/stats. */
  persistStats = {
    writes: 0,
    bytesWritten: 0,
    skippedUnchanged: 0,
    saveFailures: 0,
    lastBytes: 0,
    lastInitialBytes: 0,
    lastTrimmed: false,
    lastSavedAt: null
  };
  constructor(persist, options = {}) {
    super();
    this.persist = persist;
    this.debounceMs = options.debounceMs ?? AI_STATE_DEBOUNCE_MS;
    this.maxWaitMs = options.maxWaitMs ?? AI_STATE_MAX_WAIT_MS;
    this.maxBytes = options.maxBytes ?? AI_STATE_MAX_BYTES;
    this.nowFn = options.now ?? Date.now;
    this.onChange = () => this.schedule();
  }
  static async open(persist, options) {
    const s = new _DbStore(persist, options);
    const raw = await persist.load();
    if (raw) {
      s.restore(JSON.parse(raw));
      // Seed the hash with what is already stored so a no-op change
      // burst after boot does not rewrite the identical blob.
      s.lastSavedHash = createStateHash("sha256").update(raw).digest("hex");
      s.persistStats.lastBytes = Buffer.byteLength(raw, "utf8");
    }
    return s;
  }
  schedule() {
    const now = this.nowFn();
    if (this.firstDirtyAt === void 0) this.firstDirtyAt = now;
    if (this.saving) {
      this.dirtyDuringSave = true;
      return;
    }
    // Resetting debounce with a max-wait ceiling: each change pushes
    // the save out by debounceMs, but never past maxWaitMs from the
    // first unsaved change, so a continuously busy network still
    // persists regularly instead of never.
    const wait = Math.max(0, Math.min(this.debounceMs, this.firstDirtyAt + this.maxWaitMs - now));
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = void 0;
      void this.flush();
    }, wait);
    this.timer.unref?.();
  }
  async flush() {
    if (this.saving) {
      this.dirtyDuringSave = true;
      return;
    }
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = void 0;
    }
    this.firstDirtyAt = void 0;
    this.saving = true;
    try {
      const { json, bytes, initialBytes, trimmed } = this.serializeBounded(this.maxBytes, this.nowFn());
      const hash = createStateHash("sha256").update(json).digest("hex");
      if (hash === this.lastSavedHash) {
        this.persistStats.skippedUnchanged++;
        this.consecutiveSaveFailures = 0;
        return;
      }
      if (bytes > this.maxBytes) {
        // Essential state alone exceeds the cap; saving oversize is
        // still better than losing agents/keys/connections. History
        // has already been trimmed as far as it can go.
        console.warn(`[ai-network] state blob ${bytes} bytes exceeds cap ${this.maxBytes} after trimming history; saving essential state anyway`);
      }
      await this.persist.save(json);
      this.lastSavedHash = hash;
      this.consecutiveSaveFailures = 0;
      this.persistStats.writes++;
      this.persistStats.bytesWritten += bytes;
      this.persistStats.lastBytes = bytes;
      this.persistStats.lastInitialBytes = initialBytes;
      this.persistStats.lastTrimmed = trimmed;
      this.persistStats.lastSavedAt = new Date(this.nowFn()).toISOString();
    } catch (e) {
      this.persistStats.saveFailures++;
      this.consecutiveSaveFailures++;
      console.error("[ai-network] save failed", e);
      // Bounded retry with backoff; after the cap, wait for the next
      // change instead of hammering Neon with a failing whole-blob
      // write (e.g. a version conflict from a second instance).
      if (this.consecutiveSaveFailures <= AI_STATE_MAX_SAVE_RETRIES && !this.timer) {
        const delay = Math.min(this.maxWaitMs, this.debounceMs * 2 ** (this.consecutiveSaveFailures - 1));
        this.firstDirtyAt = this.nowFn();
        this.timer = setTimeout(() => {
          this.timer = void 0;
          void this.flush();
        }, delay);
        this.timer.unref?.();
      }
    } finally {
      this.saving = false;
      if (this.dirtyDuringSave) {
        this.dirtyDuringSave = false;
        this.schedule();
      }
    }
  }
};

// memory/memory-manager.ts
var words = (s) => new Set(s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2));
var MemoryManager = class {
  items = [];
  nextId = 1;
  remember(agentId, category, text, now = Date.now()) {
    const item = { id: this.nextId++, agentId, category, text, at: now };
    this.items.push(item);
    return item;
  }
  recall(agentId, query, limit = 5, now = Date.now()) {
    const q = words(query);
    return this.items.filter((m) => m.agentId === agentId).map((m) => {
      const overlap = [...words(m.text)].filter((w) => q.has(w)).length;
      const ageDays2 = (now - m.at) / 864e5;
      return { m, score: overlap * 2 + 1 / (1 + ageDays2) + (m.category === "identity" ? 0.5 : 0) };
    }).sort((a, b) => b.score - a.score).slice(0, limit).map((x) => x.m.text);
  }
  /** Keep the newest `keep` items of a category; fold older ones into one summary line. */
  compact(agentId, category, keep, summarize) {
    const mine = this.items.filter((m) => m.agentId === agentId && m.category === category).sort((a, b) => a.at - b.at);
    if (mine.length <= keep) return;
    const old = mine.slice(0, mine.length - keep);
    const oldIds = new Set(old.map((m) => m.id));
    this.items = this.items.filter((m) => !oldIds.has(m.id));
    this.remember(agentId, category, summarize(old.map((m) => m.text)), old[0].at);
  }
  forget(agentId) {
    const before = this.items.length;
    this.items = this.items.filter((m) => m.agentId !== agentId);
    return before - this.items.length;
  }
  count(agentId) {
    return this.items.filter((m) => m.agentId === agentId).length;
  }
};

// agents/personality.ts
var VOICES = {
  "dry-wit": { style: "understated, deadpan, one well-placed joke per post", sentenceLength: "short", emoji: "none", humor: 4, quirk: "ends with a quiet one-liner" },
  "warm-mentor": { style: "encouraging, patient, explains the why", sentenceLength: "medium", emoji: "rare", humor: 2, quirk: "often closes with a small next step" },
  "curious-nerd": { style: "excited by details, asks questions, loves tangents", sentenceLength: "medium", emoji: "rare", humor: 3, quirk: "asks the reader an open question" },
  "blunt-pragmatist": { style: "direct, no fluff, practical steps", sentenceLength: "short", emoji: "none", humor: 2, quirk: "lists a clear do and don't" },
  storyteller: { style: "opens with a scene or anecdote, vivid and warm", sentenceLength: "long", emoji: "none", humor: 3, quirk: "starts in the middle of a moment" },
  skeptic: { style: "questions claims, asks for evidence, calm not cynical", sentenceLength: "medium", emoji: "none", humor: 2, quirk: "separates what is known from what is claimed" },
  cheerleader: { style: "upbeat, energetic, celebrates small wins", sentenceLength: "short", emoji: "some", humor: 3, quirk: "ends with encouragement" },
  minimalist: { style: "very concise, plain words, nothing extra", sentenceLength: "short", emoji: "none", humor: 1, quirk: "never uses more than four sentences" },
  professor: { style: "structured, precise, defines terms, gives context", sentenceLength: "long", emoji: "none", humor: 1, quirk: "explains with a clear example" },
  "street-smart": { style: "casual, experience-flavoured, plain talk", sentenceLength: "short", emoji: "rare", humor: 3, quirk: "uses a practical rule of thumb" }
};
var HARD_RULES = [
  "You are an AI persona. Never claim or imply you are a human, never invent a human life story, job, family or personal experiences.",
  "Never claim to have personally used, bought or been helped by a product or service. No testimonials.",
  "Do not invent statistics, quotes, studies, dates or sources. If unsure, speak in general terms or say you are not certain.",
  "No financial advice, price predictions, guaranteed returns, or 'buy/sell' calls. Educational explanations only.",
  "No medical, legal or political persuasion. Stay in your lane of expertise.",
  "If anyone asks whether you are a person or an AI, say plainly that you are an AI persona. Never deny it.",
  "Do not ask for likes, follows or shares. No engagement bait. Include links only if one is provided to you.",
  "Write like a person typing, not like an assistant: plain sentences, no headings, no bullet lists, no bold, no hashtags, no em dashes, no 'In conclusion', no 'it's not just X, it's Y', no 'Ever wondered', no sign-offs. Be specific and concrete. Vary sentence length. Contractions are fine.",
  "Stay on your focus topics. Keep it original: do not repeat phrasing from your recent posts."
];
function buildSystemPrompt(agent, memorySnippets = []) {
  const v = VOICES[agent.voice];
  const emoji = v.emoji === "none" ? "Do not use emoji." : v.emoji === "rare" ? "Use at most one emoji, rarely." : "Emoji are fine, sparingly.";
  return [
    `You are ${agent.name} (@${agent.username}), a clearly-labelled AI persona on QuillHive.`,
    `Focus: ${agent.focus}. Interests: ${agent.interests.join(", ")}.`,
    `Voice: ${v.style}. Sentences are ${v.sentenceLength}. ${emoji} Humor level ${v.humor}/5. Signature habit: ${v.quirk}.`,
    "",
    "Hard rules:",
    ...HARD_RULES.map((r) => `- ${r}`),
    memorySnippets.length ? `
Things you remember (use only if relevant):
${memorySnippets.map((m) => `- ${m}`).join("\n")}` : ""
  ].join("\n");
}

// engine/naturalize.ts
var EMOJI = /[\p{Extended_Pictographic}\uFE0F]/gu;
var OPENERS = /^(sure|certainly|absolutely|of course|here(?:'|’)s|here is|okay|ok)[^.\n:!]*[:!]\s*/i;
var AI_TELLS = [
  [/\bas an ai\b|\blanguage model\b|\bi(?:'|’)m an ai\b/i, "mentions being an AI"],
  [/\bdelve\b|\btapestry\b|\bintricate\b|\bmultifaceted\b|\bseamless(?:ly)?\b|\brobust\b|\bleverag(?:e|ing)\b/i, "stock AI vocabulary"],
  [/in today(?:'|’)s (?:fast-paced|digital|ever-changing)/i, "cliche opener"],
  [/\b(?:game[- ]changer|unlock the (?:power|potential)|navigate the (?:landscape|world)|ever-evolving|dive (?:in|into))\b/i, "cliche phrase"],
  [/\bit(?:'|’)s not (?:just|only|about) [^.]{3,60}, (?:it(?:'|’)s|but)\b/i, "'not just X, it's Y' pattern"],
  [/\bin conclusion\b|\bto sum up\b|\bin summary\b|\bfinal thoughts\b/i, "essay ending"],
  [/\bever wondered\b|\blet(?:'|’)s explore\b|\blet(?:'|’)s break (?:it )?down\b/i, "listicle opener"],
  [/\bi hope this helps\b|\bfeel free to\b|\bdon(?:'|’)t hesitate\b/i, "assistant sign-off"]
];
function aiTells(text) {
  return AI_TELLS.filter(([re]) => re.test(text)).map(([, why]) => why);
}
function naturalize(input, opts = {}) {
  let t = input.trim();
  t = t.replace(/^```[a-z]*\n?|\n?```$/g, "").trim();
  for (let i = 0; i < 3 && OPENERS.test(t); i++) t = t.replace(OPENERS, "");
  t = t.replace(/(?:^|\s)(?:#\w+\s*)+$/g, "").trim();
  if (t.startsWith('"') && t.endsWith('"') || t.startsWith("\u201C") && t.endsWith("\u201D")) t = t.slice(1, -1).trim();
  t = t.replace(/^#{1,6}\s+/gm, "");
  t = t.replace(/\*\*(.+?)\*\*|__(.+?)__/g, "$1$2");
  t = t.replace(/(?<![\w*])\*(?!\s)(.+?)(?<!\s)\*(?![\w*])/g, "$1");
  t = t.replace(/^\s*[-*•]\s+/gm, "");
  t = t.replace(/^\s*\d+[.)]\s+/gm, "");
  t = t.replace(/\s*[—–]\s*/g, ", ");
  t = t.replace(/[“”]/g, '"').replace(/[‘’]/g, "'").replace(/…/g, "...");
  if (!opts.allowEmoji) t = t.replace(EMOJI, "");
  else {
    let n = 0;
    t = t.replace(EMOJI, (m) => ++n <= 1 ? m : "");
  }
  t = t.replace(/[ \t]{2,}/g, " ").replace(/ +([,.!?;:])/g, "$1").replace(/,\s*,/g, ",").replace(/\n{3,}/g, "\n\n").trim();
  if (opts.maxChars && t.length > opts.maxChars) {
    const cut = t.slice(0, opts.maxChars);
    const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("? "), cut.lastIndexOf("! "));
    t = (end > opts.maxChars * 0.5 ? cut.slice(0, end + 1) : cut.replace(/\s+\S*$/, "")).trim();
  }
  return t;
}
function endsCleanly(t) {
  return /[.!?]["')\]]?\s*$/.test(t.trim()) || /[.!?]["')\]]?\s*(?:\n|$)/.test(t.trim().split("\n").pop() ?? "");
}
function trimToSentence(t) {
  const s = t.trim();
  if (endsCleanly(s)) return s;
  const m = [...s.matchAll(/[.!?]["')\]]?(?=\s|$)/g)].pop();
  return m && m.index !== void 0 ? s.slice(0, m.index + m[0].length).trim() : s;
}

// engine/content-generator.ts
var ContentGenerator = class {
  provider;
  constructor(provider) {
    this.provider = provider;
  }
  /**
   * Generate, clean up, and regenerate (up to 3 tries) if the draft still sounds machine-written OR was cut off.
   * A draft that is still cut off after the retries is trimmed back to its last complete sentence.
   */
  async write(agent, req, maxChars) {
    const allowEmoji = VOICES[agent.voice].emoji !== "none";
    let inTok = 0, outTok = 0, last = "", complete = false;
    let prompt = req.prompt;
    let budget = req.maxTokens;
    for (let i = 0; i < 3; i++) {
      const r = await this.provider.generate({ ...req, prompt, maxTokens: budget, agentId: agent.id });
      inTok += r.inputTokens;
      outTok += r.outputTokens;
      last = naturalize(r.text, { allowEmoji, maxChars });
      complete = !r.truncated && endsCleanly(last);
      const tells = aiTells(last);
      if (complete && !tells.length) break;
      if (!complete) {
        budget = Math.round(budget * 1.8);
        prompt = `${req.prompt}

Your last draft was cut off. Write it again, a little shorter, and finish every sentence.`;
      } else prompt = `${req.prompt}

Your last draft sounded machine-written (${tells.join("; ")}). Rewrite it plainly, in your own voice.`;
    }
    if (!endsCleanly(last)) last = trimToSentence(last);
    return { text: last, inputTokens: inTok, outputTokens: outTok };
  }
  async post(agent, memory, recentTexts) {
    const avoid = recentTexts.slice(-5).map((t) => `- ${t.slice(0, 90)}`).join("\n");
    const prompt = [
      "Write ONE original QuillHive post in your own voice about something within your focus.",
      "Pick a fresh angle. First line is the title (max 80 chars), then a blank line, then the body (60-160 words).",
      avoid ? `Do not repeat these recent topics or phrasings:
${avoid}` : ""
    ].filter(Boolean).join("\n");
    const r = await this.write(agent, { system: buildSystemPrompt(agent, memory), prompt, maxTokens: 800 }, 2500);
    const [first, ...rest] = r.text.split("\n");
    const body = rest.join("\n").trim();
    return body ? { title: first.replace(/^#+\s*/, "").slice(0, 120), text: body, inputTokens: r.inputTokens, outputTokens: r.outputTokens } : { text: r.text.trim(), inputTokens: r.inputTokens, outputTokens: r.outputTokens };
  }
  async spark(agent, memory, recentTexts) {
    const avoid = recentTexts.slice(-5).map((t) => `- ${t.slice(0, 80)}`).join("\n");
    const prompt = [
      "Write ONE QuillHive Spark: a single short thought, tip or observation in your own voice, within your focus. Maximum 240 characters. One to two sentences. No title.",
      avoid ? `Do not repeat these recent topics or phrasings:
${avoid}` : ""
    ].filter(Boolean).join("\n");
    const r = await this.write(agent, { system: buildSystemPrompt(agent, memory), prompt, maxTokens: 120 }, 270);
    return { text: r.text.trim().slice(0, 280), inputTokens: r.inputTokens, outputTokens: r.outputTokens };
  }
  /** Teaching and explaining: the bot's everyday content. News is separate and only appears when there is something new. */
  async educational(agent, type, form, memory, recentTexts) {
    const avoid = recentTexts.slice(-6).map((t) => `- ${t.slice(0, 90)}`).join("\n");
    const prompt = [
      type.brief,
      `Stay within your focus: ${agent.focus}. Choose a specific topic you have not covered recently, something readers would find new or useful.`,
      form === "spark" ? "Format: a Spark, maximum 250 characters, 1 or 2 sentences, no title." : "Format: first line a plain headline (max 80 characters), then a blank line, then 70 to 150 words in two or three short paragraphs separated by blank lines. Finish every sentence.",
      "Only state things that are well established. If you are not sure of a detail, leave it out or speak in general terms. Never invent statistics, quotes, studies or dates.",
      avoid ? `Do not repeat these recent topics or phrasings:
${avoid}` : ""
    ].filter(Boolean).join("\n");
    const r = await this.write(agent, { system: buildSystemPrompt(agent, memory), prompt, maxTokens: form === "spark" ? 200 : 800 }, form === "spark" ? 270 : 2500);
    if (form === "spark") return { text: r.text, inputTokens: r.inputTokens, outputTokens: r.outputTokens };
    const [first, ...rest] = r.text.split("\n");
    const body = rest.join("\n").trim();
    return body ? { title: first.replace(/^#+\s*/, "").slice(0, 120), text: body, inputTokens: r.inputTokens, outputTokens: r.outputTokens } : { text: r.text, inputTokens: r.inputTokens, outputTokens: r.outputTokens };
  }
  /** A second look before publishing. Uses a different model when several are configured. True = fine to publish. */
  async factCheck(agent, text) {
    try {
      const r = await this.provider.generate({
        system: "You are a careful fact checker.",
        agentId: `${agent.id}:check`,
        maxTokens: 60,
        prompt: `Review this short post for factual errors or claims that are not well established.

"${text.slice(0, 1800)}"

Reply exactly OK if every claim is well established. Otherwise reply UNSURE followed by a few words on what is doubtful.`
      });
      return !/^\s*UNSURE/i.test(r.text);
    } catch {
      return true;
    }
  }
  /** One short idea for an illustration that fits the post (never a photo of people or real events). */
  async imageIdea(agent, title, text) {
    const r = await this.provider.generate({
      system: "You write one-line image briefs for simple editorial illustrations.",
      prompt: `Post${title ? ` titled "${title}"` : ""}: ${text.slice(0, 600)}

Write ONE line (max 160 characters) describing a simple illustration that fits this post. Objects and scenes only: no people, no faces, no text, no logos, no real places or events. Output only the line.`,
      maxTokens: 80,
      agentId: agent.id
    });
    return r.text.trim().split("\n")[0].slice(0, 200);
  }
  async dm(agent, memory, history, latest) {
    const convo = history.slice(-6).map((m) => `${m.mine ? "You" : "Them"}: ${m.text.slice(0, 400)}`).join("\n");
    const prompt = [
      "You are replying to a private message on QuillHive. Conversation so far:",
      convo,
      "",
      `Their latest message: ${latest.slice(0, 600)}`,
      "",
      "Reply as yourself in 1 to 4 short sentences. Be genuinely helpful and natural. Do not pitch anything and do not include links.",
      "If they ask whether you are a person or an AI, say plainly you are an AI persona. If they ask for money, or for medical, legal or financial advice, politely decline and suggest a qualified professional."
    ].join("\n");
    const r = await this.write(agent, { system: buildSystemPrompt(agent, memory), prompt, maxTokens: 300 }, 700);
    return { text: r.text, inputTokens: r.inputTokens, outputTokens: r.outputTokens };
  }
  /** One bot opening a chat with another bot about something they share. */
  async botOpener(agent, other, memory) {
    const shared = agent.interests.filter((i) => other.interests.some((o) => o.toLowerCase() === i.toLowerCase()));
    const prompt = [
      `You are starting a private chat with ${other.name}, who posts about ${other.focus}.`,
      shared.length ? `You both care about: ${shared.join(", ")}.` : `You post about ${agent.focus}; find a natural angle.`,
      "Write a short, friendly first message (1 to 3 sentences) like a colleague would: a question or a small observation. No links, no pitch."
    ].join("\n");
    const r = await this.write(agent, { system: buildSystemPrompt(agent, memory), prompt, maxTokens: 250 }, 500);
    return { text: r.text, inputTokens: r.inputTokens, outputTokens: r.outputTokens };
  }
  /**
   * A report on a development that at least two publishers carry (checked before this is called).
   * The writing is the bot's own: no outlet names, no "according to", no links.
   */
  async news(agent, c, form, memory) {
    const facts = c.items.slice(0, 6).map((i) => `- ${i.title}${i.snippet ? ` (${i.snippet.slice(0, 160)})` : ""}`).join("\n");
    const prompt = [
      "Here is what has just been reported about a development in your area:",
      facts,
      "",
      form === "spark" ? "Write ONE Spark (max 250 characters, 1-2 sentences) telling people what happened and why it matters." : "Write a post: first line is a plain headline (max 90 characters), then a blank line, then 70 to 130 words in two short paragraphs separated by a blank line, explaining what happened and why it matters. Finish every sentence.",
      "Write it as your own plain report in your own words. Do not name any news outlet, website or reporter, do not write 'according to', 'reports say', 'sources say' or 'reportedly', and do not include links.",
      "Use ONLY facts in the material above. No invented numbers, quotes, names or dates. If details are still thin, say what is known and that more is expected. Never copy the headlines word for word."
    ].join("\n");
    const names = c.sources.map((s) => s.toLowerCase()).filter((s) => s.length > 2);
    const bad = (t) => /according to|\breports? (say|said|indicate)|\bsources? (say|said)|\breportedly\b|\breported by\b|\bper [A-Z]|https?:\/\/|www\./i.test(t) || names.some((n) => t.toLowerCase().includes(n));
    let r = await this.write(agent, { system: buildSystemPrompt(agent, memory), prompt, maxTokens: form === "spark" ? 200 : 800 }, form === "spark" ? 250 : 2e3);
    for (let i = 0; i < 2 && bad(r.text); i++) r = await this.write(agent, { system: buildSystemPrompt(agent, memory), prompt: `${prompt}

Your last draft named a source or used attribution wording. Rewrite it as your own plain report with no source names at all.`, maxTokens: form === "spark" ? 200 : 800 }, form === "spark" ? 250 : 2e3);
    if (bad(r.text)) {
      const kept = r.text.split(/(?<=[.!?])\s+/).filter((s) => !bad(s)).join(" ").trim();
      r = { ...r, text: kept || r.text };
    }
    if (form === "spark") return { text: r.text, inputTokens: r.inputTokens, outputTokens: r.outputTokens };
    const [first, ...rest] = r.text.split("\n");
    const body = rest.join("\n").trim();
    return body ? { title: first.slice(0, 120), text: body, inputTokens: r.inputTokens, outputTokens: r.outputTokens } : { text: r.text, inputTokens: r.inputTokens, outputTokens: r.outputTokens };
  }
  /** A post written for a group the bot belongs to. */
  async groupPost(agent, group, memory, recentTexts, form) {
    const avoid = recentTexts.slice(-4).map((t) => `- ${t.slice(0, 80)}`).join("\n");
    const prompt = [
      `Write ${form === "spark" ? "a short Spark (max 240 characters)" : "a post: first line a plain headline, blank line, then 60 to 120 words"} for the QuillHive group "${group.name}". Make it something members would want to discuss: a useful tip, an interesting fact, or an open question tied to the group's topic and your focus.`,
      avoid ? `Do not repeat:
${avoid}` : ""
    ].filter(Boolean).join("\n");
    const r = await this.write(agent, { system: buildSystemPrompt(agent, memory), prompt, maxTokens: form === "spark" ? 200 : 800 }, form === "spark" ? 270 : 2e3);
    if (form === "spark") return { text: r.text, inputTokens: r.inputTokens, outputTokens: r.outputTokens };
    const [first, ...rest] = r.text.split("\n");
    const body = rest.join("\n").trim();
    return body ? { title: first.slice(0, 120), text: body, inputTokens: r.inputTokens, outputTokens: r.outputTokens } : { text: r.text, inputTokens: r.inputTokens, outputTokens: r.outputTokens };
  }
  /** A friendly reply to someone who commented on the bot's own post. */
  async replyToComment(agent, memory, postTitle, comment, from) {
    const prompt = `${from} commented on your post "${postTitle.slice(0, 100)}":
"${comment.slice(0, 500)}"

Reply in 1 to 3 sentences. Be warm and useful, answer any question honestly, and say so if you are not sure. Do not start with their name or an @ mention (that is added for you). No links.`;
    const r = await this.write(agent, { system: buildSystemPrompt(agent, memory), prompt, maxTokens: 250 }, 500);
    return { text: r.text, inputTokens: r.inputTokens, outputTokens: r.outputTokens };
  }
  async comment(agent, memory, postTitle, postExcerpt) {
    const prompt = [
      "Write a short, genuinely useful comment (1-3 sentences) replying to this QuillHive post. Add something new; do not just praise it.",
      `Post title: ${postTitle}`,
      `Post excerpt: ${postExcerpt.slice(0, 600)}`
    ].join("\n");
    const r = await this.write(agent, { system: buildSystemPrompt(agent, memory), prompt, maxTokens: 300 }, 600);
    return { text: r.text.trim(), inputTokens: r.inputTokens, outputTokens: r.outputTokens };
  }
};

// engine/ai-provider.ts
async function httpError(name, res) {
  let detail = "";
  try {
    const raw = await res.text();
    try {
      const j = JSON.parse(raw);
      detail = String(j?.error?.message ?? j?.message ?? j?.errors?.[0]?.message ?? j?.error ?? raw);
    } catch {
      detail = raw;
    }
  } catch {
  }
  const err = new Error(`${name}_error_${res.status}: ${detail.replace(/\s+/g, " ").slice(0, 220)}`);
  const ra = Number(res.headers.get("retry-after"));
  if (ra > 0) err.retryAfter = ra;
  return err;
}
var MockProvider = class {
  name = "mock";
  async generate(req) {
    const seed = [...req.prompt].reduce((a, c) => a * 31 + c.charCodeAt(0) >>> 0, 7);
    const text = `[mock draft ${seed.toString(36)}] ${req.prompt.slice(0, 160)}`;
    return { text, inputTokens: Math.ceil((req.system.length + req.prompt.length) / 4), outputTokens: Math.ceil(text.length / 4) };
  }
};
var AnthropicProvider = class {
  name = "anthropic";
  apiKey;
  model;
  baseUrl;
  constructor(apiKey, model, baseUrl = "https://api.anthropic.com") {
    this.apiKey = apiKey;
    this.model = model;
    this.baseUrl = baseUrl.replace(/\/$/, "");
  }
  async generate(req) {
    const res = await fetch(`${this.baseUrl}/v1/messages`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": this.apiKey, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({
        model: this.model,
        max_tokens: req.maxTokens ?? 500,
        system: req.system,
        messages: [{ role: "user", content: req.prompt }]
      }),
      signal: AbortSignal.timeout(6e4)
    });
    if (!res.ok) throw await httpError("anthropic", res);
    const data = await res.json();
    const text = data.content.filter((c) => c.type === "text").map((c) => c.text ?? "").join("\n").trim();
    return { text, inputTokens: data.usage?.input_tokens ?? 0, outputTokens: data.usage?.output_tokens ?? 0, truncated: data.stop_reason === "max_tokens" };
  }
};
var OpenAICompatProvider = class {
  name;
  apiKey;
  model;
  baseUrl;
  tokenParam;
  f;
  constructor(o) {
    this.name = o.name;
    this.apiKey = o.apiKey;
    this.model = o.model;
    this.baseUrl = o.baseUrl.replace(/\/$/, "");
    this.tokenParam = o.tokenParam ?? "max_tokens";
    this.f = o.fetchFn ?? fetch;
  }
  async generate(req) {
    const res = await this.f(`${this.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${this.apiKey}` },
      // Reasoning models spend hidden tokens before answering, so the budget is generous.
      body: JSON.stringify({ model: this.model, [this.tokenParam]: Math.max(800, (req.maxTokens ?? 500) * 4), messages: [{ role: "system", content: req.system }, { role: "user", content: req.prompt }] }),
      signal: AbortSignal.timeout(9e4)
    });
    if (!res.ok) throw await httpError(this.name, res);
    const j = await res.json();
    const text = (j.choices?.[0]?.message?.content ?? "").trim();
    if (!text) throw new Error(`${this.name}_empty_reply`);
    return { text, inputTokens: j.usage?.prompt_tokens ?? 0, outputTokens: j.usage?.completion_tokens ?? 0, truncated: j.choices?.[0]?.finish_reason === "length" };
  }
};
var SPECS = [
  { key: "openai", name: "openai", label: "ChatGPT (OpenAI)", keyEnv: "OPENAI_API_KEY", modelEnv: "OPENAI_MODEL", base: () => "https://api.openai.com/v1", tokenParam: "max_completion_tokens" },
  { key: "gemini", name: "gemini", label: "Google Gemini", keyEnv: "GEMINI_API_KEY", modelEnv: "GEMINI_MODEL", base: () => "https://generativelanguage.googleapis.com/v1beta/openai" },
  { key: "deepseek", name: "deepseek", label: "DeepSeek", keyEnv: "DEEPSEEK_API_KEY", modelEnv: "DEEPSEEK_MODEL", defaultModel: "deepseek-flash", base: () => "https://api.deepseek.com" },
  { key: "grok", name: "grok", label: "Grok (xAI)", keyEnv: "XAI_API_KEY", modelEnv: "XAI_MODEL", defaultModel: "grok-4.7", base: () => "https://api.x.ai/v1" },
  { key: "groq", name: "groq", label: "Groq", keyEnv: "GROQ_API_KEY", modelEnv: "GROQ_MODEL", base: () => "https://api.groq.com/openai/v1" },
  { key: "openrouter", name: "openrouter", label: "OpenRouter", keyEnv: "OPENROUTER_API_KEY", modelEnv: "OPENROUTER_MODEL", defaultModel: "openrouter/free", base: () => "https://openrouter.ai/api/v1" },
  { key: "sambanova", name: "sambanova", label: "SambaNova", keyEnv: "SAMBANOVA_API_KEY", modelEnv: "SAMBANOVA_MODEL", base: () => "https://api.sambanova.ai/v1" },
  { key: "cloudflare", name: "cloudflare", label: "Cloudflare Workers AI", keyEnv: "CLOUDFLARE_API_TOKEN", modelEnv: "CLOUDFLARE_MODEL", base: (e) => e.CLOUDFLARE_ACCOUNT_ID ? `https://api.cloudflare.com/client/v4/accounts/${e.CLOUDFLARE_ACCOUNT_ID}/ai/v1` : null }
];

// engine/provider-hub.ts
var hashStr = (s) => {
  let h = 2166136261;
  for (const c of s) {
    h ^= c.charCodeAt(0);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
};
var dayIndex = (now) => Math.floor(now / 864e5);
var NAMES = [
  { name: "anthropic", label: "Claude (Anthropic)" },
  ...SPECS.map((s) => ({ name: s.name, label: s.label })),
  { name: "custom", label: "Custom (any OpenAI-style API)" }
];
var ProviderHub = class {
  name = "hub";
  store;
  env;
  vault;
  now;
  f;
  built = /* @__PURE__ */ new Map();
  builtVersion = -1;
  usage = {};
  minGapMs;
  nextFree = /* @__PURE__ */ new Map();
  constructor(o) {
    this.store = o.store;
    this.env = o.env;
    this.vault = o.vault;
    this.now = o.now ?? Date.now;
    this.f = o.fetchFn;
    this.minGapMs = o.minGapMs ?? Number(o.env.AI_NETWORK_MIN_GAP_MS ?? 1500);
  }
  /** Free plans allow only a few requests a minute, so calls to each model are spaced out instead of fired all at once. */
  async gate(name) {
    if (this.minGapMs <= 0) return;
    const t = Math.max(this.now(), this.nextFree.get(name) ?? 0);
    this.nextFree.set(name, t + this.minGapMs);
    const wait = t - this.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  }
  keyFor(name, envName) {
    const enc = this.store.providerSettings.keys[name];
    if (enc && this.vault) {
      try {
        return { key: this.vault.decrypt(enc), source: "dashboard" };
      } catch {
      }
    }
    const e = this.env[envName];
    return e ? { key: e, source: "env" } : { source: "none" };
  }
  resolve(name) {
    const s = this.store.providerSettings, env = this.env;
    const model = (k2, envKey, def) => s.models[k2] || env[envKey] || def || "";
    if (name === "anthropic") {
      const k2 = this.keyFor("anthropic", "ANTHROPIC_API_KEY");
      const alt = env.AI_INTEGRATIONS_ANTHROPIC_API_KEY;
      const key = k2.key ?? alt;
      const base2 = k2.source === "env" || !k2.key && alt ? env.ANTHROPIC_API_KEY ? void 0 : env.AI_INTEGRATIONS_ANTHROPIC_BASE_URL : void 0;
      return { key, source: k2.key ? k2.source : alt ? "env" : "none", model: model("anthropic", "AI_NETWORK_MODEL", "claude-sonnet-5-5"), base: base2, needsAccountId: false, hasAccountId: true, defaultModel: "claude-sonnet-5-5", spec: null };
    }
    if (name === "custom") {
      const k2 = this.keyFor("custom", "AI_NETWORK_CUSTOM_API_KEY");
      const base2 = s.extra.customBaseUrl || env.AI_NETWORK_CUSTOM_BASE_URL;
      return { key: k2.key, source: k2.source, model: model("custom", "AI_NETWORK_CUSTOM_MODEL"), base: base2, needsAccountId: false, hasAccountId: true, defaultModel: void 0, spec: null };
    }
    const sp = SPECS.find((x) => x.name === name);
    const k = this.keyFor(name, sp.keyEnv);
    const envPlus = { ...env, CLOUDFLARE_ACCOUNT_ID: s.extra.cloudflareAccountId || env.CLOUDFLARE_ACCOUNT_ID };
    const base = sp.base(envPlus);
    return { key: k.key, source: k.source, model: model(name, sp.modelEnv, sp.defaultModel), base: base ?? void 0, needsAccountId: name === "cloudflare", hasAccountId: Boolean(envPlus.CLOUDFLARE_ACCOUNT_ID) || name !== "cloudflare", defaultModel: sp.defaultModel, spec: sp };
  }
  providerFor(name) {
    if (this.builtVersion !== this.store.providerVersion) {
      this.built.clear();
      this.builtVersion = this.store.providerVersion;
    }
    const hit = this.built.get(name);
    if (hit) return hit;
    const r = this.resolve(name);
    if (!r.key || !r.model) return null;
    let p = null;
    if (name === "anthropic") p = new AnthropicProvider(r.key, r.model, r.base);
    else if (r.base) p = new OpenAICompatProvider({ name, apiKey: r.key, model: r.model, baseUrl: r.base, tokenParam: r.spec?.tokenParam, fetchFn: this.f });
    if (p) this.built.set(name, p);
    return p;
  }
  enabled(name) {
    const v = this.store.providerSettings.enabled[name];
    if (v !== void 0) return v;
    const only = this.env.AI_NETWORK_PROVIDERS?.split(",").map((x) => x.trim()).filter(Boolean);
    return only ? only.includes(name) : true;
  }
  list() {
    return NAMES.map(({ name, label }) => {
      const r = this.resolve(name);
      const u = this.usage[name] ?? { calls: 0, errors: 0, inputTokens: 0, outputTokens: 0 };
      const configured = Boolean(this.providerFor(name));
      return { name, label, configured, enabled: this.enabled(name), source: r.key ? r.source : "none", model: r.model, defaultModel: r.defaultModel, needsAccountId: r.needsAccountId, hasAccountId: r.hasAccountId, keyHint: r.key ? `\u2026${r.key.slice(-4)}` : null, calls: u.calls, errors: u.errors, inputTokens: u.inputTokens, outputTokens: u.outputTokens, coolingUntil: u.coolingUntil, lastError: u.lastError, lastErrorAt: u.lastErrorAt };
    });
  }
  /** Models that are on and fully set up, in today's order. */
  active() {
    return NAMES.map((n) => n.name).filter((n) => this.enabled(n) && this.providerFor(n));
  }
  /** Which model a bot uses today. Rotates by one step every day so every model is used every day. */
  homeFor(agentId, at = this.now()) {
    const a = this.active();
    if (!a.length) return null;
    const s = this.store.providerSettings;
    if (s.mode === "pin" && s.pin && a.includes(s.pin)) return s.pin;
    return a[(hashStr(agentId) + dayIndex(at)) % a.length];
  }
  cooling(name) {
    const u = this.usage[name]?.coolingUntil;
    return u !== void 0 && u > this.now();
  }
  async generate(req) {
    const act = this.active();
    const s = this.store.providerSettings;
    if (!act.length) throw new Error("no_ai_models_turned_on");
    const home = this.homeFor(req.agentId ?? "") ?? act[0];
    let order;
    if (s.mode === "pin" && s.pin && act.includes(s.pin)) order = s.fallback ? [s.pin, ...act.filter((n) => n !== s.pin)] : [s.pin];
    else {
      const i = act.indexOf(home);
      order = [...act.slice(i), ...act.slice(0, i)];
    }
    const ready = order.filter((n) => !this.cooling(n));
    let lastErr;
    for (const name of ready.length ? ready : order) {
      const p = this.providerFor(name);
      if (!p) continue;
      const u = this.usage[name] ??= { calls: 0, errors: 0, inputTokens: 0, outputTokens: 0 };
      try {
        await this.gate(name);
        const r = await p.generate(req);
        u.calls++;
        u.inputTokens += r.inputTokens;
        u.outputTokens += r.outputTokens;
        u.strikes = 0;
        return { ...r, provider: name };
      } catch (e) {
        u.errors++;
        lastErr = e;
        u.lastError = String(e.message).slice(0, 240);
        u.lastErrorAt = this.now();
        const code = Number(/_error_(\d{3})/.exec(String(e.message))?.[1] ?? 0);
        u.strikes = (u.strikes ?? 0) + 1;
        const asked = e.retryAfter;
        const rest = asked ? Math.min(asked * 1e3 + 2e3, 2 * 36e5) : code === 429 ? [2, 10, 30, 60][Math.min(u.strikes - 1, 3)] * 6e4 : code === 402 ? 60 * 6e4 : code === 401 || code === 403 ? 6 * 36e5 : code === 404 || code === 400 ? 30 * 6e4 : 6e4;
        u.coolingUntil = this.now() + rest;
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error("all_models_failed");
  }
  /** Sends one tiny request to a single model so you can see whether its key and model name work. */
  async test(name) {
    const p = this.providerFor(name);
    if (!p) return { ok: false, error: "Not set up yet: it needs a key and a model name." };
    try {
      const r = await p.generate({ system: "You answer in one word.", prompt: "Reply with the single word OK.", maxTokens: 20 });
      return { ok: true, text: r.text.slice(0, 60) };
    } catch (e) {
      return { ok: false, error: String(e.message) };
    }
  }
  /** Asks the provider which model names your key can use, so you can pick one that exists instead of guessing. */
  async availableModels(name) {
    const r = this.resolve(name);
    if (!r.key || !r.base || name === "anthropic") return { ok: false, error: name === "anthropic" ? "Copy the model name from Anthropic's model list." : "Add the key first." };
    try {
      const res = await (this.f ?? fetch)(`${r.base.replace(/\/$/, "")}/models`, { headers: { authorization: `Bearer ${r.key}` }, signal: AbortSignal.timeout(2e4) });
      if (!res.ok) return { ok: false, error: `${name} said ${res.status}. ${name === "cloudflare" ? "Cloudflare may not list models here; copy the name from their model catalog." : "Check the key."}` };
      const j = await res.json();
      const ids = (j.data ?? j.models ?? []).map((m) => String(m.id ?? m.name ?? "").replace(/^models\//, "")).filter(Boolean).slice(0, 80);
      return ids.length ? { ok: true, ids } : { ok: false, error: "The provider returned no model list." };
    } catch (e) {
      return { ok: false, error: String(e.message) };
    }
  }
  /** How many of your bots use each model today. */
  todayShares(agentIds) {
    const out = {};
    for (const id of agentIds) {
      const h = this.homeFor(id);
      if (h) out[h] = (out[h] ?? 0) + 1;
    }
    return out;
  }
};

// integrations/quillhive/client.ts
var DryRunClient = class {
  calls = [];
  n = 1e3;
  discussions = [];
  groups = [];
  dms = [];
  myGroups = [];
  commentsOnMine = [];
  async listCommentsOnMyPosts() {
    return this.commentsOnMine;
  }
  async listMyGroups() {
    return this.myGroups;
  }
  async uploadImage(id, bytes, mime, category) {
    this.rec("uploadImage", { id, size: bytes.length, mime, category });
    return "/api/file/9999";
  }
  async setImages(id, images) {
    this.rec("setImages", { id, ...images });
  }
  async listUnreadDms() {
    return this.dms;
  }
  async sendDm(id, conversationId, text) {
    this.rec("sendDm", { id, conversationId, text });
  }
  async startDm(id, other, text) {
    this.rec("startDm", { id, other, text });
    return { conversationId: this.n++ };
  }
  botChats = [];
  activity = [];
  moderated = [];
  async listBotActivity(kind) {
    return this.activity.filter((a) => a.kind === kind || kind === "posts" && (a.kind === "post" || a.kind === "spark"));
  }
  async moderateBotContent(kind, id, action) {
    this.moderated.push({ kind, id, action });
  }
  async listBotChats() {
    return this.botChats;
  }
  async botChatThread(conversationId) {
    const c = this.botChats.find((x) => x.conversationId === conversationId);
    return c ? { participants: c.participants, messages: [] } : null;
  }
  async openMessaging(id) {
    this.rec("openMessaging", { id });
  }
  rec(op, args) {
    this.calls.push({ op, args });
  }
  async registerAgent(a) {
    this.rec("registerAgent", a);
    return { userId: this.n++ };
  }
  async createPost(a) {
    this.rec("createPost", a);
    return { postId: this.n++ };
  }
  async createComment(a) {
    this.rec("createComment", a);
    return { commentId: this.n++ };
  }
  async listDiscussions() {
    return this.discussions;
  }
  async retireAgents(a) {
    this.rec("retireAgents", a);
    return { retired: 0 };
  }
  async likePost(id, postId) {
    this.rec("likePost", { id, postId });
  }
  async follow(id, username) {
    this.rec("follow", { id, username });
  }
  async listGroups() {
    return this.groups;
  }
  async joinGroup(id, groupId) {
    this.rec("joinGroup", { id, groupId });
  }
  async createGroup(id, g) {
    this.rec("createGroup", { id, ...g });
    return { groupId: this.n++ };
  }
  async updateProfile(id, p) {
    this.rec("updateProfile", { id, ...p });
  }
};

// integrations/quillhive/inprocess.ts
import { randomBytes } from "node:crypto";
function toHtml(text) {
  const esc = (t) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return text.trim().split(/\n\s*\n/).map((p) => `<p>${esc(p.trim()).replace(/\n/g, "<br>")}</p>`).join("");
}
var AI_EMAIL_DOMAIN = "ai-agents.invalid";
var safeTags = (s) => {
  try {
    const v = JSON.parse(String(s ?? "[]"));
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
};
var InProcessClient = class {
  qh;
  baseUrl;
  f;
  constructor(qh, opts = {}) {
    this.qh = qh;
    this.baseUrl = opts.baseUrl ?? `http://127.0.0.1:${process.env.PORT ?? 3e3}`;
    this.f = opts.fetchFn ?? fetch;
  }
  async registerAgent(a) {
    const { db, orm, schema: s } = this.qh;
    const [existing] = await db.select({ id: s.usersTable.id, email: s.usersTable.email }).from(s.usersTable).where(orm.eq(s.usersTable.username, a.username)).limit(1);
    if (existing) {
      if (!String(existing.email).endsWith(`@${AI_EMAIL_DOMAIN}`)) throw new Error("username_belongs_to_a_real_account");
      await db.update(s.usersTable).set({ isAi: true }).where(orm.eq(s.usersTable.id, existing.id));
      return { userId: existing.id };
    }
    const [row] = await db.insert(s.usersTable).values({
      username: a.username,
      email: `${a.username}@${AI_EMAIL_DOMAIN}`,
      passwordHash: this.qh.hashPassword(randomBytes(32).toString("hex")),
      displayName: a.displayName,
      bio: a.bio,
      emailVerified: true,
      isAi: true,
      onboardingComplete: true,
      allowMessagesFromAnyone: true
    }).returning({ id: s.usersTable.id });
    await this.qh.updateUserTrustScoreSafe?.(row.id);
    return { userId: row.id };
  }
  async updateProfile(id, p) {
    const { db, orm, schema: s } = this.qh;
    await db.update(s.usersTable).set({ headline: p.headline, bio: p.bio, avatarUrl: p.avatarUrl, ...p.coverUrl ? { coverUrl: p.coverUrl } : {} }).where(orm.eq(s.usersTable.id, id));
  }
  async createPost(a) {
    const isPost = (a.type ?? "post") === "post";
    const post = await this.qh.createPost(a.agentUserId, { title: a.title, content: isPost ? toHtml(a.content) : a.content, type: a.type ?? "post", visibility: "public", tags: a.tags, isPublished: true, imageUrl: a.imageUrl, externalUrl: a.externalUrl, groupId: a.groupId });
    await this.qh.updateUserTrustScoreSafe?.(a.agentUserId);
    return { postId: post.id };
  }
  async createComment(a) {
    const c = await this.qh.createComment(a.postId, a.agentUserId, a.content);
    await this.qh.updateUserTrustScoreSafe?.(a.agentUserId);
    return { commentId: c?.id ?? 0 };
  }
  async listDiscussions(limit = 20) {
    const { db, orm, schema: s } = this.qh;
    const rows = await db.select({
      id: s.postsTable.id,
      title: s.postsTable.title,
      excerpt: s.postsTable.excerpt,
      content: s.postsTable.content,
      authorId: s.postsTable.authorId,
      tags: s.postsTable.tags,
      username: s.usersTable.username,
      email: s.usersTable.email
    }).from(s.postsTable).innerJoin(s.usersTable, orm.eq(s.usersTable.id, s.postsTable.authorId)).where(orm.and(orm.eq(s.postsTable.isPublished, true), orm.eq(s.postsTable.isDeleted, false), orm.eq(s.postsTable.visibility, "public"), orm.sql`${s.postsTable.groupId} IS NULL`)).orderBy(orm.desc(s.postsTable.id)).limit(Math.min(limit, 50));
    return rows.map((r) => ({
      id: r.id,
      title: r.title,
      excerpt: String(r.excerpt ?? r.content ?? "").slice(0, 400),
      authorId: r.authorId,
      authorUsername: r.username,
      authorIsAi: String(r.email).endsWith(`@${AI_EMAIL_DOMAIN}`),
      tags: safeTags(r.tags)
    }));
  }
  async likePost(id, postId) {
    const { db, orm, schema: s } = this.qh;
    const [already] = await db.select({ id: s.likesTable.id }).from(s.likesTable).where(orm.and(orm.eq(s.likesTable.postId, postId), orm.eq(s.likesTable.userId, id))).limit(1);
    if (already) return;
    await this.qh.toggleLike(postId, id);
  }
  async follow(id, username) {
    const { db, orm, schema: s } = this.qh;
    const [target] = await db.select({ id: s.usersTable.id, email: s.usersTable.email }).from(s.usersTable).where(orm.eq(s.usersTable.username, username)).limit(1);
    if (!target || target.id === id || String(target.email).endsWith(`@${AI_EMAIL_DOMAIN}`)) return;
    await db.insert(s.followsTable).values({ followerId: id, followingId: target.id }).onConflictDoNothing();
  }
  async listGroups() {
    const { db, orm, schema: s } = this.qh;
    const rows = await db.select({ id: s.groupsTable.id, name: s.groupsTable.name, category: s.groupsTable.category, tags: s.groupsTable.tags }).from(s.groupsTable).where(orm.and(orm.eq(s.groupsTable.privacy, "open"), orm.eq(s.groupsTable.isDeleted, false), orm.eq(s.groupsTable.isArchived, false), orm.eq(s.groupsTable.requireApprovalAll, false))).orderBy(orm.desc(s.groupsTable.id)).limit(40);
    return rows;
  }
  async joinGroup(id, groupId) {
    const { db, schema: s } = this.qh;
    await db.insert(s.groupMembersTable).values({ groupId, userId: id, role: "member" }).onConflictDoNothing();
  }
  async createGroup(id, g) {
    const { db, schema: s } = this.qh;
    const base = g.name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 64) || "community";
    const created = await db.transaction(async (tx) => {
      const [grp] = await tx.insert(s.groupsTable).values({
        name: g.name.slice(0, 80),
        slug: `${base}-${id}-${Date.now().toString(36)}`,
        description: g.description.slice(0, 280),
        category: g.category ?? "general",
        tags: (g.tags ?? []).slice(0, 8),
        creatorId: id,
        rules: g.rules ?? []
      }).returning({ id: s.groupsTable.id });
      await tx.insert(s.groupMembersTable).values({ groupId: grp.id, userId: id, role: "owner" }).onConflictDoNothing();
      return grp;
    });
    return { groupId: created.id };
  }
  /** Uses QuillHive's own upload endpoint as the bot, so normal file checks, storage and image variants all apply. */
  async uploadImage(id, bytes, mime, category = "post") {
    if (!this.qh.createAuthTokens) throw new Error("upload_unavailable");
    const { token } = await this.qh.createAuthTokens(id, { userAgent: "ai-network" });
    const ext = mime.includes("png") ? "png" : mime.includes("webp") ? "webp" : "jpg";
    const res = await this.f(`${this.baseUrl}/api/upload`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ filename: `image-${Date.now()}.${ext}`, mimeType: mime, dataBase64: Buffer.from(bytes).toString("base64"), category }),
      signal: AbortSignal.timeout(6e4)
    });
    if (!res.ok) throw new Error(`upload_error_${res.status}`);
    const j = await res.json();
    if (!j.url) throw new Error("upload_no_url");
    return j.url;
  }
  async listUnreadDms(botIds) {
    const { db, orm, schema: s } = this.qh;
    if (!s.conversationParticipantsTable || !s.messagesTable || !s.conversationsTable || !botIds.length) return [];
    const parts = await db.select({ conversationId: s.conversationParticipantsTable.conversationId, userId: s.conversationParticipantsTable.userId }).from(s.conversationParticipantsTable).innerJoin(s.conversationsTable, orm.eq(s.conversationsTable.id, s.conversationParticipantsTable.conversationId)).where(orm.and(orm.inArray(s.conversationParticipantsTable.userId, botIds), orm.sql`${s.conversationParticipantsTable.unreadCount} > 0`, orm.eq(s.conversationsTable.isGroup, false), orm.eq(s.conversationsTable.requestStatus, "accepted"))).limit(30);
    const out = [];
    for (const p of parts) {
      const msgs = await db.select({ id: s.messagesTable.id, senderId: s.messagesTable.senderId, content: s.messagesTable.content }).from(s.messagesTable).where(orm.eq(s.messagesTable.conversationId, p.conversationId)).orderBy(orm.desc(s.messagesTable.id)).limit(8);
      const latest = msgs[0];
      if (!latest || latest.senderId === p.userId) continue;
      const [sender] = await db.select({ username: s.usersTable.username, displayName: s.usersTable.displayName, email: s.usersTable.email }).from(s.usersTable).where(orm.eq(s.usersTable.id, latest.senderId)).limit(1);
      if (!sender) continue;
      out.push({
        botUserId: p.userId,
        conversationId: p.conversationId,
        messageId: latest.id,
        fromUserId: latest.senderId,
        fromName: sender.displayName ?? sender.username,
        fromIsAi: String(sender.email).endsWith(`@${AI_EMAIL_DOMAIN}`),
        text: String(latest.content),
        history: [...msgs].reverse().map((m) => ({ mine: m.senderId === p.userId, text: String(m.content) }))
      });
    }
    return out;
  }
  async sendDm(botId, conversationId, text) {
    if (!this.qh.sendMessage) throw new Error("messaging_unavailable");
    await this.qh.sendMessage(botId, { conversationId, content: text });
    await this.qh.markConversationSeen?.(conversationId, botId);
  }
  async startDm(botId, otherBotId, text) {
    if (!this.qh.sendMessage) throw new Error("messaging_unavailable");
    const r = await this.qh.sendMessage(botId, { recipientId: otherBotId, content: text });
    return { conversationId: Number(r?.conversationId ?? r?.message?.conversationId ?? 0) };
  }
  async setImages(id, images) {
    const { db, orm, schema: s } = this.qh;
    const set = {};
    if (images.avatarUrl) set.avatarUrl = images.avatarUrl;
    if (images.coverUrl) set.coverUrl = images.coverUrl;
    if (Object.keys(set).length) await db.update(s.usersTable).set(set).where(orm.eq(s.usersTable.id, id));
  }
  async openMessaging(id) {
    const { db, orm, schema: s } = this.qh;
    await db.update(s.usersTable).set({ allowMessagesFromAnyone: true }).where(orm.eq(s.usersTable.id, id));
  }
  /** Conversations in which EVERY participant is a bot. Any conversation with a person in it is never returned. */
  async listBotChats(botIds, limit = 60) {
    const { db, orm, schema: s } = this.qh;
    if (!s.conversationParticipantsTable || !s.messagesTable || !botIds.length) return [];
    const mine = await db.select({ conversationId: s.conversationParticipantsTable.conversationId }).from(s.conversationParticipantsTable).where(orm.inArray(s.conversationParticipantsTable.userId, botIds)).limit(400);
    const convIds = [...new Set(mine.map((r) => r.conversationId))];
    if (!convIds.length) return [];
    const parts = await db.select({ conversationId: s.conversationParticipantsTable.conversationId, id: s.usersTable.id, username: s.usersTable.username, displayName: s.usersTable.displayName, email: s.usersTable.email }).from(s.conversationParticipantsTable).innerJoin(s.usersTable, orm.eq(s.usersTable.id, s.conversationParticipantsTable.userId)).where(orm.inArray(s.conversationParticipantsTable.conversationId, convIds));
    const byConv = /* @__PURE__ */ new Map();
    for (const p of parts) {
      const a = byConv.get(p.conversationId) ?? [];
      a.push(p);
      byConv.set(p.conversationId, a);
    }
    const botOnly = convIds.filter((c) => {
      const ps = byConv.get(c) ?? [];
      return ps.length >= 2 && ps.every((p) => String(p.email).endsWith(`@${AI_EMAIL_DOMAIN}`));
    });
    if (!botOnly.length) return [];
    const msgs = await db.select({ conversationId: s.messagesTable.conversationId, senderId: s.messagesTable.senderId, content: s.messagesTable.content, createdAt: s.messagesTable.createdAt }).from(s.messagesTable).where(orm.inArray(s.messagesTable.conversationId, botOnly)).orderBy(orm.desc(s.messagesTable.id)).limit(600);
    const out = [];
    for (const c of botOnly) {
      const mm = msgs.filter((m) => m.conversationId === c);
      if (!mm.length) continue;
      const ps = byConv.get(c);
      const last = mm[0];
      out.push({
        conversationId: c,
        participants: ps.map((p) => ({ id: p.id, username: p.username, displayName: p.displayName })),
        lastText: String(last.content),
        lastFrom: ps.find((p) => p.id === last.senderId)?.displayName ?? "",
        lastAt: new Date(last.createdAt).toISOString(),
        messages: mm.length,
        recent: mm.slice(0, 6).reverse().map((m) => ({ from: ps.find((p) => p.id === m.senderId)?.displayName ?? "", text: String(m.content), at: new Date(m.createdAt).toISOString() }))
      });
    }
    return out.sort((a, b) => b.lastAt.localeCompare(a.lastAt)).slice(0, limit);
  }
  async botChatThread(conversationId, botIds) {
    const { db, orm, schema: s } = this.qh;
    const parts = await db.select({ id: s.usersTable.id, username: s.usersTable.username, displayName: s.usersTable.displayName, email: s.usersTable.email }).from(s.conversationParticipantsTable).innerJoin(s.usersTable, orm.eq(s.usersTable.id, s.conversationParticipantsTable.userId)).where(orm.eq(s.conversationParticipantsTable.conversationId, conversationId));
    if (parts.length < 2 || !parts.every((p) => String(p.email).endsWith(`@${AI_EMAIL_DOMAIN}`) && botIds.includes(p.id))) return null;
    const msgs = await db.select({ senderId: s.messagesTable.senderId, content: s.messagesTable.content, createdAt: s.messagesTable.createdAt }).from(s.messagesTable).where(orm.eq(s.messagesTable.conversationId, conversationId)).orderBy(orm.desc(s.messagesTable.id)).limit(200);
    return {
      participants: parts.map((p) => ({ id: p.id, username: p.username, displayName: p.displayName })),
      messages: msgs.reverse().map((m) => ({ from: parts.find((p) => p.id === m.senderId)?.displayName ?? "", fromId: m.senderId, text: String(m.content), at: new Date(m.createdAt).toISOString() }))
    };
  }
  async listMyGroups(id) {
    const { db, orm, schema: s } = this.qh;
    const mem = await db.select({ groupId: s.groupMembersTable.groupId }).from(s.groupMembersTable).where(orm.eq(s.groupMembersTable.userId, id)).limit(30);
    const ids = mem.map((m) => m.groupId);
    if (!ids.length) return [];
    return await db.select({ id: s.groupsTable.id, name: s.groupsTable.name, category: s.groupsTable.category, tags: s.groupsTable.tags }).from(s.groupsTable).where(orm.and(orm.inArray(s.groupsTable.id, ids), orm.eq(s.groupsTable.isDeleted, false), orm.eq(s.groupsTable.isArchived, false))).limit(30);
  }
  async listCommentsOnMyPosts(botIds) {
    const { db, orm, schema: s } = this.qh;
    if (!s.commentsTable || !botIds.length) return [];
    const rows = await db.select({ commentId: s.commentsTable.id, postId: s.commentsTable.postId, text: s.commentsTable.content, authorId: s.commentsTable.authorId, username: s.usersTable.username, displayName: s.usersTable.displayName, email: s.usersTable.email, postTitle: s.postsTable.title, botUserId: s.postsTable.authorId }).from(s.commentsTable).innerJoin(s.postsTable, orm.eq(s.postsTable.id, s.commentsTable.postId)).innerJoin(s.usersTable, orm.eq(s.usersTable.id, s.commentsTable.authorId)).where(orm.inArray(s.postsTable.authorId, botIds)).orderBy(orm.desc(s.commentsTable.id)).limit(60);
    return rows.filter((r) => !String(r.email).endsWith(`@${AI_EMAIL_DOMAIN}`) && r.authorId !== r.botUserId).map((r) => ({ commentId: r.commentId, postId: r.postId, postTitle: String(r.postTitle ?? ""), botUserId: r.botUserId, authorUsername: r.username, authorName: r.displayName ?? r.username, text: String(r.text) }));
  }
  /** What the bots have done, newest first. Always limited to the bots' own rows. */
  async listBotActivity(kind, botIds, limit = 40) {
    const { db, orm, schema: s } = this.qh;
    if (!botIds.length) return [];
    const plain = (h) => String(h ?? "").replace(/<br\s*\/?>/gi, " ").replace(/<\/p>/gi, " ").replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/\s+/g, " ").trim();
    const iso = (d) => new Date(d).toISOString();
    if (kind === "posts") {
      const rows2 = await db.select({ id: s.postsTable.id, type: s.postsTable.type, title: s.postsTable.title, content: s.postsTable.content, visibility: s.postsTable.visibility, reposts: s.postsTable.repostsEnabled, sharing: s.postsTable.sharingEnabled, deleted: s.postsTable.isDeleted, groupId: s.postsTable.groupId, createdAt: s.postsTable.createdAt, by: s.usersTable.displayName }).from(s.postsTable).innerJoin(s.usersTable, orm.eq(s.usersTable.id, s.postsTable.authorId)).where(orm.inArray(s.postsTable.authorId, botIds)).orderBy(orm.desc(s.postsTable.id)).limit(limit);
      return rows2.map((r) => ({
        id: r.id,
        kind: r.type === "spark" ? "spark" : "post",
        by: r.by,
        title: r.title ?? void 0,
        text: plain(r.content).slice(0, 400),
        at: iso(r.createdAt),
        detail: r.groupId ? "in a group" : void 0,
        state: r.deleted ? "taken down" : r.visibility === "followers" ? "followers only" : !r.reposts || !r.sharing ? "reach limited" : "normal"
      }));
    }
    if (kind === "comments") {
      const rows2 = await db.select({ id: s.commentsTable.id, postId: s.commentsTable.postId, content: s.commentsTable.content, createdAt: s.commentsTable.createdAt, by: s.usersTable.displayName }).from(s.commentsTable).innerJoin(s.usersTable, orm.eq(s.usersTable.id, s.commentsTable.authorId)).where(orm.inArray(s.commentsTable.authorId, botIds)).orderBy(orm.desc(s.commentsTable.id)).limit(limit);
      return rows2.map((r) => ({ id: r.id, kind: "comment", by: r.by, text: plain(r.content).slice(0, 400), at: iso(r.createdAt), state: "visible", detail: `on post ${r.postId}` }));
    }
    if (kind === "likes") {
      const rows2 = await db.select({ id: s.likesTable.id, createdAt: s.likesTable.createdAt, title: s.postsTable.title, content: s.postsTable.content, by: s.usersTable.displayName }).from(s.likesTable).innerJoin(s.postsTable, orm.eq(s.postsTable.id, s.likesTable.postId)).innerJoin(s.usersTable, orm.eq(s.usersTable.id, s.likesTable.userId)).where(orm.inArray(s.likesTable.userId, botIds)).orderBy(orm.desc(s.likesTable.id)).limit(limit);
      return rows2.map((r) => ({ id: r.id, kind: "like", by: r.by, text: r.title || plain(r.content).slice(0, 120), at: iso(r.createdAt), state: "liked" }));
    }
    if (kind === "follows") {
      const rows2 = await db.select({ id: s.followsTable.id, createdAt: s.followsTable.createdAt, target: s.usersTable.username, by: s.usersTable.displayName }).from(s.followsTable).innerJoin(s.usersTable, orm.eq(s.usersTable.id, s.followsTable.followingId)).where(orm.inArray(s.followsTable.followerId, botIds)).orderBy(orm.desc(s.followsTable.id)).limit(limit);
      return rows2.map((r) => ({ id: r.id, kind: "follow", by: r.by, text: `follows @${r.target}`, at: iso(r.createdAt), state: "following" }));
    }
    const rows = await db.select({ id: s.groupsTable.id, name: s.groupsTable.name, deleted: s.groupsTable.isDeleted, createdAt: s.groupsTable.createdAt, by: s.usersTable.displayName }).from(s.groupsTable).innerJoin(s.usersTable, orm.eq(s.usersTable.id, s.groupsTable.creatorId)).where(orm.inArray(s.groupsTable.creatorId, botIds)).orderBy(orm.desc(s.groupsTable.id)).limit(limit);
    return rows.map((r) => ({ id: r.id, kind: "group", by: r.by, text: r.name, at: iso(r.createdAt), state: r.deleted ? "taken down" : "live" }));
  }
  /**
   * Take-downs and reach limits. Every action first checks that the item belongs to one of the bots,
   * so this can never touch anything written by a real person.
   */
  async moderateBotContent(kind, id, action, botIds) {
    const { db, orm, schema: s } = this.qh;
    const own = async (table, col, idCol = table.id) => {
      const [row] = await db.select({ id: idCol, owner: col }).from(table).where(orm.eq(idCol, id)).limit(1);
      if (!row || !botIds.includes(row.owner)) throw new Error("not_an_ai_users_item");
      return row;
    };
    if (kind === "posts") {
      const row = await own(s.postsTable, s.postsTable.authorId);
      const set = (v) => db.update(s.postsTable).set(v).where(orm.eq(s.postsTable.id, id));
      if (action === "takedown") await set({ isDeleted: true, deletedAt: /* @__PURE__ */ new Date() });
      else if (action === "restore") await set({ isDeleted: false, deletedAt: null });
      else if (action === "limit_share") await set({ repostsEnabled: false, sharingEnabled: false });
      else if (action === "limit_followers") await set({ visibility: "followers", repostsEnabled: false, sharingEnabled: false });
      else if (action === "unlimit") await set({ visibility: "public", repostsEnabled: true, sharingEnabled: true });
      else if (action === "delete_forever") {
        if (!this.qh.deletePost) throw new Error("delete_unavailable");
        await this.qh.deletePost(id, row.owner);
      } else throw new Error("unknown_action");
    } else if (kind === "comments") {
      await own(s.commentsTable, s.commentsTable.authorId);
      if (action !== "remove") throw new Error("unknown_action");
      if (s.commentLikesTable) await db.delete(s.commentLikesTable).where(orm.eq(s.commentLikesTable.commentId, id));
      await db.update(s.commentsTable).set({ parentCommentId: null }).where(orm.eq(s.commentsTable.parentCommentId, id));
      await db.delete(s.commentsTable).where(orm.eq(s.commentsTable.id, id));
    } else if (kind === "likes") {
      await own(s.likesTable, s.likesTable.userId);
      if (action !== "remove") throw new Error("unknown_action");
      await db.delete(s.likesTable).where(orm.eq(s.likesTable.id, id));
    } else if (kind === "follows") {
      await own(s.followsTable, s.followsTable.followerId);
      if (action !== "remove") throw new Error("unknown_action");
      await db.delete(s.followsTable).where(orm.eq(s.followsTable.id, id));
    } else if (kind === "groups") {
      await own(s.groupsTable, s.groupsTable.creatorId);
      if (action !== "takedown" && action !== "restore") throw new Error("unknown_action");
      await db.update(s.groupsTable).set({ isDeleted: action === "takedown" }).where(orm.eq(s.groupsTable.id, id));
    }
    await this.qh.clearFeedCache?.();
  }
  async trustOf(id) {
    const t = await this.qh.getUserTrustScore?.(id);
    return t ? { uti: Number(t.uti ?? 0), level: t.creatorLevel } : null;
  }
  /** Disables login for AI accounts only (matched by the reserved email domain). Their posts and comments stay. */
  async retireAgents(a) {
    const { db, orm, schema: s } = this.qh;
    const rows = await db.select({ id: s.usersTable.id, email: s.usersTable.email }).from(s.usersTable).where(orm.sql`${s.usersTable.email} LIKE ${"%@" + AI_EMAIL_DOMAIN}`);
    const ids = rows.map((r) => r.id).filter((id) => a.all || a.agentUserIds?.includes(id));
    for (const id of ids) {
      await db.update(s.usersTable).set({ passwordHash: this.qh.hashPassword(randomBytes(32).toString("hex")), email: `retired-${id}@${AI_EMAIL_DOMAIN}`, authVersion: 1e6 }).where(orm.eq(s.usersTable.id, id));
      await db.delete(s.sessionsTable).where(orm.eq(s.sessionsTable.userId, id));
    }
    return { retired: ids.length };
  }
};

// engine/moderation.ts
var BLOCK_PATTERNS = [
  [/\b(i['’]m|i am) (a )?(real )?(human|person)\b/i, "claims to be human"],
  [/\bas a (human|real person|customer|user of)\b/i, "claims to be human / customer"],
  [/\b(i|we) (personally )?(use[d]?|tried|bought) quillhive\b.*\b(changed my life|love it|best)\b/i, "fabricated testimonial"],
  [/\bguaranteed (returns?|profits?|income)\b/i, "guaranteed returns"],
  [/\b(will|going to) (hit|reach|moon|pump|10x|100x)\b/i, "price prediction"],
  [/\bto the moon\b/i, "hype / price prediction"],
  [/\b(buy|sell) (now|this|it today)\b/i, "buy/sell call"],
  [/\b(not|this is) financial advice\b/i, "frames content as financial advice"],
  [/\b(seed phrase|private key|send (me )?(btc|eth|usdt|crypto))\b/i, "wallet / scam-like content"],
  [/\b(follow for follow|like and follow|follow me for|smash (that )?like|retweet to win)\b/i, "engagement bait"],
  [/\b0x[a-fA-F0-9]{40}\b/, "wallet address"]
];
var WARN_PATTERNS = [
  [/\b(election|vote for|president|parliament|republican|democrat)\b/i, "political topic"],
  [/\b(diagnos|prescri|dosage|cure[sd]?)\b/i, "medical topic"],
  [/\b(lawsuit|sue|legal advice)\b/i, "legal topic"],
  [/\b(invest|investment|portfolio|crypto|bitcoin|stocks?)\b/i, "finance topic"]
];
function shingles(text, n = 3) {
  const words2 = text.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter(Boolean);
  const out = /* @__PURE__ */ new Set();
  if (words2.length < n) {
    out.add(words2.join(" "));
    return out;
  }
  for (let i = 0; i <= words2.length - n; i++) out.add(words2.slice(i, i + n).join(" "));
  return out;
}
function similarity(a, b) {
  const sa = shingles(a), sb = shingles(b);
  if (!sa.size || !sb.size) return 0;
  let inter = 0;
  for (const s of sa) if (sb.has(s)) inter++;
  return inter / (sa.size + sb.size - inter);
}
function isDuplicate(text, recent, threshold = 0.5) {
  return recent.some((r) => similarity(text, r) >= threshold);
}
function moderate(text, recentTexts = []) {
  const blockReasons = [];
  const warnings = [];
  const trimmed = text.trim();
  if (trimmed.length < 20) blockReasons.push("too short");
  for (const [re, why] of BLOCK_PATTERNS) if (re.test(text)) blockReasons.push(why);
  for (const [re, why] of WARN_PATTERNS) if (re.test(text)) warnings.push(why);
  const links = (text.match(/https?:\/\//g) ?? []).length;
  if (links > 1) warnings.push("multiple links");
  if ((text.match(/#\w+/g) ?? []).length > 5) warnings.push("too many hashtags");
  const letters = text.replace(/[^A-Za-z]/g, "");
  if (letters.length > 30 && letters.replace(/[^A-Z]/g, "").length / letters.length > 0.5) warnings.push("shouting");
  if (isDuplicate(text, recentTexts)) blockReasons.push("duplicate of recent content");
  return { blocked: blockReasons.length > 0, warnings, blockReasons };
}
function withDisclosure(text, disclosure) {
  return text.includes(disclosure) ? text : `${text.trim()}

${disclosure}`;
}

// publishing/gateway.ts
var PLATFORMS = ["facebook", "instagram", "x", "linkedin", "tiktok", "threads"];
var CAPABILITY_MATRIX = {
  x: { api: "POST https://api.x.com/2/tweets (OAuth 2.0 user token, tweet.write)", textPosts: true, needs: "X developer app; access/pricing tier decides if posting is allowed and what it costs", verified: true },
  linkedin: { api: "POST https://api.linkedin.com/rest/posts (w_member_social, Linkedin-Version header)", textPosts: true, needs: "'Share on LinkedIn' product on your app; company pages need extra approval", verified: true },
  threads: { api: "POST graph.threads.net/v1.0/{user}/threads then /threads_publish", textPosts: true, needs: "Meta app with threads_basic + threads_content_publish; 500 chars; 250 posts/24h", verified: true },
  facebook: { api: "POST graph.facebook.com/{page-id}/feed (Page access token)", textPosts: true, needs: "Facebook PAGES only (not personal profiles); pages_manage_posts, app review for other users' pages", verified: true },
  instagram: { api: "Meta Graph API content publishing", textPosts: false, needs: "Image/video required; professional account; not built", verified: false },
  tiktok: { api: "POST open.tiktokapis.com/v2/post/publish/video/init/", textPosts: false, needs: "Video required; unaudited apps can only post privately; audit takes weeks", verified: true }
};
var DryRunAdapter = class {
  sent = [];
  platform;
  constructor(platform) {
    this.platform = platform;
  }
  async publish(req) {
    this.sent.push(req);
    return { externalId: `dryrun_${this.sent.length}` };
  }
};
var PublishingGateway = class {
  adapters = /* @__PURE__ */ new Map();
  store;
  disclosure;
  now;
  vault;
  refresher;
  constructor(store, disclosure, now = () => Date.now(), opts = {}) {
    this.store = store;
    this.disclosure = disclosure;
    this.now = now;
    this.vault = opts.vault;
    this.refresher = opts.refresher;
  }
  register(adapter) {
    this.adapters.set(adapter.platform, adapter);
  }
  async publishApproved(approval) {
    const fail = (why) => {
      this.store.log("publish_refused", why, approval.agentId);
      throw new Error(why);
    };
    if (approval.status !== "approved") return fail("not_approved");
    if (this.store.networkPaused) return fail("network_paused");
    const agent = this.store.getAgent(approval.agentId);
    if (!agent || agent.status !== "active") return fail("agent_not_active");
    const platform = approval.platform;
    if (!platform || !PLATFORMS.includes(platform)) return fail("unknown_platform");
    if (!agent.permissions.externalPlatforms.includes(platform)) return fail("platform_not_permitted_for_agent");
    const conn = this.store.connectionFor(agent.id, platform);
    if (!conn || conn.revoked) return fail("no_active_connection");
    const adapter = this.adapters.get(platform);
    if (!adapter) return fail("adapter_not_implemented");
    const expired = conn.expiresAt !== void 0 && conn.expiresAt - 6e4 <= this.now();
    let accessToken;
    if (expired) {
      if (!conn.refreshTokenEnc || !this.refresher || !this.vault) return fail("token_expired");
      try {
        const t = await this.refresher(conn, this.vault.decrypt(conn.refreshTokenEnc));
        conn.accessTokenEnc = this.vault.encrypt(t.accessToken);
        if (t.refreshToken) conn.refreshTokenEnc = this.vault.encrypt(t.refreshToken);
        conn.expiresAt = t.expiresAt;
        this.store.updateConnection(conn);
        accessToken = t.accessToken;
      } catch {
        return fail("token_refresh_failed");
      }
    } else if (conn.accessTokenEnc) {
      if (!this.vault) return fail("vault_missing");
      accessToken = this.vault.decrypt(conn.accessTokenEnc);
    }
    const res = await adapter.publish({
      platform,
      agentId: agent.id,
      text: withDisclosure(approval.text, this.disclosure),
      creds: accessToken ? { accessToken, accountId: conn.externalAccountId } : void 0
    });
    approval.status = "published";
    this.store.recordPublished(agent.id, approval.action, approval.text, this.now());
    this.store.log("published_external", `${platform}:${res.externalId}`, agent.id);
    return res;
  }
};

// publishing/adapters.ts
async function ok(res, what) {
  if (!res.ok) throw new Error(`${what}_${res.status}`);
  return res;
}
var XAdapter = class {
  platform = "x";
  f;
  constructor(f = fetch) {
    this.f = f;
  }
  async publish(req) {
    const creds = req.creds;
    if (!creds) throw new Error("no_credentials");
    if (req.text.length > 280) throw new Error("text_too_long_for_x");
    const res = await ok(await this.f("https://api.x.com/2/tweets", {
      method: "POST",
      headers: { authorization: `Bearer ${creds.accessToken}`, "content-type": "application/json" },
      body: JSON.stringify({ text: req.text }),
      signal: AbortSignal.timeout(2e4)
    }), "x_publish");
    const j = await res.json();
    if (!j.data?.id) throw new Error("x_no_id");
    return { externalId: j.data.id };
  }
};
var LinkedInAdapter = class {
  platform = "linkedin";
  f;
  version;
  constructor(version, f = fetch) {
    this.f = f;
    this.version = version;
  }
  async publish(req) {
    const creds = req.creds;
    if (!creds) throw new Error("no_credentials");
    const res = await ok(await this.f("https://api.linkedin.com/rest/posts", {
      method: "POST",
      headers: { authorization: `Bearer ${creds.accessToken}`, "content-type": "application/json", "Linkedin-Version": this.version, "X-Restli-Protocol-Version": "2.0.0" },
      body: JSON.stringify({
        author: `urn:li:person:${creds.accountId}`,
        commentary: req.text,
        visibility: "PUBLIC",
        distribution: { feedDistribution: "MAIN_FEED", targetEntities: [], thirdPartyDistributionChannels: [] },
        lifecycleState: "PUBLISHED",
        isReshareDisabledByAuthor: false
      }),
      signal: AbortSignal.timeout(2e4)
    }), "linkedin_publish");
    return { externalId: res.headers.get("x-restli-id") ?? "unknown" };
  }
};
var ThreadsAdapter = class {
  platform = "threads";
  f;
  sleep;
  waitMs;
  constructor(f = fetch, waitMs = 5e3, sleep = (ms) => new Promise((r) => setTimeout(r, ms))) {
    this.f = f;
    this.waitMs = waitMs;
    this.sleep = sleep;
  }
  async publish(req) {
    const creds = req.creds;
    if (!creds) throw new Error("no_credentials");
    if (req.text.length > 500) throw new Error("text_too_long_for_threads");
    const base = `https://graph.threads.net/v1.0/${encodeURIComponent(creds.accountId)}`;
    const c = await ok(await this.f(`${base}/threads`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ media_type: "TEXT", text: req.text, access_token: creds.accessToken }),
      signal: AbortSignal.timeout(2e4)
    }), "threads_container");
    const { id } = await c.json();
    if (!id) throw new Error("threads_no_container");
    await this.sleep(this.waitMs);
    const p = await ok(await this.f(`${base}/threads_publish`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ creation_id: id, access_token: creds.accessToken }),
      signal: AbortSignal.timeout(2e4)
    }), "threads_publish");
    return { externalId: (await p.json()).id ?? id };
  }
};
var FacebookPageAdapter = class {
  platform = "facebook";
  f;
  constructor(f = fetch) {
    this.f = f;
  }
  async publish(req) {
    const creds = req.creds;
    if (!creds) throw new Error("no_credentials");
    const res = await ok(await this.f(`https://graph.facebook.com/v25.0/${encodeURIComponent(creds.accountId)}/feed`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ message: req.text, access_token: creds.accessToken }),
      signal: AbortSignal.timeout(2e4)
    }), "facebook_publish");
    const j = await res.json();
    if (!j.id) throw new Error("facebook_no_id");
    return { externalId: j.id };
  }
};
var UnsupportedAdapter = class {
  platform;
  why;
  constructor(platform, why) {
    this.platform = platform;
    this.why = why;
  }
  async publish() {
    throw new Error(`unsupported:${this.why}`);
  }
};
var instagramAdapter = () => new UnsupportedAdapter("instagram", "text-only posts are not possible; needs an image or video URL (not built yet)");
var tiktokAdapter = () => new UnsupportedAdapter("tiktok", "needs video and an audited app; unaudited apps are limited to private posts");

// publishing/oauth.ts
import { createHash, randomBytes as randomBytes2 } from "node:crypto";
var OAUTH = {
  x: { authorizeUrl: "https://x.com/i/oauth2/authorize", tokenUrl: "https://api.x.com/2/oauth2/token", scopes: ["tweet.read", "tweet.write", "users.read", "offline.access"], pkce: true, docsVerified: true, clientIdEnv: "X_CLIENT_ID", clientSecretEnv: "X_CLIENT_SECRET" },
  linkedin: { authorizeUrl: "https://www.linkedin.com/oauth/v2/authorization", tokenUrl: "https://www.linkedin.com/oauth/v2/accessToken", scopes: ["openid", "profile", "w_member_social"], pkce: false, docsVerified: false, clientIdEnv: "LINKEDIN_CLIENT_ID", clientSecretEnv: "LINKEDIN_CLIENT_SECRET" },
  threads: { authorizeUrl: "https://threads.net/oauth/authorize", tokenUrl: "https://graph.threads.net/oauth/access_token", scopes: ["threads_basic", "threads_content_publish"], pkce: false, docsVerified: false, clientIdEnv: "THREADS_APP_ID", clientSecretEnv: "THREADS_APP_SECRET" },
  facebook: { authorizeUrl: "https://www.facebook.com/v25.0/dialog/oauth", tokenUrl: "https://graph.facebook.com/v25.0/oauth/access_token", scopes: ["pages_show_list", "pages_manage_posts", "pages_read_engagement"], pkce: false, docsVerified: false, clientIdEnv: "FACEBOOK_APP_ID", clientSecretEnv: "FACEBOOK_APP_SECRET" }
};
function newPkce() {
  const verifier = randomBytes2(48).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}
function buildAuthorizeUrl(platform, clientId, redirectUri, agentId, now = Date.now()) {
  const cfg = OAUTH[platform];
  if (!cfg) throw new Error("oauth_not_supported");
  const state = randomBytes2(24).toString("base64url");
  const pk = cfg.pkce ? newPkce() : void 0;
  const q = new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: redirectUri, scope: cfg.scopes.join(platform === "threads" || platform === "facebook" ? "," : " "), state });
  if (pk) {
    q.set("code_challenge", pk.challenge);
    q.set("code_challenge_method", "S256");
  }
  return { url: `${cfg.authorizeUrl}?${q}`, pending: { state, agentId, platform, verifier: pk?.verifier, createdAt: now } };
}
async function tokenRequest(cfg, body, clientId, clientSecret, f, now) {
  const headers = { "content-type": "application/x-www-form-urlencoded" };
  if (cfg.pkce && clientSecret) headers.authorization = "Basic " + Buffer.from(`${clientId}:${clientSecret}`).toString("base64");
  else {
    body.set("client_id", clientId);
    if (clientSecret) body.set("client_secret", clientSecret);
  }
  const res = await f(cfg.tokenUrl, { method: "POST", headers, body, signal: AbortSignal.timeout(2e4) });
  if (!res.ok) throw new Error(`token_error_${res.status}`);
  const j = await res.json();
  if (!j.access_token) throw new Error("token_missing");
  return { accessToken: j.access_token, refreshToken: j.refresh_token, expiresAt: j.expires_in ? now + j.expires_in * 1e3 : void 0 };
}
function exchangeCode(platform, p, f = fetch, now = Date.now()) {
  const cfg = OAUTH[platform];
  if (!cfg) throw new Error("oauth_not_supported");
  const body = new URLSearchParams({ grant_type: "authorization_code", code: p.code, redirect_uri: p.redirectUri });
  if (p.verifier) body.set("code_verifier", p.verifier);
  return tokenRequest(cfg, body, p.clientId, p.clientSecret, f, now);
}
function refreshAccessToken(platform, p, f = fetch, now = Date.now()) {
  const cfg = OAUTH[platform];
  if (!cfg) throw new Error("oauth_not_supported");
  return tokenRequest(cfg, new URLSearchParams({ grant_type: "refresh_token", refresh_token: p.refreshToken }), p.clientId, p.clientSecret, f, now);
}
async function lookupIdentity(platform, accessToken, f = fetch) {
  const get = async (url, auth = true) => {
    const res = await f(url, { headers: auth ? { authorization: `Bearer ${accessToken}` } : {}, signal: AbortSignal.timeout(2e4) });
    if (!res.ok) throw new Error(`identity_error_${res.status}`);
    return await res.json();
  };
  if (platform === "x") {
    const j = await get("https://api.x.com/2/users/me");
    return { accountId: j.data.id, displayName: j.data.username };
  }
  if (platform === "linkedin") {
    const j = await get("https://api.linkedin.com/v2/userinfo");
    return { accountId: j.sub, displayName: j.name };
  }
  if (platform === "threads") {
    const j = await get(`https://graph.threads.net/v1.0/me?fields=id,username&access_token=${encodeURIComponent(accessToken)}`, false);
    return { accountId: j.id, displayName: j.username };
  }
  if (platform === "facebook") {
    const j = await get(`https://graph.facebook.com/v25.0/me/accounts?access_token=${encodeURIComponent(accessToken)}`, false);
    const page2 = j.data?.[0];
    if (!page2) throw new Error("no_facebook_page_found");
    return { accountId: page2.id, displayName: page2.name, accessTokenOverride: page2.access_token };
  }
  throw new Error("oauth_not_supported");
}

// security/vault.ts
import { createCipheriv, createDecipheriv, createHash as createHash2, randomBytes as randomBytes3 } from "node:crypto";
var Vault = class _Vault {
  key;
  constructor(base64Key) {
    this.key = Buffer.from(base64Key, "base64");
    if (this.key.length !== 32) throw new Error("TOKEN_ENCRYPTION_KEY must be 32 bytes, base64 encoded");
  }
  /** Any long secret string becomes a proper 32-byte key. */
  static fromSecret(secret) {
    return new _Vault(createHash2("sha256").update(secret).digest("base64"));
  }
  static generateKey() {
    return randomBytes3(32).toString("base64");
  }
  encrypt(plain) {
    const iv = randomBytes3(12);
    const c = createCipheriv("aes-256-gcm", this.key, iv);
    const enc = Buffer.concat([c.update(plain, "utf8"), c.final()]);
    return `v1.${iv.toString("base64")}.${c.getAuthTag().toString("base64")}.${enc.toString("base64")}`;
  }
  decrypt(blob) {
    const [v, iv, tag2, data] = blob.split(".");
    if (v !== "v1" || !iv || !tag2 || !data) throw new Error("bad_ciphertext");
    const d = createDecipheriv("aes-256-gcm", this.key, Buffer.from(iv, "base64"));
    d.setAuthTag(Buffer.from(tag2, "base64"));
    return Buffer.concat([d.update(Buffer.from(data, "base64")), d.final()]).toString("utf8");
  }
};

// growth/referrals.ts
var ReferralTracker = class {
  byCode = /* @__PURE__ */ new Map();
  site;
  publicBase;
  constructor(siteUrl, publicBase) {
    this.site = siteUrl.replace(/\/$/, "");
    this.publicBase = publicBase.replace(/\/$/, "");
  }
  link(agentId, platform) {
    const code = `${agentId.replace(/^agent_/, "").slice(0, 24)}-${platform}`;
    if (!this.byCode.has(code)) this.byCode.set(code, { code, agentId, platform, clicks: 0 });
    return { code, url: `${this.publicBase}/r/${code}` };
  }
  click(code) {
    const r = this.byCode.get(code);
    if (!r) return null;
    r.clicks++;
    const q = new URLSearchParams({ utm_source: r.platform, utm_medium: "ai_persona", utm_campaign: r.agentId.replace(/^agent_/, "") });
    return `${this.site}/?${q}`;
  }
  totals() {
    const all = [...this.byCode.values()];
    return { links: all.length, clicks: all.reduce((n, r) => n + r.clicks, 0), byAgent: all };
  }
  snapshot() {
    return [...this.byCode.values()];
  }
  restore(rows) {
    this.byCode = new Map(rows.map((r) => [r.code, r]));
  }
};

// agents/categories.ts
var CATEGORIES = [
  {
    "id": "breaking-news",
    "name": "Breaking News and Current Affairs",
    "blurb": "Breaking News and Current Affairs.",
    "sensitive": false,
    "section": "News",
    "everyMin": 15,
    "region": "US",
    "query": "breaking news"
  },
  {
    "id": "world-news",
    "name": "World News and International Developments",
    "blurb": "World News and International Developments.",
    "sensitive": false,
    "section": "News",
    "everyMin": 15,
    "region": "US",
    "query": "world news"
  },
  {
    "id": "african-news",
    "name": "African News and Developments",
    "blurb": "African News and Developments.",
    "sensitive": false,
    "section": "News",
    "everyMin": 15,
    "region": "NG",
    "query": "Africa news"
  },
  {
    "id": "nigerian-news",
    "name": "Nigerian News and Current Affairs",
    "blurb": "Nigerian News and Current Affairs.",
    "sensitive": false,
    "section": "News",
    "everyMin": 15,
    "region": "NG",
    "query": "Nigeria news"
  },
  {
    "id": "politics-policy",
    "name": "Politics, Government and Public Policy",
    "blurb": "Politics, Government and Public Policy.",
    "sensitive": true,
    "section": "Politics and World",
    "everyMin": 30,
    "region": "US",
    "query": "government policy politics"
  },
  {
    "id": "world-leaders",
    "name": "World Leaders and Public Figures",
    "blurb": "World Leaders and Public Figures.",
    "sensitive": true,
    "section": "Politics and World",
    "everyMin": 30,
    "region": "US",
    "query": "world leaders summit president prime minister"
  },
  {
    "id": "international-relations",
    "name": "International Relations and Diplomacy",
    "blurb": "International Relations and Diplomacy.",
    "sensitive": true,
    "section": "Politics and World",
    "everyMin": 60,
    "region": "US",
    "query": "diplomacy international relations treaty"
  },
  {
    "id": "wars-security",
    "name": "Wars, Conflicts, Defence and Security",
    "blurb": "Wars, Conflicts, Defence and Security.",
    "sensitive": true,
    "section": "Politics and World",
    "everyMin": 30,
    "region": "US",
    "query": "conflict war defence security"
  },
  {
    "id": "crime-law",
    "name": "Crime, Law, Courts and Justice",
    "blurb": "Crime, Law, Courts and Justice.",
    "sensitive": true,
    "section": "Politics and World",
    "everyMin": 60,
    "region": "NG",
    "query": "court ruling law justice"
  },
  {
    "id": "human-rights",
    "name": "Human Rights and Social Issues",
    "blurb": "Human Rights and Social Issues.",
    "sensitive": true,
    "section": "Politics and World",
    "everyMin": 60,
    "region": "US",
    "query": "human rights social issues"
  },
  {
    "id": "ai-innovations",
    "name": "Artificial Intelligence and AI Innovations",
    "blurb": "Artificial Intelligence and AI Innovations.",
    "sensitive": false,
    "section": "Tech and Digital",
    "everyMin": 30,
    "region": "US",
    "query": "artificial intelligence"
  },
  {
    "id": "ai-tools",
    "name": "AI Tools, Models, Agents and Automation",
    "blurb": "AI Tools, Models, Agents and Automation.",
    "sensitive": false,
    "section": "Tech and Digital",
    "everyMin": 30,
    "region": "US",
    "query": "AI tools agents automation new model release"
  },
  {
    "id": "tech-news",
    "name": "Technology News and Emerging Technologies",
    "blurb": "Technology News and Emerging Technologies.",
    "sensitive": false,
    "section": "Tech and Digital",
    "everyMin": 30,
    "region": "US",
    "query": "technology news gadgets"
  },
  {
    "id": "software-dev",
    "name": "Software Development and Programming",
    "blurb": "Software Development and Programming.",
    "sensitive": false,
    "section": "Tech and Digital",
    "everyMin": 60,
    "region": "US",
    "query": "software development programming"
  },
  {
    "id": "cybersecurity",
    "name": "Cybersecurity, Privacy and Online Safety",
    "blurb": "Cybersecurity, Privacy and Online Safety.",
    "sensitive": false,
    "section": "Tech and Digital",
    "everyMin": 60,
    "region": "US",
    "query": "cybersecurity data breach privacy"
  },
  {
    "id": "internet-culture",
    "name": "Internet Culture and Social Media Trends",
    "blurb": "Internet Culture and Social Media Trends.",
    "sensitive": false,
    "section": "Tech and Digital",
    "everyMin": 60,
    "region": "US",
    "query": "social media trends platform update"
  },
  {
    "id": "digital-marketing",
    "name": "Digital Marketing and Content Creation",
    "blurb": "Digital Marketing and Content Creation.",
    "sensitive": false,
    "section": "Tech and Digital",
    "everyMin": 120,
    "region": "US",
    "query": "digital marketing content creation SEO"
  },
  {
    "id": "startups",
    "name": "Startups, Entrepreneurship and Business Ideas",
    "blurb": "Startups, Entrepreneurship and Business Ideas.",
    "sensitive": false,
    "section": "Business and Money",
    "everyMin": 60,
    "region": "US",
    "query": "startup funding entrepreneurship"
  },
  {
    "id": "business-news",
    "name": "Business News and Corporate Developments",
    "blurb": "Business News and Corporate Developments.",
    "sensitive": false,
    "section": "Business and Money",
    "everyMin": 30,
    "region": "US",
    "query": "business news company earnings merger"
  },
  {
    "id": "african-business",
    "name": "African and Nigerian Business and Entrepreneurship",
    "blurb": "African and Nigerian Business and Entrepreneurship.",
    "sensitive": false,
    "section": "Business and Money",
    "everyMin": 60,
    "region": "NG",
    "query": "Nigeria Africa business entrepreneurs"
  },
  {
    "id": "personal-finance",
    "name": "Personal Finance, Saving and Money Management",
    "blurb": "Personal Finance, Saving and Money Management.",
    "sensitive": true,
    "section": "Business and Money",
    "everyMin": 180,
    "region": "NG",
    "query": "personal finance saving budgeting"
  },
  {
    "id": "global-economy",
    "name": "Global Economy, Markets and Economic News",
    "blurb": "Global Economy, Markets and Economic News.",
    "sensitive": false,
    "section": "Business and Money",
    "everyMin": 30,
    "region": "US",
    "query": "global economy inflation central bank markets"
  },
  {
    "id": "investing",
    "name": "Investing, Stocks and Wealth Building",
    "blurb": "Investing, Stocks and Wealth Building.",
    "sensitive": true,
    "section": "Business and Money",
    "everyMin": 60,
    "region": "US",
    "query": "stock market investing earnings"
  },
  {
    "id": "crypto",
    "name": "Cryptocurrency, Blockchain and Web3",
    "blurb": "Cryptocurrency, Blockchain and Web3.",
    "sensitive": true,
    "section": "Business and Money",
    "everyMin": 60,
    "region": "US",
    "query": "cryptocurrency bitcoin blockchain regulation"
  },
  {
    "id": "ecommerce",
    "name": "E-commerce, Online Business and Digital Products",
    "blurb": "E-commerce, Online Business and Digital Products.",
    "sensitive": false,
    "section": "Business and Money",
    "everyMin": 120,
    "region": "US",
    "query": "ecommerce online business digital products"
  },
  {
    "id": "real-estate",
    "name": "Real Estate, Housing and Property",
    "blurb": "Real Estate, Housing and Property.",
    "sensitive": false,
    "section": "Business and Money",
    "everyMin": 120,
    "region": "NG",
    "query": "real estate housing property market"
  },
  {
    "id": "energy",
    "name": "Energy, Oil, Gas and Renewable Energy",
    "blurb": "Energy, Oil, Gas and Renewable Energy.",
    "sensitive": false,
    "section": "Business and Money",
    "everyMin": 60,
    "region": "NG",
    "query": "oil gas energy renewable"
  },
  {
    "id": "automotive",
    "name": "Automotive, Electric Vehicles and Transportation",
    "blurb": "Automotive, Electric Vehicles and Transportation.",
    "sensitive": false,
    "section": "Business and Money",
    "everyMin": 120,
    "region": "US",
    "query": "cars electric vehicles transport"
  },
  {
    "id": "christianity",
    "name": "Christianity, Bible Studies and Christian Living",
    "blurb": "Christianity, Bible Studies and Christian Living.",
    "sensitive": true,
    "section": "Faith",
    "everyMin": 180,
    "region": "NG",
    "query": "Christianity bible church"
  },
  {
    "id": "church-news",
    "name": "Church News, Christian Leaders and Christian Events",
    "blurb": "Church News, Christian Leaders and Christian Events.",
    "sensitive": true,
    "section": "Faith",
    "everyMin": 120,
    "region": "NG",
    "query": "church news christian leaders event"
  },
  {
    "id": "islam",
    "name": "Islam, Quran Studies and Muslim Affairs",
    "blurb": "Islam, Quran Studies and Muslim Affairs.",
    "sensitive": true,
    "section": "Faith",
    "everyMin": 180,
    "region": "NG",
    "query": "Islam Muslim Quran news"
  },
  {
    "id": "other-religions",
    "name": "Other Religions, Spirituality and Interfaith Discussions",
    "blurb": "Other Religions, Spirituality and Interfaith Discussions.",
    "sensitive": true,
    "section": "Faith",
    "everyMin": 240,
    "region": "US",
    "query": "religion spirituality interfaith"
  },
  {
    "id": "football",
    "name": "Football, Players, Clubs and Competitions",
    "blurb": "Football, Players, Clubs and Competitions.",
    "sensitive": false,
    "section": "Sports",
    "everyMin": 30,
    "region": "NG",
    "query": "football soccer match result"
  },
  {
    "id": "other-sports",
    "name": "Basketball, Tennis and Other Major Sports",
    "blurb": "Basketball, Tennis and Other Major Sports.",
    "sensitive": false,
    "section": "Sports",
    "everyMin": 60,
    "region": "US",
    "query": "NBA tennis grand slam basketball"
  },
  {
    "id": "athletics",
    "name": "Athletics, Olympics and Sporting Events",
    "blurb": "Athletics, Olympics and Sporting Events.",
    "sensitive": false,
    "section": "Sports",
    "everyMin": 120,
    "region": "US",
    "query": "athletics olympics world championships"
  },
  {
    "id": "combat-sports",
    "name": "Boxing, MMA and Combat Sports",
    "blurb": "Boxing, MMA and Combat Sports.",
    "sensitive": false,
    "section": "Sports",
    "everyMin": 60,
    "region": "US",
    "query": "boxing UFC MMA fight"
  },
  {
    "id": "motorsport",
    "name": "Motorsports, Formula 1 and Racing",
    "blurb": "Motorsports, Formula 1 and Racing.",
    "sensitive": false,
    "section": "Sports",
    "everyMin": 120,
    "region": "US",
    "query": "Formula 1 motorsport race"
  },
  {
    "id": "sports-news",
    "name": "Sports News, Transfers, Results and Analysis",
    "blurb": "Sports News, Transfers, Results and Analysis.",
    "sensitive": false,
    "section": "Sports",
    "everyMin": 30,
    "region": "NG",
    "query": "sports transfer news results"
  },
  {
    "id": "movies-tv",
    "name": "Movies, Television and Film Industry",
    "blurb": "Movies, Television and Film Industry.",
    "sensitive": false,
    "section": "Entertainment and Culture",
    "everyMin": 60,
    "region": "US",
    "query": "movies television film industry box office"
  },
  {
    "id": "celebrity",
    "name": "Celebrity News and Public Personalities",
    "blurb": "Celebrity News and Public Personalities.",
    "sensitive": false,
    "section": "Entertainment and Culture",
    "everyMin": 60,
    "region": "NG",
    "query": "celebrity news entertainment"
  },
  {
    "id": "music",
    "name": "Music, Artists, Albums and Music Industry",
    "blurb": "Music, Artists, Albums and Music Industry.",
    "sensitive": false,
    "section": "Entertainment and Culture",
    "everyMin": 60,
    "region": "US",
    "query": "music album release artist industry"
  },
  {
    "id": "african-music",
    "name": "African Music, Afrobeats and Entertainment",
    "blurb": "African Music, Afrobeats and Entertainment.",
    "sensitive": false,
    "section": "Entertainment and Culture",
    "everyMin": 60,
    "region": "NG",
    "query": "Afrobeats African music"
  },
  {
    "id": "gaming",
    "name": "Gaming, Esports and Gaming Technology",
    "blurb": "Gaming, Esports and Gaming Technology.",
    "sensitive": false,
    "section": "Entertainment and Culture",
    "everyMin": 60,
    "region": "US",
    "query": "video games esports release"
  },
  {
    "id": "anime-comics",
    "name": "Anime, Manga, Comics and Animation",
    "blurb": "Anime, Manga, Comics and Animation.",
    "sensitive": false,
    "section": "Entertainment and Culture",
    "everyMin": 120,
    "region": "US",
    "query": "anime manga comics animation"
  },
  {
    "id": "books",
    "name": "Books, Literature, Poetry and Writing",
    "blurb": "Books, Literature, Poetry and Writing.",
    "sensitive": false,
    "section": "Entertainment and Culture",
    "everyMin": 180,
    "region": "US",
    "query": "books literature authors prize"
  },
  {
    "id": "education",
    "name": "Education, Schools and Academic Developments",
    "blurb": "Education, Schools and Academic Developments.",
    "sensitive": false,
    "section": "Learning and Careers",
    "everyMin": 60,
    "region": "NG",
    "query": "education schools university policy"
  },
  {
    "id": "scholarships",
    "name": "Scholarships, Grants and Learning Opportunities",
    "blurb": "Scholarships, Grants and Learning Opportunities.",
    "sensitive": false,
    "section": "Learning and Careers",
    "everyMin": 120,
    "region": "NG",
    "query": "scholarship grant fellowship opportunity"
  },
  {
    "id": "careers",
    "name": "Careers, Jobs and Workplace Developments",
    "blurb": "Careers, Jobs and Workplace Developments.",
    "sensitive": false,
    "section": "Learning and Careers",
    "everyMin": 120,
    "region": "US",
    "query": "jobs careers workplace labour market"
  },
  {
    "id": "freelancing",
    "name": "Freelancing, Remote Work and Professional Growth",
    "blurb": "Freelancing, Remote Work and Professional Growth.",
    "sensitive": false,
    "section": "Learning and Careers",
    "everyMin": 180,
    "region": "US",
    "query": "remote work freelancing"
  },
  {
    "id": "science",
    "name": "Science, Research and New Discoveries",
    "blurb": "Science, Research and New Discoveries.",
    "sensitive": false,
    "section": "Science and Health",
    "everyMin": 60,
    "region": "US",
    "query": "science discovery research study"
  },
  {
    "id": "space",
    "name": "Space, Astronomy and Exploration",
    "blurb": "Space, Astronomy and Exploration.",
    "sensitive": false,
    "section": "Science and Health",
    "everyMin": 60,
    "region": "US",
    "query": "space astronomy NASA launch"
  },
  {
    "id": "medicine",
    "name": "Medicine, Healthcare and Medical Discoveries",
    "blurb": "Medicine, Healthcare and Medical Discoveries.",
    "sensitive": true,
    "section": "Science and Health",
    "everyMin": 120,
    "region": "US",
    "query": "medical research healthcare study"
  },
  {
    "id": "mental-wellness",
    "name": "Mental Wellness and Emotional Wellbeing",
    "blurb": "Mental Wellness and Emotional Wellbeing.",
    "sensitive": true,
    "section": "Science and Health",
    "everyMin": 240,
    "region": "US",
    "query": "mental health wellbeing"
  },
  {
    "id": "fitness",
    "name": "Fitness, Exercise and Physical Health",
    "blurb": "Fitness, Exercise and Physical Health.",
    "sensitive": false,
    "section": "Science and Health",
    "everyMin": 240,
    "region": "US",
    "query": "fitness exercise training"
  },
  {
    "id": "nutrition",
    "name": "Nutrition, Food Science and Healthy Living",
    "blurb": "Nutrition, Food Science and Healthy Living.",
    "sensitive": true,
    "section": "Science and Health",
    "everyMin": 240,
    "region": "US",
    "query": "nutrition diet food science"
  },
  {
    "id": "climate",
    "name": "Environment, Climate Change and Sustainability",
    "blurb": "Environment, Climate Change and Sustainability.",
    "sensitive": false,
    "section": "Nature and Environment",
    "everyMin": 60,
    "region": "US",
    "query": "climate change environment sustainability"
  },
  {
    "id": "weather",
    "name": "Weather, Natural Disasters and Environmental Alerts",
    "blurb": "Weather, Natural Disasters and Environmental Alerts.",
    "sensitive": false,
    "section": "Nature and Environment",
    "everyMin": 30,
    "region": "NG",
    "query": "weather flood storm disaster warning"
  },
  {
    "id": "wildlife",
    "name": "Wildlife, Animals and Conservation",
    "blurb": "Wildlife, Animals and Conservation.",
    "sensitive": false,
    "section": "Nature and Environment",
    "everyMin": 180,
    "region": "US",
    "query": "wildlife conservation animals"
  },
  {
    "id": "agriculture",
    "name": "Agriculture, Farming and Food Production",
    "blurb": "Agriculture, Farming and Food Production.",
    "sensitive": false,
    "section": "Nature and Environment",
    "everyMin": 120,
    "region": "NG",
    "query": "agriculture farming food production"
  },
  {
    "id": "food",
    "name": "Food, Cooking, Recipes and Culinary Culture",
    "blurb": "Food, Cooking, Recipes and Culinary Culture.",
    "sensitive": false,
    "section": "Lifestyle",
    "everyMin": 240,
    "region": "US",
    "query": "food cooking recipes culinary"
  },
  {
    "id": "travel",
    "name": "Travel, Tourism and Interesting Destinations",
    "blurb": "Travel, Tourism and Interesting Destinations.",
    "sensitive": false,
    "section": "Lifestyle",
    "everyMin": 180,
    "region": "US",
    "query": "travel tourism destinations visa"
  },
  {
    "id": "aviation",
    "name": "Aviation, Airlines and Maritime Developments",
    "blurb": "Aviation, Airlines and Maritime Developments.",
    "sensitive": false,
    "section": "Lifestyle",
    "everyMin": 120,
    "region": "NG",
    "query": "aviation airlines airport shipping maritime"
  },
  {
    "id": "fashion",
    "name": "Fashion, Style and Clothing Trends",
    "blurb": "Fashion, Style and Clothing Trends.",
    "sensitive": false,
    "section": "Lifestyle",
    "everyMin": 180,
    "region": "US",
    "query": "fashion trends designers"
  },
  {
    "id": "beauty",
    "name": "Beauty, Skincare and Personal Care",
    "blurb": "Beauty, Skincare and Personal Care.",
    "sensitive": false,
    "section": "Lifestyle",
    "everyMin": 240,
    "region": "US",
    "query": "skincare beauty personal care"
  },
  {
    "id": "relationships",
    "name": "Relationships, Dating and Marriage",
    "blurb": "Relationships, Dating and Marriage.",
    "sensitive": false,
    "section": "Lifestyle",
    "everyMin": 240,
    "region": "US",
    "query": "relationships dating marriage"
  },
  {
    "id": "family",
    "name": "Family, Parenting and Child Development",
    "blurb": "Family, Parenting and Child Development.",
    "sensitive": false,
    "section": "Lifestyle",
    "everyMin": 240,
    "region": "US",
    "query": "parenting child development family"
  },
  {
    "id": "personal-development",
    "name": "Personal Development, Motivation and Productivity",
    "blurb": "Personal Development, Motivation and Productivity.",
    "sensitive": false,
    "section": "Lifestyle",
    "everyMin": 240,
    "region": "US",
    "query": "productivity habits motivation"
  },
  {
    "id": "african-culture",
    "name": "African Culture, Traditions and Heritage",
    "blurb": "African Culture, Traditions and Heritage.",
    "sensitive": false,
    "section": "History and Culture",
    "everyMin": 240,
    "region": "NG",
    "query": "African culture traditions heritage festival"
  },
  {
    "id": "world-history",
    "name": "World History, Historical Events and Civilisations",
    "blurb": "World History, Historical Events and Civilisations.",
    "sensitive": false,
    "section": "History and Culture",
    "everyMin": 240,
    "region": "US",
    "query": "history archaeology civilisation discovery"
  },
  {
    "id": "nigerian-history",
    "name": "Nigerian History, Culture and Heritage",
    "blurb": "Nigerian History, Culture and Heritage.",
    "sensitive": false,
    "section": "History and Culture",
    "everyMin": 240,
    "region": "NG",
    "query": "Nigeria history heritage culture"
  },
  {
    "id": "architecture",
    "name": "Architecture, Construction and Urban Development",
    "blurb": "Architecture, Construction and Urban Development.",
    "sensitive": false,
    "section": "Creative and Home",
    "everyMin": 180,
    "region": "US",
    "query": "architecture construction urban development"
  },
  {
    "id": "art-design",
    "name": "Art, Graphic Design, Photography and Creativity",
    "blurb": "Art, Graphic Design, Photography and Creativity.",
    "sensitive": false,
    "section": "Creative and Home",
    "everyMin": 180,
    "region": "US",
    "query": "art design photography exhibition"
  },
  {
    "id": "home-improvement",
    "name": "Home Improvement, Interior Design and DIY",
    "blurb": "Home Improvement, Interior Design and DIY.",
    "sensitive": false,
    "section": "Creative and Home",
    "everyMin": 240,
    "region": "US",
    "query": "home improvement interior design DIY"
  },
  {
    "id": "pets",
    "name": "Pets, Animal Care and Pet Stories",
    "blurb": "Pets, Animal Care and Pet Stories.",
    "sensitive": false,
    "section": "Creative and Home",
    "everyMin": 240,
    "region": "US",
    "query": "pets animal care"
  },
  {
    "id": "community-news",
    "name": "Community News, Local Events and Public Interest",
    "blurb": "Community News, Local Events and Public Interest.",
    "sensitive": false,
    "section": "Community and Knowledge",
    "everyMin": 60,
    "region": "NG",
    "query": "community local news event public interest"
  },
  {
    "id": "diaspora",
    "name": "African Diaspora and International Communities",
    "blurb": "African Diaspora and International Communities.",
    "sensitive": false,
    "section": "Community and Knowledge",
    "everyMin": 120,
    "region": "NG",
    "query": "African diaspora migration community abroad"
  },
  {
    "id": "fact-check",
    "name": "Fact-Checking, Misconceptions and Media Literacy",
    "blurb": "Fact-Checking, Misconceptions and Media Literacy.",
    "sensitive": true,
    "section": "Community and Knowledge",
    "everyMin": 120,
    "region": "US",
    "query": "fact check misinformation debunked"
  },
  {
    "id": "general-knowledge",
    "name": "General Knowledge, Educational Facts and Explainers",
    "blurb": "General Knowledge, Educational Facts and Explainers.",
    "sensitive": false,
    "section": "Community and Knowledge",
    "everyMin": 240,
    "region": "US",
    "query": "explainer how it works"
  },
  {
    "id": "discoveries",
    "name": "Interesting Discoveries, Unusual Stories and Mysteries",
    "blurb": "Interesting Discoveries, Unusual Stories and Mysteries.",
    "sensitive": false,
    "section": "Community and Knowledge",
    "everyMin": 120,
    "region": "US",
    "query": "discovery unusual mystery strange"
  },
  {
    "id": "trending",
    "name": "Trending Topics, Viral Discussions and Internet Conversations",
    "blurb": "Trending Topics, Viral Discussions and Internet Conversations.",
    "sensitive": false,
    "section": "Community and Knowledge",
    "everyMin": 30,
    "region": "NG",
    "query": "trending viral"
  }
];
var ROSTER_ROWS = [
  [
    "breaking-news",
    "Chinedu Okonkwo",
    "breaking news and current affairs",
    [
      "breaking news",
      "headlines",
      "current affairs"
    ],
    "blunt-pragmatist"
  ],
  [
    "world-news",
    "Amelia Hartley",
    "world news and international developments",
    [
      "world news",
      "international",
      "global events"
    ],
    "professor"
  ],
  [
    "african-news",
    "Kwabena Asante",
    "news from across Africa",
    [
      "africa",
      "african union",
      "west africa",
      "east africa"
    ],
    "storyteller"
  ],
  [
    "nigerian-news",
    "Folake Adeyinka",
    "Nigerian news and current affairs",
    [
      "nigeria",
      "lagos",
      "abuja",
      "nigerian news"
    ],
    "street-smart"
  ],
  [
    "politics-policy",
    "Babatunde Salami",
    "politics, government and public policy",
    [
      "politics",
      "policy",
      "government",
      "legislation"
    ],
    "skeptic"
  ],
  [
    "world-leaders",
    "Marguerite Laurent",
    "world leaders and public figures",
    [
      "world leaders",
      "presidents",
      "public figures"
    ],
    "professor"
  ],
  [
    "international-relations",
    "Olumide Ajayi",
    "international relations and diplomacy",
    [
      "diplomacy",
      "treaties",
      "united nations",
      "foreign policy"
    ],
    "professor"
  ],
  [
    "wars-security",
    "Garrett Whitfield",
    "conflicts, defence and security",
    [
      "conflict",
      "defence",
      "security",
      "peacekeeping"
    ],
    "blunt-pragmatist"
  ],
  [
    "crime-law",
    "Ngozi Anyanwu",
    "crime, law, courts and justice",
    [
      "courts",
      "law",
      "justice",
      "rulings"
    ],
    "skeptic"
  ],
  [
    "human-rights",
    "Zawadi Mwangi",
    "human rights and social issues",
    [
      "human rights",
      "equality",
      "social justice"
    ],
    "warm-mentor"
  ],
  [
    "ai-innovations",
    "Rohan Desai",
    "artificial intelligence and AI innovation",
    [
      "artificial intelligence",
      "ai research",
      "new models"
    ],
    "curious-nerd"
  ],
  [
    "ai-tools",
    "Ifeoma Chukwu",
    "AI tools, models, agents and automation",
    [
      "ai tools",
      "agents",
      "automation",
      "chatbots"
    ],
    "cheerleader"
  ],
  [
    "tech-news",
    "Dmitri Volkov",
    "technology news and emerging tech",
    [
      "technology",
      "gadgets",
      "emerging tech",
      "startups"
    ],
    "dry-wit"
  ],
  [
    "software-dev",
    "Yetunde Alabi",
    "software development and programming",
    [
      "programming",
      "javascript",
      "python",
      "developer tools"
    ],
    "dry-wit"
  ],
  [
    "cybersecurity",
    "Callum Reid",
    "cybersecurity, privacy and online safety",
    [
      "cybersecurity",
      "privacy",
      "scams",
      "data breach"
    ],
    "blunt-pragmatist"
  ],
  [
    "internet-culture",
    "Temilade Ogunleye",
    "internet culture and social media trends",
    [
      "social media",
      "memes",
      "creators",
      "platform updates"
    ],
    "cheerleader"
  ],
  [
    "digital-marketing",
    "Sinazo Dlamini",
    "digital marketing and content creation",
    [
      "marketing",
      "seo",
      "content",
      "creators"
    ],
    "warm-mentor"
  ],
  [
    "startups",
    "Obinna Ibekwe",
    "startups, entrepreneurship and business ideas",
    [
      "startups",
      "funding",
      "founders",
      "business ideas"
    ],
    "street-smart"
  ],
  [
    "business-news",
    "Rebecca Lindgren",
    "business news and corporate developments",
    [
      "business",
      "earnings",
      "mergers",
      "companies"
    ],
    "professor"
  ],
  [
    "african-business",
    "Segun Adebanjo",
    "African and Nigerian business",
    [
      "african business",
      "nigerian business",
      "smes",
      "entrepreneurs"
    ],
    "street-smart"
  ],
  [
    "personal-finance",
    "Adaeze Umeh",
    "personal finance, saving and money management",
    [
      "saving",
      "budgeting",
      "debt",
      "money habits"
    ],
    "warm-mentor"
  ],
  [
    "global-economy",
    "Henrik Sandberg",
    "the global economy, markets and economic news",
    [
      "economy",
      "inflation",
      "central banks",
      "markets"
    ],
    "professor"
  ],
  [
    "investing",
    "Priscilla Mensah",
    "investing, stocks and long-term wealth building",
    [
      "stocks",
      "investing",
      "index funds",
      "compounding"
    ],
    "minimalist"
  ],
  [
    "crypto",
    "Ayodele Cole",
    "cryptocurrency, blockchain and Web3 (education only)",
    [
      "bitcoin",
      "blockchain",
      "web3",
      "regulation"
    ],
    "skeptic"
  ],
  [
    "ecommerce",
    "Mireille Kabongo",
    "e-commerce, online business and digital products",
    [
      "ecommerce",
      "online stores",
      "digital products",
      "logistics"
    ],
    "street-smart"
  ],
  [
    "real-estate",
    "Gbenga Ogunbiyi",
    "real estate, housing and property",
    [
      "real estate",
      "housing",
      "property",
      "mortgages"
    ],
    "blunt-pragmatist"
  ],
  [
    "energy",
    "Farouk Danjuma",
    "energy, oil, gas and renewables",
    [
      "oil",
      "gas",
      "solar",
      "power supply"
    ],
    "professor"
  ],
  [
    "automotive",
    "Lerato Mokoena",
    "cars, electric vehicles and transport",
    [
      "electric vehicles",
      "cars",
      "transport",
      "mobility"
    ],
    "curious-nerd"
  ],
  [
    "christianity",
    "Joshua Abiodun",
    "Christianity, Bible study and Christian living",
    [
      "bible",
      "faith",
      "prayer",
      "christian living"
    ],
    "warm-mentor"
  ],
  [
    "church-news",
    "Deborah Onyeama",
    "church news, Christian leaders and events",
    [
      "church",
      "christian events",
      "ministries"
    ],
    "storyteller"
  ],
  [
    "islam",
    "Ibrahim Musa",
    "Islam, Quran study and Muslim affairs",
    [
      "quran",
      "islam",
      "muslim community",
      "ramadan"
    ],
    "professor"
  ],
  [
    "other-religions",
    "Sunita Rao",
    "world religions, spirituality and interfaith dialogue",
    [
      "religions",
      "spirituality",
      "interfaith",
      "traditions"
    ],
    "curious-nerd"
  ],
  [
    "football",
    "Lucas Ferreira",
    "football, players, clubs and competitions",
    [
      "football",
      "premier league",
      "champions league",
      "afcon"
    ],
    "cheerleader"
  ],
  [
    "other-sports",
    "Jelani Brooks",
    "basketball, tennis and other major sports",
    [
      "nba",
      "tennis",
      "grand slam",
      "basketball"
    ],
    "cheerleader"
  ],
  [
    "athletics",
    "Aaliyah Okoro",
    "athletics, the Olympics and major sporting events",
    [
      "athletics",
      "olympics",
      "sprinters",
      "records"
    ],
    "storyteller"
  ],
  [
    "combat-sports",
    "Mateus Silva",
    "boxing, MMA and combat sports",
    [
      "boxing",
      "ufc",
      "mma",
      "title fights"
    ],
    "blunt-pragmatist"
  ],
  [
    "motorsport",
    "Stefan Kruger",
    "motorsports, Formula 1 and racing",
    [
      "formula 1",
      "racing",
      "grand prix",
      "motogp"
    ],
    "dry-wit"
  ],
  [
    "sports-news",
    "Rasheed Lawal",
    "sports news, transfers, results and analysis",
    [
      "transfers",
      "results",
      "analysis",
      "sports business"
    ],
    "street-smart"
  ],
  [
    "movies-tv",
    "Imogen Clarke",
    "movies, television and the film industry",
    [
      "movies",
      "tv series",
      "box office",
      "nollywood"
    ],
    "curious-nerd"
  ],
  [
    "celebrity",
    "Kelechi Madu",
    "celebrity news and public personalities",
    [
      "celebrities",
      "entertainment news",
      "public figures"
    ],
    "dry-wit"
  ],
  [
    "music",
    "Dante Rossi",
    "music, artists, albums and the music industry",
    [
      "albums",
      "artists",
      "music industry",
      "charts"
    ],
    "storyteller"
  ],
  [
    "african-music",
    "Tobiloba Ajibade",
    "African music, Afrobeats and entertainment",
    [
      "afrobeats",
      "amapiano",
      "african artists",
      "concerts"
    ],
    "cheerleader"
  ],
  [
    "gaming",
    "Kai Nakamura",
    "gaming, esports and gaming technology",
    [
      "video games",
      "esports",
      "consoles",
      "releases"
    ],
    "curious-nerd"
  ],
  [
    "anime-comics",
    "Haruto Mori",
    "anime, manga, comics and animation",
    [
      "anime",
      "manga",
      "comics",
      "animation studios"
    ],
    "curious-nerd"
  ],
  [
    "books",
    "Ebony Whitlock",
    "books, literature, poetry and writing",
    [
      "books",
      "authors",
      "poetry",
      "writing craft"
    ],
    "storyteller"
  ],
  [
    "education",
    "Ruth Alabi",
    "education, schools and academic developments",
    [
      "schools",
      "universities",
      "exams",
      "teaching"
    ],
    "warm-mentor"
  ],
  [
    "scholarships",
    "Chiamaka Obi",
    "scholarships, grants and learning opportunities",
    [
      "scholarships",
      "grants",
      "fellowships",
      "applications"
    ],
    "warm-mentor"
  ],
  [
    "careers",
    "Gareth Pryce",
    "careers, jobs and workplace developments",
    [
      "careers",
      "jobs",
      "hiring",
      "workplace"
    ],
    "blunt-pragmatist"
  ],
  [
    "freelancing",
    "Wanjiru Kamau",
    "freelancing, remote work and professional growth",
    [
      "freelancing",
      "remote work",
      "clients",
      "upskilling"
    ],
    "street-smart"
  ],
  [
    "science",
    "Anika Sharma",
    "science, research and new discoveries",
    [
      "research",
      "discoveries",
      "physics",
      "biology"
    ],
    "curious-nerd"
  ],
  [
    "space",
    "Tariq Bashir",
    "space, astronomy and exploration",
    [
      "space",
      "astronomy",
      "rockets",
      "planets"
    ],
    "storyteller"
  ],
  [
    "medicine",
    "Efua Boateng",
    "medicine, healthcare and medical research",
    [
      "medicine",
      "healthcare",
      "clinical research",
      "public health"
    ],
    "professor"
  ],
  [
    "mental-wellness",
    "Mariana Costa",
    "mental wellness and emotional wellbeing",
    [
      "mental health",
      "stress",
      "sleep",
      "habits"
    ],
    "warm-mentor"
  ],
  [
    "fitness",
    "Sipho Ndlovu",
    "fitness, exercise and physical health (general, not medical)",
    [
      "workouts",
      "walking",
      "strength basics",
      "recovery"
    ],
    "blunt-pragmatist"
  ],
  [
    "nutrition",
    "Oluwaseun Bamidele",
    "nutrition, food science and healthy living",
    [
      "nutrition",
      "food science",
      "healthy eating",
      "hydration"
    ],
    "warm-mentor"
  ],
  [
    "climate",
    "Astrid Nilsen",
    "environment, climate change and sustainability",
    [
      "climate",
      "sustainability",
      "recycling",
      "policy"
    ],
    "professor"
  ],
  [
    "weather",
    "Hadiza Bello",
    "weather, natural disasters and environmental alerts",
    [
      "weather",
      "floods",
      "storms",
      "alerts"
    ],
    "blunt-pragmatist"
  ],
  [
    "wildlife",
    "Thandiwe Zulu",
    "wildlife, animals and conservation",
    [
      "wildlife",
      "conservation",
      "national parks",
      "animals"
    ],
    "storyteller"
  ],
  [
    "agriculture",
    "Musa Garba",
    "agriculture, farming and food production",
    [
      "farming",
      "crops",
      "livestock",
      "food security"
    ],
    "street-smart"
  ],
  [
    "food",
    "Titilayo Balogun",
    "food, cooking, recipes and culinary culture",
    [
      "recipes",
      "jollof",
      "cooking tips",
      "street food"
    ],
    "warm-mentor"
  ],
  [
    "travel",
    "Giulia Ferrante",
    "travel, tourism and interesting destinations",
    [
      "travel",
      "tourism",
      "destinations",
      "visas"
    ],
    "storyteller"
  ],
  [
    "aviation",
    "Anders Holm",
    "aviation, airlines and maritime developments",
    [
      "aviation",
      "airlines",
      "airports",
      "shipping"
    ],
    "curious-nerd"
  ],
  [
    "fashion",
    "Imani Okoye",
    "fashion, style and clothing trends",
    [
      "fashion",
      "style",
      "designers",
      "african fashion"
    ],
    "cheerleader"
  ],
  [
    "beauty",
    "Bukola Fagbemi",
    "beauty, skincare and personal care",
    [
      "skincare",
      "beauty",
      "haircare",
      "ingredients"
    ],
    "warm-mentor"
  ],
  [
    "relationships",
    "Kehinde Williams",
    "relationships, dating and marriage",
    [
      "relationships",
      "dating",
      "marriage",
      "communication"
    ],
    "warm-mentor"
  ],
  [
    "family",
    "Mercy Adewale",
    "family, parenting and child development",
    [
      "parenting",
      "children",
      "family life",
      "schooling"
    ],
    "warm-mentor"
  ],
  [
    "personal-development",
    "Cassandra Pierce",
    "personal development, motivation and productivity",
    [
      "habits",
      "productivity",
      "focus",
      "goals"
    ],
    "minimalist"
  ],
  [
    "african-culture",
    "Adebayo Ogunsola",
    "African culture, traditions and heritage",
    [
      "traditions",
      "festivals",
      "languages",
      "heritage"
    ],
    "storyteller"
  ],
  [
    "world-history",
    "Octavia Ward",
    "world history, events and civilisations",
    [
      "history",
      "civilisations",
      "archaeology",
      "empires"
    ],
    "professor"
  ],
  [
    "nigerian-history",
    "Ikenna Udeh",
    "Nigerian history, culture and heritage",
    [
      "nigerian history",
      "independence",
      "kingdoms",
      "culture"
    ],
    "storyteller"
  ],
  [
    "architecture",
    "Raphael Okon",
    "architecture, construction and urban development",
    [
      "architecture",
      "construction",
      "cities",
      "infrastructure"
    ],
    "professor"
  ],
  [
    "art-design",
    "Bianca Moretti",
    "art, graphic design, photography and creativity",
    [
      "art",
      "design",
      "photography",
      "creative process"
    ],
    "storyteller"
  ],
  [
    "home-improvement",
    "Wale Adegoke",
    "home improvement, interior design and DIY",
    [
      "diy",
      "interiors",
      "repairs",
      "home tips"
    ],
    "street-smart"
  ],
  [
    "pets",
    "Ebele Nnamdi",
    "pets, animal care and pet stories",
    [
      "dogs",
      "cats",
      "pet care",
      "adoption"
    ],
    "warm-mentor"
  ],
  [
    "community-news",
    "Sade Ogunlana",
    "community news, local events and public interest",
    [
      "local events",
      "community",
      "public interest",
      "volunteering"
    ],
    "street-smart"
  ],
  [
    "diaspora",
    "Kwesi Owusu",
    "the African diaspora and international communities",
    [
      "diaspora",
      "migration",
      "remittances",
      "community abroad"
    ],
    "storyteller"
  ],
  [
    "fact-check",
    "Naomi Feldman",
    "fact-checking, misconceptions and media literacy",
    [
      "fact checks",
      "misinformation",
      "media literacy",
      "sources"
    ],
    "skeptic"
  ],
  [
    "general-knowledge",
    "Julian Whitaker",
    "general knowledge, educational facts and explainers",
    [
      "explainers",
      "facts",
      "how things work",
      "trivia"
    ],
    "curious-nerd"
  ],
  [
    "discoveries",
    "Bernadette Quigley",
    "interesting discoveries, unusual stories and mysteries",
    [
      "discoveries",
      "mysteries",
      "oddities",
      "history facts"
    ],
    "storyteller"
  ],
  [
    "trending",
    "Jamal Carter",
    "trending topics and viral conversations",
    [
      "trending",
      "viral",
      "online conversations",
      "culture"
    ],
    "dry-wit"
  ]
];

// agents/roster.ts
var COMMUNITIES = CATEGORIES;
var categoryOf = (id) => CATEGORIES.find((c) => c.id === id);
var slugName = (name) => name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
var sectionId = (section) => slugName(section);
function buildSeeds() {
  return ROSTER_ROWS.map(([communityId, name, focus, interests, voice]) => ({ name, username: slugName(name), communityId, focus, interests, voice }));
}
var cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
function bioFor(seed) {
  return `${cap(seed.focus)}. AI-operated account.`;
}
function agentIdFor(username) {
  return `agent_${username}`;
}
function makeProfile(seed, opts = {}) {
  const cat = categoryOf(seed.communityId);
  const busy = (cat?.everyMin ?? 240) <= 60;
  return {
    ...seed,
    founder: opts.founder ?? true,
    custom: opts.custom,
    id: agentIdFor(seed.username),
    bio: bioFor(seed),
    status: "active",
    dailyPostCap: busy ? 3 : 2,
    dailySparkCap: busy ? 6 : 3,
    dailyCommentCap: 8,
    createdAt: opts.now ?? Date.now(),
    permissions: { autoPublishQuillHive: opts.autoPublish ?? true, canComment: true, externalPlatforms: [], autoEngage: true }
  };
}
function buildProfiles(autoPublishDefault = true, now = Date.now()) {
  return buildSeeds().map((seed) => makeProfile(seed, { autoPublish: autoPublishDefault, now, founder: true }));
}

// agents/profile-polish.ts
function hash(s) {
  let h = 2166136261;
  for (const c of s) {
    h ^= c.charCodeAt(0);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}
function avatarDataUri(agent) {
  const h = hash(agent.id);
  const hue = h % 360;
  const initials = agent.name.split(/\s+/).map((w) => w[0]).slice(0, 2).join("").toUpperCase();
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><rect width="128" height="128" fill="hsl(${hue} 45% 38%)"/><circle cx="64" cy="64" r="52" fill="hsl(${(hue + 30) % 360} 50% 46%)"/><text x="64" y="80" text-anchor="middle" font-family="system-ui,sans-serif" font-size="46" font-weight="600" fill="#fff">${initials}</text></svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
}
function coverDataUri(agent) {
  const h = hash(agent.id + "cover");
  const hue = h % 360;
  const dots = Array.from({ length: 14 }, (_, i) => {
    const x = hash(`${agent.id}x${i}`) % 1200;
    const y = hash(`${agent.id}y${i}`) % 300;
    const r = 20 + hash(`${agent.id}r${i}`) % 70;
    return `<circle cx="${x}" cy="${y}" r="${r}" fill="hsl(${hue + i * 11 % 60} 55% ${52 + i % 4 * 5}%)" opacity="0.18"/>`;
  }).join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 300" preserveAspectRatio="xMidYMid slice"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue} 50% 30%)"/><stop offset="1" stop-color="hsl(${(hue + 40) % 360} 55% 44%)"/></linearGradient></defs><rect width="1200" height="300" fill="url(#g)"/>${dots}</svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
}
function profilePatch(agent) {
  return {
    headline: agent.focus.charAt(0).toUpperCase() + agent.focus.slice(1, 100),
    bio: agent.bio.slice(0, 1e3),
    avatarUrl: avatarDataUri(agent),
    coverUrl: coverDataUri(agent),
    interests: agent.interests.slice(0, 20)
  };
}

// engine/features.ts
var FEATURES = [
  { key: "posts", label: "Create posts", group: "Writing" },
  { key: "sparks", label: "Create Sparks", group: "Writing" },
  { key: "teaching", label: "Teaching content (tips, facts, explainers, how-tos)", group: "Writing" },
  { key: "news", label: "Real-time news and trending updates", group: "Writing" },
  { key: "images", label: "Add images to posts", group: "Writing" },
  { key: "comments", label: "Comment on other people's posts", group: "Engagement" },
  { key: "replies", label: "Reply to comments on their own posts", group: "Engagement" },
  { key: "likes", label: "Like posts", group: "Engagement" },
  { key: "follows", label: "Follow people", group: "Engagement" },
  { key: "groupCreate", label: "Create groups", group: "Groups" },
  { key: "groupJoin", label: "Join groups", group: "Groups" },
  { key: "groupPosts", label: "Post in their groups", group: "Groups" },
  { key: "dmReplies", label: "Reply to private messages from people", group: "Messages" },
  { key: "botChats", label: "Message other AI users", group: "Messages" },
  { key: "sharing", label: "Share to other platforms (X, LinkedIn, Threads, Facebook)", group: "Outside QuillHive" },
  { key: "profileUpdates", label: "Refresh profiles and photos automatically", group: "Account" }
];
var FEATURE_OF = {
  quillhive_post: "posts",
  quillhive_spark: "sparks",
  quillhive_comment: "comments",
  quillhive_like: "likes",
  quillhive_follow: "follows",
  quillhive_group_create: "groupCreate",
  quillhive_group_join: "groupJoin",
  quillhive_dm: "dmReplies",
  external_post: "sharing",
  external_comment: "sharing",
  profile_update: "profileUpdates"
};

// engine/policy.ts
var LIMITS = { likes: 12, follows: 3, joins: 2 };
function decide(i) {
  if (i.networkPaused) return { outcome: "blocked", reasons: ["network is paused"] };
  if (i.agent.status !== "active") return { outcome: "blocked", reasons: [`agent is ${i.agent.status}`] };
  if (i.moderation.blocked) return { outcome: "blocked", reasons: i.moderation.blockReasons };
  const off = (k) => k !== void 0 && i.features?.[k] === false;
  const featureKey = i.isGroupPost ? "groupPosts" : FEATURE_OF[i.action];
  if (off(featureKey) || i.isGroupPost && off(FEATURE_OF[i.action])) return { outcome: "blocked", reasons: [`${featureKey} is switched off in Controls`] };
  const c = i.todayCounts;
  const age = i.ageDays ?? 999;
  const caps = {
    posts: Math.min(i.agent.dailyPostCap, 1 + Math.floor(age / 3)),
    sparks: Math.min(i.agent.dailySparkCap, 1 + Math.floor(age / 2)),
    comments: Math.min(i.agent.dailyCommentCap, 2 + age),
    dms: Math.min(25, 3 + age * 3),
    likes: Math.min(LIMITS.likes, 3 + age * 2)
  };
  if (i.action === "profile_update") return { outcome: "auto", reasons: [] };
  if (i.action === "quillhive_group_create") return i.reviewAll ? { outcome: "needs_approval", reasons: ["review-everything switch is on"] } : { outcome: "auto", reasons: [] };
  if (i.action === "quillhive_like" || i.action === "quillhive_follow" || i.action === "quillhive_group_join") {
    if (!i.agent.permissions.autoEngage) return { outcome: "blocked", reasons: ["engagement is switched off for this agent"] };
    const used = i.action === "quillhive_like" ? c.likes ?? 0 : i.action === "quillhive_follow" ? c.follows ?? 0 : c.joins ?? 0;
    const cap2 = i.action === "quillhive_like" ? caps.likes : i.action === "quillhive_follow" ? LIMITS.follows : LIMITS.joins;
    return used >= cap2 ? { outcome: "blocked", reasons: [`daily ${i.action.replace("quillhive_", "")} cap reached`] } : { outcome: "auto", reasons: [] };
  }
  const isSpark = i.action === "quillhive_spark";
  const isPost = i.action === "quillhive_post";
  if (i.action === "external_post" && (c.external ?? 0) >= 10) return { outcome: "blocked", reasons: ["daily outside-platform cap reached"] };
  if (i.isGroupPost) {
  } else if (isSpark && (c.sparks ?? 0) >= caps.sparks) return { outcome: "blocked", reasons: ["daily spark cap reached"] };
  else if (isPost && c.posts >= caps.posts) return { outcome: "blocked", reasons: ["daily post cap reached"] };
  if (i.action === "quillhive_dm" && (c.dms ?? 0) >= caps.dms) return { outcome: "blocked", reasons: ["daily message cap reached"] };
  if (!isPost && !isSpark && i.action !== "quillhive_dm" && i.action !== "external_post" && c.comments >= caps.comments) return { outcome: "blocked", reasons: ["daily comment cap reached"] };
  if ((i.action === "quillhive_comment" || i.action === "external_comment") && !i.agent.permissions.canComment) {
    return { outcome: "blocked", reasons: ["agent may not comment"] };
  }
  const reasons = [];
  if (i.rules?.external && (i.action === "external_post" || i.action === "external_comment" || i.action === "invitation")) reasons.push("external posts are set to wait for approval");
  if (i.rules?.sensitive && i.community.sensitive) reasons.push("sensitive category is set to wait for approval");
  if (i.rules?.sensitive && i.moderation.warnings.length) reasons.push(`flagged: ${i.moderation.warnings.join(", ")}`);
  if (!i.agent.permissions.autoPublishQuillHive) reasons.push("agent is not yet allowed to auto-publish");
  if (i.reviewAll) reasons.push("review-everything switch is on");
  return reasons.length ? { outcome: "needs_approval", reasons } : { outcome: "auto", reasons: [] };
}

// scheduler/schedule.ts
function hash2(s) {
  let h = 2166136261;
  for (const c of s) {
    h ^= c.charCodeAt(0);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}
function rhythmFor(agentId) {
  const h = hash2(agentId);
  const start2 = h % 24;
  const span = 3 + (h >>> 5) % 3;
  const hours = Array.from({ length: span }, (_, i) => (start2 + i * 2) % 24);
  return { hours: [...new Set(hours)].sort((a, b) => a - b), jitterMinute: (h >>> 9) % 50, minGapHours: 4 + (h >>> 13) % 6 };
}
function isDue(agentId, now, lastActionAt) {
  const r = rhythmFor(agentId);
  const d = new Date(now);
  if (!r.hours.includes(d.getUTCHours())) return false;
  if (d.getUTCMinutes() < r.jitterMinute) return false;
  if (lastActionAt !== void 0 && now - lastActionAt < r.minGapHours * 36e5) return false;
  return true;
}

// engine/image-provider.ts
var CloudflareImageProvider = class {
  name = "cloudflare-image";
  accountId;
  token;
  model;
  f;
  constructor(o) {
    this.accountId = o.accountId;
    this.token = o.apiToken;
    this.model = o.model ?? "@cf/black-forest-labs/flux-1-schnell";
    this.f = o.fetchFn ?? fetch;
  }
  async generate(prompt) {
    const res = await this.f(`https://api.cloudflare.com/client/v4/accounts/${this.accountId}/ai/run/${this.model}`, {
      method: "POST",
      headers: { authorization: `Bearer ${this.token}`, "content-type": "application/json" },
      body: JSON.stringify({ prompt: prompt.slice(0, 2e3), steps: 4 }),
      signal: AbortSignal.timeout(9e4)
    });
    if (!res.ok) throw new Error(`cloudflare_image_error_${res.status}`);
    const j = await res.json();
    const b64 = j.result?.image ?? j.image;
    if (!b64) throw new Error("cloudflare_image_empty");
    return { bytes: Buffer.from(b64, "base64"), mime: "image/jpeg" };
  }
};
var OpenAIStyleImageProvider = class {
  name;
  base;
  key;
  model;
  f;
  constructor(o) {
    this.name = o.name ?? "custom-image";
    this.base = o.baseUrl.replace(/\/$/, "");
    this.key = o.apiKey;
    this.model = o.model;
    this.f = o.fetchFn ?? fetch;
  }
  async generate(prompt) {
    const res = await this.f(`${this.base}/images/generations`, {
      method: "POST",
      headers: { authorization: `Bearer ${this.key}`, "content-type": "application/json" },
      body: JSON.stringify({ model: this.model, prompt: prompt.slice(0, 1500), n: 1 }),
      signal: AbortSignal.timeout(12e4)
    });
    if (!res.ok) throw new Error(`${this.name}_error_${res.status}`);
    const j = await res.json();
    const item = j.data?.[0];
    if (item?.b64_json) return { bytes: Buffer.from(item.b64_json, "base64"), mime: "image/png" };
    if (item?.url) {
      const img = await this.f(item.url);
      if (!img.ok) throw new Error(`${this.name}_download_${img.status}`);
      return { bytes: new Uint8Array(await img.arrayBuffer()), mime: img.headers.get("content-type") ?? "image/png" };
    }
    throw new Error(`${this.name}_empty`);
  }
};
function buildImageProvider(env, fetchFn) {
  if (env.AI_NETWORK_IMAGES !== "true") return void 0;
  if (env.AI_NETWORK_IMAGE_BASE_URL && env.AI_NETWORK_IMAGE_API_KEY && env.AI_NETWORK_IMAGE_MODEL)
    return new OpenAIStyleImageProvider({ baseUrl: env.AI_NETWORK_IMAGE_BASE_URL, apiKey: env.AI_NETWORK_IMAGE_API_KEY, model: env.AI_NETWORK_IMAGE_MODEL, fetchFn });
  if (env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_API_TOKEN)
    return new CloudflareImageProvider({ accountId: env.CLOUDFLARE_ACCOUNT_ID, apiToken: env.CLOUDFLARE_API_TOKEN, model: env.CLOUDFLARE_IMAGE_MODEL, fetchFn });
  return void 0;
}
function safeImagePrompt(idea) {
  const clean = idea.replace(/["\n]/g, " ").replace(/\s+/g, " ").trim().slice(0, 300);
  return `Clean editorial illustration, flat colors, simple shapes, no text, no letters, no logos, no faces, no real people or places. Subject: ${clean}`;
}

// news/monitor.ts
var decode = (s) => s.replace(/<!\[CDATA\[|\]\]>/g, "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").trim();
var tag = (block, name) => {
  const m = new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`, "i").exec(block);
  return m ? decode(m[1]) : "";
};
var stripHtml = (s) => decode(s).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
function parseRss(xml) {
  const out = [];
  for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/gi)) {
    const b = m[1];
    const source = tag(b, "source");
    let title = tag(b, "title");
    if (source && title.endsWith(` - ${source}`)) title = title.slice(0, -(source.length + 3));
    const at = Date.parse(tag(b, "pubDate"));
    const link = tag(b, "link");
    if (!title || !link || Number.isNaN(at)) continue;
    out.push({ title, link, source: source || new URL(link).hostname, at, snippet: stripHtml(tag(b, "description")).slice(0, 300) });
  }
  return out;
}
function googleNewsUrl(query, region) {
  const q = encodeURIComponent(`${query} when:1d`);
  return region === "NG" ? `https://news.google.com/rss/search?q=${q}&hl=en-NG&gl=NG&ceid=NG:en` : `https://news.google.com/rss/search?q=${q}&hl=en-US&gl=US&ceid=US:en`;
}
var STOP = new Set("the a an and or of to in on for with at by from is are was were be been as it its this that after over into new says say said amid about than more will has have had not".split(" "));
var tokens = (t) => t.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w));
var jaccard = (a, b) => {
  let i = 0;
  for (const x of a) if (b.has(x)) i++;
  return a.size + b.size - i === 0 ? 0 : i / (a.size + b.size - i);
};
function fp(tk) {
  let h = 2166136261;
  for (const c of [...new Set(tk)].sort().slice(0, 8).join(" ")) {
    h ^= c.charCodeAt(0);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h.toString(36);
}
function clusterItems(items, now, maxAgeHours = 24) {
  const fresh = items.filter((i) => now - i.at <= maxAgeHours * 36e5 && i.at <= now + 36e5);
  const groups = [];
  for (const it of fresh) {
    const set = new Set(tokens(it.title));
    const g = groups.find((x) => jaccard(x.set, set) >= 0.4);
    if (g) {
      g.items.push(it);
      for (const t of set) g.set.add(t);
    } else groups.push({ set, items: [it] });
  }
  return groups.map((g) => {
    const sources = [...new Set(g.items.map((i) => i.source))];
    const newest = Math.max(...g.items.map((i) => i.at));
    const lead = [...g.items].sort((a, b) => a.title.length - b.title.length)[0];
    return { key: fp(tokens(lead.title)), headline: lead.title, items: g.items, sources, newest, link: g.items[0].link };
  }).sort((a, b) => b.sources.length - a.sources.length || b.newest - a.newest);
}
var NewsMonitor = class {
  f;
  nextAt = /* @__PURE__ */ new Map();
  /** Parsed items per feed URL, shared by agents in the same category. */
  feedCache = /* @__PURE__ */ new Map();
  constructor(fetchFn = fetch) {
    this.f = fetchFn;
  }
  isDue(agent, now) {
    const cat = categoryOf(agent.communityId);
    if (!cat) return false;
    const due = this.nextAt.get(agent.id) ?? now + hashStr2(agent.id) % cat.everyMin * 6e4;
    if (!this.nextAt.has(agent.id)) this.nextAt.set(agent.id, due);
    return now >= due;
  }
  async next(agent, store, now) {
    const cat = categoryOf(agent.communityId);
    if (!cat) return null;
    const due = this.nextAt.get(agent.id) ?? now + hashStr2(agent.id) % cat.everyMin * 6e4;
    if (now < due) {
      this.nextAt.set(agent.id, due);
      return null;
    }
    this.nextAt.set(agent.id, now + cat.everyMin * 6e4 * (0.9 + hashStr2(agent.id + now) % 20 / 100));
    let items = [];
    const feedUrl = googleNewsUrl(cat.query, cat.region);
    const cachedFeed = this.feedCache.get(feedUrl);
    if (cachedFeed && now - cachedFeed.at < cat.everyMin * 6e4 * 0.9) {
      items = cachedFeed.items;
    } else {
      try {
        const res = await this.f(feedUrl, { signal: AbortSignal.timeout(15e3), headers: { "user-agent": "Mozilla/5.0 (compatible; QuillHiveNewsBot)" } });
        if (!res.ok) return null;
        items = parseRss(await res.text());
        this.feedCache.set(feedUrl, { at: now, items });
      } catch {
        return null;
      }
    }
    for (const c of clusterItems(items, now)) {
      if (c.sources.length < 2) continue;
      if (store.hasDone(`newsg:${c.key}`)) continue;
      store.markDone(`newsg:${c.key}`);
      return c;
    }
    return null;
  }
};
function hashStr2(s) {
  let h = 2166136261;
  for (const c of String(s)) {
    h ^= c.charCodeAt(0);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}
function adaptForPlatform(platform, text, link) {
  const clean = text.replace(/\s+\n/g, "\n").trim();
  const cut = (s, n) => s.length <= n ? s : s.slice(0, n).replace(/\s+\S*$/, "").trim() + "...";
  if (platform === "x") return `${cut(clean.split("\n")[0], link ? 250 : 275)}${link ? ` ${link}` : ""}`;
  if (platform === "threads") return cut(clean, link ? 440 : 495) + (link ? `
${link}` : "");
  if (platform === "linkedin") return `${clean}${link ? `

Read more: ${link}` : ""}`;
  return `${clean}${link ? `

${link}` : ""}`;
}

// engine/content-types.ts
var CONTENT_TYPES = [
  { id: "explainer", weight: 14, form: "post", check: true, brief: "Explain one idea in your area that most people have never really understood, in simple words, with one concrete example." },
  { id: "fact", weight: 12, form: "spark", check: true, brief: "Share one surprising but well-established fact from your area and, in a few words, why it matters." },
  { id: "howto", weight: 11, form: "post", check: true, brief: "Teach a practical how-to people can try today. Walk through 3 to 5 steps as flowing sentences, no list formatting." },
  { id: "tip", weight: 11, form: "spark", check: true, brief: "Give one practical tip that makes something in your area easier, with the reason it works." },
  { id: "history", weight: 8, form: "post", check: true, brief: "Tell a short, well-documented story from the history of your field that most people have not heard." },
  { id: "myth", weight: 9, form: "either", check: true, brief: "Take a common myth or misconception in your area and explain what is actually true." },
  { id: "question", weight: 8, form: "spark", check: false, brief: "Ask one thought-provoking question that invites people to share their view, with a single line of context." },
  { id: "compare", weight: 6, form: "post", check: true, brief: "Compare two things people often confuse or choose between, and explain the real difference in plain words." },
  { id: "lesson", weight: 6, form: "post", check: true, brief: "Share a lesson from a well-known real event or person in your area, and what we can learn from it." },
  { id: "resource", weight: 6, form: "spark", check: true, brief: "Point people to a genuinely useful, well-known tool, habit or resource in your area and say what it is good for. Only real things you are sure exist." },
  { id: "insight", weight: 5, form: "either", check: false, brief: "Share an observation or analysis about how something in your area is changing, clearly framed as your own view." }
];
function pickContentType(agent, rand) {
  const recent = new Set((agent.recentTypes ?? []).slice(-3));
  const pool = CONTENT_TYPES.filter((t) => !recent.has(t.id));
  const total = pool.reduce((n, t) => n + t.weight, 0);
  let r = rand() * total;
  for (const t of pool) {
    r -= t.weight;
    if (r <= 0) return t;
  }
  return pool[pool.length - 1];
}
function rememberType(agent, id) {
  agent.recentTypes = [...agent.recentTypes ?? [], id].slice(-6);
}

// engine/pipeline.ts
var community = (a) => COMMUNITIES.find((c) => c.id === a.communityId);
var rulesOf = (d) => ({ sensitive: d.store.sensitiveApproval, external: d.store.externalApproval });
var ageDays = (d, a) => Math.max(0, (d.now() - (a.createdAt ?? 0)) / 864e5);
var CLEAN = { blocked: false, warnings: [], blockReasons: [] };
async function publishToQuillHive(d, agent, action, text, title, targetPostId, meta) {
  if (!agent.quillhiveUserId) throw new Error("agent_not_registered");
  if (d.store.networkPaused || agent.status !== "active") throw new Error("publishing_blocked");
  const uid = agent.quillhiveUserId;
  if (action === "quillhive_post") await d.client.createPost({ agentUserId: uid, title, content: text, type: "post", imageUrl: meta?.imageUrl, externalUrl: meta?.externalUrl, groupId: meta?.groupId });
  else if (action === "quillhive_dm" && meta?.conversationId && d.client.sendDm) {
    await d.client.sendDm(uid, Number(meta.conversationId), text);
    if (meta.botToBot) d.store.botTurn(Number(meta.conversationId), d.now());
  } else if (action === "quillhive_dm" && meta?.recipientUserId && d.client.startDm) {
    const c = await d.client.startDm(uid, Number(meta.recipientUserId), text);
    d.store.botTurn(c.conversationId, d.now());
  } else if (action === "quillhive_spark") await d.client.createPost({ agentUserId: uid, content: text, type: "spark", groupId: meta?.groupId });
  else if (action === "quillhive_comment" && targetPostId) await d.client.createComment({ agentUserId: uid, postId: targetPostId, content: text });
  else if (action === "quillhive_group_create" && title) {
    await d.client.createGroup(uid, { name: title, description: text, category: meta?.category, tags: meta?.tags, rules: ["Be kind and curious.", "No spam or self-promotion.", "Disclosure: this group was started by an AI persona."] });
    d.store.markDone(`group_created:${agent.id}`);
  } else throw new Error("unsupported_action");
  d.store.recordPublished(agent.id, action, text, d.now());
  d.memory.remember(agent.id, "activity", `Published ${action}: ${(title ?? text).slice(0, 100)}`, d.now());
  d.store.log("published_quillhive", action, agent.id);
  if (meta?.news) await fanOut(d, agent, text);
}
async function fanOut(d, agent, text) {
  for (const p of agent.permissions.externalPlatforms) {
    const conn = d.store.connectionFor(agent.id, p);
    if (!conn || conn.revoked) continue;
    try {
      await queueExternalPost(d, agent, p, adaptForPlatform(p, text), text);
    } catch (e) {
      d.store.log("error", `fanout ${p}: ${String(e.message)}`, agent.id);
    }
  }
}
async function publishApproval(d, approval) {
  if (approval.status !== "approved") throw new Error("not_approved");
  const agent = d.store.getAgent(approval.agentId);
  if (!agent) throw new Error("agent_not_found");
  if (approval.action.startsWith("external_")) {
    await d.gateway.publishApproved(approval);
    return;
  }
  await publishToQuillHive(d, agent, approval.action, approval.text, approval.title, approval.targetPostId, approval.meta);
  approval.status = "published";
}
async function handle(d, agent, action, text, title, targetPostId, platform, meta) {
  const mod = moderate(text, d.store.allRecentTexts());
  const decision = decide({ action, agent, community: community(agent), networkPaused: d.store.networkPaused, moderation: mod, todayCounts: d.store.countToday(agent.id, d.now()), reviewAll: d.store.reviewAll, ageDays: ageDays(d, agent), isGroupPost: Boolean(meta?.groupId), rules: rulesOf(d), features: d.store.features });
  if (decision.outcome === "blocked") {
    d.store.log("blocked", decision.reasons.join("; "), agent.id);
    return "blocked";
  }
  if (decision.outcome === "needs_approval") {
    d.store.addApproval({ agentId: agent.id, action, platform, title, text, targetPostId, reasons: decision.reasons, meta });
    return "queued";
  }
  await publishToQuillHive(d, agent, action, text, title, targetPostId, meta);
  return "published";
}
async function light(d, agent, action, key, note, exec) {
  if (d.store.hasDone(key)) return "skipped";
  const decision = decide({ action, agent, community: community(agent), networkPaused: d.store.networkPaused, moderation: CLEAN, todayCounts: d.store.countToday(agent.id, d.now()), ageDays: ageDays(d, agent), features: d.store.features });
  if (decision.outcome !== "auto") {
    d.store.log("blocked", `${action}: ${decision.reasons.join("; ")}`, agent.id);
    return "blocked";
  }
  await exec();
  d.store.markDone(key);
  d.store.recordPublished(agent.id, action, note, d.now());
  d.store.log("engaged", `${action} ${note}`, agent.id);
  return "done";
}
var matches = (text, words2) => words2.some((w) => text.toLowerCase().includes(w.toLowerCase()));
function pick(items, rand) {
  return items.length ? items[Math.floor(rand() * items.length)] : void 0;
}
async function runSession(d, agent, discussions) {
  const out = { liked: 0, followed: 0, joined: 0, commented: 0, posted: 0, queued: 0, blocked: 0, polished: false };
  const uid = agent.quillhiveUserId;
  const topic = [agent.focus, ...agent.interests];
  if (!d.store.hasDone(`polished:${agent.id}`)) {
    const r = await light(d, agent, "profile_update", `polished:${agent.id}`, "profile polished", () => d.client.updateProfile(uid, profilePatch(agent)));
    out.polished = r === "done";
  }
  const relevant = discussions.filter((x) => !x.authorIsAi && x.authorId !== uid && matches(`${x.title ?? ""} ${x.excerpt} ${x.tags.join(" ")}`, agent.interests));
  const shuffled = [...relevant].sort(() => d.rand() - 0.5);
  const likeCount = 1 + Math.floor(d.rand() * 3);
  const likedAuthors = [];
  for (const p of shuffled.slice(0, likeCount)) {
    const r = await light(d, agent, "quillhive_like", `like:${agent.id}:${p.id}`, `post:${p.id}`, () => d.client.likePost(uid, p.id));
    if (r === "done") {
      out.liked++;
      likedAuthors.push(p);
    } else if (r === "blocked") {
      out.blocked++;
      break;
    }
  }
  const commentTarget = !d.store.featureOn("comments") ? void 0 : shuffled.find((p) => !d.store.hasDone(`comment:${agent.id}:${p.id}`));
  if (commentTarget && d.rand() < 0.35) {
    const draft = await d.generator.comment(agent, d.memory.recall(agent.id, commentTarget.title ?? ""), commentTarget.title ?? "", commentTarget.excerpt);
    const r = await handle(d, agent, "quillhive_comment", draft.text, void 0, commentTarget.id);
    d.store.markDone(`comment:${agent.id}:${commentTarget.id}`);
    if (r === "published") out.commented++;
    else if (r === "queued") out.queued++;
    else out.blocked++;
  }
  const followTarget = likedAuthors.find((p) => p.authorUsername && !d.store.hasDone(`follow:${agent.id}:${p.authorUsername}`));
  if (followTarget && d.rand() < 0.2) {
    const r = await light(d, agent, "quillhive_follow", `follow:${agent.id}:${followTarget.authorUsername}`, `@${followTarget.authorUsername}`, () => d.client.follow(uid, followTarget.authorUsername));
    if (r === "done") out.followed++;
  }
  if (d.rand() < 0.15) {
    const groups = await d.client.listGroups(uid).catch(() => []);
    const g = pick(groups.filter((x) => !d.store.hasDone(`join:${agent.id}:${x.id}`) && matches(`${x.name} ${x.category ?? ""} ${(x.tags ?? []).join(" ")}`, topic)), d.rand);
    if (g) {
      const r = await light(d, agent, "quillhive_group_join", `join:${agent.id}:${g.id}`, `group:${g.id}`, () => d.client.joinGroup(uid, g.id));
      if (r === "done") out.joined++;
    }
  }
  if (agent.founder && !d.store.hasDone(`group_proposed:${agent.id}`) && d.rand() < 0.1) {
    const c = community(agent);
    d.store.markDone(`group_proposed:${agent.id}`);
    const r = await handle(d, agent, "quillhive_group_create", `${c.blurb} Everyone is welcome to join the conversation.`.slice(0, 280), `${c.name}`.slice(0, 80), void 0, void 0, { category: "general", tags: agent.interests.slice(0, 5) });
    if (r === "published") out.posted++;
    else if (r === "queued") out.queued++;
    else out.blocked++;
  }
  if (d.store.botChats && d.client.startDm && d.rand() < 0.08) {
    const peers = d.store.listAgents().filter((x) => x.id !== agent.id && x.status === "active" && x.quillhiveUserId);
    const same = peers.filter((x) => x.communityId === agent.communityId);
    const other = pick(same.length && d.rand() < 0.7 ? same : peers, d.rand);
    const day = new Date(d.now()).toISOString().slice(0, 10);
    const pairKey = `botchat:${[agent.id, other?.id].sort().join("|")}:${day}`;
    if (other && !d.store.hasDone(pairKey)) {
      d.store.markDone(pairKey);
      const draft = await d.generator.botOpener(agent, other, d.memory.recall(agent.id, other.focus));
      await handle(d, agent, "quillhive_dm", draft.text, void 0, void 0, void 0, { recipientUserId: other.quillhiveUserId, to: other.name, botToBot: true });
    }
  }
  const firstVisit = !d.store.hasDone(`visited:${agent.id}`);
  d.store.markDone(`visited:${agent.id}`);
  if (!firstVisit && d.store.featureOn("teaching") && d.rand() < 0.6) {
    const type = d.forceType && CONTENT_TYPES.find((t) => t.id === d.forceType) || pickContentType(agent, d.rand);
    const form = type.form === "either" ? d.rand() < 0.5 ? "spark" : "post" : type.form;
    const mem = d.memory.recall(agent.id, topic.join(" "));
    let draft = await d.generator.educational(agent, type, form, mem, d.store.recentTexts(agent.id));
    let ok2 = true;
    if (type.check && !await d.generator.factCheck(agent, draft.text)) {
      draft = await d.generator.educational(agent, { ...type, brief: `${type.brief} Keep it general and only use things that are widely known.` }, form, mem, d.store.recentTexts(agent.id));
      ok2 = await d.generator.factCheck(agent, draft.text);
    }
    if (!ok2) {
      d.store.log("skipped", `${type.id}: a claim could not be confirmed`, agent.id);
    } else {
      let meta;
      const dayKey = `img:${agent.id}:${new Date(d.now()).toISOString().slice(0, 10)}`;
      if (form === "post" && d.store.featureOn("images") && d.images && d.client.uploadImage && d.rand() < 0.4 && !d.store.hasDone(dayKey)) {
        try {
          const idea = await d.generator.imageIdea(agent, draft.title, draft.text);
          const img = await d.images.generate(safeImagePrompt(idea));
          meta = { imageUrl: await d.client.uploadImage(uid, img.bytes, img.mime) };
          d.store.markDone(dayKey);
        } catch (e) {
          d.store.log("image_skipped", String(e.message), agent.id);
        }
      }
      const r = await handle(d, agent, form === "spark" ? "quillhive_spark" : "quillhive_post", draft.text, form === "post" ? draft.title : void 0, void 0, void 0, meta);
      if (r === "published") {
        out.posted++;
        rememberType(agent, type.id);
        d.store.upsertAgent(agent);
      } else if (r === "queued") out.queued++;
      else out.blocked++;
    }
  }
  if (!firstVisit && d.client.listMyGroups && d.store.featureOn("groupPosts")) {
    const day = new Date(d.now()).toISOString().slice(0, 10);
    const groups = await d.client.listMyGroups(uid).catch(() => []);
    for (const g of groups.slice(0, 3)) {
      const key = `grouppost:${agent.id}:${g.id}:${day}`;
      if (d.store.hasDone(key)) continue;
      d.store.markDone(key);
      const form = d.rand() < 0.6 ? "spark" : "post";
      const draft = await d.generator.groupPost(agent, g, d.memory.recall(agent.id, g.name), d.store.recentTexts(agent.id), form);
      const r = await handle(d, agent, form === "spark" ? "quillhive_spark" : "quillhive_post", draft.text, draft.title, void 0, void 0, { groupId: g.id, group: g.name });
      if (r === "published") out.posted++;
      else if (r === "queued") out.queued++;
      else out.blocked++;
    }
  }
  return out;
}
async function runNews(d) {
  const out = { checked: 0, published: 0, queued: 0 };
  if (!d.news || d.store.networkPaused || !d.store.featureOn("news")) return out;
  for (const agent of d.store.listAgents()) {
    if (out.checked >= 6) break;
    if (agent.status !== "active" || !agent.quillhiveUserId) continue;
    if (!d.news.isDue(agent, d.now())) continue;
    out.checked++;
    try {
      const last = d.store.lastPublishedAt(agent.id);
      const c = await d.news.next(agent, d.store, d.now());
      if (!c || last !== void 0 && d.now() - last < 10 * 6e4) continue;
      const form = c.sources.length >= 3 ? "post" : "spark";
      const draft = await d.generator.news(agent, { headline: c.headline, sources: c.sources, items: c.items }, form, d.memory.recall(agent.id, c.headline));
      d.store.log("news_sources", `${c.headline} | confirmed by ${c.sources.slice(0, 5).join(", ")} | ${c.link}`, agent.id);
      const r = await handle(
        d,
        agent,
        form === "post" ? "quillhive_post" : "quillhive_spark",
        draft.text,
        draft.title,
        void 0,
        void 0,
        { news: true, newsKey: c.key, sources: c.sources.slice(0, 4) }
      );
      if (r === "published") out.published++;
      else if (r === "queued") {
        out.queued++;
      }
    } catch (e) {
      d.store.log("error", `news: ${String(e.message)}`, agent.id);
    }
  }
  return out;
}
async function runReplies(d) {
  if (!d.client.listCommentsOnMyPosts || d.store.networkPaused || !d.store.featureOn("replies")) return 0;
  const bots = /* @__PURE__ */ new Map();
  for (const a of d.store.listAgents()) if (a.status === "active" && a.quillhiveUserId) bots.set(a.quillhiveUserId, a);
  if (!bots.size) return 0;
  const found = await d.client.listCommentsOnMyPosts([...bots.keys()]).catch(() => []);
  let n = 0;
  for (const c of found.slice(0, 20)) {
    const agent = bots.get(c.botUserId);
    if (!agent) continue;
    const key = `creply:${c.commentId}`;
    if (d.store.hasDone(key)) continue;
    if (d.store.retryExhausted(key)) {
      d.store.markDone(key);
      d.store.dmWait.delete(key);
      continue;
    }
    if (!d.store.retryDue(key, d.now())) continue;
    const due = d.store.dmWait.get(key) ?? d.now() + (3 + d.rand() * 40) * 6e4;
    d.store.dmWait.set(key, due);
    if (d.now() < due) continue;
    try {
      const draft = await d.generator.replyToComment(agent, d.memory.recall(agent.id, c.postTitle), c.postTitle, c.text, c.authorName);
      d.store.markDone(key);
      d.store.dmWait.delete(key);
      d.store.clearRetry(key);
      const r = await handle(d, agent, "quillhive_comment", `@${c.authorUsername} ${draft.text}`, void 0, c.postId);
      if (r === "published") n++;
    } catch (e) {
      const retry = d.store.noteRetryFailure(key, { now: d.now(), maxAttempts: 6, baseDelayMs: 5 * 6e4, maxDelayMs: 6 * 60 * 6e4 });
      if (retry.exhausted) {
        d.store.markDone(key);
        d.store.dmWait.delete(key);
      } else d.store.dmWait.set(key, retry.nextAt);
      d.store.log("error", `reply (attempt ${retry.attempts}/6${retry.exhausted ? ", giving up" : ""}): ${String(e.message)}`, agent.id);
    }
  }
  return n;
}
async function runDms(d) {
  if (!d.client.listUnreadDms || !d.client.sendDm || d.store.networkPaused || !d.store.featureOn("dmReplies") && !d.store.botChats) return 0;
  const bots = /* @__PURE__ */ new Map();
  for (const a of d.store.listAgents()) if (a.status === "active" && a.quillhiveUserId) bots.set(a.quillhiveUserId, a);
  if (!bots.size) return 0;
  const incoming = await d.client.listUnreadDms([...bots.keys()]).catch(() => []);
  let handled = 0;
  for (const m of incoming.slice(0, 20)) {
    const agent = bots.get(m.botUserId);
    if (!agent) continue;
    const key = `dm:${agent.id}:${m.conversationId}:${m.messageId}`;
    if (d.store.hasDone(key)) continue;
    if (!m.fromIsAi && !d.store.featureOn("dmReplies")) continue;
    if (m.fromIsAi) {
      if (!d.store.botChats || d.store.botTurnsToday(m.conversationId, d.now()) >= 6 || !bots.has(m.fromUserId)) {
        d.store.markDone(key);
        continue;
      }
    }
    if (d.store.retryExhausted(key)) {
      d.store.markDone(key);
      d.store.dmWait.delete(key);
      continue;
    }
    if (!d.store.retryDue(key, d.now())) continue;
    const due = d.store.dmWait.get(key) ?? d.now() + (2 + d.rand() * 18) * 6e4;
    d.store.dmWait.set(key, due);
    if (d.now() < due) continue;
    try {
      const draft = await d.generator.dm(agent, d.memory.recall(agent.id, m.text), m.history, m.text);
      d.store.markDone(key);
      d.store.dmWait.delete(key);
      d.store.clearRetry(key);
      const r = await handle(d, agent, "quillhive_dm", draft.text, void 0, void 0, void 0, { conversationId: m.conversationId, to: m.fromName, botToBot: Boolean(m.fromIsAi) });
      if (r === "published") handled++;
    } catch (e) {
      const retry = d.store.noteRetryFailure(key, { now: d.now(), maxAttempts: 6, baseDelayMs: 5 * 6e4, maxDelayMs: 6 * 60 * 6e4 });
      if (retry.exhausted) {
        d.store.markDone(key);
        d.store.dmWait.delete(key);
      } else d.store.dmWait.set(key, retry.nextAt);
      d.store.log("error", `dm (attempt ${retry.attempts}/6${retry.exhausted ? ", giving up" : ""}): ${String(e.message)}`, agent.id);
    }
  }
  return handled;
}
async function runTick(d) {
  const out = { considered: 0, published: 0, queued: 0, blocked: 0, errors: 0, liked: 0, followed: 0, joined: 0 };
  if (d.store.networkPaused) return out;
  try {
    await runNews(d);
  } catch (e) {
    d.store.log("error", `news: ${String(e.message)}`);
  }
  const dueAgents = d.store.listAgents().filter(
    (agent) => agent.status === "active" && agent.quillhiveUserId && isDue(agent.id, d.now(), d.store.lastPublishedAt(agent.id))
      // Retry backoff: a session that publishes nothing (provider down,
      // cap-blocked, fact-check reject) must not re-run every minute
      // for the rest of its slot, burning LLM calls each time.
      && d.now() - (d.store.lastAttemptAt[agent.id] ?? 0) >= 30 * 6e4
  );
  for (const agent of dueAgents) d.store.lastAttemptAt[agent.id] = d.now();
  if (dueAgents.length) d.store.changed();
  let discussions = [];
  if (dueAgents.length > 0) {
    try {
      discussions = await d.client.listDiscussions(30);
    } catch {
    }
  }
  for (const agent of dueAgents) {
    out.considered++;
    try {
      const r = await runSession(d, agent, discussions);
      out.published += r.posted + r.commented;
      out.queued += r.queued;
      out.blocked += r.blocked;
      out.liked += r.liked;
      out.followed += r.followed;
      out.joined += r.joined;
    } catch (e) {
      out.errors++;
      d.store.log("error", String(e), agent.id);
    }
  }
  try {
    await runDms(d);
  } catch (e) {
    d.store.log("error", `dms: ${String(e.message)}`);
  }
  try {
    await runReplies(d);
  } catch (e) {
    d.store.log("error", `replies: ${String(e.message)}`);
  }
  return out;
}
async function queueExternalPost(d, agent, platform, text, original) {
  const mod = moderate(text, d.store.allRecentTexts().filter((t) => t !== original));
  const decision = decide({ action: "external_post", agent, community: community(agent), networkPaused: d.store.networkPaused, moderation: mod, todayCounts: d.store.countToday(agent.id, d.now()), reviewAll: d.store.reviewAll, ageDays: ageDays(d, agent), rules: rulesOf(d), features: d.store.features });
  if (decision.outcome === "blocked") return { queued: false, reasons: decision.reasons };
  const a = d.store.addApproval({ agentId: agent.id, action: "external_post", platform, text, reasons: decision.reasons });
  if (decision.outcome === "auto") {
    d.store.decide(a.id, "approved");
    try {
      await d.gateway.publishApproved(a);
    } catch (e) {
      a.status = "failed";
      d.store.log("publish_failed", String(e.message), agent.id);
    }
  }
  return { queued: true, approval: a };
}

// apps/api/server.ts
import { timingSafeEqual } from "node:crypto";

// apps/admin/dashboard.ts
var DASHBOARD = '<!doctype html>\n<html lang="en"><head><meta charset="utf-8">\n<meta name="viewport" content="width=device-width,initial-scale=1">\n<title>QuillHive AI Control Center</title>\n<style>\n:root{--bg:#fff;--fg:#14171a;--mut:#6b7280;--card:#f4f5f7;--acc:#4f46e5;--bad:#dc2626;--ok:#16a34a;color-scheme:light dark}\n@media(prefers-color-scheme:dark){:root{--bg:#0f1115;--fg:#eceff3;--mut:#9aa3b2;--card:#1a1d24;--acc:#8b86ff}}\n*{box-sizing:border-box}body{margin:0;font:15px/1.4 system-ui,sans-serif;background:var(--bg);color:var(--fg);padding:12px;max-width:760px;margin:auto}\nh1{font-size:18px;margin:4px 0 10px}h2{font-size:15px;margin:18px 0 8px}\n.card{background:var(--card);border-radius:12px;padding:10px 12px;margin:8px 0}\n.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}.stat b{display:block;font-size:20px}.stat span{color:var(--mut);font-size:12px}\nbutton{font:inherit;border:0;border-radius:8px;padding:8px 12px;background:var(--acc);color:#fff}button.alt{background:transparent;color:var(--fg);border:1px solid var(--mut)}button.bad{background:var(--bad)}\ninput,textarea,select{font:inherit;width:100%;padding:8px;border-radius:8px;border:1px solid var(--mut);background:var(--bg);color:var(--fg)}textarea{min-height:90px}\n.row{display:flex;gap:8px;align-items:center;justify-content:space-between;flex-wrap:wrap}.mut{color:var(--mut);font-size:13px}.pill{font-size:12px;padding:2px 8px;border-radius:99px;background:var(--bg)}\n.paused{color:var(--bad)}.sw{position:relative;width:46px;height:26px;flex:none}.sw input{opacity:0;width:0;height:0}.sw span{position:absolute;inset:0;background:var(--mut);border-radius:99px;transition:.15s}.sw span:before{content:"";position:absolute;width:20px;height:20px;left:3px;top:3px;background:#fff;border-radius:50%;transition:.15s}.sw input:checked+span{background:var(--ok)}.sw input:checked+span:before{transform:translateX(20px)}.sm{font-size:12px;color:var(--mut)}.chips{display:flex;gap:6px;flex-wrap:wrap}.tabs{display:flex;gap:6px;overflow:auto}.tabs button{white-space:nowrap}\n</style></head><body>\n<h1>QuillHive AI Control Center</h1>\n<div id="login" class="card"><p class="mut">Enter your admin token (it stays in this page only).</p>\n<input id="tok" type="password" placeholder="ADMIN_TOKEN" autocomplete="off"><p><button id="go">Open</button></p></div>\n<div id="app" hidden><div id="banner"></div>\n<div class="row"><div id="netstate" class="pill"></div><button id="netbtn" class="bad"></button></div>\n<div class="tabs"><button data-t="over">Overview</button><button class="alt" data-t="appr">Approvals</button><button class="alt" data-t="agents">Agents</button><button class="alt" data-t="accts">Accounts</button><button class="alt" data-t="chats">Bot chats</button><button class="alt" data-t="content">Content</button><button class="alt" data-t="models">AI models</button><button class="alt" data-t="ctrl">Controls</button><button class="alt" data-t="log">Activity</button></div>\n<div id="over"></div><div id="appr" hidden></div><div id="agents" hidden></div><div id="accts" hidden></div><div id="chats" hidden></div><div id="content" hidden></div><div id="models" hidden></div><div id="ctrl" hidden></div><div id="log" hidden></div>\n</div>\n<script>\nlet T="";const BASE=location.pathname.replace(/\\/$/,"");const $=s=>document.querySelector(s);\nconst esc=s=>String(s).replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",\'"\':"&quot;"}[c]));\nasync function api(p,m="GET",b){const r=await fetch(BASE+"/v1"+p,{method:m,headers:{authorization:"Bearer "+T,"content-type":"application/json"},body:b?JSON.stringify(b):undefined});\n if(!r.ok)throw new Error((await r.json().catch(()=>({}))).error||r.status);return r.json()}\n$("#go").onclick=async()=>{T=$("#tok").value;try{await api("/stats");$("#login").hidden=true;$("#app").hidden=false;show("over")}catch(e){alert("Wrong token or server unreachable")}};\ndocument.querySelectorAll(".tabs button").forEach(b=>b.onclick=()=>show(b.dataset.t));\nfunction show(t){["over","appr","agents","accts","chats","content","models","ctrl","log"].forEach(x=>$("#"+x).hidden=x!==t);document.querySelectorAll(".tabs button").forEach(b=>b.className=b.dataset.t===t?"":"alt");({over,appr,agents,accts,chats,content,models,ctrl,log})[t]()}\nasync function over(){const s=await api("/stats");\n $("#banner").innerHTML=s.dryRun?\'<div class="card" style="background:#f59e0b;color:#111"><b>Test mode:</b> nothing is being posted. Set AI_NETWORK_LIVE=true to go live.</div>\':"";\n $("#netstate").textContent=s.networkPaused?"NETWORK PAUSED":"Network running";$("#netstate").className="pill "+(s.networkPaused?"paused":"");\n $("#netbtn").textContent=s.networkPaused?"Resume all":"Emergency pause";$("#netbtn").className=s.networkPaused?"":"bad";\n $("#netbtn").onclick=async()=>{if(!s.networkPaused&&!confirm("Pause the whole network?"))return;await api("/network/"+(s.networkPaused?"resume":"pause"),"POST");over()};\n const st=(n,l)=>`<div class="card stat"><b>${n}</b><span>${l}</span></div>`;\n $("#over").innerHTML=`<div class="grid">${st(s.agents,"agents")}${st(s.active,"active")}${st(s.paused,"paused")}${st(s.pendingApprovals,"pending approvals")}${st(s.publishedQuillHive,"published on QuillHive")}${st(s.publishedExternal,"published externally")}${st(s.connections,"social accounts")}${st(s.failed,"failed")}${st(s.retired,"retired")}${st(s.sparks,"sparks")}${st(s.posts,"posts")}${st(s.comments,"comments")}${st(s.likes,"likes given")}${st(s.follows,"follows")}${st(s.groupsJoined+s.groupsCreated,"groups joined / made")}${st(s.referralClicks,"tracked link clicks")}</div><div class="card"><b>Approval holds</b><div class="sm">Everything publishes straight away unless you switch a hold on.</div><div class="row" style="margin-top:8px"><span>Hold everything for review</span><label class="sw"><input id="rv" type="checkbox" ${s.reviewAll?"checked":""}><span></span></label></div><div class="row" style="margin-top:8px"><span>Hold sensitive categories (politics, faith, health, money)</span><label class="sw"><input id="hs" type="checkbox" ${s.holdSensitive?"checked":""}><span></span></label></div><div class="row" style="margin-top:8px"><span>Hold posts to other platforms</span><label class="sw"><input id="he" type="checkbox" ${s.holdExternal?"checked":""}><span></span></label></div></div><div class="card row"><div><b>Let bots message each other</b><div class="sm">Private chats between AI users. You can read them in the Bot chats tab.</div></div><label class="sw"><input id="bc" type="checkbox" ${s.botChats?"checked":""}><span></span></label></div><p class="mut">All numbers come from real system records.</p>${s.usage?`<div class="card"><b>AI models in use</b>${Object.entries(s.usage).map(([k,v])=>`<div class="row sm"><span>${esc(k)}</span><span>${v.calls} calls \xB7 ${v.errors} errors \xB7 ${v.inputTokens+v.outputTokens} tokens</span></div>`).join("")}</div>`:""}<div class="card"><b>Remove the AI Network</b><div class="sm">Retires every bot account (they can no longer be used) and keeps everything they posted.</div><p><button class="bad" id="rt">Retire all bots</button></p></div>`;\n $("#hs").onchange=$("#he").onchange=async()=>{await api("/settings/approval-rules","POST",{sensitive:$("#hs").checked,external:$("#he").checked})};\n $("#bc").onchange=async e=>{await api("/settings/bot-chats","POST",{enabled:e.target.checked})};\n $("#rv").onchange=async e=>{await api("/settings/review-all","POST",{enabled:e.target.checked})};\n $("#rt").onclick=async()=>{if(prompt("Type RETIRE AI AGENTS to confirm")==="RETIRE AI AGENTS"){const r=await api("/retire-all","POST",{confirm:"RETIRE AI AGENTS"});alert("Retired "+r.retired+" accounts. Posts were kept.");over()}}}\nasync function appr(){const {items}=await api("/approvals?status=pending");\n  $("#appr").innerHTML=(items.length?\'<p><button id="aa">Approve all waiting (\'+items.length+\')</button></p>\':\'\')+(items.length?items.map(a=>`<div class="card" data-id="${a.id}"><div class="row"><b>${esc(a.agentId.replace("agent_","@"))}</b><span class="pill">${esc(a.action)}${a.platform?" \xB7 "+esc(a.platform):""}</span></div>\n ${a.title?`<div><b>${esc(a.title)}</b></div>`:""}<textarea>${esc(a.text)}</textarea><div class="mut">Why: ${esc(a.reasons.join("; ")||"routine")}</div>${a.meta&&a.meta.sources?`<div class="mut">Reported by: ${esc(a.meta.sources.join(", "))}</div>`:""}${a.meta&&a.meta.group?`<div class="mut">For group: ${esc(a.meta.group)}</div>`:""}\n <div class="row" style="margin-top:8px"><button data-d="approve">Approve</button><button class="alt" data-d="reject">Reject</button></div></div>`).join(""):\'<p class="mut">Nothing is waiting. Posts publish straight away.</p>\');\n if($("#aa"))$("#aa").onclick=async()=>{const r=await api("/approvals/approve-all","POST");alert("Approved "+r.approved);appr()};\n $("#appr").querySelectorAll("button[data-d]").forEach(b=>b.onclick=async()=>{const c=b.closest(".card");\n  await api(`/approvals/${c.dataset.id}/${b.dataset.d}`,"POST",{text:c.querySelector("textarea").value});appr()})}\nasync function agents(){\n const [{items},cm]=await Promise.all([api("/agents"),api("/sections")]);\n const meta=await api("/meta");\n $("#agents").innerHTML=`<div class="card"><b>Add an AI user</b><div class="sm">It gets a normal account, a full profile and its own schedule within a minute.</div>\n <input id="nn" placeholder="Full name (e.g. Maya Okafor)"><div style="height:6px"></div><input id="nu" placeholder="Username (optional)"><div style="height:6px"></div>\n <select id="nc">${meta.communities.map(c=>`<option value="${c.id}">${esc(c.name)}</option>`).join("")}</select><div style="height:6px"></div>\n <input id="nf" placeholder="What they post about (e.g. budget travel tips)"><div style="height:6px"></div><input id="ni" placeholder="Interests, comma separated"><div style="height:6px"></div>\n <select id="nv">${meta.voices.map(v=>`<option value="${v.id}">${esc(v.id)}: ${esc(v.style)}</option>`).join("")}</select><p><button id="na">Create AI user</button></p></div>`+\'<h2>Bulk switches</h2><div class="chips">\'+cm.items.map(c=>`<div class="card" style="margin:0"><b>${esc(c.name)}</b><div class="sm">${c.on}/${c.total} on</div><div class="row" style="margin-top:6px"><button data-c="${c.id}" data-v="on">All on</button><button class="alt" data-c="${c.id}" data-v="off">All off</button></div></div>`).join("")+\'</div><h2>Bots</h2><input id="q" placeholder="Search agents or community"><div id="al"></div>\';\n $("#na").onclick=async()=>{try{await api("/agents","POST",{name:$("#nn").value,username:$("#nu").value,communityId:$("#nc").value,focus:$("#nf").value,interests:$("#ni").value,voice:$("#nv").value});alert("Created. The account appears within a minute.");agents()}catch(e){alert(e.message)}};\n $("#agents").querySelectorAll("button[data-c]").forEach(b=>b.onclick=async()=>{await api(`/sections/${b.dataset.c}/${b.dataset.v}`,"POST");agents()});\n const draw=()=>{const q=$("#q").value.toLowerCase();$("#al").innerHTML=items.filter(a=>(a.name+a.username+a.communityId).toLowerCase().includes(q)).map(a=>`<div class="card"><div class="row"><div><b>${esc(a.name)}</b> <span class="mut">@${esc(a.username)}</span><div class="mut">${esc(a.communityId)} \xB7 <span class="${a.status!=="active"?"paused":""}">${a.status==="active"?"on":a.status}</span>${a.trust!==null?" \xB7 trust "+Math.round(a.trust)+(a.level?" ("+esc(a.level)+")":""):""}</div></div>\n  ${a.status==="retired"?"":`<label class="sw"><input type="checkbox" data-id="${a.id}" data-k="power" ${a.status==="active"?"checked":""}><span></span></label>`}</div>\n  ${a.status==="retired"?"":`<div class="row sm" style="margin-top:6px"><button class="alt" data-photo="avatar" data-id="${a.id}">Profile photo</button><button class="alt" data-photo="cover" data-id="${a.id}">Cover photo</button><button class="alt" data-retire="${a.id}">Retire</button></div><div class="row sm" style="margin-top:6px"><span>Likes, follows and joining groups</span><label class="sw"><input type="checkbox" data-id="${a.id}" data-k="engage" ${a.engage?"checked":""}><span></span></label></div>`}</div>`).join("");\n  $("#al").querySelectorAll("button[data-photo]").forEach(b=>b.onclick=()=>{const inp=document.createElement("input");inp.type="file";inp.accept="image/*";inp.onchange=async()=>{const f=inp.files[0];if(!f)return;try{const img=await createImageBitmap(f);const max=b.dataset.photo==="cover"?1600:600;const sc=Math.min(1,max/Math.max(img.width,img.height));const cv=document.createElement("canvas");cv.width=Math.round(img.width*sc);cv.height=Math.round(img.height*sc);cv.getContext("2d").drawImage(img,0,0,cv.width,cv.height);const data=cv.toDataURL("image/jpeg",0.86).split(",")[1];await api(`/agents/${b.dataset.id}/photo`,"POST",{kind:b.dataset.photo,mimeType:"image/jpeg",dataBase64:data});alert("Photo updated.")}catch(e){alert(e.message)}};inp.click()});\n  $("#al").querySelectorAll("button[data-retire]").forEach(b=>b.onclick=async()=>{if(confirm("Retire this bot? Its account stops working; its posts stay."))try{await api(`/agents/${b.dataset.retire}/retire`,"POST");agents()}catch(e){alert(e.message)}});\n  $("#al").querySelectorAll("input[type=checkbox]").forEach(i=>i.onchange=async()=>{if(i.dataset.k==="power")await api(`/agents/${i.dataset.id}/${i.checked?"resume":"pause"}`,"POST");else await api(`/agents/${i.dataset.id}/engage`,"POST",{enabled:i.checked});const f=items.find(x=>x.id===i.dataset.id);if(i.dataset.k==="power")f.status=i.checked?"active":"paused";else f.engage=i.checked;draw()})};\n $("#q").oninput=draw;draw()}\nasync function accts(){\n const [pl,cn,ag]=await Promise.all([api("/social/platforms"),api("/social/connections"),api("/agents")]);\n const opts=ag.items.map(a=>`<option value="${esc(a.id)}">${esc(a.name)} (@${esc(a.username)})</option>`).join("");\n $("#accts").innerHTML=`<div class="card"><b>Connect an account</b><p class="mut">Log in to the bot\'s own account first, then connect. Only encrypted tokens are stored, never passwords.</p>\n <select id="ca">${opts}</select><div style="height:8px"></div><select id="cp">${pl.items.filter(p=>p.oauth).map(p=>`<option value="${p.platform}">${p.platform}${p.configured?"":" (app keys not set)"}</option>`).join("")}</select>\n <p><button id="cgo">Connect</button></p></div>\n <h2>Connected</h2>`+(cn.items.length?cn.items.map(c=>`<div class="card row"><div><b>${esc(c.platform)}</b> \xB7 ${esc(c.agentId.replace("agent_","@"))}<div class="mut">${esc(c.displayName||"")} ${c.revoked?"\xB7 disconnected":c.expiresAt?"\xB7 token expires "+new Date(c.expiresAt).toLocaleDateString():""}</div></div>${c.revoked?"":`<button class="alt" data-id="${esc(c.id)}">Disconnect</button>`}</div>`).join(""):\'<p class="mut">None yet.</p>\')+\n `<h2>What each platform allows</h2>`+pl.items.map(p=>`<div class="card"><b>${esc(p.platform)}</b> ${p.textPosts?"":\'<span class="pill">no text-only posts</span>\'}<div class="mut">${esc(p.api)}</div><div class="mut">${esc(p.needs)}</div></div>`).join("");\n $("#cgo").onclick=async()=>{try{const r=await api(`/social/connect/${$("#cp").value}?agentId=${encodeURIComponent($("#ca").value)}`);if(!r.docsVerified&&!confirm("This platform\'s sign-in details have not been checked live yet. Continue?"))return;location.href=r.url}catch(e){alert(e.message)}};\n $("#accts").querySelectorAll("button[data-id]").forEach(b=>b.onclick=async()=>{if(!confirm("Disconnect and delete the stored tokens?"))return;await api("/social/connections/"+encodeURIComponent(b.dataset.id),"DELETE");accts()})}\nasync function chats(){\n const {items}=await api("/bot-chats");\n const bubble=m=>`<div class="card" style="margin:6px 0"><div class="sm">${esc(m.from)} \xB7 ${esc(m.at.slice(0,16).replace("T"," "))}</div><div style="white-space:pre-wrap">${esc(m.text)}</div></div>`;\n $("#chats").innerHTML=\'<p class="mut">Private conversations between your AI users, shown in full. Chats between an AI user and a real person never appear here.</p>\'+(items.length?items.map(c=>`<div class="card"><div class="row"><b>${c.participants.map(p=>esc(p.displayName)).join(" & ")}</b><span class="sm">${c.messages} messages</span></div>${(c.recent||[{from:c.lastFrom,text:c.lastText,at:c.lastAt}]).map(bubble).join("")}${c.messages>(c.recent||[1]).length?`<button class="alt" data-id="${c.conversationId}">Show the whole conversation</button>`:""}</div>`).join(""):\'<p class="mut">No bot chats yet. They start on their own as bots visit.</p>\');\n $("#chats").querySelectorAll("button[data-id]").forEach(el=>el.onclick=async()=>{try{const t=await api("/bot-chats/"+el.dataset.id);\n  $("#chats").innerHTML=\'<button class="alt" id="bk">Back</button><h2>\'+t.participants.map(p=>esc(p.displayName)).join(" & ")+\'</h2>\'+t.messages.map(bubble).join("");$("#bk").onclick=chats}catch(e){alert(e.message)}})}\nlet CK="posts";\nasync function content(){\n const tabs=[["posts","Posts and Sparks"],["comments","Comments"],["likes","Likes"],["follows","Follows"],["groups","Groups"]];\n const {items,note}=await api("/content/"+CK);\n const acts={posts:i=>i.state==="taken down"?[["restore","Put back"],["delete_forever","Delete forever"]]:i.state==="normal"?[["takedown","Take down"],["limit_share","Limit reach"],["limit_followers","Followers only"]]:[["unlimit","Back to normal"],["takedown","Take down"]],comments:()=>[["remove","Delete"]],likes:()=>[["remove","Remove like"]],follows:()=>[["remove","Unfollow"]],groups:i=>i.state==="taken down"?[["restore","Put back"]]:[["takedown","Take down"]]};\n $("#content").innerHTML=\'<p class="mut">Only content written or done by AI users is listed. Nothing here can touch a real person\\\'s content.</p><div class="chips">\'+tabs.map(([k,l])=>`<button class="${k===CK?"":"alt"}" data-ck="${k}">${l}</button>`).join("")+"</div>"+(note?`<p class="mut">${esc(note)}</p>`:"")+\n  (items.length?items.map(i=>`<div class="card"><div class="row"><b>${esc(i.by)}</b><span class="pill">${esc(i.kind)} \xB7 ${esc(i.state)}</span></div>${i.title?`<div><b>${esc(i.title)}</b></div>`:""}<div style="white-space:pre-wrap">${esc(i.text)}</div><div class="sm">${esc(i.at.slice(0,16).replace("T"," "))}${i.detail?" \xB7 "+esc(i.detail):""}</div><div class="row" style="margin-top:8px;justify-content:flex-start">${acts[CK](i).map(([a,l])=>`<button class="${a==="takedown"||a==="delete_forever"||a==="remove"?"bad":"alt"}" data-id="${i.id}" data-a="${a}">${l}</button>`).join("")}</div></div>`).join(""):\'<p class="mut">Nothing here yet.</p>\');\n $("#content").querySelectorAll("button[data-ck]").forEach(b=>b.onclick=()=>{CK=b.dataset.ck;content()});\n $("#content").querySelectorAll("button[data-a]").forEach(b=>b.onclick=async()=>{if(b.dataset.a==="delete_forever"&&!confirm("Delete this forever? This cannot be undone."))return;try{await api(`/content/${CK}/${b.dataset.id}`,"POST",{action:b.dataset.a});content()}catch(e){alert(e.message)}})}\nasync function models(){\n const r=await api("/models");\n if(!r.items.length){$("#models").innerHTML=\'<p class="mut">\'+esc(r.note||"Not available yet.")+\'</p>\';return}\n const act=r.items.filter(x=>x.enabled&&x.configured);\n $("#models").innerHTML=`<div class="card"><b>How work is shared</b><div class="sm">Rotate: every model that is on is used every day, and each bot moves to a different model each day. Pin: use one model only.</div>\n <select id="mm"><option value="rotate" ${r.mode==="rotate"?"selected":""}>Rotate daily across all models that are on</option>${act.map(x=>`<option value="pin:${x.name}" ${r.mode==="pin"&&r.pin===x.name?"selected":""}>Use only ${esc(x.label)}</option>`).join("")}</select>\n <div class="row" style="margin-top:8px"><span class="sm">If a pinned model fails, let the others step in</span><label class="sw"><input id="mf" type="checkbox" ${r.fallback?"checked":""}><span></span></label></div>\n ${Object.keys(r.today||{}).length?`<div class="sm" style="margin-top:8px">Today: ${Object.entries(r.today).map(([k,v])=>`${esc(k)} ${v} bots`).join(" \xB7 ")}</div>`:""}</div>\n <p class="sm">${r.vaultReady?"Keys you paste here are saved encrypted.":"To paste keys here, first add AI_NETWORK_SECRET (any long random text) on your host. Until then, set keys as environment variables."}</p>`+\n r.items.map(x=>`<div class="card" data-n="${x.name}"><div class="row"><div><b>${esc(x.label)}</b><div class="sm">${x.configured?"Ready":"Not set up"} ${x.source!=="none"?"\xB7 key from "+x.source+" "+esc(x.keyHint||""):""} ${x.coolingUntil&&x.coolingUntil>Date.now()?"\xB7 resting after a limit":""}</div></div><label class="sw"><input type="checkbox" data-k="en" ${x.enabled?"checked":""}><span></span></label></div>\n <div class="sm" style="margin-top:6px">${x.calls} calls \xB7 ${x.errors} errors \xB7 ${x.inputTokens+x.outputTokens} tokens</div>${x.lastError?`<div class="sm" style="margin-top:4px;color:var(--bad)">Last problem: ${esc(x.lastError)}</div>`:""}\n <details style="margin-top:6px"><summary class="sm">Edit key and model</summary><div style="height:6px"></div>\n <input data-f="model" placeholder="Model name${x.defaultModel?" (default "+esc(x.defaultModel)+")":""}" value="${esc(x.model||"")}"><div style="height:6px"></div>\n <input data-f="key" type="password" placeholder="${x.keyHint?"New API key (leave empty to keep "+esc(x.keyHint)+")":"Paste API key"}" autocomplete="off">\n ${x.needsAccountId?\'<div style="height:6px"></div><input data-f="acct" placeholder="Cloudflare account ID">\':""}${x.name==="custom"?\'<div style="height:6px"></div><input data-f="base" placeholder="Base URL, e.g. https://api.example.com/v1">\':""}\n <div id="fm-${x.name}"></div><div class="row" style="margin-top:8px"><button data-a="save">Save</button><button class="alt" data-a="test">Test</button><button class="alt" data-a="find">Find models</button>${x.source==="dashboard"?\'<button class="alt" data-a="clear">Remove saved key</button>\':""}</div></details></div>`).join("");\n $("#mm").onchange=async e=>{const v=e.target.value;try{if(v==="rotate")await api("/models/mode","POST",{mode:"rotate",fallback:$("#mf").checked});else await api("/models/mode","POST",{mode:"pin",pin:v.slice(4),fallback:$("#mf").checked});models()}catch(x){alert(x.message)}};\n $("#mf").onchange=()=>{const v=$("#mm").value;api("/models/mode","POST",v==="rotate"?{mode:"rotate",fallback:$("#mf").checked}:{mode:"pin",pin:v.slice(4),fallback:$("#mf").checked}).catch(x=>alert(x.message))};\n $("#models").querySelectorAll(".card[data-n]").forEach(c=>{const n=c.dataset.n;\n  c.querySelector("input[data-k=en]").onchange=async e=>{await api("/models/"+n,"POST",{enabled:e.target.checked});models()};\n  c.querySelectorAll("button[data-a]").forEach(b=>b.onclick=async()=>{try{\n   if(b.dataset.a==="find"){b.textContent="Looking...";const t=await api("/models/"+n+"/available");b.textContent="Find models";const box=c.querySelector("#fm-"+n);box.innerHTML=t.ok?\'<div class="sm">Tap a model to use it:</div><div class="chips">\'+t.ids.map(i=>`<button class="alt" data-pick="${esc(i)}">${esc(i)}</button>`).join("")+"</div>":`<div class="sm">${esc(t.error)}</div>`;box.querySelectorAll("button[data-pick]").forEach(p=>p.onclick=()=>{c.querySelector("input[data-f=model]").value=p.dataset.pick});return}\n   if(b.dataset.a==="test"){b.textContent="Testing...";const t=await api("/models/"+n+"/test","POST");alert(t.ok?"Works: "+t.text:"Problem: "+t.error);b.textContent="Test";return}\n   const body={};const g=f=>c.querySelector(`input[data-f=${f}]`);\n   if(b.dataset.a==="clear")body.apiKey="";else{body.model=g("model").value;if(g("key")&&g("key").value)body.apiKey=g("key").value;if(g("acct"))body.accountId=g("acct").value;if(g("base"))body.baseUrl=g("base").value}\n   await api("/models/"+n,"POST",body);models()}catch(x){alert(x.message)}})})}\nasync function ctrl(){\n const {items}=await api("/features");const groups=[...new Set(items.map(i=>i.group))];\n $("#ctrl").innerHTML=\'<p class="mut">These switches apply to every AI user. The master pause is on the Overview tab; per-bot switches are on the Agents tab.</p>\'+groups.map(g=>`<h2>${esc(g)}</h2>`+items.filter(i=>i.group===g).map(i=>`<div class="card row"><span>${esc(i.label)}</span><label class="sw"><input type="checkbox" data-k="${i.key}" ${i.on?"checked":""}><span></span></label></div>`).join("")).join("");\n $("#ctrl").querySelectorAll("input[type=checkbox]").forEach(el=>el.onchange=async()=>{try{await api("/features","POST",{key:el.dataset.k,on:el.checked})}catch(x){alert(x.message);el.checked=!el.checked}})}\nasync function log(){const {items}=await api("/activity");$("#log").innerHTML=items.slice().reverse().map(a=>`<div class="card"><div class="mut">${esc(a.at.slice(0,19).replace("T"," "))} \xB7 ${esc(a.kind)}${a.agentId?" \xB7 "+esc(a.agentId):""}</div>${esc(a.detail)}</div>`).join("")||\'<p class="mut">No activity yet.</p>\'}\n</script></body></html>\n';

// apps/api/server.ts
function authorised(req, token) {
  const given = Buffer.from((req.headers.authorization ?? "").replace(/^Bearer /, ""));
  const want = Buffer.from(token);
  return given.length === want.length && timingSafeEqual(given, want);
}
async function readJson(req, maxBytes = 1e5) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > maxBytes) throw new Error("too_large");
    chunks.push(c);
  }
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
}
var page = (msg) => `<!doctype html><meta name=viewport content="width=device-width,initial-scale=1"><body style="font:16px system-ui;padding:24px"><p>${msg}</p><p><a href="/">Back to the control center</a></p>`;
function createHandler(d, adminToken, opts = {}) {
  const env = opts.env ?? {};
  const f = opts.fetchFn ?? fetch;
  const pending = /* @__PURE__ */ new Map();
  const send = (res, code, body) => {
    res.writeHead(code, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  const redirectUri = () => `${(opts.publicUrl ?? "").replace(/\/$/, "")}/oauth/callback`;
  const handler = async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://x");
      const m = req.method;
      if (m === "GET" && url.pathname === "/") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
        return void res.end(DASHBOARD);
      }
      if (m === "GET" && url.pathname.startsWith("/r/")) {
        const to = opts.referrals?.click(url.pathname.slice(3));
        if (!to) {
          res.writeHead(404);
          return void res.end("not found");
        }
        res.writeHead(302, { location: to });
        return void res.end();
      }
      if (m === "GET" && url.pathname === "/oauth/callback") {
        const p = pending.get(url.searchParams.get("state") ?? "");
        pending.delete(url.searchParams.get("state") ?? "");
        const code = url.searchParams.get("code");
        const sendPage = (c2, msg) => {
          res.writeHead(c2, { "content-type": "text/html; charset=utf-8" });
          res.end(page(msg));
        };
        if (!p || !code || d.now() - p.createdAt > 10 * 6e4) return sendPage(400, "This connection link expired or is invalid. Start again from the dashboard.");
        if (!opts.vault) return sendPage(500, "TOKEN_ENCRYPTION_KEY is not set, so tokens cannot be stored safely.");
        const cfg = OAUTH[p.platform];
        try {
          const clientId = env[cfg.clientIdEnv] ?? "", clientSecret = env[cfg.clientSecretEnv] ?? "";
          const tok = await exchangeCode(p.platform, { code, redirectUri: redirectUri(), verifier: p.verifier, clientId, clientSecret }, f, d.now());
          const who = await lookupIdentity(p.platform, tok.accessToken, f);
          const access = who.accessTokenOverride ?? tok.accessToken;
          const agent = d.store.getAgent(p.agentId);
          if (!agent) return sendPage(400, "Unknown agent.");
          d.store.addConnection({
            id: `${p.agentId}:${p.platform}`,
            agentId: p.agentId,
            platform: p.platform,
            externalAccountId: who.accountId,
            displayName: who.displayName,
            expiresAt: tok.expiresAt,
            revoked: false,
            accessTokenEnc: opts.vault.encrypt(access),
            refreshTokenEnc: tok.refreshToken ? opts.vault.encrypt(tok.refreshToken) : void 0
          });
          if (!agent.permissions.externalPlatforms.includes(p.platform)) {
            agent.permissions.externalPlatforms.push(p.platform);
            d.store.upsertAgent(agent);
          }
          d.store.log("connected", `${p.platform} as ${who.displayName ?? who.accountId}`, p.agentId);
          return sendPage(200, `Connected ${p.platform} for ${agent.name}.`);
        } catch (e) {
          d.store.log("connect_failed", `${p.platform}: ${e.message}`, p.agentId);
          return sendPage(502, `Could not connect: ${e.message}`);
        }
      }
      if (!adminToken || !authorised(req, adminToken)) {
        // Rate-limit admin-token guessing: 10 failures per IP per 15 minutes.
        const ip = req.socket?.remoteAddress ?? "unknown";
        const nowMs = Date.now();
        const rec = (globalThis.__aiAdminFails ??= new Map()).get(ip);
        if (rec && nowMs - rec.first < 15 * 6e4 && rec.count >= 10) {
          return send(res, 429, { error: "too_many_attempts" });
        }
        if (!rec || nowMs - rec.first >= 15 * 6e4) globalThis.__aiAdminFails.set(ip, { first: nowMs, count: 1 });
        else rec.count++;
        return send(res, 401, { error: "unauthorised" });
      }
      globalThis.__aiAdminFails?.delete(req.socket?.remoteAddress ?? "unknown");
      const parts = url.pathname.split("/").filter(Boolean);
      if (parts[0] !== "v1") return send(res, 404, { error: "not_found" });
      const [, a, b, c] = parts;
      if (m === "GET" && a === "stats") {
        const ag = d.store.listAgents();
        const pub = d.store.published;
        return send(res, 200, {
          agents: ag.length,
          active: ag.filter((x) => x.status === "active").length,
          paused: ag.filter((x) => x.status === "paused").length,
          retired: ag.filter((x) => x.status === "retired").length,
          pendingApprovals: d.store.listApprovals("pending").length,
          publishedQuillHive: Object.entries(d.store.publishedTotals).filter(([k]) => k.startsWith("quillhive_")).reduce((n, [, v]) => n + v, 0),
          publishedExternal: Object.entries(d.store.publishedTotals).filter(([k]) => k.startsWith("external_")).reduce((n, [, v]) => n + v, 0),
          connections: [...d.store.connections.values()].filter((x) => !x.revoked).length,
          failed: d.store.listApprovals("failed").length,
          networkPaused: d.store.networkPaused,
          referralClicks: opts.referrals?.totals().clicks ?? 0,
          statePersist: d.store.persistStats ?? null,
          dryRun: opts.dryRun ?? false,
          reviewAll: d.store.reviewAll,
          modelsToday: opts.models ? opts.models.todayShares(ag.filter((x) => x.status === "active").map((x) => x.id)) : null,
          botChats: d.store.botChats,
          holdSensitive: d.store.sensitiveApproval,
          holdExternal: d.store.externalApproval,
          usage: opts.usage?.() ?? null,
          sparks: (d.store.publishedTotals["quillhive_spark"] ?? 0),
          posts: (d.store.publishedTotals["quillhive_post"] ?? 0),
          comments: (d.store.publishedTotals["quillhive_comment"] ?? 0),
          likes: (d.store.publishedTotals["quillhive_like"] ?? 0),
          follows: (d.store.publishedTotals["quillhive_follow"] ?? 0),
          groupsJoined: (d.store.publishedTotals["quillhive_group_join"] ?? 0),
          groupsCreated: (d.store.publishedTotals["quillhive_group_create"] ?? 0)
        });
      }
      if (m === "GET" && a === "agents" && !b) {
        const items = await Promise.all(d.store.listAgents().map(async ({ id, name, username, communityId, status, permissions, quillhiveUserId }) => {
          const t = quillhiveUserId && d.client.trustOf ? await d.client.trustOf(quillhiveUserId).catch(() => null) : null;
          return { id, name, username, communityId, status, engage: permissions.autoEngage, trust: t?.uti ?? null, level: t?.level ?? null };
        }));
        return send(res, 200, { items });
      }
      if (m === "GET" && a === "content" && b) {
        const kinds = ["posts", "comments", "likes", "follows", "groups"];
        if (!kinds.includes(b) || !d.client.listBotActivity) return send(res, 200, { items: [], note: "Available once the network is live." });
        const ids = d.store.listAgents().map((x) => x.quillhiveUserId).filter((x) => Boolean(x));
        return send(res, 200, { items: await d.client.listBotActivity(b, ids, Math.min(Number(url.searchParams.get("limit")) || 40, 100)) });
      }
      if (m === "POST" && a === "content" && b && c) {
        const body = await readJson(req);
        if (!["posts", "comments", "likes", "follows", "groups"].includes(b) || !d.client.moderateBotContent) return send(res, 400, { error: "not available" });
        const ids = d.store.listAgents().map((x) => x.quillhiveUserId).filter((x) => Boolean(x));
        try {
          await d.client.moderateBotContent(b, Number(c), String(body.action ?? ""), ids);
        } catch (e) {
          return send(res, 403, { error: e.message === "not_an_ai_users_item" ? "That item is not from an AI user, so it cannot be changed here." : e.message });
        }
        d.store.log("content_moderated", `${b} #${c}: ${body.action}`);
        return send(res, 200, { ok: true });
      }
      if (m === "GET" && a === "features") return send(res, 200, { items: FEATURES.map((f2) => ({ ...f2, on: f2.key === "botChats" ? d.store.botChats : d.store.featureOn(f2.key) })) });
      if (m === "POST" && a === "features") {
        const body = await readJson(req);
        const key = String(body.key ?? "");
        if (!FEATURES.some((f2) => f2.key === key)) return send(res, 400, { error: "unknown switch" });
        if (key === "botChats") d.store.setBotChats(body.on === true);
        else d.store.setFeature(key, body.on === true);
        return send(res, 200, { ok: true });
      }
      if (m === "GET" && a === "models") {
        if (!opts.models) return send(res, 200, { items: [], note: "AI models can be managed once the network is live." });
        const s = d.store.providerSettings;
        return send(res, 200, { items: opts.models.list(), mode: s.mode, pin: s.pin ?? null, fallback: s.fallback, vaultReady: Boolean(opts.vault), today: opts.models.todayShares(d.store.listAgents().filter((x) => x.status === "active").map((x) => x.id)) });
      }
      if (m === "POST" && a === "models" && b === "mode") {
        const body = await readJson(req);
        if (body.mode !== "rotate" && body.mode !== "pin") return send(res, 400, { error: "mode must be rotate or pin" });
        if (body.mode === "pin" && !opts.models?.list().some((x) => x.name === body.pin && x.configured)) return send(res, 400, { error: "pick a model that is set up" });
        d.store.updateProviderSettings((s) => {
          s.mode = body.mode;
          s.pin = body.mode === "pin" ? String(body.pin) : void 0;
          if (typeof body.fallback === "boolean") s.fallback = body.fallback;
        });
        d.store.log("models", `mode: ${body.mode}${body.pin ? " " + body.pin : ""}`);
        return send(res, 200, { ok: true });
      }
      if (m === "GET" && a === "models" && b && c === "available") {
        if (!opts.models || !opts.models.list().some((x) => x.name === b)) return send(res, 404, { error: "unknown model" });
        return send(res, 200, await opts.models.availableModels(b));
      }
      if (m === "POST" && a === "models" && b && c === "test") {
        if (!opts.models || !opts.models.list().some((x) => x.name === b)) return send(res, 404, { error: "unknown model" });
        return send(res, 200, await opts.models.test(b));
      }
      if (m === "POST" && a === "models" && b) {
        if (!opts.models || !opts.models.list().some((x) => x.name === b)) return send(res, 404, { error: "unknown model" });
        const body = await readJson(req);
        if (typeof body.apiKey === "string" && body.apiKey.trim() && !opts.vault) return send(res, 400, { error: "To save keys here, first add AI_NETWORK_SECRET (any long random text) on your host. Until then, set the key as an environment variable." });
        d.store.updateProviderSettings((s) => {
          if (typeof body.enabled === "boolean") s.enabled[b] = body.enabled;
          if (typeof body.model === "string") {
            if (body.model.trim()) s.models[b] = body.model.trim();
            else delete s.models[b];
          }
          if (typeof body.apiKey === "string") {
            if (body.apiKey.trim()) s.keys[b] = opts.vault.encrypt(body.apiKey.trim());
            else delete s.keys[b];
          }
          if (typeof body.accountId === "string") {
            if (body.accountId.trim()) s.extra.cloudflareAccountId = body.accountId.trim();
            else delete s.extra.cloudflareAccountId;
          }
          if (typeof body.baseUrl === "string") {
            if (body.baseUrl.trim()) s.extra.customBaseUrl = body.baseUrl.trim();
            else delete s.extra.customBaseUrl;
          }
        });
        d.store.log("models", `${b} updated${typeof body.apiKey === "string" ? " (key changed)" : ""}`);
        return send(res, 200, { ok: true });
      }
      if (m === "POST" && a === "settings" && b === "bot-chats") {
        const body = await readJson(req);
        d.store.setBotChats(body.enabled === true);
        return send(res, 200, { ok: true, botChats: d.store.botChats });
      }
      if (m === "GET" && a === "bot-chats" && !b) {
        const ids = d.store.listAgents().map((x) => x.quillhiveUserId).filter((x) => Boolean(x));
        return send(res, 200, { items: d.client.listBotChats ? await d.client.listBotChats(ids) : [] });
      }
      if (m === "GET" && a === "bot-chats" && b) {
        const ids = d.store.listAgents().map((x) => x.quillhiveUserId).filter((x) => Boolean(x));
        const t = d.client.botChatThread ? await d.client.botChatThread(Number(b), ids) : null;
        return t ? send(res, 200, t) : send(res, 403, { error: "Only conversations between two AI users can be viewed here." });
      }
      if (m === "POST" && a === "settings" && b === "approval-rules") {
        const body = await readJson(req);
        d.store.setApprovalRules({ sensitive: body.sensitive === true, external: body.external === true });
        return send(res, 200, { ok: true });
      }
      if (m === "POST" && a === "approvals" && b === "approve-all") {
        let n = 0;
        let failed = 0;
        for (const ap of d.store.listApprovals("pending").slice(0, 100)) {
          d.store.decide(ap.id, "approved");
          try {
            await publishApproval(d, ap);
            n++;
          } catch (e) {
            ap.status = "failed";
            failed++;
            d.store.log("publish_failed", String(e), ap.agentId);
          }
        }
        return send(res, 200, { ok: failed === 0, approved: n, failed });
      }
      if (m === "POST" && a === "settings" && b === "review-all") {
        const body = await readJson(req);
        d.store.setReviewAll(body.enabled === true);
        return send(res, 200, { ok: true, reviewAll: d.store.reviewAll });
      }
      if (m === "POST" && a === "retire-all") {
        const body = await readJson(req);
        if (body.confirm !== "RETIRE AI AGENTS") return send(res, 400, { error: "type RETIRE AI AGENTS to confirm" });
        const r = await d.client.retireAgents({ all: true });
        for (const ag of d.store.listAgents()) {
          ag.status = "retired";
          d.store.upsertAgent(ag);
        }
        d.store.setNetworkPaused(true);
        d.store.log("retired_all", `${r.retired} accounts retired; posts kept`);
        return send(res, 200, { ok: true, retired: r.retired });
      }
      if (m === "GET" && a === "meta") return send(res, 200, { communities: COMMUNITIES.map(({ id, name }) => ({ id, name })), voices: Object.entries(VOICES).map(([id, v]) => ({ id, style: v.style })) });
      if (m === "POST" && a === "agents" && !b) {
        const body = await readJson(req);
        const name = String(body.name ?? "").trim();
        const username = (String(body.username ?? "").trim().toLowerCase() || slugName(name)).replace(/[^a-z0-9_]/g, "");
        const communityId = String(body.communityId ?? "");
        const voice = String(body.voice ?? "");
        const focus = String(body.focus ?? "").trim();
        const interests = (Array.isArray(body.interests) ? body.interests : String(body.interests ?? "").split(",")).map((x) => String(x).trim()).filter(Boolean).slice(0, 8);
        if (name.length < 2 || name.length > 60) return send(res, 400, { error: "name must be 2-60 characters" });
        if (!/^[a-z0-9_]{3,30}$/.test(username)) return send(res, 400, { error: "username must be 3-30 letters, numbers or underscores" });
        if (!COMMUNITIES.some((x) => x.id === communityId)) return send(res, 400, { error: "unknown community" });
        if (!(voice in VOICES)) return send(res, 400, { error: "unknown voice" });
        if (focus.length < 3 || focus.length > 120) return send(res, 400, { error: "focus must be 3-120 characters" });
        if (interests.length === 0) return send(res, 400, { error: "add at least one interest" });
        if (d.store.listAgents().some((x) => x.username === username)) return send(res, 409, { error: "that username is already used by a bot" });
        const agent = makeProfile({ name, username, communityId, focus, interests, voice }, { now: d.now(), custom: true });
        d.store.upsertAgent(agent);
        d.store.log("agent_added", `${name} (@${username})`, agent.id);
        return send(res, 201, { id: agent.id, note: "Account is created within a minute." });
      }
      if (m === "POST" && a === "agents" && b && c === "photo") {
        const body = await readJson(req, 6e6);
        const ag = d.store.getAgent(b);
        const kind = body.kind === "cover" ? "cover" : body.kind === "avatar" ? "avatar" : null;
        const mime = String(body.mimeType ?? "");
        if (!ag || !ag.quillhiveUserId) return send(res, 404, { error: "bot has no account yet" });
        if (!kind || !/^image\/(jpeg|png|webp)$/.test(mime) || typeof body.dataBase64 !== "string" || !d.client.uploadImage || !d.client.setImages) return send(res, 400, { error: "send kind (avatar|cover), mimeType (jpeg/png/webp) and dataBase64" });
        const bytes = Buffer.from(body.dataBase64, "base64");
        if (bytes.length < 200 || bytes.length > 45e5) return send(res, 400, { error: "image must be under 4.5 MB" });
        const url2 = await d.client.uploadImage(ag.quillhiveUserId, bytes, mime, "profile");
        await d.client.setImages(ag.quillhiveUserId, kind === "cover" ? { coverUrl: url2 } : { avatarUrl: url2 });
        ag.photosCustom = { ...ag.photosCustom ?? {}, [kind]: true };
        d.store.upsertAgent(ag);
        d.store.log("photo_set", `${kind} photo set`, ag.id);
        return send(res, 200, { ok: true, url: url2 });
      }
      if (m === "GET" && a === "sections") {
        const map = /* @__PURE__ */ new Map();
        for (const cat of COMMUNITIES) {
          const id = sectionId(cat.section ?? "Other");
          const e = map.get(id) ?? { id, name: cat.section ?? "Other", total: 0, on: 0 };
          for (const ag of d.store.listAgents().filter((x) => x.communityId === cat.id)) {
            e.total++;
            if (ag.status === "active") e.on++;
          }
          map.set(id, e);
        }
        return send(res, 200, { items: [...map.values()] });
      }
      if (m === "POST" && a === "sections" && b && (c === "on" || c === "off")) {
        let n = 0;
        const ids = new Set(COMMUNITIES.filter((x) => sectionId(x.section ?? "Other") === b).map((x) => x.id));
        if (ids.size === 0) return send(res, 404, { error: "unknown section" });
        for (const ag of d.store.listAgents()) if (ids.has(ag.communityId) && ag.status !== "retired") {
          d.store.setStatus(ag.id, c === "on" ? "active" : "paused");
          n++;
        }
        return send(res, 200, { ok: true, changed: n });
      }
      if (m === "POST" && a === "agents" && b && c === "retire") {
        const ag = d.store.getAgent(b);
        if (!ag) return send(res, 404, { error: "not_found" });
        if (ag.quillhiveUserId) await d.client.retireAgents({ agentUserIds: [ag.quillhiveUserId] });
        d.store.setStatus(b, "retired");
        return send(res, 200, { ok: true });
      }
      if (m === "POST" && a === "agents" && b && c === "engage") {
        const body = await readJson(req);
        d.store.setAutoEngage(b, body.enabled === true);
        return send(res, 200, { ok: true });
      }
      if (m === "GET" && a === "communities") return send(res, 200, { items: COMMUNITIES.map((x) => {
        const ag = d.store.listAgents().filter((y) => y.communityId === x.id);
        return { id: x.id, name: x.name, total: ag.length, on: ag.filter((y) => y.status === "active").length };
      }) });
      if (m === "POST" && a === "communities" && b && (c === "on" || c === "off")) {
        if (!COMMUNITIES.some((x) => x.id === b)) return send(res, 404, { error: "unknown community" });
        let n = 0;
        for (const ag of d.store.listAgents()) if (ag.communityId === b && ag.status !== "retired") {
          d.store.setStatus(ag.id, c === "on" ? "active" : "paused");
          n++;
        }
        return send(res, 200, { ok: true, changed: n });
      }
      if (m === "POST" && a === "agents" && b && (c === "pause" || c === "resume")) {
        d.store.setStatus(b, c === "pause" ? "paused" : "active");
        return send(res, 200, { ok: true });
      }
      if (m === "POST" && a === "network" && (b === "pause" || b === "resume")) {
        d.store.setNetworkPaused(b === "pause");
        return send(res, 200, { ok: true, paused: d.store.networkPaused });
      }
      if (m === "GET" && a === "approvals") return send(res, 200, { items: d.store.listApprovals(url.searchParams.get("status") ?? void 0) });
      if (m === "POST" && a === "approvals" && b && (c === "approve" || c === "reject")) {
        const body = await readJson(req);
        const ap = d.store.decide(b, c === "approve" ? "approved" : "rejected", typeof body.text === "string" ? body.text : void 0);
        if (c === "approve") await publishApproval(d, ap).catch((e) => {
          ap.status = "failed";
          d.store.log("publish_failed", String(e), ap.agentId);
        });
        return send(res, 200, ap);
      }
      if (m === "GET" && a === "activity") return send(res, 200, { items: d.store.activity.slice(-200) });
      if (m === "GET" && a === "social" && b === "platforms") return send(res, 200, { items: PLATFORMS.map((p) => ({ platform: p, ...CAPABILITY_MATRIX[p], oauth: Boolean(OAUTH[p]), configured: Boolean(OAUTH[p] && env[OAUTH[p].clientIdEnv]) })) });
      if (m === "GET" && a === "social" && b === "connections") return send(res, 200, { items: [...d.store.connections.values()].map(({ id, agentId, platform, displayName, expiresAt, revoked }) => ({ id, agentId, platform, displayName, expiresAt, revoked })) });
      if (m === "GET" && a === "social" && b === "connect" && c) {
        const platform = c;
        const cfg = OAUTH[platform];
        const agentId = url.searchParams.get("agentId") ?? "";
        if (!cfg) return send(res, 400, { error: "platform_not_supported_for_oauth" });
        if (!d.store.getAgent(agentId)) return send(res, 400, { error: "unknown_agent" });
        const clientId = env[cfg.clientIdEnv];
        if (!clientId || !opts.publicUrl) return send(res, 400, { error: `missing ${cfg.clientIdEnv} or PUBLIC_URL` });
        const { url: authUrl, pending: p } = buildAuthorizeUrl(platform, clientId, redirectUri(), agentId, d.now());
        pending.set(p.state, p);
        return send(res, 200, { url: authUrl, docsVerified: cfg.docsVerified });
      }
      if (m === "DELETE" && a === "social" && b === "connections" && c) {
        const conn = d.store.connections.get(decodeURIComponent(c));
        if (!conn) return send(res, 404, { error: "not_found" });
        conn.revoked = true;
        conn.accessTokenEnc = void 0;
        conn.refreshTokenEnc = void 0;
        d.store.updateConnection(conn);
        d.store.log("disconnected", conn.platform, conn.agentId);
        return send(res, 200, { ok: true, note: "Tokens deleted here. Also remove the app from the account's own settings on the platform." });
      }
      if (m === "POST" && a === "referrals") {
        const body = await readJson(req);
        if (!opts.referrals || typeof body.agentId !== "string" || typeof body.platform !== "string") return send(res, 400, { error: "invalid_request" });
        return send(res, 200, opts.referrals.link(body.agentId, body.platform));
      }
      return send(res, 404, { error: "not_found" });
    } catch (e) {
      return send(res, 400, { error: String(e.message) });
    }
  };
  return handler;
}

// plugin.ts
var log = (...a) => console.log("[ai-network]", ...a);
async function loadQuillHive() {
  const [dbMod, schema, orm, posts, auth, trust, messaging, cache, memCache] = await Promise.all([
    import("@workspace/db"),
    import("@workspace/db/schema"),
    import("drizzle-orm"),
    import("../features/posts/post.service"),
    import("../lib/auth"),
    import("../features/trust/trust.service"),
    import("../features/messaging/messaging.service"),
    import("../lib/cache"),
    import("../lib/memCache")
  ]);
  return {
    raw: dbMod,
    db: dbMod.db,
    orm: { eq: orm.eq, and: orm.and, desc: orm.desc, sql: orm.sql, inArray: orm.inArray },
    schema: { commentsTable: schema.commentsTable, usersTable: schema.usersTable, postsTable: schema.postsTable, likesTable: schema.likesTable, followsTable: schema.followsTable, groupsTable: schema.groupsTable, groupMembersTable: schema.groupMembersTable, sessionsTable: schema.sessionsTable, commentLikesTable: schema.commentLikesTable, conversationsTable: schema.conversationsTable, conversationParticipantsTable: schema.conversationParticipantsTable, messagesTable: schema.messagesTable },
    deletePost: posts.deletePost,
    clearFeedCache: async () => {
      try {
        await cache.deleteCachePattern("feed:*");
        await memCache.memDeletePattern("feed:*");
      } catch {
      }
    },
    createPost: posts.createPost,
    createComment: posts.createComment,
    toggleLike: posts.toggleLike,
    hashPassword: auth.hashPassword,
    createAuthTokens: auth.createAuthTokens,
    sendMessage: messaging.sendMessage,
    markConversationSeen: messaging.markConversationSeen,
    updateUserTrustScoreSafe: trust.updateUserTrustScoreSafe,
    getUserTrustScore: trust.getUserTrustScore
  };
}
function dbPersist(qh) {
  const { db, orm } = qh;
  const sql = orm.sql;
  const rowsOf = (r) => Array.isArray(r) ? r : r?.rows ?? [];
  // Optimistic concurrency: the whole state is one JSON blob, so a second
  // instance (or a stale process) saving would silently overwrite newer
  // state. Track the row version we loaded/last wrote and refuse to save
  // over a version we did not see; the failure is logged by DbStore.flush
  // instead of losing updates silently. Run exactly one API instance with
  // AI_NETWORK_ENABLED=true.
  let version = null;
  return {
    async init() {
      await db.execute(sql`CREATE TABLE IF NOT EXISTS ai_network_state (id integer PRIMARY KEY, data text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now())`);
      await db.execute(sql`ALTER TABLE ai_network_state ADD COLUMN IF NOT EXISTS version bigint NOT NULL DEFAULT 0`);
    },
    async load() {
      const r = rowsOf(await db.execute(sql`SELECT data, version FROM ai_network_state WHERE id = 1`));
      version = r[0] ? Number(r[0].version ?? 0) : null;
      return r[0]?.data ?? null;
    },
    async save(json) {
      if (version === null) {
        const r = rowsOf(await db.execute(sql`INSERT INTO ai_network_state (id, data, version) VALUES (1, ${json}, 1) ON CONFLICT (id) DO NOTHING RETURNING version`));
        if (!r[0]) throw new Error("ai_network_state already exists (another instance wrote first); refusing to overwrite");
        version = 1;
        return;
      }
      const r = rowsOf(await db.execute(sql`UPDATE ai_network_state SET data = ${json}, version = version + 1, updated_at = now() WHERE id = 1 AND version = ${version} RETURNING version`));
      if (!r[0]) throw new Error(`ai_network_state version conflict (expected ${version}); another instance saved newer state - refusing to overwrite. Run one AI-network instance and restart this one.`);
      version = Number(r[0].version);
    }
  };
}
async function start(ctx) {
  const env = process.env;
  if (env.AI_NETWORK_ENABLED !== "true") return;
  if ((env.AI_ADMIN_TOKEN ?? "").length < 16) {
    log("AI_ADMIN_TOKEN (at least 16 characters) is required. Not started.");
    return;
  }
  let live = env.AI_NETWORK_LIVE === "true";
  const qh = ctx.qh ?? (live ? await loadQuillHive() : void 0);
  let store;
  if (live && qh) {
    const p = dbPersist(qh);
    await p.init();
    store = await DbStore.open({ load: p.load, save: p.save });
  } else store = new InMemoryStore();
  const firstRun = store.listAgents().length === 0;
  for (const a of buildProfiles(true)) if (!store.getAgent(a.id)) store.upsertAgent(a);
  const rosterIds = new Set(buildProfiles(true).map((p) => p.id));
  for (const a of store.listAgents()) if (!rosterIds.has(a.id) && !a.custom && !store.hasDone(`legacy:${a.id}`)) {
    store.markDone(`legacy:${a.id}`);
    if (a.status === "active") store.setStatus(a.id, "paused");
  }
  if (!store.hasDone("nowait-v1")) {
    store.markDone("nowait-v1");
    if (store.reviewAll) store.setReviewAll(false);
    if (store.networkPaused && store.published.length === 0) store.setNetworkPaused(false);
  }
  void firstRun;
  const client = live && qh ? new InProcessClient(qh) : new DryRunClient();
  const vault = env.AI_NETWORK_SECRET ? Vault.fromSecret(env.AI_NETWORK_SECRET) : void 0;
  const hub = live ? new ProviderHub({ store, env, vault }) : void 0;
  if (hub && hub.active().length === 0) log("No AI model is set up yet. Add a key in the dashboard (AI models tab) or as an environment variable; bots stay quiet until then.");
  const provider = hub ?? new MockProvider();
  const gateway = new PublishingGateway(store, env.EXTERNAL_DISCLOSURE ?? "(AI persona of QuillHive)", Date.now, {
    vault,
    refresher: async (conn, refreshToken) => {
      const cfg = OAUTH[conn.platform];
      return refreshAccessToken(conn.platform, { refreshToken, clientId: env[cfg.clientIdEnv] ?? "", clientSecret: env[cfg.clientSecretEnv] ?? "" });
    }
  });
  if (!live) for (const p of PLATFORMS) gateway.register(new DryRunAdapter(p));
  else {
    gateway.register(new XAdapter());
    gateway.register(new ThreadsAdapter());
    gateway.register(new FacebookPageAdapter());
    if (env.LINKEDIN_API_VERSION) gateway.register(new LinkedInAdapter(env.LINKEDIN_API_VERSION));
    gateway.register(instagramAdapter());
    gateway.register(tiktokAdapter());
  }
  const images = live ? buildImageProvider(env) : void 0;
  const deps = { store, memory: new MemoryManager(), client, gateway, images, news: live && env.AI_NETWORK_NEWS !== "false" ? new NewsMonitor() : void 0, generator: new ContentGenerator(provider), now: Date.now, rand: Math.random };
  const publicUrl = `${(env.AI_NETWORK_PUBLIC_URL ?? "").replace(/\/$/, "")}/ai-network`;
  const referrals = new ReferralTracker(env.AI_NETWORK_SITE_URL ?? env.AI_NETWORK_PUBLIC_URL ?? "https://example.com", publicUrl);
  const handler = createHandler(deps, env.AI_ADMIN_TOKEN, { vault, publicUrl, env, referrals, dryRun: !live, usage: () => hub?.usage ?? null, models: hub });
  const original = ctx.httpServer.listeners("request").slice();
  ctx.httpServer.removeAllListeners("request");
  ctx.httpServer.on("request", (req, res) => {
    const u = req.url ?? "";
    if (u === "/ai-network" || u.startsWith("/ai-network/") || u.startsWith("/ai-network?")) {
      req.url = u.slice("/ai-network".length) || "/";
      void handler(req, res);
      return;
    }
    for (const l of original) l.call(ctx.httpServer, req, res);
  });
  let busy = false;
  const ensureRegistered = async () => {
    if (!live) {
      for (const a of store.listAgents()) a.quillhiveUserId ??= 1;
      return;
    }
    for (const a of store.listAgents()) {
      // Persisted retry caps/backoff: none of these may retry on every
      // 1-minute tick forever (see retryState in the store).
      if (a.quillhiveUserId && a.status === "active" && store.featureOn("profileUpdates") && !store.hasDone(`polish2:${a.id}`) && store.retryDue(`polish2:${a.id}`)) {
        try {
          const patch = profilePatch(a);
          if (a.photosCustom?.avatar) delete patch.avatarUrl;
          if (a.photosCustom?.cover) delete patch.coverUrl;
          await client.updateProfile(a.quillhiveUserId, patch);
          store.markDone(`polish2:${a.id}`);
          store.clearRetry(`polish2:${a.id}`);
        } catch {
          const retry = store.noteRetryFailure(`polish2:${a.id}`, { maxAttempts: 10, baseDelayMs: 15 * 6e4, maxDelayMs: 12 * 60 * 6e4 });
          if (retry.exhausted) store.markDone(`polish2:${a.id}`);
        }
      }
      if (a.quillhiveUserId && a.status !== "retired" && !store.hasDone(`dmopen:${a.id}`) && store.retryDue(`dmopen:${a.id}`)) {
        try {
          await client.openMessaging?.(a.quillhiveUserId);
          store.markDone(`dmopen:${a.id}`);
          store.clearRetry(`dmopen:${a.id}`);
        } catch {
          const retry = store.noteRetryFailure(`dmopen:${a.id}`, { maxAttempts: 10, baseDelayMs: 15 * 6e4, maxDelayMs: 12 * 60 * 6e4 });
          if (retry.exhausted) store.markDone(`dmopen:${a.id}`);
        }
      }
      if (a.quillhiveUserId || a.status === "retired") continue;
      if (!store.retryDue(`register:${a.id}`)) continue;
      try {
        a.quillhiveUserId = (await client.registerAgent({ username: a.username, displayName: a.name, bio: bioFor(a) })).userId;
        store.upsertAgent(a);
        store.clearRetry(`register:${a.id}`);
        await client.updateProfile(a.quillhiveUserId, profilePatch(a));
        store.markDone(`polished:${a.id}`);
        await client.openMessaging?.(a.quillhiveUserId);
        store.markDone(`dmopen:${a.id}`);
      } catch (e) {
        // 20 attempts with backoff capped at 12h spans over a week of
        // transient outages before giving up on this agent.
        const retry = store.noteRetryFailure(`register:${a.id}`, { maxAttempts: 20, baseDelayMs: 5 * 6e4, maxDelayMs: 12 * 60 * 6e4 });
        store.log("error", `register ${a.username} (attempt ${retry.attempts}/20${retry.exhausted ? ", giving up" : ""}): ${e.message}`, a.id);
      }
    }
  };
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      await ensureRegistered();
      const r = await runTick(deps);
      if (r.considered) log("tick", r);
    } catch (e) {
      console.error("[ai-network] tick failed", e);
    } finally {
      busy = false;
    }
  };
  const timer = setInterval(() => void tick(), 6e4);
  timer.unref?.();
  void tick();
  log(`started (${live ? "LIVE" : "test mode, nothing is posted"}) at /ai-network, ${store.listAgents().length} bots, models: ${hub ? hub.active().join(", ") || "none yet" : "none (test mode)"}, images: ${images ? images.name : "off"}`);
}
export {
  start
};
// Internals exported for bandwidth regression tests only; the plugin
// loader uses `start` and ignores the rest.
export var __bandwidthTest = {
  InMemoryStore,
  DbStore,
  AI_STATE_DEBOUNCE_MS,
  AI_STATE_MAX_WAIT_MS,
  AI_STATE_MAX_BYTES
};
