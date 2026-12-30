package ru.busya.mcpstudio.ui

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.VibrationEffect
import android.os.Vibrator
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.animateIntAsState
import androidx.compose.animation.core.spring
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ShowChart
import androidx.compose.material.icons.outlined.AutoAwesome
import androidx.compose.material.icons.outlined.ChevronRight
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material.icons.outlined.Description
import androidx.compose.material.icons.outlined.Folder
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material.icons.rounded.AutoAwesome
import androidx.compose.material.icons.rounded.Bolt
import androidx.compose.material.icons.rounded.Shield
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch
import ru.busya.mcpstudio.data.AppUpdater
import ru.busya.mcpstudio.data.McpApiClient
import ru.busya.mcpstudio.data.SessionStore
import ru.busya.mcpstudio.data.UpdateInfo
import ru.busya.mcpstudio.model.ActivityEvent
import ru.busya.mcpstudio.model.BrowseResponse
import ru.busya.mcpstudio.model.FileStat
import ru.busya.mcpstudio.model.McpKeyItem
import ru.busya.mcpstudio.model.PendingApproval
import ru.busya.mcpstudio.model.PermissionMode
import ru.busya.mcpstudio.model.PromptConfig
import ru.busya.mcpstudio.model.RemoteInfo
import ru.busya.mcpstudio.model.StudioSnapshot

// Obsidian Graphite Palette (v1.5.0 high-clarity contrast)
private val BgCanvas = Color(0xFF080A0F)
private val Surface = Color(0xFF11151E)
private val SurfaceElev = Color(0xFF1A202E)
private val SurfaceRecessed = Color(0xFF0B0E15)
private val Hairline = Color(0x16FFFFFF)
private val HairlineStrong = Color(0x2BFFFFFF)
private val TextPrimary = Color(0xFFF4F6FA)
private val TextDim = Color(0xFFA8B2C4)
private val TextMuted = Color(0xFF798499)
private val EmeraldAdd = Color(0xFF34D399)
private val RoseDel = Color(0xFFFB7185)
private val CyanInfo = Color(0xFF22D3EE)
private val BlueDefault = Color(0xFF60A5FA)
private val AmberTurbo = Color(0xFFFBBF24)

private val DarkScheme = darkColorScheme(
    primary = TextPrimary,
    background = BgCanvas,
    surface = Surface,
    onPrimary = BgCanvas,
    onBackground = TextPrimary,
    onSurface = TextPrimary,
)

private fun humanToolLabel(tool: String): String = when (tool) {
    "write_file" -> "Записал файл"
    "edit_file" -> "Изменил файл"
    "read_file" -> "Прочитал файл"
    "list_files" -> "Открыл папку"
    "search_text" -> "Поиск по коду"
    "run_command" -> "Выполнил команду"
    "get_edit_summary" -> "Сводка правок"
    "get_permissions" -> "Проверка прав"
    else -> tool
}

private fun modeSubtitle(mode: PermissionMode): String = when (mode) {
    PermissionMode.DEFAULT -> "Спросить"
    PermissionMode.AUTO -> "Умный"
    PermissionMode.TURBO -> "Полный"
}

private fun splitFilePath(path: String): Pair<String, String> {
    val norm = path.replace('\\', '/')
    val idx = norm.lastIndexOf('/')
    return if (idx == -1) norm to "" else norm.substring(idx + 1) to norm.substring(0, idx)
}

private fun folderBaseName(path: String): String {
    val clean = path.trimEnd('\\', '/')
    val idx = clean.lastIndexOfAny(charArrayOf('\\', '/'))
    return if (idx == -1) clean.ifBlank { "Папка не выбрана" } else clean.substring(idx + 1)
}

// ---------- Reusable Directional Glass & Tactile Controls ----------

@Composable
private fun ObsidianGlassCard(
    modifier: Modifier = Modifier,
    accentColor: Color? = null,
    contentPadding: Dp = 14.dp,
    content: @Composable () -> Unit,
) {
    Box(
        modifier = modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(18.dp))
            .background(
                Brush.verticalGradient(
                    colors = listOf(Color(0xFF181D2A), Color(0xFF11151E), Color(0xFF0D1018))
                )
            )
            .border(
                width = 1.dp,
                brush = Brush.verticalGradient(
                    colors = listOf(Color(0x28FFFFFF), Hairline, Color(0x0DFFFFFF))
                ),
                shape = RoundedCornerShape(18.dp),
            ),
    ) {
        if (accentColor != null) {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 18.dp)
                    .height(2.dp)
                    .align(Alignment.TopCenter)
                    .background(
                        Brush.horizontalGradient(
                            colors = listOf(Color.Transparent, accentColor.copy(alpha = 0.85f), Color.Transparent)
                        )
                    )
            )
        }
        Box(modifier = Modifier.padding(contentPadding)) { content() }
    }
}

@Composable
private fun StudioPrimaryButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    height: Dp = 44.dp,
    containerColor: Color = TextPrimary,
    contentColor: Color = BgCanvas,
    icon: ImageVector? = null,
) {
    val src = remember { MutableInteractionSource() }
    val pressed by src.collectIsPressedAsState()
    val scale by animateFloatAsState(
        targetValue = if (pressed && enabled) 0.955f else 1f,
        animationSpec = spring(stiffness = Spring.StiffnessMediumLow, dampingRatio = Spring.DampingRatioMediumBouncy),
        label = "primaryScale",
    )
    val topColor = if (containerColor == EmeraldAdd) Color(0xFF4AE3A8) else Color(0xFFFFFFFF)
    val botColor = if (containerColor == EmeraldAdd) Color(0xFF22C58B) else Color(0xFFE5EAF2)
    Box(
        modifier = modifier
            .scale(scale)
            .height(height)
            .clip(RoundedCornerShape(12.dp))
            .background(
                Brush.verticalGradient(
                    colors = if (enabled) listOf(topColor, botColor)
                    else listOf(containerColor.copy(alpha = 0.3f), containerColor.copy(alpha = 0.25f))
                )
            )
            .border(1.dp, if (enabled) Color(0x55FFFFFF) else Hairline, RoundedCornerShape(12.dp))
            .clickable(interactionSource = src, indication = null, enabled = enabled, onClick = onClick)
            .padding(horizontal = 14.dp),
        contentAlignment = Alignment.Center,
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            icon?.let { Icon(it, null, tint = contentColor, modifier = Modifier.size(15.dp)) }
            Text(text, color = contentColor, fontSize = 12.5.sp, fontWeight = FontWeight.Bold, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

@Composable
private fun StudioTonalButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    height: Dp = 38.dp,
    contentColor: Color = TextPrimary,
    containerColor: Color = Color(0x14FFFFFF),
    borderColor: Color = HairlineStrong,
    icon: ImageVector? = null,
) {
    val src = remember { MutableInteractionSource() }
    val pressed by src.collectIsPressedAsState()
    val scale by animateFloatAsState(
        targetValue = if (pressed && enabled) 0.955f else 1f,
        animationSpec = spring(stiffness = Spring.StiffnessMediumLow, dampingRatio = Spring.DampingRatioMediumBouncy),
        label = "tonalScale",
    )
    Box(
        modifier = modifier
            .scale(scale)
            .height(height)
            .clip(RoundedCornerShape(11.dp))
            .background(
                Brush.verticalGradient(
                    colors = if (enabled) listOf(containerColor.copy(alpha = (containerColor.alpha * 1.4f).coerceAtMost(0.28f)), containerColor)
                    else listOf(containerColor.copy(alpha = 0.4f), containerColor.copy(alpha = 0.25f))
                )
            )
            .border(1.dp, if (enabled) borderColor else Hairline, RoundedCornerShape(11.dp))
            .clickable(interactionSource = src, indication = null, enabled = enabled, onClick = onClick)
            .padding(horizontal = 12.dp),
        contentAlignment = Alignment.Center,
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
            icon?.let { Icon(it, null, tint = if (enabled) contentColor else contentColor.copy(alpha = 0.4f), modifier = Modifier.size(14.dp)) }
            Text(text, color = if (enabled) contentColor else contentColor.copy(alpha = 0.4f), fontSize = 12.sp, fontWeight = FontWeight.SemiBold, maxLines = 1)
        }
    }
}

@Composable
private fun StudioDangerButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    height: Dp = 38.dp,
) {
    StudioTonalButton(
        text = text,
        onClick = onClick,
        modifier = modifier,
        height = height,
        contentColor = Color(0xFFFDA4AF),
        containerColor = RoseDel.copy(alpha = 0.12f),
        borderColor = RoseDel.copy(alpha = 0.28f),
    )
}

