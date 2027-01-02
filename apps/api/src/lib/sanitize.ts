// Server-side HTML sanitiser for stored rich text.
//
// This is a small hand-written scanner, NOT a regex replace: the previous
// regex required whitespace before attributes, so `<img/src=x/onerror=…>`
// (slashes are attribute separators in HTML) passed through untouched,
// stored XSS. The scanner tokenises tags the way a browser does
// (whitespace OR "/" separators, quoted/unquoted values, duplicate
// attributes first-wins, comments/doctype/CDATA dropped) and rebuilds
// only allowlisted tags/attributes from scratch. Anything it cannot
// parse as a tag is escaped as text, never passed through raw.

const ALLOWED_TAGS = new Set([
  "p", "br", "strong", "em", "u", "s", "code", "pre", "blockquote",
  "h1", "h2", "h3", "h4", "ul", "ol", "li", "a", "img", "hr",
  "span", "div", "figure", "figcaption",
]);

const VOID_TAGS = new Set(["br", "img", "hr"]);

// Tags whose *contents* are also dropped: keeping the text of a script,
// style, template, SVG/MathML (foreign content is the classic mXSS
// vector) or form control would re-arm it when the output is reparsed.
const DROP_CONTENT_TAGS = new Set([
  "script", "style", "iframe", "object", "embed", "form", "button",
  "textarea", "title", "noscript", "template", "svg", "math",
  "select", "option", "input", "link", "meta", "base", "frame",
  "frameset", "applet", "xmp", "noembed", "noframes", "listing",
]);

const ALLOWED_ATTR: Record<string, Set<string>> = {
  a: new Set(["href", "name", "target", "rel"]),
  img: new Set(["src", "alt", "title", "width", "height"]),
  span: new Set(["class"]),
  div: new Set(["class"]),
  code: new Set(["class"]),
};

interface ParsedTag {
  name: string;
  closing: boolean;
  selfClosing: boolean;
  attrs: Array<{ name: string; value: string }>;
  /** Index just past the closing ">". */
  end: number;
}

/**
 * Parse a tag starting at html[start] === "<". Returns null when what
 * follows is not a tag (the "<" is then literal text).
 */
function parseTag(html: string, start: number): ParsedTag | null {
  let i = start + 1;
  let closing = false;
  if (html[i] === "/") {
    closing = true;
    i += 1;
  }
  const nameMatch = /^[a-zA-Z][a-zA-Z0-9:-]*/.exec(html.slice(i));
  if (!nameMatch) return null;
  const name = nameMatch[0].toLowerCase();
  i += nameMatch[0].length;

  const attrs: ParsedTag["attrs"] = [];
  const seen = new Set<string>();
  let selfClosing = false;

  for (;;) {
    // Attribute separators: whitespace and/or "/" (the <img/src=x> form).
    while (i < html.length && /[\s/]/.test(html[i]!)) {
      if (html[i] === "/" && html[i + 1] === ">") {
        selfClosing = true;
        i += 1;
        break;
      }
      i += 1;
    }
    if (i >= html.length) return null; // unterminated tag: literal text
    if (html[i] === ">") {
      return { name, closing, selfClosing, attrs, end: i + 1 };
    }
    const attrMatch = /^[^\s/>=]+/.exec(html.slice(i));
    if (!attrMatch) return null;
    const attrName = attrMatch[0].toLowerCase();
    i += attrMatch[0].length;
    while (i < html.length && /\s/.test(html[i]!)) i += 1;
    let value = "";
    if (html[i] === "=") {
      i += 1;
      while (i < html.length && /\s/.test(html[i]!)) i += 1;
      const quote = html[i];
      if (quote === '"' || quote === "'") {
        const close = html.indexOf(quote, i + 1);
        if (close === -1) return null;
        value = html.slice(i + 1, close);
        i = close + 1;
      } else {
        // Unquoted value runs to whitespace or ">" ("/" belongs to it).
        const valueMatch = /^[^\s>]*/.exec(html.slice(i));
        value = valueMatch![0];
        i += value.length;
        if (value.endsWith("/") && html[i] === ">") {
          value = value.slice(0, -1);
          selfClosing = true;
        }
      }
    }
    // Browsers honour the first duplicate attribute; later ones are dead.
    if (!seen.has(attrName)) {
      seen.add(attrName);
      attrs.push({ name: attrName, value });
    }
  }
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ",
  colon: ":", tab: "\t", newline: "\n",
};

