package expo.modules.dudedevtoolsalarms

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** The SQL is read-only and filters the same rows as the planner; the source files reach for no network, work-scheduling or foreground-service API. */
class ReplicaSqlTest {
  private val sql = listOf(ReplicaSql.REMINDERS, ReplicaSql.ACTIVE_CONTEXT, ReplicaSql.NOTIFY_PREFERENCES)

  @Test fun everyStatementIsASelect() {
    for (statement in sql) {
      assertTrue(statement.trimStart().startsWith("SELECT"))
      assertFalse(Regex("\\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|PRAGMA|ATTACH)\\b", RegexOption.IGNORE_CASE).containsMatchIn(statement))
    }
  }

  @Test fun theRemindersQueryExcludesVaultTrashedArchivedConflictedAndResolvedRows() {
    val q = ReplicaSql.REMINDERS
    for (clause in listOf("i.trashed_at IS NULL", "i.archived = 0", "i.conflict_of IS NULL", "i.type NOT LIKE 'vault%'", "r.withdrawn = 0", "r.state IN ('pending', 'snoozed')", "JOIN items i ON i.item_id = r.item_id")) assertTrue(clause, q.contains(clause))
    // Only the columns the plan needs: no title, no body.
    assertFalse(q.contains("title"))
    assertFalse(q.contains("doc"))
  }

  @Test fun theReplicaFileIsTheExpoSqliteOne() {
    assertEquals("dude-devtools-mobile.db", ReplicaSql.DATABASE_NAME)
    assertEquals("SQLite", ReplicaSql.DATABASE_DIRECTORY)
  }

  @Test fun noSourceFileUsesTheNetworkAJobOrAForegroundService() {
    val root = File("src/main/java/expo/modules/dudedevtoolsalarms")
    val files = root.listFiles { f -> f.name.endsWith(".kt") }!!
    assertTrue(files.size >= 10)
    val forbidden = Regex("okhttp|HttpURLConnection|java\\.net\\.|WorkManager|JobScheduler|startForeground|setAlarmClock|USE_EXACT_ALARM|Spike")
    for (file in files) {
      val code = file.readText().replace(Regex("/\\*[\\s\\S]*?\\*/"), "").replace(Regex("(?m)^\\s*//.*$"), "")
      assertFalse("${file.name} reaches for ${forbidden.find(code)?.value}", forbidden.containsMatchIn(code))
    }
  }
}
