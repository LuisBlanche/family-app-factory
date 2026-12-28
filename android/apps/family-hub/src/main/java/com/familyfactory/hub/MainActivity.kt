package com.familyfactory.hub

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import com.familyfactory.aiclient.CatalogApp
import com.familyfactory.aiclient.DeviceQuotaInfo
import com.familyfactory.aiclient.FamilyGatewayClient
import com.familyfactory.aiclient.ImageCompressor
import com.familyfactory.auth.FamilyAuthContract
import com.familyfactory.auth.FamilyAuthStore
import com.familyfactory.auth.FamilyCredentials
import com.familyfactory.designsystem.CautionBg
import com.familyfactory.designsystem.CautionFg
import com.familyfactory.designsystem.FamilyTheme
import com.familyfactory.designsystem.SnapAndAskScreen
import com.familyfactory.designsystem.parseHexColor
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

class MainActivity : ComponentActivity() {
    private val authStore by lazy { FamilyAuthStore(this) }
    private var incomingPairUri by mutableStateOf<String?>(null)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        handlePairingIntent(intent)
        setContent {
            FamilyHubApp(
                authStore = authStore,
                incomingPairUri = incomingPairUri,
                onConsumedPairUri = { incomingPairUri = null },
            )
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handlePairingIntent(intent)
    }

