import { bootstrapApplication } from '@angular/platform-browser';
import { GuestApp } from './app/guest/guest-app';
import { followSystemAppearance } from './app/guest/guest-appearance';
import { guestConfig } from './app/guest/guest.config';
import { GUEST_LAUNCH, takeGuestLaunch } from './app/guest/guest-launch';

/**
 * The guest app's entry (32-SS6, Milestone 1063, PD-278): the `guest` build target, served by the Hub at `/shared`. It registers no service worker and reads or writes no storage.
 * The invite token leaves the address bar here, before Angular and the router see the URL.
 */
followSystemAppearance(window);
const launch = takeGuestLaunch(window.location, window.history);

bootstrapApplication(GuestApp, { ...guestConfig, providers: [...guestConfig.providers, { provide: GUEST_LAUNCH, useValue: launch }] }).catch((err) => console.error(err));
