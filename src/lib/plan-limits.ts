// F-8 plan limits: 0 = unlimited is an explicit choice. An empty
// limit field must never silently become 0 (Number('') || 0) and
// grant an unlimited plan the admin did not ask for. Digits only:
// no sign, no decimal, no blank.
export function planLimitsValid(values: string[]): boolean {
  return values.every((v) => /^\d+$/.test(v.trim()));
}