@Composable
private fun SegmentedPill(text: String, active: Boolean, modifier: Modifier = Modifier, onClick: () -> Unit) {
    Box(
        modifier = modifier
            .clip(RoundedCornerShape(9.dp))
            .background(if (active) SurfaceElev else Color.Transparent)
            .border(1.dp, if (active) HairlineStrong else Color.Transparent, RoundedCornerShape(9.dp))
            .clickable(onClick = onClick)
            .padding(horizontal = 12.dp, vertical = 8.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(text, color = if (active) TextPrimary else TextMuted, fontSize = 12.sp, fontWeight = FontWeight.SemiBold, maxLines = 1)
    }
}

@Composable
private fun StepBadge(number: String, color: Color) {
    Box(
        modifier = Modifier
            .size(22.dp)
            .clip(CircleShape)
            .background(color.copy(alpha = 0.18f))
            .border(1.dp, color.copy(alpha = 0.42f), CircleShape),
        contentAlignment = Alignment.Center,
    ) {
        Text(number, fontSize = 11.sp, fontWeight = FontWeight.Bold, color = color)
    }
}

@Composable
fun McpStudioApp() {
    val context = LocalContext.current
    val sessionStore = remember { SessionStore(context) }
    var serverUrl by remember { mutableStateOf(sessionStore.serverUrl) }
    var apiKey by remember { mutableStateOf(sessionStore.apiKey) }

    MaterialTheme(colorScheme = DarkScheme) {
        if (apiKey.isBlank()) {
            ConnectScreen(
                initialUrl = serverUrl,
                onConnected = { url, key ->
                    sessionStore.serverUrl = url
                    sessionStore.apiKey = key
                    serverUrl = url
                    apiKey = key
                },
            )
        } else {
            DashboardScreen(
                serverUrl = serverUrl,
                apiKey = apiKey,
                onDisconnect = {
                    sessionStore.clear()
                    apiKey = ""
                },
            )
        }
    }
}

@Composable
private fun ConnectScreen(
    initialUrl: String,
    onConnected: (String, String) -> Unit,
) {
    val scope = rememberCoroutineScope()
    var url by remember { mutableStateOf(initialUrl) }
    var usePairCode by remember { mutableStateOf(true) }
    var pairCode by remember { mutableStateOf("") }
    var manualKey by remember { mutableStateOf("") }
    var error by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(BgCanvas)
            .padding(22.dp),
        contentAlignment = Alignment.Center,
    ) {
        ObsidianGlassCard(accentColor = EmeraldAdd, contentPadding = 22.dp) {
            Column(verticalArrangement = Arrangement.spacedBy(13.dp)) {
                Column {
                    Text("MCP Studio", fontSize = 24.sp, fontWeight = FontWeight.ExtraBold, color = TextPrimary)
                    Text("Управление папкой и правами Gemini с телефона", fontSize = 12.5.sp, color = TextDim)
                }

                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(11.dp))
                        .background(SurfaceRecessed)
                        .border(1.dp, Hairline, RoundedCornerShape(11.dp))
                        .padding(3.dp),
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    SegmentedPill("Код с ПК", usePairCode, Modifier.weight(1f)) { usePairCode = true }
                    SegmentedPill("Ключ API", !usePairCode, Modifier.weight(1f)) { usePairCode = false }
                }

                OutlinedTextField(
                    value = url,
                    onValueChange = { url = it },
                    label = { Text("Адрес сервера") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )

                if (usePairCode) {
                    OutlinedTextField(
                        value = pairCode,
                        onValueChange = { if (it.length <= 6) pairCode = it.filter(Char::isDigit) },
                        label = { Text("6 цифр с компьютера") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(11.dp))
                            .background(SurfaceRecessed)
                            .border(1.dp, Hairline, RoundedCornerShape(11.dp))
                            .padding(10.dp),
                        verticalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        Text("1. Откройте MCP Studio на компьютере", fontSize = 11.5.sp, color = TextDim)
                        Text("2. Перейдите в «Ключи» → «Показать код»", fontSize = 11.5.sp, color = TextDim)
                        Text("3. Введите 6 цифр выше и нажмите «Войти»", fontSize = 11.5.sp, color = TextDim)
                    }
                } else {
                    OutlinedTextField(
                        value = manualKey,
                        onValueChange = { manualKey = it },
                        label = { Text("Ключ доступа (API Key)") },
                        visualTransformation = PasswordVisualTransformation(),
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                }

                error?.let { Text(it, color = RoseDel, fontSize = 12.5.sp) }

                StudioPrimaryButton(
                    text = if (busy) "Подключение…" else "Войти",
                    containerColor = EmeraldAdd,
                    contentColor = Color(0xFF03150E),
                    enabled = !busy && (if (usePairCode) pairCode.length == 6 else manualKey.isNotBlank()),
                    modifier = Modifier.fillMaxWidth(),
                    onClick = {
                        busy = true
                        error = null
                        scope.launch {
                            try {
                                val cleanUrl = url.trim().trimEnd('/')
                                val resolvedKey = if (usePairCode) {
                                    McpApiClient.pairWithCode(cleanUrl, pairCode, Build.MODEL ?: "Android Phone")
                                } else {
                                    val k = manualKey.trim()
                                    McpApiClient(cleanUrl, k).fetchState()
                                    k
                                }
                                onConnected(cleanUrl, resolvedKey)
                            } catch (e: Exception) {
                                error = e.message ?: "Ошибка подключения"
                            } finally {
                                busy = false
                            }
                        }
                    },
                )
            }
        }
    }
}

