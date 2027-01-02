import { describe, expect, it, vi } from "vitest";

vi.mock("@workspace/db", () => ({ db: {} }));

import {
  assertPublicHttpUrl,
  fetchPublicHttpUrl,
  isPrivateAddress,
  parseIpv6Groups,
  SsrfBlockedError,
} from "../lib/ssrf";
import { sanitizePlain, sanitizeRichText, sanitizedPostFields } from "../lib/sanitize";
import { renderRss } from "../features/distribution/rss.routes";
import { isAllowedPushEndpoint, isValidPushKeys } from "../features/notifications/pushEndpoint";
import {
  isInlineSafeMimeType,
  isScriptBearingMimeType,
  safeDownloadFilename,
  safeFileServing,
} from "../features/uploads/upload.logic";
import { validateCreateAd } from "../features/ads/ad.logic";

describe("SSRF: IPv6 encodings of private addresses", () => {
  it("parses mapped/compatible addresses in dotted and hex forms", () => {
    expect(parseIpv6Groups("::ffff:127.0.0.1")).toEqual([0, 0, 0, 0, 0, 0xffff, 0x7f00, 1]);
    expect(parseIpv6Groups("::ffff:7f00:1")).toEqual([0, 0, 0, 0, 0, 0xffff, 0x7f00, 1]);
    expect(parseIpv6Groups("0:0:0:0:0:ffff:7f00:0001")).toEqual([0, 0, 0, 0, 0, 0xffff, 0x7f00, 1]);
    expect(parseIpv6Groups("2606:4700:4700::1111")).toEqual([
      0x2606, 0x4700, 0x4700, 0, 0, 0, 0, 0x1111,
    ]);
    expect(parseIpv6Groups("not-an-ip")).toBeNull();
  });

  it("classifies every private encoding as private", () => {
    for (const ip of [
      "::ffff:7f00:1", // 127.0.0.1 hex-mapped (the reported bypass)
      "::ffff:127.0.0.1",
      "0:0:0:0:0:ffff:7f00:1",
      "::ffff:a00:1", // 10.0.0.1
      "::ffff:a9fe:a9fe", // 169.254.169.254 metadata
      "::ffff:8.8.8.8", // mapped form is never a legitimate target
      "::7f00:1", // IPv4-compatible
      "::127.0.0.1",
      "64:ff9b::7f00:1", // NAT64 embedding loopback
      "64:ff9b:1::a9fe:a9fe", // local-use NAT64 embedding metadata
      "2002:7f00:1::1", // 6to4 embedding loopback
      "2002:a00:1::1", // 6to4 embedding 10.0.0.1
      "2001:0:7f00:1::1", // Teredo
      "100::1", // discard-only
      "2001:db8::1", // documentation
      "3fff::1", // documentation
      "2001:2::1", // benchmarking
      "2001:20::1", // ORCHIDv2
      "fec0::1", // deprecated site-local
      "5f00::1", // SRv6 SIDs
      "fe80::1%eth0", // link-local with zone id
      "fd00::1",
      "ff02::1",
      "::1",
      "::",
    ]) {
      expect(isPrivateAddress(ip), ip).toBe(true);
    }
    for (const ip of ["2606:4700:4700::1111", "2001:4860:4860::8888", "2002:808:808::1"]) {
      expect(isPrivateAddress(ip), ip).toBe(false);
    }
  });

  it("keeps IPv4 special ranges precise", () => {
    for (const ip of ["192.0.2.1", "198.51.100.1", "203.0.113.1", "192.88.99.1", "240.0.0.1"]) {
      expect(isPrivateAddress(ip), ip).toBe(true);
    }
    // Neighbours of the /24 documentation ranges are public.
    for (const ip of ["198.51.101.1", "203.0.114.1", "192.0.3.1"]) {
      expect(isPrivateAddress(ip), ip).toBe(false);
    }
  });

  it("rejects mapped literals, trailing-dot localhost and intranet names", async () => {
    for (const url of [
      "http://[::ffff:7f00:1]/admin",
      "http://[0:0:0:0:0:ffff:a9fe:a9fe]/latest/meta-data/",
      "http://[64:ff9b::a9fe:a9fe]/",
      "http://localhost./admin",
      "http://foo.localhost./admin",
      "https://printer.local/hook",
      "https://metadata.internal/hook",
      "https://intranet/hook",
      "http://0x7f000001/admin",
      "http://2130706433/admin",
      "http://0177.0.0.1/admin",
    ]) {
      await expect(assertPublicHttpUrl(url), url).rejects.toBeInstanceOf(SsrfBlockedError);
    }
  });

  it("rejects hostnames resolving to mapped/private addresses", async () => {
    const lookupFn = async () => [{ address: "::ffff:7f00:1" }];
    await expect(assertPublicHttpUrl("https://hooks.example.com/x", lookupFn))
      .rejects.toBeInstanceOf(SsrfBlockedError);
  });

  it("re-validates every redirect hop and caps the chain", async () => {
    const publicLookup = async () => [{ address: "93.184.216.34" }];
    const toPrivate = async (url: URL) =>
      url.hostname === "example.com"
        ? new Response(null, { status: 302, headers: { location: "http://[::ffff:7f00:1]/admin" } })
        : new Response("ok", { status: 200 });
    await expect(
      fetchPublicHttpUrl("https://example.com/start", {}, { lookupFn: publicLookup, fetchFn: toPrivate }),
    ).rejects.toBeInstanceOf(SsrfBlockedError);

    const loop = async () =>
      new Response(null, { status: 302, headers: { location: "https://example.com/next" } });
    await expect(
      fetchPublicHttpUrl("https://example.com/start", {}, { lookupFn: publicLookup, fetchFn: loop, maxRedirects: 2 }),
    ).rejects.toBeInstanceOf(SsrfBlockedError);

    // maxRedirects: 0 (webhooks) returns the 3xx instead of following it.
    const { response } = await fetchPublicHttpUrl(
      "https://example.com/hook",
      { method: "POST" },
      { lookupFn: publicLookup, fetchFn: loop, maxRedirects: 0 },
    );
    expect(response.status).toBe(302);
  });
});

