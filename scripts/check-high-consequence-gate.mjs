// Gate extracted engines AND the existing application confirmation boundaries.
import { readManifests } from './tool-manifests.mjs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
const root=path.resolve(import.meta.dirname,'..');
const ids=readManifests().map(t=>t.metadata).filter(t=>t.consequenceClass?.length).map(t=>t.id);
if(!ids.length)throw Error('High-consequence inventory is unexpectedly empty');
console.log(`High-consequence gate: portable engines/contracts, then ${ids.length} app confirmation/tool groups.`);
function run(bin,args){const result=spawnSync(process.execPath,[path.join(root,bin),...args],{cwd:root,stdio:'inherit'});if(result.status!==0)process.exit(result.status??1);}
run('node_modules/vitest/vitest.mjs',['run','--config','vitest.packages.config.mts']);
run('node_modules/@angular/cli/bin/ng.js',['test',...ids.map(id=>`--include=apps/web/src/app/tools/${id}`),'--watch=false']);
// Core (non-tool) destructive actions: boundary specs that no tool manifest declares. Settings > This Device
// (Clear data / Reset this device / quarantine) is `database-write` and `filesystem-write` class.
const coreBoundarySpecs=[
  'apps/web/src/app/shell/settings/sections/this-device-settings.confirmation-boundary.spec.ts',
  'apps/web/src/app/shell/settings/sections/security-settings.confirmation-boundary.spec.ts',
  'apps/web/src/app/shell/settings/sections/hub/google-accounts-panel.confirmation-boundary.spec.ts',
  'apps/web/src/app/shell/settings/sections/hub/hub-provisioning-wizard.confirmation-boundary.spec.ts',
  'apps/web/src/app/shell/settings/sections/hub/hub-maintenance.confirmation-boundary.spec.ts',
  'apps/web/src/app/shell/settings/sections/environment-local-hub.confirmation-boundary.spec.ts',
  'apps/web/src/app/shell/settings/sections/environment-settings.confirmation-boundary.spec.ts',
  'apps/web/src/app/shell/settings/sections/environment-hub-web.confirmation-boundary.spec.ts',
  'apps/web/src/app/shell/settings/sections/devices-settings.confirmation-boundary.spec.ts',
  // SaveSphere vault (32-SS2, Milestone 883): destroy (two-step, phrase, single-use token), rotate, create and unlock boundaries.
  'apps/web/src/app/core/savesphere/savesphere-vault.confirmation-boundary.spec.ts',
  'apps/web/src/app/core/savesphere/savesphere-vault-files.confirmation-boundary.spec.ts',
  'apps/web/src/app/shell/savesphere/savesphere-unfinished-uploads/savesphere-unfinished-uploads.confirmation-boundary.spec.ts',
  'apps/web/src/app/shell/savesphere/vault/savesphere-move-to-vault.spec.ts',
  // The vault unlocked inside a dialog: export and import with the vault lock it again when they end, are dropped or are left.
  'apps/web/src/app/shell/settings/sections/hub/savesphere-dude-export-panel.spec.ts',
  'apps/web/src/app/shell/settings/sections/hub/savesphere-dude-import-panel.spec.ts',
  // SaveSphere capture queue (32-SS3, Milestone 900 part B): the sign-out warning and delete (two-step, consent, order) and revoking a capture token.
  'apps/web/src/app/core/hub-web/hub-web-sign-out.confirmation-boundary.spec.ts',
  'apps/web/src/app/shell/settings/sections/hub/savesphere-capture-tokens-panel.confirmation-boundary.spec.ts',
  // SaveSphere mail (32-SS3, Milestone 907 part B): Set up save@ with Cloudflare (Review previews, only Set up calls the Hub; the API token is write-only).
  'apps/web/src/app/shell/settings/sections/hub/savesphere-mail-setup-panel.confirmation-boundary.spec.ts',
  // SaveSphere mailbox connections (32-SS3, Milestone 908 part B): removing a Gmail or Microsoft connection deletes the stored sign-in (Remove... previews, only Remove connection calls the Hub).
  'apps/web/src/app/shell/settings/sections/hub/savesphere-mail-connections.confirmation-boundary.spec.ts',
  // SaveSphere IMAP mailbox (32-SS3, Milestone 909): removing a connection deletes the stored app password (Remove... previews, only Remove connection calls the Hub; the app password is write-only).
  'apps/web/src/app/shell/settings/sections/hub/savesphere-imap-panel.confirmation-boundary.spec.ts',
  // SaveSphere watched-folder capture (32-SS3, Milestone 910 part B): Import N existing files (Preview counts and sends nothing, only Import calls the Hub once with the preview's single-use token; sources are read-only).
  'apps/web/src/app/tools/watched-folders/watch-capture-panel.confirmation-boundary.spec.ts',
  // SaveSphere import and export screens (32-SS3, Milestone 913): Import commit (review sends nothing, only Import calls the Hub once with the preview digest), Build the package, Start the package import, and Import a folder on the desktop (Send uploads once with the review's token; the folder is read-only).
  'apps/web/src/app/shell/settings/sections/hub/savesphere-import.confirmation-boundary.spec.ts',
  'apps/web/src/app/shell/settings/sections/hub/savesphere-folder-import-panel.confirmation-boundary.spec.ts',
  // SaveSphere Markdown mirror (32-SS3, Milestone 919 part B): Start mirroring writes files into a picked folder (Preview counts and writes nothing, only Start calls confirm once with the preview's single-use token and, on a work device, the acknowledged reminder; Stop only revokes; changing the notebooks previews and confirms again).
  'apps/web/src/app/shell/settings/sections/hub/savesphere-mirror-panel.confirmation-boundary.spec.ts',
  // SaveSphere desktop purge (32-SS5, Milestone 1044, PD-261): the preview shows the count and bytes the Hub then deletes, a typed `PURGE <count>` (more than one item) or the explicit button (exactly one) confirms, a token is single use and bound to the exact selection, a vault item never reaches a preview, and no shortcut, palette command, deep link or notification starts a purge.
  'apps/web/src/app/core/savesphere/savesphere-desktop-purge.confirmation-boundary.spec.ts',
];
run('node_modules/@angular/cli/bin/ng.js',['test',...coreBoundarySpecs.map(spec=>`--include=${spec}`),'--watch=false']);
run('node_modules/vitest/vitest.mjs',['run','--config','vitest.electron.config.mts','apps/desktop/device-store/store-reset.confirmation-boundary.spec.ts','apps/desktop/device-store/hub-web-bridge.confirmation-boundary.spec.ts','apps/desktop/device-store/hub-provision.confirmation-boundary.spec.ts','apps/desktop/device-store/hub-maintenance.confirmation-boundary.spec.ts','apps/device-agent/src/sync/standalone.confirmation-boundary.spec.ts','apps/device-agent/src/rpc/lifecycle.spec.ts',
  // Watched-folder capture (32-SS3, Milestone 910 part A): Import existing files previews (counts only, nothing sent), only a confirmed single-use token sends; sources are read-only.
  'apps/desktop/watch-capture/import-existing.confirmation-boundary.spec.ts',
  // SaveSphere folder import (32-SS3, Milestone 913): the desktop handler previews (nothing sent, read-only), only a confirmed single-use token zips and uploads.
  'apps/desktop/savesphere-import/folder-import.confirmation-boundary.spec.ts',
  // SaveSphere Markdown mirror (32-SS3, Milestone 919 part B): the desktop handler previews (counts, writes nothing), only a confirmed single-use window-bound token creates the standing grant; revoking deletes nothing.
  'apps/desktop/savesphere-mirror/mirror-grant.confirmation-boundary.spec.ts',
  // SaveSphere external-editor round-trip (32-SS3, Milestone 921, PD-196): no renderer-named path; the one delete removes only what main created in its own marked session folder.
  'apps/desktop/savesphere-editor/editor-session.confirmation-boundary.spec.ts',
  // SaveSphere desktop purge (32-SS5, Milestone 1044): the Agent runs the purge only with the owner bearer, adds `client: 'desktop'` itself, checks the selection before the Hub is called and keeps the closed `stale-preview` reason.
  'apps/device-agent/src/rpc/owner-purge.confirmation-boundary.spec.ts']);
// The Hub's own destructive actions (revoke-all sessions, recovery-code regeneration, device revoke, purge).
run('node_modules/vitest/vitest.mjs',['run','--config','vitest.hub.config.mts','confirmation-boundary']);
// Android local cache, disconnect, recovery import/conversion and Use Hub.
run('node_modules/vitest/vitest.mjs',['run','--config','vitest.mobile.config.mts','confirmation']);
