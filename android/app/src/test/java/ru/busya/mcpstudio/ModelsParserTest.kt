package ru.busya.mcpstudio

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import ru.busya.mcpstudio.model.DiffLine
import ru.busya.mcpstudio.model.FileStat
import ru.busya.mcpstudio.model.McpKeyItem
import ru.busya.mcpstudio.model.PermissionMode
import ru.busya.mcpstudio.model.PromptConfig
import ru.busya.mcpstudio.model.RemoteInfo
import ru.busya.mcpstudio.model.RemoteModeUrls
import ru.busya.mcpstudio.model.RemotePermissions
import ru.busya.mcpstudio.model.StudioSnapshot
import ru.busya.mcpstudio.model.Totals

class ModelsParserTest {
    @Test
    fun parsesPermissionModes() {
        assertEquals(PermissionMode.DEFAULT, PermissionMode.fromApi("default"))
        assertEquals(PermissionMode.AUTO, PermissionMode.fromApi("auto"))
        assertEquals(PermissionMode.TURBO, PermissionMode.fromApi("turbo"))
        assertEquals(PermissionMode.AUTO, PermissionMode.fromApi("unknown"))
        assertEquals(PermissionMode.AUTO, PermissionMode.fromApi(null))
    }

    @Test
    fun buildsSnapshotAndDiffStats() {
        val file = FileStat(
            path = "src/App.kt",
            edits = 2,
            created = false,
            linesAdded = 12,
            linesRemoved = 3,
            lastEditedAt = "2026-12-30T08:00:00Z",
            lastDiff = listOf(
                DiffLine("del", "old()"),
                DiffLine("add", "new()"),
            ),
        )
        val snap = StudioSnapshot(
            mode = PermissionMode.TURBO,
            allowedRoot = "E:\\work",
            totals = Totals(calls = 7, filesEdited = 1, linesAdded = 12, linesRemoved = 3),
            fileStats = listOf(file),
        )
        assertEquals(PermissionMode.TURBO, snap.mode)
        assertEquals(12, snap.totals.linesAdded)
        assertEquals(3, snap.totals.linesRemoved)
        assertEquals(1, snap.fileStats.size)
        assertEquals(2, snap.fileStats.first().lastDiff.size)
        assertEquals("add", snap.fileStats.first().lastDiff[1].type)
    }

    @Test
    fun validatesKeyMetadataModel() {
        val master = McpKeyItem(
            id = "master",
            name = "Master (.env)",
            prefix = "env-master",
            scopes = listOf("mcp", "admin"),
            status = "active",
            useCount = 5,
            builtin = true,
        )
        val scoped = McpKeyItem(
            id = "k1",
            name = "Gemini CLI",
            prefix = "mcp_live_abc…",
            scopes = listOf("mcp"),
            status = "active",
            useCount = 0,
            builtin = false,
        )
        assertTrue(master.builtin)
        assertFalse(scoped.builtin)
        assertEquals(listOf("mcp", "admin"), master.scopes)
        assertEquals(listOf("mcp"), scoped.scopes)
    }

    @Test
    fun validatesRemoteInfoModel() {
        val info = RemoteInfo(
            publicBaseUrl = "https://mcp.example.com/local-mcp",
            dynamicUrl = "https://mcp.example.com/local-mcp/mcp",
            modeUrls = RemoteModeUrls(
                default = "https://mcp.example.com/local-mcp/mcp/default",
                auto = "https://mcp.example.com/local-mcp/mcp/auto",
                turbo = "https://mcp.example.com/local-mcp/mcp/turbo",
            ),
            oauthClientId = "mcp-studio",
            oauthClientSecret = "secret-placeholder",
            mode = PermissionMode.TURBO,
            allowedRoot = "E:\\work",
            permissions = RemotePermissions(read = "Авто", edit = "Авто", commands = "Авто"),
            geminiPrompt = "prompt",
        )
        assertEquals(PermissionMode.TURBO, info.mode)
        assertTrue(info.modeUrls.turbo.endsWith("/mcp/turbo"))
        assertEquals("Авто", info.permissions.commands)
    }

    @Test
    fun validatesPromptConfigDefaults() {
        val cfg = PromptConfig()
        assertEquals("card", cfg.summaryStyle)
        assertEquals("ru", cfg.language)
        assertTrue(cfg.autoSummaryCard)
        assertTrue(cfg.includePermissions)
        val custom = cfg.copy(summaryStyle = "compact", language = "en", customRules = "Keep it short")
        assertEquals("compact", custom.summaryStyle)
        assertEquals("en", custom.language)
        assertEquals("Keep it short", custom.customRules)
    }
}