describe("sanitiser bypasses", () => {
  it("neutralises slash-separated attributes", () => {
    for (const payload of [
      "<img/src=x/onerror=alert(1)>",
      "<img/src=\"x\"/onerror=\"alert(1)\">",
      "<a/href=\"javascript:alert(1)\">click</a>",
      "<p/onmouseover=alert(1)>hover</p>",
      "<svg/onload=alert(1)>",
    ]) {
      const out = sanitizeRichText(payload);
      expect(out, payload).not.toMatch(/\son\w+\s*=/i);
      expect(out, payload).not.toContain("javascript:");
      expect(out, payload).not.toContain("<svg");
    }
    expect(sanitizeRichText("<img/src=x/onerror=alert(1)>")).toBe("<img>");
  });

  it("rejects data: and other dangerous URL schemes, incl. disguised ones", () => {
    for (const payload of [
      '<a href="data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==">x</a>',
      '<img src="data:image/svg+xml,<svg onload=alert(1)>">',
      '<a href="JaVaScRiPt:alert(1)">x</a>',
      '<a href="&#106;avascript:alert(1)">x</a>',
      '<a href="java\tscript:alert(1)">x</a>',
      '<a href="  javascript:alert(1)">x</a>',
      '<a href="vbscript:msgbox(1)">x</a>',
      '<a href="//evil.example/phish">x</a>',
      '<img src="\\\\evil.example/x.png">',
    ]) {
      const out = sanitizeRichText(payload);
      expect(out, payload).not.toMatch(/href=|src=/);
    }
  });

  it("keeps legitimate rich text and safe links", () => {
    const out = sanitizeRichText(
      '<p>Hello <strong>world</strong> <a href="https://example.com/a?b=1&c=2">link</a> ' +
        '<a href="/post/3">local</a> <img src="https://cdn.example/x.png" alt="x"></p>',
    );
    expect(out).toContain("<strong>world</strong>");
    expect(out).toContain('href="https://example.com/a?b=1&amp;c=2"');
    expect(out).toContain('href="/post/3"');
    expect(out).toContain('src="https://cdn.example/x.png"');
    expect(out).toContain('rel="noopener noreferrer nofollow"');
  });

  it("drops script/style/foreign-content with their contents", () => {
    expect(sanitizeRichText("<script>alert(1)</script>ok")).toBe("ok");
    expect(sanitizeRichText("<style>x{}</style>ok")).toBe("ok");
    expect(sanitizeRichText("<math><mtext><script>alert(1)</script></mtext></math>ok")).toBe("ok");
    expect(sanitizeRichText("<template><img src=x onerror=alert(1)></template>ok")).toBe("ok");
    expect(sanitizeRichText("<!-- <img src=x onerror=alert(1)> -->ok")).toBe("ok");
    expect(sanitizeRichText("<unknown>kept text</unknown>")).toBe("kept text");
    expect(sanitizeRichText("a < b")).toBe("a &lt; b");
  });

  it("is idempotent (publish/RSS re-sanitisation)", () => {
    const once = sanitizeRichText('<p><a href="https://example.com/?a=1&b=2">x</a></p>');
    expect(sanitizeRichText(once)).toBe(once);
  });

  it("sanitizePlain cannot launder entities back into markup", () => {
    expect(sanitizePlain("&lt;img src=x onerror=alert(1)&gt;")).toBe("");
    expect(sanitizePlain("&amp;lt;img src=x onerror=alert(1)&amp;gt;")).toBe("");
    expect(sanitizePlain("<b>Bold</b> &amp; brave")).toBe("Bold & brave");
    expect(sanitizePlain("a &lt; b")).toBe("a < b");
  });

  it("sanitizedPostFields cleans a stored draft for publication", () => {
    const clean = sanitizedPostFields({
      type: "post",
      title: "<img/src=x/onerror=alert(1)>Title",
      content: "<p>hi</p><img/src=x/onerror=alert(1)>",
      excerpt: "&lt;script&gt;alert(1)&lt;/script&gt;excerpt",
    });
    expect(clean.title).toBe("Title");
    expect(clean.content).toBe("<p>hi</p><img>");
    expect(clean.excerpt).not.toContain("<script>");
    const spark = sanitizedPostFields({ type: "spark", content: "<b>hi</b> there" });
    expect(spark.content).toBe("hi there");
  });
});

