export interface ParsedPhoneSearch {
  query: string;
  lower: string;
  digits: string;
  startsWithPlus: boolean;
  isPhoneQuery: boolean;
}

/**
 * Strip JID suffixes (@s.whatsapp.net, etc.) and non-digit characters for phone matching.
 * Group JIDs (@g.us) are excluded because they do not represent individual phone numbers.
 */
export function normalizeSearchPhone(value: string | null | undefined): string {
  if (!value) return "";
  const trimmed = value.trim();
  if (trimmed.endsWith("@g.us")) return "";
  return trimmed.replace(/@.*$/, "").replace(/\D/g, "");
}

/**
 * Parse a search box query into normalized text and phone-matching criteria.
 * Queries starting with '+' enforce international prefix matching (+1 -> 1...);
 * numeric queries without '+' match digits anywhere in the phone number.
 */
export function parsePhoneSearch(rawQuery: string | null | undefined): ParsedPhoneSearch {
  const query = (rawQuery ?? "").trim();
  if (!query) {
    return {
      query: "",
      lower: "",
      digits: "",
      startsWithPlus: false,
      isPhoneQuery: false,
    };
  }
  const lower = query.toLowerCase();
  const digits = query.replace(/\D/g, "");
  const startsWithPlus = query.startsWith("+");
  const isPhoneQuery =
    query === "+" || (/^[+\d\s().-]+$/.test(query) && digits.length > 0);
  return {
    query,
    lower,
    digits,
    startsWithPlus,
    isPhoneQuery,
  };
}

/**
 * Match a contact/lead/account against text names and phone number using phone-book semantics.
 */
export function matchesPhoneSearch(
  rawQuery: string | null | undefined,
  fields: {
    phone?: string | null;
    names?: Array<string | null | undefined>;
  },
): boolean {
  const parsed = parsePhoneSearch(rawQuery);
  if (!parsed.query) return true;

  for (const name of fields.names ?? []) {
    if ((name ?? "").toLowerCase().includes(parsed.lower)) {
      return true;
    }
  }

  if (!parsed.isPhoneQuery) return false;

  const phoneDigits = normalizeSearchPhone(fields.phone);
  if (!phoneDigits) return false;
  if (!parsed.digits) return true;

  return parsed.startsWithPlus
    ? phoneDigits.startsWith(parsed.digits)
    : phoneDigits.includes(parsed.digits);
}
