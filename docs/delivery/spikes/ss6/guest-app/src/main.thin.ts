import { Component, provideBrowserGlobalErrorListeners } from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import { RouterLink, RouterOutlet, provideRouter } from '@angular/router';

@Component({
  selector: 'app-root',
  imports: [RouterOutlet, RouterLink],
  template: `<div class="h-screen overflow-auto bg-bg p-4 text-text">
    <nav class="flex gap-4 text-ui"><a routerLink="/shared">Shared with me</a><a routerLink="/shared/note">Note</a><a routerLink="/shared/pdf">PDF</a><a routerLink="/shared/canvas">Canvas</a></nav>
    <router-outlet />
  </div>`,
})
class GuestApp {}

void bootstrapApplication(GuestApp, {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideRouter([
      { path: 'shared/note', loadComponent: () => import('./thin-note') },
      { path: 'shared/pdf', loadComponent: () => import('./thin-pdf') },
      { path: 'shared/canvas', loadComponent: () => import('./thin-canvas') },
    ]),
  ],
});
