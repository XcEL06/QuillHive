interface Entry<T> {
  value: T;
  expiresAt: number;
}

const MAX_ENTRIES = 500;
const store = new Map<string, Entry<unknown>>();

export function memGet<T>(key: string): T | null {
  const e = store.get(key) as Entry<T> | undefined;
  if (!e) return null;
  if (e.expiresAt < Date.now()) {
    store.delete(key);
    return null;
  }
  store.delete(key);
  store.set(key, e);
  return e.value;
}

export function memSet<T>(key: string, value: T, ttlSeconds: number): void {
  if (store.size >= MAX_ENTRIES) {
    const firstKey = store.keys().next().value;
    if (firstKey !== undefined) store.delete(firstKey);
  }
  store.set(key, { value, expiresAt: Date.now() + ttlSeconds * 1000 });
}

export function memDeletePattern(prefix: string): void {
  // Accept Redis-style patterns ("feed:*") as well as bare prefixes
  // ("feed:"): a literal "*" never appears in a key, so treating the
  // pattern as a prefix silently deleted nothing.
  const bare = prefix.replace(/\*+$/, "");
  for (const k of store.keys()) {
    if (k.startsWith(bare)) store.delete(k);
  }
}

export function memDelete(key: string): void {
  store.delete(key);
}

export function memSize(): number {
  return store.size;
}
