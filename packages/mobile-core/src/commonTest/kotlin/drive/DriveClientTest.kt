package cool.linker.edit.core.drive

import kotlin.random.Random
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNull
import kotlin.time.Duration
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.test.runTest
import kotlinx.io.buffered
import kotlinx.io.files.Path
import kotlinx.io.files.SystemFileSystem
import kotlinx.io.files.SystemTemporaryDirectory

/** A file with these bytes in a folder of its own. */
fun tempFile(bytes: ByteArray): String {
    val dir = Path(SystemTemporaryDirectory, "linker-edit-drive-${Random.nextLong().toULong()}")
    SystemFileSystem.createDirectories(dir)
    val file = Path(dir, "clip.mov")
    SystemFileSystem.sink(file).buffered().use { it.write(bytes) }
    return file.toString()
}

class DriveClientTest {
    private val google = FakeGoogle()

    private class Stop : Exception()

    @Test
    fun pagesThroughASearch() = runTest {
        val drive = google.drive(google.signIn())
        val folder = google.add("Big", "root")
        repeat(1234) { google.add("clip $it.mov", folder, byteArrayOf(it.toByte())) }
        google.calls.clear()

        val files = drive.list("'$folder' in parents and trashed = false")
        assertEquals((0 until 1234).map { "clip $it.mov" }, files.map { it.name })
        assertEquals(2, google.calls.count { it == "GET /drive/v3/files" })
        assertEquals(1L, files[5].size)
        assertEquals(google.checksum(byteArrayOf(5)), files[5].md5)
        val big = drive.get(folder)
        assertNull(big.md5)
        assertNull(big.size)
    }

    @Test
    fun asksForANewerTokenOnceWhenDriveTurnsOneAway() = runTest {
        val auth = google.signIn()
        val drive = google.drive(auth)
        val folder = google.add("Reel", "root")
        google.outages += 401 to null
        assertEquals("Reel", drive.get(folder).name)
        assertEquals(2, google.calls.count { it == "POST /token" })

        google.outages += listOf(401 to null, 401 to null)
        assertEquals(401, assertFailsWith<DriveException> { drive.get(folder) }.status)
        assertEquals(3, google.calls.count { it == "POST /token" })
    }

    @Test
    fun backsOffOnRateLimitsAndServerErrorsCappedAndNotOnOtherRefusals() = runTest {
        val auth = google.signIn()
        val folder = google.add("Reel", "root")

        val limited = mutableListOf<Duration>()
        google.outages += listOf(429 to null, 403 to "userRateLimitExceeded", 503 to "backendError")
        assertEquals("Reel", google.drive(auth, limited).get(folder).name)
        assertEquals(listOf(1, 2, 4).map { it.seconds }, limited)

        val refused = mutableListOf<Duration>()
        google.outages += 403 to "insufficientFilePermissions"
        val error = assertFailsWith<DriveException> { google.drive(auth, refused).get(folder) }
        assertEquals(403, error.status)
        assertEquals("insufficientFilePermissions", error.reason)
        assertEquals(emptyList(), refused)

        val down = mutableListOf<Duration>()
        repeat(8) { google.outages += 503 to "backendError" }
        assertEquals(503, assertFailsWith<DriveException> { google.drive(auth, down).get(folder) }.status)
        assertEquals(listOf(1, 2, 4, 8, 16, 32, 32).map { it.seconds }, down)
    }

    @Test
    fun resumesAnUploadCutOffMidChunkFromWhereDriveSaysItGotTo() = runTest {
        val delays = mutableListOf<Duration>()
        val drive = google.drive(google.signIn(), delays)
        val folder = google.add("Reel", "root")
        val bytes = Random(1).nextBytes(CHUNK_SIZE * 2 + 1234)
        val size = bytes.size.toLong()
        val cutAt = CHUNK_SIZE + 3_000_000L
        google.dropUploadAt = cutAt
        val progress = mutableListOf<Long>()

        val session = drive.startUpload(UploadTarget.NewFile("clip.mov", folder), size)
        val file = drive.upload(session, tempFile(bytes)) { progress += it }

        assertContentEquals(bytes, google.files.getValue(file.id).content)
        assertEquals(listOf(folder), file.parents)
        assertEquals(google.checksum(bytes), file.md5)
        assertEquals(size, file.size)
        assertEquals(
            listOf("bytes 0-${CHUNK_SIZE - 1}/$size", "bytes $CHUNK_SIZE-${2 * CHUNK_SIZE - 1}/$size", "bytes */$size", "bytes $cutAt-${size - 1}/$size"),
            google.uploadRanges,
        )
        assertEquals(listOf(CHUNK_SIZE.toLong()), progress)
        assertEquals(listOf(1.seconds), delays)
    }

    @Test
    fun carriesOnAnUploadInTheSameSessionAfterARestart() = runTest {
        val drive = google.drive(google.signIn())
        val folder = google.add("Reel", "root")
        val bytes = Random(2).nextBytes(CHUNK_SIZE * 2 + 99)
        val size = bytes.size.toLong()
        val path = tempFile(bytes)
        val session = drive.startUpload(UploadTarget.NewFile("clip.mov", folder), size)
        // The app is killed once Drive has the first chunk.
        assertFailsWith<Stop> { drive.upload(session, path) { throw Stop() } }

        val file = drive.upload(session, path, resume = true)
        assertContentEquals(bytes, google.files.getValue(file.id).content)
        assertEquals(
            listOf("bytes 0-${CHUNK_SIZE - 1}/$size", "bytes */$size", "bytes $CHUNK_SIZE-${2 * CHUNK_SIZE - 1}/$size", "bytes ${2 * CHUNK_SIZE}-${size - 1}/$size"),
            google.uploadRanges,
        )

        // A session that ran out: the caller starts another.
        assertEquals(404, assertFailsWith<DriveException> { drive.upload("$FAKE_GOOGLE/upload/session/gone", path, resume = true) }.status)
    }

    @Test
    fun givesAFileNewContentsAndKeepsItsId() = runTest {
        val drive = google.drive(google.signIn())
        val resolve = google.add("resolve", google.add("Reel", "root"))
        val drp = google.add("Reel.drp", resolve, "old".encodeToByteArray())
        val edited = "edited on the iPad".encodeToByteArray()

        val file = drive.upload(drive.startUpload(UploadTarget.Contents(drp), edited.size.toLong()), tempFile(edited))
        assertEquals(drp, file.id)
        assertEquals(google.checksum(edited), file.md5)
        assertContentEquals(edited, drive.read(drp))
        assertEquals(1, google.files.values.count { it.parents == listOf(resolve) })
    }
}
