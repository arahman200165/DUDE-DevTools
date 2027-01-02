# Windows setup and onboarding

The GitHub Releases `DUDE-DevTools-Setup-<version>.exe` is an NSIS installer. It has a native setup wizard followed by a first-launch wizard inside DUDE-DevTools. The desktop ships as NSIS only (the MSIX/appx target was dropped, PD-025).

## Installer choices

Windows requests administrator permission as soon as the installer or uninstaller opens, before any setup page appears. If you enter credentials for a different administrator account, current-user installs and optional data deletion apply to that administrator account. A standard user who supplies different administrator credentials cannot target their own profile with the current-user option or the optional data-deletion checkbox; an all-users install remains available.

The welcome page offers an Express preset or **Custom**. Custom starts from the selected preset and opens pages for location, shortcuts and login launch, update policy, Explorer actions, and individual file types. Back and Next let you review choices before installation.

| Preset | Scope | Shortcuts | Explorer | File types | Login | Updates |
| --- | --- | --- | --- | --- | --- | --- |
| Minimal | Current user | Start | None | None | Off | Manual check |
| Standard | Current user | Start, desktop | File and folder action | None | Off | Check and notify |
| Fully Integrated | All users | Start, desktop | File and folder action | All supported types | On | Automatic download |

Custom can change the installation scope on Windows' scope page and the installation folder on DUDE-DevTools location page. Choosing a parent such as C:\Program Files installs into its DUDE-DevTools subfolder; Setup rejects source checkouts and shared parent folders. The supported file types are `.json`, `.yaml`, `.yml`, `.xml`, `.csv`, `.md`, `.txt`, `.toml`, `.ini`, `.sql`, `.js`, `.ts`, `.html`, and `.css`. The Explorer action adds **Open with DUDE-DevTools** for supported files; the folder action opens Directory Diff with the selected folder on the left.

Selecting file types registers DUDE-DevTools as a candidate in Windows Default Apps. It does not take over defaults. Open Windows **Settings → Apps → Default apps** and choose DUDE-DevTools for each type you want to make a default. The onboarding review page can open that Windows screen.

The installer saves its choices for a later manual `.exe` reinstall or upgrade. A silent auto-update keeps the installed scope, shortcuts, and registrations and does not ask setup questions. Uninstall removes DUDE-DevTools shortcuts and registry registrations, leaving app data and personal settings in the Windows user profile.

## Interrupted upgrades with an invalid install path

If Setup says DUDE-DevTools cannot be closed but no DUDE-DevTools process is running, check the registered uninstall path before retrying. A registration with an empty install location and an uninstall command like `"\Uninstall DUDE-DevTools.exe" /allusers` can point at the drive root. Do not run that uninstaller. For the known 0.0.26 root-path case, `scripts/repair-broken-nsis-install.ps1` verifies the exact registration and quarantines DUDE-owned root files. For the 0.0.27 shared `C:\Program Files` case, `scripts/repair-shared-program-files-install.ps1` compares installed files with the local package before quarantining only those DUDE-DevTools files. Both scripts back up registry keys, require administrator rights for repair, and support `-VerifyOnly` for a read-only check. Then rerun Setup and confirm the review page shows `C:\Program Files\DUDE-DevTools` or another dedicated DUDE-DevTools folder.

## The DUDE-DevTools Hub (optional)

The Hub is a separate, optional Windows service that lets your devices sync through this computer. It has its own installer and its own **Apps & Features** entry ("DUDE-DevTools Hub"); it installs to `%ProgramFiles%\DUDE-DevTools Hub` and keeps its data in `%ProgramData%\DUDE-DevTools\Hub`.

### Installing the Hub

- **From the desktop installer.** An interactive install shows an optional page, **Also install the DUDE-DevTools Hub (runs as a Windows service on this computer)**, off by default, with a LAN sub-option. When ticked, Setup runs the embedded `DUDE-DevTools-Hub-Setup.exe /S [/LAN]` after the desktop files are installed. Silent and auto-update runs never install or update the Hub. When a Hub is already installed, this page appears only if it is older than the bundled one, as **Update the Hub too** (ticked by default, showing both versions); ticking it runs `DUDE-DevTools-Hub-Setup.exe /S /UPDATE`, which restarts the Hub, so guests and devices are disconnected briefly. Network settings and Hub data are kept.
- **Standalone.** Download `DUDE-DevTools-Hub-Setup.exe` from the GitHub release (it is also in the DUDE-DevTools folder under `resources`). It asks for administrator permission, offers the LAN checkbox (default off) and installs and starts the service. `DUDE-DevTools-Hub-Setup.exe /S` is silent; add `/LAN` for LAN mode. Running it again on an installed Hub updates it.

LAN mode lets other computers on your private network reach the Hub. It opens a Windows Firewall rule for the Private network profile only. The Hub is HTTPS-only and devices pin its certificate.

### Managing the service

Run these from an elevated prompt (the Hub CLI is `"%ProgramFiles%\DUDE-DevTools Hub\dude-devtools-hub.exe"`):

