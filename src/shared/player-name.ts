/** PATCH /api/me と盤面で共用。既存の40文字制限は String.length で判定する。 */
export function playerName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const name = value.trim();
  return name && name.length <= 40 && !/[\x00-\x1f\x7f\u2028\u2029]/.test(name) ? name : null;
}
