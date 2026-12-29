import { Component } from '@angular/core';
import type { Routes } from '@angular/router';
import { SaveSphereEditor } from '../../../../../../apps/web/src/app/shell/savesphere/editor/savesphere-editor';
import { guestProviders } from './seams';

@Component({ selector: 'guest-note', imports: [SaveSphereEditor], template: '<app-savesphere-editor itemId="note1" [readOnly]="true" />' })
class GuestNotePage {}

export const routes: Routes = [{ path: '', providers: guestProviders, component: GuestNotePage }];
