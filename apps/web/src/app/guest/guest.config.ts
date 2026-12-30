import { ApplicationConfig, provideBrowserGlobalErrorListeners } from '@angular/core';
import { provideRouter, withComponentInputBinding } from '@angular/router';
import { guestRoutes } from './guest.routes';

/** The guest app's providers: a router and nothing of the owner app (no registry, stores, persistence, service worker or owner transports). */
export const guestConfig: ApplicationConfig = {
  providers: [provideBrowserGlobalErrorListeners(), provideRouter(guestRoutes, withComponentInputBinding())],
};
