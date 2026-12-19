/** HP, MP and SAN only. Unset is distinct from zero. */
export const resourceCurrentOptions = { nullable: true, min: -1_000_000_000, max: 1_000_000_000 } as const;

export function validResourceCurrent(value: unknown): value is number | null {
  return value === null || (typeof value === "number" && Number.isSafeInteger(value)
    && value >= resourceCurrentOptions.min && value <= resourceCurrentOptions.max);
}