/** Decode HTML entities (named + numeric, with or without ";"). */
export function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&#x([0-9a-fA-F]+);?/g, (_, hex: string) => {
      const code = parseInt(hex, 16);
      return code <= 0x10ffff ? String.fromCodePoint(code) : "";
    })
    .replace(/&#(\d+);?/g, (_, dec: string) => {
      const code = parseInt(dec, 10);
      return code <= 0x10ffff ? String.fromCodePoint(code) : "";
    })
    .replace(/&([a-zA-Z]+);?/g, (match, name: string) =>
      NAMED_ENTITIES[name.toLowerCase()] ?? match,
    );
}

function escapeAttrValue(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/**
 * A URL attribute value is safe only as http(s), mailto (links), or a
 * same-site relative reference. data: is rejected for both href and src
 * (data:text/html navigation, data:image/svg+xml script), as are
 * javascript:/vbscript:/file:/blob:, protocol-relative //host and
 * backslash variants, and entity/control-character disguises of any of
 * those (browsers strip tabs/newlines inside schemes).
 */
function safeUrlAttr(tag: string, rawValue: string): string | null {
  const decoded = decodeHtmlEntities(rawValue)
    .replace(/[\u0000-\u0020\u007f]/g, (ch, offset: number, whole: string) =>
      // Strip leading controls/space and any tab/newline/CR anywhere
      // (scheme smuggling); keep ordinary spaces inside paths.
      offset === 0 || /[\t\n\r]/.test(ch) || /^[\u0000-\u0020]*$/.test(whole.slice(0, offset + 1))
        ? ""
        : ch,
    )
    .trim();
  if (!decoded) return null;
  // Quotes/brackets/backticks or a smuggled "/onerror=" tail (the
  // unquoted-value form of <img/src=x/onerror=…>) are never a real URL.
  if (/[\s"'<>`]/.test(decoded) || /\/on[a-z]+=/i.test(decoded)) return null;
  if (/^[\\/]{2}/.test(decoded)) return null; // //host, \\host, /\host
  const scheme = decoded.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):/)?.[1]?.toLowerCase();
  if (!scheme) return decoded; // relative reference (/path, #frag, page)
  if (scheme === "http" || scheme === "https") return decoded;
  if (scheme === "mailto" && tag === "a") return decoded;
  return null;
}

function renderAllowedTag(tag: ParsedTag): string {
  const allowed = ALLOWED_ATTR[tag.name];
  let out = `<${tag.name}`;
  if (allowed) {
    for (const attr of tag.attrs) {
      if (!allowed.has(attr.name)) continue;
      const value = decodeHtmlEntities(attr.value);
      if (attr.name === "href" || attr.name === "src") {
        const safe = safeUrlAttr(tag.name, attr.value);
        if (safe === null) continue;
        out += ` ${attr.name}="${escapeAttrValue(safe)}"`;
      } else if (attr.name === "class") {
        const clean = value.replace(/[^\w\s-]/g, "").trim();
        if (clean) out += ` class="${escapeAttrValue(clean)}"`;
      } else if (attr.name === "width" || attr.name === "height") {
        if (/^\d{1,5}$/.test(value.trim())) out += ` ${attr.name}="${value.trim()}"`;
      } else if (attr.name === "rel" || attr.name === "target") {
        // Forced below; author-supplied values are ignored.
        continue;
      } else {
        out += ` ${attr.name}="${escapeAttrValue(value)}"`;
      }
    }
  }
  if (tag.name === "a") out += ` rel="noopener noreferrer nofollow" target="_blank"`;
  out += ">";
  if (tag.selfClosing && !VOID_TAGS.has(tag.name)) out += `</${tag.name}>`;
  return out;
}

export function sanitizeRichText(html: string): string {
  if (!html) return "";
  let out = "";
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf("<", i);
    if (lt === -1) {
      out += html.slice(i);
      break;
    }
    out += html.slice(i, lt);

    // Comments, doctype/CDATA and processing instructions are dropped
    // whole (conditional-comment and CDATA reparsing tricks included).
    if (html.startsWith("<!--", lt)) {
      const close = html.indexOf("-->", lt + 4);
      i = close === -1 ? html.length : close + 3;
      continue;
    }
    if (html.startsWith("<![CDATA[", lt)) {
      const close = html.indexOf("]]>", lt + 9);
      i = close === -1 ? html.length : close + 3;
      continue;
    }
    if (html.startsWith("<!", lt) || html.startsWith("<?", lt)) {
      const close = html.indexOf(">", lt + 2);
      i = close === -1 ? html.length : close + 1;
      continue;
    }

    const tag = parseTag(html, lt);
    if (!tag) {
      out += "&lt;";
      i = lt + 1;
      continue;
    }
    i = tag.end;

    if (DROP_CONTENT_TAGS.has(tag.name)) {
      if (!tag.closing && !tag.selfClosing && !VOID_TAGS.has(tag.name)) {
        // Skip to the matching close tag (nesting-aware for same name).
        const closePattern = new RegExp(`</?${tag.name}(?=[\\s/>])`, "gi");
        closePattern.lastIndex = i;
        let depth = 1;
        let match: RegExpExecArray | null;
        let consumed = false;
        while ((match = closePattern.exec(html)) !== null) {
          const inner = parseTag(html, match.index);
          if (!inner) continue;
          closePattern.lastIndex = inner.end;
          if (inner.closing) {
            depth -= 1;
            if (depth === 0) {
              i = inner.end;
              consumed = true;
              break;
            }
          } else if (!inner.selfClosing) {
            depth += 1;
          }
        }
        if (!consumed) i = html.length;
      }
      continue;
    }

    if (!ALLOWED_TAGS.has(tag.name)) continue; // drop tag, keep its text
    if (tag.closing) {
      if (!VOID_TAGS.has(tag.name)) out += `</${tag.name}>`;
      continue;
    }
    out += renderAllowedTag(tag);
  }
  return out;
}

