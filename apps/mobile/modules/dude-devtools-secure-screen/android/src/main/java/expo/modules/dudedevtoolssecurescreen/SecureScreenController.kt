package expo.modules.dudedevtoolssecurescreen

/** The one window facility the controller needs. The Android adapter (`ActivityWindow`) flips `WindowManager.LayoutParams.FLAG_SECURE`; the JVM tests use a fake, so no Android class is loaded there. */
interface SecureWindow {
  fun setSecure(secure: Boolean)
  /** What the window carries now (read back from the window itself, never from what was asked). */
  fun isSecure(): Boolean
}

/**
 * Reference-counted `FLAG_SECURE` (32-SS5, Milestone 1042, PD-261). Every secure screen (a vault screen, the vault unlock prompt) is an OWNER with its own id; the flag is on while at least one owner is
 * registered and off when the last one leaves, so two nested secure screens never clear each other (a pushed vault screen acquires before the one below it releases). An owner id counts once however many
 * times it acquires, and releasing an id that is not registered changes nothing.
 *
 * The answer of `acquire` is FAIL CLOSED: it is true only when the window itself reports the flag after the call, and false when there is no window, the window refused, or the owner id is not acceptable. The
 * JavaScript side shows no vault content unless it got true. `reapply` is called when the activity comes back (a recreated activity has a NEW window without the flag).
 */
class SecureScreenController(private val windowProvider: () -> SecureWindow?) {
  private val owners = LinkedHashSet<String>()

  /** Registers `owner` and makes the window secure. True only when the window now carries the flag. */
  @Synchronized fun acquire(owner: String): Boolean {
    if (!validOwner(owner)) return false
    if (owner !in owners && owners.size >= MAX_OWNERS) return false
    owners.add(owner)
    return apply()
  }

  /** Unregisters `owner`; the flag is cleared when no owner is left. True when the window is in the state the remaining owners need (or there is no window to clear). */
  @Synchronized fun release(owner: String): Boolean {
    if (!owners.remove(owner)) return true
    return apply()
  }

  /** Puts the flag back after the activity was recreated or resumed. True when the window is in the state the registered owners need. */
  @Synchronized fun reapply(): Boolean = apply()

  /** Forgets every owner and clears the flag (the module is destroyed, for example a JavaScript reload; every screen acquires again when it mounts). */
  @Synchronized fun releaseAll() {
    owners.clear()
    apply()
  }

  @Synchronized fun ownerCount(): Int = owners.size

  private fun apply(): Boolean {
    val want = owners.isNotEmpty()
    val window = windowProvider() ?: return !want
    if (window.isSecure() != want) window.setSecure(want)
    return window.isSecure() == want
  }

  companion object {
    const val MAX_OWNERS = 32
    private val OWNER = Regex("[A-Za-z0-9:_.-]{1,64}")
    fun validOwner(owner: String): Boolean = OWNER.matches(owner)
  }
}
