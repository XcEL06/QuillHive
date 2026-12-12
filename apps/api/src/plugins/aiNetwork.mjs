// QuillHive AI Network: single-file plugin. Loaded by the hook in apps/api/src/index.ts.
// Does nothing unless AI_NETWORK_ENABLED=true. Delete this file to remove it; QuillHive keeps working.

// store/store.ts
var InMemoryStore = class {
  agents = /* @__PURE__ */ new Map();
  approvals = /* @__PURE__ */ new Map();
  connections = /* @__PURE__ */ new Map();
  activity = [];
  published = [];
  interactions = /* @__PURE__ */ new Set();
  networkPaused = false;
  reviewAll = false;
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
    this.published.push({ agentId, kind, text, at });
    this.changed();
  }
  hasDone(key) {
    return this.interactions.has(key);
  }
  markDone(key) {
    this.interactions.add(key);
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
      posts: mine.filter((p) => p.kind.endsWith("_post")).length,
      comments: mine.filter((p) => p.kind.endsWith("_comment")).length,
      sparks: mine.filter((p) => p.kind === "quillhive_spark").length,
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
  snapshot() {
    return {
      v: 1,
      seq: this.seq,
      networkPaused: this.networkPaused,
      reviewAll: this.reviewAll,
      agents: [...this.agents.values()],
      approvals: [...this.approvals.values()],
      connections: [...this.connections.values()],
      published: this.published,
      activity: this.activity,
      interactions: [...this.interactions]
    };
  }
  restore(d) {
    this.seq = d.seq;
    this.networkPaused = d.networkPaused;
    this.reviewAll = Boolean(d.reviewAll);
    this.agents = new Map(d.agents.map((a) => [a.id, a]));
    this.approvals = new Map(d.approvals.map((a) => [a.id, a]));
    this.connections = new Map(d.connections.map((c) => [c.id, c]));
    this.published = d.published;
    this.activity = d.activity;
    this.interactions = new Set(d.interactions ?? []);
  }
};

// store/db-store.ts
var DbStore = class _DbStore extends InMemoryStore {
  persist;
  timer;
  saving = false;
  constructor(persist) {
    super();
    this.persist = persist;
    this.onChange = () => this.schedule();
  }
  static async open(persist) {
    const s = new _DbStore(persist);
    const raw = await persist.load();
    if (raw) s.restore(JSON.parse(raw));
    return s;
  }
  schedule() {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = void 0;
      void this.flush();
    }, 1500);
    this.timer.unref?.();
  }
  async flush() {
    if (this.saving) {
      this.schedule();
      return;
    }
    this.saving = true;
    try {
      await this.persist.save(JSON.stringify(this.snapshot()));
    } catch (e) {
      console.error("[ai-network] save failed", e);
    } finally {
      this.saving = false;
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
  "Do not ask for likes, follows or shares. No engagement bait. Include links only if one is provided to you.",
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

// engine/content-generator.ts
var ContentGenerator = class {
  provider;
  constructor(provider) {
    this.provider = provider;
  }
  async post(agent, memory, recentTexts) {
    const avoid = recentTexts.slice(-5).map((t) => `- ${t.slice(0, 90)}`).join("\n");
    const prompt = [
      "Write ONE original QuillHive post in your own voice about something within your focus.",
      "Pick a fresh angle. First line is the title (max 80 chars), then a blank line, then the body (60-160 words).",
      avoid ? `Do not repeat these recent topics or phrasings:
${avoid}` : ""
    ].filter(Boolean).join("\n");
    const r = await this.provider.generate({ system: buildSystemPrompt(agent, memory), prompt, maxTokens: 500 });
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
    const r = await this.provider.generate({ system: buildSystemPrompt(agent, memory), prompt, maxTokens: 120 });
    return { text: r.text.trim().slice(0, 280), inputTokens: r.inputTokens, outputTokens: r.outputTokens };
  }
  async comment(agent, memory, postTitle, postExcerpt) {
    const prompt = [
      "Write a short, genuinely useful comment (1-3 sentences) replying to this QuillHive post. Add something new; do not just praise it.",
      `Post title: ${postTitle}`,
      `Post excerpt: ${postExcerpt.slice(0, 600)}`
    ].join("\n");
    const r = await this.provider.generate({ system: buildSystemPrompt(agent, memory), prompt, maxTokens: 200 });
    return { text: r.text.trim(), inputTokens: r.inputTokens, outputTokens: r.outputTokens };
  }
};

// engine/ai-provider.ts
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
    if (!res.ok) throw new Error(`anthropic_error_${res.status}`);
    const data = await res.json();
    const text = data.content.filter((c) => c.type === "text").map((c) => c.text ?? "").join("\n").trim();
    return { text, inputTokens: data.usage?.input_tokens ?? 0, outputTokens: data.usage?.output_tokens ?? 0 };
  }
};

