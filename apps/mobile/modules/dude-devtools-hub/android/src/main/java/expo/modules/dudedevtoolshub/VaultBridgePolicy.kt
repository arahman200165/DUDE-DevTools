package expo.modules.dudedevtoolshub

/**
 * The foreground JSON bridge's policy for the vault screens (PD-177, Milestone 1088): the vault token (`dvt_`) goes to the vault routes and nowhere else, and the vault item routes take 8 MiB, because an
 * item holds 1 MiB of text (JSON escaping grows it) and a file chunk is 4 MiB as base64. A chunk also gets the upload chunk's long window. Every other path is [DeviceJsonPolicy].
 *
 * Capture and upload code must never reach the vault (PD-138): only [PinnedHubTransport.request] names this object; `capture/vault-guard.spec.ts` pins that.
 */
internal object VaultBridgePolicy : JsonPolicy {
  const val MAX_VAULT_JSON_BYTES = 8 * 1024 * 1024
  private const val VAULT_PATH_PREFIX = "/api/v1/savesphere/vault/"
  private val VAULT_ITEM_PATH = Regex("^/api/v1/savesphere/vault/items([/?].*)?$")
  private val VAULT_CHUNK_PATH = Regex("^/api/v1/savesphere/vault/items/[A-Za-z0-9_-]{1,64}/files/[A-Za-z0-9_-]{1,64}/chunks/[0-9]{1,9}$")
  private val VAULT_BEARER = Regex("^Bearer dvt_[A-Za-z0-9_-]{43}$")
  override fun limit(path: String): Int = if (VAULT_ITEM_PATH.matches(path)) MAX_VAULT_JSON_BYTES else DeviceJsonPolicy.limit(path)
  override fun bearerAllowed(path: String, value: String): Boolean = DeviceJsonPolicy.bearerAllowed(path, value) || (path.startsWith(VAULT_PATH_PREFIX) && VAULT_BEARER.matches(value))
  override fun longRunning(path: String): Boolean = VAULT_CHUNK_PATH.matches(path)
}