describe("RSS stored HTML", () => {
  it("sanitises title, description, author and content:encoded", () => {
    const xml = renderRss("Channel", "https://example.com", "desc", [
      {
        id: 1,
        title: "<img/src=x/onerror=alert(1)>Hello",
        excerpt: null,
        content: '<p>body</p><script>alert(1)</script><img/src=x/onerror=alert(2)>',
        imageUrl: "javascript:alert(1)",
        authorName: "<svg onload=alert(1)>Ann",
        authorUsername: "ann",
        createdAt: new Date("2027-01-01T00:00:00Z"),
      },
    ]);
    expect(xml).not.toContain("<script>");
    expect(xml).not.toMatch(/\son\w+\s*=/i);
    expect(xml).not.toContain("javascript:");
    expect(xml).toContain("<p>body</p>");
    expect(xml).toContain("Hello");
  });
});

describe("push endpoint allowlist", () => {
  it("accepts known browser push services", () => {
    for (const endpoint of [
      "https://fcm.googleapis.com/fcm/send/abc123",
      "https://updates.push.services.mozilla.com/wpush/v2/abc123",
      "https://web.push.apple.com/QABC123",
      "https://ams02p.notify.windows.com/?token=abc123",
    ]) {
      expect(isAllowedPushEndpoint(endpoint, {}), endpoint).toBe(true);
    }
  });

  it("rejects SSRF endpoints", () => {
    for (const endpoint of [
      "https://169.254.169.254/latest/meta-data/",
      "https://[::ffff:7f00:1]/admin",
      "http://fcm.googleapis.com/fcm/send/abc",
      "https://fcm.googleapis.com.evil.example/fcm/send/abc",
      "https://evil.example/fcm/send/abc",
      "https://user:pass@fcm.googleapis.com/fcm/send/abc",
      "https://fcm.googleapis.com:8443/fcm/send/abc",
      "https://fcm.googleapis.com/",
      "not a url",
    ]) {
      expect(isAllowedPushEndpoint(endpoint, {}), endpoint).toBe(false);
    }
    expect(
      isAllowedPushEndpoint("https://push.example.org/up/abc", {
        PUSH_ENDPOINT_ALLOWED_HOSTS: "push.example.org",
      } as NodeJS.ProcessEnv),
    ).toBe(true);
  });

  it("validates key shapes", () => {
    const p256dh = Buffer.concat([Buffer.from([0x04]), Buffer.alloc(64, 1)]).toString("base64url");
    const auth = Buffer.alloc(16, 2).toString("base64url");
    expect(isValidPushKeys({ p256dh, auth })).toBe(true);
    expect(isValidPushKeys({ p256dh: "AAAA", auth })).toBe(false);
    expect(isValidPushKeys({ p256dh, auth: "AA" })).toBe(false);
  });
});

describe("upload serving safety", () => {
  it("only exact inline-safe types render inline", () => {
    expect(isInlineSafeMimeType("image/png")).toBe(true);
    expect(isInlineSafeMimeType("application/pdf")).toBe(true);
    for (const mime of ["text/xml", "application/xml", "text/plain", "text/csv", "image/svg+xml", "application/json"]) {
      expect(isInlineSafeMimeType(mime), mime).toBe(false);
      expect(safeFileServing(mime), mime).toEqual({
        contentType: "application/octet-stream",
        disposition: "attachment",
        sandbox: true,
      });
    }
    expect(isScriptBearingMimeType("text/xml")).toBe(true);
    expect(isScriptBearingMimeType("application/atom+xml")).toBe(true);
    expect(safeFileServing("image/png").disposition).toBe("inline");
  });

  it("download filename extension comes from the MIME type", () => {
    expect(safeDownloadFilename("evil.html", "text/plain")).toBe("evil.txt");
    expect(safeDownloadFilename('a/b"c.xml', "application/xml")).toBe("abc.xml");
    expect(safeDownloadFilename("", "text/csv")).toBe("file.csv");
  });
});

describe("ad destination private-host check", () => {
  const base = {
    headline: "A headline",
    body: "Ad body text",
    callToAction: "learn_more",
    budgetUsd: 50,
    durationDays: 7,
  };
  it("rejects IPv6-mapped private destinations", () => {
    for (const destinationUrl of [
      "http://[::ffff:7f00:1]/landing",
      "http://[64:ff9b::a9fe:a9fe]/landing",
      "https://localhost./landing",
    ]) {
      expect(validateCreateAd({ ...base, destinationUrl }).ok, destinationUrl).toBe(false);
    }
    expect(validateCreateAd({ ...base, destinationUrl: "https://example.com/landing" }).ok).toBe(true);
  });
});
