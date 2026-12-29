package com.familyfactory.familyalbum

import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import com.familyfactory.auth.FamilyAuthClient
import com.familyfactory.auth.FamilyCredentials
import com.familyfactory.designsystem.CautionBg
import com.familyfactory.designsystem.CautionFg
import com.familyfactory.designsystem.FamilyTheme
import com.familyfactory.designsystem.parseHexColor
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private enum class AlbumTab(val label: String, val icon: String) {
    PHOTOS("Photos", "📷"),
    ALBUMS("Albums", "📚"),
    MEMBERS("Famille", "🎂"),
    PRINT("Imprimer", "🖨️"),
}

private sealed interface AlbumRoute {
    data object Main : AlbumRoute
    data class Upload(val uris: List<Uri>) : AlbumRoute
    data class Detail(val photo: AlbumPhoto) : AlbumRoute
}

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val sharedUris = extractSharedImages(intent)

        setContent {
            val authClient = remember { FamilyAuthClient(this) }
            val credentials = remember { authClient.resolveCredentials() }

            FamilyTheme(accentColor = parseHexColor("#BE185D")) {
                Surface(modifier = Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
                    if (credentials == null) {
                        Column(
                            modifier = Modifier.fillMaxSize().padding(24.dp),
                            verticalArrangement = Arrangement.Center,
                        ) {
                            Card(modifier = Modifier.fillMaxWidth()) {
                                Column(
                                    modifier = Modifier.padding(20.dp),
                                    verticalArrangement = Arrangement.spacedBy(10.dp),
                                ) {
                                    Text("Associer via Family Hub", style = MaterialTheme.typography.headlineSmall)
                                    Text("Ouvrez Family Hub et scannez votre QR code familial une seule fois pour accéder à l’Album Familial.")
                                    Button(
                                        onClick = {
                                            packageManager.getLaunchIntentForPackage("com.familyfactory.hub")
                                                ?.let { startActivity(it) }
                                        },
                                        modifier = Modifier.fillMaxWidth(),
                                    ) {
                                        Text("Ouvrir Family Hub")
                                    }
                                }
                            }
                        }
                    } else {
                        FamilyAlbumApp(credentials = credentials, initialSharedUris = sharedUris)
                    }
                }
            }
        }
    }

    private fun extractSharedImages(intent: Intent?): List<Uri> {
        if (intent == null || intent.type?.startsWith("image/") != true) return emptyList()
        return when (intent.action) {
            Intent.ACTION_SEND -> {
                val uri = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
                } else {
                    @Suppress("DEPRECATION")
                    intent.getParcelableExtra(Intent.EXTRA_STREAM)
                }
                listOfNotNull(uri)
            }
            Intent.ACTION_SEND_MULTIPLE -> {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java).orEmpty()
                } else {
                    @Suppress("DEPRECATION")
                    intent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM).orEmpty()
                }
            }
            else -> emptyList()
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun FamilyAlbumApp(
    credentials: FamilyCredentials,
    initialSharedUris: List<Uri>,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val api = remember { AlbumApiClient() }

    var activeTab by remember { mutableStateOf(AlbumTab.PHOTOS) }
    var route by remember {
        mutableStateOf<AlbumRoute>(
            if (initialSharedUris.isNotEmpty()) AlbumRoute.Upload(initialSharedUris) else AlbumRoute.Main
        )
    }

    var actor by remember { mutableStateOf(AlbumActor()) }
    var groups by remember { mutableStateOf<List<AlbumGroup>>(emptyList()) }
    var members by remember { mutableStateOf<List<AlbumMember>>(emptyList()) }
    var albums by remember { mutableStateOf<List<AlbumCollection>>(emptyList()) }
    var birthdayAlerts by remember { mutableStateOf<List<AlbumMember>>(emptyList()) }
    var periodicAlerts by remember { mutableStateOf<List<AlbumMember>>(emptyList()) }
    var printConfig by remember { mutableStateOf(PrintConfig()) }
    var photos by remember { mutableStateOf<List<AlbumPhoto>>(emptyList()) }

    var selectedGroupId by remember { mutableStateOf("") }
    var selectedMemberId by remember { mutableStateOf("") }
    var activeAlbumId by remember { mutableStateOf("") }
    var favoritesOnly by remember { mutableStateOf(false) }
    var selectedPhotoIds by remember { mutableStateOf<Set<String>>(emptySet()) }
    var preselectedPrintAlbumId by remember { mutableStateOf("") }

    var isLoading by remember { mutableStateOf(false) }
    var statusMsg by remember { mutableStateOf<String?>(null) }
    var errorMsg by remember { mutableStateOf<String?>(null) }

    fun loadPhotos(
        gId: String = selectedGroupId,
        mId: String = selectedMemberId,
        aId: String = activeAlbumId,
        fav: Boolean = favoritesOnly,
    ) {
        scope.launch {
            isLoading = true
            api.listPhotos(credentials, gId, mId, aId, fav).onSuccess {
                photos = it
            }.onFailure { err ->
                errorMsg = err.message ?: "Impossible de charger les photos."
            }
            isLoading = false
        }
    }

    fun refreshAll() {
        scope.launch {
            isLoading = true
            errorMsg = null
            api.bootstrap(credentials).onSuccess { b ->
                actor = b.actor
                groups = b.groups
                members = b.members
                albums = b.albums
                birthdayAlerts = b.birthdayAlerts
                periodicAlerts = b.periodicAlbumAlerts
                printConfig = b.printConfig
                loadPhotos()
            }.onFailure { err ->
                errorMsg = err.message ?: "Impossible de charger l’album."
            }
            isLoading = false
        }
    }

    fun downloadPhotosToGallery(targetIds: List<String>, folderName: String, shareAfter: Boolean) {
        if (targetIds.isEmpty()) return
        scope.launch {
            statusMsg = if (shareAfter) "Préparation pour Cheerz (${targetIds.size} photos)…" else "Téléchargement (${targetIds.size} photos)…"
            errorMsg = null
            val sharedUris = mutableListOf<Uri>()
            var okCount = 0
            try {
                targetIds.forEachIndexed { idx, pid ->
                    val photo = photos.find { it.id == pid }
                    val bytes = api.downloadOriginalBytes(credentials, pid).getOrThrow()
                    val seq = String.format("%03d", idx + 1)
                    val datePart = photo?.takenDate?.ifBlank { "photo" } ?: "photo"
                    val fileName = "${seq}_${datePart}_${pid.take(6)}.jpg"
                    withContext(Dispatchers.IO) {
                        AlbumMediaHelper.saveJpegToGallery(context, bytes, fileName, folderName)
                        if (shareAfter) {
                            sharedUris.add(AlbumMediaHelper.saveTempExportForShare(context, bytes, fileName))
                        }
                    }
                    okCount += 1
                }
                if (shareAfter) {
                    statusMsg = "$okCount photos prêtes dans $folderName !"
                    AlbumMediaHelper.shareImagesToCheerzOrChooser(context, sharedUris, folderName)
                } else {
                    statusMsg = "$okCount photo(s) enregistrée(s) dans Pictures/$folderName !"
                }
            } catch (err: Exception) {
                errorMsg = err.message ?: "Erreur export."
            }
        }
    }

    fun exportAlbumForCheerz(albumId: String, fallbackPhotoIds: List<String>) {
        if (albumId.isNotBlank()) {
            scope.launch {
                api.listPhotos(credentials, albumId = albumId).onSuccess { list ->
                    val album = albums.find { it.id == albumId }
                    val folder = "AlbumFamilial/Cheerz_${sanitizeFolderSegment(album?.title.orEmpty(), "Album")}"
                    val ordered = list.sortedBy { it.takenAtMs }.map { it.id }
                    downloadPhotosToGallery(ordered, folder, shareAfter = true)
                }.onFailure { errorMsg = it.message ?: "Erreur chargement album." }
            }
        } else if (fallbackPhotoIds.isNotEmpty()) {
            downloadPhotosToGallery(fallbackPhotoIds, "AlbumFamilial/Cheerz_Selection", shareAfter = true)
        } else {
            errorMsg = "Sélectionnez d’abord un album ou cochez des photos."
        }
    }

    fun quickBirthdayAlbum(member: AlbumMember) {
        scope.launch {
            val ageTxt = member.turningAge?.let { " — $it ans" }.orEmpty()
            api.createAlbum(
                credentials,
                CreateAlbumRequest(
                    autoMode = "birthday",
                    title = "Anniversaire de ${member.name}$ageTxt",
                    memberId = member.id,
                    groupIds = groups.filter { it.slug == "famille-proche" }.map { it.id },
                ),
            ).onSuccess { created ->
                statusMsg = "Album « ${created.title} » créé (${created.photoCount} photos) !"
                refreshAll()
                activeTab = AlbumTab.ALBUMS
            }.onFailure { errorMsg = it.message ?: "Erreur création album." }
        }
    }

    LaunchedEffect(Unit) {
        refreshAll()
    }

    BackHandler(enabled = route !is AlbumRoute.Main) {
        route = AlbumRoute.Main
    }

    val topTitle = when (route) {
        AlbumRoute.Main -> "📸 Album Familial"
        is AlbumRoute.Upload -> "Ajouter des photos"
        is AlbumRoute.Detail -> "Détail photo"
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(topTitle) },
                navigationIcon = {
                    if (route !is AlbumRoute.Main) {
                        TextButton(onClick = { route = AlbumRoute.Main }) { Text("Retour") }
                    }
                },
                actions = {
                    if (route is AlbumRoute.Main) {
                        TextButton(onClick = { statusMsg = null; refreshAll() }) { Text("Actualiser") }
                    }
                },
            )
        },
        floatingActionButton = {
            if (route is AlbumRoute.Main && activeTab == AlbumTab.PHOTOS && actor.canContribute) {
                FloatingActionButton(
                    onClick = { route = AlbumRoute.Upload(emptyList()) },
                    containerColor = Color(0xFFBE185D),
                    contentColor = Color.White,
                ) {
                    Text("+", style = MaterialTheme.typography.headlineSmall)
                }
            }
        },
        bottomBar = {
            if (route is AlbumRoute.Main) {
                NavigationBar {
                    AlbumTab.entries.forEach { tab ->
                        NavigationBarItem(
                            selected = activeTab == tab,
                            onClick = { activeTab = tab },
                            icon = { Text(tab.icon) },
                            label = { Text(tab.label) },
                        )
                    }
                }
            }
        },
    ) { padding ->
        Column(modifier = Modifier.fillMaxSize().padding(padding)) {
            statusMsg?.let { msg ->
                Surface(
                    color = MaterialTheme.colorScheme.secondaryContainer,
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp),
                ) {
                    Text(msg, modifier = Modifier.padding(10.dp), style = MaterialTheme.typography.bodySmall)
                }
            }
            errorMsg?.let { msg ->
                Surface(
                    color = CautionBg,
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp),
                ) {
                    Text(msg, color = CautionFg, modifier = Modifier.padding(10.dp), style = MaterialTheme.typography.bodySmall)
                }
            }

            when (val r = route) {
                AlbumRoute.Main -> when (activeTab) {
                    AlbumTab.PHOTOS -> AlbumPhotosScreen(
                        credentials = credentials,
                        api = api,
                        actor = actor,
                        photos = photos,
                        groups = groups,
                        members = members,
                        albums = albums,
                        birthdayAlerts = birthdayAlerts,
                        periodicAlerts = periodicAlerts,
                        selectedGroupId = selectedGroupId,
                        selectedMemberId = selectedMemberId,
                        activeAlbumId = activeAlbumId,
                        favoritesOnly = favoritesOnly,
                        selectedPhotoIds = selectedPhotoIds,
                        isLoading = isLoading,
                        onFilterGroup = { selectedGroupId = it; loadPhotos(gId = it) },
                        onFilterMember = { selectedMemberId = it; loadPhotos(mId = it) },
                        onClearAlbumFilter = { activeAlbumId = ""; loadPhotos(aId = "") },
                        onToggleFavorites = { favoritesOnly = !favoritesOnly; loadPhotos(fav = favoritesOnly) },
                        onToggleSelect = { pid ->
                            selectedPhotoIds = if (selectedPhotoIds.contains(pid)) selectedPhotoIds - pid else selectedPhotoIds + pid
                        },
                        onClearSelection = { selectedPhotoIds = emptySet() },
                        onOpenPhoto = { route = AlbumRoute.Detail(it) },
                        onOpenUpload = { route = AlbumRoute.Upload(emptyList()) },
                        onQuickBirthdayAlbum = ::quickBirthdayAlbum,
                        onDownloadSelected = {
                            downloadPhotosToGallery(selectedPhotoIds.toList(), "AlbumFamilial", shareAfter = false)
                        },
                        onCheerzSelected = {
                            downloadPhotosToGallery(selectedPhotoIds.toList(), "AlbumFamilial/Cheerz_Selection", shareAfter = true)
                        },
                        onAssignSelectedToAlbum = { albumId ->
                            scope.launch {
                                api.updateAlbum(credentials, albumId, UpdateAlbumRequest(addPhotoIds = selectedPhotoIds.toList()))
                                    .onSuccess {
                                        selectedPhotoIds = emptySet()
                                        statusMsg = "Photos ajoutées à l’album !"
                                        refreshAll()
                                    }.onFailure { errorMsg = it.message ?: "Erreur ajout album." }
                            }
                        },
                        onGoPrintSelected = {
                            preselectedPrintAlbumId = ""
                            activeTab = AlbumTab.PRINT
                        },
                        modifier = Modifier.weight(1f),
                    )

                    AlbumTab.ALBUMS -> AlbumsTabScreen(
                        credentials = credentials,
                        api = api,
                        actor = actor,
                        albums = albums,
                        members = members,
                        groups = groups,
                        onOpenAlbum = { a ->
                            activeAlbumId = a.id
                            activeTab = AlbumTab.PHOTOS
                            loadPhotos(aId = a.id)
                        },
                        onExportCheerzAlbum = { a -> exportAlbumForCheerz(a.id, emptyList()) },
                        onPrintAlbum = { a ->
                            preselectedPrintAlbumId = a.id
                            activeTab = AlbumTab.PRINT
                        },
                        onAlbumCreated = { statusMsg = "Album créé !"; refreshAll() },
                        onDeleteAlbum = { a ->
                            scope.launch {
                                api.deleteAlbum(credentials, a.id).onSuccess {
                                    if (activeAlbumId == a.id) activeAlbumId = ""
                                    statusMsg = "Album supprimé."
                                    refreshAll()
                                }.onFailure { errorMsg = it.message ?: "Erreur suppression." }
                            }
                        },
                        onError = { errorMsg = it },
                        modifier = Modifier.weight(1f),
                    )

                    AlbumTab.MEMBERS -> MembersTabScreen(
                        credentials = credentials,
                        api = api,
                        actor = actor,
                        members = members,
                        onViewMemberPhotos = { m ->
                            activeAlbumId = ""
                            selectedMemberId = m.id
                            activeTab = AlbumTab.PHOTOS
                            loadPhotos(mId = m.id, aId = "")
                        },
                        onCreateBirthdayAlbum = ::quickBirthdayAlbum,
                        onChanged = { statusMsg = "Fiche membre mise à jour."; refreshAll() },
                        onEnableReminders = {
                            AlbumReminderScheduler.scheduleDaily(context)
                            AlbumReminderScheduler.checkNow(context)
                            statusMsg = "Rappels quotidiens d’anniversaire activés !"
                        },
                        onError = { errorMsg = it },
                        modifier = Modifier.weight(1f),
                    )

                    AlbumTab.PRINT -> PrintAndShareTabScreen(
                        credentials = credentials,
                        api = api,
                        actor = actor,
                        albums = albums,
                        groups = groups,
                        selectedPhotoIds = selectedPhotoIds,
                        preselectedAlbumId = preselectedPrintAlbumId,
                        printConfig = printConfig,
                        onExportCheerz = ::exportAlbumForCheerz,
                        onRefreshBootstrap = ::refreshAll,
                        onMessage = { statusMsg = it },
                        onError = { errorMsg = it },
                        modifier = Modifier.weight(1f),
                    )
                }

                is AlbumRoute.Upload -> UploadPhotosScreen(
                    credentials = credentials,
                    api = api,
                    groups = groups,
                    members = members,
                    albums = albums,
                    initialUris = r.uris,
                    onDone = { count ->
                        statusMsg = "$count photo${if (count > 1) "s" else ""} ajoutée${if (count > 1) "s" else ""} en HD !"
                        route = AlbumRoute.Main
                        refreshAll()
                    },
                    onError = { errorMsg = it },
                    modifier = Modifier.weight(1f),
                )

                is AlbumRoute.Detail -> PhotoDetailScreen(
                    credentials = credentials,
                    api = api,
                    actor = actor,
                    photo = r.photo,
                    groups = groups,
                    members = members,
                    onUpdated = { updated ->
                        photos = photos.map { if (it.id == updated.id) updated else it }
                        route = AlbumRoute.Detail(updated)
                    },
                    onDeleted = {
                        photos = photos.filterNot { it.id == r.photo.id }
                        statusMsg = "Photo supprimée."
                        route = AlbumRoute.Main
                    },
                    onMessage = { statusMsg = it },
                    onError = { errorMsg = it },
                    modifier = Modifier.weight(1f),
                )
            }
        }
    }
}
