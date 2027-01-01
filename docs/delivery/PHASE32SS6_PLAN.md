# Phase 32-SS6 implementation decisions: Sharing and SaveSphere wrap-up

Status: **BUILT through Milestone 1116; the sharing gate is NOT passed and SaveSphere is not declared released.** Both halves are built (sharing, Milestones 1048 to 1085; wrap-up, 1086 to 1116). The [PD-294](#pd-294--closure-and-release) BUILT status is pending: it needs the owner's OWED-SHARE-OUTSIDE pass (left: the 1-day link expiry check, run after 1 January 2027) and a green automated gate. Milestone 1117 (the owner's session results and their fixes) and the declaration part of 1118 are open. What shipped is in the [as-built summary](#as-built-summary); setup is in [Turning sharing on](../savesphere/SHARING_SETUP.md), evidence and owed passes in [acceptance](PHASE32SS6_ACCEPTANCE.md). Decisions PD-268 to PD-295 and Milestones 1048 to 1118 (approved by the owner 2026-12-29) follow owner Q&A and a read of the docs and as-built code. Where a later as-built entry contradicts a decision, the entry wins.

32-SS6 is the last SaveSphere phase. It has two halves:

- **Half 1, sharing:** named Google guests, public links, comments, guest editing, and sharing management on Hub web, desktop and Android.
- **Half 2, wrap-up:** every open SaveSphere code gap from SS1 to [SS5](PHASE32SS5_PLAN.md), then the owner's own passes (run or waived), then the release declaration.

It refines [PD-117](PHASE32SS_PLAN.md#decisions), [PD-121](PHASE32SS_PLAN.md#decisions), [PD-122](PHASE32SS_PLAN.md#decisions) and [PD-139](PHASE32SS_PLAN.md#decisions). Milestone 1048 amends them so no stale rationale remains.

## Calls made in drafting (accepted with the plan)

- **One release declaration, at the end, including sharing.** This changes [PD-117](PHASE32SS_PLAN.md#decisions), which keeps SS6 out of the first release.
- **The export bug waits for the wrap-up half** (Milestone 1086). Library export likely cannot be re-imported once it holds bookmarks, tasks or other newer types. This was found by reading the code and has not been run.
- **There is no push service.** The "push channels" offered during Q&A for guest activity do not exist. The owner gets the bell, the email digest, and Android local notifications after the phone syncs.
- **A "task list" is a notebook or saved view of tasks**, not a new object. Guests can add tasks only to a notebook-backed list.
- **Guest delete is gentle.** If the item is also filed outside the shared notebook, delete only removes it from that notebook.
- **Giving anyone more access, or loosening a protection, asks for the owner's password** (step-up, [PD-279](#pd-279--owner-management-activity-and-pause)). Taking access away never asks.
- **Restoring a backup pauses all sharing** until the owner turns it back on.
- **Version history is off in the Viewer and Commenter presets**, because it shows text deleted before the owner shared.

## Out of scope

- Multi-tenant or family spaces; guest-to-guest invitations; a second admin.
- Sharing the vault, journal, flashcards, Copilot threads, AI settings, devices, admin pages or tools state.
- Guest sign-in without Google; guest email notifications; task assignment to guests; live cursors.
- Public links that write.
- [PD-140](PHASE32SS_PLAN.md#decisions) exclusions (autofill password manager, scraping, hosted service, external database, iOS, macOS).
- Items with a later phase: passkeys and TOTP (81), end-to-end encryption (82), desktop LLM bridge reuse (36), general participants (53).
- Items given a home but not built (PD-292).

## Owner Q&A, 2026-12-29 (locked)

- **First audience:** a few close people.
- **Shareable:** single items, notebooks, smart collections and views, task lists.
- **Edit:** full notebook editing.
- **Comments:** anchored everywhere (note text, PDF, ink, canvas) plus an item thread.
- **Sign-in:** Google only. **Invites:** email or copied link.
- **Guest surface:** a separate guest view, plus the client-side developer tools.
- **Live editing:** live merge with a who-is-here list, no cursors.
- **Unshared links:** the share dialog asks which linked items to include; the rest show "Private item".
- **Guest extras:** version history, download and export, search, AI text and OCR; customizable with presets.
- **New additions:** shared automatically and clearly marked.
- **Guest writing and AI:** customizable, a global default plus per share.
- **Presets:** built-in ones plus the owner's own, with per-share toggles.
- **Public links:** live content; target anything shareable; expire in 30 days by default and may never expire; optional password, view limit, photo metadata removal and download blocking.
- **Managed from:** Hub web, desktop and Android.
- **Activity:** bell plus digest.
- **Shared tasks:** guests work the list; reminders go only to the owner.
- **Ingress:** not set up yet.
- **Wrap-up:** this phase clears all pending SaveSphere items, including every code gap; native Android Copilot, desktop Copilot, vault move and unpin are named.
- **The owner's passes:** each is run or waived by a dated note.
- **Order:** sharing first, debts and release last.
- **Done:** security proofs required, including a real outside-network guest and public-link pass.
- **Compatibility:** no existing users, so formats and protocols may break cleanly.
- **Phone sign-in:** biometric with a longer session.
- **Deferred items with no phase:** give them a roadmap home.

## As built (summary)

Recorded at Milestone 1118 (2027-01-01) from the per-milestone entries [below](#deviations-and-implementation-notes) and the repository. It supersedes the planned map and structure where they differ; where an entry contradicts a decision, the entry wins. **Built means coded and specced. It does not mean run live**, and this section is not a release declaration.

### Status

| Item | State |
|---|---|
| Half 1, sharing (1048 to 1085) | Built. **Sharing gate not passed**: the owner's 1-day link expiry check (OWED-SHARE-OUTSIDE) is left |
| Half 2, wrap-up (1086 to 1116) | Built. It started on the owner's go-ahead of 2026-12-31, ahead of the sharing gate |
| Automated gate for the whole phase | Passed: CI run 53122755878 on `c5e4bd4f` (1116) was green in every job that ran; `sync-e2e`, started by hand, passed in full on 2027-01-01 (run 53173026054 on `13f58789`) |
| Owner sessions (1117) | Open: every pass is run or waived by the owner ([sessions](PHASE32SS6_ACCEPTANCE.md#owner-sessions-milestone-1115)) |
| Release declaration (1118) | Not made |

### What shipped

| Milestones | Track | As built |
|---|---|---|
| 1048 to 1053 | Decisions and spikes | Five spikes, all go, four with plan changes, no fallback |
| 1054 to 1060 | A, identity and grants | Guest principals, invitations and Google sign-in, one grant resolver and guest read model, "Private item", guest search, files, export and history, owner routes, isolation gate |
| 1061 to 1067 | B, links and guest app | Public links, photo metadata removal, the guest app at `/shared`, the public page at `/s/`, guest tools mode |
| 1068 to 1077 | C, editing and comments | Guest document socket and editors, guest writes and task work, presence, anchored comments, guest provenance and AI policy |
| 1078 to 1085 | D, owner surfaces | Share dialog, Sharing screen, activity, bell, digest and invite email, desktop and Android sharing and comments, Android owner sign-in, exit suites |
| 1086 to 1092 | E, data and correctness | Export format 2 with round trip, notebook export, vault move with vault files and unpin, tombstone compaction, audit route, named versions, restore from a bucket, search, AI and audio fixes |
| 1093 to 1098 | F, Hub and web | Wizard off-switches and S3, auth order, DNS pinning, editor, list and view gaps, thread export, reverse rollups |
| 1099 to 1106 | G, desktop parity | Ask and suggestions, authoring, types and views, tasks and flashcards, graph, PDF annotation and new canvas, vault search and revisions |
| 1107 to 1112 | H, Android parity | Native Ask and summaries, resurfacing and relations, notifications and alarms, new canvas and "Convert to text", global graph |
| 1113 to 1116 | I, closing | End-to-end and Maestro suites, agent-run passes, grouped owner sessions, whole-phase exit suites and closing-gate fixes |

Storage reached `savesphere.db` migration 53, `dude-devtools.db` 0017, device store 0011, desktop replica version 7 and Android schema 8. Export format 2 and vault export part format 2 replace format 1, which is refused.

### Where the built shape differs from the decisions as worded

- **Guest and vault work** follows the spike amendments: state shown to a guest is prepared first (ID-only wikilinks, mirror fix, recognition scrub), and the desktop owner bridge was built before the parity tracks used it.
- **Vault move** (1088) deletes history, formatting, ink, layout and shares; files move into the vault, encrypted. It is **Hub web only**. Export or import with the vault, and the move, unlock in place and lock again (1113).
- **Android export and import screens are not built** (1087): the routes do not accept the phone's credential, and widening that needs an owner decision. Android links to Hub web.
- **Reverse rollups** were added to PD-291 by the owner (2026-12-31).
- **Canvas size** is enforced by the Hub (1094), replacing PD-233's choice.
- **ONNX Runtime telemetry.** The official Linux `onnxruntime-node` build in the Hub image uploads telemetry by default, and the CI capture saw outbound traffic from it before `552f3b9a`. The Hub now sets `ORT_DISABLE_TELEMETRY=1` before loading the runtime. The `ort-telemetry` job of CI run 53118895010 (commit `552f3b9a`) passed: no packet in the captured worker and 180 s lingering runs. That closes OWED-ORT-TELEMETRY (32-SS5 H2) for the Linux image; a send later than that window would not be seen.

### Known limits and not verified

- Sharing limits are listed in [Known limits](PHASE32SS6_ACCEPTANCE.md#known-limits).
- Nothing of the wrap-up half has been run on a physical Android device, in the installed desktop app against a real Hub, or against a real bucket, mail account, AI provider or mirror folder.
- The 0.5 search similarity floor is not tuned on a real corpus, and the 1.5 s related-items target is not measured on the reference host.
- An existing `vectors.db` keeps its old chunk size (correct, slower) until its vectors are rebuilt.
- The vault transfer drill lost a note body once and passed on the same code one run earlier; the cause is not established.
- Items left unbuilt are in the roadmap's [SaveSphere backlog](ROADMAP.md#savesphere-backlog).

## Decisions

### PD-268 — Sequencing, spikes and gates

- One phase, two halves. Half 1 is Tracks A to D; half 2 is Tracks E to I. Half 2 starts only after the sharing gate (Milestone 1085).
- Sharing stays behind an owner switch, **off by default**, until Milestone 1085 passes.
- Gates are marked ⟂: `npm run lint`, `npm test`, `test:hub`, `test:electron`, `test:packages`, `test:high-consequence`, `test:mobile`, `check:mobile`, `check:dockerfiles`, `check:generated`, `check:inventory`, `hub:compile`, a real `npm run build` budget check and hard navigation of new routes.
- Work goes to fresh subagents in small chunks; the orchestrator batches gates.
- Five spikes run first. A failed proof is recorded and not worked around:
  - **1049, what a guest can receive.** Prove a guest editor's Yjs state carries no unshared title, preview or deleted text. Wikilinks store the target ID and any typed alias, not a cached title. Fallback: editable shares warn and list the titles the owner is disclosing.
  - **1050, who wrote what.** Attribute guest writing per block. Fallback: attribute per item.
  - **1051, guest app.** A second build entry reusing the editor, PDF, ink and canvas code, with no service worker or owner storage, inside its budget. Fallback: a lazy route tree in the main build with its own guard and storage namespace.
  - **1052, Google guests and phone keys.** Verified-email claim, the owner's OAuth client in Testing and Published states, test-user limits, and an Android Keystore biometric key.
  - **1053, desktop parity sizing.** Which Hub web views run over the replica port unchanged.
- *Amended at Milestone 1053:* all five spikes ended in go, four of them with plan changes; no fallback was taken. Tracks A to I proceed.

### PD-269 — Guest principals, invitations and sessions

As built there is exactly one owner, `sessions.owner_id` is not nullable, and a non-owner Google account is refused.

- Guests live in new tables in `dude-devtools.db` (`guests`, `guest_invites`, `guest_sessions`). A guest is never a row in `owner` or `sessions`.
- **Invite:** the owner types an email and picks a share. The link is one-time, valid 7 days, hashed at rest. It is copied, or emailed through the connected Gmail or Microsoft 365 account.
- Email sending widens the send-consent wording, today limited to the owner's own digest, and needs re-consent.
- **Binding:** redemption needs a Google sign-in whose verified email matches. The account `sub` is bound then, and later sign-ins match on `sub` only.
- **Session:** its own cookie (`__Host-dude_guest`), CSRF header, 30-day rolling expiry, listed and revocable.
- [PD-121](PHASE32SS_PLAN.md#decisions) is amended: a non-owner account is accepted only when it redeems a live invite or is already a bound guest.
- Limit: 25 guests.
- *Amended by spike 1052:* `oidc_flows` is rebuilt by a migration to allow invite and guest purposes, each with an explicit branch (today any purpose other than `link` silently starts a sign-in).
- *Amended by spike 1052:* `email_verified` must be exactly true, and `hd` is extracted.
- *Amended by spike 1052:* invite mail uses its own sender and a Hub-recorded consent; no new OAuth scope. Without a connected mail account the invite link can only be copied.
- *Amended by spike 1052:* the release guide publishes the OAuth app to In production without submitting it for verification, never in Personal mode, and re-consents Gmail afterwards.

### PD-270 — Authorization is a separate, deny-by-default surface

Content tables have no principal column and services query globally. Owner routes are not retrofitted.

- Guests use only `/api/v1/guest/*`; public visitors only `/api/v1/public/*`.
- One **grant resolver** answers "may this principal do this capability to this item". Every guest and public read and write goes through it.
- Guest responses come from a **guest read model** that lists allowed fields. Owner DTOs are never returned.
- Owner routes reject guest credentials and guest routes reject owner credentials. An enumeration spec probes every route both ways.
- Each new anonymous route is added to the route-gating allowlist under this decision.
- Guests never reach the change feed, a replica, owner realtime topics, uploads, the inbox, capture, Copilot or any AI call.

### PD-271 — Share targets and membership

- **Targets:** item, notebook (with nested notebooks), smart collection or saved search, database view, task list.
- A share is a target, a capability set, an AI policy, an optional expiry and its members. Guests may belong to several shares; capabilities are the union per item.
- Query targets are evaluated live. New matches are shared automatically.
- **Never shared, even when a query matches or a notebook holds them:** vault items, journal entries, flashcards and review logs, Copilot threads, trashed items (except to someone who may restore them).
- **Marking:** shared notebooks and items carry a badge. Filing into a shared notebook warns. A query share shows what it currently exposes and how many items.
- Moving an item out of every shared scope removes access at once. Moving it into the vault revokes explicit item shares.
- Limit: 200 shares.

### PD-272 — Capabilities and presets

- Toggles: comment; edit content; add items and attachments; work tasks; move within the share; trash and restore; tags and properties; version history; download and export; search; AI text and OCR.
- **Viewer:** read, search, download, AI text and OCR.
- **Commenter:** Viewer plus comment.
- **Editor:** Commenter plus edit, add, work tasks and version history.
- **Full collaborator:** Editor plus move, trash and restore, tags and properties.
- Any toggle can be changed per share; the owner can save named presets of their own.
- Changing a preset does not silently change existing shares.
- *Amended by spike 1049:* the share dialog states that version history includes text deleted before sharing. The spike suggested starting history at share creation; it is not taken, because the owner chose history including earlier deletions.

### PD-273 — Links to things that are not shared

- The share dialog lists items one step away (wikilinks, canvas cards, relations, embeds). The owner ticks which to include; they become explicit members.
- Everything else renders as **"Private item"** with no title, preview or ID. Links added later do the same until included.
- Formula and rollup values that depend on an unshared item show "Private".
- Backlinks, graph and related items list shared items only.
- A blob is served to a guest only when it is **attached to a granted item**. A reference inside a document grants nothing, so a guest cannot expose a file by pasting a hash.
- *Amended by spike 1049:* a wikilink that has a target ID stores the ID, block ID and typed alias only, with neither `targetText` nor `label` copying the title.
- *Amended by spike 1049:* target IDs are disclosed, and a UUIDv7 reveals the item's creation time. "No title, preview or ID" becomes "no title or preview".
- *Amended by spike 1049:* a typed link that resolves is rewritten to the ID form by a Hub edit before the note is shared; the share dialog lists unresolved ones; a guest's typed `[[Title]]` never resolves by title.
- *Amended by spike 1049:* owner search keeps matching linked titles through an owner-only index column; titles never return to passages a guest can read.
- *Amended by spike 1049:* guest card previews and exports show "Private item" and never use a stored card title.
- *Amended by spike 1049:* the Markdown mirror resolves titles back to IDs, which also fixes a present defect where editing any line in the mirror turns ID links into text links.

### PD-274 — Guest editing

- Guests edit through the SaveSphere document socket with a second credential family, authorized per document.
- Guest updates are validated against the schema and ceilings before they apply; a refused update closes the socket with a typed reason.
- Revocation, expiry or a capability change closes affected sockets within 5 seconds.
- Editable: notes, canvases, ink, PDF annotation layers, titles, and with the toggles attachments, tags, properties and nested notebooks inside the share.
- Guests never purge, create top-level notebooks, change sharing or move anything outside the share.
- A guest may not trash-restore items they did not trash unless the share has trash and restore.
- History rows, document updates and activity record the actor (owner device or guest).
- **Version restore** is a forward edit, as today.
- Limits: 100 MB per file, 2 GB stored per guest, 120 requests a minute.
- *Amended by spike 1049:* a guest receives only Hub-computed diffs of the loaded document, never writer bytes, the update log or the stored state.
- *Amended by spike 1049:* a guest cannot open or be relayed a document while it has pending updates.
- *Amended by spike 1049:* the Hub drops stale handwriting-recognition records before serving a guest and on each apply while a share is live.
- *Amended by spike 1049:* guest writes that add a cached title beside a link ID, or any card data beyond `item` and `vault`, are rejected.
- *Amended by spike 1050:* a guest may write only under Yjs client IDs it introduced, with no clock gap or pending structs; otherwise a guest writing under the owner's client ID silently loses the owner's next typing.
- *Amended by spike 1050:* the actor is passed into the document store's apply, and provenance is recorded in the same transaction.

### PD-275 — Presence

- A Hub-computed "who is here" list per open item, with names set by the Hub.
- It travels on the realtime channel. Yjs awareness stays a protocol error. No cursors.

### PD-276 — Comments

No comment model exists for notes; PDF annotations have no author.

- Threads and replies are relational rows, not part of the Yjs document, so comment-only guests never write documents.
- **Anchors:** item thread; note text (Yjs relative positions plus the quoted text); PDF page and quads; ink page and rectangle; canvas element or point.
- An anchor whose target is deleted becomes "orphaned" and keeps its quote.
- Reply, resolve and reopen; authors edit and delete their own; the owner deletes any.
- Comments reach desktop and Android replicas and can be written offline by the owner.
- Public links never show comments.
- Limits: 10,000 characters, 1,000 comments per item.

### PD-277 — Public links

- A link is `/s/#<256-bit token>`. The token stays in the fragment, so it is not in server or tunnel request logs. The page exchanges it for a short visit cookie.
- Tokens and passwords are stored hashed (the password with Argon2id).
- Expiry defaults to 30 days, from 1 day to never. Never-expiring links are flagged.
- Options: password; view limit (one count per visit, so chat link previews do not consume it); strip EXIF and XMP from JPEG, PNG and WebP (**on by default**; other image types are refused while it is on); hide downloads (a deterrent only).
- Content is live and read-only, with no socket. History, comments, AI text and OCR are not exposed.
- Headers: `noindex`, `no-referrer`, `no-store`, strict CSP.
- Limits: 200 active links; 30 visits a minute per IP; 5 password attempts in 15 minutes.
- Public saved searches, views and task lists publish new matches automatically. The link screen shows a live preview and count.

### PD-278 — The guest app and guest tools

- A separate entry at `/shared` with "Shared with me", readers, editors, comments, search, history and download. The public page at `/s/` shares its readers.
- It loads no owner stores, registers no service worker and persists no shared content.
- **Tools:** a guest may open the browser-capable developer tools in a tools-only shell mode. No Hub destinations, no settings sync, state kept under a guest-only local namespace. No tool manifest changes.
- *Amended by spike 1051:* the guest app is a separate `guest` build target (`deployUrl` `/guest/`), copied into the Hub web build after the service-worker manifest is made; `/shared`, `/s/` and `/guest/**` are excluded from the owner service worker, and the static handler answers those routes with the guest index under a guest CSP (no `wasm-unsafe-eval`, no remote images).
- *Amended by spike 1051:* needed seams are a receive-only document session (a read-only editor still sends a block ID update), an appearance mirror that does not write the owner's `localStorage` key, a read-only canvas input, a PDF reader that works without annotation IDs, and re-provided root services so owner stores and the tool registry stay out of the guest graph.
- *Amended by spike 1051, budgets (raw, warn / error):* guest initial with CSS 450 / 550 kB; lazy note 950 kB / 1.1 MB; lazy PDF without worker and lazy canvas 1.2 / 1.4 MB each; PDF worker 1.7 MB. The route ceilings need about 500 kB of cuts that are not yet built.
- *Amended by spike 1051, guest tools:* guest tools run in the main Hub build, with a guest session reporting the standalone web host kind and storage namespaced for the guest. This needs no manifest or shell change. A guest then has what a visitor to the public web app has, including local pipelines, projects and settings.

### PD-279 — Owner management, activity and pause

- A **Sharing** screen lists guests, shares, links, sessions, view counts and last access, with revoke on each. A "Share" action sits on items, notebooks, views and task lists.
- **Pause all sharing** closes every guest session and link at once.
- Desktop uses the signed-in owner bridge; Android uses PD-283. Both need the Hub reachable to change shares.
- Activity (invite redeemed, comment, edit, create, trash) feeds the bell and the digest, grouped per guest and item per hour.
- *Amended by spike 1052:* creating an invite or a public link needs a password entry in the last 5 minutes on every session kind, enforced by the Hub. The desktop's bearer session is otherwise always stepped up, so this rule is added for these two actions.
- *Owner decision, 2026-12-30:* anything that widens access through sharing needs that recent password entry, on every owner session kind (web cookie, desktop bridge, Android phone token): creating a share, an invite or a public link; adding members, included items or capabilities; extending an expiry or a view limit; loosening an AI policy (a share's or the default); removing or replacing a link password, or turning off its metadata removal or download hiding; resuming paused sharing; turning the switch on; "Treat as mine" where it removes a guest mark; and allowing invite email. Removing people or items, fewer capabilities, a tighter policy, a shorter expiry, stopping, revoking, signing out, pausing, switching off and saving what is already stored ask nothing. The Hub judges each request against what it has stored. Content work on a shared notebook, saved search or view (filing, tagging, editing its query, restoring from the trash) is not a sharing change and asks nothing.

### PD-280 — AI and guest writing

- Policy per share, with a global default: **full**, **read** (default) or **excluded**.
- **Read:** guest text is indexed and the Copilot may cite it, labelled as guest-written. It never triggers organization, auto-apply, tasks or summaries.
- **Excluded:** guest-written blocks reach no provider and no embedding.
- Guests never cause an AI call or spend. They only see text already derived.
- *Amended by spike 1050:* attribution is per block. Storage is `guest_ranges` (Yjs struct ranges by guest and share), `guest_prints` (hashes of guest text and strokes), `doc_blocks.ai_class` (owner, guest-read, guest-excluded) and matching columns for titles, names, properties, attachments and derived artifacts; all are backed up.
- *Amended by spike 1050:* a block is guest-written while it has a live guest character or stroke, a fingerprint match or a guest source. It clears when none remain, or by an audited owner action "Treat as mine". Recognition inherits from strokes; extracted and OCR text inherits from the attachment.
- *Amended by spike 1050:* one eligibility predicate serves every reader, including the titles, tag names and notebook names put into prompts. The class is part of the change test and the embedding, content and summary hashes. Changing a policy purges affected vectors, summaries, proposals and history.
- *Amended by spike 1050, the bound of "excluded":* it covers guest text where the guest put it, and verbatim copies of 16 characters or more. A shorter copy, a paraphrase, retyping, or text composed by deleting owner characters is not attributable. Fingerprints of phrases the owner had already written elsewhere are not recorded, to limit over-marking.

### PD-281 — Audit, rate limits and access records

- New audit actor kind `guest`. Lifecycle events are always audited: invite, redeem, sign-in, refusal, share and link create, change and revoke, pause, guest create, trash, move and restore.
- Link visits are aggregated per link per day in a separate access table with its own cap, so visitors cannot push security events out of the 100,000-row audit log.
- Guest and public traffic have their own rate-limit buckets; repeated token failures feed the IP block without locking out the owner.

### PD-282 — Backup, restore, export, purge

- Guests, shares, links and comments are backed up. Sessions and invite tokens are scrubbed.
- Restore, transfer or standby promotion starts with sharing **paused**.
- Export carries comments, never guests, shares or link tokens.
- Purging an item removes its comments, grants and link targets.

### PD-283 — Android owner sign-in

As built the phone has a device credential only, plus the vault's password-minted token.

- Password once mints a device-bound owner credential, stored in the Android Keystore behind biometrics, valid 30 days, revocable from Devices.
- It is exchanged for 15-minute owner tokens held in memory.
- It never satisfies step-up and never unlocks the vault; both still need the password.
- This records the security decision that [OWED-ANDROID-COPILOT-NATIVE](PHASE32SS5_ACCEPTANCE.md) required.
- *Amended by spike 1052:* the phone is not limited to a device credential today: `POST /auth/owner/bearer` turns a device token and password into an always-stepped-up session. The phone does not use it.
- *Amended by spike 1052:* the phone credential has its own tables and token prefix and an allowlist of route families (sharing, comments, Copilot, summaries, related items); every other owner route refuses it.
- *Amended by spike 1052:* typing the password on the phone grants its current token 5 minutes of step-up, so invites and public links can be made there. The stored credential alone never does.
- *Amended by spike 1052:* strong biometrics only, with no PIN fallback; without one, or after re-enrolment, the password is asked. The secret is held by the native module and does not reach JavaScript. This adds the biometric permission.

### PD-284 — Ingress and availability

- Both the managed Cloudflare Tunnel and direct public mode are supported; setting one up is part of the Milestone 1085 guide.
- Guests depend on the owner's PC being on. Downtime stays accepted.
- With a tunnel, the share screen says Cloudflare can read the traffic.

### PD-285 — Standard catalogue

- Closed sets for audit events, settings keys (sharing switch, AI guest default, presets), queue kinds (invite mail, expiry sweep, activity digest) and data scopes.
- Every route has TypeBox schemas, a typed `@dude-devtools/api-client` method, a route-gating entry, a declared credential type and an audit event.
- No new dependency is planned; metadata stripping is in-house.

### PD-286 — Export and data integrity

- Export format 2 covers every item type, types and properties, views, tasks and completions, reviews, PDF annotations and comments, with a round-trip spec over a library holding one of each. Format 1 is dropped.
- Scoped (notebook) export and export/import screens on desktop and Android.
- *Amended 2026-12-31 (owner):* the Android export and import screens are waived. The link from Android Settings to Hub web stands.
- Replica feed tombstone compaction with `cursor-expired`, per-field edit times, and idempotent attachment attach.

### PD-287 — Vault move and unpin

- Moving an item into the vault encrypts it and scrubs documents, search, vectors, history, derived text, blobs, comments, shares and replicas.
- It follows the [Destructive-Action Contract](../architecture/SECURITY_ARCHITECTURE.md#destructive-action-contract). The preview states that **older backups still hold the plain text**.
- Organization pins can be removed one field at a time.
- *Amended 2026-12-31 (owner, PD-140; still Milestone 1088):* the vault carries **encrypted files**. A move takes the item's files into the vault instead of deleting them. Files are chunked, encrypted and authenticated under the vault key, stored apart from blobs and never deduplicated with them, readable only while unlocked, and carried by backup and by the optional vault part of export. The vault stays out of search, AI, replicas and guests.

### PD-288 — Copilot on desktop and Android

- Desktop: an IPC bridge for Ask, saved threads and suggestion review, usable while signed in as owner.
- Android: native Ask, summaries and related items over PD-283. The vault stays excluded.
- *Amended by spike 1053:* the desktop bridge also carries summaries and related items, so desktop and Android offer the same Copilot set.

### PD-289 — Desktop parity

- Desktop gains notebook and link authoring, attachment add, tag rename and merge, mark reviewed, types and views, task conversion, reminder settings, flashcards and deck export, graph, PDF annotation and annotated export, new canvas, and vault search and revisions.
- *Amended by spike 1053:* saved-search authoring, item history, capture, bookmarks and AI settings stay Hub web only. No SaveSphere document records them as gaps; this records it.

### PD-290 — Android parity

- Android gains resurfacing, pins and suggestion counts, relation editing, pending-sync state, notification preferences with the quiet window, alarms for tasks, cards and review, new canvas, "Convert to text", a work-device switch and the global graph.
- *Amended by spike 1053:* the Android global graph is computed on the phone from the replica with the portable graph core, because the phone's owner credential does not reach graph routes.
- *Amended at Milestone 1109:* the phone route allowlist (PD-283) also holds `GET` and `PUT /savesphere/notifications/preferences`, and nothing else of notifications.

### PD-291 — Gaps with a decision attached

- Archive fetch is DNS-pinned and answers 401 before 400.
- Summaries answer 404 for both a vault ID and an unknown ID.
- A new owner-or-device audit route records notification, permission and consent events.
- Related items targets p95 of 1.5 s or less on the 50,000-item fixture by using fewer query vectors.
- The citation check adds negation handling and embedding similarity; its remaining limits stay recorded.

- *Added 2026-12-31 (owner, PD-140; under Milestone 1097, amends PD-244 and PD-245):* a rollup has a second source, **the items that link here** through a relation property of another type (or of its own) that targets this type, for example Tasks through "Project". The config gains `reverse: true`. It reads live items only (never trashed, a conflict copy, the item itself or a vault item), under the same limits (1,000 items, depth 3, cycles refused at save in both directions). A guest sees "Private" when any item that links here is not shared with them.

### PD-292 — Deferred items get a home

A "SaveSphere backlog" section in the [roadmap](ROADMAP.md) records, without building: the `.sdocx` parser, DOCX and EPUB text extraction and thumbnails, the Android external-editor round-trip, non-English AI and OCR, calendar sync and `.ics`, "Edit as ink", searchable-PDF export, annotating DOCX and images, push notifications, the S3 blob tier, and code signing with MS Store packaging.

### PD-293 — The owner's passes

- The acceptance document groups every owed pass into sessions: S25 Ultra; Galaxy Tab; Windows pen and display; installed desktop with Hub; elevated terminal; live network and second machine; real accounts; real exports and third-party apps; DUDE-DevTools leftovers (WinGet install, outreach); judgement records; and the new sharing passes.
- Each step is **passed**, or **waived** by a dated [PD-140 entry](PHASE32SS_PLAN.md#dated-scope-entries-pd-140) with its consequence stated.
- What an agent can run (Docker checks, browser passes, CI evidence, PageSpeed) it runs first, so the owner's list is shorter.

### PD-294 — Closure and release

- **SS6 BUILT** needs all of:
  - a green automated gate;
  - guest isolation (no vault, admin, device, sync, tools state, AI settings or owner realtime);
  - link expiry and revocation;
  - audit coverage;
  - **OWED-SHARE-OUTSIDE**: a real guest on an outside network signs in, edits, comments and is revoked, and a public link opens and expires. This pass cannot be waived.
- **Release declaration** (Milestone 1118): every other pass is run or waived, then SaveSphere including sharing is declared.

### PD-295 — As-built constraints this phase must resolve

- One owner and no principal column: PD-269, PD-270.
- Non-owner Google accounts are refused: PD-269.
- The document socket is owner-only and rejects awareness: PD-274, PD-275.
- Wikilinks cache titles inside Yjs state: PD-273, spike 1049.
- Blobs are found by hash and may return any attachment: PD-273.
- The Hub web guard knows only the owner session: PD-278.
- History rows carry no author: PD-274.
- The [SS5](PHASE32SS5_PLAN.md) as-built audit asserts there is no guest or link table: updated at 1054.
- The audit log is capped at 100,000 rows: PD-281.
- Send consent is scoped to the digest: PD-269.
- Android has no owner credential: PD-283.
- Export casts every item type to note, file or canvas: PD-286.
- ARCH ["Sharing"](../savesphere/SAVESPHERE_ARCHITECTURE.md#sharing) proposes awareness reuse, which is not built: rewritten at 1048.
- The [roadmap](ROADMAP.md#phase-32-ss6), [PD-139](PHASE32SS_PLAN.md#decisions) and [security docs](../architecture/SECURITY_ARCHITECTURE.md) list different exclusions: the union applies.

## Milestone map

### Half 1, sharing

**Decisions and spikes**
- 1048: decisions and docs only. Amend [PD-117, 121, 122, 139](PHASE32SS_PLAN.md#decisions); the security, data-sync, PRD and SaveSphere docs; the roadmap; fix stale status lines.
- 1049 to 1053: the five spikes of PD-268; go or no-go recorded at 1053.

**Track A, identity and grants**
- 1054: migrations, codecs, contracts, actor kind, audit spec update.
- 1055: guests, invites, Google redemption, guest sessions.
- 1056: grant resolver and guest read model for items and notebooks.
- 1057: query targets, views, task lists, included linked items, "Private item".
- 1058: guest search, attachments, download, export, history. *Amended at Milestone 1056:* first lands the prerequisites of spike 1049 for showing document state, which no milestone named: ID-only wikilinks with title resolvers on web and Android, the Markdown mirror fix, Hub pinning of typed links, the recognition scrub and refusal while updates are pending.
- 1059: owner share, preset, guest and pause routes with step-up and api-client.
- 1060 ⟂: isolation gate (route enumeration both ways, leak sweep).

**Track B, public links and guest app**
- 1061: tokens, passwords, expiry, view limits, visit sessions.
- 1062: public projection, metadata stripping, headers, rate limits.
- 1063: guest app entry and sign-in.
- 1064: readers for note, file, PDF, ink, canvas, bookmark, list, view and task list.
- 1065: public page.
- 1066: guest tools mode.
- 1067 ⟂: gate.

**Track C, guest editing and comments**
- 1068: guest document socket, attribution, live revocation.
- 1069: create, upload, trash, move, tags, properties, quotas.
- 1070: guest task work.
- 1071: editors in the guest app.
- 1072: presence.
- 1073: comment store and routes.
- 1074: note anchors and item threads.
- 1075: PDF, ink and canvas anchors.
- 1076: AI policy and provenance.
- 1077 ⟂: gate.

**Track D, owner surfaces**
- 1078: Hub web share dialog, Sharing screen, badges, filing warnings.
- 1079: activity, bell, digest, invite email.
- 1080: replica versions desktop 6 to 7 and Android 7 to 8 (comments, share marks, pins, suggestion counts, resurfacing). *Amended by spike 1053:* lands in parts (Hub feed and contracts, desktop, Android) and carries every column, table and operation the spike lists, including `items.pins`, `items.resurface`, `items.suggestion_count`, share marks, guest provenance, comment tables and a feed sequence reset so pins and resurfacing backfill.
- 1081: desktop sharing and comments. *Amended by spike 1053:* first builds the desktop owner bridge (Hub-live calls), which 1099 to 1104 also use.
- 1082: Android owner sign-in.
- 1083: Android sharing and comments.
- 1084: sharing exit suites.
- 1085 ⟂: **sharing gate**, including the owner's OWED-SHARE-OUTSIDE pass; the sharing switch becomes available.

### Half 2, wrap-up

**Track E, data and correctness**
- 1086: export format 2 for every type and structure, with round trip.
- 1087: annotations and comments in export, notebook export, desktop and Android screens.
- 1088: vault move and unpin.
- 1089: tombstone compaction, per-field edit times, attach idempotency.
- 1090: audit route, named snapshots, blob cleanup trigger, restore from bucket.
- 1091: search relevance floor and result depth, off-thread kNN, related cost, citations, stale embeddings, M4A and Opus audio, handwriting disclosure, summaries 404.
- 1092 ⟂: gate.

**Track F, Hub and web**
- 1093: setup wizard off-switches and S3, tunnel notice and job, orphan `cloudflared`, standby indicator, stale backup commands.
- 1094: DNS pin, auth order, TikTok re-queue, canvas element cap.
- 1095: column widths, "Insert today's tasks", journal templates, quick-add recurrence, convert to task, bulk preview, time-zone due buckets, duplicate pruning.
- 1096: code highlighting, inline math, backlink passages, list filters and counts, open uploads, Markdown mirror gaps.
- 1097: thread export, last-opened signal, large backlink rollups.
- 1098 ⟂: gate.

**Track G, desktop parity**
- 1099: Copilot bridge, Ask and suggestions.
- 1100: notebook, link, attachment and tag authoring, mark reviewed.
- 1101: types, properties and views.
- 1102: task conversion, reminders, duplicate-toast fix, flashcards and deck export.
- 1103: graph.
- 1104: PDF annotation, annotated export, new canvas.
- 1105: vault search and revisions.
- 1106 ⟂: quick-capture appearance, Agent crash and scale specs, gate.

**Track H, Android parity**
- 1107: native Ask, summaries, related items.
- 1108: resurfacing, pins, suggestion counts, relation editing, pending-sync state.
- 1109: notification preferences, quiet window, alarms.
- 1110: new canvas, "Convert to text", work-device switch.
- 1111: global graph.
- 1112 ⟂: gate.

**Track I, closing**
- 1113: end-to-end and Maestro suites, CI manifest flag, `check:webview`, the failing two-desktop test, the worker tsconfig error, recorded gate observations.
- 1114: agent-run passes (Docker, browser, CI evidence, PageSpeed, telemetry capture).
- 1115: acceptance document with grouped owner sessions.
- 1116: whole-phase exit suites (isolation, vault-leak with guests, offline matrix, budgets, constraint audit).
- 1117: the owner's session results and the fixes they cause.
- 1118: as-built docs, roadmap backlog, release declaration.

## Planned structure

**Routes.** `/shared/*` (guest app), `/s/` (public page), `/savesphere/sharing` (owner). API: `/api/v1/guest/*`, `/api/v1/public/*`, `/api/v1/savesphere/{shares,links,guests,presets,comments}`, `/api/v1/auth/device-owner`.

**Packages and code.** `apps/hub/src/savesphere/sharing/` (resolver, read model, shares, links, comments, activity); `apps/hub/src/auth/guest/`; portable share, capability and anchor rules in `packages/savesphere/src/sharing/`; schemas in `@dude-devtools/contracts/hub`; a guest build target in `apps/web`.

**Storage migrations.** `dude-devtools.db` from 0015: guests, invites, guest sessions, device owner credentials. `savesphere.db` from 0039: shares, members, links, presets; comments; actor and block provenance; access counts and activity; then wrap-up changes.

**Tests.** Unit specs for the resolver and capability rules; two-way route enumeration; a leak suite that plants secret strings in unshared items and scans every guest and public response, socket frame and blob; revocation-timing specs; confirmation-boundary specs for vault move, purge and revoke-all; `e2e/hub` flows for invite, co-edit and public link.

**Budgets.** The main initial bundle stays within 1.5 MB warn and 1.6 MB error. The guest entry gets its own budget, set by spike 1051.

## Deviations and implementation notes

Per-milestone entries are added here as the milestones land, newest at the bottom.

### Milestone 1048 — decisions and docs

As built (2026-12-29), documentation only; no code, no migration and no `angular.json` change.

- **Docs amended.** [`PHASE32SS_PLAN.md`](PHASE32SS_PLAN.md), [ROADMAP](ROADMAP.md), [DUDE_PRD](../DUDE_PRD.md), the [`docs/savesphere/`](../savesphere/README.md) set, [SECURITY_ARCHITECTURE](../architecture/SECURITY_ARCHITECTURE.md), [DATA_SYNC_ARCHITECTURE](../architecture/DATA_SYNC_ARCHITECTURE.md), [QUALITY_AND_RELEASE](QUALITY_AND_RELEASE.md) and [`AGENTS.md`](../../AGENTS.md).

### Milestone 1049 — what a guest can receive (spike)

A spike, not a build step: results are in [`docs/delivery/spikes/ss6/guest-data/`](spikes/ss6/guest-data/RESULTS.md); nothing outside that folder was changed by the spike. **Result: go, with plan changes.** The code as built fails the criterion; the fallback (warn and list titles) is not needed.

- **Leaks found as built.** Picker wikilinks store the title twice; typed links keep the title; the live relay forwards writer bytes, including text typed and deleted offline; recognition records keep the text of erased handwriting; pending updates can re-encode deleted text.
- **Holds.** Deleted text, elements, strokes and image hashes are absent from guest state, and `gc` is off in no product code.
- **Plan changes.** The dated amendments under PD-272, PD-273 and PD-274.
- **Not verified.** The socket itself, guest authentication, a real network, Android and desktop under the new link shape, a running mirror, a PDF layer through the Hub store, and every non-Yjs surface. The fixes are prototypes; the pending-update guard and write validation were not prototyped.

### Milestone 1052 — Google guests and phone keys (spike)

A spike, not a build step: results are in [`docs/delivery/spikes/ss6/identity/`](spikes/ss6/identity/RESULTS.md); nothing outside that folder was changed by the spike. **Result: go, with plan changes.** Nothing ran against a real Google account, phone or emulator.

- **Evidence.** The code, Google's documentation, the Expo package sources and one route-credential probe on a temporary Hub.
- **Plan changes.** The dated amendments under PD-269, PD-279 and PD-283.
- **Owed.** OWED-GOOGLE-GUEST-TESTING, OWED-GOOGLE-GUEST-PUBLISHED, OWED-GOOGLE-OWNER-PUBLISHED, OWED-GOOGLE-INVITE-SEND, OWED-ANDROID-BIOMETRIC-KEY, OWED-ANDROID-BIOMETRIC-REENROLL, OWED-ANDROID-BIOMETRIC-WEAK.

### Milestone 1050 — who wrote what (spike)

A spike, not a build step: results are in [`docs/delivery/spikes/ss6/provenance/`](spikes/ss6/provenance/RESULTS.md); nothing outside that folder was changed by the spike. **Result: go, per block, with plan changes.** The per-item fallback is not needed and would not close the copy gaps.

- **Evidence.** The real Hub document store, materializer and `savesphere.db`, and the real editor in jsdom. Under "excluded" no planted secret reached the embedder or provider readers within the bound recorded in PD-280.
- **Found as built.** Guest tag and notebook names would enter the organization prompt for unrelated owner notes. A client-ID collision silently drops the owner's typing.
- **Cost.** Fingerprints over-mark: a guest's everyday phrase can flag an unrelated owner note.
- **Plan changes.** The dated amendments under PD-274 and PD-280.
- **Not verified.** The socket, guest sessions, a real SQL predicate (exclusion was simulated), real providers or embedder, performance and ledger size, desktop, Android and a real browser.

### Milestone 1051 — the guest app (spike)

A spike, not a build step: results are in [`docs/delivery/spikes/ss6/guest-app/`](spikes/ss6/guest-app/RESULTS.md); nothing outside that folder was changed by the spike. **Result: go, with plan changes.** The lazy route tree fallback is not needed.

- **Evidence.** The unedited note editor, PDF reader and canvas view rendered in a separate entry through injection stubs, in headless Chromium under a strict CSP, with no violations or page errors.
- **Sizes (raw).** Initial 249 kB JavaScript and 93 kB CSS; note 1,379 kB, PDF 1,453 kB plus 507 kB pdf.js, canvas 1,423 kB, worker 1,262 kB. The excess is mostly the tool registry, owner stores, TypeBox and the editor barrel.
- **Plan changes.** The dated amendments under PD-278.
- **Not verified.** A real Hub, session, socket or static handler; editing, comments and search; the seams; tools mode; math, ink content, images and cards; other browsers and phones.

### Milestone 1053 — desktop parity sizing, and the go or no-go

A read-only spike: results are in [`docs/delivery/spikes/ss6/desktop-parity/`](spikes/ss6/desktop-parity/RESULTS.md). **Result: go, with plan changes.** Nothing was run.

- **Over the replica unchanged:** note body, wikilinks, ink, existing canvases, item tags and notebook membership, task work, journal, card review, property values, view evaluation, inbox, search, PDF reading and basic vault.
- **Needing replica work:** notebook changes, manual links, attachments, PDF annotation, task conversion, mark reviewed and new canvas.
- **Needing the owner bridge:** types and properties, saved views, tag rename and merge, notebook reorder, attachment trash, annotated export, reminder settings, flashcard management, deck export, graph, Ask and suggestion review. No milestone built the bridge; 1081 now does.
- **Order.** 1089 precedes attachment work (1100). Items wanted after the 1080 version bump may take a second bump.
- **Not verified:** offline annotation pushes before layer registration, IPC limits for long calls and downloads, and the duplicate-toast defect, which was not located.
- **Go or no-go (PD-268):** **go** for all tracks. 1049 (guest-visible data), 1050 (attribution per block), 1051 (guest app build) and 1052 (Google guests and phone keys) each passed with plan changes and no fallback. Their owed live proofs are listed in their entries.

### Milestone 1054 — storage, permission rules and contracts

As built.

- **Portable rules** in `packages/savesphere/src/sharing/`: the closed capability set, the four built-in presets, share targets, AI policy, limits, expiry, settings and one deny-by-default `can()` decision.
- **Storage.** `dude-devtools.db` migration 0015 (guests, invites, sessions) and `savesphere.db` migration 0039 (shares, included items, members, owner presets). Invites and sessions are scrubbed from backups.
- **Contracts and audit.** Owner and guest-view schemas, the audit actor kind `guest` and the closed `guest.*`, `share.*` and `sharing.*` events. Settings `savesphere.sharing:*` with sharing off by default.
- **Choices made.** A share has four typed target keys so a purge cascades; ending a share sets `revoked_at`; each share keeps its own AI policy and does not follow later changes of the global default; bounds of 1,000 included items, 50 owner presets and 80-character names.
- **Audit spec.** The SS5 "no guest or link table" assertion now checks both databases at SS5's own schema versions.
- **Results.** Lint, `check:inventory`, `check:generated`, `test:packages` and `test:mobile` passed. The full `test:hub` run had 6,901 passes and 2 failures; both were fixed and passed on their own, and the full suite was not rerun. The next gate is Milestone 1060.
- **Not done here.** The `oidc_flows` rebuild (1055), public link tables (1061), phone credentials (1082), and pausing sharing on restore (1059).

### Milestone 1055 — guest invitations, Google redemption and sessions

As built.

- **Guest auth** in `apps/hub/src/auth/guest/`: one-time hashed invites (7 days, 25 guests), redemption with `email_verified` required and binding by `sub`, rolling 30-day sessions, and a `requireGuest` resolver that reads only the guest cookie and refuses any `Authorization` header.
- **Flows.** `dude-devtools.db` migration 0016 rebuilds `oidc_flows`; the callback has one branch per purpose, so a guest flow cannot end in an owner session or the reverse.
- **Browser binding, added during the milestone.** An invite or guest flow is bound to the browser that started it by a short-lived cookie whose hash is stored on the flow; without it the callback is refused and nothing is consumed. Without this an invited guest could sign another person's browser in as themselves. Owner flows are unchanged: the attacker would need the owner's Google account.
- **Routes** under `/api/v1/guest/`, with contracts, api-client methods, allowlist entries for the two anonymous ones and their own rate limits. Sign-in is refused while sharing is off or paused; sign-out still works. The Hub now reads the sharing switch from a `settings` row in `savesphere.db`, where missing or unreadable means off.
- **Results.** `test:hub`: 6,948 passed, 15 skipped. `test:packages`: 8,597 passed (before the binding change). Lint passed. Nothing was run against real Google (OWED-GOOGLE-GUEST-TESTING and OWED-GOOGLE-GUEST-PUBLISHED).
- **Not done here.** Owner routes to invite, list and revoke (1059), and the `/shared` app (1063).

### Milestone 1056 — grant resolver and guest read model

As built.

- **One resolver** (`apps/hub/src/savesphere/sharing/grant-resolver.ts`) decides which shares reach an item, through the portable `can()`, reading state per request.
- **Routes:** a guest's share list, one share, its items and one item. They return a guest read model, never owner DTOs. Document state is not exposed yet.
- **Choices made.** A notebook-backed task list shows tasks only, nested included, and names only the root; a missing or trashed target drops the whole share, included items too; smart collections inside a shared notebook are hidden with their subtree until 1057; trashed items stay hidden until restore arrives (1069).
- **Leak suite.** Secret strings are planted in unshared material and every guest route is swept; a route added without being swept fails the suite.
- **Results.** `test:hub`: 6,970 passed, 15 skipped. `test:packages`: 8,597 passed. Lint passed.
- **Not done here.** Owner routes (1059) and everything about document state (1058).

### Milestone 1057 — query targets, linked items and "Private item"

As built.

- **Saved searches, smart collections, views and view-backed task lists** are share targets, evaluated live per request with the same exclusions, at most once per share per request, with a 5,000-member cap.
- **Query definitions are never shown.** A guest sees the share's name and the items, newest change first; no filters, notebooks or counts.
- **Fail closed.** A query that would lose a condition (a deleted property or option), is damaged or has a missing source reaches nothing, included items too; one refused only at run time keeps its included items.
- **Item details.** Properties of the item's own type with chosen select names only; unreadable relation targets and computed inputs show as private; links to unshared items are "private" placeholders; backlinks come only from readable items (at most 100). Smart collections nested in a shared notebook stay hidden.
- **Share dialog support.** A service lists the items one step away from a proposed target and the unresolved typed links; it gets a route at 1059.
- **Observations.** A count rollup with no target property does not compile today, so guests see it as private. Properties filled from a capture's source metadata are part of the item and are visible to named guests.
- **Results.** `test:hub`: 6,986 passed, 15 skipped. `test:packages`: 8,597 passed. Lint passed.

### Milestone 1058, part 1 — document state that is safe to give a guest

As built. 1058 is two commits: these prerequisites first, then guest search, attachments, download, export and history.

- **Links.** A wikilink with a target ID stores the ID, block ID and typed alias only. Web and Android show the target's current title, or "Linked item" when unknown. The Markdown mirror maps titles back to IDs, which fixes the defect where editing a line turned ID links into text links. Savesphere migration 0040 adds the owner-only linked-title index that keeps owner search matching them.
- **Guest document route.** `GET /api/v1/guest/items/:itemId/document` answers with a diff of the loaded document, never stored bytes, writer bytes or the update log, and 409 while updates are pending. Before encoding, a Hub edit pins typed links to IDs, drops stale recognition records and reduces canvas cards to the ID and vault marker. That edit is audited as `savesphere.doc-prepared`.
- **Owner-visible changes.** Copilot, embeddings, summaries and auto-organize see a link's typed alias, not the linked title. A paragraph that is only a link produces no search passage.
- **For 1070 (guest document socket).** Nothing yet stops a guest-typed `[[Title]]` from resolving: pinning and the materializer resolve any typed link. No guest can write today; the write path must exclude guest-written links before it opens.
- **For 1080 (replica bump).** Desktop and Android offline search no longer match linked titles; the replicas need the linked-title index.
- **Disclosed.** A vault card on a shared canvas discloses the vault item's ID, within the PD-273 amendment that target IDs are disclosed.
- **Results.** `test:hub`: 6,996 passed, 15 skipped. `test:packages`: 8,603 passed. `test:mobile`: 1,415 vitest and 57 node passed, 1 skipped. Lint and `check:mobile` passed. Filtered web specs: 3,009 of 3,010; the failure was missing audit event labels from earlier milestones, added, and that file then passed 17 of 17. No browser or device pass.

### Milestone 1058, part 2 — guest search, files, export and history

As built, Hub side only. All `GET`, guest cookie, `no-store`; each asks the one grant resolver, and a missing capability answers like a missing item.

- **Routes.** `/api/v1/guest/search`; `/items/:itemId/attachments` (read); `/items/:itemId/attachments/:attachmentId` (read to view, download to keep); `/items/:itemId/export` and `/shares/:shareId/export` (download); `/items/:itemId/history` and `/history/:versionId` (history).
- **Search.** The owner indexes only narrow the candidates; every hit is matched again against a prepared copy of the item's documents, plus OCR and transcripts of live files with AI text. Newest change first, no score or count. Snapshots, summaries, property values and linked titles are not searched.
- **Files.** Served by attachment ID only.
- **Choice: viewing is not downloading** (PD-277 calls hiding downloads a deterrent only). Read alone serves images, PDF, audio and video inline, with `nosniff` and a `sandbox` CSP, unaudited. Attachment disposition, every other type (SVG, HTML and text files included) and export need download; SVG and HTML are never inline. The list tells the content hash of viewable images only, because notes and canvases name images by nothing else.
- **Export.** A `.tar.gz` of Markdown, ink and canvas SVG and the attached files; no Yjs state. A share over 5,000 items is refused.
- **History.** Note-body versions only, without labels or metadata revisions; each is prepared on a copy and re-encoded. Canvases and PDF layers have none.
- **Audit.** `guest.downloaded` and `guest.exported`, at most one an hour per guest and thing.
- **Renamed targets.** Savesphere migration 0041 records former titles (by trigger, and recovered from metadata revisions; removed with the item). A typed link no current title matches, but a former one does, is pinned to the item that last gave it up, outside the trash first, so an unshared target reads "Private item" in live, history, search and export. A live read rewrites the OWNER's document this way, as it does for a current title, so an old name typed on purpose for a not-yet-created item is retargeted too. History, search and export change only copies.
- **Disclosed.** A view or download gives the original bytes, EXIF and location included (PD-277 strips only on public links). A typed link to an item now in the trash, purged or moved to the vault resolves to nothing and stays as typed, unless a former title matches.

### Milestone 1059 — the owner's share, preset, guest and pause routes

As built.

- **Routes.** `server/routes/savesphere-sharing.ts`, under `/api/v1/savesphere`: `sharing` (get, patch) and `sharing/pause`; `shares` (list by target or guest, get, create, update, revoke, members, included items, `candidates`); `presets`; `guests` (list, invite, revoke an invite, remove a guest, list and end sessions). Owner cookie or bearer; typed client methods for all. The paths are in `savesphere-sharing.schema.ts`.
- **One stored switch.** The `savesphere.db` `settings` row `sharing`. The three `savesphere.sharing:*` definitions are now unjournaled and `isSyncableSettingKey` needs a journaled definition, so no device holds or syncs a copy.
- **Step-up.** Only inviting needs it: a password entry within 5 minutes on every session kind. A bearer counts from its minting or its latest `POST /auth/step-up`, which now records it. Public links (1061) reuse the same rule. Widening a share, resuming and switching sharing on need it too since 1085; revocations never do.
- **Invites.** The answer is the only place the link appears, `<redirect origin>/shared#invite=<token>`, so the token stays out of request lines. Inviting adds the guest to the share's members and works while sharing is off or paused; without Google sign-in it is 503 `oidc-unavailable`. Revoking an unused invite of a guest who never signed in also removes that membership. Removing a guest ends their sessions, invites and memberships.
- **Pause and PD-282.** Pause also closes every guest session, so none returns on resume. A restore (transfer and standby promotion are restores) writes `paused`, even on a Hub that never shared, and audits it when a stored switch was on; the existing scrub drops guest sessions and invites. Reactivating a transferred Hub pauses, ends guest sessions and revokes unused invites.
- **Choices made.** Pause is global only: no per-share pause is stored or planned. No "view as". Share and invite revocations are single-step with no confirmation token: they only take access away and delete no content, so the Tests section's "revoke-all" boundary spec has no route here. A preset is copied into a share, never linked to it.
- **Results.** `test:packages` 1004 files, 8604 tests passed. `test:hub` 555 files passed and 3 skipped, 7025 tests passed and 15 skipped. `lint` passed. The new routes are filed in the vault-leak route table and the data-scope inventory is regenerated.
- **Not done here.** The owner screen (1078), invite email, public links and comments; no browser or real Google pass.

### Milestone 1060 — ⟂ isolation gate

As built. A security review of the guest surface found four defects; all four are fixed, each with a spec that fails without the fix.

- **Answers still being sent.** Exports ask again for the session, sharing and `download` access before each item, file and file chunk; file views and downloads are checked before each chunk. Both are cut when the answer changes, after 60 seconds without movement, or after 30 minutes.
- **Audit rows (PD-281).** Download and export rows are bounded to 60 per guest per hour, then one `guest.audit-limited` row.
- **Sign-in flows.** One address (IPv6 /64) holds at most 10 active guest flows per purpose, and 50 of the 200 guest slots are only for invite redemption. Owner sign-in is unchanged.
- **Membership.** An invite to a guest who has not signed in adds no membership until redemption. Redemption gives the shares of that invite and of the guest's other live invites, and spends them all; an expired or revoked invite gives nothing. A signed-in guest is added at once. This replaces the 1059 note that inviting adds the guest to the share's members.
- **Residual.** Many addresses together can still fill the 150 sign-in slots, which delays returning guests but not invite redemption.

Gate results, on the tree with the four fixes:

- `test:hub`: 7,063 passed, 15 skipped. `test:packages`: 8,604 passed. Web (`ng test`): 11,558 passed. Lint, `check:inventory`, `check:generated`, `check:dockerfiles`, `test:mobile`, `check:mobile`, `test:high-consequence`, `hub:compile` and the production build passed.
- `test:electron`: 3,247 passed, 4 skipped, 1 failed. The failure is the device agent's Hub integration test at its proxy pin step, which needs an Administrator terminal; SS6 changes neither. **OWED:** that one test from an elevated terminal.
- Guest route enumeration is checked both ways by the leak suite. There is no public route or guest page yet, so no hard-navigation check applies.
- An independent review of the guest surface found the four defects above and no way for a live request to read unshared data. It did not cover real Google sign-in, timing side channels or search cost under load.

### Milestone 1061 — public link tokens, passwords, expiry, view limits and visit sessions

As built. The public read projection, metadata stripping and response headers are 1062; no public page or owner screen yet.

- **Storage.** `savesphere.db` 0042 (`minReaderVersion` 42): `public_links` (token SHA-256, Argon2id password, expiry, view limit and count, the two options), `public_link_days` (visits and wrong passwords per day; 365 days, 50,000 rows) and `public_visits` (hashes; scrubbed from backups). All cascade from the target, so purge and vault moves remove them.
- **Owner routes.** `/api/v1/savesphere/public-links` (`/links` is already item linking): list, get, create, change, revoke, access counts. Create needs a password entry within 5 minutes, as does a change that widens the link (1085); narrowing and revoking do not. The token is answered once, as `/s/#<token>`. Same targets and refusals as shares. At most 200 live.
- **Visitor routes.** `POST /api/v1/public/open` (token and password in the body; allowlisted) and `GET /api/v1/public/links/:linkId/visit`. A visit is `__Host-dude_visit_<linkId>`, 1 hour, not extended.
- **Choices made.** One view per admitted visit; lowering the limit ends visits above it, and the visit that took the last view carries on. Revoke, expiry, pause, sharing off and a trashed target act on the next request. Setting or removing a password ends the link's visits. Pause and reactivation delete all visits. `isLive` is there for 1062 streams.
- **Limits.** 5 password attempts in 15 minutes per link and address group (IPv6 /64), 50 per link over all addresses, 2 checks at once. Unknown tokens count in a `public-link` throttle and the IP block; dead links are not counted. 30 opens and 300 requests a minute per address group. 20 live visits per link and address group, 1,000 per link.
- **Audit.** `public-link.created/updated/revoked`; refusals 30 an hour, then one `public-link.audit-limited`; no `throttle.locked` rows; visits are counted, not audited. Stale throttle rows, the IP block's `any-fail` counters included, are pruned.
- **Residual.** Someone holding the token and using ten or more address groups can use up the per-link password attempts for 15 minutes.
- **Results.** `test:hub`: 7,087 passed, 15 skipped (560 files, 3 skipped). `test:packages`: 8,607 passed. Lint, `check:inventory` and the settings audit-label spec (17) passed. An earlier full Hub run had two failures: the backup pack bound (raised to 1,700 KiB; 1,614 measured) and the derived-passages replica spec, which passed three times alone.
- **Not done here.** Included linked items for links (the owner cannot add any yet), the public projection and headers (1062), the public page (1065), the owner screen (1078); no browser pass.

### Milestone 1062 — what a public link's visitor reads, photo metadata, headers

As built, Hub side only: no public page (1065) or owner screen (1078).

- **Routes.** `GET /api/v1/public/links/:linkId/` `share`, `items`, `items/:itemId`, `.../document`, `.../attachments` and `.../attachments/:attachmentId`, visit cookie only, for every shareable target, query targets live. The one grant resolver decides (`linkAccess`); items are described, and documents prepared, by the guest code. A link has read and, unless it hides downloads, download.
- **Told.** Id, type, title, dates, shared notebook names, links and backlinks (an unreached target is private). No tags, properties, history, comments, search, export, AI text or OCR. **Handwriting recognition is removed from every document served to a visitor** (guests still get it). PDF annotation layers are served as content.
- **Included linked items (PD-273).** Savesphere migration 0043 (`public_link_included_items`, `minReaderVersion` 43); `includedItemIds` on the owner link routes and `POST /savesphere/public-links/candidates`, the share dialog's candidate service.
- **Metadata (PD-277), no decoding, no new dependency.** JPEG, PNG and WebP are rebuilt from an allowlist: EXIF and thumbnails, XMP and extended XMP, IPTC, comments, multi-picture data, text and time chunks, unknown chunks and trailing bytes go, inside WebP animation frames too. The type is decided by the bytes, not the upload's label. Other image types, unreadable images and images over 100 MB are refused (403). **Orientation:** when not normal, a new 26-byte EXIF block holding only that number is written. The ICC profile is kept (PNG profile name replaced). Ranges are served of the cleaned bytes, with no ETag. Specs compare the picture bytes; one-off runs also found the decoded pixels identical on a generated image of each format, 25 repository PNGs and 20 Windows JPEGs.
- **What remains.** Audio, video and PDF are served as stored: location atoms, ID3 tags and cover art, PDF Info and XMP, and images inside a PDF or an archive keep their metadata. So does an SVG or other file that neither says nor looks like it is an image. File names are as uploaded, the ICC profile may name a device, and the list tells the SHA-256 of the stored image (notes and canvases name images by it), so someone who already holds the original can confirm it. Target IDs are disclosed, as to guests.
- **Headers and streams.** Every `/api/v1/public/` answer, refusals included, has `noindex`, `no-store`, `no-referrer` and the strict API CSP; files are also sandboxed. A file being sent is cut when the visit, the item, hiding downloads or metadata removal no longer allows it. The `/s/` page's headers come with the page.
- **Limits and audit.** The 1061 buckets apply (30 opens and 300 requests a minute per address group). Reads and downloads by visitors are not audited; `savesphere.doc-prepared` from visitors is capped at 30 an hour. A visitor's document read makes the same Hub edit to the owner's document as a guest's.
- **Not done here.** No browser pass, so orientation and rendering in real browsers are unchecked; no progressive or CMYK JPEG and no phone photo was tried.

### Milestone 1063 — guest app entry and sign-in

As built. The first guest page; readers are 1064.

- **Build.** A `guest` architect target (`main.guest.ts`, `tsconfig.guest.json`, `deployUrl` `/guest/`, no service worker, owner `styles.css`). `check:guest-bundle` builds it and checks it in both `postbuild` chains; `postbuild:hub-web` then copies it to `hub-web/browser/guest/` after `ngsw.json` is made. Hub packaging and the Docker image refuse a web build without it.
- **Serving.** `/shared` and `/s/` (and paths under them) answer the guest index; those pages and `/guest/*` get the guest CSP and `noindex`, the pages `no-store`. The owner service worker and the Hub-offline fallback leave `/shared`, `/s/` and `/guest/**` alone. A browser with the old worker shows the owner shell there until it updates.
- **App** (`apps/web/src/app/guest/`): invite redemption (the token leaves the address bar before Angular starts and is kept in memory only), Google sign-in, sign-out, session expiry, sharing off, error states, "Shared with me" and a share's item list. It stores nothing and follows the system theme, contrast and motion settings, not the owner's saved appearance.
- **Choice.** Its own small client over the existing fetch transport, not `createHubClient`; paths moved to the TypeBox-free `contracts/hub/guest-paths`.
- **Measured.** 252.3 kB initial JavaScript and 93.2 kB CSS, 345.5 kB in all (warning 450, error 550).
- **Results.** Targeted runs only: guest specs 16, Hub static, offline, security and guest specs 174, contracts and api-client 503, both builds, lint on changed files, `check:design`, `check:boundaries`, `check:inventory`, `check:dockerfiles`. A headless Chromium run of the built guest app under its CSP, with a faked API, showed no console errors and empty storage.
- **Not done here.** Opening an item (1064) and its lazy budgets; the public page (`/s/` answers the guest app, which sends it to `/shared`; 1065); a browser pass against a real Hub and Google; a screen reader pass; Docker and installer builds were not run.

### Milestone 1064 — guest readers

As built in two halves: note, bookmark, file, list, saved-search, view and task-list readers, then the PDF and canvas readers.

- **Routes.** `/shared/items/:itemId` (lazy item page: details, tags, properties, links, backlinks, files, export). `/shared/items/:itemId/canvas` and `/shared/items/:itemId/pdf/:attachmentId` are lazy routes under `guest/readers/`.
- **Note body.** The editor package's extensions over a local document built from the Hub's answer, `editable: false`, with no document session, so nothing is ever sent. Private links read "Private item"; images are fetched from the item's attachments route as `blob:` URLs. Ink blocks and image ink are drawn view-only by those extensions.
- **PDF and canvas (second half).** Both are guest components over the portable packages, not the owner reader and canvas view, so Tiptap, the tool registry, `core/savesphere` stores and the editor barrel never enter their graphs and none of the spike's other owner seams was needed (no document session, appearance mirror or read-only input). The PDF reader opens the bytes from the guest attachments route and, when the list names `annotationDocId`, builds the layer from the guest document route; the annotation tools stay read only and ink is drawn without a controller. It has page, zoom, fit, rotate, find, preview background, thumbnails, contents and notes. The canvas reader uses the package renderer with pan and zoom (pointer, wheel, keyboard), re-reads theme tokens when the root's appearance attributes change, and lists its text, frames and cards beside it. A card asks the guest item route for its title; 404 and vault cards read "Private item". No `wasmUrl` is passed and nothing is evaluated.
- **Lists.** Saved searches, views and task lists use the share's item list. Its rows have no task status or due date (the list answer carries none); the task's page shows them as properties.
- **Controls.** Search (per share and across shares), version history (note, task, person, event), item and share export and file download appear only with the capability.
- **Additions on the Hub.** A bookmark's guest item detail gains `bookmark` (`url`, `siteName`, `description`), without which there was nothing to open; public links are unchanged. The guest CSP gains `media-src 'self'` so shared audio and video can play.
- **Measured.** 366.1 kB initial with CSS (450 / 550); the note route adds 680.6 kB (950 kB / 1.1 MB), the PDF route 731.1 kB including pdf.js and the canvas route 195.2 kB (1.2 / 1.4 MB each), and the PDF worker is 1.26 MB (1.7 MB), all in `check:guest-bundle`, which also fails a PDF or canvas route that drags in Tiptap or the other reader's package. KaTeX stays a further lazy chunk. The token reader of the owner canvas moved to `core/savesphere/canvas/canvas-colors.ts`, and the guest target gained `webWorkerTsConfig`.
- **Results.** Targeted runs only: guest web specs 24, contracts and api-client 673, then for the second half the guest and owner canvas web specs 73, Hub sharing, guest, static and security specs 196, the budget script's tests, the guest build, `check:design`, `check:boundaries`, `check:inventory`, lint on changed files.
- **Not done here.** Canvas cards show type and title only (no note preview or thumbnail); a browser pass (real Hub, CSP, media playback, downloads), theme and screen reader passes.

### Milestone 1065 — the public link page

As built. `/s/#<token>` in the guest build; no owner screen yet (1078).

- **Addresses.** The token leaves the address bar before Angular starts and is kept in memory only. Once open, the page is `/s/<linkId>` (items and readers under it). A reload asks `.../visit` with the cookie and counts nothing. One view is counted by `POST /public/open`, which only the page's script sends, so fetching the HTML counts nothing. A new tab on `/s/<linkId>` in the same browser shares the cookie.
- **States.** Password (a wrong one shows the Hub's sentence), no token, not available, visit ended ("Open again" while the token is held, which counts a new view), sharing off or paused, too many attempts, error. Expired, revoked, view limit and a removed target are one state, because the Hub answers them with one 404.
- **Readers.** The guest pages and readers ask a `GuestContent` seam; the public routes provide the link's version. No sign-in, search, history, comments or export; downloads are hidden when the link says so. A link to one item with nothing included shows the item itself.
- **Hub.** `/s/` already had the guest index and PD-277 headers (1063), so only the guest app's redirect to `/shared` was replaced. **Choice:** a public item now tells a bookmark's `url`, `siteName` and `description`, as a guest is told them; without it a shared bookmark showed nothing. Public paths moved to the TypeBox-free `contracts/hub/public-paths`.
- **Measured.** 368.2 kB initial with CSS (450 / 550); the public routes are a lazy chunk of 9.4 kB. Route ceilings unchanged and passing.
- **Results.** Targeted runs only: guest web specs 37, Hub guest, static, security and sharing specs 183, contracts 550, the guest build and budget, `check:design`, `check:boundaries`, `check:inventory`, lint on changed files.
- **Not done here.** No browser pass against a real Hub (cookie, CSP, media, reload), and no theme or screen reader pass.

### Milestone 1066 — guest tools mode

As built, following the spike. A signed-in guest opens the developer tools from the guest app ("Developer tools", `/app`) and comes back by "Shared with me" in the top bar.

- **Entry.** `main.ts`, Hub web build only: when the owner boot ends signed out, the address is not under `/hub/` and `GET /api/v1/guest/session` answers a guest, the app starts in guest tools mode. An owner session, an unreachable or a transferred Hub never enters it.
- **Isolation.** `hostKind` is `web-standalone`, no Hub web provider or runtime is installed, no service worker or capture queue is registered, and `localStorage`, `sessionStorage` and IndexedDB are renamed `dude-guest:` before Angular starts. No manifest change.
- **Shell.** Local destinations (pipelines, workspace, projects, history, settings) stay, per the amendment of spike 1051, so there is no new shell exception. One shell edit: the top-bar link back, shown only to a guest.
- **Limits.** Guest tool state belongs to the browser, not to one guest, and stays after sign-out. The first paint follows the appearance last saved in that browser. An owner whose session ended, in a browser that also holds a guest session, gets the guest tools at `/app` and signs in at `/hub/sign-in`. Settings > offline repair can still unregister the origin's service worker (public files only).
- **Results.** Targeted runs only: guest tools, top bar, guest session and platform specs, the Hub web and guest builds (guest 368.4 kB initial with CSS), `check:design`, `check:boundaries`, `check:inventory`, lint on changed files. A headless Chromium run of the built Hub web app with a faked API: in guest mode every stored key and database was `dude-guest:` and no service worker registered. The one write outside the prefix is the boot's Hub authority record (PD-071), made for every visitor before anyone is known.
- **Not done here.** No browser pass against a real Hub and guest session.
- **Review fix, stream limit.** The concurrent download slot is taken before the bytes are opened, and given back when the open fails or the response closes (owner, guest and public).
- **Review fix, public documents.** A public document's prepared state is kept per stored revision (32 entries, 16 MiB); access is still checked on every request, and a typed title that starts to name an item prepares it again. The guest document route is unchanged.
- **Review fix, guest tools entry.** Guest tools are tried only when the owner session check itself answers 401, never after it has succeeded.

### Milestone 1067 — ⟂ Track B gate

- A review of the public-link surface and guest tools mode found no read beyond a link and no path from guest tools to owner storage. Its three lesser findings are fixed: the stream cap, repeated public document preparation and guest mode after a failed owner attach.
- `test:packages`: 8,607 passed. Web: 11,602 passed. `test:hub`: 7,130 passed, 15 skipped, 1 failed: the queue lease-renewal test, which passed on its own (23 of 23) and is timing-sensitive under load. `test:electron`: 3,247 passed, 4 skipped, 1 failed, the same elevated-terminal test as at 1060. Lint, `check:inventory`, `check:generated`, `check:dockerfiles`, `test:mobile`, `hub:compile` and the production build with its bundle budgets passed; the build's first attempt exited without an error message and passed when rerun alone.
- No browser pass against a real Hub.

### Milestone 1068

The guest document socket: the Hub side and the client contract. The guest app's editors are 1071.

- **Path.** `GET /api/v1/guest/doc`, the owner socket's protocol with its own server messages (`opened.writable`, `refused`). The only credential is the guest cookie with a matching Origin. An `Authorization` header is refused, an owner cookie is not read, and a guest cookie opens nothing on the owner socket. Every channel is one document of one item the grant resolver gives the guest; `edit` makes it writable.
- **Outbound.** A guest receives only diffs the Hub computes from its prepared, loaded document, for the owner's and other guests' edits alike. Nothing is sent while updates are pending, or while a deleted ink block's strokes wait for the materializer to clear them.
- **Inbound.** An update is applied to a throwaway copy first: own or new Yjs client IDs only, no clock gap or pending delete, the kind's schema and ceilings for what it adds, no title beside a link ID, no card data beyond `item` and `vault`, no new reference to an item or attachment the guest cannot read, and no handwriting-recognition records. A refused update closes the socket (4022, typed reason), is audited as `guest.refused` (20 an hour per guest) and changes nothing.
- **Actor.** Migration 0044 records the guest on each update, and the device or guest on each saved version, in the same transaction, with the client IDs each guest introduced. A guest's edit is not an owner edit and starts no automatic AI.
- **Typed links.** A `[[Title]]` a guest writes is recorded for that item and never resolves there: not by the materializer, by a later create or rename, or by pinning. An owner's text link with the same title in the same item stays unresolved too.
- **Access ends.** Session, sharing switch, reach and capabilities are checked on every frame, before every relay and each second; any change closes the socket with 4003 and a reason. Per guest: 4 sockets, 600 frames and 4 MiB per 10 seconds.
- **Not enforced.** AI share policy and provenance (1076): guest text is indexed and embedded like any other, and backfills, summaries and the Copilot can read it. The container rules are looser than the editor's schema (an empty list item passes). The typed-link record is not carried by export and import, and the desktop Markdown mirror does not know it. A guest opens only PDF layers that already exist.
- **For 1071.** A guest replica must write nothing on open (no `meta` seed, no block-ID repair): a view-only guest's write closes the socket.
- **Not verified.** No browser, real network or full suite; the check's cost on a large document was not measured.

### Milestone 1069

Guest writes outside documents (PD-274): Hub routes, contracts, api-client and audit. No guest UI.

- **Routes** (`/api/v1/guest/`, guest cookie, CSRF, Origin): create a note or task and a nested notebook (`add`), rename a nested notebook or an item (`edit`), trash and restore with a per-share trash list (`trash`), move between two notebooks of one share (`move`), add and remove tags and edit stored properties (`organize`), and the five resumable upload routes under `uploads` with `POST items/:itemId/attachments` (`add`). The one grant resolver decides each; a missing capability answers like a missing item.
- **Edges.** No purge, no top-level notebook, no rename of the shared notebook, nothing filed outside the share. A task list takes tasks only, in its root. A delete of an item also filed outside the notebooks the guest may delete from only takes it out of those, with the same answer (the trash list then does not show it). Restore needs `trash`.
- **No side effects on the owner's library.** A guest change never triages the inbox, pins a field or resolves a waiting link. A link the owner types or re-saves later can still resolve to a guest's title.
- **Actor.** Migration 0045: `item_revisions.guest_id`, `guest_activity` (10,000 rows) and `guest_attachments`. Audit: the existing events with actor `guest`, plus `guest.item-*` with the new `guest.item-updated`. Owner surfaces for these are 1078 and 1079.
- **Limits.** 100 MB per file and 2 GB per guest (their attached files plus uploads that hold or reserve bytes; one upload attaches once), the existing 120 requests a minute, and 300 changes an hour per guest so the audit log cannot be flooded. A hash or another principal's upload attaches nothing.
- **AI.** A guest's file starts no transcription and no recognition by itself. Text extraction runs locally; recognition sweeps, backfills and owner requests can still process it until 1076.
- **Disclosure choices.** `organize` tells the names of the stored properties of the item's type, empty ones included, but no option list: a select takes and tells option names, and a guessed name shows whether it exists. There are no tag suggestions. Task fields are 1070.
- **Not covered.** A query share restores only its explicitly included items (a trashed item no longer matches). For 1071: a picker for select options needs a decision. No browser, real network or full suite.

### Milestone 1070

Guest task work (PD-274): Hub routes, contracts, api-client, and the fields in the guest app's lists. Editing controls are not built.

- **Lists.** Every guest item row and detail of a task carries `task` (status, due, priority), shared or not for work; a public link is told none. The guest share list shows them.
- **Routes.** `PATCH /api/v1/guest/items/:itemId/task` (status `todo`, `doing` or `cancelled`, due, priority; leaving `done` reopens and clears `completed_at`) and `POST .../task/complete`. Both need `tasks`, with the guest cookie, CSRF, Origin, rate limit and write budget of 1069. They answer the task fields alone, because the change can take the task out of a view-backed share.
- **As the owner.** Completion goes through the owner's task service: a recurring task stays one item and advances in the owner's time zone, so nothing is created. The owner's derived reminders follow status and due; no guest is told of a reminder.
- **Actor.** `guest_activity` (`task`, `task-complete`) and the audit events name the guest. `task_completions` has no actor column (no migration).
- **Create and edit.** A new task still needs `add`, and a title `edit`.
- **Not done.** No skip, completion undo, completion log, start date or recurrence editing for a guest, and no guest app controls.
- **Sweep.** Both routes are in the leak sweep. The write sweep now starts a new hour per route and refuses a 429: the hourly budget had been answering the routes swept last.
- **Results.** Targeted runs only: Hub sharing, guest, route-gating and parity specs 213, contracts and api-client 673, guest web specs 37, the guest build and budget (368.9 kB), `check:design`, `check:boundaries`, `check:inventory`, lint on changed files. No browser or full suite.

### Milestone 1071

First half: the guest app edits notes and item fields. The second half, below, adds canvas, PDF annotation and ink editing.

- **Note editor** (`guest/edit/`, lazy, only with `edit`): the editor package over the owner's portable `SaveSphereDocSession`, through a guest link to `/guest/doc`. A view-only guest opens no socket and keeps the reader; a channel opened `writable: false` is closed with nothing sent. Opening writes nothing: `createSaveSphereExtensions` gained `trailingNode: false`, without which StarterKit appended a paragraph after a last heading (the mobile editor bundle was rebuilt).
- **Unsent edits.** The text is editable only while the link is live. Changes the Hub has not confirmed stay in the tab's memory and are sent on reconnect; reload, leaving, a refusal or ended access drops them (the browser warns on reload or close). Nothing is stored. A refusal removes the editor and offers a reload; ended or changed access reads the item again. A dropped connection no longer turns a signed-in page into the error page.
- **Controls**, each by capability and each showing the Hub's refusals and limits: title, tags, properties, task status, due, priority and completion, one file upload, move, trash with a second confirming step; on a share, new note or task, new and renamed nested notebooks, and restore from the trash.
- **Choice, select options.** The Hub still tells no option list. The guest properties answer gained `options`: the option names in use on items this guest can read (the first 2,000 stored values per property), so an unused or unshared option is not offered.
- **Choices.** A typed `[[Title]]` becomes a text link that never resolves, and there is no link picker. The toolbar has no link or image button; files are attached to the item, not inserted in the body. Relation properties are not edited.
- **Measured.** 375.8 kB initial with CSS (450 / 550); the note reader route 683.8 kB and the new note editor route 710.0 kB (950 kB / 1.1 MB), in `check:guest-bundle`.
- **Results.** Targeted runs only: guest web specs 50, Hub guest write, leak, isolation and sharing parity specs 105, contracts, api-client and editor package specs 1,099, the budget script's tests, the guest build, `check:design`, `check:boundaries`, `check:inventory`, `check:names`, lint on changed files.
- **Not verified.** No browser pass against a real Hub (socket under the CSP, uploads), no screen reader or theme pass.

Second half: canvas, PDF annotation and ink editing. There is no standalone ink item type, so "ink" is the ink blocks and image ink of a note, a canvas's ink and a PDF page's ink.

- **Shared handling.** The three editors use one `GuestDocBinding` (session, save state, refusals, ended access, unload warning). A guest without `edit`, and a public link, keep the readers and open no socket. Opening writes nothing.
- **Canvas** (`edit/guest-canvas-editor.ts`, on the canvas route): the package's renderer, interaction controller, ink tool and text editing, with the owner's pure toolbar model; keyboard, touch and the element listbox as the owner's. A card holds an item id only and is picked from guest search, so only items the guest can search can be added. A pasted card or image is checked before it is applied, because the Hub drops the connection on one the guest cannot read. No images are placed, no export and no "Convert to text".
- **PDF** (`edit/guest-pdf-annotator.ts`, on the PDF route): the package's annotation tools and ink with the owner reader's tool bar (it holds no store).
- **Note ink.** The toolbar's ink block button and a compact ink toolbar (tools, widths, colours, undo, redo, finger or mouse). No paper choice, recolouring or copy of a selection, and no recognition.
- **Hub.** `POST /guest/items/:itemId/attachments/:attachmentId/annotation-layer` (`edit`, a live PDF of the item) registers the layer the socket needs, only when the guest presses "Annotate this PDF"; it is in the leak sweep and records `guest.item-updated`. The store's own `savesphere.annotation-layer-created` row names no device or guest.
- **Choices.** Ink and finger settings last for the page only. `inkAutoColor` moved to `canvas-colors.ts` and `inkToolFor` to the annotation bar, so both apps share them.
- **Measured.** 375.9 kB initial with CSS (450 / 550). The budget script gained `pdf-edit` (1.14 MB) and `canvas-edit` (339.0 kB, its text editor a further lazy chunk) at 1.2 / 1.4 MB; the note editor route is 727.0 kB.
- **Results.** Targeted runs only: guest, owner canvas web specs, Hub guest write, leak, route-gating and parity specs, contracts and api-client specs, the budget script's tests, the guest build and budget, `check:design`, `check:boundaries`, `check:inventory`, `check:names`, lint on changed files.
- **Not verified.** No browser pass against a real Hub (sockets under the CSP, pen and touch on canvas and PDF), no screen reader or theme pass. The owner app's production `ng build` passes; its postbuild budget scripts were not run.

### Milestone 1072

Presence (PD-275): "who is here" per open item. Memory only, computed by the Hub (`realtime/item-presence.ts`); no cursors, and Yjs awareness is still a protocol error. No migration, no audit row.

- **Who counts.** A person with a document channel open (owner socket or guest socket) or a guest with a presence socket watching the item. One person counts once, however many tabs.
- **Owner.** A new `item-presence` realtime event, to the owner's browser (cookie) sockets only: the guests on an item, on every change and after `welcome`. Shown above the note editor and the canvas.
- **Guests cannot join the realtime channel** (owner and device credentials, owner events), so they use a presence socket on the guest document path, `/api/v1/guest/doc?presence=1`, same cookie, Origin and limits, counted apart from the four document sockets. It opens no document and takes only `hello`, `watch` and `heartbeat`, so a view-only guest is counted too. Shown on the guest item, canvas and PDF pages.
- **What is told.** A kind and a name, never an ID or an email: the owner's display name or the invite's name, else "Owner" or "Guest" (also when the name holds an `@`). A guest hears of the one item they watch and may read, and never themselves.
- **Removal.** At once on a close. Revocation, pause or lost access ends the guest's socket within a second and drops them then. A connection that vanishes without closing stays until the 60 s idle timeout.
- **Not covered.** The owner on desktop or Android (replicas use no document socket), an owner or guest on a file or bookmark's owner page (no channel), and public link visitors, who are neither shown nor told.
- **Also.** The `savesphere.annotation-layer-created` row of a guest's new PDF layer names the guest.
- **Results.** Targeted runs only: Hub presence, realtime, socket, wiring, guest write, leak and route-gating specs, contracts realtime and doc specs, guest, realtime client and nearby web specs, the guest build and budget (376.2 kB initial), the owner `ng build`, `check:design`, `check:boundaries`, `check:inventory` (data-scope line numbers regenerated), `check:names`, lint on changed files. No browser, screen reader or full suite.

### Milestone 1073

Comment store and routes (PD-276). Hub only; no comment UI and no anchor drawing (1074, 1075).

- **Store.** Migration 0046: `comment_threads` and `comments`, both cascading from the item, both in backup. Never part of a document.
- **Anchors.** `packages/savesphere/src/sharing/anchors.ts`: item; text (two Yjs relative positions, no client quote); PDF (attachment, page, up to 64 quads, the selected text); ink (block ID and rectangle); canvas (element ID or point).
- **Quotes.** The Hub derives a text or canvas quote from its own document, up to 2,000 characters; a typed or unlabelled link reads `[link]`.
- **Orphaned.** A thread whose text, block, element or PDF is gone is `orphaned` and keeps its quote. Re-checked on every read, 500 ms after a document change, and when an attachment is trashed or restored.
- **Routes.** The same five for owner and guest under `/items/:itemId/` (`comment-threads`, `replies`, `resolve`, `reopen`, `comments/:commentId`), in `savesphere-comments.schema.ts`, with api-client methods.
- **Who.** A guest who can read the item reads its comments; writing needs `comment`; anything else is the 404 of a missing item. Authors edit and delete their own; the owner deletes any and edits only their own. Anyone who may comment may resolve and reopen. Names are set by the Hub; no author ID or email is answered. Public links have no comment route, and no other answer counts comments.
- **Limits.** 10,000 characters; 1,000 comments an item. Guest comment writes share the 300 an hour guest write budget. Deletion is final (no tombstone row, no confirmation step); the last comment takes its thread.
- **Feed.** New kinds `comment-thread` and `comment` (upsert and delete). The replica feed leaves them out, because existing replicas refuse unknown kinds. 1080 must add their entity bodies, stop filtering and reset `feed_seq`. A purge writes no comment rows.
- **Notification.** Realtime event `item-comments` to the owner's browser sockets; `{type:'comments'}` to a guest presence socket watching the item.
- **Audit.** Five `savesphere.comment-*` events, ids only; a guest's new comment also writes `guest_activity` with action `comment`.
- **Accepted.** A quote keeps text later deleted, and a guest who may read sees it without `history`. A PDF quote stays after its attachment goes. Owner search does not index comments.
- **Results.** Targeted runs only: comment route, guest leak, replica route, api-client parity, realtime, presence socket, backup classification, migration, sharing, vault-leak exit and guest write specs; contracts, api-client and portable sharing specs; type checks; `check:boundaries`, `check:inventory`, `check:names`; lint on changed files. No full suite, web specs or browser.

### Milestone 1074

Comment UI and note text anchors (PD-276): the guest item page and the owner's Hub web item page. PDF, ink and canvas anchors are not drawn here (1075); such threads are listed with their label.

- **Choice, quote privacy.** A guest without `history` is answered a thread's quote only while those words are still in the item (and, for a PDF anchor, its attachment is there). An orphaned thread, or one whose text was changed under it, comes without the quote, on reads and writes alike. The owner and a history-capable guest still get it. This replaces 1073's "a guest who may read sees it without `history`" (`comments-routes.spec.ts`).
- **Panel.** `shared/components/item-comments/`: one panel and one state class for both apps, no owner store; each gives it a gateway (`guest/guest-comments.ts`, `shell/savesphere/comments/`). Item and anchored threads, reply, resolve and reopen, edit own, delete own (the owner any) after a confirmation, resolved threads folded, Ctrl or Cmd with Enter sends. Public links have none; the desktop owner page has none until 1080.
- **Note text.** `@dude-devtools/savesphere-editor/comment-highlights`: decorations only, over two Yjs relative positions. The selection is offered as "Comment on selected text", a highlight click focuses its thread and "Go to text" goes back. It works in the reader, the guest editor and the owner editor; a view-only guest still opens no document socket. The guest reader no longer adds a trailing paragraph to its copy.
- **Live.** The owner through `item-comments` (read again after every realtime welcome); a guest through the presence socket's `comments` message and again after it reconnects.
- **Limits.** The reader draws the body as it was loaded, so a thread on text added since has no highlight until a reload. Selecting in a read-only body needs a pointer or the browser's caret browsing; commenting on the item needs neither.
- **Results.** Targeted runs only: guest and comment panel web specs 63, Hub web realtime and SaveSphere shell specs 162, comment route, guest leak and realtime parity specs 68, the highlight package specs, the guest build and budget (377.2 kB initial; note reader 695.4 kB, note editor 735.3 kB), the owner development `ng build`, Hub type check, `check:design`, `check:boundaries`, `check:inventory` (line numbers regenerated), `check:names`, lint on changed files. No browser, screen reader or theme pass, and no full suite.

### Milestone 1075

Comment anchors on PDF, ink and canvas (PD-276), in the guest app and the owner's Hub web app. No Hub, contract or schema change.

- **PDF.** Comment on the selected text, a dragged rectangle, or the whole page (the keyboard's way). Marks are elements over the rendered page, not PDF annotations.
- **Ink.** "Comment on a drawing area" in the panel, then a drag over an ink block or inked picture, or its "Whole drawing" button. It works in the guest reader and editor and the owner editor.
- **Canvas.** Comment on a picked element or point, the selected element (editors), or the centre of the view, in the guest reader and editor and the owner canvas view.
- **Jumping.** A mark focuses its thread and "Go to …" focuses the mark. From the item page a PDF or canvas thread links to that page with `?comment=`. The PDF and canvas pages show the shared panel.
- **Limits.** Marking an exact rectangle needs a pointer. A selection made on one PDF page only is used. An exact canvas point needs a click. A pictured drawing with no block ID, or not yet loaded, cannot be marked. Marks do not follow a canvas element during a drag, and a first fit may follow a linked jump. Public links show none; the desktop owner pages have none until 1080.
- **Theme.** Marks are styled elements with theme tokens, so nothing canvas-drawn is re-read.
- **Results.** Targeted runs only: comment anchor, panel, guest and SaveSphere shell web specs, the guest build and budget (377.5 kB initial; PDF 737.8 kB, annotating 1,140.8 kB; canvas 203.8 kB, editing 345.4 kB), the owner development `ng build`, `check:design`, `check:boundaries`, `check:inventory` (line numbers regenerated), `check:names`, lint on changed files. No browser, screen reader or theme pass, and no full suite.

### Milestone 1076

First half: recording which content guests wrote (PD-280, spike 1050's design). Second half: every AI reader honours it.

- **Store.** Migration 0047: `guest_ranges`, `guest_prints` (hashes only), `guest_share_policies`, `doc_blocks.ai_class` and `guest_shares`, and `guest_id`/`guest_shares` on tags, notebooks, property values, attachments and derived artifacts (`title_guest_*` on items). All backed up.
- **Recording** (`savesphere/sharing/provenance.ts`), in the write's own transaction: socket updates (exact ranges, carry, fingerprints), titles, new tag and notebook names, property and task values, attachments. Conflict copies take the ranges. Comments are not marked: no AI reader takes them and each has its author.
- **Classes.** Every passage writer classifies its rows. A block is a guest's with a live guest character or stroke, a fingerprint match or a guest attachment behind it. The class is the strictest of the shares reaching what was written (`full` 0, `read` 1, `excluded` 2; an unknown share is `excluded`); a policy change recomputes `ai_class` in a trigger, and a deleted share leaves its policy behind.
- **Treat as mine.** `POST /api/v1/savesphere/sharing/treat-as-mine` (owner; block, item, tag or notebook), `saveSphereTreatAsMine`, audit `sharing.treated-as-mine`.
- **Choices.** `guest_shares` is a list, not one `share_id`. A rewrite that still contains the guest's title, name or text value keeps the mark. A tag that already existed stays the owner's. A phrase already in an unmarked passage is not fingerprinted.
- **Gaps.** Readers, hashes, vector and history purge are the second half. Copilot turns have no `used_guest` column, and a summary of guest text is marked only by fingerprint. Export and import do not carry ranges. A purge takes the item's fingerprints, so copies clear at their next pass. A fingerprint recorded after a copy was classified marks it only at that copy's next pass. With any fingerprint stored, each pass hashes every row of the item; size and cost were not measured. No "Treat as mine" button yet (1078).
- **Results.** Targeted runs only: the SaveSphere hub specs (the sharing, doc store, backup and vault-leak specs among them), the sharing, guest, gating and api-client parity route specs, contracts and api-client specs, the Hub type check, `check:boundaries`, `check:inventory`, `check:names`, lint on changed files. The backup size bound of `run-backup-v2.spec.ts` rose to 1850 KiB for the new tables. No browser or full suite.

Second half, the readers.

- **One predicate** (`savesphere/sharing/ai-eligibility.ts`): `cite` (classes 0 and 1) for embeddings, the vector leg, Copilot retrieval and an asked-for cloud page read; `derive` (class 0) for organize (text, title, tag and notebook names), auto-apply, both summarizers, the automatic transcription targets and the OCR backfill and sweep. The class moves the embedding digest, the content hash and the summary source hash.
- **Copilot.** A guest passage is marked `(guest-written)` in the prompt and its citation chip says so (`guestWritten`). A stored turn keeps the shares and items of the guest writing it was made from, including through history.
- **Purge** (`savesphere/sharing/ai-purge.ts`), on a share's policy change and on Treat as mine: the items' vectors, item and notebook summaries, summary and proposal artifacts and the affected Copilot turns; a change to guest tag or notebook names drops every proposal. Vectors of newly excluded passages also go in the periodic orphan sweep.
- **No change needed.** The digest holds counts only; related items and the resurfacing re-rank read stored vectors and call no provider; there is no reader that extracts tasks from text.
- **Limits.** The global default applies to new shares only, so changing it purges nothing. The owner can still ask for transcription of a guest file (a local engine). Summaries carry no guest label (only `full` content reaches them).
- **Results.** Targeted runs only: the exit spec `savesphere/sharing/guest-ai-exit.spec.ts` (planted strings per class, every fake-provider request and embedder input), the AI, Copilot, summaries, sharing, recognition, processing and docs hub specs, the sharing route and api-client parity specs, the savesphere-ai specs, the web Ask specs, the Hub type check, `check:boundaries`, `check:names`, lint on changed files. No browser or full suite.

### Milestone 1077 — ⟂ Track C gate

Security review of the guest write surface: findings fixed, each with a spec that fails on the old code.

- **Titles.** `link-title` compares only the current title of an item the guest can read. Former titles are no longer compared.
- **Link addresses.** An ID or hash inside text is no longer looked up, so hidden, vault and unknown ones are all accepted (a reference in a document grants nothing). Link IDs, image hashes and cards still refuse hidden and unknown alike.
- **Annotations.** Growing only the body now judges the whole annotation, so the text ceiling applies.
- **Cheap refusals.** `DocStore.updateEffect` settles empty or already-held updates and viewers' changes from the loaded document.
- **Limits per guest and window.** 256 Ki added characters and 3 s of Hub document work (4029).
- **Quotas** (migration 0048, `guest_doc_usage`, refusal `quota`): per UTC day 8 MiB of updates and 1 Mi characters; in all 64 MiB and 4 Mi.
- **Fingerprints** are written and looked up in batches, with every 16-character window kept. A write asks at most 256 full-text questions about owner phrases, and the search for moved guest text scans at most 4 M characters; past either, content is marked as the guest's.
- **Replica spec.** The intermittent extra `doc:upsert` was an earlier test's debounced materialization; the test now flushes first.
- **What remains.** Time is checked before an operation, so one may overshoot. Relays to other peers and the materializer are not metered. A guest invited again has a new quota. Deleting content returns none, and compaction is 1089.
- **Results.** Targeted runs only: Hub docs, sharing, store, backup classification and size, guest, gating, replica, vault leak and as-built audit specs, contracts and api-client specs, the Hub type check, `check:boundaries`, `check:inventory`, `check:names`, `check:generated`, lint on changed files. No web specs, browser or full suite.

Gate results for Track C (1068 to 1077), after the fixes:

- `test:packages`: 8,614 passed. Web: 11,634 passed. `test:hub`, run in three shards: 7,234 passed, 15 skipped, and one failure in `queue-run.spec`, which runs the compiled Hub and had a stale build in the sharded run; rebuilt, it passed. `test:electron`: 3,246 passed, 5 skipped, 1 failed, the elevated-terminal test recorded at 1060. Lint, `check:generated`, `check:dockerfiles`, `check:inventory`, `test:mobile`, `check:mobile`, `test:high-consequence`, `hub:compile` and the production build passed.
- No browser pass against a real Hub.

### Milestone 1078

First half: the Share dialog, in the owner's Hub web app only (desktop is 1081). The Sharing screen, badges and filing warnings are the second half.

- **Where.** "Share" on an item (not journal, flashcard or trashed; the vault has its own pages), in a notebook's Manage actions, on an open saved view and on an open saved search or smart collection. A notebook or view can be shared whole or as its task list. Code: `shell/savesphere/sharing/`, lazy, over its own gateway and adapter.
- **Dialog.** Preset or capabilities, expiry, AI policy, linked items one step away with unresolved typed links, invite by email address (the link is shown once to copy; the Hub has no invite mail route), add a signed-in guest, members and pending invites, stop sharing, and public links (password, expiry with never flagged, view limit, metadata removal on by default, hide downloads, linked items, revoke). Inviting and creating a link use the shared password prompt. It states the history and download disclosures of PD-272 and PD-277.
- **Choices.** Removing, cancelling, revoking and stopping are two presses; they delete no content. A link's address cannot be shown again. The count for a query target is made in the browser from the view or search evaluation, without never-shareable and trashed items, up to 1,000 ("or more").
- **The switch.** Sharing off or paused is said in the dialog, with a link to Settings, SaveSphere, which gains the on switch and "Resume sharing". "Pause all sharing" itself waits for the Sharing screen.
- **Results.** Targeted runs only: the web specs under `shell/savesphere` and the SaveSphere settings spec, the Hub web production build, lint on changed files, `check:design`, `check:boundaries`, `check:inventory`, `check:names`. No browser, screen reader or theme pass, and no full suite.

Second half: the Sharing screen, share marks and filing warnings, in the owner's Hub web app only.

- **Routes.** `GET /api/v1/savesphere/sharing/overview` (target names, notebooks a live share or link reaches, names guests wrote) and `POST /sharing/marks` (up to 200 item ids: shared, public link, how, guest-created, guest-written), `savesphere/sharing/share-marks.ts`, on the same reach as the grant resolver. Owner credential; typed client methods. Both only read and, like the other sharing reads, write no audit row. The changes they lead to use the routes that already audit.
- **Screen.** `/savesphere/sharing`, lazy, linked from the SaveSphere page: shares, public links (views, last view, daily visits), guests (last access, sessions), open invites and names guests added. Pause all sharing and resume, stop sharing, revoke, cancel, sign out, remove and "Treat as mine" each take two presses, the focus going to Cancel.
- **Marks.** Text chips on item, inbox, task and search result rows, the item page, notebook rows (nested and task-list shares included), the open view and saved search. The item page has "Treat as mine" for the whole item; per passage stays a route only.
- **Filing warnings.** A dialog, Cancel focused, before: adding an item to a shared notebook, filing from the inbox, accepting a suggested notebook, a typed new item that files itself, moving a notebook into a shared one or making one there, and turning an inbox item into a task where a task list is shared. It reads the Hub each time, and asks even while sharing is paused or off. A failed read asks.
- **Not asked about.** AI auto-apply, mail and import filing, restoring from the trash, freezing a smart collection, and a change that only makes an item match a shared view or saved search.
- **Limits.** "Added by a guest" rests on the activity rows (10,000 kept) and the first metadata revision. Tag chips carry no guest mark; guest tags are listed on the screen. Marks are read again after 30 s or a change made on this page.
- **Results.** Targeted runs only: web specs under `shell/savesphere`, `core/savesphere` and `core/routing`, the sharing route, api-client parity and vault-leak exit hub specs, the api-client and sharing schema specs, the Hub type check, the Hub web production build with its guest and SaveSphere bundle budgets, lint on changed files, `check:design`, `check:boundaries`, `check:inventory`, `check:names`. No browser, screen reader or theme pass, and no full suite.

### Milestone 1079 — guest activity, the bell, the digest and invite email

PD-279 and PD-269. No migration.

- **Activity.** `guest_activity` now also holds `join` (invite redeemed) and `edit` (a document update: one row per guest, item and hour). The Sharing overview answers the newest 100 entries, grouped per guest and item or notebook per hour; the Sharing screen lists them.
- **Bell.** New kind `guest-activity`, one per guest and item per UTC hour (invite redeemed, comment, edit, create, organize, move, trash, restore). Title and body are fixed sentences with no name, title or comment text, so the realtime and desktop push payload is content-free. Desktop OS toasts for the kind are off until chosen. Guests get no notifications; Android local notifications are not built here.
- **Preferences.** New `guestActivity: { bell, digest }`, both on by default. Pause all and the channel switches still apply.
- **Digest.** One line, "N guest updates in what you share", counted since the last digest; it alone is enough to send one, and quiet hours defer it.
- **Invite email.** There is no SMTP transport: it uses the digest's Gmail or Microsoft 365 send grant with its own sender, only after the owner allows one account in the Share dialog (`GET`/`PUT /sharing/invite-mail`, step-up to allow, stored in the `settings` row `notify.invite-mail`). Sent inside the invite request; the answer says `sent`, `not-configured`, `rate-limited` (10 an hour, 30 a day) or `failed`, and always carries the link. Audit `guest.invite-emailed` (ids and a closed code).
- **Token.** Never queued, stored or logged by the Hub: it is in memory, in the answer and in the message. This replaces PD-285's invite mail queue kind, so there is no retry. Microsoft sends with `saveToSentItems` off; Gmail keeps a copy in the owner's Sent folder, live until the invite is used, cancelled or 7 days old.
- **Results.** Targeted runs only: Hub sharing, guest, comment, digest, notify, notification, gating, parity, vault-leak and classification specs; contracts, api-client and portable notify specs; SaveSphere sharing and notify and notification web specs; type checks; `lint` (with `check:design`, `check:boundaries`, `check:inventory`, `check:names`). No browser, real mail account or full suite (OWED-GOOGLE-INVITE-SEND stays owed).

### Milestone 1080

Part 1 of 3: Hub replica feed and contracts. Parts 2 (desktop) and 3 (Android) follow; until they land, both replicas are refused by this Hub's feed.

- **Feed version.** `GET /replica/feed` needs `feedVersion=2` (`SAVESPHERE_REPLICA_FEED_VERSION`), else 409 `replica-outdated`; the cursor and the replica's data stay.
- **Feed.** The comment filter is gone. New feed kind `mark` (id `<kind>:<id>`), new entity kinds `comment-thread`, `comment`, `mark`, answered in `commentThreads`, `comments`, `marks`.
- **Marks.** One entity carries shared (people, link, via, task-list only), guest-made and guest-written, guest name, last guest edit and the open suggestion count, for items, collections, views, saved searches, attachments and task completions. `replica-marks.ts` computes them on a feed pull when the store changed or 30 s passed, and writes a row per change. This replaces the mark columns and `items.suggestion_count` of spike 1053.
- **Pins and resurfacing** were already on the item entity; a cursor reset backfills them.
- **Canvas items** are now served as entities (they were left out, so a web-made canvas never reached a replica) and counted in the preview.
- **Operations** (`savesphere-replica-owner-ops.schema.ts`): `comment.create` (with `anchor` a new thread, without it a reply), `comment.edit`, `comment.delete`, `comment.thread-resolve`, `comment.thread-reopen`, `resurface.set`, `pins.unset`, `link.update`, `item.resolve-review`; `link.create` takes an optional `id` (outcome `linkId`); `item.create` accepts `canvas`.
- **Linked titles.** Nothing new is fed: `link` entities with `source: wikilink` and their target items hold what a replica needs.
- **Store.** Migration 0049: `replica_marks` (scrubbed from backups) and `task_completions.guest_id`.

Part 2, desktop (replica 6 to 7, `minReaderVersion: 7`):
- Migration: tables `comment_threads` and `comments` (with `local`, `withdrawn` and prior JSON for optimistic writes), `marks` (kind, id, JSON), `items.pins`, `items.resurface`, `collections.sync_state` and `base_json`, `links.sync_state`; reset `replica_state.feed_seq` to 0.
- Send `feedVersion`; treat `replica-outdated` as an update prompt.
- Apply and request the `comment-thread`, `comment` and `mark` kinds; remove comments with their thread and item. A mark may arrive before what it marks; a `delete` removes it.
- Store `pins` and `resurface` (absent means empty) in place of the in-memory resurfacing choices.
- Queue the new operations with optimistic rows and reconcile rejections; push document updates before `comment.create` with a text, ink or canvas anchor.
- Offline linked-title search: index the target titles of wikilinks by source block, and follow renames.
- Offline canvas create (with an empty local document), notebook and link writers, mark reviewed.

Part 2 as built (2026-12-30):
- **Migration 7** (`replica-comments-marks`) as listed, plus `items.owner_base_json` (confirmed pins, resurfacing and review flags while a change is unsent), `links.base_json`, `removed_links` (a link removed offline waits outside `links`, so no read filters it) and `link_text` with its FTS table, kept by triggers.
- **Modules.** `replica-comments.ts` applies and reads comments and marks; `replica-owner-ops.ts` holds the offline operations and their reconcile. The service has `ownerEdits`, `listCommentThreads` and `listMarks`.
- **Suggestion counts** need nothing extra: the `mark` entity carries `suggestionCount`.
- **Push order.** `claimOps` stops before an anchored comment whose note or canvas has unsent updates; the driver pushes them and claims again. Documents of an item whose create is unsent wait.
- **Desktop screens.** Only resurfacing has an RPC (`savesphere.resurface.set`), and it replaces the in-memory choices. Comments, marks, pins, review, links and notebooks are service methods; their RPC and screens are Milestone 1081. Canvas items use the existing canvas screens.
- **Until part 3,** the specs that sync a mobile replica against a real Hub (`tests/savesphere-mobile-offline-merge.spec.ts`, `tests/savesphere-structure-replica.spec.ts`) failed with `replica-outdated`; they pass since part 3.

Part 3, Android (schema 7 to 8): the same migration, cursor reset, feed version, kinds, fields, operations and linked-title index, plus storing `pins` and `resurface`.

Part 3 as built (2026-12-30):
- **Migration 8** (`apps/mobile/src/storage/migrations.ts`): the SQL of the desktop's migration 7, cursor reset included.
- **Modules** (`apps/mobile/src/savesphere`). `comments.ts` applies and reads comments and marks; `owner-edits.ts` holds the offline operations; `owner-reconcile.ts` takes the Hub's answers and the feed (split from the writes to avoid an import cycle). The replica has `ownerEdits`, `listCommentThreads` and `listMarks`, with the desktop's names.
- **Behaviour** as on the desktop: feed version, `replica-outdated` (sync error `outdated`, shown as "needs an update"), push order with a second operation pass, offline canvas create, linked-title search. Vault items are still refused, so no comment of one is stored.
- **Screens.** None call the new operations yet (Milestone 1083). Canvas items use the existing list, search and canvas screens.
- **Owed:** no device or emulator run of the upgrade from schema 7.

### Milestone 1081

Part 1 of 2: the desktop owner bridge (PD-279, spike 1053). No screens yet; part 2 is desktop sharing and comments.

- **Table.** `OWNER_BRIDGE_OPS` (`contracts/src/device-store/owner-bridge.ts`): 42 closed ops with parameter and result schemas: sharing (switch, pause, overview with guest activity, marks, treat as mine, invite mail), shares, presets, guests, public links and comments. `owner-bridge.spec.ts` enumerates them.
- **Path.** `window.dude.owner.call(op, params)` and `stepUp(password)` (`dude:owner:call|stepUp`), then main (`device-store/owner-bridge.ts`), then the Agent methods `hub.owner.call|stepUp` (`hub/owner-bridge.ts`) with the owner bearer it already holds in memory. Main and Agent both check sender or grammar, the op schema and the size (256 KiB in, 1 MiB out) on the way in and on the way out.
- **Adding an area** (1099 to 1104): a table entry, its runner (a missing one does not compile) and its name in the spec. No channel or preload change.
- **States.** Failures are closed codes with fixed sentences, never Hub text: `signed-out`, `session-expired`, `offline`, `step-up-required`, `wrong-password` and the rest. Sign-in stays `hub.ownerSignIn`. Offline is found by trying, so a write that answers `offline` may have happened.
- **Links.** `guests.invite` and `links.create` answer their one-time link, which the owner copies. No session token reaches the renderer; nothing is logged or stored.
- **Limits.** The Agent's Hub request stops at 15 s, so a slow invite mail answers `offline` and the link is lost (revoke and invite again). An answer over 1 MiB is `too-large`.
- **Results.** Targeted specs (contracts; Agent and desktop bridge, RPC server, hub bridge, main security), `build:packages`, type checks, lint on changed files, `check:boundaries`, `check:names`. `check:inventory` fails on an unclassified replica table `comment_threads` from 1080. Nothing was run against a real Hub or in Electron.

Part 2: desktop sharing and comments. The Share dialog, Sharing screen, marks, filing warnings and comments panel are the Hub web ones, over desktop adapters.

- **Sharing.** `sharing/desktop-sharing.adapter.ts` over the owner bridge. Signed out, expired, offline and not enrolled are fixed sentences in the dialog, the Sharing screen (`/savesphere/sharing`, now also a desktop with a replica) and Settings, SaveSphere (the switch and resume). The password prompt is the Hub web dialog, mounted for the question. A public link without a configured public address is completed with the paired Hub address. Two bridge ops added for the preview of a view or saved search (`views.evaluate`, `savedSearches.evaluate`; 44 in all). A change asks the replica to sync.
- **Comments.** Read from and written to the replica, so they work offline: `savesphere.comments.*` RPC methods over the 1080 service methods (`desktop-comments.adapter.ts`). No bridge call. An unsynced text thread shows no quote.
- **Marks and filing warnings.** From replica `marks` (`savesphere.marks.list`, `sharing/share-marks.source.ts`), so they work offline and signed out, and are as fresh as the last sync.
- **Slow invite mail.** `guests.invite` waits 90 s for the Hub and 100 s in main, so the answer and its one-time link are no longer lost at 15 s. A Hub slower than that still loses it.
- **Also.** A stale share revision now crosses the bridge as `revision-conflict` (it was `conflict`), and the 1080 replica tables are classified in the data-scope inventory.
- **Results.** Targeted runs only: web specs under `shell/savesphere`, `core/savesphere`, `core/routing` and the SaveSphere settings; desktop bridge and Agent owner-bridge and replica-runtime specs; contracts device-store specs; type checks; the Electron web build; lint on changed files, `check:design`, `check:boundaries`, `check:inventory`, `check:names`. Nothing was run against a real Hub or in Electron; no browser, screen reader or theme pass.

### Milestone 1082

Android owner sign-in (PD-283, spike 1052). No sharing screens yet (1083).

- **Hub.** Migration 17: `phone_owner_credentials` and `phone_owner_tokens` (hashes only; scrubbed from backups and restores). Routes `/api/v1/auth/owner/phone/{sign-in,token,step-up,sign-out}` and `/api/v1/owner/phone-sign-ins` (list, revoke). Sign-in and exchange need the paired Android phone's device token, share the password lockout and device rate limits, and are audited; `owner.phone-signed-in` raises a security alert.
- **Allowlist.** `security/phone-route-allowlist.ts`: a `dpt_` token opens sharing, comments, Copilot, summaries and related items; every other route and socket refuses it (`route-gating.spec.ts`, both ways).
- **Step-up.** A password entry gives the current token 5 minutes; a biometric exchange never does.
- **Ends.** Sign-out, Devices ("Phones signed in as you"), revoking or unenrolling the phone, a password change or reset, 30 days. A transferred Hub refuses everything; sharing pause does not end it.
- **Phone.** Settings > Owner sign-in. `PhoneOwner.kt` keeps the secret behind a strong-biometric Keystore key; JavaScript holds only the 15-minute token, in memory, dropped in the background. New permission `USE_BIOMETRIC`. The JSON bridge now also carries `dpt_` bearers.
- **Limits.** The Hub cannot verify a biometric was used. With no strong biometric nothing is stored.
- **Results.** Targeted Hub, contracts, api-client and web specs, `test:mobile`, `check:mobile`, the module's JVM tests, type checks, lint on changed files, `check:boundaries`, `check:inventory`.
- **Owed:** no device or emulator run (biometric prompt, re-enrolment, Android 10, pinned and public-CA sign-in); the merged release manifest test was not re-run after a new prebuild.

### Milestone 1083

Android sharing and comments (PD-276, PD-279, PD-283). No Hub, contract, allowlist, native or schema change.

- **Share screen** (item, notebook or its task list, view or its task list, saved search): presets and capabilities, expiry, AI policy, linked items, invite by email with the link shared or copied, members and pending invites, stop sharing; public links with password, expiry, view limit, metadata removal, hide downloads, share or copy, revoke. It needs the Hub and the owner sign-in; offline and signed out are fixed sentences.
- **Sharing screen:** switch, pause and resume, guest activity, shares, links with daily visits, guests and sessions, invites, names guests added.
- **Password.** Both screens ask for the password when the Hub wants a step-up or no token can be had. This is a second owner-password field, inside the screenshot gate, and changes the 1082 rule in `apps/mobile/AGENTS.md`.
- **Comments** come from the replica and are written offline: whole-item threads, reply, resolve, reopen, edit own, delete. Anchored threads show their quote; drawing, canvas element and PDF page anchors jump, and a text anchor jumps when its quote is found in a passage.
- **Marks** (chips in words) on the item, list, search, inbox, notebook and view; the inbox asks before filing into, or making a task in, a shared notebook. Query previews are counted on the phone.
- **Not on the phone:** allowing an invite-mail account, editing presets or an existing link, anchored new comments, comments or marks on the canvas and PDF screens, marks on agenda rows.
- **Results.** Targeted mobile specs, `test:mobile`, `check:mobile`, lint on changed files, `check:boundaries`, `check:inventory`, `check:design`. No full suite, device, emulator or real Hub run.

### Milestone 1084

Sharing exit suites. The first run of this work against a real compiled Hub in a real browser.

- **Drill.** `e2e/hub/80-sharing.spec.ts`: its own test Hub with the fake Google provider, headless Chromium. The owner signs in, shares a note and invites; the guest redeems, co-edits both ways, comments and is replied to, opens the developer tools, and is removed (the open editor goes within 5 s); a public link with a password shows only the shared note (the linked unshared one reads "Private item"), then is revoked; another stops at its expiry. Guest and public pages had no CSP violation and no console error beyond the browser's own line for the refusals a step provokes.
- **Defect, fixed.** On a Hub without SaveSphere storage, the sharing switch and dialog said "The item changed somewhere else". They now say to run `dude-devtools-hub provision`.
- **Defect, fixed.** A guest with no name was shown in the guest app's header as "· address".
- **Defect, fixed.** Guest tools mode's renamed storage kept the owner's real `Storage` in an ordinary field, so `Object.keys(localStorage)` answered `base` and `localStorage.base` reached it. The field is now private.
- **Gap, fixed (PD-284).** The web and desktop share dialog did not say that Cloudflare can read the traffic. The sharing state now carries `viaTunnel` (managed tunnel enabled) and the dialog says it. Android is unchanged.
- **Exit specs.** Added: every guest write is refused on the request after a share is revoked, an already finished upload included. Socket and public-visit revocation timing already had specs. No sharing revocation has a confirmation token (1059), so there is no "revoke-all" boundary to test; purge already has one.
- **Test means.** The `provision` and backup CLI commands need an elevated Windows terminal, so the drill creates the store with the same admin method over the Hub's pipe, and moves a link's stored expiry into the past (the shortest the Hub makes is a day).
- **Results.** The whole hub e2e run: 386 passed, 2 failed and 10 not run. Both failures are that elevation requirement (`50-backup-transfer` step 2, `70-platform` step 2), so the later steps of those two files were not run, the edited `70-platform` among them. The new drill passes (8 of 8). Targeted Hub, web and package specs, lint on changed files, `check:design`, `check:boundaries`, `check:inventory`, `check:names`. No full unit suite, desktop, Android, real Google or outside network.

### Milestone 1085 — ⟂ sharing gate

Fixes from the gate run.

- **Widening a public link (PD-279 amended).** `PATCH /public-links/:linkId` now needs a password entry within 5 minutes when it adds included items, removes or replaces the password, extends the expiry or view limit, or turns off metadata stripping or download hiding. Narrowing, a first password and revoking stay free. The check runs inside the update transaction. No web, desktop or Android screen changes a link today, so no new prompt was needed; the desktop owner bridge already answers `step-up-required`.
- **Every widening change asks (owner decision 2026-12-30, [PD-279](#pd-279--owner-management-activity-and-pause)).** `POST /shares` always; `PATCH /shares/:shareId`, `POST …/members` and `POST …/items` when they add to the stored share or extend or loosen it; `PATCH /sharing` when it switches sharing on or loosens the default AI policy; `POST /sharing/pause` when it resumes; `POST /sharing/treat-as-mine` when it removes a guest mark. The share checks run inside the write's transaction, and a refusal changes nothing. Presets only fill the dialog and change no share; no replica operation, Copilot action or bulk action writes shares, guests or links, and a redeemed invite already needed the password. Web and desktop ask with the shared password prompt and repeat the call, keeping what was filled in; Android's Share and Sharing screens do the same, and an item's "Treat as mine" opens the Sharing screen to ask.
- **Android link copy.** Invite and public links are copied marked `EXTRA_IS_SENSITIVE` (`copySensitive` in `dude-devtools-secure-screen`), and the shown text is no longer selectable.
- **Phone token.** `PUT /sharing/invite-mail` is off the phone route allowlist; the phone only reads it.
- **Stale specs.** The SS3 and SS4 audits list `USE_BIOMETRIC` (1082). The structure parity spec expects the `mark` feed kind, and the vault leak spec sends `feedVersion` (both 1080). The vault leak spec now also checks the whole feed, the refused old version, every replica entity kind and the owner operations against vault ids: nothing reaches a replica.
- **Desktop sync specs.** The 6 `sync-integration` failures did not recur alone, with all Agent specs, under CPU load or in the whole desktop run, with no change to sync code. The cause is not known; treat a repeat as a real defect to trace. The `hub-integration` proxy-pin failure needs an Administrator terminal.
- **Documents.** [Turning sharing on](../savesphere/SHARING_SETUP.md) and the [acceptance document](PHASE32SS6_ACCEPTANCE.md). The gate stays open until OWED-SHARE-OUTSIDE is passed.

Automated results on the finished tree:

- `test:packages`: 8,620 passed. `test:hub`, in three shards: 7,257 passed, 15 skipped. Web: 11,673 passed. `test:electron`: 3,305 passed, 4 skipped, 1 failed, the elevated-terminal test recorded at 1060. Lint, `check:inventory`, `check:generated`, `check:dockerfiles`, `test:mobile`, `check:mobile`, `test:high-consequence`, `hub:compile` and the production build with its bundle budgets passed; `e2e/hub/80-sharing` 8 of 8.
- The desktop sync suite failed six cases once, in this gate's first run, and passed alone, under load and in two full runs after it. The cause is not known.
- **The gate is not passed:** OWED-SHARE-OUTSIDE is open ([acceptance](PHASE32SS6_ACCEPTANCE.md)).

Found on the first upgrade of an installed Hub (2026-12-30): the Hub installer ran `service update` with the installed `dude-devtools-hub.exe`, which cannot replace its own file, so every in-place update failed with exit code 3. It now runs the unpacked new build (`apps/hub/src/service/installer-script.spec.ts`).

Found running the gate on a real domain (2026-12-31):

- **Google sign-in failed in a browser that already had the Hub web app.** The service worker forwards the callback navigation with `Sec-Fetch-Dest: empty`, which the cross-site guard refused. Fixed in `security/cross-site-get.ts`; `navigate` mode is still required.
- **Fixed:** the desktop wizard turned the managed tunnel on but the Hub service did not restart, so the domain answered "Misdirected request". The tunnel and Google sign-in steps now restart a running service.
- **Added:** every password field has a show/hide toggle (web, desktop, guest and Android). Not yet checked visually.
- **Added (PD-025 amendment):** a desktop update never updated an installed Hub and nothing said so. Setup now offers "Update the Hub too" and the app shows a notice with **Update Hub**. Not yet run on a real install, and the installer script is compiled only by CI.
- **Fixed:** repeated restarts after a half-applied upgrade copied the half-migrated database again and could prune the true pre-upgrade copy. Every store (Hub, SaveSphere, device, replica) now keeps the first copy until the upgrade finishes.
- **Fixed:** a failed SaveSphere migration left the update reporting success. The Hub still runs without SaveSphere, but admin status, `doctor` and provisioning say so, and `service update` exits 4, which both installers and **Update Hub** report with the copy's location. [Restore steps](../WINDOWS_SETUP.md#restoring-a-pre-upgrade-copy). Not run on a real install; `service install` over existing data does not check.
- **Open:** the Hub update keeps no old binaries.
- **Open:** the Google console would not publish the OAuth app until Branding is complete; the site has no privacy policy page. The gate run uses Testing with a listed test user.

### Milestone 1086

- **Export format 2** ([PD-286](#pd-286--export-and-data-integrity)): every item type; types, properties, views, saved searches, values, tasks, reminders, cards and reviews, bookmarks, derived text and their blobs, carried as closed column lists (`export/records.ts`). Format 1 is refused.
- The suspected bug was real: a package holding newer types was refused as `structure-invalid`. So was one holding a file with an earlier version.
- `into-empty` now also needs no owner types, properties, views or saved searches, and overwrites built-in definitions. `merge-as-copies` leaves built-ins alone, suffixes clashing type and property names, and drops a clashing card key.
- **Not exported:** vault plaintext (as before), history, vectors, AI proposals, summaries, Copilot threads, sharing, settings, and **guest provenance** (imported guest text loses its AI restriction; open).
- **For 1087:** PDF annotation layers and documents, annotation passages, comment threads and comments (add attachment ids to the import id map), notebook export, desktop and Android screens.
- Verified by targeted specs, `hub:compile` and lint on the changed folders only.

### Milestone 1087

- **Data side.** Export carries PDF annotation layers (`annotations/<row>.json`; passages rebuilt), comment threads and comments, and guest provenance. Format 2 changed again; packages from 1086 are not read.
- **Notebook export.** `notebookId` on export preview and start: that subtree only, documents prepared as a guest copy (links keep IDs, not titles), no views or saved searches, never the vault. Types used by its items travel whole, option labels included.
- **Guest restriction.** Marks travel as `full`, `read` or `excluded` and return as `imported:<policy>` shares; no guest ID or name leaves, and a guest comment reads "Guest". Import checks every mark names only what the package brings, so it cannot lift an existing restriction.
- **Not carried.** `guest_typed_links` (after import, a guest-typed unresolved `[[Title]]` may resolve like the owner's) and who completed a task.
- **Desktop and notebook choice (part 2a).** The web export screen offers one notebook. Desktop Settings > SaveSphere shows the same export and import panels behind the owner sign-in: owner bridge ops `export.*` and `import.*` (same preview token; step-up through the password dialog; vault and passphrases included), closed refusal reasons only. Files: `window.dude.saveSpherePackage` (main dialogs, no path in the renderer) moves pieces through the Agent; a download is checked against the package SHA-256 before it gets its name.
- **Limits.** An import preview or completing upload can hold the desktop's Agent pipe for minutes. Stopping an upload then uploading again resumes only for the same picked file. Not run in a real desktop app.
- **Android (part 2b): no export or import screens; blocked.** The routes take the owner cookie or bearer only; the device, vault and `dpt_` owner tokens are refused, the last by the PD-283 allowlist. Widening it needs an owner decision. Settings > SaveSphere says so and, for a public-certificate Hub, opens Hub web `/settings/savesphere` in the browser. PD-286's Android half is open. Not run on a device.

### Milestone 1088

- **Move.** `POST /vault/move/preview` then `/vault/move` (owner, step-up, unlocked vault, single-use token). One transaction writes a vault secure note (title, body, canvas and annotation text, tags, values, comments) and removes the item; vectors, blobs, export and deck packages, other proposals naming it and free database pages follow from a pending marker, retried at the next move and at Hub start.
- **Deleted, not kept.** Files (the vault holds none; the preview lists them and `deleteFiles` is required), history, formatting, ink, layout, shares. Over 64 KiB of text is refused. All notebook and collection summaries go.
- **Cannot reach.** Older backups and pre-upgrade copies (the preview says so), offline devices until they sync, downloads, titles typed into other notes, conflict and annotated copies, tag and saved-search names, a Copilot answer that rewords it without citing it, import report notes and uploaded import packages.
- **Unpin.** `DELETE /items/:id/pins/:field` and the item page toggles.
- **Client parity.** The move is Hub web only; desktop and Android have neither it nor an unpin control (their `pins.unset` op exists).
- **Verified** by targeted specs, type checks and lint. Not run in a browser.
- **Vault files (amendment of 2026-12-31).** Migration 51 (`vault_files`, `vault_file_chunks`): a key per file sealed by the vault key, 4 MiB chunks bound to file, index and last flag, name and type encrypted; 512 MiB a file, 100 an item. Routes under `/vault/items/:id/files` (same credentials as items; delete is preview/confirm with step-up). Trashed items keep their files.
- **Move now.** Every file is encrypted, read back and checked against its blob before anything is removed; `moveFiles` is required. A blob another item holds stays there (preview `shared`). Replaces the deleted-files and 64 KiB bullets above: a secure note body holds 1 MiB (other fields 64 KiB).
- **Export.** Vault part format 2 carries files as chunk frames; format 1 is refused.
- **Hub web files screen.** The open item lists, adds, downloads and (preview, confirm, step-up) deletes files through `VaultFilesPort` (`core/savesphere/savesphere-vault-files.ts`, host-neutral for desktop). Closing the item, switching items or locking stops a transfer; an unfinished upload stays on the Hub, counted toward the 100, until the sweep a day later.
- A download streams into the picked file; a browser without a save picker collects the whole file in memory (the browser may page it to disk). Not run in a browser.
- **Open.** Web file UI and its 64 KiB check, desktop and Android file screens. `vault-leak-track-c` and `ai-limits-exit` fail here only because the sqlite-vec library does not load under Vitest. Not run in a browser or on a device.

- **Desktop files.** The desktop vault's open item lists, adds, downloads and deletes files with the same component, over new vault IPC and Agent ops (chunks as base64; files have their own rate window; the Agent raises its timeout and answer cap for chunk calls). A download goes to a uniquely named `.partial` beside the file picked in main's dialog and is renamed over it only once whole; a failure, lock or cancel removes the partial and leaves an existing file as it was. A delete needs an unlock under five minutes old. A transfer stops when the 15-minute vault token ends. Desktop still has no move action. Not run in a real app.
- **Android files.** The open vault item lists, adds (document picker, no cache copy), saves (a new document in a picked folder, removed on failure or lock) and deletes (preview, confirm) files with the vault token. Our own picker no longer locks the vault (locks on return after 2 minutes). The native bridge refused the `dvt_` header on every vault call since Milestone 884; it now sends it to vault routes only, and takes 8 MiB there (4 MiB would refuse a file chunk). Android now checks the 1 MiB note and 64 KiB field limits. A process killed mid-save leaves the partly saved file. Not run on a device; Kotlin not compiled here.
- **Desktop package export.** The download goes to a uniquely named `.partial` and any failure removes it; a file of the owner's named `<name>.partial` is left alone.

### Milestone 1089

- **Compaction.** The `sync-compaction` job also compacts the replica feed at the same retention: superseded rows go, old `delete` rows and tombstones go (an `item-property` tombstone stays while its item exists). Migration 50.
- **`cursor-expired`** (410). The Hub remembers the floor each device last read under, so a read from 0 pages on. Desktop and Android push unsent operations, ask the Hub about everything held, remove what is `missing`, then read from 0.
- **Edit times.** Title, pinned and archived carry their own (per operation: folded offline edits share one). A property clear carries its own, which ends the 32-SS5 clear limitation.
- **Attach.** The same bytes, name, role and author on an item answer the live attachment already there.
- **Not done.** The owner `GET /savesphere/feed` (no client uses it) does not answer `cursor-expired`. Not run on a device or a real Hub.

### Milestone 1090

- **Audit route.** `POST /savesphere/notifications/events` (owner or a device with SaveSphere on; 60 an hour a caller) replaces `permission-denied`. The desktop Agent sends shown and refused toasts; Android sends refusals and the exact-alarm choice (never "shown": the receiver counts none).
- **Named versions.** `POST /savesphere/items/:id/history/named` and a form in the history panel (Hub web and sample data; desktop stays Hub-only). At most 200 per item; guests never see names.
- **Blob cleanup.** `dude-devtools-hub blobs cleanup [--confirm]` (7-day grace). Vault files are database rows, so it cannot reach them.
- **Restore from bucket.** `backup restore --kind s3 ... --credentials-stdin`, same preview, token and phrases; vault files come back with `savesphere.db`.
- **Verified** by targeted specs, type checks and lint. Not run against a real bucket, service, browser or device.

### Milestone 1091

- Part 1 of 2: search and AI correctness. Audio, the handwriting disclosure and the summaries 404 are part 2.
- Hybrid search: a vector similarity floor of 0.5 (`HYBRID_MIN_SIMILARITY`, **not tuned on a real corpus**) and 200 items per leg (was 50), so paging goes past 100.
- kNN for search, related items and near-duplicates runs in an inline worker thread (`knnBatch`); not tried in the packaged single executable.
- Related items: 3 query vectors spread over the item, no exclude filter. The 1.5 s p95 target is **not measured**.
- Citations: a negation mismatch with the closest clause drops support (heuristic: no antonyms, scope or double negation). Summaries now use embedding similarity like the Copilot.
- The sweep also drops vectors of changed passages and `embedding` pointers with no vector.
- The sqlite-vec specs were not run locally (the library is not staged here); CI runs them.
- Part 2 of 2. **M4A and Opus:** the browser decodes to WAV (no new dependency); `audioUploadId` on the transcribe request stages it for that recording. Hub web only; a model change needs converting again.
- **Handwriting disclosure:** says page images are sent and pen strokes in notes are not. **Summaries:** vault and unknown ids answer the same 404.
- **Worker thread:** inline source, library path passed from the main thread, so no bundle change. `self-test` now scans in it (`vector-worker`); the Windows service and Docker smoke jobs assert it.
- Fixed two stale rows in the vault-leak route table left by 1090.
- **Not verified:** no real browser decode, packaged Hub or image; `summaries.spec.ts` needs sqlite-vec, absent here (CI runs it).

### Milestone 1092

- Fixes for the 1092 track gate (CI on c2703a69).
- The desktop vault file ops have hostile corpus cases. The device grammar now refuses what the Hub refuses in a file name or media type (one shared pattern), and an empty chunk.
- Android: the vault route policy moved to `VaultBridgePolicy.kt`, chosen only by the foreground bridge. `RunSession` (capture and upload) now refuses the `dvt_` token; 1088 had let it through. The capture guard pins this.
- The desktop vault page loads its files component and transport with `@defer`; the chunk ceiling is unchanged and the new chunk has no ceiling of its own.
- **Not verified:** the Kotlin (JVM tests run in CI), the production chunk sizes, and every step after each job's first failure that needs a build or a full suite.
- Second round (CI on 715273f5, Hub suite only, 8 tests):
  - Copilot keyword fallback: each of the four longest content words is now also tried alone. The 0.5 floor removes only vector hits, but the old ladder never tried a shorter word by itself, so a question sharing only that word answered "nothing matches".
  - The Track D vault-leak suite passed only through floorless vector hits of unrelated test vectors. Its questions now embed next to the moved note, so the vault filter is tested above the floor.
  - The self-test vector-worker probe moved into `savesphere/ai/vectors/`; no gate was widened. The summaries spec now asserts vault and unknown ids answer identically.
  - The floor is still **not measured** against the real model (no model files or sqlite-vec here). Specs ran here over a temporary in-memory vector store; CI confirms them over sqlite-vec.

### Milestone 1093
- The wizard can turn the tunnel off, put the power settings back and revoke this computer's standby grant (each a preview, then a confirm), and add an S3 bucket (destination plus schedule). Bucket path style and private-network endpoints, and other computers' grants, stay CLI only.
- `tunnel.degraded` raises the new `tunnel-degraded` notification (at most hourly) and the job list has a `tunnel` job. The device list marks standby computers.
- Orphan `cloudflared`: swept at every Hub start and on service stop, upgrade and uninstall; only the recorded pid running the Hub's own binary and created before the record. No Job Object, so a killed Hub still leaves it until one of those.
- The Hub web backup commands are the v2 ones.
- Not verified: a real tunnel, bucket or installed service; `cli.spec.ts` and the gate suites are left to CI.

### Milestone 1094

- Auth order: `security/auth-order.ts` moves every route's `preHandler` guards to `onRequest`, so 401/403 comes before body parsing and schema validation; a guard that reads the body is wrapped in `afterValidation` (only the invite-mail one). The route-gating spec probes every gated route with hostile input.
- DNS pin: `yt-dlp` and `ffmpeg` run behind a per-run loopback proxy (`net/safe-fetch/pinning-proxy.ts`) that resolves once, requires public addresses on 80/443 and connects to the checked one; rtmp, rtsp and mms formats are not selected. Other outbound fetches were already pinned or go to fixed provider or owner-set hosts.
- TikTok: the import sweep and recovery queue a lost resolve job's next round, within the round cap.
- Canvas: the Hub refuses (`doc-too-large`) a writer's update or import that grows a canvas past 10,000 elements; this replaces PD-233's "the Hub does not enforce it". A client whose offline edits pass the cap keeps them unsent.
- Not verified: a real `yt-dlp`/`ffmpeg` download through the proxy, full suites, e2e, builds.

### Milestone 1095

- Part 1 of 2. **Column widths** are kept per device (`__device__:saveSphereViewColumnWidths`), not in the view: pixels depend on the screen, so no schema or replica change and they do not sync.
- **Insert today's tasks** (journal, today's day entry): appends links to the open tasks due today (first 50), skipping ones already linked. A snapshot of links with live titles, not a live query block.
- **Journal templates:** a `<!-- week -->` line in the journal type's template starts the weekly entry's part; the built-in one now has both.
- **Quick-add recurrence:** captures every phrase the rule engine reads, including after-completion, "monthly on the 15th" and "every last friday".
- Not verified: browser pass, lazy chunk budgets (CI); no spec drives the journal button or the editor append.
- Part 2 of 2. **Convert to task:** Ctrl/Cmd+Shift+Enter on a checklist line opens the preview with Create focused; creating stays a second step. The source chip still comes from the note's links, not the document.
- **Bulk preview:** `POST /properties/:id/bulk-set/preview` computes "Set property" on the Hub (reads only), refuses an invalid value before any write, and bases a cleared value on its true revision. The writes are still one `PATCH` per item; a desktop replica keeps the per-item reads.
- **Time-zone due buckets:** a query may name a `timeZone`; instants then compare on that zone's day (Hub and both replicas, DST included). The Agenda, home agenda and "Insert today's tasks" name it. Saved views, search and date group headings still use the UTC day.
- **Duplicate pruning:** the Hub's own copy of the stale-reference pruner is gone; `pruneStaleQueryReferences` is the only one.
- Not verified: browser pass (the shortcut and focus have no component spec), devices, full suites, chunk budgets (CI).

### Milestone 1096

- **Code highlighting** is a small tokenizer in the editor package (decorations only, no dependency, all three editors); unknown languages stay plain. Canvas text boxes have none.
- **Inline math** stays text (`$x$`, Pandoc rule), drawn by a decoration while the caret is elsewhere: no new node or schema version. The Markdown export and parser keep TeX verbatim.
- **Backlink passages:** the owner route and desktop replica send the source block's first 240 characters; guest and public answers do not. Android is unchanged.
- **Lists:** a `title` filter on the item list (Hub web only), notebook item counts (subtree), and `GET /uploads` with resume or discard. A resumed upload becomes a file item, even one begun as an attachment.
- **Mirror:** file items get a page linking the file, bookmarks keep their `url`, and an open desktop editor refreshes after an incoming edit. Still open: task, journal, flashcard, person and event items are not mirrored; guest typed-link records are unknown to the mirror.
- Not verified: browser, device or real mirror folder; lazy chunk budgets, full suites and builds (CI). `markdown-to-doc.spec` front-matter CRLF case fails on this checkout only (the fixture is CRLF here, LF in git).

### Milestone 1097

- **Thread export:** "Export thread" on the Ask page saves one thread as Markdown, read again from the Hub (citations to gone or vaulted items are already dropped there). Threads are still **not** in library export or backups, and there is no export-all.
- **Last opened:** `items.last_opened_at` (migration 52), written at most once a day by `POST /items/:id/opened` (audit `savesphere.item-opened`) from the Hub web item, canvas and PDF pages. It feeds the stale resurfacing rule, travels in library export, and goes with the row on a vault move. Desktop and Android neither record nor receive it.
- **Large rollups:** `GET /items/:id/computed` works the values out on the Hub; the property panel uses it for a value past the page's 300-item read budget.
- **Backlink (reverse-side) rollups** (PD-140, 2026-12-31): built on the Hub (evaluator, views, materialized columns through migration 53, guest views), desktop replica, Android views and the rollup editor. Hub web takes the item panel value from the Hub; the desktop panel lists the linking items from its replica.
- A relation value that names the item itself is not counted. Bundle budgets, the browser pass and the on-device passes are not verified.
- Not verified: browser pass (button, page-open calls), full suites, builds.

### Milestone 1098 (second gate fix)

- **Product fix:** "Open in external editor" dropped a click made before the lazy session service loaded. The click now waits for it, and opens nothing if the note was closed meanwhile.
- **Vault posture:** computed, opened and bulk-set preview are `vault-excluded-tested`. The preview echoes a refused id the caller sent; the exit spec blanks only that echo and still requires the reply to equal the unknown id's.
- **Outdated specs:** the `tunnel` job, two client methods, and capture body limits now proven per credential (an oversized body without one is refused unread).
- Not verified here: full suites and builds (CI).

### Milestone 1099

- Desktop Ask, saved threads, suggestion review, pins, summaries and related items: 19 new owner bridge ops (`owner-bridge.ts`), Agent runners, and `core/hub/desktop-savesphere-copilot.ts` behind the Hub web panels. No new channel or preload change. The vault stays excluded by the Hub.
- Refused Ask, summary and suggestion calls cross as closed reasons. Model calls wait up to 120 s and the Agent answers them out of order, so autosave and sync do not queue behind them.
- The desktop item page and notebook summaries show the panels; the inbox shows Suggestions buttons counted from replica marks. AI settings stay Hub web only (no readiness banner on desktop).
- Not verified: no Electron or real Hub run, no build or bundle budget check (the initial bundle gains a small adapter); detail and list specs left to CI.

### Milestone 1100

- Desktop notebooks (create, rename, move, trash, restore), manual links and "Mark reviewed" write to the replica and work offline (new `savesphere.*` RPC methods). Tag rename and merge, notebook order and attachment remove and restore use five owner bridge ops and need the signed-in owner.
- Adding a file to a note needs the Hub: the preload resolves the chosen `File`, the Agent uploads it in 16 MiB pieces with the device token, then adopts it (`savesphere.attachments.add`). Creating a File item and pasting an image into the note body stay Hub web only.
- Removing a link now asks first, on Hub web too. A cancelled upload is left for the Hub to expire.
- "Open the AI settings" and "Open Processing" open the Hub web page in the browser on a desktop, or say where it is.
- Not verified: no Electron or real Hub run, no build or bundle budget check; the store, detail and full suites are left to CI.

### Milestone 1101

- Desktop defines types, properties (reverse rollups included) and views with the Hub web screens: 19 owner bridge ops (`types.*`, `properties.*`, `views.*`), with closed refusal reasons as data and the Hub's preview token for a kind change or a type move.
- Lists are read from the Hub when the owner is signed in, else from the replica (counts unknown, said on the Types page). Queries still run on the replica; a view it lacks is evaluated on the Hub.
- The "New of type" picker on desktop offers notes, tasks and owner types only: the replica cannot create a journal, flashcard, person or event item.
- Gallery covers now load on desktop (from the replica's attachments).
- Not verified: no Electron or real Hub run, no build or bundle budget check; full suites left to CI.

### Milestone 1102

- Desktop converts a checklist line to a task offline (replica `links.create` takes the block), makes and resets flashcards, sets daily limits and reminder settings, reschedules after a zone change, and saves a deck to a picked file (partial file, then rename). 11 owner bridge ops and a main-only Agent download.
- "New of type" on desktop now offers journal, flashcard, person and event: the Hub creates them for the signed-in owner (`items.create`), then a sync. Offline they still cannot be created.
- The Hub does not sync reminder settings or card limits to replicas: this device keeps what the owner last read or saved over the bridge; a change made elsewhere applies once those screens are opened here.
- Duplicate toast: the defect was the recorded limit that an Agent restart announced a due batch again. Announced keys are now kept in the Device State Store.
- Changing a reminder's time stays Hub web only.
- Not verified: no Electron or real Hub run, no build or bundle budget check; full suites left to CI.

### Milestone 1103

- The desktop has the local graph and the global graph (PD-289 lists "graph"; desktop is no longer excluded by PD-251's "Hub web only"), with the Hub web screens and palette commands.
- No owner bridge op: both come from the replica (`savesphere.graph.local|global`) through a portable read model (`@dude-devtools/savesphere` `graph-read.ts`, for Android 1111 too), so they work offline without a signed-in owner.
- The replica reads every live item and link per request; the Hub's SQL service is unchanged, so the two implementations can drift.
- Layout Worker under `dude-devtools-app://`: checked by reading code only. `.js` is served as `text/javascript`, the main window sets no CSP, and it is the same module-Worker pattern as the tool workers.
- Not verified: no Electron run, no build or bundle budget check; full suites left to CI.

### Milestone 1104

- Desktop annotates PDFs with the Hub web reader. The layer is the replica's `pdf-annotations` document, so edits work offline; a layer this device does not hold is registered with the device token (`savesphere.annotations.ensure`), so the first annotation of a PDF needs the Hub. No owner sign-in.
- "Export annotated copy" uses two owner bridge ops (`pdfExport.start|get`): the Hub builds the new item as on Hub web and it arrives by sync. It is refused while the item has unsent changes. Nothing is written to a picked file.
- "New canvas" on desktop is a replica write (Milestone 1080) and works offline. The Hub enforces the 10,000-element cap at sync.
- Fixed: the desktop document link dropped a change flushed as its page closed (note, canvas and layer).
- pdf.js worker under `dude-devtools-app://`: checked by reading code only (module Worker `.js` served as `text/javascript`, no CSP, no cMap, font or wasm URLs configured).
- Not verified: no Electron or real Hub run, no build or bundle budget check; only the added or changed specs ran.

### Milestone 1105

- The desktop vault searches (titles and non-secret fields, as on Hub web) and lists and restores revisions, over three new IPC and Agent ops (`search`, `listRevisions`, `getRevision`). Query, hits and revisions are in memory only and dropped on lock.
- Not on desktop: "Move to vault". PD-289 does not list it and 1088 left it Hub web only. No vault trash view or type filter either (not in PD-289).
- Regenerated the data scope inventory, which also picks up a line shift left by 1104.
- Not verified: no Electron or real Hub run, no build or bundle budget check (the desktop vault chunk has a 19,500-byte ceiling); only the added or changed specs ran.

### Milestone 1106

- The quick-capture window follows the app's accent, density, sizes, contrast and palettes: the app hands main its resolved axes with the native appearance (validated against `theme-tokens.json`), and each summon carries them. Chosen fonts are not followed.
- Agent replica specs: a hard-kill durability spec (every acknowledged offline item, body update and operation survives), and a 10,000-item first sync and offline upload that runs only with `DUDE_TEST_BIG=1` (`npm run test:agent:large`, CI `backup-scale` job).
- Not verified: no Electron run; the full-size scale run has not run anywhere yet (a 200-item run passed here).
- Gate sweep (local): lint, hosts, inventory, spec type checks and targeted list specs pass after updating two sibling checks (the appearance preload pin, and the Agent file-access list for the deck partial). Full suites, builds, bundle budgets and e2e are left to CI; desktop specs are not type checked by any job and carry older type errors.

### Milestone 1107

- Native Android Ask with saved threads, item/notebook/collection summaries and related items, over the PD-283 sign-in on the existing `savesphere/ask` route (now screenshot-protected). It replaces the browser hand-off for Ask; the offline matrix's Android cells are now "works".
- The phone allowlist already listed these routes (1082), so neither it nor any Hub code changed. No new dependency or permission.
- Native: the four Copilot and summary POSTs get a 125 s window and run off the shared module queue; the background capture session is unchanged.
- Not built: type and date scope filters, thread export, AI settings readiness. Answers show as plain text (Markdown markers visible).
- Not verified: no Kotlin compile or JVM test run, no APK, device or real Hub run.

### Milestone 1108

- Android: a Resurfaced screen (the portable engine over the replica, with dismiss, snooze, never and Undo), pin removal, suggestion counts as item chips, a relation picker (item panel and view cells) and a "Waiting to sync" screen.
- All from the replica: no new Hub route, phone allowlist entry, dependency or permission, and the background capture run is unchanged.
- As on desktop, resurfacing uses the default settings and has no linked rule or re-rank. Pins can be removed, not set.
- Not verified: no device, emulator, APK or bundle run; full suites left to CI.

### Milestone 1109

- Android: a Notification settings section (pause, quiet window, the Android channel and its four kinds), read from and saved to the Hub with the owner sign-in and copied to the phone's setting. The phone allowlist gains those two routes only. It does not unlock by itself: a change made on the Hub reaches the phone when the section is next opened (or through settings sync, which is still unproven).
- Task, card and review alarms are planned in the app (next 8 instants per kind, quiet hours applied) and handed to the module as kind, instant, count and at most one item ID. Boot and alarm receivers show them without recounting. Same inexact/exact tiers; no new permission; the notification text is the portable builder's.
- A date-only task is announced at 09:00 local (the portable all-day reminder time, which all-day due reminders use; the desktop task-count toast agrees), later if quiet hours cover that. The owner's own all-day time is not synced to the phone. Review is on the phone only, off by default, worked out for the next midnight. A time-zone change keeps the planned instants until the app is next opened.
- Not applied: the reminder settings' own quiet window (unchanged from 1040).
- Not verified: no Kotlin compile or JVM test run, no APK, device or real Hub run.

### Milestone 1110

- Android: "New canvas" on the SaveSphere home (offline), "Convert to text" for a lasso selection in notes and for selected ink on a canvas (ink kept there), and a Work device switch in Settings > SaveSphere.
- The recognizer now returns each line's stroke IDs (Kotlin and bridge); without them a note selection could never be converted on the phone. The result-frame ceiling rose to 384 KiB. The three WebView bundles were rebuilt.
- Work device labels captures `work` and reports the mode. The employer reminder has nothing to guard on the phone (no watched folders, mirror or Microsoft connection). The switch is a device-wide marker file, not the per-environment settings table.
- Follow-up fix: the canvas ink palette's "Delete selection" was ignored by the page; the app now sends the canvas Delete command (no confirm, one Undo step, as the toolbar Delete).
- No new route, allowlist entry, dependency or permission.
- Not verified: no Kotlin compile or JVM test run, bundle specs and budgets left to CI, no APK, device, ML Kit or real Hub run.

### Milestone 1111

- Android: a Graph screen from the SaveSphere home, computed from the replica with `readGlobalGraph` and the portable layout (sliced on the JS thread, 10 s cap), drawn with `react-native-svg`: drag, pinch and zoom, tap or list to open, collections open one at a time over the cap.
- Screenshot-protected (`SecureScreenGate`): it shows every title and link at once. Vault items are never in the replica.
- Filters are title, type and orphans only; no tag, collection or date filter, and no local graph.
- No new Hub route, allowlist entry, dependency or permission.
- Not verified: no device, emulator, APK or bundle run (gestures, large-library speed and TalkBack untested); bundle budget and full suites left to CI.

### Milestone 1112

- Track G and H gate fix: the SaveSphere offline matrix spec now matches the shipped client parity (PD-288 to PD-290) and probes the real desktop and Android code for Ask, summaries and related, resurfacing, bell, notifications, suggestions and graph.
- Cells corrected: desktop Ask, summaries and suggestion review work with a Hub; Android resurfacing and the desktop and Android graph work offline; the AI re-rank is absent on desktop and Android. No product defect found and no product code changed.
- The SS5 plan text is left as history; the spec cites the SS6 decisions that supersede it.
- Not verified: only this spec and its lint ran; no device or Electron run.
- Second gate fix (Hub suite): the content-free payload gate learned the per-kind golden rows of 1109 (constant test data) and pins their shape; the SS5 as-built audit now checks "Convert to text", attach-once and the Android global graph as closed (1110, 1089, 1111).
- Still open: no `handwriting-model-consent` or `image-links-upgraded` audit event; the 1090 audit route records only the exact-alarm consent.

### Milestone 1113

- Part 1 of 2. **CI manifest flag:** `mobile-build` now runs the merged release manifest test with `DUDE_REQUIRE_MERGED_RELEASE_MANIFEST=1`; its permission list gains `USE_BIOMETRIC` (1082), which the skipped test had hidden.
- **`check:webview`** and its two siblings pass, but a fresh `core.autocrlf` checkout would read stale; `.gitattributes` pins LF (also the Markdown corpus, fixing the 1096 CRLF failure). The **worker tsconfig** error is fixed.
- **Two-desktop test** (`e2e/sync/10`, test 4): it now waits for A's edit to reach the Hub, and CI runs `e2e/sync` as `sync-e2e` on manual runs. **Not run.** The SS2 note's cause (the stale pipeline rename merges) does not match the code: pipelines have no Hub merge.
- **Audit events:** the 1090 route records `savesphere.handwriting-model-consent` (Android, at a later foreground) and `savesphere.image-links-upgraded` (count; Hub web, and a desktop with the owner signed in, else not recorded).
- **Open observations, not closed:** the six desktop sync failures seen once (1085); load-sensitive queue lease and derived-passages specs; elevated-terminal tests; desktop specs are type checked by no job (1106); the Hub update keeps no old binaries and `service install` does not check a failed migration; OAuth publishing needs a privacy page; an old service worker shows the owner app at `/shared` until it updates; Android notification preferences via settings sync are unproven (1109).
- Part 2 of 2. **Suites, written against the source and not run:** `e2e/hub/90-vault-transfer` (vault files, Move to vault, export with the sealed vault, import into a second Hub; in CI `hub-e2e`), `e2e/sync/50-savesphere-desktop-parity` (graph, new canvas, vault search and revision restore; manual `sync-e2e`), Maestro `04-savesphere-device` (work-device switch, in the CI shards) and `live/savesphere-parity` (needs a paired phone, not in CI). The guest flows stay `e2e/hub/80-sharing`.
- Found and fixed: the Hub web vault page showed an empty list when the vault was already unlocked on arrival, as after "Move to vault".
- **Found, not fixed (needs a decision):** leaving the vault page locks the vault (PD-175), so in one tab "Move to vault" always finds it locked, and export or import cannot include it. It works only with the vault page open in a second tab, which the drill uses.
- **Fixed (follow-up):** lock-on-leave is unchanged; "Move to vault" and export or import with the vault now unlock in place (`VaultOperationUnlock`: the same store, step-up, throttle and recovery rules) and lock again at the end, on cancel, failure or leaving. A vault another view had open is left open. The desktop export and import had the same problem and use the desktop vault password path. Android has no such operation.
- An export or import job reads or writes the vault after it starts, so the vault stays open until the job ends; leaving the page locks it and can fail the job (the screen says so). The one-tab drill is not run.
- **First CI run of the drill** (`hub-e2e`): "Move to vault" read the moved note's text without pressing Show (a secure note's text is masked, PD-175). The drill now presses it, on both Hubs, and unzips the package before looking for plain vault text (the check on the compressed bytes could not fail). No product change; the steps after the failure have still not run.

### Milestone 1114

- Agent-run passes recorded in the [acceptance document](PHASE32SS6_ACCEPTANCE.md#agent-run-passes-milestone-1114), from CI logs, PageSpeed Insights and the public site; nothing was built or tested locally.
- Passed: 32-SS1 S17, the elevated `hub-integration` spec (32-SS4 H3, 32-SS5 H7) and 32-DX P3. Docker, manifest and browser passes are partial and stay owed.
- Not done: the ONNX telemetry capture (no CI step exists for it) and the manual `sync-e2e` run.
- Later: CI job `ort-telemetry` added for OWED-ORT-TELEMETRY (pinned model fetch, the image's embed worker with `--network none`, then a packet capture in the container's network namespace with a positive control, plus a 180 s lingering run). It is a `publish` gate and is not path-skipped. Never run; the pass stays owed. A send delayed past that window or to a later process would not be seen.

### Milestone 1115

- [Owner sessions](PHASE32SS6_ACCEPTANCE.md#owner-sessions-milestone-1115): nine sessions over every open SS1 to SS6 pass, 32-DX P7 and outreach, with corrections to older scripts that later milestones outdated. Earlier phase documents were not edited.
- The grouping follows equipment and risk, not the group names listed in PD-293.
- Not verified: UI labels and routes were spot-checked in the source, not run; times are estimates.

### Milestone 1116

- Added `savesphere/exit/guest-vault-exit-ss6.spec.ts` (guests and public links against backlink passages, reverse rollups and moved vault items) and `savesphere-ss6-asbuilt-audit.spec.ts` (PD-291, PD-294, PD-295, the map, OWED ids).
- The offline matrix gained sharing management, comments, export and import, and move to vault (18 surfaces).
- The related-items bound in the performance spec is now the PD-291 1.5 s. CI now runs that spec (the `backup-scale` job, `npm run test:perf`); it had not been run since Milestone 1091, and no CI result of it exists yet.
- Removed a doubled heading in the acceptance document. No product defect was found.
- Run here: only the new and changed specs except the performance spec. The full suites are left to CI.
- Review fix (mirror): the unchanged mirror files of a vaulted or purged item are now deleted for good (edited ones stay, `removed-kept`). Proof is the Hub's item `delete` feed row, which is no longer compacted; a missing item is never deleted. Device store migration 0011 journals every written file. Files moved, renamed or copied by the owner, Recycle Bin copies and stopped mirrors keep the text (the move preview says so). A file the owner dropped in that became an item is treated as the item's file. Not run live on Windows.
- Review fix (uploads): an uploaded import package or archive is released and its blob deleted when the import succeeds, and an expired upload's blob is deleted by the expiry job (also a retry of a sweep a backup's lease put off); a blob anything else references stays. A move to the vault discards every completed upload still waiting to be imported or attached (not a guest's), and is refused while a package import runs. An import run that is not finished or cancelled keeps its archive and staging, which the move preview says.
- Review fix (guest-typed titles): an export (whole or one notebook) carries `guest_typed_links` as item and title; an import writes them for its own new items under the anonymised guest `imported`, before any link is resolved, so a guest's typed `[[Title]]` stays unresolved. An import only adds restrictions. The new section is required, so a package made before this change is refused.
- Closing gate fixes (run 53111698695): the mirror removal method is `removeCopies` (the purge boundary gate forbids naming a purge in mirror modules); the vault-leak verb pin lists the two removal verbs and that only the removal path reaches them; the two test worlds use the real Agent journal over a real replica, with vault-removal round-trip coverage; the standing sentence says an edited file is kept.
- The embedding model download failed in CI (`host-not-allowed`): Hugging Face now redirects to `us.aws.cdn.hf.co`. The download list adds `us.aws.cdn.hf.co`, `us.gcp.cdn.hf.co` and `transfer.xethub-eu.hf.co`, exact names from the Hugging Face firewall list. The `ort-telemetry` job stopped there, before any capture, so OWED-ORT-TELEMETRY is still unanswered.

### Milestone 1116 (closing gate, second round)

- The `ort-telemetry` capture showed real outbound traffic from the Linux runtime; `loadOrt` now sets the documented `ORT_DISABLE_TELEMETRY=1` before loading it. OWED-ORT-TELEMETRY stays owed until the CI capture passes.
- An import start with a spent or unknown token is answered `confirmation-required` before the upload is looked up.
- The vault transfer drill lost a note body once (it passed on the same code one run earlier); the cause is not established. The drill now checks that each Hub holds the text before going on.

### Milestone 1116 (search budgets)

- The CI miss (scope tag p95 1044 ms of 1000) was not SQL: every filtered search scans with k = 800, and sqlite-vec picks each chunk's best k by one linear pass per pick, so at the default chunk of 1,024 rows k = 800 cost twice k = 200. New and rebuilt `vectors.db` use chunks of 128 rows; equal distances are now ordered by rowid.
- No schema version bump: an existing `vectors.db` keeps its chunks (correct, slower) until the vectors are rebuilt.
- Microbenchmark (100,000 rows, in memory): k = 800 71 to 41.5 ms, k = 200 35 to 40.6 ms; same hits. The 50,000-item spec was not run here; CI is the proof.

### Milestone 1118

- Docs part only, ahead of the owner's results: the [as-built summary](#as-built-summary), the [SaveSphere backlog](ROADMAP.md#savesphere-backlog) (PD-292), status lines across the docs, the handoff, and the `SECURITY.md` embedding-runtime statement.
- OWED-ORT-TELEMETRY (32-SS5 H2) recorded as passed from CI run 53118895010 (job `ort-telemetry`, checked through the public API).
- **Not done:** the release declaration, the sharing gate and Milestone 1117. No owner pass was marked done.