/**
 * Plain-text form of user input: markup removed, entities decoded.
 * Decoding happens BEFORE a final tag strip, so "&lt;img onerror&gt;"
 * cannot be laundered back into live markup for any sink that renders
 * the result as HTML (poll question -> post content, RSS description).
 */
export function sanitizePlain(text: string): string {
  if (!text) return "";
  let result = text;
  for (let pass = 0; pass < 3; pass += 1) {
    const stripped = stripTagsToText(result);
    const decoded = decodeHtmlEntities(stripped);
    if (decoded === result) {
      result = decoded;
      break;
    }
    result = decoded;
    // If decoding produced markup, loop and strip it again.
    if (!/<[a-zA-Z/!]/.test(result) && !/&(?:#\d+|#x[0-9a-fA-F]+|[a-zA-Z]+);/.test(result)) break;
  }
  return stripTagsToText(result).trim();
}

function stripTagsToText(html: string): string {
  let out = "";
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf("<", i);
    if (lt === -1) {
      out += html.slice(i);
      break;
    }
    out += html.slice(i, lt);
    if (html.startsWith("<!--", lt)) {
      const close = html.indexOf("-->", lt + 4);
      i = close === -1 ? html.length : close + 3;
      continue;
    }
    const tag = parseTag(html, lt);
    if (!tag) {
      out += "<";
      i = lt + 1;
      continue;
    }
    i = tag.end;
    if (DROP_CONTENT_TAGS.has(tag.name) && !tag.closing && !tag.selfClosing) {
      const closePattern = new RegExp(`</${tag.name}(?=[\\s/>])`, "gi");
      closePattern.lastIndex = i;
      const match = closePattern.exec(html);
      if (!match) {
        i = html.length;
      } else {
        const inner = parseTag(html, match.index);
        i = inner ? inner.end : match.index + match[0].length;
      }
    }
  }
  return out;
}

/**
 * The fields of a stored post, re-sanitised for publication. Drafts and
 * scheduled posts may hold pre-sanitiser (or bypass-era) markup, so every
 * publish flip runs the stored row through this in the same update.
 */
export function sanitizedPostFields(post: {
  type?: string | null;
  title?: string | null;
  content?: string | null;
  excerpt?: string | null;
}): { title: string | null; content: string; excerpt: string | null } {
  const isSpark = post.type === "spark";
  return {
    title: post.title ? sanitizePlain(post.title).slice(0, 180) : null,
    content: isSpark
      ? sanitizePlain(post.content ?? "").slice(0, 280)
      : sanitizeRichText(post.content ?? ""),
    excerpt: post.excerpt ? sanitizePlain(post.excerpt).slice(0, 500) : null,
  };
}
