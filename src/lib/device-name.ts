// F-10: mirror of the server's English-only device/account name rule
// (wasla service/devices.go deviceNameRegexp, spec D21): starts with
// an English letter, then English letters, digits, space, hyphen or
// underscore. Validating instantly keeps an Arabic example/name from
// only failing after submit with the server's English message.
export const DEVICE_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9 _-]*$/;

export function isValidDeviceName(name: string): boolean {
  return DEVICE_NAME_PATTERN.test(name);
}