    private fun handlePairingIntent(intent: Intent?) {
        val data = intent?.dataString ?: return
        if (data.startsWith("familyhub://pair")) {
            incomingPairUri = data
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun FamilyHubApp(
    authStore: FamilyAuthStore,
    incomingPairUri: String?,
    onConsumedPairUri: () -> Unit,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val gateway = remember { FamilyGatewayClient() }

    var credentials by remember { mutableStateOf(authStore.load()) }
    var selectedTab by remember { mutableIntStateOf(if (credentials == null) 2 else 0) }
    var activeApplet by remember { mutableStateOf<CatalogApp?>(null) }
    var apps by remember { mutableStateOf<List<CatalogApp>>(emptyList()) }
    var quota by remember { mutableStateOf<DeviceQuotaInfo?>(null) }
    var statusMsg by remember { mutableStateOf<String?>(null) }
    var errorMsg by remember { mutableStateOf<String?>(null) }
    var downloadingSlug by remember { mutableStateOf<String?>(null) }
    var downloadProgress by remember { mutableFloatStateOf(0f) }

    fun refreshCatalog(creds: FamilyCredentials? = credentials) {
        val active = creds ?: return
        scope.launch {
            errorMsg = null
            gateway.fetchCatalog(active).onSuccess { res ->
                apps = res.apps
                quota = res.device
            }.onFailure { err ->
                errorMsg = err.message ?: "Could not load family catalog."
            }
        }
    }

    fun applyPairUri(raw: String) {
        val parsed = FamilyAuthContract.parsePairingUri(raw)
        if (parsed == null) {
            errorMsg = "Invalid pairing link. Please scan the QR code from your Family App Factory console."
            return
        }
        authStore.save(parsed)
        credentials = parsed
        statusMsg = "Paired for ${parsed.memberName}!"
        selectedTab = 0
        refreshCatalog(parsed)
    }

    LaunchedEffect(incomingPairUri) {
        incomingPairUri?.let {
            applyPairUri(it)
            onConsumedPairUri()
        }
    }

    LaunchedEffect(credentials) {
        if (credentials != null) refreshCatalog(credentials)
    }

    val accent = activeApplet?.let { parseHexColor(it.accentHex) } ?: parseHexColor("#2563EB")

    FamilyTheme(accentColor = accent) {
        val applet = activeApplet
        if (applet != null && credentials != null) {
            Scaffold(
                topBar = {
                    TopAppBar(
                        title = { Text("${applet.iconEmoji} ${applet.name}") },
                        navigationIcon = {
                            TextButton(onClick = { activeApplet = null }) { Text("Back") }
                        },
                    )
                }
            ) { padding ->
                SnapAndAskScreen(
                    appTitle = applet.name,
                    subtitle = applet.description,
                    quickPrompts = applet.quickPrompts,
                    modifier = Modifier.padding(padding),
                    onSubmit = { prompt, uri ->
                        val activeCreds = credentials!!
                        val imgBase64 = if (uri != null) {
                            withContext(Dispatchers.IO) {
                                runCatching { ImageCompressor.compressUriToBase64Jpeg(context, uri) }.getOrNull()
                            }
                        } else null

                        if (!imgBase64.isNullOrBlank()) {
                            gateway.askVision(activeCreds, applet.slug, prompt, imgBase64)
                        } else {
                            gateway.askVoice(activeCreds, applet.slug, prompt)
                        }
                    },
                )
            }
        } else {
            Scaffold(
                topBar = {
                    TopAppBar(
                        title = { Text("🏠 Family Hub") },
                        actions = {
                            if (credentials != null) {
                                TextButton(onClick = { refreshCatalog() }) { Text("Refresh") }
                            }
                        },
                    )
                },
                bottomBar = {
                    NavigationBar {
                        NavigationBarItem(
                            selected = selectedTab == 0,
                            onClick = { selectedTab = 0 },
                            icon = { Text("✨") },
                            label = { Text("Applets") },
                        )
                        NavigationBarItem(
                            selected = selectedTab == 1,
                            onClick = { selectedTab = 1 },
                            icon = { Text("📲") },
                            label = { Text("Apps") },
                        )
                        NavigationBarItem(
                            selected = selectedTab == 2,
                            onClick = { selectedTab = 2 },
                            icon = { Text("🔑") },
                            label = { Text("Setup") },
                        )
                    }
                },
            ) { padding ->
                Column(modifier = Modifier.fillMaxSize().padding(padding).padding(horizontal = 16.dp)) {
                    statusMsg?.let { msg ->
                        Surface(
                            color = MaterialTheme.colorScheme.primaryContainer,
                            shape = MaterialTheme.shapes.small,
                            modifier = Modifier.fillMaxWidth().padding(vertical = 6.dp),
                        ) {
                            Text(msg, modifier = Modifier.padding(12.dp))
                        }
                    }
                    errorMsg?.let { msg ->
                        Surface(
                            color = CautionBg,
                            shape = MaterialTheme.shapes.small,
                            modifier = Modifier.fillMaxWidth().padding(vertical = 6.dp),
                        ) {
                            Text(msg, color = CautionFg, modifier = Modifier.padding(12.dp))
                        }
                    }

                    when (selectedTab) {
                        0 -> {
                            val applets = apps.filter { it.deliveryMode != "apk" }
                            if (credentials == null) {
                                EmptyCard("Pair this phone first in the Setup tab to unlock instant family applets.")
                            } else if (applets.isEmpty()) {
                                EmptyCard("No instant applets yet. Add one in the Family App Factory console and tap Refresh.")
                            } else {
                                LazyColumn(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                                    items(applets, key = { it.slug }) { item ->
                                        Card(modifier = Modifier.fillMaxWidth()) {
                                            Column(
                                                modifier = Modifier.padding(16.dp),
                                                verticalArrangement = Arrangement.spacedBy(8.dp),
                                            ) {
                                                Text("${item.iconEmoji} ${item.name}", style = MaterialTheme.typography.titleLarge)
                                                Text(item.description, style = MaterialTheme.typography.bodyMedium)
                                                Button(
                                                    onClick = { activeApplet = item },
                                                    modifier = Modifier.fillMaxWidth(),
                                                ) {
                                                    Text("Open Applet")
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }

                        1 -> {
                            val apkApps = apps.filter { it.deliveryMode == "apk" }
                            if (credentials == null) {
                                EmptyCard("Pair this phone first in the Setup tab to install family apps.")
                            } else if (apkApps.isEmpty()) {
                                EmptyCard("No standalone apps published yet.")
                            } else {
                                LazyColumn(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                                    items(apkApps, key = { it.slug }) { item ->
                                        val installedCode = ApkInstaller.getInstalledVersionCode(context, item.packageName)
                                        val isInstalled = installedCode != null
                                        val needsUpdate = isInstalled && installedCode < item.latestVersionCode.toLong()
                                        val isDownloading = downloadingSlug == item.slug

                                        Card(modifier = Modifier.fillMaxWidth()) {
                                            Column(
                                                modifier = Modifier.padding(16.dp),
                                                verticalArrangement = Arrangement.spacedBy(8.dp),
                                            ) {
                                                Row(
                                                    modifier = Modifier.fillMaxWidth(),
                                                    horizontalArrangement = Arrangement.SpaceBetween,
                                                    verticalAlignment = Alignment.CenterVertically,
                                                ) {
                                                    Text("${item.iconEmoji} ${item.name}", style = MaterialTheme.typography.titleLarge)
                                                    Text("v${item.latestVersionName}", style = MaterialTheme.typography.labelLarge)
                                                }
                                                Text(item.description, style = MaterialTheme.typography.bodyMedium)
                                                if (isDownloading) {
                                                    LinearProgressIndicator(
                                                        progress = { downloadProgress },
                                                        modifier = Modifier.fillMaxWidth(),
                                                    )
                                                }
                                                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                                    if (isInstalled && item.packageName != context.packageName) {
                                                        OutlinedButton(
                                                            onClick = { ApkInstaller.openApp(context, item.packageName) },
                                                            modifier = Modifier.weight(1f),
                                                        ) {
                                                            Text("Open")
                                                        }
                                                    }
                                                    if ((!isInstalled || needsUpdate) && item.apkDownloadUrl.isNotBlank()) {
                                                        Button(
                                                            enabled = !isDownloading,
                                                            onClick = {
                                                                scope.launch {
                                                                    errorMsg = null
                                                                    downloadingSlug = item.slug
                                                                    downloadProgress = 0f
                                                                    runCatching {
                                                                        val file = ApkInstaller.downloadAndVerifyApk(
                                                                            context = context,
                                                                            slug = item.slug,
                                                                            downloadUrl = item.apkDownloadUrl,
                                                                            expectedSha256 = item.apkSha256,
                                                                            onProgress = { p -> downloadProgress = p },
                                                                        )
                                                                        ApkInstaller.launchInstall(context, file)
                                                                    }.onFailure { err ->
                                                                        errorMsg = err.message ?: "Install failed."
                                                                    }
                                                                    downloadingSlug = null
                                                                }
                                                            },
                                                            modifier = Modifier.weight(1f),
                                                        ) {
                                                            Text(if (needsUpdate) "Update" else "Install")
                                                        }
                                                    }
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }

                        2 -> {
                            PairingTab(
                                credentials = credentials,
                                quota = quota,
                                onPairUri = ::applyPairUri,
                                onUnpair = {
                                    authStore.clear()
                                    credentials = null
                                    apps = emptyList()
                                    quota = null
                                    statusMsg = "Phone unpaired."
                                },
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun EmptyCard(message: String) {
    Card(modifier = Modifier.fillMaxWidth().padding(vertical = 8.dp)) {
        Text(message, modifier = Modifier.padding(16.dp), style = MaterialTheme.typography.bodyLarge)
    }
}

@Composable
private fun PairingTab(
    credentials: FamilyCredentials?,
    quota: DeviceQuotaInfo?,
    onPairUri: (String) -> Unit,
    onUnpair: () -> Unit,
) {
    var manualLink by remember { mutableStateOf("") }
    val scanLauncher = rememberLauncherForActivityResult(ScanContract()) { result ->
        val content = result.contents ?: return@rememberLauncherForActivityResult
        onPairUri(content)
    }

    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Card(modifier = Modifier.fillMaxWidth()) {
            Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(
                    text = if (credentials != null) "Paired as ${credentials.memberName}" else "Not paired yet",
                    style = MaterialTheme.typography.titleLarge,
                )
                if (credentials != null) {
                    Text(credentials.gatewayUrl, style = MaterialTheme.typography.bodyMedium)
                    quota?.let {
                        Text(
                            "Remaining today: ${it.remainingToday} / ${it.dailyLimit} requests",
                            style = MaterialTheme.typography.bodyMedium,
                        )
                    }
                    OutlinedButton(onClick = onUnpair) { Text("Unpair Phone") }
                } else {
                    Text(
                        "Scan the pairing QR code from your Family App Factory console once. Every future family app you install will share access automatically.",
                        style = MaterialTheme.typography.bodyMedium,
                    )
                }
            }
        }

        Button(
            onClick = {
                val opts = ScanOptions().apply {
                    setPrompt("Point camera at the Family Pairing QR code")
                    setBeepEnabled(false)
                    setOrientationLocked(true)
                }
                scanLauncher.launch(opts)
            },
            modifier = Modifier.fillMaxWidth().height(54.dp),
        ) {
            Text("Scan Pairing QR Code")
        }

        OutlinedTextField(
            value = manualLink,
            onValueChange = { manualLink = it },
            label = { Text("Or paste familyhub://pair link") },
            modifier = Modifier.fillMaxWidth(),
            minLines = 2,
        )
        OutlinedButton(
            onClick = { if (manualLink.isNotBlank()) onPairUri(manualLink) },
            modifier = Modifier.fillMaxWidth(),
        ) {
            Text("Connect with Link")
        }
    }
}
