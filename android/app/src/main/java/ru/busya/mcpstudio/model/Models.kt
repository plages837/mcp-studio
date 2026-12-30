package ru.busya.mcpstudio.model

import org.json.JSONArray
import org.json.JSONObject

enum class PermissionMode(val apiValue: String, val label: String, val hint: String) {
    DEFAULT("default", "Default", "Каждая правка и команда требуют подтверждения."),
    AUTO("auto", "Auto", "Файлы автоматически; активные команды по запросу."),
    TURBO("turbo", "Turbo", "Все разрешённые действия мгновенно.");

    companion object {
        fun fromApi(value: String?): PermissionMode =
            entries.firstOrNull { it.apiValue.equals(value, ignoreCase = true) } ?: AUTO
    }
}

data class Totals(
    val calls: Int = 0,
    val filesEdited: Int = 0,
    val linesAdded: Int = 0,
    val linesRemoved: Int = 0,
)

data class DiffLine(
    val type: String,
    val line: String,
)

data class FileStat(
    val path: String,
    val edits: Int,
    val created: Boolean,
    val linesAdded: Int,
    val linesRemoved: Int,
    val lastEditedAt: String,
    val lastDiff: List<DiffLine>,
)

data class ActivityEvent(
    val id: String,
    val timestamp: String,
    val tool: String,
    val status: String,
    val durationMs: Int,
    val path: String?,
    val command: String?,
    val linesAdded: Int,
    val linesRemoved: Int,
    val note: String?,
)

data class PendingApproval(
    val id: String,
    val createdAt: String,
    val expiresAt: String,
    val tool: String,
    val summary: String,
    val path: String?,
    val command: String?,
    val estimatedAdded: Int?,
    val estimatedRemoved: Int?,
)

data class QuickFolder(
    val label: String,
    val path: String,
)

data class BrowseEntry(
    val name: String,
    val path: String,
)

data class BrowseResponse(
    val current: String,
    val parent: String?,
    val entries: List<BrowseEntry>,
)

data class McpKeyItem(
    val id: String,
    val name: String,
    val prefix: String,
    val scopes: List<String>,
    val status: String,
    val useCount: Int,
    val builtin: Boolean,
)

data class RemoteModeUrls(
    val default: String = "",
    val auto: String = "",
    val turbo: String = "",
)

data class RemotePermissions(
    val read: String = "Авто",
    val edit: String = "Авто",
    val commands: String = "Чтение — авто",
)

data class PromptConfig(
    val summaryStyle: String = "card",
    val autoSummaryCard: Boolean = true,
    val includePermissions: Boolean = true,
    val language: String = "ru",
    val systemPrefix: String = "Ты опытный инженер-разработчик, подключённый к локальному MCP-серверу local-files-mcp.",
    val customRules: String = "",
)

data class RemoteInfo(
    val publicBaseUrl: String = "",
    val dynamicUrl: String = "",
    val modeUrls: RemoteModeUrls = RemoteModeUrls(),
    val oauthClientId: String = "",
    val oauthClientSecret: String = "",
    val mode: PermissionMode = PermissionMode.AUTO,
    val allowedRoot: String = "",
    val permissions: RemotePermissions = RemotePermissions(),
    val promptConfig: PromptConfig = PromptConfig(),
    val geminiPrompt: String = "",
)

data class StudioSnapshot(
    val mode: PermissionMode = PermissionMode.AUTO,
    val allowedRoot: String = "",
    val totals: Totals = Totals(),
    val fileStats: List<FileStat> = emptyList(),
    val recentEvents: List<ActivityEvent> = emptyList(),
    val pendingApprovals: List<PendingApproval> = emptyList(),
    val quickFolders: List<QuickFolder> = emptyList(),
    val promptConfig: PromptConfig = PromptConfig(),
    val sessionApprovedTools: List<String> = emptyList(),
)

