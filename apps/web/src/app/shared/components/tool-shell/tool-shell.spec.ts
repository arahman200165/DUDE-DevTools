import { TemplateRef, WritableSignal, signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router } from '@angular/router';
import { ToolShell } from './tool-shell';
import { ConnectivityService } from '../../../core/connectivity/connectivity.service';
import { PageHeaderService } from '../../../core/page-header/page-header.service';
import { WORKSPACE_HOST_CONTEXT } from '../../../core/workspace/workspace-host-context';
import { TOOL_DEFINITIONS } from '../../../core/registry/tool-definitions';

class FakeConnectivityService {
  readonly online: WritableSignal<boolean> = signal(true);
}

class FakeRouter {
  url = '/tools/demo';
}

describe('ToolShell', () => {
  let online: WritableSignal<boolean>;
  let router: FakeRouter;

  beforeEach(() => {
    const fakeConnectivity = new FakeConnectivityService();
    online = fakeConnectivity.online;
    router = new FakeRouter();

    TestBed.configureTestingModule({
      providers: [
        { provide: ConnectivityService, useValue: fakeConnectivity },
        { provide: Router, useValue: router },
        { provide: ActivatedRoute, useValue: {} },
      ],
    });
  });

  // '/tools/demo' resolves to no real ToolDefinition, so definition() is undefined and
  // effectiveNetworkRequired() falls back entirely to the explicit override — exactly the
  // escape-hatch path a handful of tools (jwt-verify, text-inspector, ...) rely on for a
  // genuinely dynamic network need.
  // A direct route hands its header to the top bar (PD-241), so the header's text is whatever the registered templates render.
  function headerText(fixture: ComponentFixture<ToolShell>): string {
    const header = TestBed.inject(PageHeaderService).header();
    if (!header) return '';
    const views = [header.chips, header.actions].filter((tpl): tpl is TemplateRef<unknown> => !!tpl).map((tpl) => tpl.createEmbeddedView({}));
    views.forEach((view) => view.detectChanges());
    const text = [header.title, ...views.flatMap((view) => view.rootNodes.map((node: Node) => node.textContent ?? ''))].join(' ');
    views.forEach((view) => view.destroy());
    fixture.detectChanges();
    return text;
  }

  function createComponent(networkRequired: boolean) {
    const fixture = TestBed.createComponent(ToolShell);
    fixture.componentRef.setInput('networkRequired', networkRequired);
    fixture.detectChanges();
    return fixture;
  }

  it('hides the offline badge when the tool has no network requirement, even while offline', () => {
    online.set(false);
    const fixture = createComponent(false);

    expect(headerText(fixture)).not.toContain('Offline');
  });

  it('hides the offline badge when the tool requires network but the app is online', () => {
    online.set(true);
    const fixture = createComponent(true);

    expect(headerText(fixture)).not.toContain('Offline');
  });

  it('shows the offline badge when the tool requires network and the app is offline', () => {
    online.set(false);
    const fixture = createComponent(true);

    expect(headerText(fixture)).toContain('Offline');
  });

  it('resolves title, status, and network requirement from the registry with no explicit inputs', () => {
    // DUDE_PRD.md §21 Phase 22 Items 2/6 — ToolShell is the single source of truth; a tool
    // mounted at its real route needs zero title/status/networkRequired inputs.
    const definition = TOOL_DEFINITIONS.find((tool) => tool.id === 'base64')!;
    router.url = definition.route;

    const fixture = TestBed.createComponent(ToolShell);
    fixture.detectChanges();

    expect(headerText(fixture)).toContain(definition.title);
    expect(headerText(fixture)).toContain(definition.status);
  });

  it('registers its header with the top bar on a direct route and clears it on destroy', () => {
    const definition = TOOL_DEFINITIONS.find((tool) => tool.id === 'base64')!;
    router.url = definition.route;
    const fixture = TestBed.createComponent(ToolShell);
    fixture.detectChanges();
    const service = TestBed.inject(PageHeaderService);
    expect(service.header()?.title).toBe(definition.title);
    expect(fixture.nativeElement.querySelector('header')).toBeNull();
    fixture.destroy();
    expect(service.header()).toBeNull();
  });

  it('keeps its own header and leaves the top bar alone inside a Workspace panel', () => {
    const definition = TOOL_DEFINITIONS.find((tool) => tool.id === 'base64')!;
    TestBed.overrideProvider(WORKSPACE_HOST_CONTEXT, { useValue: { toolId: definition.id } });
    const fixture = TestBed.createComponent(ToolShell);
    fixture.detectChanges();
    expect(TestBed.inject(PageHeaderService).header()).toBeNull();
    expect(fixture.nativeElement.querySelector('header')?.textContent).toContain(definition.title);
  });
});
