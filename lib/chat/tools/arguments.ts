export function isOneOf<T extends string>(value: unknown, values: readonly T[]): value is T {
  return values.some((candidate) => candidate === value);
}

export function readTrimmedString(value: unknown): string | undefined {
  return typeof value === "string" ? value.trim() : undefined;
}

export function readOptionalNumber(value: unknown): number | undefined {
  return typeof value === "number" ? value : undefined;
}

export function readOptionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export function readAliasedValue<T extends object, K extends keyof T>(input: T, keys: readonly K[]): NonNullable<T[K]> | undefined {
  for (const key of keys) {
    const value = input[key];
    if (value !== undefined && value !== null) return value;
  }
}
