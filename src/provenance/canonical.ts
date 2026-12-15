/**
 * Canonical JSON for signing.
 *
 * Object keys are sorted (by UTF-16 code unit, which is what Array#sort does),
 * no whitespace, strings and numbers serialised exactly as JSON.stringify does.
 * For the value types GridStamp signs (plain objects, arrays, strings, finite
 * numbers, booleans, null) this matches RFC 8785 (JSON Canonicalization Scheme),
 * so a verifier in another language can reproduce the signed bytes from the
 * parsed receipt payload with any JCS implementation.
 *
 * `undefined` object members are omitted (as JSON.stringify does). Anything that
 * JSON cannot represent unambiguously (NaN, Infinity, typed arrays, functions,
 * symbols, bigint, class instances) throws: the payload builders hash binary data
 * and map non-finite numbers to strings before calling this.
 */

export function canonicalJson(value: unknown): string {
  return encode(value, '$');
}

function encode(value: unknown, path: string): string {
  if (value === null) return 'null';
  switch (typeof value) {
    case 'boolean':
      return value ? 'true' : 'false';
    case 'string':
      return JSON.stringify(value);
    case 'number':
      if (!Number.isFinite(value)) {
        throw new Error(`canonicalJson: non-finite number at ${path}`);
      }
      return JSON.stringify(value);
    case 'object':
      break;
    default:
      throw new Error(`canonicalJson: unsupported ${typeof value} at ${path}`);
  }

  if (Array.isArray(value)) {
    return '[' + value.map((v, i) => encode(v === undefined ? null : v, `${path}[${i}]`)).join(',') + ']';
  }

  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    throw new Error(`canonicalJson: only plain objects are allowed (at ${path})`);
  }

  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).filter(k => obj[k] !== undefined).sort();
  return '{' + keys.map(k => JSON.stringify(k) + ':' + encode(obj[k], `${path}.${k}`)).join(',') + '}';
}

/**
 * Map a number to a JSON-safe value: finite numbers pass through, NaN and
 * +/-Infinity become the strings "NaN" / "Infinity" / "-Infinity" so a payload
 * containing a degenerate metric can still be signed deterministically.
 */
export function jsonNumber(n: number): number | string {
  return Number.isFinite(n) ? n : String(n);
}
