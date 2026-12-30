package ru.busya.mcpstudio.data

import android.content.Context

class SessionStore(context: Context) {
    private val prefs = context.getSharedPreferences("mcp_studio_session", Context.MODE_PRIVATE)

    var serverUrl: String
        get() = prefs.getString("server_url", DEFAULT_URL) ?: DEFAULT_URL
        set(value) { prefs.edit().putString("server_url", value.trim().trimEnd('/')).apply() }

    var apiKey: String
        get() = prefs.getString("api_key", "") ?: ""
        set(value) { prefs.edit().putString("api_key", value.trim()).apply() }

    fun hasSession(): Boolean = apiKey.isNotBlank()

    fun clear() {
        prefs.edit().remove("api_key").apply()
    }

    companion object {
        const val DEFAULT_URL = "https://mcp.example.com/local-mcp"
    }
}
