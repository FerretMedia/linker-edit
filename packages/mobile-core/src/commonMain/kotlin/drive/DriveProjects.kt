package cool.linker.edit.core.drive

import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

/**
 * Linker-Edit's projects on Google Drive, in the tree the desktop keeps there (apps/desktop/server/drive/tree.ts):
 * Linker-Edit/<brand>/<sub-brand>/<series>/<project>, with the sub-brand and the series there only when the project is
 * in one. A project's folder holds its linker-edit.json, its media and resolve/<name>.drp.
 */

/** The folder at the top of My Drive that holds everything Linker-Edit keeps there. */
const val ROOT_FOLDER = "Linker-Edit"

/** The file that makes a folder a project. */
const val PROJECT_FILE = "linker-edit.json"

/** Brand, sub-brand, series, project: the deepest a project can be below Linker-Edit/. */
private const val MAX_DEPTH = 4

/** Folders asked about per search: Drive's search has a length limit. */
private const val BATCH = 40

/** Searches at once. */
private const val PARALLEL = 6

/** Never downloaded: each computer's own state, and the edit history in Git. */
private val NOT_DOWNLOADED = setOf(".linker-edit", ".git")

data class DriveProject(
    /** The project's folder. */
    val folderId: String,
    val name: String,
    /** The brand, sub-brand and series it is in, brand first; empty for a project right in Linker-Edit/. */
    val place: List<String>,
    /** Its linker-edit.json. */
    val projectFile: DriveFile,
)

/** A file to download into a project's folder on this device. path is relative to that folder, with forward slashes. */
data class Download(val driveId: String, val path: String, val size: Long, val md5: String)

@Serializable
enum class ProjectKind {
    @SerialName("video")
    VIDEO,

    @SerialName("setup")
    SETUP,

    @SerialName("graphic")
    GRAPHIC,
}

/** The Resolve project, which travels on Drive as resolve/<name>.drp. */
@Serializable
data class ResolveLink(val name: String)

@Serializable
data class DriveLink(
    val folderId: String,
    /** Drive's id for the Google account the project is on: GoogleSession.accountId. */
    val accountId: String,
)

/** A project's linker-edit.json, as far as a phone or tablet needs it. */
@Serializable
data class ProjectFile(
    val version: Int,
    /** Null shows the Resolve project's name. */
    val name: String? = null,
    /** Missing in files from before project kinds, which were all setup. */
    val kind: ProjectKind = ProjectKind.SETUP,
    val resolve: ResolveLink? = null,
    val drive: DriveLink? = null,
)

/** linker-edit.json's version per kind, as the desktop writes it. */
private val PROJECT_FILE_VERSION = mapOf(ProjectKind.VIDEO to 1, ProjectKind.SETUP to 1, ProjectKind.GRAPHIC to 2)

/** Up to PARALLEL searches at once, for the children of many folders: a few searches, not one per folder. */
private suspend fun DriveClient.children(parents: List<String>, matching: String?): List<DriveFile> = coroutineScope {
    val searches = Semaphore(PARALLEL)
    parents.chunked(BATCH).map { batch ->
        async {
            val inParents = batch.joinToString(" or ", "(", ")") { "'$it' in parents" }
            searches.withPermit { list("$inParents and trashed = false" + (matching?.let { " and $it" } ?: "")) }
        }
    }.awaitAll().flatten()
}

/**
 * Every Linker-Edit project on the Drive, by the desktop's scan: a project is a folder holding linker-edit.json, looked
 * for as T3 Code looks for repositories, a child or a grandchild under a child that isn't one, from Linker-Edit/ and
 * from each brand and sub-brand. That reaches four levels down, and never goes into a project. Drive is asked one
 * level at a time, for many folders at once, so a tree of a thousand folders takes a handful of round trips.
 */
