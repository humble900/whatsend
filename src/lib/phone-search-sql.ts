import { sql, type SQL } from "drizzle-orm";
import { parsePhoneSearch, type ParsedPhoneSearch } from "./phone-search";

export function escapeSqlLike(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
}

export function sqlSearchPattern(value: string): string {
  return `%${escapeSqlLike(value)}%`;
}

/**
 * Build a Drizzle SQL predicate that matches phone digits on a WhatsApp JID or raw phone column.
 * When `parsed.startsWithPlus` is true (+1, +44, ...), only numbers starting with those digits match.
 */
export function sqlPhoneMatch(
  column: SQL,
  parsed: ParsedPhoneSearch | string,
  options?: { isJid?: boolean },
): SQL {
  const query = typeof parsed === "string" ? parsePhoneSearch(parsed) : parsed;
  if (!query.isPhoneQuery) return sql`false`;

  const isJid = options?.isJid === true;
  const digitsExpr = isJid
    ? sql`regexp_replace(split_part(${column}, '@', 1), '[^0-9]', '', 'g')`
    : sql`regexp_replace(coalesce(${column}, ''), '[^0-9]', '', 'g')`;

  if (!query.digits) {
    return isJid
      ? sql`(${column} not like '%@g.us' and ${digitsExpr} <> '')`
      : sql`${digitsExpr} <> ''`;
  }

  const pattern = query.startsWithPlus ? `${query.digits}%` : `%${query.digits}%`;
  return isJid
    ? sql`(${column} not like '%@g.us' and ${digitsExpr} like ${pattern})`
    : sql`${digitsExpr} like ${pattern}`;
}

/**
 * Optional SQL rank expression putting international prefix matches first when
 * the user types digits without a leading '+'.
 */
export function sqlPhonePrefixRank(
  column: SQL,
  parsed: ParsedPhoneSearch,
  options?: { isJid?: boolean },
): SQL | null {
  if (!parsed.isPhoneQuery || !parsed.digits || parsed.startsWithPlus) {
    return null;
  }
  const isJid = options?.isJid === true;
  const digitsExpr = isJid
    ? sql`regexp_replace(split_part(${column}, '@', 1), '[^0-9]', '', 'g')`
    : sql`regexp_replace(coalesce(${column}, ''), '[^0-9]', '', 'g')`;
  const prefixPattern = `${parsed.digits}%`;
  return isJid
    ? sql`case when ${column} not like '%@g.us' and ${digitsExpr} like ${prefixPattern} then 0 else 1 end`
    : sql`case when ${digitsExpr} like ${prefixPattern} then 0 else 1 end`;
}
