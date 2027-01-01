# Security & Capability Disclosure

Generated from `packages/tool-registry/src/tools/<id>/<id>.manifest.ts` metadata by `scripts/generate-security-doc.mjs`
(DUDE_PRD.md §21 Phase 23 Items 7 & 13) — do not hand-edit the tables below; edit the source
manifests and run `npm run generate:registry`.

Every tool in DUDE-DevTools runs its transform entirely client-side unless a table below says otherwise.
"Verified" status and its cross-check/vector summary are defined in `ADDING_A_TOOL.md`'s
"Status & confidence tiers" section — a summary here is what was actually tested, not a
certification claim.

## High-Consequence Tool Matrix

Tools whose function is cryptography, authentication material, arbitrary code execution, secret
handling, or network scanning — the categories DUDE_PRD.md §21 Phase 23 calls out as needing a
stronger bar than "the UI appears to work" — plus HTTP requests that can change server state
(`remote-write`, added in Phase 27) and changes to local files (`filesystem-write`, added in
Phase 29 — always through the preview → confirm → journal/undo mutation engine).
Categories reserved for capabilities DUDE-DevTools does not ship yet (registry, system-config,
database-write) have no rows below until a tool claims them.

| Tool | Consequence class | Status |
| --- | --- | --- |
| [ACL Inspector](https://dudetools.top/tools/acl-inspector) | System Configuration | experimental — SDDL parse/format round-trips real Windows descriptors; the helper output was compared with Get-Acl and icacls on files, folders and registry keys. DACL edits were applied and undone through the helper on a temp folder (add an explicit (OI)(CI) entry, disable inheritance with convert, restore) and on HKCU\Software\DUDE-DevTools-Test, checked with icacls and Get-Acl, and the folder SDDL came back byte-identical after undo; the registry key differs only by the auto-inherit AI flag Windows sets on any DACL write. |
| [AES Encrypt / Decrypt](https://dudetools.top/tools/aes-encrypt-decrypt) | Crypto | verified — Decrypts AES-256-GCM/CBC ciphertext built independently by Node's OpenSSL-backed crypto module, not just its own round-trip. |
| [Asymmetric Key Generator](https://dudetools.top/tools/asymmetric-key-generator) | Crypto | verified — A generated RSA-2048 private key was independently loaded, signed, and verified by openssl, confirming standards-compliant PKCS#8 output. |
| [AWS Signature V4 Inspector](https://dudetools.top/tools/aws-sigv4-inspector) | Authentication | verified — Signature computation matches AWS's own documented worked example exactly, cross-checked independently via Node's crypto. |
| [Basic Auth Header Generator](https://dudetools.top/tools/basic-auth-generator) | Authentication | verified — decodeBasicAuthHeader(buildBasicAuthHeader(u, p)) recovers u/p exactly for any generated colon-free username and arbitrary password (fast-check property test). |
| [Batch Operations](https://dudetools.top/tools/batch-operations) | Filesystem Write | experimental |
| [Batch Rename](https://dudetools.top/tools/batch-rename) | Filesystem Write | experimental |
| [Batch Text Converter](https://dudetools.top/tools/batch-text-converter) | Filesystem Write | experimental |
| [Bearer Token Builder](https://dudetools.top/tools/bearer-token-builder) | Authentication | verified — Fuzz- and crosscheck-tested (fast-check) against an independently-written RFC 6750 §2.1 b64token grammar regex. |
| [Certificate Chain Viewer & Builder](https://dudetools.top/tools/certificate-chain-tools) | Crypto | verified — Chain validity for a real openssl-built leaf/intermediate/root chain matches openssl verify. |
| [ChaCha20-Poly1305 Encrypt / Decrypt](https://dudetools.top/tools/chacha20-poly1305) | Crypto | verified — Decrypts ChaCha20-Poly1305 ciphertext built independently by Node's OpenSSL-backed crypto module, not just @noble/ciphers agreeing with itself. |
| [TCP/HTTP Connectivity Tester](https://dudetools.top/tools/connectivity-tester) | Remote Write | experimental |
| [CSR Generator & Inspector](https://dudetools.top/tools/csr-generator-inspector) | Crypto | verified — Parses a real openssl-generated CSR, correctly extracting subject/key-size/signature validity that openssl req -text independently confirms. |
| [Directory Tree Generator](https://dudetools.top/tools/directory-tree-generator) | Filesystem Write | experimental |
| [Duplicate Files](https://dudetools.top/tools/duplicate-files) | Filesystem Write | experimental |
| [Environment Variables](https://dudetools.top/tools/environment-variables) | Registry | experimental |
| [File Lock Inspector](https://dudetools.top/tools/file-lock-inspector) | Process Management | experimental — Restart Manager listing was verified against a real process holding a file open with no sharing; the graceful release is bounded (cancel, then abandon) and reports applications that did not respond. The handle scan needs an elevated helper and was not exercised interactively. |
| [File Split & Join](https://dudetools.top/tools/file-split-join) | Filesystem Write | experimental |
| [Folder Size Analyzer](https://dudetools.top/tools/folder-size-analyzer) | Filesystem Write | experimental |
| [Hash Generator](https://dudetools.top/tools/hash) | Crypto | verified — Every one of the 15 supported algorithms is tested against its official published test vector, not just self round-trip. |
| [HMAC Generator](https://dudetools.top/tools/hmac-generator) | Crypto | verified — HMAC-SHA1/256/384/512 match RFC 4231's official test vectors exactly. |
| [HTML Preview](https://dudetools.top/tools/html-preview) | Code Execution | verified — Property-tested (fast-check) for core output shape and invariants. |
| [HTTP Digest Auth Helper](https://dudetools.top/tools/http-digest-auth-helper) | Authentication | verified — HA1/HA2/response computation matches RFC 2617's official worked example exactly. |
| [HTTPS Configuration Analyzer](https://dudetools.top/tools/https-config-analyzer) | Network Scanning | experimental |
| [Installed Software](https://dudetools.top/tools/installed-software) | System Configuration | experimental |
| [JavaScript Playground](https://dudetools.top/tools/js-playground) | Code Execution | verified — Property-tested (fast-check) for core output shape and invariants. |
| [JWKS → Public Keys](https://dudetools.top/tools/jwks-to-pem) | Crypto | verified — A JWK generated by Node's crypto module (not jose) converts to a PEM that Node's own createPublicKey re-imports to an identical modulus/exponent. |
| [JWKS Viewer](https://dudetools.top/tools/jwks-viewer) | Authentication | verified — Fuzz-tested with arbitrary text and arbitrary "keys" array entries (fast-check) -- never rejects/throws. |
| [JWT Debugger](https://dudetools.top/tools/jwt) | Authentication | verified — Fuzz-tested with arbitrary text and arbitrary three-segment tokens (fast-check) -- never throws on malformed input. |
| [JWT Claims Analyzer](https://dudetools.top/tools/jwt-claims-analyzer) | Authentication | verified — Fuzz-tested with arbitrary JSON-shaped header/payload (fast-check) -- caught and fixed a real crash on non-object header/payload input. |
| [JWT Expiration Visualizer](https://dudetools.top/tools/jwt-expiration-visualizer) | Authentication | verified — Fuzz-tested with arbitrary JSON-shaped payloads and arbitrary numeric iat/nbf/exp values (fast-check) -- never throws. |
| [JWT Signer](https://dudetools.top/tools/jwt-signer) | Authentication | verified — HS256 signature output matches a byte-for-byte independent recomputation with Node's crypto.createHmac. |
| [JWT Signature Verifier](https://dudetools.top/tools/jwt-verify) | Authentication | verified — Verifies a token signed by hand with Node's HMAC-SHA256, and rejects it when a single signature byte is flipped — not just a token jose signed and jose verified. |
| [Kubernetes Base64 Secret Encoder / Decoder](https://dudetools.top/tools/k8s-secret-base64) | Secret Management | verified — decodeSecretData(encodeSecretData(pairs)) recovers every value exactly for generated key/value arrays (fast-check property test), built on the already-verified base64 codec. |
| [kubeconfig Inspector](https://dudetools.top/tools/kubeconfig-inspector) | Authentication | verified — Fuzz-tested with arbitrary text (fast-check) -- never throws on malformed YAML. |
| [Network Diagnostic Bundle Export](https://dudetools.top/tools/network-diagnostic-bundle) | Network Scanning | experimental |
| [OAuth 2.0 Playground](https://dudetools.top/tools/oauth-playground) | Authentication | verified — Callback URL/device-response/token-response inspection is fuzz-tested with arbitrary text (fast-check) -- never throws. |
| [OAuth Scope Parser](https://dudetools.top/tools/oauth-scope-parser) | Authentication | verified — parseScopeString/buildScopeString round-trip and never-throws are checked with generated inputs (fast-check), not just hand-picked examples. |
| [OAuth Token Inspector](https://dudetools.top/tools/oauth-token-inspector) | Authentication | verified — Fuzz-tested with arbitrary text (fast-check) -- never throws; delegates JWT decoding to the already-verified JWT Debugger. |
| [OpenID Connect Discovery Document Inspector](https://dudetools.top/tools/oidc-discovery-inspector) | Authentication | verified — Checks against the official OIDC Discovery 1.0 field list and is fuzz-tested with arbitrary text/JSON (fast-check) -- never throws. |
| [PATH Editor](https://dudetools.top/tools/path-editor) | Registry | experimental |
| [PEM / DER Inspector & Converter](https://dudetools.top/tools/pem-der-inspector) | Crypto | verified — Parses the checked-in ISRG Root X1 certificate as PEM and DER with matching bytes and ASN.1 structure, cross-checked by Node X509Certificate; also checks Node-crypto-generated RSA/EC/Ed25519 PEM keys and fast-check fuzzing. |
| [PKCE Generator](https://dudetools.top/tools/pkce-generator) | Authentication | verified — S256 code_challenge computation matches RFC 7636 Appendix B's official worked example exactly. |
| [PKCE Verifier](https://dudetools.top/tools/pkce-verifier) | Authentication | verified — Verifier/challenge matching is checked against RFC 7636 Appendix B's official worked example. |
| [PKCS#12 / PFX Inspector](https://dudetools.top/tools/pkcs12-inspector) | Crypto | verified — Correctly extracts leaf/intermediate certs and friendlyName from a real openssl-generated .p12 using modern PBES2 encryption. |
| [Port → Process Lookup](https://dudetools.top/tools/port-process-lookup) | Process Management | experimental |
| [Port Scanner](https://dudetools.top/tools/port-scanner) | Network Scanning | experimental |
| [PowerShell Builder](https://dudetools.top/tools/powershell-builder) | Code Execution | experimental — Literal quoting is property-tested with fast-check and cross-checked against the PowerShell 7 parser (Parser::ParseInput) over thousands of generated commands. |
| [Process Diagnostic Bundle](https://dudetools.top/tools/process-diagnostic-bundle) | Process Management | experimental — Collection, the streamed minidump and the ZIP were verified end to end against a real spawned process and the real helper. Save-grant, identity-mismatch, cancel and staging-cleanup behaviour is unit tested in apps/desktop/sys-bundle.spec.ts. |
| [Process Viewer](https://dudetools.top/tools/process-viewer) | Process Management | experimental |
| [Python Playground](https://dudetools.top/tools/python-playground) | Code Execution | verified — Fuzz-tested the pure sandbox-event reducer for transcript and outcome shape. |
| [Registry Editor](https://dudetools.top/tools/registry-editor) | Registry | experimental |
| [Runtime Detector](https://dudetools.top/tools/runtime-detector) | Code Execution | experimental |
| [Scheduled Tasks](https://dudetools.top/tools/scheduled-tasks) | System Configuration | experimental |
| [Secret Detector](https://dudetools.top/tools/secret-detector) | Secret Management | verified — Fuzz-tested with generated text up to 5000 chars, asserting it never throws and never takes more than 500ms -- guards against regex catastrophic backtracking. |
| [Services Viewer](https://dudetools.top/tools/services-viewer) | System Configuration | experimental |
| [SSH Key Generator & Inspector](https://dudetools.top/tools/ssh-key-tools) | Crypto | verified — SHA256/MD5 fingerprints for Ed25519/RSA-2048/ECDSA-P256 keys matched byte-for-byte against real ssh-keygen output. |
| [Startup Programs](https://dudetools.top/tools/startup-programs) | System Configuration | experimental |
| [System Changes](https://dudetools.top/tools/system-changes) | Process Management | experimental |
| [System Changes](https://dudetools.top/tools/system-changes) | Registry | experimental |
| [System Changes](https://dudetools.top/tools/system-changes) | System Configuration | experimental |
| [Template Renderer](https://dudetools.top/tools/template-renderer) | Code Execution | verified — Fuzz-tested arbitrary template/context handling and valid JSON context embedding. |
| [TLS Connection Inspector](https://dudetools.top/tools/tls-inspector) | Secret Management | experimental |
| [TLS Connection Inspector](https://dudetools.top/tools/tls-inspector) | Authentication | experimental |
| [TLS Connection Inspector](https://dudetools.top/tools/tls-inspector) | Process Management | experimental |
| [Tree Search](https://dudetools.top/tools/tree-search) | Filesystem Write | experimental |
| [Windows Features](https://dudetools.top/tools/windows-features) | System Configuration | experimental |
| [X.509 Certificate Inspector](https://dudetools.top/tools/x509-certificate-inspector) | Crypto | verified — SHA-1/SHA-256 fingerprints for a real openssl-generated certificate matched exactly. |

## Network-Capable Tools

Every other tool processes data entirely locally and makes no network request.

| Tool | What it contacts |
| --- | --- |
| [Certificate Watch List](https://dudetools.top/tools/certificate-watch-list) | each watched host:port (one TLS handshake per check, on the schedule you set, while DUDE-DevTools is running) |
| [TCP/HTTP Connectivity Tester](https://dudetools.top/tools/connectivity-tester) | a TCP connection or HTTP(S) request to the target you enter |
| [Certificate Transparency Lookup](https://dudetools.top/tools/ct-lookup) | crt.sh (or a crt.sh-compatible endpoint you enter) for domain history; SCT decoding is local |
| [DNS Lookup](https://dudetools.top/tools/dns-lookup) | your system DNS servers, or a DNS, DoH, or DoT server you choose; CAA checks also query the parent names |
| [DNS Propagation Tester](https://dudetools.top/tools/dns-propagation) | Cloudflare (1.1.1.1), Google (8.8.8.8), Quad9 (9.9.9.9), your system DNS servers, and any custom resolvers you add |
| [DNSSEC Inspector](https://dudetools.top/tools/dnssec-inspector) | your system DNS servers, or a DNS, DoH, or DoT server you choose — queried for each zone from the root down (DS, DNSKEY, NS) |
| [Email Auth Inspector](https://dudetools.top/tools/email-auth-inspector) | your system DNS servers, or a DNS, DoH, or DoT server you choose — TXT/A/AAAA/MX lookups only; pasted headers stay on this machine |
| [Hostname Resolver](https://dudetools.top/tools/hostname-resolver) | the resolver configured in Windows |
| [HTTPS Configuration Analyzer](https://dudetools.top/tools/https-config-analyzer) | the host you enter: a TLS enumeration and handshake, http:// and https:// HEAD requests, and DNS lookups (CAA, HTTPS/SVCB) |
| [JWT Signature Verifier](https://dudetools.top/tools/jwt-verify) | JWKS / OIDC discovery |
| [Continuous Ping / Latency Graph](https://dudetools.top/tools/latency-monitor) | ICMP echo requests to the host you enter, for at most one hour |
| [Live Certificate Chain Fetcher](https://dudetools.top/tools/live-certificate-chain) | the host and port you enter (one TLS handshake to fetch the presented chain, with the SNI you choose) |
| [Advanced Markdown Workspace](https://dudetools.top/tools/markdown-workspace) | Link Checker: HEAD/GET per link, manual "Check links" button only |
| [MTU Discovery](https://dudetools.top/tools/mtu-discovery) | sized ICMP echo probes to the host you enter |
| [Network Diagnostic Bundle Export](https://dudetools.top/tools/network-diagnostic-bundle) | only the selected checks, against the one target you enter |
| [Package Metadata Inspector](https://dudetools.top/tools/package-metadata-inspector) | npm / PyPI / crates.io / NuGet registries |
| [Packet-Loss Measurement](https://dudetools.top/tools/packet-loss) | ICMP echo requests to the host you enter, at most 100 per run |
| [Ping](https://dudetools.top/tools/ping) | ICMP echo requests to the host you enter |
| [Port Scanner](https://dudetools.top/tools/port-scanner) | TCP/UDP probes to the reviewed hosts and ports, at most 1,024 per scan |
| [Public IP Detector](https://dudetools.top/tools/public-ip) | api.ipify.org (IPv4) and api6.ipify.org (IPv6) |
| [Reverse DNS Lookup](https://dudetools.top/tools/reverse-dns) | PTR query to the system resolver, or a DNS, DoH, or DoT server you choose |
| [Certificate Revocation Inspector](https://dudetools.top/tools/revocation-inspector) | the OCSP, CRL, and AIA URLs named inside the certificate (HTTP); optionally one TLS handshake to fetch the chain first |
| [Route Comparison](https://dudetools.top/tools/route-comparison) | hop-limited ICMP probes to the one or two hosts you enter |
| [STARTTLS Inspector](https://dudetools.top/tools/starttls-inspector) | the host and port you enter (a plaintext protocol negotiation, then a TLS handshake) |
| [TCP Port Tester](https://dudetools.top/tools/tcp-port-tester) | a TCP connection to the host and port you enter |
| [Text Inspector](https://dudetools.top/tools/text-inspector) | LanguageTool API |
| [TLS Connection Inspector](https://dudetools.top/tools/tls-inspector) | the host and port you enter (a live TLS handshake with the SNI you choose); the HTTP/3 tab reaches the same host over QUIC via the Chromium network stack |
| [Traceroute](https://dudetools.top/tools/traceroute) | hop-limited ICMP probes to the host you enter |
| [UDP Port Tester](https://dudetools.top/tools/udp-port-tester) | a UDP datagram to the host and port you enter |
| [WHOIS Lookup](https://dudetools.top/tools/whois-lookup) | IANA RDAP bootstrap and the RDAP server it names, or WHOIS over TCP 43 (whois.iana.org and its referral, or a custom server) |

## Native/Desktop-Privileged Tools

Tools that use a desktop-only native capability (Electron file/folder picker, native filesystem
access, the local LLM chat bridge, the collaboration server, or OS-keychain-backed storage) beyond the
browser sandbox.

| Tool | Native capability |
| --- | --- |
| [ACL Inspector](https://dudetools.top/tools/acl-inspector) | Native Windows system access; Native filesystem access; Native Windows system changes |
| [Batch Operations](https://dudetools.top/tools/batch-operations) | Native filesystem write |
| [Batch Rename](https://dudetools.top/tools/batch-rename) | Native filesystem access; Native filesystem write |
| [Batch Text Converter](https://dudetools.top/tools/batch-text-converter) | Native filesystem access; Native filesystem write |
| [Certificate Watch List](https://dudetools.top/tools/certificate-watch-list) | Native network diagnostics |
| [TCP/HTTP Connectivity Tester](https://dudetools.top/tools/connectivity-tester) | Native network diagnostics |
| [CSS Formatter / Minifier](https://dudetools.top/tools/css-formatter) | Desktop file/folder open |
| [CSV Viewer / Converter](https://dudetools.top/tools/csv-viewer) | Desktop file/folder open |
| [Certificate Transparency Lookup](https://dudetools.top/tools/ct-lookup) | Native network diagnostics |
| [Dependency Walker](https://dudetools.top/tools/dependency-walker) | Native Windows system access; Native filesystem access |
| [Device Info](https://dudetools.top/tools/device-info) | Native Windows system access |
| [Directory Diff](https://dudetools.top/tools/directory-diff) | Desktop file/folder open; Native filesystem access; File watching |
| [Directory Tree Generator](https://dudetools.top/tools/directory-tree-generator) | Native filesystem access; Native filesystem write |
| [DNS Lookup](https://dudetools.top/tools/dns-lookup) | Native network diagnostics |
| [DNS Propagation Tester](https://dudetools.top/tools/dns-propagation) | Native network diagnostics |
| [DNSSEC Inspector](https://dudetools.top/tools/dnssec-inspector) | Native network diagnostics |
| [Duplicate Files](https://dudetools.top/tools/duplicate-files) | Native filesystem access; Native filesystem write |
| [Email Auth Inspector](https://dudetools.top/tools/email-auth-inspector) | Native network diagnostics |
| [Environment Variables](https://dudetools.top/tools/environment-variables) | Native Windows system access; Native Windows system changes |
| [Event Log Viewer](https://dudetools.top/tools/event-log-viewer) | Native Windows system access; Native filesystem access |
| [File Lock Inspector](https://dudetools.top/tools/file-lock-inspector) | Native Windows system access; Native Windows system changes; Native filesystem access |
| [File Split & Join](https://dudetools.top/tools/file-split-join) | Native filesystem access; Native filesystem write |
| [Folder Size Analyzer](https://dudetools.top/tools/folder-size-analyzer) | Native filesystem access; Native filesystem write |
| [Git Repo Browser](https://dudetools.top/tools/git-diff) | Native filesystem access; File watching |
| [Hash Manifest & Snapshot](https://dudetools.top/tools/hash-manifest) | Native filesystem access |
| [Hostname Resolver](https://dudetools.top/tools/hostname-resolver) | Native network diagnostics |
| [HTML Preview](https://dudetools.top/tools/html-preview) | Desktop file/folder open |
| [HTTPS Configuration Analyzer](https://dudetools.top/tools/https-config-analyzer) | Native network diagnostics |
| [INI Formatter / Parser](https://dudetools.top/tools/ini-formatter) | Desktop file/folder open |
| [Installed Software](https://dudetools.top/tools/installed-software) | Native Windows system access; Native Windows system changes |
| [JavaScript Playground](https://dudetools.top/tools/js-playground) | Desktop file/folder open |
| [JSON Formatter](https://dudetools.top/tools/json) | Desktop file/folder open |
| [Large-File Streaming Inspector](https://dudetools.top/tools/large-file-inspector) | Native filesystem access; File watching |
| [Continuous Ping / Latency Graph](https://dudetools.top/tools/latency-monitor) | Native network diagnostics |
| [Live Certificate Chain Fetcher](https://dudetools.top/tools/live-certificate-chain) | Native network diagnostics |
| [Local Network Viewer](https://dudetools.top/tools/local-network) | Native network diagnostics |
| [Advanced Markdown Workspace](https://dudetools.top/tools/markdown-workspace) | Desktop file/folder open; Collaboration relay |
| [MTU Discovery](https://dudetools.top/tools/mtu-discovery) | Native network diagnostics |
| [Network Diagnostic Bundle Export](https://dudetools.top/tools/network-diagnostic-bundle) | Native network diagnostics |
| [Packet-Loss Measurement](https://dudetools.top/tools/packet-loss) | Native network diagnostics |
| [PATH Editor](https://dudetools.top/tools/path-editor) | Native Windows system access; Native Windows system changes |
| [Ping](https://dudetools.top/tools/ping) | Native network diagnostics |
| [Port → Process Lookup](https://dudetools.top/tools/port-process-lookup) | Native Windows system access; Native Windows system changes |
| [Port Scanner](https://dudetools.top/tools/port-scanner) | Native network diagnostics |
| [PowerShell Builder](https://dudetools.top/tools/powershell-builder) | Native Windows system access; Native Windows system changes |
| [Process Diagnostic Bundle](https://dudetools.top/tools/process-diagnostic-bundle) | Native Windows system access; Native filesystem access |
| [Process Viewer](https://dudetools.top/tools/process-viewer) | Native Windows system access; Native Windows system changes; Native filesystem access |
| [Public IP Detector](https://dudetools.top/tools/public-ip) | Native network diagnostics |
| [Regex Tester](https://dudetools.top/tools/regex) | Local LLM chat |
| [Registry Editor](https://dudetools.top/tools/registry-editor) | Native Windows system access; Native Windows system changes |
| [Reverse DNS Lookup](https://dudetools.top/tools/reverse-dns) | Native network diagnostics |
| [Certificate Revocation Inspector](https://dudetools.top/tools/revocation-inspector) | Native network diagnostics |
| [Route Comparison](https://dudetools.top/tools/route-comparison) | Native network diagnostics |
| [Runtime Detector](https://dudetools.top/tools/runtime-detector) | Native Windows system access |
| [Scheduled Tasks](https://dudetools.top/tools/scheduled-tasks) | Native Windows system access; Native Windows system changes |
| [Services Viewer](https://dudetools.top/tools/services-viewer) | Native Windows system access; Native Windows system changes |
| [SID & Account Resolver](https://dudetools.top/tools/sid-account-resolver) | Native Windows system access |
| [SQL Formatter / Minifier](https://dudetools.top/tools/sql-formatter-tool) | Desktop file/folder open |
| [STARTTLS Inspector](https://dudetools.top/tools/starttls-inspector) | Native network diagnostics |
| [Startup Programs](https://dudetools.top/tools/startup-programs) | Native Windows system access; Native Windows system changes |
| [System Changes](https://dudetools.top/tools/system-changes) | Native Windows system changes; Native Windows system access |
| [TCP Port Tester](https://dudetools.top/tools/tcp-port-tester) | Native network diagnostics |
| [Text Inspector](https://dudetools.top/tools/text-inspector) | Desktop file/folder open |
| [TLS Connection Inspector](https://dudetools.top/tools/tls-inspector) | Native network diagnostics |
| [TOML Formatter / Validator](https://dudetools.top/tools/toml-formatter) | Desktop file/folder open |
| [Traceroute](https://dudetools.top/tools/traceroute) | Native network diagnostics |
| [Tree Search](https://dudetools.top/tools/tree-search) | Native filesystem access; Native filesystem write |
| [UDP Port Tester](https://dudetools.top/tools/udp-port-tester) | Native network diagnostics |
| [Watched Folders & Change Timeline](https://dudetools.top/tools/watched-folders) | File watching; Native filesystem access |
| [WHOIS Lookup](https://dudetools.top/tools/whois-lookup) | Native network diagnostics |
| [Windows Features](https://dudetools.top/tools/windows-features) | Native Windows system access; Native Windows system changes |
| [XML Formatter](https://dudetools.top/tools/xml-formatter) | Desktop file/folder open |
| [YAML ↔ JSON Converter](https://dudetools.top/tools/yaml-json) | Desktop file/folder open |

## Network Listeners

Processes that accept inbound connections:

| Process | Binds | Notes |
| --- | --- | --- |
| Collaboration server (desktop, opt-in) | `0.0.0.0` | The LAN collaboration server is the deliberate exception to loopback-only binding in the desktop app. |
| DUDE-DevTools Hub service (self-hosted, separate install) | `127.0.0.1:47600` by default | HTTPS only, with a certificate whose SPKI hash enrolled devices pin (a built-in local CA by default for new Hubs; self-signed, imported or ACME otherwise). Binds `0.0.0.0` only when the owner enables LAN mode through the installer or an elevated CLI command, or in container mode, where it binds `0.0.0.0` inside the container and the host decides which ports are published. Its WebSockets (`/api/v1/realtime` and, from Phase 31J, `/api/v1/collab`) share this listener and authenticate before the upgrade; no other port is opened. When the owner turns on the managed Cloudflare Tunnel (32-SS1, Windows only, elevated command), the Hub also supervises a hash-pinned `cloudflared` child that makes outbound connections to Cloudflare and listens only on a loopback metrics port; the Hub itself then stays on loopback and Cloudflare terminates TLS for the owner's domain. When the owner configures Google sign-in (32-SS1, `hub.json` `oidc` block plus a client secret in the Hub secret store), the Hub itself makes outbound HTTPS requests to exactly `accounts.google.com`, `oauth2.googleapis.com` and `www.googleapis.com` (discovery, signing keys and the token exchange); no other outbound host, no redirect to another host, and nothing is contacted while the block is absent. When the owner connects a Google Drive backup destination (32-SS1, Milestone 856, elevated commands), the Hub also makes outbound HTTPS requests to exactly `oauth2.googleapis.com` (the token exchange, refresh and revocation) and `www.googleapis.com` (the Drive API, under the narrow `drive.file` scope: only the one folder it created), and its `/api/v1/backup/drive/callback` accepts Google's redirect only while a connect is waiting; no other outbound host, no redirect to another host, and nothing is contacted while no Drive destination is configured. When the owner connects a OneDrive backup destination (32-SS1, Milestone 857, elevated commands), the Hub also makes outbound HTTPS requests to exactly `login.microsoftonline.com` (the token exchange and refresh) and `graph.microsoft.com` (Microsoft Graph, under the narrow `Files.ReadWrite.AppFolder` scope: only the one folder it created inside its own app folder), plus the short-lived pre-authenticated upload and download addresses Graph hands back on Microsoft's own file hosts (https only, a fixed host-suffix allowlist, never an IP literal, no credential sent to them), and its `/api/v1/backup/onedrive/callback` accepts Microsoft's redirect only while a connect is waiting; no other outbound host, no redirect to another host, and nothing is contacted while no OneDrive destination is configured. When the owner adds an Anthropic provider and its API key for SaveSphere's AI features (32-SS5, Milestone 1026, PD-253), the Hub also makes outbound HTTPS requests to exactly `api.anthropic.com:443` (the Messages API, with the key only in an `x-api-key` header) through a fetch that refuses every other host, every redirect and every non-https address; a call also needs an enabled task and a nonzero monthly spend cap, and nothing is contacted otherwise. A local OpenAI-compatible endpoint the owner enters (Ollama, LM Studio) is reached only at a loopback or private LAN address that the Hub resolves and pins at connect time (no redirect, a response size cap, a timeout), unless the owner confirmed that named host in a two-step confirmation; metadata, unspecified and multicast addresses are never allowed. When the owner installs the on-host embedding model (32-SS5, Milestone 1028, PD-255, an owner step-up action, never automatic), the Hub downloads exactly two commit-pinned, SHA-256-verified files (the int8 bge-small-en-v1.5 ONNX model and its tokenizer) from `huggingface.co` and its content-delivery hosts (`cdn-lfs.huggingface.co`, `cdn-lfs.hf.co`, the regional `cdn-lfs-*.hf.co` hosts, `cas-bridge.xethub.hf.co`, `transfer.xethub.hf.co`, `transfer.xethub-eu.hf.co`, `us.aws.cdn.hf.co`, `us.gcp.cdn.hf.co`), over https on port 443 only, following at most four redirects that are each re-checked against that list, with no credential or cookie, and refusing a file that fails its hash; this list is separate from the AI provider allowlist, which is unchanged. The embedding itself runs on the host and sends no passage anywhere; The official Linux (Docker) build of `onnxruntime-node` uploads telemetry by default, so the Hub sets `ORT_DISABLE_TELEMETRY=1` before it loads the runtime, and the CI job `ort-telemetry` runs the image's embedding worker under a packet capture and fails on any network traffic. |

DUDE-DevTools does not operate a Hub; every Hub is run and owned by the user.

## Web Capability Matrix

Every tool not listed here behaves identically on the web companion and the desktop app.

| Tool | Desktop capability | On the web | What desktop adds |
| --- | --- | --- | --- |
| [ACL Inspector](https://dudetools.top/tools/acl-inspector) | Native filesystem access | Desktop-only feature | uses a native picker to grant a file or folder for ACL inspection and editing |
| [ACL Inspector](https://dudetools.top/tools/acl-inspector) | Native Windows system access | Desktop-only feature | reads security descriptors for native file, folder and registry targets |
| [ACL Inspector](https://dudetools.top/tools/acl-inspector) | Native Windows system changes | Desktop-only feature | edits the DACL of one file, folder or registry key through the desktop system mutation engine (never the owner or audit rules) |
| [Batch Operations](https://dudetools.top/tools/batch-operations) | Native filesystem write | Desktop-only feature | undoes journaled file changes through the desktop mutation engine |
| [Batch Rename](https://dudetools.top/tools/batch-rename) | Native filesystem access | Desktop-only feature | lists real folders in the desktop fs worker |
| [Batch Rename](https://dudetools.top/tools/batch-rename) | Native filesystem write | Desktop-only feature | renames only through a previewed, journaled, undoable plan |
| [Batch Text Converter](https://dudetools.top/tools/batch-text-converter) | Native filesystem access | Desktop-only feature | reads real folders and re-encodes with iconv-lite in the desktop fs worker |
| [Batch Text Converter](https://dudetools.top/tools/batch-text-converter) | Native filesystem write | Desktop-only feature | rewrites files only through a previewed, loss-checked, undoable plan |
| [Certificate Watch List](https://dudetools.top/tools/certificate-watch-list) | Native network diagnostics | Desktop-only feature | runs live checks through the Windows desktop network bridge |
| [TCP/HTTP Connectivity Tester](https://dudetools.top/tools/connectivity-tester) | Native network diagnostics | Desktop-only feature | runs live checks through the Windows desktop network bridge |
| [Certificate Transparency Lookup](https://dudetools.top/tools/ct-lookup) | Native network diagnostics | Desktop-only feature | runs live checks through the Windows desktop network bridge |
| [Dependency Walker](https://dudetools.top/tools/dependency-walker) | Native filesystem access | Desktop-only feature | opens the selected executable through the desktop file picker |
| [Dependency Walker](https://dudetools.top/tools/dependency-walker) | Native Windows system access | Desktop-only feature | resolves Windows DLL dependencies using live operating-system search context in Desktop DUDE-DevTools |
| [Device Info](https://dudetools.top/tools/device-info) | Native Windows system access | Works — weaker browser fallback | adds operating system, CPU and memory facts in Desktop DUDE-DevTools; the web companion reports browser facts only |
| [Directory Diff](https://dudetools.top/tools/directory-diff) | File watching | Desktop-only feature | optionally rescans open folders when their contents change |
| [Directory Diff](https://dudetools.top/tools/directory-diff) | Native filesystem access | Works — weaker browser fallback | compares real folders on disk, not zipped/pasted file lists |
| [Directory Tree Generator](https://dudetools.top/tools/directory-tree-generator) | Native filesystem access | Desktop-only feature | walks real folders on disk in the desktop fs worker |
| [Directory Tree Generator](https://dudetools.top/tools/directory-tree-generator) | Native filesystem write | Desktop-only feature | writes the generated tree into the folder only through a previewed, confirmed plan |
| [DNS Lookup](https://dudetools.top/tools/dns-lookup) | Native network diagnostics | Desktop-only feature | runs live checks through the Windows desktop network bridge |
| [DNS Propagation Tester](https://dudetools.top/tools/dns-propagation) | Native network diagnostics | Desktop-only feature | runs live checks through the Windows desktop network bridge |
| [DNSSEC Inspector](https://dudetools.top/tools/dnssec-inspector) | Native network diagnostics | Desktop-only feature | runs live checks through the Windows desktop network bridge |
| [Duplicate Files](https://dudetools.top/tools/duplicate-files) | Native filesystem access | Desktop-only feature | scans and hashes real folders and drives in the desktop fs worker |
| [Duplicate Files](https://dudetools.top/tools/duplicate-files) | Native filesystem write | Desktop-only feature | moves selected extra copies to the Recycle Bin through a previewed, journaled plan |
| [Email Auth Inspector](https://dudetools.top/tools/email-auth-inspector) | Native network diagnostics | Desktop-only feature | runs live checks through the Windows desktop network bridge |
| [Environment Variables](https://dudetools.top/tools/environment-variables) | Native Windows system access | Desktop-only feature | reads the user, machine and volatile environment from the registry through the desktop system helper |
| [Environment Variables](https://dudetools.top/tools/environment-variables) | Native Windows system changes | Desktop-only feature | adds, edits and deletes environment variables through the desktop system mutation engine |
| [Event Log Viewer](https://dudetools.top/tools/event-log-viewer) | Native filesystem access | Desktop-only feature | grants the .evtx file you choose to open |
| [Event Log Viewer](https://dudetools.top/tools/event-log-viewer) | Native Windows system access | Desktop-only feature | reads event log channels and events through the desktop system helper |
| [File Lock Inspector](https://dudetools.top/tools/file-lock-inspector) | Native filesystem access | Desktop-only feature | uses a native picker to grant the file or folder to inspect |
| [File Lock Inspector](https://dudetools.top/tools/file-lock-inspector) | Native Windows system access | Desktop-only feature | lists lock owners through Restart Manager and, when elevated, scans process handles through the desktop system helper |
| [File Lock Inspector](https://dudetools.top/tools/file-lock-inspector) | Native Windows system changes | Desktop-only feature | releases a lock through a graceful Restart Manager shutdown or restart, or ends the owner process, via the desktop system mutation engine |
| [File Split & Join](https://dudetools.top/tools/file-split-join) | Native filesystem access | Desktop-only feature | reads real files and part folders in the desktop fs worker |
| [File Split & Join](https://dudetools.top/tools/file-split-join) | Native filesystem write | Desktop-only feature | writes parts and joined files only through a previewed, verified, journaled plan |
| [Folder Size Analyzer](https://dudetools.top/tools/folder-size-analyzer) | Native filesystem access | Desktop-only feature | scans real folders and drives in the desktop fs worker |
| [Folder Size Analyzer](https://dudetools.top/tools/folder-size-analyzer) | Native filesystem write | Desktop-only feature | moves selected items to the Recycle Bin through a previewed, journaled plan |
| [Git Repo Browser](https://dudetools.top/tools/git-diff) | File watching | Desktop-only feature | optionally refreshes the worktree and git metadata when they change |
| [Git Repo Browser](https://dudetools.top/tools/git-diff) | Native filesystem access | Works — weaker browser fallback | reads a real .git directory on disk, no upload/zip step |
| [Hash Manifest & Snapshot](https://dudetools.top/tools/hash-manifest) | Native filesystem access | Desktop-only feature | streams and hashes whole folders in the desktop fs worker |
| [Hostname Resolver](https://dudetools.top/tools/hostname-resolver) | Native network diagnostics | Desktop-only feature | runs live checks through the Windows desktop network bridge |
| [HTTPS Configuration Analyzer](https://dudetools.top/tools/https-config-analyzer) | Native network diagnostics | Desktop-only feature | runs live checks through the Windows desktop network bridge |
| [Installed Software](https://dudetools.top/tools/installed-software) | Native Windows system access | Desktop-only feature | reads uninstall registry entries and installed Appx packages on Windows |
| [Installed Software](https://dudetools.top/tools/installed-software) | Native Windows system changes | Desktop-only feature | launches a registered interactive vendor uninstaller after a reviewed no-undo system plan |
| [Large-File Streaming Inspector](https://dudetools.top/tools/large-file-inspector) | File watching | Desktop-only feature | follows a growing file (tail -f) |
| [Large-File Streaming Inspector](https://dudetools.top/tools/large-file-inspector) | Native filesystem access | Desktop-only feature | reads byte ranges and streams search over files of any size on disk |
| [Continuous Ping / Latency Graph](https://dudetools.top/tools/latency-monitor) | Native network diagnostics | Desktop-only feature | runs live checks through the Windows desktop network bridge |
| [Live Certificate Chain Fetcher](https://dudetools.top/tools/live-certificate-chain) | Native network diagnostics | Desktop-only feature | runs live checks through the Windows desktop network bridge |
| [Local Network Viewer](https://dudetools.top/tools/local-network) | Native network diagnostics | Desktop-only feature | runs live checks through the Windows desktop network bridge |
| [Advanced Markdown Workspace](https://dudetools.top/tools/markdown-workspace) | Collaboration relay | Desktop-only feature | collaborate across networks via a self-hosted relay |
| [MTU Discovery](https://dudetools.top/tools/mtu-discovery) | Native network diagnostics | Desktop-only feature | runs live checks through the Windows desktop network bridge |
| [Network Diagnostic Bundle Export](https://dudetools.top/tools/network-diagnostic-bundle) | Native network diagnostics | Desktop-only feature | runs live checks through the Windows desktop network bridge |
| [Packet-Loss Measurement](https://dudetools.top/tools/packet-loss) | Native network diagnostics | Desktop-only feature | runs live checks through the Windows desktop network bridge |
| [PATH Editor](https://dudetools.top/tools/path-editor) | Native Windows system access | Desktop-only feature | reads the PATH from the registry and checks its directories through the desktop system helper |
| [PATH Editor](https://dudetools.top/tools/path-editor) | Native Windows system changes | Desktop-only feature | saves the user or machine PATH through the desktop system mutation engine |
| [Ping](https://dudetools.top/tools/ping) | Native network diagnostics | Desktop-only feature | runs live checks through the Windows desktop network bridge |
| [Port → Process Lookup](https://dudetools.top/tools/port-process-lookup) | Native Windows system access | Desktop-only feature | reads the TCP and UDP socket tables and running processes through the desktop system helper |
| [Port → Process Lookup](https://dudetools.top/tools/port-process-lookup) | Native Windows system changes | Desktop-only feature | ends the process that owns a port through the desktop system mutation engine |
| [Port Scanner](https://dudetools.top/tools/port-scanner) | Native network diagnostics | Desktop-only feature | runs live checks through the Windows desktop network bridge |
| [PowerShell Builder](https://dudetools.top/tools/powershell-builder) | Native Windows system access | Desktop-only feature | reads the PowerShell 7 cmdlet catalog (Get-Command metadata) in Desktop DUDE-DevTools |
| [PowerShell Builder](https://dudetools.top/tools/powershell-builder) | Native Windows system changes | Desktop-only feature | runs a reviewed PowerShell script (which may change anything the account can) after a previewed, single-use confirmation in Desktop DUDE-DevTools |
| [Process Diagnostic Bundle](https://dudetools.top/tools/process-diagnostic-bundle) | Native filesystem access | Desktop-only feature | the native save dialog grants the one ZIP file the bundle is written to |
| [Process Diagnostic Bundle](https://dudetools.top/tools/process-diagnostic-bundle) | Native Windows system access | Desktop-only feature | reads the process, its Event Log entries and a minidump through the desktop system helper, then writes the ZIP from the main process |
| [Process Viewer](https://dudetools.top/tools/process-viewer) | Native filesystem access | Desktop-only feature | grants the folder a crash dump is written into |
| [Process Viewer](https://dudetools.top/tools/process-viewer) | Native Windows system access | Desktop-only feature | reads running processes and their details through the desktop system helper |
| [Process Viewer](https://dudetools.top/tools/process-viewer) | Native Windows system changes | Desktop-only feature | ends, restarts, suspends, reprioritises and dumps processes through the desktop system mutation engine |
| [Public IP Detector](https://dudetools.top/tools/public-ip) | Native network diagnostics | Desktop-only feature | runs live checks through the Windows desktop network bridge |
| [Regex Tester](https://dudetools.top/tools/regex) | Local LLM chat | Desktop-only feature | AI-assisted explain/generate via the desktop LLM bridge to your own endpoint, no cloud key required |
| [Registry Editor](https://dudetools.top/tools/registry-editor) | Native Windows system access | Desktop-only feature | enumerates, searches and exports registry keys through the desktop system helper |
| [Registry Editor](https://dudetools.top/tools/registry-editor) | Native Windows system changes | Desktop-only feature | creates keys and sets or deletes values through the desktop system mutation engine |
| [Reverse DNS Lookup](https://dudetools.top/tools/reverse-dns) | Native network diagnostics | Desktop-only feature | runs live checks through the Windows desktop network bridge |
| [Certificate Revocation Inspector](https://dudetools.top/tools/revocation-inspector) | Native network diagnostics | Desktop-only feature | runs live checks through the Windows desktop network bridge |
| [Route Comparison](https://dudetools.top/tools/route-comparison) | Native network diagnostics | Desktop-only feature | runs live checks through the Windows desktop network bridge |
| [Runtime Detector](https://dudetools.top/tools/runtime-detector) | Native Windows system access | Desktop-only feature | reads PATH, registry install keys and executable file versions through the desktop system helper; the optional version probe runs discovered programs on an explicit, previewed action |
| [Scheduled Tasks](https://dudetools.top/tools/scheduled-tasks) | Native Windows system access | Desktop-only feature | reads scheduled tasks through a fixed PowerShell 7 script in the desktop app |
| [Scheduled Tasks](https://dudetools.top/tools/scheduled-tasks) | Native Windows system changes | Desktop-only feature | enables or disables tasks through the desktop system mutation engine |
| [Services Viewer](https://dudetools.top/tools/services-viewer) | Native Windows system access | Desktop-only feature | lists services and reads their configuration and dependencies through the desktop system helper |
| [Services Viewer](https://dudetools.top/tools/services-viewer) | Native Windows system changes | Desktop-only feature | starts, stops, restarts and reconfigures services through the desktop system mutation engine |
| [SID & Account Resolver](https://dudetools.top/tools/sid-account-resolver) | Native Windows system access | Desktop-only feature | resolves Windows SIDs and reads the current token, local accounts, groups and user profiles on Desktop DUDE-DevTools |
| [STARTTLS Inspector](https://dudetools.top/tools/starttls-inspector) | Native network diagnostics | Desktop-only feature | runs live checks through the Windows desktop network bridge |
| [Startup Programs](https://dudetools.top/tools/startup-programs) | Native Windows system access | Desktop-only feature | inspects local Windows startup registrations through the desktop system helper |
| [Startup Programs](https://dudetools.top/tools/startup-programs) | Native Windows system changes | Desktop-only feature | changes supported StartupApproved states through the desktop system mutation engine |
| [System Changes](https://dudetools.top/tools/system-changes) | Native Windows system access | Desktop-only feature | manages the local snapshot library used by the environment, PATH and registry diffs |
| [System Changes](https://dudetools.top/tools/system-changes) | Native Windows system changes | Desktop-only feature | undoes journaled Windows system changes through the desktop system mutation engine |
| [TCP Port Tester](https://dudetools.top/tools/tcp-port-tester) | Native network diagnostics | Desktop-only feature | runs live checks through the Windows desktop network bridge |
| [TLS Connection Inspector](https://dudetools.top/tools/tls-inspector) | Native network diagnostics | Desktop-only feature | runs live checks through the Windows desktop network bridge |
| [Traceroute](https://dudetools.top/tools/traceroute) | Native network diagnostics | Desktop-only feature | runs live checks through the Windows desktop network bridge |
| [Tree Search](https://dudetools.top/tools/tree-search) | Native filesystem access | Desktop-only feature | searches real folders in the desktop fs worker |
| [Tree Search](https://dudetools.top/tools/tree-search) | Native filesystem write | Desktop-only feature | replaces across files only through a previewed, per-hunk, journaled plan |
| [UDP Port Tester](https://dudetools.top/tools/udp-port-tester) | Native network diagnostics | Desktop-only feature | runs live checks through the Windows desktop network bridge |
| [Watched Folders & Change Timeline](https://dudetools.top/tools/watched-folders) | File watching | Desktop-only feature | watches remembered folders in the desktop main process, including while hidden to the tray |
| [Watched Folders & Change Timeline](https://dudetools.top/tools/watched-folders) | Native filesystem access | Desktop-only feature | picks and remembers the folders to watch |
| [WHOIS Lookup](https://dudetools.top/tools/whois-lookup) | Native network diagnostics | Desktop-only feature | runs live checks through the Windows desktop network bridge |
| [Windows Features](https://dudetools.top/tools/windows-features) | Native Windows system access | Desktop-only feature | reads Windows optional features and capabilities through PowerShell 7 in Desktop DUDE-DevTools |
| [Windows Features](https://dudetools.top/tools/windows-features) | Native Windows system changes | Desktop-only feature | enables or disables optional features through the previewed desktop system mutation engine |

Optional runtimes are cached on demand by the web service worker the first time the tool needs
them (never prefetched), and ship locally inside the desktop app.

| Tool | Optional runtime |
| --- | --- |
| [Python Playground](https://dudetools.top/tools/python-playground) | Pyodide (Python/WASM) |
| [SQLite File Viewer](https://dudetools.top/tools/sqlite-viewer) | sql.js (SQLite/WASM) |
| [Template Renderer](https://dudetools.top/tools/template-renderer) | EJS template engine |
| [XML Schema / XSD Validator](https://dudetools.top/tools/xml-xsd-validator) | xmllint (libxml2/WASM) |
