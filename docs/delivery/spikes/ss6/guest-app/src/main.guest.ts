import { Component, provideBrowserGlobalErrorListeners } from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import { RouterLink, RouterOutlet, provideRouter } from '@angular/router';
import { installGuestMemoryBackend } from './memory-backend';

@Component({
  selector: 'app-root',
  imports: [RouterOutlet, RouterLink],
  template: `<div class="h-screen overflow-auto bg-bg p-4 text-text">
    <nav class="flex gap-4 text-ui"><a routerLink="/shared">Shared with me</a><a routerLink="/shared/note">Note</a><a routerLink="/shared/pdf">PDF</a><a routerLink="/shared/canvas">Canvas</a></nav>
    <router-outlet />
  </div>`,
})
class GuestApp {}

installGuestMemoryBackend();
void bootstrapApplication(GuestApp, {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideRouter([
      { path: 'shared/note', loadChildren: () => import('./route-note').then((m) => m.routes) },
      { path: 'shared/pdf', loadChildren: () => import('./route-pdf').then((m) => m.routes) },
      { path: 'shared/canvas', loadChildren: () => import('./route-canvas').then((m) => m.routes) },
    ]),
  ],
});
