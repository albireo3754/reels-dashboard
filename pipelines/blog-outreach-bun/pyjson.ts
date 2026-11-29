/**
 * json.dumps(value, ensure_ascii=False) as outreach.py prints it: ", " and ": " separators,
 * and REAL columns as Python floats (9.0, 1e+16), so both runtimes print the same bytes.
 */
const floatKeys = new Set(["food_score", "reels_score", "total_score"]);

/** Python's repr(float). */
export function pyFloat(value: number): string {
  if (Number.isNaN(value)) return "NaN";
  if (!Number.isFinite(value)) return value > 0 ? "Infinity" : "-Infinity";
  if (value === 0) return Object.is(value, -0) ? "-0.0" : "0.0";
  const [mantissa, exponentText] = value.toExponential().split("e");
  const exponent = Number(exponentText);
  const sign = mantissa.startsWith("-") ? "-" : "";
  const digits = mantissa.replace("-", "").replace(".", "");
  if (exponent >= -4 && exponent < 16) {
    if (exponent < 0) return sign + "0." + "0".repeat(-exponent - 1) + digits;
    const whole = digits.slice(0, exponent + 1).padEnd(exponent + 1, "0");
    return sign + whole + "." + (digits.slice(exponent + 1) || "0");
  }
  const head = digits.length > 1 ? digits[0] + "." + digits.slice(1) : digits;
  return sign + head + "e" + (exponent < 0 ? "-" : "+") + String(Math.abs(exponent)).padStart(2, "0");
}

function number(value: number, float: boolean) {
  if (!float && Number.isInteger(value) && Math.abs(value) < 1e16) return String(value);
  return pyFloat(value);
}

export function dumps(value: unknown, float = false): string {
  if (value === null || value === undefined) return "null";
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") return number(value, float);
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "boolean") return value ? "true" : "false";
  if (Array.isArray(value)) return "[" + value.map((item) => dumps(item)).join(", ") + "]";
  if (value instanceof Uint8Array) throw new TypeError("Object of type bytes is not JSON serializable");
  return (
    "{" +
    Object.entries(value as Record<string, unknown>)
      .map(([key, item]) => JSON.stringify(key) + ": " + dumps(item, floatKeys.has(key)))
      .join(", ") +
    "}"
  );
}

/** Python's str() of a JSON value, for the message key hash. */
export function pyStr(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "boolean") return value ? "True" : "False";
  if (value === null || value === undefined) return "None";
  if (typeof value === "number") return number(value, false);
  return dumps(value);
}
