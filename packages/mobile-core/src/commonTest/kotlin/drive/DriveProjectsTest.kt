package cool.linker.edit.core.drive

import io.ktor.client.request.bearerAuth
import io.ktor.client.request.get
import io.ktor.client.statement.readRawBytes
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.seconds
import kotlin.time.TimeSource
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext

/** The desktop's tree on a fake Drive, as tree.test.ts in apps/desktop/server/drive builds it. */
private class Tree(val google: FakeGoogle) {
    val root = google.add(ROOT_FOLDER, "root")

    fun folder(name: String, parent: String) = google.add(name, parent)

    fun file(name: String, parent: String, content: String = "{}") = google.add(name, parent, content.encodeToByteArray())

    fun collection(name: String, parent: String) = folder(name, parent).also {
        file("collection.json", it)
        file("SKILL.md", it)
    }

    fun project(name: String, parent: String) = folder(name, parent).also { file(PROJECT_FILE, it) }
}

class DriveProjectsTest {
    @Test
    fun findsTheProjectsInAllFourShapesAndOutsideAnyBrandAndOnlyThose() = runTest {
        val google = FakeGoogle()
        val drive = google.drive(google.signIn())
        val tree = Tree(google)
        val ferret = tree.collection("Ferret Media", tree.root)
        val reel = tree.project("Reel", ferret)
        tree.project("Episode 1", tree.collection("Podcast", ferret))
        val shorts = tree.collection("Shorts", ferret)
        tree.project("Short 1", shorts)
        val weekly = tree.collection("Weekly", shorts)
        tree.project("Week 1", weekly)
        tree.project("Loose", tree.root)

        // Never into a project, never deeper than a series' projects, and only under Linker-Edit/.
        tree.project("Old copy", tree.folder("media", reel))
        tree.project("Too deep", tree.folder("Extra", weekly))
        tree.project("Launch reel", "root")
        // A folder whose linker-edit.json went to the bin is no project; a project in the bin is none either.
        val binned = tree.folder("Binned", ferret)
        google.files.getValue(tree.file(PROJECT_FILE, binned)).trashed = true
        google.files.getValue(tree.project("Gone", ferret)).trashed = true

        val projects = drive.projects()
        assertEquals(
            listOf("Loose" to "", "Reel" to "Ferret Media", "Episode 1" to "Ferret Media/Podcast", "Short 1" to "Ferret Media/Shorts", "Week 1" to "Ferret Media/Shorts/Weekly"),
            projects.map { it.name to it.place.joinToString("/") },
        )
        val found = projects.single { it.name == "Reel" }
        assertEquals(reel, found.folderId)
        assertEquals(listOf(reel), found.projectFile.parents)
    }

    @Test
    fun hasNoProjectsBeforeLinkerEditPutAnythingOnDrive() = runTest {
        val google = FakeGoogle()
        assertEquals(emptyList(), google.drive(google.signIn()).projects())
    }

    @Test
    fun readsAProjectsLinkerEditJsonAndSkipsOneItDoesNotKnow() = runTest {
        val google = FakeGoogle()
        val drive = google.drive(google.signIn())
        val tree = Tree(google)
        val reel = tree.folder("Reel", tree.root)
        tree.file(
            PROJECT_FILE,
            reel,
            """{"version":1,"name":"Launch reel","kind":"video","resolve":{"kind":"local","name":"Launch","projectId":null},"icon":null,"drive":{"folderId":"$reel","accountId":"$FAKE_PERMISSION_ID"}}""",
        )
        tree.file(PROJECT_FILE, tree.folder("Old", tree.root), """{"version":1,"name":null,"resolve":null}""")
        tree.file(PROJECT_FILE, tree.folder("Poster", tree.root), """{"version":2,"name":"Poster","kind":"graphic","resolve":null}""")
        tree.file(PROJECT_FILE, tree.folder("Future", tree.root), """{"version":3,"name":"Future","kind":"video","resolve":null}""")
        tree.file(PROJECT_FILE, tree.folder("Hologram", tree.root), """{"version":1,"name":"Hologram","kind":"hologram"}""")
        tree.file(PROJECT_FILE, tree.folder("Broken", tree.root), "{")

        val read = drive.projects().associate { it.name to drive.readProject(it) }
        assertEquals(ProjectFile(1, "Launch reel", ProjectKind.VIDEO, ResolveLink("Launch"), DriveLink(reel, FAKE_PERMISSION_ID)), read["Reel"])
        assertEquals(ProjectFile(1, null, ProjectKind.SETUP), read["Old"])
        assertEquals(ProjectKind.GRAPHIC, read["Poster"]?.kind)
        assertNull(read["Future"])
        assertNull(read["Hologram"])
        assertNull(read["Broken"])
    }

