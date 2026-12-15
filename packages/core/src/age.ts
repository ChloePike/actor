/** Age in whole years from a YYYY-MM-DD birthday. */
export function ageOn(birthday: string, today = new Date()): number {
  const [y, m, d] = birthday.split("-").map(Number) as [number, number, number];
  let age = today.getUTCFullYear() - y;
  const mm = today.getUTCMonth() + 1;
  if (mm < m || (mm === m && today.getUTCDate() < d)) age--;
  return age;
}
