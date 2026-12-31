# Phase 32-SS6: where to pick up

State on 2026-12-31. Delete this file once the Milestone 1085 sharing gate has passed and the owner steps below are done.

## Where it stands

- Sharing (Milestones 1048 to 1085) is built and committed on `master`. It was not pushed when this was written.
- The [1085 sharing gate](PHASE32SS6_ACCEPTANCE.md) is **not passed**: of the outside-network test OWED-SHARE-OUTSIDE, the 1-day link expiry check (run after 1 January 2027) is left.
- The first development PC has the Hub and desktop app installed as a local 2.0.1452 build, SaveSphere storage set up and the Hub reporting Ready. It has no owner account, no tunnel, no Google sign-in, and sharing is not switched on.

## Owner steps, in order

1. **Create the Hub owner account.** In the desktop app: **Settings > Environment & Hub > Set up a Hub on this computer…**. Only the owner knows the password.
2. **A domain**, with either a Cloudflare Tunnel or a forwarded port ([Turning sharing on](../savesphere/SHARING_SETUP.md)). Whether one is already available is not recorded.
3. **A Google sign-in client**, set to "In production" (steps 9 to 11 of the same guide). It needs the domain first.
4. **The outside test**, O1 in the [acceptance document](PHASE32SS6_ACCEPTANCE.md): a second Google account on a phone using mobile data, with throwaway items.

## Resuming on another computer

1. Get these commits there. Push `master` (this also publishes the public site) or copy the repository.
2. `npm ci`, then check with `npm run lint`.
3. To install a local build, give it the release version first, or the app's auto-update can replace it with an older published build: `npm version 2.0.<git rev-list --count HEAD> --no-git-tag-version`, `npm run electron:package`, then `git checkout -- package.json package-lock.json`. The installers are `dist/hub-installer/DUDE-DevTools-Hub-Setup.exe` and `release/DUDE-DevTools-Setup-<version>.exe`; both need Administrator rights.
4. After installing the Hub, run `dude-devtools-hub provision`, then `dude-devtools-hub service restart`.

The installed Hub, its data and the owner account do not move with the repository.

## Still to run

- `e2e/hub` `70-platform`, from an Administrator terminal with more than 5% of the drive free: `dude-devtools-hub service stop`, `npm run build:hub-web`, `npm run hub:compile`, `npm run hub:compile:test`, `npm run test:e2e:hub -- 70-platform`, `dude-devtools-hub service start`.
- The Android, desktop, Google and browser passes in the [acceptance document](PHASE32SS6_ACCEPTANCE.md).

## Decisions to keep

- Widening access through sharing asks for the owner password. Filing, tagging or restoring an item into something already shared does not.
- Half 2 started on the owner's go-ahead of 2026-12-31, ahead of the sharing gate. Milestone 1086 (export format 2) is built; 1087 is next ([plan](PHASE32SS6_PLAN.md)).

## Working pattern

One fresh subagent for each milestone or half-milestone, running targeted tests only; full gates at the end of a track, with a separate security review. The full Hub suite is longer than a ten-minute command limit, so run it as `npx vitest run --config vitest.hub.config.mts --shard=1/3` (then `2/3`, `3/3`) after `npm run hub:compile` and `npm run hub:compile:test`.
