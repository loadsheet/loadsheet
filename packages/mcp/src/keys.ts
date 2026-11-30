const IDENTIFIER = /^[A-Za-z_$][\w$.-]{0,63}$/;
const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;

/** Whether a key name may appear in a report: identifier-like, at most 64 characters, not a UUID or a number. */
export function isReportableKey(key: string): boolean {
  return IDENTIFIER.test(key) && !UUID.test(key);
}

/**
 * The key names a report may show, sorted and unique, or `undefined` when any of them is not
 * reportable, so the caller shows only a count. A server can put data in key names, so a report
 * never shows one that doesn't look like an identifier.
 */
export function reportableKeys(keys: Iterable<string>): string[] | undefined {
  const unique = [...new Set(keys)].sort();
  return unique.every(isReportableKey) ? unique : undefined;
}
