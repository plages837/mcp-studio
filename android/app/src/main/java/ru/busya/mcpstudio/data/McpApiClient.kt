package ru.busya.mcpstudio.data

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import ru.busya.mcpstudio.model.ActivityEvent
import ru.busya.mcpstudio.model.BrowseResponse
import ru.busya.mcpstudio.model.FileStat
import ru.busya.mcpstudio.model.JsonParsers
import ru.busya.mcpstudio.model.McpKeyItem
import ru.busya.mcpstudio.model.PendingApproval
import ru.busya.mcpstudio.model.PermissionMode
import ru.busya.mcpstudio.model.PromptConfig
import ru.busya.mcpstudio.model.RemoteInfo
import ru.busya.mcpstudio.model.StudioSnapshot
import ru.busya.mcpstudio.model.Totals
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder

class McpApiClient(
    private val baseUrl: String,
    private val apiKey: String,
) {
    private val cleanBase = baseUrl.trim().trimEnd('/')

    private suspend fun request(
        path: String,
        method: String = "GET",
        body: JSONObject? = null,
        withAuth: Boolean = true,
    ): JSONObject = withContext(Dispatchers.IO) {
        val url = URL("$cleanBase$path")
        val conn = (url.openConnection() as HttpURLConnection).apply {
            requestMethod = method
            connectTimeout = 10_000
            readTimeout = 15_000
            setRequestProperty("Accept", "application/json")
            if (withAuth && apiKey.isNotBlank()) {
                setRequestProperty("Authorization", "Bearer $apiKey")
            }
            if (body != null) {
                doOutput = true
                setRequestProperty("Content-Type", "application/json; charset=utf-8")
                outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
            }
        }
        try {
            val code = conn.responseCode
            val stream = if (code in 200..299) conn.inputStream else conn.errorStream
            val text = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: "{}"
            val json = try { JSONObject(text) } catch (_: Exception) { JSONObject() }
            if (code !in 200..299) {
                throw IllegalStateException(json.optString("error", "HTTP $code"))
            }
            json
        } finally {
            conn.disconnect()
        }
    }

    suspend fun fetchState(): StudioSnapshot = JsonParsers.parseSnapshot(request("/api/state"))

    suspend fun fetchRemoteInfo(): RemoteInfo = JsonParsers.parseRemoteInfo(request("/api/remote-info"))

    suspend fun setMode(mode: PermissionMode) {
        request("/api/mode", "POST", JSONObject().put("mode", mode.apiValue))
    }

    suspend fun setRoot(path: String): String {
        val res = request("/api/root", "POST", JSONObject().put("path", path))
        return res.optString("allowedRoot", path)
    }

    suspend fun browse(path: String): BrowseResponse {
        val q = URLEncoder.encode(path, "UTF-8")
        return JsonParsers.parseBrowse(request("/api/browse?path=$q"))
    }

    suspend fun decideApproval(id: String, approved: Boolean, rememberForSession: Boolean = false) {
        request(
            "/api/approvals/${URLEncoder.encode(id, "UTF-8")}/decide",
            "POST",
            JSONObject()
                .put("approved", approved)
                .put("rememberForSession", rememberForSession)
        )
    }

    suspend fun updatePromptConfig(cfg: PromptConfig): PromptConfig {
        val body = JSONObject()
            .put("summaryStyle", cfg.summaryStyle)
            .put("autoSummaryCard", cfg.autoSummaryCard)
            .put("includePermissions", cfg.includePermissions)
            .put("language", cfg.language)
            .put("systemPrefix", cfg.systemPrefix)
            .put("customRules", cfg.customRules)
        val res = request("/api/prompt-config", "POST", body)
        return JsonParsers.parsePromptConfig(res.optJSONObject("promptConfig"))
    }

    suspend fun resetPromptConfig(): PromptConfig {
        val res = request("/api/prompt-config/reset", "POST", JSONObject())
        return JsonParsers.parsePromptConfig(res.optJSONObject("promptConfig"))
    }

    suspend fun clearActivity() {
        request("/api/activity/clear", "POST", JSONObject())
    }

    suspend fun listKeys(): List<McpKeyItem> {
        val res = request("/api/keys")
        return JsonParsers.parseKeys(res.optJSONArray("keys"))
    }

    suspend fun createKey(name: String, adminScope: Boolean): Pair<McpKeyItem, String> {
        val scopes = JSONArray().put("mcp")
        if (adminScope) scopes.put("admin")
        val res = request(
            "/api/keys",
            "POST",
            JSONObject().put("name", name).put("scopes", scopes)
        )
        val key = JsonParsers.parseKeys(JSONArray().put(res.getJSONObject("key"))).first()
        return key to res.getString("secret")
    }

    suspend fun rotateKey(id: String): Pair<McpKeyItem, String> {
        val res = request("/api/keys/${URLEncoder.encode(id, "UTF-8")}/rotate", "POST", JSONObject())
        val key = JsonParsers.parseKeys(JSONArray().put(res.getJSONObject("key"))).first()
        return key to res.getString("secret")
    }

    suspend fun revokeKey(id: String) {
        request("/api/keys/${URLEncoder.encode(id, "UTF-8")}", "DELETE")
    }

    suspend fun streamEvents(
        onConnectionChanged: (Boolean) -> Unit,
        onState: (StudioSnapshot) -> Unit,
        onActivity: (ActivityEvent, Totals, List<FileStat>) -> Unit,
        onApprovalRequested: (PendingApproval) -> Unit,
        onApprovalResolved: (String) -> Unit,
    ) = withContext(Dispatchers.IO) {
        var backoffMs = 1500L
        while (currentCoroutineContext().isActive) {
            var conn: HttpURLConnection? = null
            try {
                val url = URL("$cleanBase/api/events")
                conn = (url.openConnection() as HttpURLConnection).apply {
                    requestMethod = "GET"
                    connectTimeout = 10_000
                    readTimeout = 65_000
                    setRequestProperty("Accept", "text/event-stream")
                    setRequestProperty("Authorization", "Bearer $apiKey")
                }
                if (conn.responseCode !in 200..299) {
                    onConnectionChanged(false)
                    delay(backoffMs)
                    backoffMs = (backoffMs * 2).coerceAtMost(10_000L)
                    continue
                }
                onConnectionChanged(true)
                backoffMs = 1500L

                val reader = BufferedReader(InputStreamReader(conn.inputStream, Charsets.UTF_8))
                var eventType = "message"
                val dataBuilder = StringBuilder()

                while (currentCoroutineContext().isActive) {
                    val line = reader.readLine() ?: break
                    if (line.startsWith(":")) continue
                    when {
                        line.startsWith("event:") -> eventType = line.removePrefix("event:").trim()
                        line.startsWith("data:") -> dataBuilder.append(line.removePrefix("data:").trim())
                        line.isEmpty() -> {
                            val raw = dataBuilder.toString()
                            dataBuilder.setLength(0)
                            if (raw.isNotEmpty()) {
                                try {
                                    val json = JSONObject(raw)
                                    when (eventType) {
                                        "state" -> onState(JsonParsers.parseSnapshot(json))
                                        "activity" -> onActivity(
                                            JsonParsers.parseEvent(json.getJSONObject("event")),
                                            JsonParsers.parseTotals(json.optJSONObject("totals")),
                                            JsonParsers.parseFileStats(json.optJSONArray("fileStats")),
                                        )
                                        "approval_requested" -> onApprovalRequested(JsonParsers.parseApproval(json))
                                        "approval_resolved" -> onApprovalResolved(json.optString("id"))
                                    }
                                } catch (_: Exception) {
                                }
                            }
                            eventType = "message"
                        }
                    }
                }
            } catch (_: Exception) {
                onConnectionChanged(false)
            } finally {
                conn?.disconnect()
            }
            if (currentCoroutineContext().isActive) {
                delay(backoffMs)
                backoffMs = (backoffMs * 2).coerceAtMost(10_000L)
            }
        }
    }

    companion object {
        suspend fun pairWithCode(baseUrl: String, code: String, deviceName: String): String {
            val client = McpApiClient(baseUrl, "")
            val res = client.request(
                "/api/auth/pair",
                "POST",
                JSONObject().put("code", code.trim()).put("deviceName", deviceName),
                withAuth = false
            )
            return res.getString("apiKey")
        }
    }
}
