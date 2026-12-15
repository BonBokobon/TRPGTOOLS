/** Pure derived-value calculations shared by the Worker and browser UI. */
export function calculateDerivedEffective(automatic: number | null, modifier: number, capAt99 = false): number | null {
  if (automatic === null) return null;
  const adjusted = automatic + modifier;
  if (!Number.isFinite(adjusted) || Math.abs(adjusted) > Number.MAX_SAFE_INTEGER) throw new Error("CALCULATED_VALUE_RANGE");
  return Math.min(capAt99 ? 99 : Number.MAX_SAFE_INTEGER, Math.max(0, adjusted));
}

/** Knowledge automatic is capped before a modifier is applied. */
export function calculateKnowledgeAutomatic(edu: number | null): number | null {
  return edu === null ? null : Math.min(edu * 5, 99);
}
