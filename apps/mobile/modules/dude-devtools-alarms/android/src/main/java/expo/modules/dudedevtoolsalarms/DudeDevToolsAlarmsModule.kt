package expo.modules.dudedevtoolsalarms

import android.content.Intent
import android.net.Uri
import android.os.Build
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import org.json.JSONArray
import java.time.Instant

/**
 * What JavaScript may ask of the local alarms (PD-260, PD-290). **Only ids, instants, kind words and counts cross the bridge**, never a title, text or property. JavaScript computes the plan from the
 * replica with the portable rules and hands over a bounded list; the module arms it, remembers the owner's exact-timing choice, counts notifications the system refused, and reports a status. The notification
 * permission is asked from JavaScript in context (`PermissionsAndroid`), never here and never at launch. Nothing here touches the network.
 */
class DudeDevToolsAlarmsModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("DudeDevToolsAlarms")
    Events("onOpenRequest")
    OnCreate { OpenRequests.onRequest = { sendEvent("onOpenRequest", mapOf<String, Any?>()) } }
    OnDestroy { OpenRequests.onRequest = null }

    /** `entries` is a JSON array of `{id, at}` (ISO instants), at most 64 are used; `nudges` of `{id, at, kind, count, itemId}`, at most 24. Replaces the armed set; returns what was armed and the tier. */
    Function("arm") { entries: String, exactOptIn: Boolean, nudges: String ->
      val context = appContext.reactContext ?: throw IllegalStateException("no context")
      val state = ReminderRuntime.state(context)
      state.exactOptIn = exactOptIn
      val scheduler = ReminderRuntime.scheduler(context)
      val items = parseEntries(entries)
      val wanted = parseNudges(nudges)
      val previous = state.armed().map { it.id } + state.nudges().map { it.id }
      val summary = scheduler.arm(items + wanted.map { ArmItem(it.id, it.atMs) }, exactOptIn, previous)
      state.setArmed(items)
      state.setNudges(wanted)
      mapOf("armed" to summary.armed, "exact" to summary.exact, "inexact" to summary.inexact, "fellBack" to summary.fellBack, "tier" to summary.tier.name.lowercase())
    }

    Function("status") {
      val context = appContext.reactContext ?: throw IllegalStateException("no context")
      val state = ReminderRuntime.state(context)
      val scheduler = ReminderRuntime.scheduler(context)
      mapOf(
        "sdk" to Build.VERSION.SDK_INT,
        "notificationsAllowed" to ReminderNotifier(context).notificationsAllowed(),
        "exactAvailable" to scheduler.exactAvailable(),
        "exactOptIn" to state.exactOptIn,
        "tier" to scheduler.tierFor(state.exactOptIn).name.lowercase(),
        "armedCount" to state.armed().size,
        "deniedCount" to state.deniedCount,
      )
    }

    Function("resetDeniedCount") { appContext.reactContext?.let { ReminderRuntime.state(it).resetDenied() } }

    /** Opens the system "Alarms & reminders" screen of this app (SDK 31 and later); the owner grants it there, the app never grants itself. */
    Function("openExactAlarmSettings") {
      val context = appContext.reactContext ?: return@Function false
      if (Build.VERSION.SDK_INT < 31) return@Function false
      context.startActivity(Intent(android.provider.Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM, Uri.parse("package:${context.packageName}")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
      true
    }

    /** Removes the reminder notification (the app is open and shows the same reminders). */
    Function("clearNotification") { appContext.reactContext?.let { ReminderNotifier(it).clear() } }

    /** Returns and clears the pending notification deep link (a validated path), or null. */
    Function("takeOpenRequest") { OpenRequests.take() }
  }

  private fun parseNudges(json: String): List<NudgeItem> {
    val array = JSONArray(json)
    val out = ArrayList<NudgeItem>()
    for (index in 0 until minOf(array.length(), NudgeItem.CAP)) {
      val entry = array.getJSONObject(index)
      val id = entry.getString("id")
      val kind = entry.getString("kind")
      val count = entry.getInt("count")
      if (id.isEmpty() || id.length > 128 || kind !in NudgeItem.KINDS || count < 1) continue
      val at = try { Instant.parse(entry.getString("at")).toEpochMilli() } catch (_: Exception) { continue }
      val itemId = if (entry.isNull("itemId")) null else entry.getString("itemId").takeIf { NotifyDeepLink.isId(it) }
      out.add(NudgeItem(id, at, kind, NotifyText.clamp(count.toLong()), itemId))
    }
    return out
  }

  private fun parseEntries(json: String): List<ArmItem> {
    val array = JSONArray(json)
    val out = ArrayList<ArmItem>()
    for (index in 0 until minOf(array.length(), ReminderPlanner.ARM_CAP)) {
      val entry = array.getJSONObject(index)
      val id = entry.getString("id")
      if (id.isEmpty() || id.length > 128) continue
      val at = try { Instant.parse(entry.getString("at")).toEpochMilli() } catch (_: Exception) { continue }
      out.add(ArmItem(id, at))
    }
    return out
  }
}