object JsonParsers {
    fun parseTotals(obj: JSONObject?): Totals {
        if (obj == null) return Totals()
        return Totals(
            calls = obj.optInt("calls", 0),
            filesEdited = obj.optInt("filesEdited", 0),
            linesAdded = obj.optInt("linesAdded", 0),
            linesRemoved = obj.optInt("linesRemoved", 0),
        )
    }

    fun parseDiffLines(arr: JSONArray?): List<DiffLine> {
        if (arr == null) return emptyList()
        val list = ArrayList<DiffLine>(arr.length())
        for (i in 0 until arr.length()) {
            val o = arr.optJSONObject(i) ?: continue
            list.add(DiffLine(type = o.optString("type", "ctx"), line = o.optString("line", "")))
        }
        return list
    }

    fun parseFileStats(arr: JSONArray?): List<FileStat> {
        if (arr == null) return emptyList()
        val list = ArrayList<FileStat>(arr.length())
        for (i in 0 until arr.length()) {
            val o = arr.optJSONObject(i) ?: continue
            list.add(
                FileStat(
                    path = o.optString("path", ""),
                    edits = o.optInt("edits", 1),
                    created = o.optBoolean("created", false),
                    linesAdded = o.optInt("linesAdded", 0),
                    linesRemoved = o.optInt("linesRemoved", 0),
                    lastEditedAt = o.optString("lastEditedAt", ""),
                    lastDiff = parseDiffLines(o.optJSONArray("lastDiff")),
                )
            )
        }
        return list
    }

    fun parseEvent(o: JSONObject): ActivityEvent = ActivityEvent(
        id = o.optString("id", ""),
        timestamp = o.optString("timestamp", ""),
        tool = o.optString("tool", ""),
        status = o.optString("status", "ok"),
        durationMs = o.optInt("durationMs", 0),
        path = if (o.isNull("path")) null else o.optString("path", ""),
        command = if (o.isNull("command")) null else o.optString("command", ""),
        linesAdded = o.optInt("linesAdded", 0),
        linesRemoved = o.optInt("linesRemoved", 0),
        note = if (o.isNull("note")) null else o.optString("note", ""),
    )

    fun parseApproval(o: JSONObject): PendingApproval = PendingApproval(
        id = o.optString("id", ""),
        createdAt = o.optString("createdAt", ""),
        expiresAt = o.optString("expiresAt", ""),
        tool = o.optString("tool", ""),
        summary = o.optString("summary", ""),
        path = if (o.isNull("path")) null else o.optString("path", ""),
        command = if (o.isNull("command")) null else o.optString("command", ""),
        estimatedAdded = if (o.has("estimatedAdded") && !o.isNull("estimatedAdded")) o.optInt("estimatedAdded") else null,
        estimatedRemoved = if (o.has("estimatedRemoved") && !o.isNull("estimatedRemoved")) o.optInt("estimatedRemoved") else null,
    )

    fun parsePromptConfig(o: JSONObject?): PromptConfig {
        if (o == null) return PromptConfig()
        return PromptConfig(
            summaryStyle = o.optString("summaryStyle", "card").ifBlank { "card" },
            autoSummaryCard = o.optBoolean("autoSummaryCard", true),
            includePermissions = o.optBoolean("includePermissions", true),
            language = o.optString("language", "ru").ifBlank { "ru" },
            systemPrefix = o.optString("systemPrefix", ""),
            customRules = o.optString("customRules", ""),
        )
    }

