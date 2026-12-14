// F-8 plan limits: 0 = unlimited is an explicit choice. An empty
// limit field must never silently become 0 (Number('') || 0) and
// grant an unlimited plan the admin did not ask for. Digits only:
// no sign, no decimal, no blank.
export function planLimitsValid(values: string[]): boolean {
  return values.every((v) => /^\d+$/.test(v.trim()));
}

// F-20: quotas are edited in GB, not raw bytes — typing 1073741824
// by hand is how a real tenant gets a wrong limit. 0 GB = unlimited,
// empty/invalid = null (rejected like an empty F-8 field).
export const GB_BYTES = 1024 * 1024 * 1024;

export function bytesToGbInput(bytes: number): string {
  if (bytes === 0) return '0';
  return String(Number((bytes / GB_BYTES).toFixed(9)));
}

export function gbInputToBytes(value: string): number | null {
  const trimmed = value.trim();
  if (!/^\d+(\.\d+)?$/.test(trimmed)) return null;
  return Math.round(Number(trimmed) * GB_BYTES);
}

// F-20: lowering a limit on a live plan/tenant is destructive
// (0 = unlimited, so unlimited -> any number is a lowering; any
// number -> 0 is a raise). Callers confirm before saving.
export function isLimitLowered(oldValue: number, newValue: number): boolean {
  if (newValue === 0) return false;
  if (oldValue === 0) return true;
  return newValue < oldValue;
}

export interface PlanLimitValues {
  maxDevices: number;
  maxUsers: number;
  storageQuotaBytes: number;
  diskQuotaBytes: number;
}

export function loweredLimitLabels(
  oldValues: PlanLimitValues,
  newValues: PlanLimitValues,
  labels: Record<keyof PlanLimitValues, string>,
): string[] {
  return (Object.keys(labels) as Array<keyof PlanLimitValues>)
    .filter((key) => isLimitLowered(oldValues[key], newValues[key]))
    .map((key) => labels[key]);
}

// F-20: an expiry date means the tenant keeps access through that
// day (admin-local end of day), not midnight UTC at its start.
export function expiryEndOfDayIso(date: string): string {
  return new Date(`${date}T23:59:59`).toISOString();
}