| Command | What it does |
| --- | --- |
| `dude-devtools-hub service status` / `restart` | Service state, reachability and the registered-device count; stop and start the service. |
| `dude-devtools-hub network lan on` / `off` / `status` | Turn LAN mode (and its firewall rule) on or off. |
| `dude-devtools-hub network status` | Show the bind, exposure mode, configured names, reverse-proxy summary (trusted count, public origin) and whether HSTS is sent. |
| `dude-devtools-hub network proxy on --trusted <cidr>[,<cidr>...] --public-origin https://<name>[:<port>]` | Reverse-proxy mode: trust only those proxy addresses for `X-Forwarded-*`, serve the public origin, listen on loopback only, remove the LAN firewall rule and restart. |
| `dude-devtools-hub network tunnel on --hostname <domain> [--accept-unverified-reachability] [--confirm <token> --type "EXPOSE HUB THROUGH CLOUDFLARE" --token-stdin]` | Managed Cloudflare Tunnel (see "Through a Cloudflare Tunnel"): two steps, elevated, running Hub; the connector token is read from standard input. |
| `dude-devtools-hub network tunnel off [--forget-token] [--confirm <token>]` / `network tunnel status` | Stop the connector and remove the tunnel configuration (two steps), or show its state. |
| `dude-devtools-hub network proxy off` / `status` | Leave reverse-proxy mode (the Hub keeps listening on loopback; run `network lan on` to re-expose it) or show the proxy settings. |
| `dude-devtools-hub network mode private` | Return to private mode (unrestricted). |
| `dude-devtools-hub network mode public [--accept-unverified-reachability] --type "EXPOSE HUB TO THE INTERNET"` | Expose the Hub to the Internet. The running Hub checks readiness (see "Exposing the Hub to the Internet"); without `--type` it prints the readiness report and changes nothing. Needs an elevated prompt and a running Hub. |
| `dude-devtools-hub tls ca init [--suffix <dns>]...` | Opt an existing Hub in to the built-in local CA (new Hubs use it by default): creates the CA and stages a CA-issued certificate with a new key; activate it with `dude-devtools-hub tls activate`. Elevated when the service is installed. |
| `dude-devtools-hub tls ca status` | Show the root fingerprint and validity, its permitted name subtrees, whether the active certificate is CA-issued, and its expiry. |
| `dude-devtools-hub tls ca export [--out <file.cer>]` | Write the public root as DER (default `dude-devtools-hub-root.cer`) and print the `certutil -user -addstore Root` command that trusts it for the current user. |
| `dude-devtools-hub tls names list` | Show the configured Hub names, the active certificate's names and any names it is missing. |
| `dude-devtools-hub tls names add <name>` | Add a DNS name or IP (optionally `name:port`) to the Host allowlist and stage a re-issued certificate; activate it with `dude-devtools-hub tls activate` once devices acknowledge. |
| `dude-devtools-hub tls names remove <name>` | Remove a configured name and stage a certificate without it. |
| `dude-devtools-hub tls import --cert <pem> --key <pem> [--chain <pem>]` | Validate an operator certificate (key match, 7+ days left, leaf, serverAuth, covers every configured name and the canonical origin, chain links) and stage it as the next certificate; activate it with `dude-devtools-hub tls activate`. Never auto-renewed. Elevated when the service is installed. |
| `dude-devtools-hub tls proxy-pin add <pem-or-spki>` | Reverse-proxy deployments: stage the proxy's leaf SPKI as a proxy pin and announce it to devices. |
| `dude-devtools-hub tls proxy-pin activate [--force] [--confirm <token>]` | Two-step: preview (lists devices that have not acknowledged), then `--confirm` promotes the staged proxy pin. |
| `dude-devtools-hub tls proxy-pin remove <spki> [--confirm <token>]` | Two-step removal; removing the active proxy pin means devices can no longer connect through the proxy. |
| `dude-devtools-hub tls proxy-pin list` | Show the active and staged proxy pins and pending acknowledgements. |
| `dude-devtools-hub doctor [--json]` | Diagnose the service, exposure, certificate, proxy pins, firewall rule and realtime health with the 17 readiness checks, including the doctor-only public-firewall, native-ports and external-reachability checks (each marked verified, operator-claimed or not-checked, with the exact elevated fix command). Plain output is the checklist followed by a `--- details ---` JSON block; `--json` prints the report only. It works with the service stopped from the configuration and public files. The same report is in Settings › Endpoint & Exposure. |
| `dude-devtools-hub setup-token` | Print or deliver the one-time token for first-owner setup. |
| `dude-devtools-hub owner reset` | Start a two-step owner reset (confirm with the printed token). |

### Trusting the Hub in a browser

New Hubs issue their certificate from a built-in local certificate authority (the root is name-constrained to private names and address ranges, so it cannot vouch for public sites). Devices pin the Hub's certificate and need no root; browsers need the root once per computer, otherwise they show a certificate warning and the Hub web cannot register its service worker.

1. **On the Hub computer, from DUDE-DevTools Desktop.** In **Settings › Environment & Hub**, choose **Install root certificate** under **Hub web**. DUDE-DevTools shows the root's subject and SHA-256, then adds it to your current-user trusted roots with `certutil -user` after you confirm (no administrator rights; Windows shows its own security prompt for adding a root).
2. **On another PC.** Run `dude-devtools-hub tls ca export` on the Hub computer (or download the root from Settings › Endpoint & Exposure in the Hub web), copy the `.cer` and run `certutil -user -addstore Root <file.cer>` there. Edge and Chrome use the Windows store.
3. **Firefox** has its own store: import the `.cer` under Settings › Privacy & Security › Certificates › View Certificates › Authorities, or set `security.enterprise_roots.enabled` in `about:config` to trust the Windows store.
4. Existing Hubs keep their self-signed certificate until you run `dude-devtools-hub tls ca init` (elevated, with the service running) and activate the staged certificate; a Hub with configured names (`dude-devtools-hub tls names add`) re-issues the certificate for them. `dude-devtools-hub doctor` reports missing names.