    fun parseSnapshot(o: JSONObject): StudioSnapshot {
        val eventsArr = o.optJSONArray("recentEvents")
        val events = mutableListOf<ActivityEvent>()
        if (eventsArr != null) {
            for (i in 0 until eventsArr.length()) {
                eventsArr.optJSONObject(i)?.let { events.add(parseEvent(it)) }
            }
        }
        val appArr = o.optJSONArray("pendingApprovals")
        val approvals = mutableListOf<PendingApproval>()
        if (appArr != null) {
            for (i in 0 until appArr.length()) {
                appArr.optJSONObject(i)?.let { approvals.add(parseApproval(it)) }
            }
        }
        val qArr = o.optJSONArray("quickFolders")
        val quicks = mutableListOf<QuickFolder>()
        if (qArr != null) {
            for (i in 0 until qArr.length()) {
                qArr.optJSONObject(i)?.let {
                    quicks.add(QuickFolder(it.optString("label"), it.optString("path")))
                }
            }
        }
        val saArr = o.optJSONArray("sessionApprovedTools")
        val sessionApproved = mutableListOf<String>()
        if (saArr != null) {
            for (i in 0 until saArr.length()) {
                saArr.optString(i, "").takeIf { it.isNotBlank() }?.let { sessionApproved.add(it) }
            }
        }
        return StudioSnapshot(
            mode = PermissionMode.fromApi(o.optString("mode")),
            allowedRoot = o.optString("allowedRoot", ""),
            totals = parseTotals(o.optJSONObject("totals")),
            fileStats = parseFileStats(o.optJSONArray("fileStats")),
            recentEvents = events,
            pendingApprovals = approvals,
            quickFolders = quicks,
            promptConfig = parsePromptConfig(o.optJSONObject("promptConfig")),
            sessionApprovedTools = sessionApproved,
        )
    }

    fun parseBrowse(o: JSONObject): BrowseResponse {
        val arr = o.optJSONArray("entries")
        val entries = mutableListOf<BrowseEntry>()
        if (arr != null) {
            for (i in 0 until arr.length()) {
                arr.optJSONObject(i)?.let {
                    entries.add(BrowseEntry(it.optString("name"), it.optString("path")))
                }
            }
        }
        val parent = if (o.isNull("parent")) null else o.optString("parent", "")
        return BrowseResponse(
            current = o.optString("current", ""),
            parent = parent,
            entries = entries,
        )
    }

    fun parseRemoteInfo(o: JSONObject): RemoteInfo {
        val urls = o.optJSONObject("modeUrls")
        val perms = o.optJSONObject("permissions")
        return RemoteInfo(
            publicBaseUrl = o.optString("publicBaseUrl", ""),
            dynamicUrl = o.optString("dynamicUrl", ""),
            modeUrls = RemoteModeUrls(
                default = urls?.optString("default", "") ?: "",
                auto = urls?.optString("auto", "") ?: "",
                turbo = urls?.optString("turbo", "") ?: "",
            ),
            oauthClientId = o.optString("oauthClientId", ""),
            oauthClientSecret = o.optString("oauthClientSecret", ""),
            mode = PermissionMode.fromApi(o.optString("mode", "auto")),
            allowedRoot = o.optString("allowedRoot", ""),
            permissions = RemotePermissions(
                read = perms?.optString("read", "Авто") ?: "Авто",
                edit = perms?.optString("edit", "Авто") ?: "Авто",
                commands = perms?.optString("commands", "Чтение — авто") ?: "Чтение — авто",
            ),
            promptConfig = parsePromptConfig(o.optJSONObject("promptConfig")),
            geminiPrompt = o.optString("geminiPrompt", ""),
        )
    }

    fun parseKeys(arr: JSONArray?): List<McpKeyItem> {
        if (arr == null) return emptyList()
        val list = ArrayList<McpKeyItem>(arr.length())
        for (i in 0 until arr.length()) {
            val o = arr.optJSONObject(i) ?: continue
            val scArr = o.optJSONArray("scopes")
            val scopes = mutableListOf<String>()
            if (scArr != null) {
                for (j in 0 until scArr.length()) scopes.add(scArr.optString(j))
            }
            list.add(
                McpKeyItem(
                    id = o.optString("id"),
                    name = o.optString("name"),
                    prefix = o.optString("prefix"),
                    scopes = scopes,
                    status = o.optString("status", "active"),
                    useCount = o.optInt("useCount", 0),
                    builtin = o.optBoolean("builtin", false),
                )
            )
        }
        return list
    }
}