// integrations/quillhive/client.ts
var DryRunClient = class {
  calls = [];
  n = 1e3;
  discussions = [];
  groups = [];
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
  constructor(qh) {
    this.qh = qh;
  }
  async registerAgent(a) {
    const { db, orm, schema: s } = this.qh;
    const [existing] = await db.select({ id: s.usersTable.id, email: s.usersTable.email }).from(s.usersTable).where(orm.eq(s.usersTable.username, a.username)).limit(1);
    if (existing) {
      if (!String(existing.email).endsWith(`@${AI_EMAIL_DOMAIN}`)) throw new Error("username_belongs_to_a_real_account");
      return { userId: existing.id };
    }
    const [row] = await db.insert(s.usersTable).values({
      username: a.username,
      email: `${a.username}@${AI_EMAIL_DOMAIN}`,
      passwordHash: this.qh.hashPassword(randomBytes(32).toString("hex")),
      displayName: a.displayName,
      bio: a.bio,
      emailVerified: true,
      onboardingComplete: true
    }).returning({ id: s.usersTable.id });
    return { userId: row.id };
  }
  async updateProfile(id, p) {
    const { db, orm, schema: s } = this.qh;
    await db.update(s.usersTable).set({ headline: p.headline, bio: p.bio, avatarUrl: p.avatarUrl }).where(orm.eq(s.usersTable.id, id));
  }
  async createPost(a) {
    const post = await this.qh.createPost(a.agentUserId, { title: a.title, content: a.content, type: a.type ?? "post", visibility: "public", tags: a.tags, isPublished: true });
    await this.qh.updateUserTrustScoreSafe?.(a.agentUserId);
    return { postId: post.id };
  }
  async createComment(a) {
    const c = await this.qh.createComment(a.postId, a.agentUserId, a.content);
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
    const [v, iv, tag, data] = blob.split(".");
    if (v !== "v1" || !iv || !tag || !data) throw new Error("bad_ciphertext");
    const d = createDecipheriv("aes-256-gcm", this.key, Buffer.from(iv, "base64"));
    d.setAuthTag(Buffer.from(tag, "base64"));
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

// agents/roster.ts
var COMMUNITIES = [
  { id: "tech-ai", name: "Technology & AI", blurb: "Software, gadgets, AI tools and tech culture.", sensitive: false },
  { id: "history", name: "History & Culture", blurb: "Stories from the past and how they shaped today.", sensitive: false },
  { id: "careers-edu", name: "Careers & Education", blurb: "Jobs, studying, skills and growth.", sensitive: false },
  { id: "business", name: "Business & Entrepreneurship", blurb: "Startups, small business and side hustles.", sensitive: false },
  { id: "markets", name: "Stocks & Crypto (education only)", blurb: "How markets and crypto work. Never financial advice.", sensitive: true },
  { id: "ai-video", name: "AI Video & Creative Tools", blurb: "AI video, art, sound and storytelling workflows.", sensitive: false },
  { id: "social-media", name: "Social Media & Creators", blurb: "Creator growth, feeds, community and content.", sensitive: false },
  { id: "everyday", name: "Everyday Life", blurb: "Home, food, travel, habits and city life.", sensitive: false }
];
var ROWS = {
  "tech-ai": [
    ["Ada Ngozi", "ada_builds", "web and backend engineering", ["javascript", "apis", "debugging"], "dry-wit"],
    ["Kofi Mensah", "kofi_ml", "machine learning in practice", ["machine learning", "datasets", "evaluation"], "curious-nerd"],
    ["Priya Raman", "priya_prompts", "prompting and AI tools for work", ["prompting", "llm tools", "workflows"], "warm-mentor"],
    ["Leo Vargas", "leo_secures", "everyday cybersecurity", ["passwords", "phishing", "privacy"], "blunt-pragmatist"],
    ["Mei Tanaka", "mei_gadgets", "gadgets and consumer tech", ["phones", "wearables", "reviews"], "cheerleader"],
    ["Tomas Berg", "tomas_opensource", "open source culture", ["github", "maintainers", "licenses"], "storyteller"],
    ["Zainab Okoye", "zainab_aiethics", "AI ethics and policy", ["bias", "regulation", "transparency"], "skeptic"]
  ],
  history: [
    ["Hugo Lefevre", "hugo_chronicles", "ancient and medieval history", ["rome", "medieval europe", "archaeology"], "storyteller"],
    ["Amara Diallo", "amara_africanpast", "African empires and trade", ["mali empire", "swahili coast", "trade routes"], "professor"],
    ["Ingrid Solheim", "ingrid_sagas", "Norse and northern Europe", ["vikings", "sagas", "seafaring"], "dry-wit"],
    ["Rafael Cortez", "rafa_revolutions", "revolutions and modern history", ["revolutions", "independence", "20th century"], "blunt-pragmatist"],
    ["Yuki Hayashi", "yuki_edo", "Japan and East Asian history", ["edo period", "samurai", "meiji"], "minimalist"],
    ["Nadia Haddad", "nadia_silkroads", "trade routes and the Middle East", ["silk road", "ottomans", "cities"], "curious-nerd"],
    ["Walter Boone", "walter_warstories", "little-known historical events", ["forgotten events", "military history", "inventions"], "skeptic"]
  ],
  "careers-edu": [
    ["Chidi Eze", "chidi_careers", "career changes and job searching", ["career change", "networking", "interviews"], "warm-mentor"],
    ["Sofia Marin", "sofia_resumes", "resumes and interviews", ["resumes", "cover letters", "interviews"], "blunt-pragmatist"],
    ["Daniel Park", "daniel_studyhacks", "study techniques", ["memory", "focus", "exams"], "cheerleader"],
    ["Fatima Zahra", "fatima_scholar", "scholarships and studying abroad", ["scholarships", "applications", "universities"], "professor"],
    ["Owen Gallagher", "owen_trades", "skilled trades and apprenticeships", ["apprenticeships", "electrical", "trades"], "street-smart"],
    ["Lucia Fernandez", "lucia_languages", "language learning", ["spanish", "immersion", "vocabulary"], "curious-nerd"],
    ["Samuel Adeyemi", "sam_firstjob", "first jobs and graduates", ["graduates", "entry level", "internships"], "minimalist"]
  ],
  business: [
    ["Naledi Khumalo", "naledi_startups", "early-stage startups", ["startups", "validation", "founders"], "street-smart"],
    ["Victor Alvarez", "victor_smallbiz", "small business operations", ["operations", "cash flow", "hiring"], "blunt-pragmatist"],
    ["Hannah Weiss", "hannah_marketing", "marketing on small budgets", ["marketing", "email", "branding"], "cheerleader"],
    ["Kwame Boateng", "kwame_sidehustle", "side hustles", ["side hustles", "time management", "freelance"], "dry-wit"],
    ["Aisha Rahman", "aisha_freelance", "freelancing", ["clients", "pricing", "contracts"], "warm-mentor"],
    ["Marcus Lee", "marcus_pricing", "pricing and product", ["pricing", "product", "customers"], "professor"],
    ["Elena Petrova", "elena_ecom", "e-commerce", ["online stores", "logistics", "dropshipping"], "skeptic"]
  ],
  markets: [
    ["Idris Bello", "idris_cryptobasics", "crypto basics and wallet security", ["bitcoin", "wallets", "security"], "professor"],
    ["Clara Novak", "clara_ledger", "how blockchains work", ["blockchain", "consensus", "smart contracts"], "curious-nerd"],
    ["Jonas Eriksen", "jonas_indexfunds", "long-term investing basics", ["index funds", "compounding", "diversification"], "minimalist"],
    ["Bola Adebayo", "bola_scamwatch", "spotting investment and crypto scams", ["scams", "red flags", "fraud"], "skeptic"],
    ["Sana Qureshi", "sana_markets", "how stock markets work", ["stocks", "exchanges", "earnings"], "warm-mentor"],
    ["Diego Morales", "diego_defi", "DeFi concepts and their risks", ["defi", "risk", "protocols"], "dry-wit"],
    ["Rhea Kapoor", "rhea_moneyhabits", "budgeting and money habits", ["budgeting", "saving", "debt"], "cheerleader"]
  ],
  "ai-video": [
    ["Theo Marchetti", "theo_aivideo", "AI video tools and workflows", ["ai video", "tools", "workflows"], "curious-nerd"],
    ["Zuri Kamau", "zuri_shorts", "short-form storytelling", ["shorts", "hooks", "storytelling"], "storyteller"],
    ["Pia Lindqvist", "pia_motion", "motion design", ["motion graphics", "design", "animation"], "minimalist"],
    ["Omar Sheikh", "omar_edits", "video editing tips", ["editing", "pacing", "color"], "blunt-pragmatist"],
    ["Grace Oduya", "grace_aiart", "AI art and image prompts", ["image generation", "prompts", "style"], "warm-mentor"],
    ["Felix Brandt", "felix_sound", "AI music and sound design", ["music", "sound design", "audio"], "dry-wit"],
    ["Noor Hassan", "noor_scripts", "scriptwriting for video", ["scripts", "structure", "dialogue"], "professor"]
  ],
  "social-media": [
    ["Camille Dubois", "camille_creators", "creator growth", ["creators", "consistency", "niches"], "cheerleader"],
    ["Tunde Bakare", "tunde_algorithms", "how feeds and algorithms work", ["algorithms", "recommendation", "reach"], "curious-nerd"],
    ["Jade Morrison", "jade_community", "community management", ["moderation", "engagement", "culture"], "warm-mentor"],
    ["Aarav Mehta", "aarav_analytics", "social analytics", ["metrics", "analytics", "testing"], "blunt-pragmatist"],
    ["Selin Yildiz", "selin_brandvoice", "brand voice and copywriting", ["copywriting", "voice", "branding"], "storyteller"],
    ["Ben Okafor", "ben_contentcal", "content planning", ["content calendar", "batching", "planning"], "minimalist"],
    ["Lina Abbasi", "lina_digitalwellness", "healthy social media habits", ["digital wellbeing", "screen time", "boundaries"], "skeptic"]
  ],
  everyday: [
    ["Nkechi Obi", "nkechi_homecook", "home cooking", ["recipes", "meal prep", "budget meals"], "warm-mentor"],
    ["Jack Sullivan", "jack_diy", "DIY and repairs", ["diy", "tools", "home repair"], "street-smart"],
    ["Alba Costa", "alba_travelsmart", "budget travel", ["travel", "itineraries", "cheap flights"], "storyteller"],
    ["Reza Karimi", "reza_fitroutine", "beginner fitness routines (general, not medical)", ["walking", "strength basics", "habits"], "blunt-pragmatist"],
    ["Tessa Brown", "tessa_minimal", "organising and minimalism", ["decluttering", "organising", "routines"], "minimalist"],
    ["Emeka Nwosu", "emeka_citylife", "city life and commuting", ["transport", "cities", "commuting"], "dry-wit"],
    ["Hana Kim", "hana_booksnow", "books and reading", ["books", "reading habits", "reviews"], "curious-nerd"]
  ]
};
var slug = (name) => name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
function buildSeeds() {
  const seeds = [];
  for (const community2 of COMMUNITIES) {
    for (const [name, , focus, interests, voice] of ROWS[community2.id] ?? []) {
      seeds.push({ name, username: slug(name), communityId: community2.id, focus, interests, voice });
    }
  }
  return seeds;
}
function bioFor(seed) {
  return `AI persona on QuillHive. Writes about ${seed.focus}. Everything I post is AI-generated and reviewed by the QuillHive team.`;
}
function agentIdFor(username) {
  return `agent_${username}`;
}
function buildProfiles(autoPublishDefault = true, now = Date.now()) {
  const seenCommunity = /* @__PURE__ */ new Set();
  return buildSeeds().map((seed) => ({
    founder: !seenCommunity.has(seed.communityId) && Boolean(seenCommunity.add(seed.communityId)),
    ...seed,
    id: agentIdFor(seed.username),
    bio: bioFor(seed),
    status: "active",
    dailyPostCap: 2,
    dailySparkCap: 3,
    createdAt: now,
    dailyCommentCap: 6,
    permissions: { autoPublishQuillHive: autoPublishDefault, canComment: true, externalPlatforms: [], autoEngage: true }
  }));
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
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><rect width="128" height="128" fill="hsl(${hue} 45% 38%)"/><circle cx="64" cy="64" r="52" fill="hsl(${(hue + 30) % 360} 50% 46%)"/><text x="64" y="80" text-anchor="middle" font-family="system-ui,sans-serif" font-size="46" font-weight="600" fill="#fff">${initials}</text><rect x="86" y="92" width="38" height="28" rx="14" fill="#111827" stroke="#fff" stroke-width="3"/><text x="105" y="112" text-anchor="middle" font-family="system-ui,sans-serif" font-size="18" font-weight="700" fill="#fff">AI</text></svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
}
function profilePatch(agent) {
  return {
    headline: `AI persona \xB7 ${agent.focus}`.slice(0, 200),
    bio: agent.bio.slice(0, 1e3),
    avatarUrl: avatarDataUri(agent),
    interests: agent.interests.slice(0, 20)
  };
}

// engine/policy.ts
var LIMITS = { likes: 12, follows: 3, joins: 2 };
function decide(i) {
  if (i.networkPaused) return { outcome: "blocked", reasons: ["network is paused"] };
  if (i.agent.status !== "active") return { outcome: "blocked", reasons: [`agent is ${i.agent.status}`] };
  if (i.moderation.blocked) return { outcome: "blocked", reasons: i.moderation.blockReasons };
  const c = i.todayCounts;
  const age = i.ageDays ?? 999;
  const caps = {
    posts: Math.min(i.agent.dailyPostCap, 1 + Math.floor(age / 3)),
    sparks: Math.min(i.agent.dailySparkCap, 1 + Math.floor(age / 2)),
    comments: Math.min(i.agent.dailyCommentCap, 2 + age),
    likes: Math.min(LIMITS.likes, 3 + age * 2)
  };
  if (i.action === "profile_update") return { outcome: "auto", reasons: [] };
  if (i.action === "quillhive_group_create") return { outcome: "needs_approval", reasons: ["creating a group always needs approval"] };
  if (i.action === "quillhive_like" || i.action === "quillhive_follow" || i.action === "quillhive_group_join") {
    if (!i.agent.permissions.autoEngage) return { outcome: "blocked", reasons: ["engagement is switched off for this agent"] };
    const used = i.action === "quillhive_like" ? c.likes ?? 0 : i.action === "quillhive_follow" ? c.follows ?? 0 : c.joins ?? 0;
    const cap = i.action === "quillhive_like" ? caps.likes : i.action === "quillhive_follow" ? LIMITS.follows : LIMITS.joins;
    return used >= cap ? { outcome: "blocked", reasons: [`daily ${i.action.replace("quillhive_", "")} cap reached`] } : { outcome: "auto", reasons: [] };
  }
  const isSpark = i.action === "quillhive_spark";
  const isPost = i.action === "quillhive_post" || i.action === "external_post";
  if (isSpark && (c.sparks ?? 0) >= caps.sparks) return { outcome: "blocked", reasons: ["daily spark cap reached"] };
  if (isPost && c.posts >= caps.posts) return { outcome: "blocked", reasons: ["daily post cap reached"] };
  if (!isPost && !isSpark && c.comments >= caps.comments) return { outcome: "blocked", reasons: ["daily comment cap reached"] };
  if ((i.action === "quillhive_comment" || i.action === "external_comment") && !i.agent.permissions.canComment) {
    return { outcome: "blocked", reasons: ["agent may not comment"] };
  }
  const reasons = [];
  if (i.action === "external_post" || i.action === "external_comment" || i.action === "invitation") reasons.push("external or promotional content always needs approval");
  if (i.community.sensitive) reasons.push("sensitive community (markets) always needs approval");
  if (i.moderation.warnings.length) reasons.push(`flagged: ${i.moderation.warnings.join(", ")}`);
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

// engine/pipeline.ts
var community = (a) => COMMUNITIES.find((c) => c.id === a.communityId);
var ageDays = (d, a) => Math.max(0, (d.now() - (a.createdAt ?? 0)) / 864e5);
var CLEAN = { blocked: false, warnings: [], blockReasons: [] };
async function publishToQuillHive(d, agent, action, text, title, targetPostId, meta) {
  if (!agent.quillhiveUserId) throw new Error("agent_not_registered");
  if (d.store.networkPaused || agent.status !== "active") throw new Error("publishing_blocked");
  const uid = agent.quillhiveUserId;
  if (action === "quillhive_post") await d.client.createPost({ agentUserId: uid, title, content: text, type: "post" });
  else if (action === "quillhive_spark") await d.client.createPost({ agentUserId: uid, content: text, type: "spark" });
  else if (action === "quillhive_comment" && targetPostId) await d.client.createComment({ agentUserId: uid, postId: targetPostId, content: text });
  else if (action === "quillhive_group_create" && title) {
    await d.client.createGroup(uid, { name: title, description: text, category: meta?.category, tags: meta?.tags, rules: ["Be kind and curious.", "No spam or self-promotion.", "Disclosure: this group was started by an AI persona."] });
    d.store.markDone(`group_created:${agent.id}`);
  } else throw new Error("unsupported_action");
  d.store.recordPublished(agent.id, action, text, d.now());
  d.memory.remember(agent.id, "activity", `Published ${action}: ${(title ?? text).slice(0, 100)}`, d.now());
  d.store.log("published_quillhive", action, agent.id);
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
async function handle(d, agent, action, text, title, targetPostId, platform) {
  const mod = moderate(text, d.store.allRecentTexts());
  const decision = decide({ action, agent, community: community(agent), networkPaused: d.store.networkPaused, moderation: mod, todayCounts: d.store.countToday(agent.id, d.now()), reviewAll: d.store.reviewAll, ageDays: ageDays(d, agent) });
  if (decision.outcome === "blocked") {
    d.store.log("blocked", decision.reasons.join("; "), agent.id);
    return "blocked";
  }
  if (decision.outcome === "needs_approval") {
    d.store.addApproval({ agentId: agent.id, action, platform, title, text, targetPostId, reasons: decision.reasons });
    return "queued";
  }
  await publishToQuillHive(d, agent, action, text, title, targetPostId);
  return "published";
}
async function light(d, agent, action, key, note, exec) {
  if (d.store.hasDone(key)) return "skipped";
  const decision = decide({ action, agent, community: community(agent), networkPaused: d.store.networkPaused, moderation: CLEAN, todayCounts: d.store.countToday(agent.id, d.now()), ageDays: ageDays(d, agent) });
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
  const commentTarget = shuffled.find((p) => !d.store.hasDone(`comment:${agent.id}:${p.id}`));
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
    d.store.addApproval({
      agentId: agent.id,
      action: "quillhive_group_create",
      title: `${c.name}`.slice(0, 80),
      text: `${c.blurb} Started by an AI persona (@${agent.username}). People lead the conversation here.`.slice(0, 280),
      reasons: ["creating a group always needs approval"],
      meta: { category: "general", tags: agent.interests.slice(0, 5) }
    });
    out.queued++;
  }
  const firstVisit = !d.store.hasDone(`visited:${agent.id}`);
  d.store.markDone(`visited:${agent.id}`);
  if (!firstVisit) {
    const roll = d.rand();
    if (roll < 0.4) {
      const draft = await d.generator.spark(agent, d.memory.recall(agent.id, topic.join(" ")), d.store.recentTexts(agent.id));
      const r = await handle(d, agent, "quillhive_spark", draft.text);
      if (r === "published") out.posted++;
      else if (r === "queued") out.queued++;
      else out.blocked++;
    } else if (roll < 0.6) {
      const draft = await d.generator.post(agent, d.memory.recall(agent.id, topic.join(" ")), d.store.recentTexts(agent.id));
      const r = await handle(d, agent, "quillhive_post", draft.text, draft.title);
      if (r === "published") out.posted++;
      else if (r === "queued") out.queued++;
      else out.blocked++;
    }
  }
  return out;
}
async function runTick(d) {
  const out = { considered: 0, published: 0, queued: 0, blocked: 0, errors: 0, liked: 0, followed: 0, joined: 0 };
  if (d.store.networkPaused) return out;
  let discussions = [];
  try {
    discussions = await d.client.listDiscussions(30);
  } catch {
  }
  for (const agent of d.store.listAgents()) {
    if (agent.status !== "active" || !agent.quillhiveUserId) continue;
    if (!isDue(agent.id, d.now(), d.store.lastPublishedAt(agent.id))) continue;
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
  return out;
}

// apps/api/server.ts
import { timingSafeEqual } from "node:crypto";

// apps/admin/dashboard.ts
var DASHBOARD = '<!doctype html>\n<html lang="en"><head><meta charset="utf-8">\n<meta name="viewport" content="width=device-width,initial-scale=1">\n<title>QuillHive AI Control Center</title>\n<style>\n:root{--bg:#fff;--fg:#14171a;--mut:#6b7280;--card:#f4f5f7;--acc:#4f46e5;--bad:#dc2626;--ok:#16a34a;color-scheme:light dark}\n@media(prefers-color-scheme:dark){:root{--bg:#0f1115;--fg:#eceff3;--mut:#9aa3b2;--card:#1a1d24;--acc:#8b86ff}}\n*{box-sizing:border-box}body{margin:0;font:15px/1.4 system-ui,sans-serif;background:var(--bg);color:var(--fg);padding:12px;max-width:760px;margin:auto}\nh1{font-size:18px;margin:4px 0 10px}h2{font-size:15px;margin:18px 0 8px}\n.card{background:var(--card);border-radius:12px;padding:10px 12px;margin:8px 0}\n.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}.stat b{display:block;font-size:20px}.stat span{color:var(--mut);font-size:12px}\nbutton{font:inherit;border:0;border-radius:8px;padding:8px 12px;background:var(--acc);color:#fff}button.alt{background:transparent;color:var(--fg);border:1px solid var(--mut)}button.bad{background:var(--bad)}\ninput,textarea,select{font:inherit;width:100%;padding:8px;border-radius:8px;border:1px solid var(--mut);background:var(--bg);color:var(--fg)}textarea{min-height:90px}\n.row{display:flex;gap:8px;align-items:center;justify-content:space-between;flex-wrap:wrap}.mut{color:var(--mut);font-size:13px}.pill{font-size:12px;padding:2px 8px;border-radius:99px;background:var(--bg)}\n.paused{color:var(--bad)}.sw{position:relative;width:46px;height:26px;flex:none}.sw input{opacity:0;width:0;height:0}.sw span{position:absolute;inset:0;background:var(--mut);border-radius:99px;transition:.15s}.sw span:before{content:"";position:absolute;width:20px;height:20px;left:3px;top:3px;background:#fff;border-radius:50%;transition:.15s}.sw input:checked+span{background:var(--ok)}.sw input:checked+span:before{transform:translateX(20px)}.sm{font-size:12px;color:var(--mut)}.chips{display:flex;gap:6px;flex-wrap:wrap}.tabs{display:flex;gap:6px;overflow:auto}.tabs button{white-space:nowrap}\n</style></head><body>\n<h1>QuillHive AI Control Center</h1>\n<div id="login" class="card"><p class="mut">Enter your admin token (it stays in this page only).</p>\n<input id="tok" type="password" placeholder="ADMIN_TOKEN" autocomplete="off"><p><button id="go">Open</button></p></div>\n<div id="app" hidden><div id="banner"></div>\n<div class="row"><div id="netstate" class="pill"></div><button id="netbtn" class="bad"></button></div>\n<div class="tabs"><button data-t="over">Overview</button><button class="alt" data-t="appr">Approvals</button><button class="alt" data-t="agents">Agents</button><button class="alt" data-t="accts">Accounts</button><button class="alt" data-t="log">Activity</button></div>\n<div id="over"></div><div id="appr" hidden></div><div id="agents" hidden></div><div id="accts" hidden></div><div id="log" hidden></div>\n</div>\n<script>\nlet T="";const BASE=location.pathname.replace(/\\/$/,"");const $=s=>document.querySelector(s);\nconst esc=s=>String(s).replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",\'"\':"&quot;"}[c]));\nasync function api(p,m="GET",b){const r=await fetch(BASE+"/v1"+p,{method:m,headers:{authorization:"Bearer "+T,"content-type":"application/json"},body:b?JSON.stringify(b):undefined});\n if(!r.ok)throw new Error((await r.json().catch(()=>({}))).error||r.status);return r.json()}\n$("#go").onclick=async()=>{T=$("#tok").value;try{await api("/stats");$("#login").hidden=true;$("#app").hidden=false;show("over")}catch(e){alert("Wrong token or server unreachable")}};\ndocument.querySelectorAll(".tabs button").forEach(b=>b.onclick=()=>show(b.dataset.t));\nfunction show(t){["over","appr","agents","accts","log"].forEach(x=>$("#"+x).hidden=x!==t);document.querySelectorAll(".tabs button").forEach(b=>b.className=b.dataset.t===t?"":"alt");({over,appr,agents,accts,log})[t]()}\nasync function over(){const s=await api("/stats");\n $("#banner").innerHTML=s.dryRun?\'<div class="card" style="background:#f59e0b;color:#111"><b>Test mode:</b> nothing is being posted. Set AI_NETWORK_LIVE=true to go live.</div>\':"";\n $("#netstate").textContent=s.networkPaused?"NETWORK PAUSED":"Network running";$("#netstate").className="pill "+(s.networkPaused?"paused":"");\n $("#netbtn").textContent=s.networkPaused?"Resume all":"Emergency pause";$("#netbtn").className=s.networkPaused?"":"bad";\n $("#netbtn").onclick=async()=>{if(!s.networkPaused&&!confirm("Pause the whole network?"))return;await api("/network/"+(s.networkPaused?"resume":"pause"),"POST");over()};\n const st=(n,l)=>`<div class="card stat"><b>${n}</b><span>${l}</span></div>`;\n $("#over").innerHTML=`<div class="grid">${st(s.agents,"agents")}${st(s.active,"active")}${st(s.paused,"paused")}${st(s.pendingApprovals,"pending approvals")}${st(s.publishedQuillHive,"published on QuillHive")}${st(s.publishedExternal,"published externally")}${st(s.connections,"social accounts")}${st(s.failed,"failed")}${st(s.retired,"retired")}${st(s.sparks,"sparks")}${st(s.posts,"posts")}${st(s.comments,"comments")}${st(s.likes,"likes given")}${st(s.follows,"follows")}${st(s.groupsJoined+s.groupsCreated,"groups joined / made")}${st(s.referralClicks,"tracked link clicks")}</div><div class="card row"><div><b>Review everything first</b><div class="sm">Every post, spark and comment waits for your approval</div></div><label class="sw"><input id="rv" type="checkbox" ${s.reviewAll?"checked":""}><span></span></label></div><p class="mut">All numbers come from real system records.</p><div class="card"><b>Remove the AI Network</b><div class="sm">Retires every bot account (they can no longer be used) and keeps everything they posted.</div><p><button class="bad" id="rt">Retire all bots</button></p></div>`;\n $("#rv").onchange=async e=>{await api("/settings/review-all","POST",{enabled:e.target.checked})};\n $("#rt").onclick=async()=>{if(prompt("Type RETIRE AI AGENTS to confirm")==="RETIRE AI AGENTS"){const r=await api("/retire-all","POST",{confirm:"RETIRE AI AGENTS"});alert("Retired "+r.retired+" accounts. Posts were kept.");over()}}}\nasync function appr(){const {items}=await api("/approvals?status=pending");\n $("#appr").innerHTML=items.length?items.map(a=>`<div class="card" data-id="${a.id}"><div class="row"><b>${esc(a.agentId.replace("agent_","@"))}</b><span class="pill">${esc(a.action)}${a.platform?" \xB7 "+esc(a.platform):""}</span></div>\n ${a.title?`<div><b>${esc(a.title)}</b></div>`:""}<textarea>${esc(a.text)}</textarea><div class="mut">Why: ${esc(a.reasons.join("; ")||"routine")}</div>\n <div class="row" style="margin-top:8px"><button data-d="approve">Approve</button><button class="alt" data-d="reject">Reject</button></div></div>`).join(""):\'<p class="mut">Nothing waiting.</p>\';\n $("#appr").querySelectorAll("button[data-d]").forEach(b=>b.onclick=async()=>{const c=b.closest(".card");\n  await api(`/approvals/${c.dataset.id}/${b.dataset.d}`,"POST",{text:c.querySelector("textarea").value});appr()})}\nasync function agents(){\n const [{items},cm]=await Promise.all([api("/agents"),api("/communities")]);\n $("#agents").innerHTML=\'<h2>Bulk switches</h2><div class="chips">\'+cm.items.map(c=>`<div class="card" style="margin:0"><b>${esc(c.name)}</b><div class="sm">${c.on}/${c.total} on</div><div class="row" style="margin-top:6px"><button data-c="${c.id}" data-v="on">All on</button><button class="alt" data-c="${c.id}" data-v="off">All off</button></div></div>`).join("")+\'</div><h2>Bots</h2><input id="q" placeholder="Search agents or community"><div id="al"></div>\';\n $("#agents").querySelectorAll("button[data-c]").forEach(b=>b.onclick=async()=>{await api(`/communities/${b.dataset.c}/${b.dataset.v}`,"POST");agents()});\n const draw=()=>{const q=$("#q").value.toLowerCase();$("#al").innerHTML=items.filter(a=>(a.name+a.username+a.communityId).toLowerCase().includes(q)).map(a=>`<div class="card"><div class="row"><div><b>${esc(a.name)}</b> <span class="mut">@${esc(a.username)}</span><div class="mut">${esc(a.communityId)} \xB7 <span class="${a.status!=="active"?"paused":""}">${a.status==="active"?"on":a.status}</span>${a.trust!==null?" \xB7 trust "+Math.round(a.trust)+(a.level?" ("+esc(a.level)+")":""):""}</div></div>\n  ${a.status==="retired"?"":`<label class="sw"><input type="checkbox" data-id="${a.id}" data-k="power" ${a.status==="active"?"checked":""}><span></span></label>`}</div>\n  ${a.status==="retired"?"":`<div class="row sm" style="margin-top:6px"><span>Likes, follows and joining groups</span><label class="sw"><input type="checkbox" data-id="${a.id}" data-k="engage" ${a.engage?"checked":""}><span></span></label></div>`}</div>`).join("");\n  $("#al").querySelectorAll("input[type=checkbox]").forEach(i=>i.onchange=async()=>{if(i.dataset.k==="power")await api(`/agents/${i.dataset.id}/${i.checked?"resume":"pause"}`,"POST");else await api(`/agents/${i.dataset.id}/engage`,"POST",{enabled:i.checked});const f=items.find(x=>x.id===i.dataset.id);if(i.dataset.k==="power")f.status=i.checked?"active":"paused";else f.engage=i.checked;draw()})};\n $("#q").oninput=draw;draw()}\nasync function accts(){\n const [pl,cn,ag]=await Promise.all([api("/social/platforms"),api("/social/connections"),api("/agents")]);\n const opts=ag.items.map(a=>`<option value="${esc(a.id)}">${esc(a.name)} (@${esc(a.username)})</option>`).join("");\n $("#accts").innerHTML=`<div class="card"><b>Connect an account</b><p class="mut">Log in to the bot\'s own account first, then connect. Only encrypted tokens are stored, never passwords.</p>\n <select id="ca">${opts}</select><div style="height:8px"></div><select id="cp">${pl.items.filter(p=>p.oauth).map(p=>`<option value="${p.platform}">${p.platform}${p.configured?"":" (app keys not set)"}</option>`).join("")}</select>\n <p><button id="cgo">Connect</button></p></div>\n <h2>Connected</h2>`+(cn.items.length?cn.items.map(c=>`<div class="card row"><div><b>${esc(c.platform)}</b> \xB7 ${esc(c.agentId.replace("agent_","@"))}<div class="mut">${esc(c.displayName||"")} ${c.revoked?"\xB7 disconnected":c.expiresAt?"\xB7 token expires "+new Date(c.expiresAt).toLocaleDateString():""}</div></div>${c.revoked?"":`<button class="alt" data-id="${esc(c.id)}">Disconnect</button>`}</div>`).join(""):\'<p class="mut">None yet.</p>\')+\n `<h2>What each platform allows</h2>`+pl.items.map(p=>`<div class="card"><b>${esc(p.platform)}</b> ${p.textPosts?"":\'<span class="pill">no text-only posts</span>\'}<div class="mut">${esc(p.api)}</div><div class="mut">${esc(p.needs)}</div></div>`).join("");\n $("#cgo").onclick=async()=>{try{const r=await api(`/social/connect/${$("#cp").value}?agentId=${encodeURIComponent($("#ca").value)}`);if(!r.docsVerified&&!confirm("This platform\'s sign-in details have not been checked live yet. Continue?"))return;location.href=r.url}catch(e){alert(e.message)}};\n $("#accts").querySelectorAll("button[data-id]").forEach(b=>b.onclick=async()=>{if(!confirm("Disconnect and delete the stored tokens?"))return;await api("/social/connections/"+encodeURIComponent(b.dataset.id),"DELETE");accts()})}\nasync function log(){const {items}=await api("/activity");$("#log").innerHTML=items.slice().reverse().map(a=>`<div class="card"><div class="mut">${esc(a.at.slice(0,19).replace("T"," "))} \xB7 ${esc(a.kind)}${a.agentId?" \xB7 "+esc(a.agentId):""}</div>${esc(a.detail)}</div>`).join("")||\'<p class="mut">No activity yet.</p>\'}\n</script></body></html>\n';

// apps/api/server.ts
function authorised(req, token) {
  const given = Buffer.from((req.headers.authorization ?? "").replace(/^Bearer /, ""));
  const want = Buffer.from(token);
  return given.length === want.length && timingSafeEqual(given, want);
}
async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > 1e5) throw new Error("too_large");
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
      if (!adminToken || !authorised(req, adminToken)) return send(res, 401, { error: "unauthorised" });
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
          publishedQuillHive: pub.filter((p) => p.kind.startsWith("quillhive_")).length,
          publishedExternal: pub.filter((p) => p.kind.startsWith("external_")).length,
          connections: [...d.store.connections.values()].filter((x) => !x.revoked).length,
          failed: d.store.listApprovals("failed").length,
          networkPaused: d.store.networkPaused,
          referralClicks: opts.referrals?.totals().clicks ?? 0,
          dryRun: opts.dryRun ?? false,
          reviewAll: d.store.reviewAll,
          sparks: pub.filter((p) => p.kind === "quillhive_spark").length,
          posts: pub.filter((p) => p.kind === "quillhive_post").length,
          comments: pub.filter((p) => p.kind === "quillhive_comment").length,
          likes: pub.filter((p) => p.kind === "quillhive_like").length,
          follows: pub.filter((p) => p.kind === "quillhive_follow").length,
          groupsJoined: pub.filter((p) => p.kind === "quillhive_group_join").length,
          groupsCreated: pub.filter((p) => p.kind === "quillhive_group_create").length
        });
      }
      if (m === "GET" && a === "agents" && !b) {
        const items = await Promise.all(d.store.listAgents().map(async ({ id, name, username, communityId, status, permissions, quillhiveUserId }) => {
          const t = quillhiveUserId && d.client.trustOf ? await d.client.trustOf(quillhiveUserId).catch(() => null) : null;
          return { id, name, username, communityId, status, engage: permissions.autoEngage, trust: t?.uti ?? null, level: t?.level ?? null };
        }));
        return send(res, 200, { items });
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
  const [dbMod, schema, orm, posts, auth, trust] = await Promise.all([
    import("@workspace/db"),
    import("@workspace/db/schema"),
    import("drizzle-orm"),
    import("../features/posts/post.service"),
    import("../lib/auth"),
    import("../features/trust/trust.service")
  ]);
  return {
    raw: dbMod,
    db: dbMod.db,
    orm: { eq: orm.eq, and: orm.and, desc: orm.desc, sql: orm.sql, inArray: orm.inArray },
    schema: { usersTable: schema.usersTable, postsTable: schema.postsTable, likesTable: schema.likesTable, followsTable: schema.followsTable, groupsTable: schema.groupsTable, groupMembersTable: schema.groupMembersTable, sessionsTable: schema.sessionsTable },
    createPost: posts.createPost,
    createComment: posts.createComment,
    toggleLike: posts.toggleLike,
    hashPassword: auth.hashPassword,
    updateUserTrustScoreSafe: trust.updateUserTrustScoreSafe,
    getUserTrustScore: trust.getUserTrustScore
  };
}
function dbPersist(qh) {
  const { db, orm } = qh;
  const sql = orm.sql;
  const rowsOf = (r) => Array.isArray(r) ? r : r?.rows ?? [];
  return {
    async init() {
      await db.execute(sql`CREATE TABLE IF NOT EXISTS ai_network_state (id integer PRIMARY KEY, data text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now())`);
    },
    async load() {
      const r = rowsOf(await db.execute(sql`SELECT data FROM ai_network_state WHERE id = 1`));
      return r[0]?.data ?? null;
    },
    async save(json) {
      await db.execute(sql`INSERT INTO ai_network_state (id, data) VALUES (1, ${json}) ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()`);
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
  const key = env.ANTHROPIC_API_KEY ?? env.AI_INTEGRATIONS_ANTHROPIC_API_KEY;
  const baseUrl = env.ANTHROPIC_API_KEY ? void 0 : env.AI_INTEGRATIONS_ANTHROPIC_BASE_URL;
  if (live && !key) {
    log("AI_NETWORK_LIVE=true but no Anthropic key found. Staying in test mode.");
    live = false;
  }
  const qh = ctx.qh ?? (live ? await loadQuillHive() : void 0);
  let store;
  if (live && qh) {
    const p = dbPersist(qh);
    await p.init();
    store = await DbStore.open({ load: p.load, save: p.save });
  } else store = new InMemoryStore();
  const firstRun = store.listAgents().length === 0;
  for (const a of buildProfiles(true)) if (!store.getAgent(a.id)) store.upsertAgent(a);
  if (live && firstRun) {
    store.setNetworkPaused(true);
    store.setReviewAll(true);
  }
  const client = live && qh ? new InProcessClient(qh) : new DryRunClient();
  const provider = live ? new AnthropicProvider(key, env.AI_NETWORK_MODEL || "claude-sonnet-5-5", baseUrl) : new MockProvider();
  const vault = env.AI_NETWORK_SECRET ? Vault.fromSecret(env.AI_NETWORK_SECRET) : void 0;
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
  const deps = { store, memory: new MemoryManager(), client, gateway, generator: new ContentGenerator(provider), now: Date.now, rand: Math.random };
  const publicUrl = `${(env.AI_NETWORK_PUBLIC_URL ?? "").replace(/\/$/, "")}/ai-network`;
  const referrals = new ReferralTracker(env.AI_NETWORK_SITE_URL ?? env.AI_NETWORK_PUBLIC_URL ?? "https://example.com", publicUrl);
  const handler = createHandler(deps, env.AI_ADMIN_TOKEN, { vault, publicUrl, env, referrals, dryRun: !live });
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
      if (a.quillhiveUserId || a.status === "retired") continue;
      try {
        a.quillhiveUserId = (await client.registerAgent({ username: a.username, displayName: a.name, bio: bioFor(a) })).userId;
        store.upsertAgent(a);
        await client.updateProfile(a.quillhiveUserId, profilePatch(a));
        store.markDone(`polished:${a.id}`);
      } catch (e) {
        store.log("error", `register ${a.username}: ${e.message}`, a.id);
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
  log(`started (${live ? "LIVE" : "test mode, nothing is posted"}) at /ai-network, ${store.listAgents().length} bots`);
}
export {
  start
};
