# Turning sharing on

How to let invited people and public links reach what you share from your own DUDE-DevTools Hub (Phase 32-SS6, [plan](../delivery/PHASE32SS6_PLAN.md)). Sharing is off until you switch it on. It is built, but its gate is not passed: the outside-network pass OWED-SHARE-OUTSIDE has not been run ([acceptance](../delivery/PHASE32SS6_ACCEPTANCE.md)).

The examples use `notes.example.com`. Run `dude-devtools-hub` commands from an elevated prompt on the Hub computer (`"%ProgramFiles%\DUDE-DevTools Hub\dude-devtools-hub.exe"`), with the Hub running. Guests can reach you only while that computer is on and awake.

## Before you start

1. Install the Hub as a Windows service and create its owner ([Windows setup](../WINDOWS_SETUP.md#the-dude-devtools-hub-optional)). The build must include 32-SS6. To build the installer from this repository: `npm run build:packages`, `npm run build:hub-web`, `npm run hub:stage`, `npm run hub:installer`, which writes `dist/hub-installer/DUDE-DevTools-Hub-Setup.exe`.
2. Own a domain name for the Hub.
3. Keep the computer awake: see [Keeping the Hub computer awake](../WINDOWS_SETUP.md#keeping-the-hub-computer-awake).

The desktop wizard does steps 4, 6a and 9 for you: in DUDE-DevTools Desktop on the Hub computer, open **Settings > Environment & Hub**, find **Set up this Hub's platform** and press **Start**.

## Set up SaveSphere storage

4. In the wizard press **Create storage and check everything**, or run `dude-devtools-hub provision`.
5. Restart the Hub (`dude-devtools-hub service restart`) so the job queue starts, then check with `dude-devtools-hub provision status`. The Hub refuses file uploads, yours and guests', unless 5% of the drive (at least 512 MiB) stays free.

## Make the Hub reachable

Choose one. The tunnel and direct public mode do not run at the same time.

6. **a. Managed Cloudflare Tunnel** (no inbound port). **Cloudflare can read the traffic between visitors and your Hub.** The share screens say so. In Cloudflare create a tunnel with a public hostname for your domain, then use the wizard's **Cloudflare Tunnel** step (hostname, **Preview**, connector token, typed phrase, **Turn on the tunnel**) or follow [Through a Cloudflare Tunnel](../WINDOWS_SETUP.md#through-a-cloudflare-tunnel-windows-service-only).

   **b. Direct public mode** (your own certificate and a forwarded port). Follow [Exposing the Hub to the Internet](../WINDOWS_SETUP.md#exposing-the-hub-to-the-internet) from step 1 to step 7.
7. Restart the Hub (`dude-devtools-hub service restart`).
8. From a phone on cellular data, open `https://notes.example.com` (in direct mode include the port if it is not 443) and sign in as the owner. Do not go on until this works.

## Set up Google sign-in for guests

Guests sign in with Google only, through your own OAuth client.

9. In the Google Cloud console create an OAuth client of type **Web application**. Add this authorised redirect URI, with the same origin as step 8:

   `https://notes.example.com/api/v1/auth/oidc/callback`

10. Publish the app: set its audience to **In production**.
    - Do not leave it in **Testing**. A Gmail connection on the same client expires after 7 days there.
    - Never choose **Personal mode**. It limits the client to your own account and cannot be undone.
    - Do not submit the app for verification. Guest sign-in asks only for `openid email`, so verification is not needed. If the same client also links Gmail, you will see Google's unverified-app screen when you consent; guests should not (not yet confirmed against real Google).
11. Enter the client in the wizard's **Google sign-in** step: **Client ID**, **Client secret**, **Redirect origin** (`https://notes.example.com`), then **Save Google sign-in**. Restart the Hub. `dude-devtools-hub provision status` should report `oidc` as `ready`. If you linked Gmail while the app was in Testing, link it again now.

## Switch sharing on

**Your password.** Anything that gives someone more access asks for it unless you typed it in the last 5 minutes: switching sharing on or resuming it, creating a share, inviting, adding people or items, allowing more, a later expiry, a looser AI setting, a public link or opening one further, allowing invite email, and **Treat as mine**. Taking access away never asks.

12. In the Hub web, sign in as the owner, open **Settings > SaveSphere** and tick **Sharing is on** (enter your password if asked). The desktop app has the same switch once you are signed in as the owner under Settings > Environment & Hub. On Android it is on the Sharing screen.

## Allow invite email (optional)

Without this you copy each invite link and send it yourself. Do this in the Hub web.

13. Connect a Gmail or Microsoft 365 account under **Settings > SaveSphere**. Each panel shows the exact redirect URI to register: `…/api/v1/savesphere/mail/google/callback` (on the Google client from step 9) or `…/api/v1/savesphere/mail/microsoft/callback` (on your own Azure app registration).
14. In the **Email digest** section press **Allow sending** for that account and complete the consent. You do not need to turn the digest on.
15. In any Share dialog press **Email invites from …** and confirm. This is a separate consent for invites. Gmail keeps a copy of each invite, with its link, in your Sent folder. The limit is 10 invite emails an hour and 30 a day.

## Share something

16. Press **Share** on an item, in a notebook's **Manage** actions, or on an open view or saved search.
17. On **People**, choose a preset (Viewer, Commenter, Editor, Full collaborator, or your own), adjust the boxes, the expiry and the AI setting, and tick any linked items to include. Items you do not include show as "Private item". **Create share** and **Save changes** ask for your password when they give more access.
18. Type the guest's Google address and press **Create invite link**. Enter your password when asked. The link is shown once, works once and lasts 7 days.
19. On **Public link** you can set a password, an expiry (30 days unless changed), a view limit, photo metadata removal and hidden downloads, then **Create public link**. The address is shown once. Hiding downloads only deters.

Never shared: vault items, journal entries, flashcards, Copilot threads and the trash.

## Pause, stop and revoke

20. Open **SaveSphere > Sharing** (on Android, the **Sharing** button on the SaveSphere screen).
    - **Pause all sharing** closes every guest session and public link visit at once. **Resume sharing** asks for your password and turns it back on; guests sign in again.
    - **Stop sharing**, **Revoke link**, **Sign out** and **Remove guest** end one thing each. Each asks you to press twice.
    - Unticking **Sharing is on** keeps your shares and links, which stop working until it is on again.

A restored or transferred Hub starts paused.

## What a guest sees

- The invite link opens a page saying they have been invited, then **Continue with Google**. They must use the invited address.
- Afterwards they return at `https://notes.example.com/shared`: **Shared with me**, the shared items, and only the actions you allowed. They can also open **Developer tools**.
- A public link opens read-only with no sign-in. It shows no history, comments, tags or search. An expired, revoked or used-up link says "This link is not available".
- Guests get no notifications. You get the bell, the email digest and the activity list on the Sharing screen.

## If something goes wrong

| You see | Do this |
|---|---|
| "The Hub does not have enough free disk space for this upload" | Free space on the Hub's drive until more than 5% of it is free. |
| "SaveSphere storage is not set up on this Hub yet" | Run `dude-devtools-hub provision` (step 4). |
| "Set up Google sign-in on this Hub before inviting guests" | Do steps 9 to 11 and restart the Hub. |
| Google says `redirect_uri_mismatch` | The URI registered at Google must match step 9 exactly, including scheme, name and port. |
| Google refuses the guest before they return to the Hub | Check the app is In production and not in Personal mode. A guest's work administrator may also block unverified apps. |
| "Sign-in did not work. Use the Google account that was invited…" | Wrong Google account, or the invite is used, cancelled or over 7 days old. Invite again. |
| "Sharing is off" on the guest page | Turn the switch on, or press **Resume sharing**. |
| `/shared` shows the normal app | That browser still has an old offline copy. Reload until it updates, or clear the site's data. |
| A guest cannot load anything | Check the Hub computer is awake, then `dude-devtools-hub network tunnel status` or `dude-devtools-hub doctor`. |