    @Test
    fun plansTheDownloadsOfAProjectAtTheDesktopSyncsPaths() = runTest {
        val google = FakeGoogle()
        val auth = google.signIn()
        val drive = google.drive(auth)
        val project = google.add("Reel", "root")
        val bytes = { text: String -> text.encodeToByteArray() }
        google.add(PROJECT_FILE, project, bytes("{}"))
        google.add("AGENTS.md", project, bytes("# Reel"))
        google.add("Launch.drp", google.add("resolve", project), bytes("drp"))
        val media = google.add("media", project)
        // A Google document has no bytes, and takes no name from a clip.
        google.add("clip.mov", media, mimeType = "application/vnd.google-apps.document")
        val clip = google.add("clip.mov", media, bytes("first"))
        val second = google.add("clip.mov", media, bytes("second take"))
        google.files.getValue(google.add("old.mov", media, bytes("binned"))).trashed = true
        // Each computer's own state and the edit history stay off the iPad.
        google.add("threads.json", google.add(".linker-edit", project), bytes("{}"))
        google.add("HEAD", google.add(".git", project), bytes("ref"))

        val downloads = drive.downloads(project)
        assertEquals(
            listOf("AGENTS.md", PROJECT_FILE, "media/clip (2).mov", "media/clip.mov", "resolve/Launch.drp"),
            downloads.map { it.path },
        )
        assertEquals(Download(second, "media/clip (2).mov", 11, google.checksum(bytes("second take"))), downloads[2])
        assertEquals(clip, downloads[3].driveId)

        // The app downloads each one itself, from mediaUrl with the sign-in's token.
        val got = google.http.get(drive.mediaUrl(clip)) { bearerAuth(auth.token()) }.readRawBytes()
        assertContentEquals(bytes("first"), got)
    }

    // Perf, from the plan: a tree of 1,000 folders lists in under 5 seconds, the bar of the desktop's scan. The fake
    // Drive holds each answer back 200 ms, about a real Drive round trip, so the time is round trips.
    @Test
    fun listsATreeOfOverAThousandFoldersInAHandfulOfRoundTrips() = runTest(timeout = 60.seconds) {
        val latency = 200.milliseconds
        val google = FakeGoogle(latency)
        val drive = google.drive(google.signIn())
        val tree = Tree(google)
        var folders = 1
        fun counted(made: String) = made.also { folders += 1 }
        for (b in 0 until 4) {
            val brand = counted(tree.collection("Brand $b", tree.root))
            for (p in 0 until 5) counted(tree.project("Brand $b project $p", brand))
            for (s in 0 until 2) {
                val series = counted(tree.collection("Brand $b series $s", brand))
                for (p in 0 until 18) counted(tree.project("Brand $b series $s project $p", series))
            }
            for (u in 0 until 2) {
                val sub = counted(tree.collection("Brand $b sub $u", brand))
                for (p in 0 until 10) counted(tree.project("Brand $b sub $u project $p", sub))
                for (s in 0 until 5) {
                    val series = counted(tree.collection("Brand $b sub $u series $s", sub))
                    for (p in 0 until 18) counted(tree.project("Brand $b sub $u series $s project $p", series))
                }
            }
        }
        google.calls.clear()
        // Real time: the fake's latency is wall-clock time, not the test's virtual time.
        val (projects, elapsed) = withContext(Dispatchers.Default) {
            val started = TimeSource.Monotonic.markNow()
            drive.projects() to started.elapsedNow()
        }
        val searches = google.calls.count { it == "GET /drive/v3/files" }
        println("Listed $folders folders, ${projects.size} of them projects, in ${elapsed.inWholeMilliseconds} ms with $searches searches")
        assertTrue(folders > 1000)
        assertEquals(4 * (5 + 2 * 18 + 2 * (10 + 5 * 18)), projects.size)
        assertTrue(elapsed >= latency, "The fake's latency was skipped: $elapsed")
        assertTrue(elapsed < 5.seconds, "Listing took $elapsed")
    }
}