@Composable
private fun DashboardScreen(
    serverUrl: String,
    apiKey: String,
    onDisconnect: () -> Unit,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val client = remember(serverUrl, apiKey) { McpApiClient(serverUrl, apiKey) }

    var snapshot by remember { mutableStateOf(StudioSnapshot()) }
    var online by remember { mutableStateOf(false) }
    var tab by remember { mutableIntStateOf(0) }
    var pendingApproval by remember { mutableStateOf<PendingApproval?>(null) }
    var browseState by remember { mutableStateOf<BrowseResponse?>(null) }
    var keys by remember { mutableStateOf<List<McpKeyItem>>(emptyList()) }
    var remoteInfo by remember { mutableStateOf<RemoteInfo?>(null) }
    var geminiTask by remember { mutableStateOf("") }
    var includePromptInTask by remember { mutableStateOf(true) }
    var expandedFile by remember { mutableStateOf<String?>(null) }
    var createdSecretDialog by remember { mutableStateOf<Pair<String, String>?>(null) }
    var showCreateKeyDialog by remember { mutableStateOf(false) }
    var toastMsg by remember { mutableStateOf<String?>(null) }
    var availableUpdate by remember { mutableStateOf<UpdateInfo?>(null) }
    var updateProgress by remember { mutableStateOf<Float?>(null) }

    val modeColor by animateColorAsState(
        targetValue = when (snapshot.mode) {
            PermissionMode.DEFAULT -> BlueDefault
            PermissionMode.AUTO -> EmeraldAdd
            PermissionMode.TURBO -> AmberTurbo
        },
        label = "modeAccent",
    )

    fun vibrate() {
        try {
            val vib = context.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
            if (Build.VERSION.SDK_INT >= 26) {
                vib?.vibrate(VibrationEffect.createOneShot(40, VibrationEffect.DEFAULT_AMPLITUDE))
            }
        } catch (_: Exception) {
        }
    }

    fun copyText(label: String, text: String) {
        val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
        cm?.setPrimaryClip(ClipData.newPlainText(label, text))
        toastMsg = "Скопировано"
    }

    fun buildTaskPayload(): String {
        val task = geminiTask.trim()
        if (!includePromptInTask) return task
        val base = remoteInfo?.geminiPrompt.orEmpty()
        return when {
            task.isEmpty() -> base
            base.isEmpty() -> task
            else -> "$base\n\n---\nЗадача:\n$task"
        }
    }

    fun openGeminiWithTask() {
        val payload = buildTaskPayload()
        if (payload.isNotBlank()) copyText("Gemini Task", payload)
        runCatching {
            val intent = Intent(Intent.ACTION_VIEW, Uri.parse("https://gemini.google.com/app")).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(intent)
        }.onFailure { toastMsg = "Не удалось открыть Gemini" }
    }

    LaunchedEffect(client) {
        client.streamEvents(
            onConnectionChanged = { online = it },
            onState = { st ->
                snapshot = st
                pendingApproval = st.pendingApprovals.firstOrNull()
            },
            onActivity = { ev, totals, files ->
                snapshot = snapshot.copy(
                    totals = totals,
                    fileStats = files,
                    recentEvents = (listOf(ev) + snapshot.recentEvents).take(80),
                )
            },
            onApprovalRequested = { app ->
                pendingApproval = app
                vibrate()
            },
            onApprovalResolved = { id ->
                if (pendingApproval?.id == id) pendingApproval = null
            },
        )
    }

    LaunchedEffect(online) {
        if (online && remoteInfo == null) {
            runCatching { remoteInfo = client.fetchRemoteInfo() }
        }
    }

    LaunchedEffect(tab, online) {
        if (online && tab == 2 && browseState == null) {
            runCatching { browseState = client.browse("") }
        }
        if (online && tab == 3) {
            runCatching { keys = client.listKeys() }
            runCatching { remoteInfo = client.fetchRemoteInfo() }
        }
    }

    LaunchedEffect(serverUrl) {
        availableUpdate = AppUpdater.checkForUpdate(serverUrl)
    }

    Scaffold(
        containerColor = BgCanvas,
        topBar = {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .statusBarsPadding()
                    .padding(horizontal = 16.dp, vertical = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(9.dp)) {
                    Text("MCP Studio", fontSize = 17.sp, fontWeight = FontWeight.Bold, color = TextPrimary)
                    Row(
                        modifier = Modifier
                            .clip(RoundedCornerShape(99.dp))
                            .background(Color(0x10FFFFFF))
                            .border(1.dp, Hairline, RoundedCornerShape(99.dp))
                            .padding(horizontal = 8.dp, vertical = 3.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(5.dp),
                    ) {
                        Box(Modifier.size(6.dp).clip(CircleShape).background(if (online) EmeraldAdd else RoseDel))
                        Text(if (online) "В сети" else "Нет связи", fontSize = 10.5.sp, color = TextDim)
                    }
                }
                Box(
                    modifier = Modifier
                        .clip(RoundedCornerShape(8.dp))
                        .background(modeColor.copy(alpha = 0.13f))
                        .border(1.dp, modeColor.copy(alpha = 0.38f), RoundedCornerShape(8.dp))
                        .padding(horizontal = 10.dp, vertical = 4.dp),
                ) {
                    Text(snapshot.mode.label.uppercase(), fontSize = 10.5.sp, fontFamily = FontFamily.Monospace, fontWeight = FontWeight.Bold, color = modeColor)
                }
            }
        },
        bottomBar = {
            NavigationBar(containerColor = Color(0xFF0C0F16), tonalElevation = 0.dp) {
                val navColors = NavigationBarItemDefaults.colors(
                    selectedIconColor = TextPrimary,
                    selectedTextColor = TextPrimary,
                    indicatorColor = SurfaceElev,
                    unselectedIconColor = TextMuted,
                    unselectedTextColor = TextMuted,
                )
                NavigationBarItem(selected = tab == 0, onClick = { tab = 0 }, icon = { Icon(Icons.AutoMirrored.Outlined.ShowChart, null) }, label = { Text("Главная", fontSize = 11.sp) }, colors = navColors)
                NavigationBarItem(selected = tab == 1, onClick = { tab = 1 }, icon = { Icon(Icons.Outlined.Description, null) }, label = { Text("Файлы", fontSize = 11.sp) }, colors = navColors)
                NavigationBarItem(selected = tab == 2, onClick = { tab = 2 }, icon = { Icon(Icons.Outlined.Folder, null) }, label = { Text("Папка", fontSize = 11.sp) }, colors = navColors)
                NavigationBarItem(selected = tab == 3, onClick = { tab = 3 }, icon = { Icon(Icons.Outlined.AutoAwesome, null) }, label = { Text("Gemini", fontSize = 11.sp) }, colors = navColors)
            }
        },
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .padding(horizontal = 14.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            toastMsg?.let {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(10.dp))
                        .background(SurfaceElev)
                        .border(1.dp, HairlineStrong, RoundedCornerShape(10.dp))
                        .clickable { toastMsg = null }
                        .padding(horizontal = 12.dp, vertical = 9.dp),
                ) {
                    Text(it, color = TextPrimary, fontSize = 12.sp)
                }
            }

            availableUpdate?.let { info ->
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(14.dp))
                        .background(Color(0xFF064E3B).copy(alpha = 0.25f))
                        .border(1.dp, EmeraldAdd.copy(alpha = 0.35f), RoundedCornerShape(14.dp))
                        .padding(12.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text("Доступна v${info.version}", fontWeight = FontWeight.Bold, color = TextPrimary, fontSize = 13.sp)
                            Text(info.notes, color = TextDim, fontSize = 11.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                        Spacer(Modifier.width(10.dp))
                        StudioPrimaryButton(
                            text = if (updateProgress != null) "Загрузка…" else "Обновить",
                            height = 36.dp,
                            containerColor = EmeraldAdd,
                            contentColor = Color(0xFF04130D),
                            enabled = updateProgress == null,
                            onClick = {
                                updateProgress = 0f
                                scope.launch {
                                    runCatching {
                                        val apk = AppUpdater.downloadAndVerifyApk(context, info) { p -> updateProgress = p }
                                        AppUpdater.installApk(context, apk)
                                    }.onFailure { toastMsg = it.message ?: "Ошибка обновления" }
                                    updateProgress = null
                                }
                            },
                        )
                    }
                    updateProgress?.let { p ->
                        LinearProgressIndicator(progress = { p }, modifier = Modifier.fillMaxWidth(), color = EmeraldAdd)
                    }
                }
            }

            when (tab) {
                0 -> PulseTab(
                    snapshot = snapshot,
                    modeColor = modeColor,
                    geminiTask = geminiTask,
                    includePrompt = includePromptInTask,
                    onOpenFolderTab = { tab = 2 },
                    onTaskChange = { geminiTask = it },
                    onToggleIncludePrompt = { includePromptInTask = !includePromptInTask },
                    onCopyTask = {
                        val payload = buildTaskPayload()
                        if (payload.isBlank()) toastMsg = "Напишите задачу"
                        else copyText("Gemini Task", payload)
                    },
                    onOpenGemini = { openGeminiWithTask() },
                    onSelectMode = { m ->
                        snapshot = snapshot.copy(mode = m)
                        scope.launch {
                            runCatching { client.setMode(m) }
                                .onFailure { toastMsg = it.message }
                        }
                    },
                    onClear = { scope.launch { runCatching { client.clearActivity() } } },
                )
                1 -> FilesTab(
                    files = snapshot.fileStats,
                    events = snapshot.recentEvents,
                    expandedFile = expandedFile,
                    onToggle = { p -> expandedFile = if (expandedFile == p) null else p },
                )
                2 -> FolderTab(
                    snapshot = snapshot,
                    browseState = browseState,
                    onBrowse = { path ->
                        scope.launch {
                            runCatching { browseState = client.browse(path) }
                                .onFailure { toastMsg = it.message }
                        }
                    },
                    onSelectRoot = { path ->
                        scope.launch {
                            runCatching {
                                val applied = client.setRoot(path)
                                snapshot = snapshot.copy(allowedRoot = applied)
                                toastMsg = "Папка обновлена"
                            }.onFailure { toastMsg = it.message }
                        }
                    },
                )
                3 -> GeminiHubTab(
                    keys = keys,
                    remoteInfo = remoteInfo,
                    promptConfig = snapshot.promptConfig,
                    currentMode = snapshot.mode,
                    onCopy = { label, text -> copyText(label, text) },
                    onRefreshRemote = {
                        scope.launch {
                            runCatching { remoteInfo = client.fetchRemoteInfo() }
                                .onFailure { toastMsg = it.message }
                        }
                    },
                    onSavePromptConfig = { cfg ->
                        scope.launch {
                            runCatching {
                                val saved = client.updatePromptConfig(cfg)
                                snapshot = snapshot.copy(promptConfig = saved)
                                remoteInfo = client.fetchRemoteInfo()
                                toastMsg = "Промпт сохранён"
                            }.onFailure { toastMsg = it.message }
                        }
                    },
                    onResetPromptConfig = {
                        scope.launch {
                            runCatching {
                                val saved = client.resetPromptConfig()
                                snapshot = snapshot.copy(promptConfig = saved)
                                remoteInfo = client.fetchRemoteInfo()
                                toastMsg = "Настройки сброшены"
                            }.onFailure { toastMsg = it.message }
                        }
                    },
                    onCreate = { showCreateKeyDialog = true },
                    onRotate = { id ->
                        scope.launch {
                            runCatching {
                                val (k, secret) = client.rotateKey(id)
                                createdSecretDialog = k.name to secret
                                keys = client.listKeys()
                            }.onFailure { toastMsg = it.message }
                        }
                    },
                    onRevoke = { id ->
                        scope.launch {
                            runCatching {
                                client.revokeKey(id)
                                keys = client.listKeys()
                                toastMsg = "Ключ отозван"
                            }.onFailure { toastMsg = it.message }
                        }
                    },
                    onCheckUpdate = {
                        scope.launch {
                            val u = AppUpdater.checkForUpdate(serverUrl)
                            if (u != null) availableUpdate = u
                            else toastMsg = "Актуальная версия v${AppUpdater.CURRENT_VERSION_NAME}"
                        }
                    },
                    onDisconnect = onDisconnect,
                )
            }
        }
    }

    pendingApproval?.let { req ->
        AlertDialog(
            onDismissRequest = {},
            containerColor = Surface,
            title = { Text(req.summary, fontWeight = FontWeight.Bold, color = TextPrimary) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(10.dp))
                            .background(SurfaceRecessed)
                            .border(1.dp, Hairline, RoundedCornerShape(10.dp))
                            .padding(10.dp),
                    ) {
                        Text(req.command ?: req.path ?: humanToolLabel(req.tool), fontFamily = FontFamily.Monospace, fontSize = 12.sp, color = TextPrimary)
                    }
                    if (req.estimatedAdded != null || req.estimatedRemoved != null) {
                        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                            Text("+${req.estimatedAdded ?: 0}", color = EmeraldAdd, fontFamily = FontFamily.Monospace, fontWeight = FontWeight.Bold)
                            Text("−${req.estimatedRemoved ?: 0}", color = RoseDel, fontFamily = FontFamily.Monospace, fontWeight = FontWeight.Bold)
                        }
                    }
                }
            },
            confirmButton = {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    StudioTonalButton(
                        text = "На сессию",
                        height = 40.dp,
                        contentColor = Color(0xFFBFDBFE),
                        containerColor = BlueDefault.copy(alpha = 0.16f),
                        borderColor = BlueDefault.copy(alpha = 0.4f),
                        onClick = {
                            pendingApproval = null
                            scope.launch { runCatching { client.decideApproval(req.id, approved = true, rememberForSession = true) } }
                        },
                    )
                    StudioPrimaryButton(
                        text = "Разрешить",
                        height = 40.dp,
                        containerColor = EmeraldAdd,
                        contentColor = Color(0xFF04130D),
                        onClick = {
                            pendingApproval = null
                            scope.launch { runCatching { client.decideApproval(req.id, approved = true, rememberForSession = false) } }
                        },
                    )
                }
            },
            dismissButton = {
                StudioDangerButton(
                    text = "Отклонить",
                    height = 40.dp,
                    onClick = {
                        pendingApproval = null
                        scope.launch { runCatching { client.decideApproval(req.id, approved = false, rememberForSession = false) } }
                    },
                )
            },
        )
    }

    if (showCreateKeyDialog) {
        var name by remember { mutableStateOf("Gemini Client") }
        var isAdmin by remember { mutableStateOf(false) }
        AlertDialog(
            onDismissRequest = { showCreateKeyDialog = false },
            containerColor = Surface,
            title = { Text("Новый ключ", color = TextPrimary) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    OutlinedTextField(value = name, onValueChange = { name = it }, label = { Text("Название") }, singleLine = true)
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween, modifier = Modifier.fillMaxWidth()) {
                        Text("Полный доступ (admin)", fontSize = 13.sp, color = TextDim)
                        Switch(checked = isAdmin, onCheckedChange = { isAdmin = it })
                    }
                }
            },
            confirmButton = {
                StudioPrimaryButton(
                    text = "Создать",
                    height = 40.dp,
                    onClick = {
                        showCreateKeyDialog = false
                        scope.launch {
                            runCatching {
                                val (k, secret) = client.createKey(name.ifBlank { "Gemini Client" }, isAdmin)
                                createdSecretDialog = k.name to secret
                                keys = client.listKeys()
                            }.onFailure { toastMsg = it.message }
                        }
                    },
                )
            },
            dismissButton = { TextButton(onClick = { showCreateKeyDialog = false }) { Text("Отмена", color = TextDim) } },
        )
    }

    createdSecretDialog?.let { (name, secret) ->
        AlertDialog(
            onDismissRequest = { createdSecretDialog = null },
            containerColor = Surface,
            title = { Text(name, color = TextPrimary) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("Сохраните сейчас — показывается один раз.", fontSize = 12.sp, color = TextDim)
                    Text(secret, fontFamily = FontFamily.Monospace, fontSize = 12.sp, color = EmeraldAdd)
                }
            },
            confirmButton = {
                StudioPrimaryButton(
                    text = "Копировать",
                    height = 40.dp,
                    onClick = {
                        copyText(name, secret)
                        createdSecretDialog = null
                    },
                )
            },
            dismissButton = { TextButton(onClick = { createdSecretDialog = null }) { Text("Закрыть", color = TextDim) } },
        )
    }
}

