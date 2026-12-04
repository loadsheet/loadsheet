// Reading the JSON harnesses write, where a line or file that is not JSON counts as absent.

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A JSON value when it is an object. */
export const recordOf = (value: unknown): Record<string, unknown> | undefined =>
  isRecord(value) ? value : undefined;

/** JSON text as a value; undefined when it is not JSON. */
export const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    // A line a harness was still writing, or a file it never finished: there is nothing in it to read.
    return undefined;
  }
};

/** JSON text's object; undefined when the text is not JSON or holds no object. */
export const jsonRecord = (text: string): Record<string, unknown> | undefined => {
  const value = parseJson(text);
  return isRecord(value) ? value : undefined;
};

/** JSON text's object; empty when there is no text, or it is not JSON or holds no object. */
export const jsonObject = (text: string | undefined): Record<string, unknown> => {
  const value = text === undefined ? undefined : parseJson(text);
  return isRecord(value) ? value : {};
};

/** A JSON value when it is a string. */
export const stringOf = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;

/** A JSON value's strings, when it is an array; empty when it is not. */
export const stringList = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