@Throws(Exception::class)
suspend fun DriveClient.projects(): List<DriveProject> = coroutineScope {
    val roots = async { list("name = '$ROOT_FOLDER' and 'root' in parents and mimeType = '$FOLDER_TYPE' and trashed = false") }
    val marks = async { list("name = '$PROJECT_FILE' and trashed = false") }
    val projectFiles = marks.await().mapNotNull { file -> file.parents.firstOrNull()?.let { it to file } }.toMap()
    val folders = mutableMapOf<String, DriveFile>()
    val found = mutableListOf<DriveProject>()
    var frontier = roots.await().map { it.id }.sorted()
    var depth = 1
    while (frontier.isNotEmpty()) {
        val next = mutableListOf<String>()
        for (child in children(frontier, "mimeType = '$FOLDER_TYPE'")) {
            val file = projectFiles[child.id]
            if (file != null) {
                found += DriveProject(child.id, child.name, placeOf(folders, child.parents.first()), file)
            } else if (depth < MAX_DEPTH) {
                folders[child.id] = child
                next += child.id
            }
        }
        frontier = next
        depth += 1
    }
    found.sortedWith(compareBy({ it.place.joinToString("/") }, { it.name }))
}

/** The folders a folder is in and the folder itself, Linker-Edit/'s child first. */
private fun placeOf(folders: Map<String, DriveFile>, parent: String): List<String> {
    val place = ArrayDeque<String>()
    var at = folders[parent]
    while (at != null && place.size < MAX_DEPTH) {
        place.addFirst(at.name)
        at = at.parents.firstOrNull()?.let { folders[it] }
    }
    return place
}

/** The project's linker-edit.json, or null when it is a kind or version this Linker-Edit doesn't know. */
@Throws(Exception::class)
suspend fun DriveClient.readProject(project: DriveProject): ProjectFile? {
    val file = try {
        json.decodeFromString<ProjectFile>(read(project.projectFile.id).decodeToString())
    } catch (_: IllegalArgumentException) {
        return null
    }
    return file.takeIf { PROJECT_FILE_VERSION[it.kind] == it.version }
}

/**
 * What to download to have a project's folder on this device: every file in it but .linker-edit/ and .git/, at the
 * paths the desktop sync gives them (remotePaths in apps/desktop/server/drive/sync/plan.ts). Google's own documents
 * have no bytes and aren't in it. The app runs the downloads, from mediaUrl.
 */
@Throws(Exception::class)
suspend fun DriveClient.downloads(folderId: String): List<Download> {
    val found = mutableListOf<Download>()
    // Folders to look in, by id, with their paths.
    var frontier = mapOf(folderId to "")
    while (frontier.isNotEmpty()) {
        val next = mutableMapOf<String, String>()
        // Google's own documents take no name, as they're not in the desktop's tree either.
        val inFolder = children(frontier.keys.toList(), null)
            .filter { it.mimeType == FOLDER_TYPE || it.md5 != null }
            .groupBy { it.parents.first() }
        for ((parent, dir) in frontier) {
            val taken = mutableSetOf<String>()
            // Drive lets a folder hold two items with the same name, a disk doesn't: the one with the lowest id keeps it.
            for (child in inFolder[parent].orEmpty().sortedBy { it.id }) {
                val name = uniqueName(child.name, taken)
                if (dir.isEmpty() && name in NOT_DOWNLOADED) continue
                val path = if (dir.isEmpty()) name else "$dir/$name"
                if (child.mimeType == FOLDER_TYPE) next[child.id] = path else found += Download(child.id, path, child.size ?: 0, child.md5!!)
            }
        }
        frontier = next
    }
    return found.sortedBy { it.path }
}

/** name, or "<stem> (2)<ext>" and on when a sibling took it. */
private fun uniqueName(name: String, taken: MutableSet<String>): String {
    val dot = name.lastIndexOf('.')
    val ext = if (dot > 0) name.substring(dot) else ""
    val stem = name.removeSuffix(ext)
    var candidate = name
    var n = 2
    while (candidate in taken) candidate = "$stem (${n++})$ext"
    taken += candidate
    return candidate
}
