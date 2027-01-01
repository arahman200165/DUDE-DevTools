import { inject } from '@angular/core';
import type { CanMatchFn } from '@angular/router';
import { PLATFORM_BRIDGE } from '../platform/platform-bridge.adapter';
import { SAVESPHERE } from './savesphere.token';

/**
 * Matches only where SaveSphere exists (Hub web, and a desktop whose replica is enabled): on Pages, standalone web and a desktop without it the `/savesphere`
 * routes are simply not in the table. A desktop learns its replica status asynchronously, so a hard navigation waits for `ready` once.
 */
export const saveSphereAvailableMatch: CanMatchFn = async () => {
  const port = inject(SAVESPHERE);
  if (port.ready !== undefined) await port.ready;
  return port.available;
};

/** Matches only where the inbox exists (Hub web, Milestone 899): `/savesphere/inbox` is absent elsewhere, and the `:itemId` route does not swallow it because the inbox route is declared first. */
export const saveSphereInboxMatch: CanMatchFn = async () => {
  const port = inject(SAVESPHERE);
  if (port.ready !== undefined) await port.ready;
  return port.available && port.capabilities.inbox;
};

/** Where the graph exists (32-SS6, Milestone 1103): Hub web, and a desktop whose replica answers it. */
export const saveSphereGraphMatch: CanMatchFn = async () => {
  const port = inject(SAVESPHERE);
  if (port.ready !== undefined) await port.ready;
  return port.available && (port.capabilities.inbox || port.capabilities.graphLocal === true);
};

/**
 * Matches only where the inbox SCREEN exists (32-SS5, Milestone 1022, PD-261): Hub web (`inbox`) and a desktop whose replica answers the inbox methods (`inboxLocal`, offline). Only `savesphere/inbox` uses it: capture
 * keeps `saveSphereInboxMatch` (Hub web only).
 */
export const saveSphereInboxScreenMatch: CanMatchFn = async () => {
  const port = inject(SAVESPHERE);
  if (port.ready !== undefined) await port.ready;
  return port.available && (port.capabilities.inbox || port.capabilities.inboxLocal === true);
};

/**
 * Matches only where the structure screens exist (32-SS5, Milestone 1021): Hub web, and a desktop whose preload carries the structure methods. The Agenda, Reminders, Journal and Review routes use it instead of the
 * inbox match, so they exist offline on a desktop with a replica while the capture page stays Hub web only.
 */
export const saveSphereStructureMatch: CanMatchFn = async () => {
  const port = inject(SAVESPHERE);
  if (port.ready !== undefined) await port.ready;
  return port.available && port.capabilities.structure === true;
};

/** Matches only where the vault exists (Hub web; PD-156): `/savesphere/vault` is absent elsewhere, so a desktop or Pages never reaches the vault screens. */
export const saveSphereVaultMatch: CanMatchFn = async () => {
  const port = inject(SAVESPHERE);
  if (port.ready !== undefined) await port.ready;
  return port.available && port.capabilities.vault;
};

/**
 * Matches only on a desktop whose preload carries the vault bridge (32-SS5, Milestone 1043, PD-261): `/savesphere/vault` then loads the small desktop vault page, which needs no replica (the vault is online-only through
 * the Hub, never in the replica). Declared AFTER the Hub web route of the same path, so Hub web keeps its full page and every other host has no vault route.
 */
export const saveSphereDesktopVaultMatch: CanMatchFn = () => inject(PLATFORM_BRIDGE).get()?.savesphereVault !== undefined;
