package ru.busya.mcpstudio.data

import android.content.Context
import android.content.Intent
import androidx.core.content.FileProvider
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest

data class UpdateInfo(
    val version: String,
    val versionCode: Int,
    val url: String,
    val sha256: String,
    val notes: String,
)

object AppUpdater {
    const val CURRENT_VERSION_CODE = 6
    const val CURRENT_VERSION_NAME = "1.5.0"

    suspend fun checkForUpdate(baseUrl: String): UpdateInfo? = withContext(Dispatchers.IO) {
        val clean = baseUrl.trim().trimEnd('/')
        val url = URL("$clean/app/version.json?t=${System.currentTimeMillis()}")
        val conn = (url.openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            connectTimeout = 8_000
            readTimeout = 8_000
            useCaches = false
        }
        try {
            if (conn.responseCode !in 200..299) return@withContext null
            val text = conn.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
            val androidObj = JSONObject(text).optJSONObject("android") ?: return@withContext null
            val code = androidObj.optInt("versionCode", 0)
            if (code <= CURRENT_VERSION_CODE) return@withContext null
            val info = UpdateInfo(
                version = androidObj.optString("version", ""),
                versionCode = code,
                url = androidObj.optString("url", ""),
                sha256 = androidObj.optString("sha256", "").lowercase(),
                notes = androidObj.optString("notes", "Новое обновление MCP Studio"),
            )
            if (info.url.isBlank() || info.sha256.length != 64) null else info
        } catch (_: Exception) {
            null
        } finally {
            conn.disconnect()
        }
    }

    suspend fun downloadAndVerifyApk(
        context: Context,
        info: UpdateInfo,
        onProgress: (Float) -> Unit,
    ): File = withContext(Dispatchers.IO) {
        val dir = File(context.cacheDir, "updates").apply { mkdirs() }
        val target = File(dir, "MCPStudio-update.apk")
        if (target.exists()) target.delete()

        val conn = (URL(info.url).openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            connectTimeout = 15_000
            readTimeout = 30_000
            instanceFollowRedirects = true
        }
        try {
            if (conn.responseCode !in 200..299) {
                throw IllegalStateException("Ошибка загрузки APK (HTTP ${conn.responseCode})")
            }
            val totalBytes = conn.contentLengthLong
            val digest = MessageDigest.getInstance("SHA-256")
            var downloaded = 0L
            val buf = ByteArray(16 * 1024)
            conn.inputStream.use { input ->
                FileOutputStream(target).use { output ->
                    while (true) {
                        val read = input.read(buf)
                        if (read <= 0) break
                        output.write(buf, 0, read)
                        digest.update(buf, 0, read)
                        downloaded += read
                        if (totalBytes > 0) {
                            onProgress((downloaded.toFloat() / totalBytes.toFloat()).coerceIn(0f, 1f))
                        }
                    }
                }
            }
            val actualHash = digest.digest().joinToString("") { "%02x".format(it) }
            if (actualHash != info.sha256.lowercase()) {
                target.delete()
                throw IllegalStateException("SHA-256 не совпал — загрузка отклонена")
            }
            onProgress(1f)
            target
        } finally {
            conn.disconnect()
        }
    }

    fun installApk(context: Context, apkFile: File) {
        val uri = FileProvider.getUriForFile(
            context,
            "${context.packageName}.fileprovider",
            apkFile
        )
        val intent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, "application/vnd.android.package-archive")
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        context.startActivity(intent)
    }
}
