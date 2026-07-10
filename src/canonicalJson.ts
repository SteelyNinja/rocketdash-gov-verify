/**
 * Canonical JSON serializer (plan §7.1). ONE serializer shared by the frontend, API, and
 * verifier so an EIP-712 `choice`/`choicesJson` string produces byte-identical output
 * everywhere — a byte mismatch would silently change the signed digest.
 *
 * Rules:
 *  - UTF-8, no insignificant whitespace.
 *  - Object keys sorted: integer-like keys FIRST in ascending NUMERIC order (matching JS
 *    object enumeration — `{"2":…,"10":…}` emits "2" before "10", NOT lexicographic),
 *    then all other keys lexicographically.
 *  - Strings via JSON.stringify (correct escaping); numbers must be finite.
 */

const INTEGER_KEY = /^(0|[1-9]\d*)$/;

function compareKeys(a: string, b: string): number {
  const na = INTEGER_KEY.test(a);
  const nb = INTEGER_KEY.test(b);
  if (na && nb) {
    // ascending numeric: shorter digit string is smaller; equal length -> lexicographic
    if (a.length !== b.length) return a.length - b.length;
    return a < b ? -1 : a > b ? 1 : 0;
  }
  if (na) return -1; // integer-like keys before string keys
  if (nb) return 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

function serialize(value: unknown): string {
  if (value === null) return "null";
  const t = typeof value;
  if (t === "number") {
    if (!Number.isFinite(value as number)) {
      throw new Error("canonicalJson: non-finite number");
    }
    return JSON.stringify(value);
  }
  if (t === "boolean") return (value as boolean) ? "true" : "false";
  if (t === "string") return JSON.stringify(value);
  if (Array.isArray(value)) {
    return "[" + value.map(serialize).join(",") + "]";
  }
  if (t === "object") {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj).sort(compareKeys);
    return (
      "{" +
      keys.map((k) => JSON.stringify(k) + ":" + serialize(obj[k])).join(",") +
      "}"
    );
  }
  throw new Error(`canonicalJson: unsupported type ${t}`);
}

export function canonicalJson(value: unknown): string {
  return serialize(value);
}