### Exposing the Hub to the Internet

Public mode is released behind an elevated readiness gate (Phase 31F, Milestones 683–699). `dude-devtools-hub network mode public` refuses until the Hub proves it is ready, and lists every blocker with the command that fixes it. Do these in order from an elevated prompt on the Hub computer:

1. **Pick public DNS names** you control (not an IP address and not `.local`/`.lan`/`.internal`) and point them at your router's public address: `dude-devtools-hub tls names add hub.example.com`.
2. **Get a browser-trusted certificate.** Either issue one: `dude-devtools-hub tls acme issue --name hub.example.com --agree-tos --open-firewall` (needs port 80 reachable for a moment), or import one with `dude-devtools-hub tls import --cert <file> --key <file>`, or put the Hub behind a reverse proxy that already has one (`dude-devtools-hub network proxy on ...`; see "Behind a reverse proxy"). A self-signed or local-CA certificate is a blocker: phones and browsers outside your network cannot trust a private CA.
3. **Activate the certificate:** `dude-devtools-hub tls activate`.
4. **Listen on the network:** `dude-devtools-hub network lan on` (not needed behind a reverse proxy).
5. **Open the public firewall rule:** `dude-devtools-hub network firewall public on --force` (the rule must exist before the mode is switched; `--force` is needed only because the Hub is still private), and forward the port on your router.
6. **Verify reachability from outside** (next section), from a phone on cellular data. The record must be no older than 7 days. If you cannot test, `--accept-unverified-reachability` turns this one blocker into an audited warning.
7. **Switch the mode** with the phrase: `dude-devtools-hub network mode public --type "EXPOSE HUB TO THE INTERNET"`. Run it without `--type` first to see the readiness report. Then `dude-devtools-hub service restart` applies it.

Blockers: certificate not browser-trusted, no public DNS name, certificate not covering the names or expiring within 7 days, no owner set up (`dude-devtools-hub setup-token`), the Public firewall rule missing or invalid, an Agent TCP listener, a loopback-only bind without a proxy, and reachability not verified. Warnings (shown, not blocking): address stability (private or CGNAT addresses), DNS resolution and HSTS. The Hub starts in public mode whatever its certificate state (an expiring certificate never causes an outage; `doctor` and the alerts report it), but refuses to start when it is bound to loopback without a proxy. `dude-devtools-hub network mode private` undoes it at any time.

### Verifying the Hub is reachable from the Internet

The Hub verifies reachability itself, by looking at where a request comes from. On a phone using cellular data (Wi-Fi off), or any device on another network, open the Hub web through its public name (for example `https://hub.example.com:47821`), sign in, and open Settings › Endpoint & Exposure › Reachability › Verify from this browser. The Hub reports the kind of address it saw (never the address itself) and, when it was a public address on one of the Hub's configured names (behind a reverse proxy: the proxy's public origin), records the verification. The "Reachable from outside" check then passes for 7 days; after that, verify again.

On the desktop app, the same block has a **Test from this device** button: type (or accept the prefilled) public address of the Hub, such as `https://hub.example.com:47821`, and this PC's Device Agent calls the Hub through that public name with its device credential; the Hub judges the request exactly as above. Run it from a device outside your home or office network (for example a laptop on a phone hotspot); from inside your network it proves nothing. The address must be an `https://` origin (no user name, path or query). The certificate must be the Hub's pinned one or one a public authority vouches for (for example an ACME certificate); anything else fails as untrusted and is never accepted unverified.

- A request from the same network (a private, CGNAT or loopback address) proves nothing and records nothing. If the public name works from inside your LAN only because your router loops the request back (hairpin NAT), the Hub sees a private address and correctly does not count it, so test from outside.
- A request through an IP address instead of a name is not counted either; use the DNS name.
- If it works from cellular but the check stays unverified, the Hub may be answering through a reverse proxy that is not configured as trusted; see "Behind a reverse proxy".

### Behind a reverse proxy