// ---------- Tab 0: Главная ----------
@Composable
private fun PulseTab(
    snapshot: StudioSnapshot,
    modeColor: Color,
    geminiTask: String,
    includePrompt: Boolean,
    onOpenFolderTab: () -> Unit,
    onTaskChange: (String) -> Unit,
    onToggleIncludePrompt: () -> Unit,
    onCopyTask: () -> Unit,
    onOpenGemini: () -> Unit,
    onSelectMode: (PermissionMode) -> Unit,
    onClear: () -> Unit,
) {
    val animAdded by animateIntAsState(snapshot.totals.linesAdded, label = "added")
    val animRemoved by animateIntAsState(snapshot.totals.linesRemoved, label = "removed")
    val animFiles by animateIntAsState(snapshot.totals.filesEdited, label = "files")
    val animCalls by animateIntAsState(snapshot.totals.calls, label = "calls")

    LazyColumn(verticalArrangement = Arrangement.spacedBy(12.dp), modifier = Modifier.fillMaxSize()) {
        // Quick tappable active folder chip
        item {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(13.dp))
                    .background(Surface)
                    .border(1.dp, Hairline, RoundedCornerShape(13.dp))
                    .clickable(onClick = onOpenFolderTab)
                    .padding(horizontal = 12.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Box(
                    modifier = Modifier
                        .size(30.dp)
                        .clip(RoundedCornerShape(8.dp))
                        .background(modeColor.copy(alpha = 0.14f)),
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(Icons.Outlined.Folder, null, tint = modeColor, modifier = Modifier.size(16.dp))
                }
                Column(modifier = Modifier.weight(1f)) {
                    Text(folderBaseName(snapshot.allowedRoot), fontSize = 13.sp, fontWeight = FontWeight.Bold, color = TextPrimary, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text("Папка для Gemini · нажмите, чтобы сменить", fontSize = 10.5.sp, color = TextMuted)
                }
                Icon(Icons.Outlined.ChevronRight, null, tint = TextMuted, modifier = Modifier.size(18.dp))
            }
        }

        // Motion telemetry card
        item {
            ObsidianGlassCard(accentColor = modeColor) {
                Column {
                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                        Text("Активность", fontWeight = FontWeight.SemiBold, fontSize = 14.sp, color = TextPrimary)
                        StudioTonalButton(text = "Очистить", height = 30.dp, onClick = onClear)
                    }
                    Spacer(Modifier.height(10.dp))
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(155.dp)
                            .clip(RoundedCornerShape(13.dp))
                            .background(SurfaceRecessed)
                            .border(1.dp, Hairline, RoundedCornerShape(13.dp))
                    ) {
                        MotionTelemetryCanvas(
                            mode = snapshot.mode,
                            latestEvent = snapshot.recentEvents.firstOrNull(),
                            modifier = Modifier.fillMaxSize(),
                        )
                        Text(
                            snapshot.recentEvents.firstOrNull()?.let { ev ->
                                val target = ev.command ?: ev.path?.let { splitFilePath(it).first } ?: ""
                                if (target.isNotBlank()) "${humanToolLabel(ev.tool)}: $target" else humanToolLabel(ev.tool)
                            } ?: "Готов — ждём команд Gemini",
                            color = TextDim,
                            fontSize = 11.sp,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.align(Alignment.BottomStart).padding(10.dp),
                        )
                    }
                    Spacer(Modifier.height(10.dp))
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(12.dp))
                            .background(SurfaceRecessed)
                            .border(1.dp, Hairline, RoundedCornerShape(12.dp))
                            .padding(vertical = 10.dp),
                    ) {
                        MetricCell("Добавлено", "+$animAdded", EmeraldAdd, Modifier.weight(1f))
                        Box(Modifier.width(1.dp).height(32.dp).background(Hairline))
                        MetricCell("Убрано", "−$animRemoved", RoseDel, Modifier.weight(1f))
                        Box(Modifier.width(1.dp).height(32.dp).background(Hairline))
                        MetricCell("Файлов", "$animFiles", TextPrimary, Modifier.weight(1f))
                        Box(Modifier.width(1.dp).height(32.dp).background(Hairline))
                        MetricCell("Действий", "$animCalls", CyanInfo, Modifier.weight(1f))
                    }
                }
            }
        }

        // Mode switcher with plain subtitles
        item {
            ObsidianGlassCard(accentColor = modeColor) {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                        Text("Режим доступа", fontWeight = FontWeight.SemiBold, fontSize = 14.sp, color = TextPrimary)
                        Text("что можно Gemini", fontSize = 11.sp, color = TextMuted)
                    }
                    BoxWithConstraints(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(52.dp)
                            .clip(RoundedCornerShape(12.dp))
                            .background(SurfaceRecessed)
                            .border(1.dp, Hairline, RoundedCornerShape(12.dp))
                            .padding(3.dp),
                    ) {
                        val segWidth = maxWidth / 3
                        val idx = PermissionMode.entries.indexOf(snapshot.mode).coerceAtLeast(0)
                        val offsetX by animateDpAsState(
                            targetValue = segWidth * idx,
                            animationSpec = spring(stiffness = Spring.StiffnessMediumLow, dampingRatio = Spring.DampingRatioLowBouncy),
                            label = "modeThumb",
                        )
                        Box(
                            modifier = Modifier
                                .offset(x = offsetX)
                                .width(segWidth)
                                .height(46.dp)
                                .clip(RoundedCornerShape(9.dp))
                                .background(Brush.verticalGradient(colors = listOf(Color(0xFF22293A), Color(0xFF171C28))))
                                .border(1.dp, modeColor.copy(alpha = 0.5f), RoundedCornerShape(9.dp)),
                        )
                        Row(modifier = Modifier.fillMaxSize()) {
                            PermissionMode.entries.forEach { m ->
                                val active = snapshot.mode == m
                                val modeIcon = when (m) {
                                    PermissionMode.DEFAULT -> Icons.Rounded.Shield
                                    PermissionMode.AUTO -> Icons.Rounded.AutoAwesome
                                    PermissionMode.TURBO -> Icons.Rounded.Bolt
                                }
                                Box(
                                    modifier = Modifier
                                        .weight(1f)
                                        .fillMaxSize()
                                        .clickable(
                                            interactionSource = remember { MutableInteractionSource() },
                                            indication = null,
                                        ) { onSelectMode(m) },
                                    contentAlignment = Alignment.Center,
                                ) {
                                    Column(horizontalAlignment = Alignment.CenterHorizontally) {
                                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                                            Icon(modeIcon, null, tint = if (active) modeColor else TextMuted, modifier = Modifier.size(13.dp))
                                            Text(m.label, color = if (active) TextPrimary else TextMuted, fontWeight = if (active) FontWeight.Bold else FontWeight.SemiBold, fontSize = 12.sp)
                                        }
                                        Text(modeSubtitle(m), color = if (active) TextDim else TextMuted, fontSize = 9.5.sp)
                                    }
                                }
                            }
                        }
                    }
                    val editPolicy = if (snapshot.mode == PermissionMode.DEFAULT) "Спросить" to BlueDefault else "Авто" to EmeraldAdd
                    val cmdPolicy = when (snapshot.mode) {
                        PermissionMode.DEFAULT -> "Спросить" to BlueDefault
                        PermissionMode.AUTO -> "Чтение авто" to AmberTurbo
                        PermissionMode.TURBO -> "Авто" to EmeraldAdd
                    }
                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        PermissionPill("Чтение", "Авто", EmeraldAdd, Modifier.weight(1f))
                        PermissionPill("Правки", editPolicy.first, editPolicy.second, Modifier.weight(1f))
                        PermissionPill("Команды", cmdPolicy.first, cmdPolicy.second, Modifier.weight(1f))
                    }
                }
            }
        }

        // Gemini Composer with quick starter chips
        item {
            ObsidianGlassCard(accentColor = EmeraldAdd) {
                Column(verticalArrangement = Arrangement.spacedBy(9.dp)) {
                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                        Text("Написать в Gemini", fontWeight = FontWeight.SemiBold, fontSize = 14.sp, color = TextPrimary)
                        Text(
                            if (snapshot.promptConfig.summaryStyle == "compact") "Таблица" else "Карточка",
                            fontSize = 10.sp,
                            fontFamily = FontFamily.Monospace,
                            color = EmeraldAdd,
                        )
                    }
                    LazyRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        val chips = listOf(
                            "Найти баги" to "Проверь проект на ошибки и предложи конкретные исправления.",
                            "Объяснить" to "Кратко объясни структуру проекта и главные файлы.",
                            "Улучшить UI" to "Улучши интерфейс, сделай его чище и понятнее.",
                        )
                        items(chips) { (label, text) ->
                            Box(
                                modifier = Modifier
                                    .clip(RoundedCornerShape(99.dp))
                                    .background(Color(0x12FFFFFF))
                                    .border(1.dp, Hairline, RoundedCornerShape(99.dp))
                                    .clickable { onTaskChange(text) }
                                    .padding(horizontal = 11.dp, vertical = 5.dp),
                            ) {
                                Text(label, fontSize = 11.sp, color = TextDim, fontWeight = FontWeight.SemiBold)
                            }
                        }
                    }
                    OutlinedTextField(
                        value = geminiTask,
                        onValueChange = onTaskChange,
                        placeholder = { Text("Опишите задачу для Gemini…", fontSize = 12.5.sp, color = TextMuted) },
                        modifier = Modifier.fillMaxWidth(),
                        minLines = 2,
                        maxLines = 4,
                    )
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        SegmentedPill(
                            text = if (includePrompt) "+ Промпт ✓" else "+ Промпт",
                            active = includePrompt,
                            onClick = onToggleIncludePrompt,
                        )
                        Row(horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                            StudioTonalButton(text = "Копия", height = 34.dp, onClick = onCopyTask)
                            StudioPrimaryButton(
                                text = "В Gemini →",
                                height = 34.dp,
                                containerColor = EmeraldAdd,
                                contentColor = Color(0xFF03150E),
                                onClick = onOpenGemini,
                            )
                        }
                    }
                }
            }
        }

        if (snapshot.recentEvents.isNotEmpty()) {
            item {
                Text("Последние действия", fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = TextDim, modifier = Modifier.padding(start = 4.dp, top = 2.dp))
            }
            items(snapshot.recentEvents.take(6)) { ev ->
                ActivityEventRow(ev)
            }
        }
        item { Spacer(Modifier.height(6.dp)) }
    }
}

