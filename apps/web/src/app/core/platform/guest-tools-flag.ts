/**
 * Guest tools mode (32-SS6, Milestone 1066, PD-278): a signed-in guest using the developer tools in the Hub web build. Set once by `main.ts`, before bootstrap and only when there is no owner
 * session (`core/guest-tools/guest-boot.ts`); `PlatformService` then reports `web-standalone`, so nothing that belongs to the owner exists.
 */
let guestTools = false;

export const isGuestTools = (): boolean => guestTools;

export function setGuestTools(value: boolean): void {
  guestTools = value;
}