A reverse proxy (Caddy, nginx, IIS ARR) can publish the Hub under a name and certificate you already manage. The Hub then trusts `X-Forwarded-For`, `-Host` and `-Proto` only from the proxy addresses you list (one hop), requires browser `Origin` headers to equal the public origin, hands the public origin out in pairing, and sends HSTS (the proxy terminates the browser's TLS). Direct connections to the Hub are accepted only for loopback host names.

1. `dude-devtools-hub network proxy on --trusted 127.0.0.1 --public-origin https://dude.internal` (elevated). The Hub restarts on loopback only and the public name joins the Host allowlist.
2. Point the proxy at the Hub over HTTPS, verifying the Hub with its exported root (`dude-devtools-hub tls ca export`, then convert to PEM) rather than skipping verification. A minimal Caddyfile:

   ```
   dude.internal {
       reverse_proxy https://127.0.0.1:47600 {
           transport http {
               tls_trusted_ca_certs C:\ProgramData\DUDE-DevTools\Hub\dude-devtools-hub-root.pem
           }
       }
   }
   ```

   Caddy sets `X-Forwarded-For`, `-Host` and `-Proto` itself and overwrites any client-supplied values. Do not use `tls_insecure_skip_verify`.
3. Devices connect through the proxy, so they must pin the proxy's certificate: `dude-devtools-hub tls proxy-pin add <caddy-leaf.pem>`.
4. Wait until enrolled devices acknowledge the staged pin (`dude-devtools-hub tls proxy-pin list`), then `dude-devtools-hub tls proxy-pin activate` (preview, then `--confirm <token>`).

### Setting up the platform from the desktop app

After the Hub is set up, Settings > Environment & Hub shows **Set up this Hub's platform**, a wizard that does what the commands below do, with one Windows administrator prompt for the whole session: it creates and checks the SaveSphere storage, turns on the Cloudflare tunnel (it shows the Cloudflare dashboard values, asks for the connector token and makes you type `EXPOSE HUB THROUGH CLOUDFLARE` before anything is published), adds Google sign-in, sets up scheduled backups to a folder you choose (the backup passphrase is not stored and cannot be recovered), applies the never-sleep power policy and lets this PC keep a warm standby copy. Every step can be skipped and the wizard can be run again at any time. Secrets you enter go straight to the Hub over a private pipe and are never put on a command line or in a file. Turning on the tunnel and saving Google sign-in each restart the Hub service so they take effect; if a restart fails, or something else needs one, the last step offers it.

### Looking after the Hub from the desktop app

On the Hub computer, Settings > Environment & Hub also shows **Hub maintenance**, so day-to-day tasks need no command line. It shows whether the Hub service is running. **Manage this Hub** asks for administrator permission once and then offers: restart and stop; add a backup folder, back up now, check the newest backup, run a restore drill, set the automatic schedule, remove old backups, remove a folder and change the backup passphrase; delete unused files; and unblock an address. Removing, deleting, changing the passphrase and stopping each show what will happen first and need a second click within 60 seconds. A stopped Hub is started with **Start the Hub**, which asks for permission separately. Restoring and purging, Google Drive and OneDrive destinations, certificates and direct public mode stay `dude-devtools-hub` commands.

### Through a Cloudflare Tunnel (Windows service only)

Instead of opening a port, the Hub can run a pinned `cloudflared` connector that dials out to Cloudflare, so your own domain reaches the Hub with no inbound port and no firewall rule. **Cloudflare terminates TLS at its edge and can read the traffic between your devices and the Hub**, and Cloudflare's own terms and limits apply (including its limits on large non-HTML content; DUDE-DevTools uploads are 8 MiB chunks). If that is not acceptable, use direct Public mode above. You need a Cloudflare account with the domain, a remotely managed tunnel and its connector token.

1. In the Cloudflare dashboard (Zero Trust, Networks, Tunnels), create a tunnel and copy its connector token. Add a public hostname for your bare domain (for example `notes.example.com`) with service type **HTTPS** and URL `https://127.0.0.1:47600` (your Hub port); under TLS turn **No TLS Verify** on (the hop never leaves this computer), and leave **HTTP Host Header** empty. `dude-devtools-hub network tunnel on` prints these values again.
2. Preview from an elevated prompt with the Hub running: `dude-devtools-hub network tunnel on --hostname notes.example.com --accept-unverified-reachability`. Nothing is changed; it prints the effect, the dashboard values and the disclosure, and a confirmation token valid for 60 seconds. (The first run needs the flag because the Hub cannot be reached through the name before the tunnel exists; verify it afterwards from a phone on cellular data.)
3. Apply it, pasting the connector token when asked (it is read from standard input or a hidden prompt, never from the command line): `dude-devtools-hub network tunnel on --hostname notes.example.com --accept-unverified-reachability --confirm <token> --type "EXPOSE HUB THROUGH CLOUDFLARE" --token-stdin`. The Hub starts the connector, waits for it to connect, checks readiness again and only then writes the configuration and restarts the service. `www.notes.example.com` redirects to the bare domain.
4. `dude-devtools-hub network tunnel status` shows the state, the restarts and a short redacted log. `dude-devtools-hub network tunnel off` (also two steps) stops the connector and removes the tunnel and proxy configuration; add `--forget-token` to delete the stored token, and delete the public hostname in the dashboard so the name stops routing here. A restored Hub needs the token entered again.

### Keeping the Hub computer awake

A computer that sleeps or hibernates drops the tunnel and misses scheduled backups. The Hub checks, when it starts and every hour, that the active power plan never sleeps or hibernates on AC power, and tells you (a notification, and the Power row of the provisioning status) when it can. From an elevated prompt with the Hub running: `dude-devtools-hub power status` shows what it found; `dude-devtools-hub power apply` previews the exact `powercfg` commands and the commands that undo them, then `dude-devtools-hub power apply --confirm <token>` (within 60 seconds) sets the AC sleep and hibernate timeouts to never; `dude-devtools-hub power revert` (also two steps) puts the previous values back and stops the reminders. Only the plugged-in timeouts of the active plan change; battery settings, the lid-close action and other plans are left alone. Not available in the Docker image.

### Dynamic addresses and DNS

If the Hub is reached by a DNS name and your home or office address changes, the name must follow it. DUDE-DevTools never does this for you: the Hub does not update DNS and stores no DNS credential. It only detects and explains.

- `dude-devtools-hub doctor` (and Settings > Endpoint) shows two checks. **Address stability** lists this machine's addresses and warns when they changed since last recorded, or when public mode has only private or CGNAT addresses. **DNS points at this machine** compares what your configured names resolve to with the machine's interface addresses. A match passes; an address that is not on this machine is informational (a router port forward, a reverse proxy or stale DNS look the same from inside the machine); a name that does not resolve warns. Neither check proves the port is reachable from outside.
- A change of address is also recorded as a "Hub address changed" security alert, and the Hub prints an `addresses-changed` line when it starts with a different address set.
- To keep DNS pointing at the Hub, run a DDNS client on the router, or your DNS provider's update client on any always-on machine, and keep that credential there, not in DUDE-DevTools.
- CGNAT (a 100.64.0.0/10 address on the router's WAN side) cannot accept inbound connections: ask your ISP for a public address, use a public IPv6 address, or use a tunnel or reverse proxy you control.
- When a name itself changes, run `dude-devtools-hub tls names add <new-name>` and then `dude-devtools-hub tls acme issue --name <new-name>`, and finish with `dude-devtools-hub tls activate` once devices acknowledge the staged certificate.

### Public mode firewall

In public (Internet) mode Windows Firewall needs a rule the LAN mode does not add. From an elevated terminal:

- `dude-devtools-hub network firewall public on` adds **DUDE-DevTools Hub (Public)**: inbound TCP on the Hub port for `dude-devtools-hub.exe`, all profiles (Home/Work routers are often classed Public), any remote address. It refuses unless the Hub is in public mode (or `--force`). `public status` prints the rule as Windows reports it plus any problems (wrong port, disabled, blocked, wrong program, narrower profile); `public off` removes it.
- `dude-devtools-hub tls acme issue --name <dns> --open-firewall` opens **DUDE-DevTools Hub (ACME http-01)** (port 80, or `exposure.acme.httpPort` / `--http-port`) only for the duration of the order and always removes it afterwards. Without the flag, open and close it yourself with `dude-devtools-hub network firewall acme on|off`.
- On your router, forward the Hub port (and port 80 during ACME orders) to this machine yourself. DUDE-DevTools never uses UPnP or NAT-PMP.
- `dude-devtools-hub doctor` (as administrator) shows **Firewall allows public access** and **No native app port is exposed**; the second fails if `dude-devtools-agent.exe` listens on any TCP port, which it must never do. Settings > Endpoint cannot run these checks and shows them as not checked.
- Uninstalling the Hub removes both rules.

### Backups

A Hub backup holds a scrubbed copy of the Hub database and the SaveSphere store (no sign-in sessions, tokens, pairing codes or certificate keys), the configuration and every stored file (blob), encrypted under a passphrase you choose. Backups go to **destinations**: a backup folder (a second drive, a USB disk or a share), an S3-compatible bucket, a Google Drive folder or a OneDrive app folder holds a repository, and each backup after the first stores only what changed. A single `.dudebackup` file of one complete backup is also available for moving a Hub. The Hub must be running; run these from an elevated prompt:

| Command | What it does |
| --- | --- |
| `dude-devtools-hub backup destination add --folder <abs dir> [--label <text>]` | Make a folder a backup destination. Asks for the passphrase twice (every destination of this Hub uses the same one). A folder that already holds this Hub's backups (for example after a restore) is picked up again. |
| `dude-devtools-hub backup destination add --kind drive --client-id <id> [--redirect-origin <https origin>] [--label <text>] --credentials-stdin` | Make a Google Drive folder a backup destination (Milestone 856). You bring your own Google OAuth client (Web application, the Drive API enabled, the consent screen published, and the redirect URI `<your Hub origin>/api/v1/backup/drive/callback` registered); the client secret is piped on standard input as `{"clientSecret":"..."}` and never an argument. Two steps: the first run only previews and prints a token; re-run with `--confirm <token>` within 60 seconds, open the printed address in a browser signed in to the Google account that should hold the backups, and approve. The Hub asks only for the `drive.file` scope, so it can see and change only the one folder (`DUDE-DevTools Hub backups`) it creates, never the rest of your Drive. The passphrase comes from `DUDE_HUB_BACKUP_PASSPHRASE` or a `"passphrase"` field in the same document. After a revoked access or a restore onto a new machine, re-run it with `--reconnect <id>` (no passphrase needed). |
| `dude-devtools-hub backup destination add --kind onedrive --client-id <id> [--redirect-origin <https origin>] [--label <text>] --credentials-stdin` | Make a OneDrive folder a backup destination (Milestone 857). You bring your own Microsoft app registration (personal Microsoft accounts, platform Web, the delegated Graph permission `Files.ReadWrite.AppFolder`, a client secret, and the redirect URI `<your Hub origin>/api/v1/backup/onedrive/callback` registered); the client secret VALUE is piped on standard input as `{"clientSecret":"..."}` and never an argument. Two steps, exactly as for Google Drive: the first run previews and prints a token; re-run with `--confirm <token>` within 60 seconds, open the printed address in a browser signed in to the Microsoft account that should hold the backups, and approve. The Hub asks only for the app folder (and a refresh token), so it can see and change only the one folder (`DUDE-DevTools Hub backups`) it creates inside its own app folder, never the rest of your OneDrive. The passphrase comes from `DUDE_HUB_BACKUP_PASSPHRASE` or a `"passphrase"` field in the same document. After a revoked access or a restore onto a new machine, re-run it with `--reconnect <id>` (no passphrase needed). Removing the destination deletes the Hub's stored authorization but cannot revoke it at Microsoft: remove the app's access at `account.microsoft.com` too. |
| `dude-devtools-hub backup destination list` / `remove --id <id>` / `verify --id <id> [--backup <id>]` | Show the destinations and their last result; forget one (two steps; its backups are never deleted); decrypt and check a whole backup there. |
| `dude-devtools-hub backup run [--destination <id>]` | Take a backup into every destination (or one) now. Each backup is read back and checked before it counts. |
| `dude-devtools-hub backup schedule set --every-hours <n> [--folder <abs dir>]` | Take a backup into every destination every `n` hours. `--folder` adds that folder as a destination first (and asks for the passphrase). |
| `dude-devtools-hub backup schedule off` / `status` | Stop scheduled backups, or show the schedule, the destinations and the result of the last run (`status` needs no elevation). |
| `dude-devtools-hub backup prune --destination <id>` | Two steps: keep 7 daily, 4 weekly and 6 monthly backups and delete the rest (the first run only lists what would go). Nothing is ever deleted automatically. |
| `dude-devtools-hub backup rewrap` | Two steps: change the passphrase of every destination (asked at `--confirm`). |
| `dude-devtools-hub backup create [--folder <abs dir>]` | One complete backup as a single `.dudebackup` file. Two steps: the first run writes nothing and prints the folder, the file name and a one-time token; re-run with `--confirm <token>` (and the same `--folder`) within 60 seconds and enter a passphrase twice; the Hub writes, re-opens and verifies the file before it keeps it. |
| `dude-devtools-hub backup list [--folder <abs dir>]` / `verify --file <abs path>` | List `.dudebackup` files in a folder (needs no elevation), or decrypt one and check it end to end. |

- **The passphrase is never a command-line flag.** The CLI reads it from the `DUDE_HUB_BACKUP_PASSPHRASE` environment variable, else the first line of standard input when it is piped, else a hidden prompt. **Losing the passphrase makes the backup unrecoverable**; DUDE-DevTools cannot reset it.
- **The default folder is on the same machine as the Hub**, so it does not protect against losing that computer or its disk. Choose a folder on another drive or share, or copy the files elsewhere. The preview says so every time.
- **The Hub keeps a random backup key**, protected by Windows (DPAPI, this computer only), so scheduled backups run unattended; the passphrase itself is not stored and only wraps that key in each destination. It is created with the first destination and deleted with the last. A schedule can be set only from this elevated CLI. A schedule set before this version must be set again once (with `--folder` and the passphrase).
- **A failed check is never kept.** A backup that cannot be read back is deleted again and reported as failed.
- Keep the passphrase and at least one copy of the backup somewhere safe; restoring is an offline operation and needs both.

#### Restoring a backup

`dude-devtools-hub backup restore --file <abs path> [--data-dir <dir>]` (a `.dudebackup` file) or `dude-devtools-hub backup restore --folder <abs dir> [--backup <id>] [--data-dir <dir>]` (a destination folder; the newest backup unless `--backup` names one) restores a backup into a Hub data directory, including every stored file. A bucket destination is read directly with `backup restore --kind s3 --endpoint <url> --region <region> --bucket <bucket> [--prefix <p>] --credentials-stdin`, piping `{"accessKeyId","secretAccessKey","passphrase"}` on standard input for both steps.

`dude-devtools-hub blobs cleanup` (elevated, Hub running) frees stored files that nothing has used for 7 days: run it once to preview, then again with `--confirm <token>`. Vault files are never touched. It is an **offline** command: the Hub (and its Windows service) must be stopped (`dude-devtools-hub service stop`), or it refuses with exit code 2. When the service is installed it also needs an elevated prompt. It is two steps, like `purge`:

1. Run it without `--confirm`. It asks for the passphrase, decrypts and validates the file, changes nothing, and prints a summary (the source Hub and its authority epoch, the new epoch, when the backup was made, what it contains, whether it was made for a transfer, and whether the target directory is empty) plus a one-time token valid for 60 seconds.
2. Re-run the same command with `--confirm <token>` (and the phrases below when the summary asks for them). It asks for the passphrase again and restores.

| Phrase | When it is needed |
| --- | --- |
| `--replace "REPLACE HUB DATA"` | The data directory already contains a Hub. Its databases, stored files, `hub.json`, TLS directory and protected secrets are moved to `backups\replaced-<UTC stamp>\`, never deleted. |
| `--old-hub-gone "THE OLD HUB IS GONE"` | The backup was not made with `--for-transfer`, so the old Hub may still be running; two Hubs would then exist. |

The phrases are compared exactly (case-sensitive, no extra spaces). If one is missing the command says so, changes nothing and the token stays valid, so you can re-run it with the phrase.

What a restored Hub looks like:

- **A new identity.** The Hub gets a new instance id and an authority epoch one higher than the backup's, so devices can tell it from the original.
- **Devices must be paired again.** Their entries are kept but marked as needing re-pairing and their keys are revoked; each device keeps its own local data. Sign-in sessions, tokens and pairing codes are not restored. The owner signs in with the **old owner password** (owner credentials and recovery codes are restored). Re-pair each device with a re-attach pairing code from Settings › Devices (**Create re-pair code**). The device keeps its local data and pending edits and finishes in the first-sync preview.
- **A new TLS identity.** Certificates, the local CA and ACME account keys are never in a backup; the restored Hub issues its own, so browsers and devices must trust it again. Public/Internet exposure and reverse-proxy mode are turned off (the port and configured names are kept and the Hub listens on loopback only); re-enable them with the usual elevated `network` and `tls` commands, which re-run the readiness checks. A backup schedule and its destinations are not carried over either, and the protected secrets (tunnel token, Google client secret, backup key) are not in a backup: run `dude-devtools-hub provision`, enter them again and add a destination again (adding the old folder with its passphrase continues it).
- The command prints the new instance id, the epoch, how many devices need re-pairing and the folder the previous data was moved to. Then start the Hub, sign in and pair each device again.

#### Moving the Hub to another machine

`dude-devtools-hub backup create --for-transfer [--folder <abs dir>]` is `backup create` plus a retirement: after the backup is written and verified, **this Hub is retired** (state `transferred`). It still answers `hello` and `status`, but it refuses sign-in, sync, web record access and pairing until you run `dude-devtools-hub backup reactivate`. Both steps (preview and `--confirm`) repeat the warning, and the confirming run must repeat `--for-transfer` (and `--folder`). Copy the file to the new machine and restore it there (no `--old-hub-gone` phrase is needed for a transfer backup), and check the new Hub before you throw anything away.

`dude-devtools-hub backup reactivate` (elevated, Hub running, two steps like `create`) returns a retired Hub to service with a new authority epoch, for example when the transfer was abandoned. It refuses with a clear message when the Hub is not retired.

#### Keeping a warm standby on a paired desktop

A paired desktop can keep a second copy of the Hub's **encrypted** backups, so losing the Hub machine (or its disks) is not the end of your data. The desktop pulls; the Hub never pushes, and the standby never gets the backup passphrase or the backup key, so it holds only ciphertext it cannot read. Only destinations that are local folders are served (an S3 bucket is already off the machine).

1. On the Hub machine (elevated, Hub running) run `dude-devtools-hub standby grant <deviceId>` for the desktop's device id (the `deviceId` of the desktop's standby status, and the Hub's device list). It is two steps like `backup create`: the first run prints a one-time token, then re-run with `--confirm <token>` within 60 seconds. `dude-devtools-hub standby list` shows the granted devices and `dude-devtools-hub standby revoke <deviceId>` (two steps) stops one. A device that is revoked, unenrolled, re-enrolled or re-paired loses the grant.
2. On the desktop, choose the standby folder (a folder on another drive or a share is best; the folder dialog is shown by the desktop's main process, never chosen by the web page). The Device Agent then pulls whenever the Hub is online, even with no DUDE-DevTools window open: the first run about two minutes after it starts, then every hour; packs before manifests (a backup appears in the mirror only once everything it needs has arrived); an interrupted download resumes; what the Hub's retention removed is removed from the mirror. Until the Hub owner grants the device it asks only about once an hour; other failures back off from one minute up to 30 minutes.
3. The mirror is one backup repository per Hub destination: `<standby folder>\<destination id>\repo`, `packs\` and `manifests\`. Partial downloads live in `<standby folder>\.standby-partial\`. Do not edit or add files inside a destination folder.

#### Promoting the standby after the Hub is lost

This is a manual, deliberate restore; DUDE-DevTools never fails over by itself. You need the **backup passphrase** (the standby does not have it), a Windows machine with `dude-devtools-hub` installed (it can be the standby desktop itself) and an elevated prompt.

1. Make sure the old Hub is really gone or switched off. A standby mirror is never a transfer backup, so the restore asks you to confirm that the old Hub is gone. If it is still reachable, stop it first.
2. On the new Hub machine stop the Hub (`dude-devtools-hub service stop`) if it is installed. Restore from the standby drive or copy the standby's `<destination id>` folder there. The folder you pass is the repository folder (the one that contains `repo`, `packs` and `manifests`), not the standby root.
3. Preview, then restore (the newest backup unless `--backup <id>` names one; `--data-dir` as usual). Both runs ask for the passphrase; the first changes nothing and prints the one-time token:

   ```
   dude-devtools-hub backup restore --folder "D:\Standby\local-1"
   dude-devtools-hub backup restore --folder "D:\Standby\local-1" --confirm <token> --old-hub-gone "THE OLD HUB IS GONE"
   ```

   Add `--replace "REPLACE HUB DATA"` to the second command when the data directory already holds a Hub.
4. Start the Hub (`dude-devtools-hub service start`), sign in with the old owner password and re-pair every device with a re-attach code, exactly as in [Restoring a backup](#restoring-a-backup). The restored Hub has a new identity and a higher authority epoch; Public exposure is off until you re-enable it. The standby grants, the schedule, the destinations and the protected secrets are not carried over: run `dude-devtools-hub provision`, add a backup destination again and grant the standby again.
5. The desktop that was the standby is re-paired like any other device (it keeps its local data). To stand by the new Hub, choose a new, empty standby folder (a different folder starts a fresh mirror) and keep the old one until the new Hub has taken its first backup; a restored repository from the old Hub must not be mixed with the new Hub's.

What the standby cannot do: it is only as fresh as its last successful pull (the status shows the last success), it does not replicate the live databases, and it cannot restore anything without the passphrase.

### Updating the Hub

The Hub is never updated without you choosing it. An interactive DUDE-DevTools install offers **Update the Hub too** (above). After a silent auto-update, the app shows **Your Hub is older than the app** with an **Update Hub** button (also in Settings › Environment & Hub). Updating restarts the Hub, so guests and devices are disconnected briefly. The button elevates the bundled `<DUDE-DevTools folder>\resources\DUDE-DevTools-Hub-Setup.exe /S /UPDATE` (stop, replace, start; data migrates when the service starts; only offered for a per-machine DUDE-DevTools install). You can also run the newer `DUDE-DevTools-Hub-Setup.exe` yourself.

If the Hub updates but SaveSphere storage cannot be opened, the update says so (exit code 4) instead of reporting success. The Hub keeps running for everything else, `dude-devtools-hub provision status` and `doctor` show the problem, and nothing is deleted.

#### Restoring a pre-upgrade copy

Before it changes a database's layout, the Hub copies it: `data\pre-migration\savesphere\pre-v*.db` for SaveSphere (`savesphere.db`) and `data\pre-migration\pre-v*.db` for the Hub's own `dude-devtools.db`, both under `%ProgramData%\DUDE-DevTools\Hub`. Retrying a failed upgrade keeps the first copy. To go back to it:

1. Get the installer of the Hub version you ran before (from its GitHub release). Without it, keep the copy and wait for a fixed version; installing a fixed Hub upgrades the data as it is.
2. In an elevated PowerShell, stop the Hub, move the database aside and copy the newest `pre-v*.db` of that upgrade into its place:

   ```powershell
   & "$env:ProgramFiles\DUDE-DevTools Hub\dude-devtools-hub.exe" service stop
   $data = "$env:ProgramData\DUDE-DevTools\Hub\data"
   New-Item -ItemType Directory "$data\set-aside" | Out-Null
   Move-Item "$data\savesphere.db*" "$data\set-aside"
   $copy = Get-ChildItem "$data\pre-migration\savesphere\pre-v*.db" | Sort-Object LastWriteTime | Select-Object -Last 1
   Copy-Item $copy.FullName "$data\savesphere.db"
   ```

3. Run the previous `DUDE-DevTools-Hub-Setup.exe`; it updates the installed Hub in place and starts it. Check with `dude-devtools-hub provision status`.
4. If the previous Hub says `dude-devtools.db` was written by a newer Hub, do the same for that file (`Move-Item "$data\dude-devtools.db*" "$data\set-aside"`, then copy the newest `data\pre-migration\pre-v*.db` to `$data\dude-devtools.db`). Sign-ins, pairings and settings changed after that copy are lost.

Keep `set-aside` until you have checked your notes. A copy holds the data as it was when the upgrade began.

### Uninstalling the Hub

Uninstalling DUDE-DevTools never removes the Hub. Remove it from **Apps & Features → DUDE-DevTools Hub**. The uninstaller shows how many devices are registered ("they will lose their connection until you reinstall or move the Hub") and has a **Also delete all Hub data** checkbox, off by default; ticking it needs a second confirmation and then runs `dude-devtools-hub purge` (preview, then confirm with the typed phrase). By default the data stays in `%ProgramData%\DUDE-DevTools\Hub` and the path is shown. Backups are kept even when you purge.

### Binaries are unsigned

The DUDE-DevTools and Hub installers and executables are not code-signed. Windows SmartScreen shows "Windows protected your PC": choose **More info → Run anyway**. **Smart App Control** (Windows 11) can block unsigned executables outright, including the background agent and Hub when they start at sign-in; if it does, turn Smart App Control off or run DUDE-DevTools without the background agent or Hub. Verify downloads against the `SHA256SUMS.txt` published with each release (`Get-FileHash <file> -Algorithm SHA256`); the staged Hub folder carries its own `SHA256SUMS`.

## Background Device Agent

DUDE-DevTools starts a small per-user background process, `dude-devtools-agent.exe` (shown as **Background agent** in Settings), that holds your device identity and sync state so they keep working when the DUDE-DevTools window is closed. It starts when you sign in (a per-user `HKCU\...\Run` value `DUDEDevToolsDeviceAgent`, or a per-user scheduled task named `DUDE-DevTools\Device Agent <id>`; no administrator rights are needed) and when DUDE-DevTools starts. Turn the sign-in start on or off in Settings.

Because a running executable is locked, Setup and the uninstaller stop your agent first (`taskkill /F /IM dude-devtools-agent.exe` limited to your account, then a short wait) and the desktop starts it again at the next launch. For an all-users install, Setup cannot stop another Windows account's agent: if one is still running it says so (**close DUDE-DevTools on other accounts**, then Retry). An agent left running that way is replaced by the desktop on that account's next launch when its version does not match. The uninstaller also removes the sign-in start for the uninstalling account (not on an update); other accounts' entries stay and do nothing.

## First launch

The desktop app opens a resumable wizard for workspace and startup destination, window behavior, updates and notifications, global hotkeys, optional AI provider credentials, tool settings (such as the collaboration relay), and review. Optional pages may be skipped. Open **Settings › General → Run setup wizard again** to change those choices later. A manual installer run reopens the wizard with current values filled in; a silent auto-update does not.

Window settings include close to tray or quit, launch minimized, preferred monitor, and remembered size and position. If the chosen monitor is absent, DUDE-DevTools centers its window on the primary display. AI credentials use the existing OS-backed secure store. Appearance (theme, contrast mode, palette, density) is set in **Settings**; dark is the default.

Updates have three modes: automatic download, check and notify, or manual check. Installing a downloaded update always requires **Restart & Install**. Update readiness and collaboration participant changes have separate notification switches.

## Opening from Explorer

An Explorer launch starts DUDE-DevTools if necessary or forwards the path to the existing instance. Supported files open in their matching tools; `.js` and `.ts` open in JS Playground, and `.html` opens in HTML Preview. Imported code and HTML wait for **Run** or **Preview**. JS Playground shows a TypeScript compatibility note for `.ts`. Unreadable and unsupported paths show an error. Paths received during onboarding wait until setup is finished or skipped.

## Build and verification

From the repo root, `npm run electron:package` builds Angular, compiles Electron, builds the Device Agent and the Hub (`hub:stage`, `hub:installer`), and packages NSIS. `npm test` runs unit tests and `npm run test:e2e` runs browser end-to-end tests. Windows installer smoke checks should cover each preset, Custom, current-user/all-users scopes, cancellation, a manual reinstall, a silent update, uninstall, Explorer file and folder actions, default-app guidance, and restored window placement after a monitor is disconnected. Use a disposable Windows environment for installation tests.