@Composable
private fun ActivityEventRow(ev: ActivityEvent) {
    val target = ev.command ?: ev.path?.let { splitFilePath(it).first } ?: ev.note ?: ""
    val rightColor = if (ev.status == "ok") EmeraldAdd else RoseDel
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .background(Surface)
            .border(1.dp, Hairline, RoundedCornerShape(12.dp))
            .padding(horizontal = 12.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween,
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Text(humanToolLabel(ev.tool), fontWeight = FontWeight.SemiBold, fontSize = 12.5.sp, color = TextPrimary)
            if (target.isNotBlank()) {
                Text(target, fontFamily = FontFamily.Monospace, fontSize = 11.sp, color = TextMuted, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
        Spacer(Modifier.width(8.dp))
        Text(
            if (ev.linesAdded > 0 || ev.linesRemoved > 0) "+${ev.linesAdded} −${ev.linesRemoved}" else "${ev.durationMs}ms",
            fontFamily = FontFamily.Monospace,
            fontSize = 11.sp,
            color = rightColor,
        )
    }
}

@Composable
private fun PermissionPill(label: String, value: String, dotColor: Color, modifier: Modifier) {
    Column(
        modifier = modifier
            .clip(RoundedCornerShape(10.dp))
            .background(SurfaceRecessed)
            .border(1.dp, Hairline, RoundedCornerShape(10.dp))
            .padding(horizontal = 9.dp, vertical = 7.dp),
        verticalArrangement = Arrangement.spacedBy(2.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
            Box(Modifier.size(6.dp).clip(CircleShape).background(dotColor))
            Text(label, fontSize = 10.sp, color = TextMuted, fontWeight = FontWeight.SemiBold)
        }
        Text(value, fontSize = 11.sp, color = TextPrimary, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

@Composable
private fun MetricCell(label: String, value: String, color: Color, modifier: Modifier) {
    Column(modifier = modifier, horizontalAlignment = Alignment.CenterHorizontally) {
        Text(label, fontSize = 10.sp, color = TextMuted)
        Spacer(Modifier.height(2.dp))
        Text(value, fontSize = 15.sp, fontWeight = FontWeight.Bold, fontFamily = FontFamily.Monospace, color = color, maxLines = 1)
    }
}

// ---------- Tab 1: Файлы (Изменённые | История) ----------
@Composable
private fun FilesTab(
    files: List<FileStat>,
    events: List<ActivityEvent>,
    expandedFile: String?,
    onToggle: (String) -> Unit,
) {
    var subTab by remember { mutableIntStateOf(0) }
    Column(verticalArrangement = Arrangement.spacedBy(10.dp), modifier = Modifier.fillMaxSize()) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(11.dp))
                .background(SurfaceRecessed)
                .border(1.dp, Hairline, RoundedCornerShape(11.dp))
                .padding(3.dp),
            horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            SegmentedPill("Изменённые (${files.size})", subTab == 0, Modifier.weight(1f)) { subTab = 0 }
            SegmentedPill("История (${events.size})", subTab == 1, Modifier.weight(1f)) { subTab = 1 }
        }

        if (subTab == 0) {
            if (files.isEmpty()) {
                Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    Text("Изменённых файлов пока нет.", color = TextMuted, fontSize = 13.sp)
                }
            } else {
                LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxSize()) {
                    items(files, key = { it.path }) { f ->
                        val (baseName, dir) = splitFilePath(f.path)
                        val total = (f.linesAdded + f.linesRemoved).coerceAtLeast(1)
                        val addRatio by animateFloatAsState(f.linesAdded.toFloat() / total, spring(), label = "addRatio")
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(14.dp))
                                .background(Surface)
                                .border(1.dp, Hairline, RoundedCornerShape(14.dp))
                                .clickable { onToggle(f.path) }
                                .padding(13.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(baseName, fontWeight = FontWeight.Bold, fontSize = 13.sp, color = TextPrimary, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                    Text(if (dir.isNotBlank()) dir else (if (f.created) "Создан" else "Изменён"), fontFamily = FontFamily.Monospace, fontSize = 10.5.sp, color = TextMuted, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                }
                                Spacer(Modifier.width(8.dp))
                                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                    Text("+${f.linesAdded}", color = EmeraldAdd, fontFamily = FontFamily.Monospace, fontWeight = FontWeight.Bold, fontSize = 11.5.sp)
                                    Text("−${f.linesRemoved}", color = RoseDel, fontFamily = FontFamily.Monospace, fontWeight = FontWeight.Bold, fontSize = 11.5.sp)
                                }
                            }
                            Box(modifier = Modifier.fillMaxWidth().height(3.dp).clip(RoundedCornerShape(99.dp)).background(RoseDel)) {
                                Box(modifier = Modifier.fillMaxWidth(addRatio).height(3.dp).background(EmeraldAdd))
                            }
                            if (expandedFile == f.path && f.lastDiff.isNotEmpty()) {
                                Column(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clip(RoundedCornerShape(9.dp))
                                        .background(Color(0xFF07090E))
                                        .padding(8.dp),
                                ) {
                                    f.lastDiff.take(40).forEach { dl ->
                                        val bg = when (dl.type) {
                                            "add" -> EmeraldAdd.copy(alpha = 0.14f)
                                            "del" -> RoseDel.copy(alpha = 0.14f)
                                            else -> Color.Transparent
                                        }
                                        val fg = when (dl.type) {
                                            "add" -> EmeraldAdd
                                            "del" -> RoseDel
                                            else -> TextMuted
                                        }
                                        val sign = when (dl.type) {
                                            "add" -> "+"
                                            "del" -> "-"
                                            else -> " "
                                        }
                                        Text(
                                            "$sign ${dl.line}",
                                            fontFamily = FontFamily.Monospace,
                                            fontSize = 11.sp,
                                            color = fg,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                            modifier = Modifier.fillMaxWidth().background(bg).padding(horizontal = 4.dp),
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }
        } else {
            if (events.isEmpty()) {
                Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    Text("История действий пока пуста.", color = TextMuted, fontSize = 13.sp)
                }
            } else {
                LazyColumn(verticalArrangement = Arrangement.spacedBy(7.dp), modifier = Modifier.fillMaxSize()) {
                    items(events, key = { it.id }) { ev ->
                        ActivityEventRow(ev)
                    }
                }
            }
        }
    }
}

// ---------- Tab 2: Папка ----------
@Composable
private fun FolderTab(
    snapshot: StudioSnapshot,
    browseState: BrowseResponse?,
    onBrowse: (String) -> Unit,
    onSelectRoot: (String) -> Unit,
) {
    Column(verticalArrangement = Arrangement.spacedBy(10.dp), modifier = Modifier.fillMaxSize()) {
        ObsidianGlassCard(accentColor = EmeraldAdd) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("Папка для Gemini", fontSize = 14.sp, fontWeight = FontWeight.Bold, color = TextPrimary)
                Text(folderBaseName(snapshot.allowedRoot), fontSize = 16.sp, fontWeight = FontWeight.ExtraBold, color = EmeraldAdd)
                Text(snapshot.allowedRoot.ifBlank { "Загрузка…" }, fontFamily = FontFamily.Monospace, fontSize = 11.sp, color = TextDim)
                LazyRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    items(snapshot.quickFolders) { qf ->
                        SegmentedPill(qf.label, snapshot.allowedRoot.equals(qf.path, ignoreCase = true)) {
                            onSelectRoot(qf.path)
                        }
                    }
                }
            }
        }

        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            StudioTonalButton(
                text = "↑ Назад",
                height = 38.dp,
                enabled = browseState?.parent != null,
                onClick = { browseState?.parent?.let(onBrowse) },
            )
            Text(
                browseState?.current?.ifBlank { "Диски ПК" } ?: "Диски ПК",
                fontFamily = FontFamily.Monospace,
                fontSize = 11.sp,
                color = TextDim,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            StudioPrimaryButton(
                text = "Выбрать",
                containerColor = EmeraldAdd,
                contentColor = Color(0xFF03150E),
                height = 38.dp,
                enabled = !browseState?.current.isNullOrBlank(),
                onClick = { browseState?.current?.takeIf(String::isNotBlank)?.let(onSelectRoot) },
            )
        }

        LazyColumn(verticalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.weight(1f)) {
            items(browseState?.entries.orEmpty()) { entry ->
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(11.dp))
                        .background(Surface)
                        .border(1.dp, Hairline, RoundedCornerShape(11.dp))
                        .clickable { onBrowse(entry.path) }
                        .padding(horizontal = 13.dp, vertical = 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Icon(Icons.Outlined.Folder, null, tint = TextDim, modifier = Modifier.size(18.dp))
                    Text(entry.name, fontSize = 13.5.sp, color = TextPrimary, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
        }
    }
}

// ---------- Tab 3: Gemini Hub (Подключение | Промпт | Ключи) ----------
@Composable
private fun GeminiHubTab(
    keys: List<McpKeyItem>,
    remoteInfo: RemoteInfo?,
    promptConfig: PromptConfig,
    currentMode: PermissionMode,
    onCopy: (String, String) -> Unit,
    onRefreshRemote: () -> Unit,
    onSavePromptConfig: (PromptConfig) -> Unit,
    onResetPromptConfig: () -> Unit,
    onCreate: () -> Unit,
    onRotate: (String) -> Unit,
    onRevoke: (String) -> Unit,
    onCheckUpdate: () -> Unit,
    onDisconnect: () -> Unit,
) {
    var section by remember { mutableIntStateOf(0) }
    var showSecret by remember { mutableStateOf(false) }
    var pStyle by remember(promptConfig.summaryStyle) { mutableStateOf(promptConfig.summaryStyle) }
    var pLang by remember(promptConfig.language) { mutableStateOf(promptConfig.language) }
    var pAutoCard by remember(promptConfig.autoSummaryCard) { mutableStateOf(promptConfig.autoSummaryCard) }
    var pIncludePerms by remember(promptConfig.includePermissions) { mutableStateOf(promptConfig.includePermissions) }
    var pSystemPrefix by remember(promptConfig.systemPrefix) { mutableStateOf(promptConfig.systemPrefix) }
    var pCustomRules by remember(promptConfig.customRules) { mutableStateOf(promptConfig.customRules) }

    Column(verticalArrangement = Arrangement.spacedBy(10.dp), modifier = Modifier.fillMaxSize()) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(12.dp))
                .background(SurfaceRecessed)
                .border(1.dp, Hairline, RoundedCornerShape(12.dp))
                .padding(3.dp),
            horizontalArrangement = Arrangement.spacedBy(3.dp),
        ) {
            SegmentedPill("Подключение", section == 0, Modifier.weight(1.1f)) { section = 0 }
            SegmentedPill("Промпт", section == 1, Modifier.weight(0.9f)) { section = 1 }
            SegmentedPill("Ключи", section == 2, Modifier.weight(0.85f)) { section = 2 }
        }

        LazyColumn(verticalArrangement = Arrangement.spacedBy(10.dp), modifier = Modifier.weight(1f)) {
            when (section) {
                0 -> {
                    item {
                        ObsidianGlassCard(accentColor = EmeraldAdd) {
                            Column(verticalArrangement = Arrangement.spacedBy(9.dp)) {
                                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                        StepBadge("1", EmeraldAdd)
                                        Text("Адрес MCP для Gemini", fontWeight = FontWeight.Bold, fontSize = 13.5.sp, color = TextPrimary)
                                    }
                                    StudioTonalButton(text = "Обновить", height = 30.dp, onClick = onRefreshRemote, icon = Icons.Outlined.Refresh)
                                }
                                Text("В Gemini → Connectors → Custom вставьте один из адресов:", fontSize = 11.5.sp, color = TextDim)
                                if (remoteInfo == null) {
                                    Text("Загрузка адресов…", color = TextMuted, fontSize = 12.sp)
                                } else {
                                    val urls = listOf(
                                        Triple("TURBO · реком.", remoteInfo.modeUrls.turbo, AmberTurbo),
                                        Triple("AUTO", remoteInfo.modeUrls.auto, EmeraldAdd),
                                        Triple("DEFAULT", remoteInfo.modeUrls.default, BlueDefault),
                                        Triple("LIVE", remoteInfo.dynamicUrl, CyanInfo),
                                    )
                                    urls.forEach { (tag, url, col) ->
                                        val isActive = tag.startsWith(currentMode.apiValue, ignoreCase = true)
                                        Row(
                                            modifier = Modifier
                                                .fillMaxWidth()
                                                .clip(RoundedCornerShape(10.dp))
                                                .background(SurfaceRecessed)
                                                .border(1.dp, if (isActive) col.copy(alpha = 0.55f) else Hairline, RoundedCornerShape(10.dp))
                                                .padding(horizontal = 10.dp, vertical = 8.dp),
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.SpaceBetween,
                                        ) {
                                            Column(modifier = Modifier.weight(1f)) {
                                                Text(tag, fontSize = 10.sp, fontFamily = FontFamily.Monospace, fontWeight = FontWeight.Bold, color = col)
                                                Text(url, fontSize = 10.5.sp, fontFamily = FontFamily.Monospace, color = TextPrimary, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                            }
                                            Spacer(Modifier.width(8.dp))
                                            StudioTonalButton(text = "Копия", height = 30.dp, onClick = { onCopy("URL $tag", url) })
                                        }
                                    }
                                }
                            }
                        }
                    }
                    if (remoteInfo != null) {
                        item {
                            ObsidianGlassCard(accentColor = CyanInfo) {
                                Column(verticalArrangement = Arrangement.spacedBy(9.dp)) {
                                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                        StepBadge("2", CyanInfo)
                                        Text("Данные OAuth 2.0", fontWeight = FontWeight.Bold, fontSize = 13.5.sp, color = TextPrimary)
                                    }
                                    Row(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .clip(RoundedCornerShape(10.dp))
                                            .background(SurfaceRecessed)
                                            .border(1.dp, Hairline, RoundedCornerShape(10.dp))
                                            .padding(horizontal = 10.dp, vertical = 8.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.SpaceBetween,
                                    ) {
                                        Column(modifier = Modifier.weight(1f)) {
                                            Text("Client ID", fontSize = 10.sp, color = TextMuted)
                                            Text(remoteInfo.oauthClientId, fontSize = 11.sp, fontFamily = FontFamily.Monospace, color = TextPrimary, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                        }
                                        StudioTonalButton(text = "Копия", height = 30.dp, onClick = { onCopy("Client ID", remoteInfo.oauthClientId) })
                                    }
                                    Row(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .clip(RoundedCornerShape(10.dp))
                                            .background(SurfaceRecessed)
                                            .border(1.dp, Hairline, RoundedCornerShape(10.dp))
                                            .padding(horizontal = 10.dp, vertical = 8.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.SpaceBetween,
                                    ) {
                                        Column(modifier = Modifier.weight(1f)) {
                                            Text("Client Secret", fontSize = 10.sp, color = TextMuted)
                                            Text(
                                                if (showSecret) remoteInfo.oauthClientSecret else "••••••••••••••••",
                                                fontSize = 11.sp,
                                                fontFamily = FontFamily.Monospace,
                                                color = TextPrimary,
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis,
                                            )
                                        }
                                        Row(horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                                            StudioTonalButton(text = if (showSecret) "Скр." else "Пок.", height = 30.dp, onClick = { showSecret = !showSecret })
                                            StudioTonalButton(text = "Копия", height = 30.dp, onClick = { onCopy("Client Secret", remoteInfo.oauthClientSecret) })
                                        }
                                    }
                                    StudioPrimaryButton(
                                        text = "Копировать готовый промпт",
                                        height = 40.dp,
                                        containerColor = EmeraldAdd,
                                        contentColor = Color(0xFF03150E),
                                        icon = Icons.Outlined.ContentCopy,
                                        modifier = Modifier.fillMaxWidth(),
                                        onClick = { onCopy("Gemini Prompt", remoteInfo.geminiPrompt) },
                                    )
                                }
                            }
                        }
                    }
                }
                1 -> {
                    item {
                        ObsidianGlassCard(accentColor = CyanInfo) {
                            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                                Text("Настройка промпта", fontWeight = FontWeight.Bold, fontSize = 14.sp, color = TextPrimary)
                                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                        SegmentedPill("Карточка", pStyle == "card") { pStyle = "card" }
                                        SegmentedPill("Таблица", pStyle == "compact") { pStyle = "compact" }
                                    }
                                    Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                                        SegmentedPill("RU", pLang == "ru") { pLang = "ru" }
                                        SegmentedPill("EN", pLang == "en") { pLang = "en" }
                                    }
                                }
                                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                                    Text("Авто-карточка изменений", fontSize = 12.5.sp, color = TextDim)
                                    Switch(checked = pAutoCard, onCheckedChange = { pAutoCard = it })
                                }
                                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                                    Text("Включать права и папку", fontSize = 12.5.sp, color = TextDim)
                                    Switch(checked = pIncludePerms, onCheckedChange = { pIncludePerms = it })
                                }
                                OutlinedTextField(
                                    value = pSystemPrefix,
                                    onValueChange = { pSystemPrefix = it },
                                    label = { Text("Системный промпт") },
                                    modifier = Modifier.fillMaxWidth(),
                                    minLines = 2,
                                    maxLines = 4,
                                )
                                OutlinedTextField(
                                    value = pCustomRules,
                                    onValueChange = { pCustomRules = it },
                                    label = { Text("Ваши правила") },
                                    placeholder = { Text("Например: отвечай коротко", color = TextMuted) },
                                    modifier = Modifier.fillMaxWidth(),
                                    minLines = 2,
                                    maxLines = 4,
                                )
                                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    StudioPrimaryButton(
                                        text = "Сохранить",
                                        containerColor = EmeraldAdd,
                                        contentColor = Color(0xFF03150E),
                                        height = 38.dp,
                                        modifier = Modifier.weight(1f),
                                        onClick = {
                                            onSavePromptConfig(
                                                PromptConfig(
                                                    summaryStyle = pStyle,
                                                    autoSummaryCard = pAutoCard,
                                                    includePermissions = pIncludePerms,
                                                    language = pLang,
                                                    systemPrefix = pSystemPrefix,
                                                    customRules = pCustomRules,
                                                )
                                            )
                                        },
                                    )
                                    StudioTonalButton(text = "Сбросить", height = 38.dp, onClick = onResetPromptConfig)
                                }
                            }
                        }
                    }
                }
                2 -> {
                    item {
                        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                            Text("Ключи доступа", fontSize = 14.sp, fontWeight = FontWeight.Bold, color = TextPrimary)
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                StudioPrimaryButton(text = "+ Ключ", height = 34.dp, onClick = onCreate)
                                StudioTonalButton(text = "Выйти", height = 34.dp, onClick = onDisconnect)
                            }
                        }
                    }
                    item {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(12.dp))
                                .background(Surface)
                                .border(1.dp, Hairline, RoundedCornerShape(12.dp))
                                .padding(horizontal = 13.dp, vertical = 9.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text("Версия v${AppUpdater.CURRENT_VERSION_NAME}", fontSize = 12.sp, fontFamily = FontFamily.Monospace, color = TextDim)
                            StudioTonalButton(text = "Обновления", height = 32.dp, onClick = onCheckUpdate)
                        }
                    }
                    items(keys, key = { it.id }) { k ->
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(14.dp))
                                .background(Surface)
                                .border(1.dp, Hairline, RoundedCornerShape(14.dp))
                                .padding(13.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                                    Box(Modifier.size(7.dp).clip(CircleShape).background(if (k.status == "active") EmeraldAdd else RoseDel))
                                    Text(k.name, fontWeight = FontWeight.SemiBold, color = TextPrimary, fontSize = 13.5.sp)
                                }
                                Text(k.scopes.joinToString(" · "), fontFamily = FontFamily.Monospace, fontSize = 10.5.sp, color = TextMuted)
                            }
                            Text("${k.prefix}  ·  ${k.useCount} вызовов", fontFamily = FontFamily.Monospace, fontSize = 11.sp, color = TextDim)
                            if (!k.builtin) {
                                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    StudioTonalButton(text = "Обновить", height = 34.dp, onClick = { onRotate(k.id) })
                                    StudioDangerButton(text = "Отозвать", height = 34.dp, onClick = { onRevoke(k.id) })
                                }
                            }
                        }
                    }
                }
            }
            item { Spacer(Modifier.height(6.dp)) }
        }
    }
}
