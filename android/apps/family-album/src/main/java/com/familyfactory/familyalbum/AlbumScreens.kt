package com.familyfactory.familyalbum

import android.Manifest
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.net.Uri
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import com.familyfactory.auth.FamilyCredentials
import com.familyfactory.designsystem.Base64PhotoImage
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File

@Composable
fun RemoteAlbumImage(
    credentials: FamilyCredentials,
    api: AlbumApiClient,
    photoId: String,
    variant: String = "thumb",
    contentDescription: String = "Photo",
    contentScale: ContentScale = ContentScale.Crop,
    modifier: Modifier = Modifier,
) {
    var bitmap by remember(photoId, variant) { mutableStateOf<Bitmap?>(null) }
    LaunchedEffect(photoId, variant) {
        if (photoId.isNotBlank()) {
            bitmap = api.loadBitmap(credentials, photoId, variant)
        }
    }
    if (bitmap != null) {
        Image(
            bitmap = bitmap!!.asImageBitmap(),
            contentDescription = contentDescription,
            contentScale = contentScale,
            modifier = modifier,
        )
    } else {
        Box(
            contentAlignment = Alignment.Center,
            modifier = modifier.background(MaterialTheme.colorScheme.surfaceVariant),
        ) {
            Text("📷", style = MaterialTheme.typography.titleMedium)
        }
    }
}

@Composable
fun AlbumPhotosScreen(
    credentials: FamilyCredentials,
    api: AlbumApiClient,
    actor: AlbumActor,
    photos: List<AlbumPhoto>,
    groups: List<AlbumGroup>,
    members: List<AlbumMember>,
    albums: List<AlbumCollection>,
    birthdayAlerts: List<AlbumMember>,
    periodicAlerts: List<AlbumMember>,
    selectedGroupId: String,
    selectedMemberId: String,
    activeAlbumId: String,
    favoritesOnly: Boolean,
    selectedPhotoIds: Set<String>,
    isLoading: Boolean,
    onFilterGroup: (String) -> Unit,
    onFilterMember: (String) -> Unit,
    onClearAlbumFilter: () -> Unit,
    onToggleFavorites: () -> Unit,
    onToggleSelect: (String) -> Unit,
    onClearSelection: () -> Unit,
    onOpenPhoto: (AlbumPhoto) -> Unit,
    onOpenUpload: () -> Unit,
    onQuickBirthdayAlbum: (AlbumMember) -> Unit,
    onDownloadSelected: () -> Unit,
    onCheerzSelected: () -> Unit,
    onAssignSelectedToAlbum: (String) -> Unit,
    onGoPrintSelected: () -> Unit,
    modifier: Modifier = Modifier,
) {
    var showAssignDialog by remember { mutableStateOf(false) }

    Column(modifier = modifier.fillMaxSize()) {
        // Alerts strip
        if (birthdayAlerts.isNotEmpty() || periodicAlerts.isNotEmpty()) {
            Card(
                colors = CardDefaults.cardColors(containerColor = Color(0xFFFFF7ED)),
                modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp),
            ) {
                Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    birthdayAlerts.take(2).forEach { m ->
                        val whenTxt = when (m.daysUntilBirthday) {
                            0 -> "aujourd’hui !"
                            1 -> "demain"
                            else -> "dans ${m.daysUntilBirthday} j"
                        }
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                "🎂 ${m.name} (${m.turningAge ?: ""} ans) — $whenTxt",
                                style = MaterialTheme.typography.bodyMedium,
                                fontWeight = FontWeight.SemiBold,
                                modifier = Modifier.weight(1f),
                            )
                            if (actor.canContribute) {
                                TextButton(onClick = { onQuickBirthdayAlbum(m) }) {
                                    Text("Album")
                                }
                            }
                        }
                    }
                    periodicAlerts.take(2).forEach { m ->
                        Text(
                            "📘 Album périodique à préparer pour ${m.name}",
                            style = MaterialTheme.typography.bodySmall,
                            color = Color(0xFF92400E),
                        )
                    }
                }
            }
        }

        if (activeAlbumId.isNotBlank()) {
            val activeAlbum = albums.find { it.id == activeAlbumId }
            Surface(
                color = MaterialTheme.colorScheme.secondaryContainer,
                modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp),
                shape = RoundedCornerShape(10.dp),
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        "📚 ${activeAlbum?.title ?: "Album"}",
                        fontWeight = FontWeight.SemiBold,
                        modifier = Modifier.weight(1f),
                    )
                    TextButton(onClick = onClearAlbumFilter) { Text("Tout voir") }
                }
            }
        }

        // Filters row
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState())
                .padding(horizontal = 12.dp, vertical = 4.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            FilterChip(
                selected = selectedGroupId.isBlank(),
                onClick = { onFilterGroup("") },
                label = { Text("Tous") },
            )
            groups.forEach { g ->
                FilterChip(
                    selected = selectedGroupId == g.id,
                    onClick = { onFilterGroup(if (selectedGroupId == g.id) "" else g.id) },
                    label = { Text("${g.emoji} ${g.name}") },
                )
            }
            FilterChip(
                selected = favoritesOnly,
                onClick = onToggleFavorites,
                label = { Text("❤️ Favoris") },
            )
        }

        if (members.isNotEmpty()) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState())
                    .padding(horizontal = 12.dp, vertical = 2.dp),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                members.forEach { m ->
                    FilterChip(
                        selected = selectedMemberId == m.id,
                        onClick = { onFilterMember(if (selectedMemberId == m.id) "" else m.id) },
                        label = { Text("👤 ${m.name}") },
                    )
                }
            }
        }

        // Selection bar
        if (selectedPhotoIds.isNotEmpty()) {
            Surface(
                color = Color(0xFF1F1916),
                modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp),
                shape = RoundedCornerShape(12.dp),
            ) {
                Column(modifier = Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            "${selectedPhotoIds.size} photo${if (selectedPhotoIds.size > 1) "s" else ""} sélectionnée${if (selectedPhotoIds.size > 1) "s" else ""}",
                            color = Color.White,
                            fontWeight = FontWeight.SemiBold,
                        )
                        TextButton(onClick = onClearSelection) { Text("Annuler", color = Color(0xFFFBCFE8)) }
                    }
                    Row(
                        modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Button(onClick = onDownloadSelected) { Text("⬇️ Galerie") }
                        OutlinedButton(onClick = onCheerzSelected) { Text("📦 Cheerz", color = Color.White) }
                        if (actor.canContribute && albums.isNotEmpty()) {
                            OutlinedButton(onClick = { showAssignDialog = true }) { Text("📚 Album", color = Color.White) }
                        }
                        if (actor.isParent) {
                            OutlinedButton(onClick = onGoPrintSelected) { Text("🖨️ Prodigi", color = Color.White) }
                        }
                    }
                }
            }
        }

        if (isLoading && photos.isEmpty()) {
            Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                CircularProgressIndicator()
            }
        } else if (photos.isEmpty()) {
            Column(
                modifier = Modifier.fillMaxSize().padding(24.dp),
                verticalArrangement = Arrangement.Center,
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Text("📷", style = MaterialTheme.typography.displayMedium)
                Spacer(Modifier.height(8.dp))
                Text("Aucune photo ici", style = MaterialTheme.typography.titleMedium)
                Text(
                    "Ajoutez vos souvenirs familiaux et partagez-les avec les bons groupes.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                if (actor.canContribute) {
                    Spacer(Modifier.height(14.dp))
                    Button(onClick = onOpenUpload) { Text("+ Ajouter des photos") }
                }
            }
        } else {
            LazyVerticalGrid(
                columns = GridCells.Fixed(3),
                modifier = Modifier.weight(1f).padding(horizontal = 8.dp),
                horizontalArrangement = Arrangement.spacedBy(4.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                items(photos, key = { it.id }) { photo ->
                    val selected = selectedPhotoIds.contains(photo.id)
                    Box(
                        modifier = Modifier
                            .aspectRatio(1f)
                            .clip(RoundedCornerShape(8.dp))
                            .border(
                                width = if (selected) 3.dp else 0.dp,
                                color = if (selected) Color(0xFFBE185D) else Color.Transparent,
                                shape = RoundedCornerShape(8.dp),
                            )
                            .clickable {
                                if (selectedPhotoIds.isNotEmpty()) onToggleSelect(photo.id)
                                else onOpenPhoto(photo)
                            },
                    ) {
                        RemoteAlbumImage(
                            credentials = credentials,
                            api = api,
                            photoId = photo.id,
                            variant = "thumb",
                            contentDescription = photo.caption.ifBlank { "Photo" },
                            modifier = Modifier.fillMaxSize(),
                        )
                        // Check toggle badge
                        Box(
                            contentAlignment = Alignment.Center,
                            modifier = Modifier
                                .align(Alignment.TopStart)
                                .padding(5.dp)
                                .size(22.dp)
                                .clip(CircleShape)
                                .background(if (selected) Color(0xFFBE185D) else Color(0x99FFFFFF))
                                .clickable { onToggleSelect(photo.id) },
                        ) {
                            Text(if (selected) "✓" else "", color = Color.White, style = MaterialTheme.typography.labelSmall)
                        }
                        if (photo.favorite) {
                            Text(
                                "❤️",
                                style = MaterialTheme.typography.labelSmall,
                                modifier = Modifier.align(Alignment.TopEnd).padding(5.dp),
                            )
                        }
                        if (photo.commentCount > 0) {
                            Surface(
                                color = Color(0xB3000000),
                                shape = RoundedCornerShape(6.dp),
                                modifier = Modifier.align(Alignment.BottomEnd).padding(4.dp),
                            ) {
                                Text(
                                    "💬 ${photo.commentCount}",
                                    color = Color.White,
                                    style = MaterialTheme.typography.labelSmall,
                                    modifier = Modifier.padding(horizontal = 5.dp, vertical = 2.dp),
                                )
                            }
                        }
                    }
                }
            }
        }
    }

    if (showAssignDialog) {
        AlertDialog(
            onDismissRequest = { showAssignDialog = false },
            title = { Text("Ajouter à un album") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    albums.forEach { album ->
                        OutlinedButton(
                            onClick = {
                                showAssignDialog = false
                                onAssignSelectedToAlbum(album.id)
                            },
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Text("${album.title} (${album.photoCount})")
                        }
                    }
                }
            },
            confirmButton = {
                TextButton(onClick = { showAssignDialog = false }) { Text("Fermer") }
            },
        )
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun UploadPhotosScreen(
    credentials: FamilyCredentials,
    api: AlbumApiClient,
    groups: List<AlbumGroup>,
    members: List<AlbumMember>,
    albums: List<AlbumCollection>,
    initialUris: List<Uri>,
    onDone: (Int) -> Unit,
    onError: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()

    var uris by remember { mutableStateOf(initialUris) }
    var caption by remember { mutableStateOf("") }
    var selectedGroupIds by remember {
        mutableStateOf(
            groups.filter { it.slug == "famille-proche" }.map { it.id }.toSet()
                .ifEmpty { groups.take(1).map { it.id }.toSet() }
        )
    }
    var selectedMemberIds by remember { mutableStateOf<Set<String>>(emptySet()) }
    var selectedAlbumId by remember { mutableStateOf("") }
    var isUploading by remember { mutableStateOf(false) }
    var progressLabel by remember { mutableStateOf("") }
    var pendingCameraUri by remember { mutableStateOf<Uri?>(null) }

    val takePicture = rememberLauncherForActivityResult(ActivityResultContracts.TakePicture()) { ok ->
        if (ok) pendingCameraUri?.let { uris = uris + it }
    }
    fun launchCamera() {
        val dir = File(context.cacheDir, "captured").apply { mkdirs() }
        val file = File(dir, "album_${System.currentTimeMillis()}.jpg")
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
        pendingCameraUri = uri
        takePicture.launch(uri)
    }
    val camPerm = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) launchCamera() else onError("Autorisation caméra refusée.")
    }
    val pickMulti = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia(20)) { picked ->
        if (picked.isNotEmpty()) uris = (uris + picked).distinct()
    }

    Column(
        modifier = modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp), modifier = Modifier.fillMaxWidth()) {
            Button(
                onClick = {
                    val ok = ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) ==
                        PackageManager.PERMISSION_GRANTED
                    if (ok) launchCamera() else camPerm.launch(Manifest.permission.CAMERA)
                },
                modifier = Modifier.weight(1f),
            ) { Text("📸 Caméra") }
            OutlinedButton(
                onClick = {
                    pickMulti.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
                },
                modifier = Modifier.weight(1f),
            ) { Text("🖼️ Galerie") }
        }

        Text(
            "${uris.size} photo${if (uris.size > 1) "s" else ""} prête${if (uris.size > 1) "s" else ""}",
            fontWeight = FontWeight.SemiBold,
        )

        OutlinedTextField(
            value = caption,
            onValueChange = { caption = it },
            label = { Text("Légende (optionnel)") },
            modifier = Modifier.fillMaxWidth(),
        )

        Text("Groupes autorisés à voir", style = MaterialTheme.typography.titleSmall)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            groups.forEach { g ->
                val checked = selectedGroupIds.contains(g.id)
                FilterChip(
                    selected = checked,
                    onClick = {
                        selectedGroupIds = if (checked) selectedGroupIds - g.id else selectedGroupIds + g.id
                    },
                    label = { Text("${g.emoji} ${g.name}") },
                )
            }
        }

        if (members.isNotEmpty()) {
            Text("Identifier les membres (tag manuel)", style = MaterialTheme.typography.titleSmall)
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                members.forEach { m ->
                    val checked = selectedMemberIds.contains(m.id)
                    FilterChip(
                        selected = checked,
                        onClick = {
                            selectedMemberIds = if (checked) selectedMemberIds - m.id else selectedMemberIds + m.id
                        },
                        label = { Text("👤 ${m.name}") },
                    )
                }
            }
        }

        if (albums.isNotEmpty()) {
            Text("Ajouter à un album (optionnel)", style = MaterialTheme.typography.titleSmall)
            Row(
                modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                FilterChip(
                    selected = selectedAlbumId.isBlank(),
                    onClick = { selectedAlbumId = "" },
                    label = { Text("Aucun") },
                )
                albums.forEach { a ->
                    FilterChip(
                        selected = selectedAlbumId == a.id,
                        onClick = { selectedAlbumId = a.id },
                        label = { Text(a.title) },
                    )
                }
            }
        }

        if (isUploading) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                CircularProgressIndicator(modifier = Modifier.size(22.dp), strokeWidth = 2.dp)
                Text(progressLabel)
            }
        }

        Button(
            enabled = uris.isNotEmpty() && !isUploading,
            onClick = {
                scope.launch {
                    isUploading = true
                    var uploaded = 0
                    try {
                        uris.forEachIndexed { idx, uri ->
                            progressLabel = "Envoi ${idx + 1} / ${uris.size} en HD…"
                            val prep = withContext(Dispatchers.IO) {
                                AlbumMediaHelper.preparePhotoForUpload(context, uri)
                            }
                            api.uploadPhoto(
                                credentials,
                                UploadPhotoRequest(
                                    imageBase64 = prep.hdBase64,
                                    thumbBase64 = prep.thumbBase64,
                                    caption = caption.trim(),
                                    takenDate = prep.takenDate,
                                    groupIds = selectedGroupIds.toList(),
                                    memberIds = selectedMemberIds.toList(),
                                    albumIds = if (selectedAlbumId.isNotBlank()) listOf(selectedAlbumId) else emptyList(),
                                    width = prep.width,
                                    height = prep.height,
                                ),
                            ).getOrThrow()
                            uploaded += 1
                        }
                        onDone(uploaded)
                    } catch (err: Exception) {
                        onError(err.message ?: "Échec de l’envoi.")
                    } finally {
                        isUploading = false
                    }
                }
            },
            modifier = Modifier.fillMaxWidth().height(52.dp),
        ) {
            Text("Envoyer en HD (${uris.size})")
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun PhotoDetailScreen(
    credentials: FamilyCredentials,
    api: AlbumApiClient,
    actor: AlbumActor,
    photo: AlbumPhoto,
    groups: List<AlbumGroup>,
    members: List<AlbumMember>,
    onUpdated: (AlbumPhoto) -> Unit,
    onDeleted: () -> Unit,
    onMessage: (String) -> Unit,
    onError: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var comments by remember(photo.id) { mutableStateOf<List<AlbumComment>>(emptyList()) }
    var newComment by remember { mutableStateOf("") }
    var editMode by remember { mutableStateOf(false) }
    var editCaption by remember(photo.id) { mutableStateOf(photo.caption) }
    var editGroups by remember(photo.id) { mutableStateOf(photo.groupIds.toSet()) }
    var editMembers by remember(photo.id) { mutableStateOf(photo.memberIds.toSet()) }
    val canEdit = actor.isParent || photo.uploadedById == actor.actorId

    LaunchedEffect(photo.id) {
        api.listComments(credentials, photo.id).onSuccess { comments = it }
    }

    LazyColumn(
        modifier = modifier.fillMaxSize().padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item {
            RemoteAlbumImage(
                credentials = credentials,
                api = api,
                photoId = photo.id,
                variant = "original",
                contentDescription = photo.caption,
                contentScale = ContentScale.Fit,
                modifier = Modifier
                    .fillMaxWidth()
                    .height(340.dp)
                    .clip(RoundedCornerShape(14.dp))
                    .background(Color(0xFF14100E)),
            )
        }

        item {
            Text(
                photo.caption.ifBlank { "Sans légende" },
                style = MaterialTheme.typography.titleLarge,
                fontWeight = FontWeight.Bold,
            )
            Text(
                buildString {
                    if (photo.takenDate.isNotBlank()) append(formatIsoDateFr(photo.takenDate))
                    if (photo.uploadedBy.isNotBlank()) {
                        if (isNotEmpty()) append(" · ")
                        append("par ${photo.uploadedBy}")
                    }
                },
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Spacer(Modifier.height(6.dp))
            FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                photo.groupIds.forEach { gid ->
                    groups.find { it.id == gid }?.let { g ->
                        Surface(color = MaterialTheme.colorScheme.surfaceVariant, shape = RoundedCornerShape(999.dp)) {
                            Text("${g.emoji} ${g.name}", modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp), style = MaterialTheme.typography.labelMedium)
                        }
                    }
                }
                photo.memberIds.forEach { mid ->
                    members.find { it.id == mid }?.let { m ->
                        Surface(color = Color(0xFFCCFBF1), shape = RoundedCornerShape(999.dp)) {
                            Text("👤 ${m.name}", color = Color(0xFF115E59), modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp), style = MaterialTheme.typography.labelMedium)
                        }
                    }
                }
            }
        }

        item {
            Row(
                modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Button(onClick = {
                    scope.launch {
                        api.downloadOriginalBytes(credentials, photo.id).onSuccess { bytes ->
                            val name = "AlbumFamilial_${photo.takenDate.ifBlank { "photo" }}_${photo.id.take(6)}.jpg"
                            val ok = withContext(Dispatchers.IO) {
                                AlbumMediaHelper.saveJpegToGallery(context, bytes, name) != null
                            }
                            if (ok) onMessage("Photo enregistrée dans la Galerie !")
                            else onError("Impossible de sauvegarder dans la Galerie.")
                        }.onFailure { onError(it.message ?: "Téléchargement impossible.") }
                    }
                }) { Text("⬇️ Télécharger") }

                OutlinedButton(onClick = {
                    scope.launch {
                        api.downloadOriginalBytes(credentials, photo.id).onSuccess { bytes ->
                            val uri = withContext(Dispatchers.IO) {
                                AlbumMediaHelper.saveTempExportForShare(context, bytes, "share_${photo.id.take(8)}.jpg")
                            }
                            AlbumMediaHelper.shareImagesToCheerzOrChooser(context, listOf(uri), photo.caption.ifBlank { "Photo" })
                        }.onFailure { onError(it.message ?: "Partage impossible.") }
                    }
                }) { Text("Partager / Cheerz") }

                OutlinedButton(onClick = {
                    scope.launch {
                        api.updatePhoto(credentials, photo.id, UpdatePhotoRequest(favorite = !photo.favorite))
                            .onSuccess(onUpdated)
                            .onFailure { onError(it.message ?: "Erreur favori.") }
                    }
                }) { Text(if (photo.favorite) "❤️ Favori" else "🤍 Favori") }

                if (canEdit) {
                    OutlinedButton(onClick = { editMode = !editMode }) { Text("Modifier") }
                    TextButton(onClick = {
                        scope.launch {
                            api.deletePhoto(credentials, photo.id)
                                .onSuccess { onDeleted() }
                                .onFailure { onError(it.message ?: "Suppression impossible.") }
                        }
                    }) { Text("Supprimer", color = Color(0xFFB91C1C)) }
                }
            }
        }

        if (editMode && canEdit) {
            item {
                Card(modifier = Modifier.fillMaxWidth()) {
                    Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        OutlinedTextField(
                            value = editCaption,
                            onValueChange = { editCaption = it },
                            label = { Text("Légende") },
                            modifier = Modifier.fillMaxWidth(),
                        )
                        Text("Groupes", style = MaterialTheme.typography.labelLarge)
                        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            groups.forEach { g ->
                                FilterChip(
                                    selected = editGroups.contains(g.id),
                                    onClick = { editGroups = if (editGroups.contains(g.id)) editGroups - g.id else editGroups + g.id },
                                    label = { Text("${g.emoji} ${g.name}") },
                                )
                            }
                        }
                        Text("Membres (tag manuel)", style = MaterialTheme.typography.labelLarge)
                        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            members.forEach { m ->
                                FilterChip(
                                    selected = editMembers.contains(m.id),
                                    onClick = { editMembers = if (editMembers.contains(m.id)) editMembers - m.id else editMembers + m.id },
                                    label = { Text("👤 ${m.name}") },
                                )
                            }
                        }
                        Button(onClick = {
                            scope.launch {
                                api.updatePhoto(
                                    credentials,
                                    photo.id,
                                    UpdatePhotoRequest(
                                        caption = editCaption.trim(),
                                        groupIds = editGroups.toList(),
                                        memberIds = editMembers.toList(),
                                    ),
                                ).onSuccess {
                                    editMode = false
                                    onUpdated(it)
                                    onMessage("Photo mise à jour.")
                                }.onFailure { onError(it.message ?: "Erreur mise à jour.") }
                            }
                        }) { Text("Enregistrer") }
                    }
                }
            }
        }

        item {
            Text("Commentaires (${comments.size})", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
        }

        items(comments, key = { it.id }) { c ->
            Card(
                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth().padding(10.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            "${c.authorName} · ${formatTimestampFr(c.createdAtMs)}",
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        Text(c.text, style = MaterialTheme.typography.bodyMedium)
                    }
                    if (actor.isParent || c.authorId == actor.actorId) {
                        TextButton(onClick = {
                            scope.launch {
                                api.deleteComment(credentials, photo.id, c.id).onSuccess {
                                    comments = comments.filterNot { it.id == c.id }
                                }
                            }
                        }) { Text("✕") }
                    }
                }
            }
        }

        item {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                OutlinedTextField(
                    value = newComment,
                    onValueChange = { newComment = it },
                    placeholder = { Text("Écrire un commentaire…") },
                    modifier = Modifier.weight(1f),
                )
                Button(
                    enabled = newComment.isNotBlank(),
                    onClick = {
                        val text = newComment.trim()
                        scope.launch {
                            api.addComment(credentials, photo.id, text).onSuccess { created ->
                                comments = comments + created
                                newComment = ""
                            }.onFailure { onError(it.message ?: "Erreur envoi commentaire.") }
                        }
                    },
                ) { Text("OK") }
            }
        }
    }
}

@Composable
fun AlbumsTabScreen(
    credentials: FamilyCredentials,
    api: AlbumApiClient,
    actor: AlbumActor,
    albums: List<AlbumCollection>,
    members: List<AlbumMember>,
    groups: List<AlbumGroup>,
    onOpenAlbum: (AlbumCollection) -> Unit,
    onExportCheerzAlbum: (AlbumCollection) -> Unit,
    onPrintAlbum: (AlbumCollection) -> Unit,
    onAlbumCreated: () -> Unit,
    onDeleteAlbum: (AlbumCollection) -> Unit,
    onError: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val scope = rememberCoroutineScope()
    var showCreate by remember { mutableStateOf(false) }

    LazyColumn(
        modifier = modifier.fillMaxSize().padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text("Albums photo", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
                if (actor.canContribute) {
                    Button(onClick = { showCreate = true }) { Text("+ Nouvel album") }
                }
            }
        }

        if (albums.isEmpty()) {
            item {
                Card(modifier = Modifier.fillMaxWidth()) {
                    Text(
                        "Aucun album créé. Triez vos photos par période ou préparez un album d’anniversaire !",
                        modifier = Modifier.padding(18.dp),
                    )
                }
            }
        } else {
            items(albums, key = { it.id }) { a ->
                Card(
                    modifier = Modifier.fillMaxWidth().clickable { onOpenAlbum(a) },
                    elevation = CardDefaults.cardElevation(defaultElevation = 2.dp),
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(12.dp),
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        RemoteAlbumImage(
                            credentials = credentials,
                            api = api,
                            photoId = a.coverPhotoId,
                            variant = "thumb",
                            modifier = Modifier.size(76.dp).clip(RoundedCornerShape(10.dp)),
                        )
                        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            Text(a.title, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            Text("${a.photoCount} photo${if (a.photoCount > 1) "s" else ""} · ${a.kind}", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            if (a.periodStart.isNotBlank() || a.periodEnd.isNotBlank()) {
                                Text("📅 ${formatIsoDateFr(a.periodStart)} → ${formatIsoDateFr(a.periodEnd)}", style = MaterialTheme.typography.labelSmall)
                            }
                            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                TextButton(onClick = { onExportCheerzAlbum(a) }) { Text("Cheerz") }
                                if (actor.isParent) {
                                    TextButton(onClick = { onPrintAlbum(a) }) { Text("Prodigi") }
                                    TextButton(onClick = { onDeleteAlbum(a) }) { Text("Suppr.", color = Color(0xFFB91C1C)) }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    if (showCreate) {
        var mode by remember { mutableStateOf("period") }
        var title by remember { mutableStateOf("") }
        var start by remember { mutableStateOf("") }
        var end by remember { mutableStateOf("") }
        var memberId by remember { mutableStateOf(members.firstOrNull()?.id.orEmpty()) }
        AlertDialog(
            onDismissRequest = { showCreate = false },
            title = { Text("Créer un album") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Row(modifier = Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        listOf("manual" to "Manuel", "period" to "Période", "birthday" to "Anniv.", "child_periodic" to "Périodique").forEach { (k, lbl) ->
                            FilterChip(selected = mode == k, onClick = { mode = k }, label = { Text(lbl) })
                        }
                    }
                    OutlinedTextField(value = title, onValueChange = { title = it }, label = { Text("Titre") }, modifier = Modifier.fillMaxWidth())
                    if (mode == "period") {
                        OutlinedTextField(value = start, onValueChange = { start = it }, label = { Text("Début (AAAA-MM-JJ)") }, modifier = Modifier.fillMaxWidth())
                        OutlinedTextField(value = end, onValueChange = { end = it }, label = { Text("Fin (AAAA-MM-JJ)") }, modifier = Modifier.fillMaxWidth())
                    }
                    if ((mode == "birthday" || mode == "child_periodic") && members.isNotEmpty()) {
                        Row(modifier = Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            members.forEach { m ->
                                FilterChip(selected = memberId == m.id, onClick = { memberId = m.id }, label = { Text(m.name) })
                            }
                        }
                    }
                }
            },
            confirmButton = {
                Button(onClick = {
                    scope.launch {
                        api.createAlbum(
                            credentials,
                            CreateAlbumRequest(
                                autoMode = mode,
                                title = title.trim().ifBlank { "Nouvel album" },
                                memberId = memberId,
                                periodStart = start.trim(),
                                periodEnd = end.trim(),
                                groupIds = groups.filter { it.slug == "famille-proche" }.map { it.id },
                            ),
                        ).onSuccess {
                            showCreate = false
                            onAlbumCreated()
                        }.onFailure { onError(it.message ?: "Impossible de créer l’album.") }
                    }
                }) { Text("Créer") }
            },
            dismissButton = { TextButton(onClick = { showCreate = false }) { Text("Annuler") } },
        )
    }
}

@Composable
fun MembersTabScreen(
    credentials: FamilyCredentials,
    api: AlbumApiClient,
    actor: AlbumActor,
    members: List<AlbumMember>,
    onViewMemberPhotos: (AlbumMember) -> Unit,
    onCreateBirthdayAlbum: (AlbumMember) -> Unit,
    onChanged: () -> Unit,
    onEnableReminders: () -> Unit,
    onError: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var showForm by remember { mutableStateOf(false) }
    var editing by remember { mutableStateOf<AlbumMember?>(null) }

    val notifLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) onEnableReminders()
    }

    LazyColumn(
        modifier = modifier.fillMaxSize().padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text("Famille & Anniversaires", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
                if (actor.isParent) {
                    Button(onClick = { editing = null; showForm = true }) { Text("+ Ajouter") }
                }
            }
            OutlinedButton(
                onClick = {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                        val ok = ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
                        if (ok) onEnableReminders() else notifLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
                    } else onEnableReminders()
                },
                modifier = Modifier.fillMaxWidth().padding(top = 6.dp),
            ) { Text("🔔 Activer les rappels d’anniversaire & albums") }
        }

        if (members.isEmpty()) {
            item {
                Card(modifier = Modifier.fillMaxWidth()) {
                    Text(
                        "Ajoutez les fiches des membres (avec date de naissance) pour taguer manuellement vos photos et préparer leurs albums.",
                        modifier = Modifier.padding(18.dp),
                    )
                }
            }
        } else {
            items(members, key = { it.id }) { m ->
                Card(modifier = Modifier.fillMaxWidth(), elevation = CardDefaults.cardElevation(defaultElevation = 2.dp)) {
                    Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Row(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
                            Base64PhotoImage(
                                base64 = m.avatarBase64,
                                contentDescription = m.name,
                                fallbackEmoji = m.name.take(1).uppercase().ifBlank { "👤" },
                                modifier = Modifier.size(56.dp).clip(CircleShape),
                            )
                            Column(modifier = Modifier.weight(1f)) {
                                Text(m.name, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                                Text(
                                    listOf(m.relation, m.ageLabel).filter { it.isNotBlank() }.joinToString(" · "),
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                                if (m.birthDate.isNotBlank()) {
                                    Text("Né(e) le ${formatIsoDateFr(m.birthDate)}", style = MaterialTheme.typography.bodySmall)
                                }
                            }
                        }
                        if (m.daysUntilBirthday != null) {
                            val bTxt = if (m.daysUntilBirthday == 0) "Aujourd’hui !" else "Dans ${m.daysUntilBirthday} jours (${m.turningAge} ans)"
                            Text("🎂 $bTxt", style = MaterialTheme.typography.bodyMedium, color = Color(0xFFBE185D))
                        }
                        if (m.printFrequencyMonths > 0) {
                            Text("📘 Album périodique : tous les ${m.printFrequencyMonths} mois", style = MaterialTheme.typography.bodySmall)
                        }
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.horizontalScroll(rememberScrollState())) {
                            Button(onClick = { onViewMemberPhotos(m) }) { Text("Photos") }
                            if (actor.canContribute) {
                                OutlinedButton(onClick = { onCreateBirthdayAlbum(m) }) { Text("Album anniv.") }
                            }
                            if (actor.isParent) {
                                TextButton(onClick = { editing = m; showForm = true }) { Text("Modifier") }
                                TextButton(onClick = {
                                    scope.launch {
                                        api.deleteMember(credentials, m.id)
                                            .onSuccess { onChanged() }
                                            .onFailure { onError(it.message ?: "Erreur suppression.") }
                                    }
                                }) { Text("Suppr.", color = Color(0xFFB91C1C)) }
                            }
                        }
                    }
                }
            }
        }
    }

    if (showForm) {
        var name by remember { mutableStateOf(editing?.name.orEmpty()) }
        var relation by remember { mutableStateOf(editing?.relation.orEmpty()) }
        var birth by remember { mutableStateOf(editing?.birthDate.orEmpty()) }
        var freq by remember { mutableStateOf((editing?.printFrequencyMonths ?: 0).toString()) }
        var notes by remember { mutableStateOf(editing?.notes.orEmpty()) }
        var avatarB64 by remember { mutableStateOf(editing?.avatarBase64.orEmpty()) }

        val pickAvatar = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
            if (uri != null) {
                scope.launch {
                    runCatching { withContext(Dispatchers.IO) { AlbumMediaHelper.compressAvatarBase64(context, uri) } }
                        .onSuccess { avatarB64 = it }
                }
            }
        }

        AlertDialog(
            onDismissRequest = { showForm = false },
            title = { Text(if (editing == null) "Ajouter un membre" else "Modifier ${editing?.name}") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.verticalScroll(rememberScrollState())) {
                    OutlinedTextField(value = name, onValueChange = { name = it }, label = { Text("Prénom / Nom") }, modifier = Modifier.fillMaxWidth())
                    OutlinedTextField(value = relation, onValueChange = { relation = it }, label = { Text("Lien (Fils, Fille, Papi…)") }, modifier = Modifier.fillMaxWidth())
                    OutlinedTextField(value = birth, onValueChange = { birth = it }, label = { Text("Naissance (AAAA-MM-JJ)") }, modifier = Modifier.fillMaxWidth())
                    OutlinedTextField(value = freq, onValueChange = { freq = it }, label = { Text("Fréquence album (mois)") }, modifier = Modifier.fillMaxWidth())
                    OutlinedTextField(value = notes, onValueChange = { notes = it }, label = { Text("Notes") }, modifier = Modifier.fillMaxWidth())
                    OutlinedButton(onClick = { pickAvatar.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) }) {
                        Text(if (avatarB64.isNotBlank()) "✓ Portrait choisi (changer)" else "Choisir un portrait")
                    }
                }
            },
            confirmButton = {
                Button(
                    enabled = name.isNotBlank(),
                    onClick = {
                        scope.launch {
                            val req = CreateMemberRequest(
                                name = name.trim(),
                                relation = relation.trim(),
                                birthDate = birth.trim(),
                                printFrequencyMonths = freq.toIntOrNull()?.coerceIn(0, 36) ?: 0,
                                notes = notes.trim(),
                                avatarBase64 = avatarB64,
                            )
                            val res = editing?.let { api.updateMember(credentials, it.id, req) }
                                ?: api.createMember(credentials, req)
                            res.onSuccess {
                                showForm = false
                                onChanged()
                            }.onFailure { onError(it.message ?: "Erreur sauvegarde.") }
                        }
                    },
                ) { Text("Enregistrer") }
            },
            dismissButton = { TextButton(onClick = { showForm = false }) { Text("Annuler") } },
        )
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun PrintAndShareTabScreen(
    credentials: FamilyCredentials,
    api: AlbumApiClient,
    actor: AlbumActor,
    albums: List<AlbumCollection>,
    groups: List<AlbumGroup>,
    selectedPhotoIds: Set<String>,
    preselectedAlbumId: String,
    printConfig: PrintConfig,
    onExportCheerz: (albumId: String, photoIds: List<String>) -> Unit,
    onRefreshBootstrap: () -> Unit,
    onMessage: (String) -> Unit,
    onError: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()

    var chosenAlbumId by remember(preselectedAlbumId) { mutableStateOf(preselectedAlbumId) }
    val products = remember(printConfig) { printConfig.products.filter { it.provider == "prodigi" } }
    var chosenProductId by remember(products) { mutableStateOf(products.firstOrNull()?.id ?: "prints_10x15") }
    var recName by remember { mutableStateOf("") }
    var recLine1 by remember { mutableStateOf("") }
    var recZip by remember { mutableStateOf("") }
    var recCity by remember { mutableStateOf("") }
    var recEmail by remember { mutableStateOf("") }
    var quote by remember { mutableStateOf<PrintQuoteResponse?>(null) }
    var orders by remember { mutableStateOf<List<PrintOrder>>(emptyList()) }

    var invites by remember { mutableStateOf<List<AlbumInvite>>(emptyList()) }
    var inviteLabel by remember { mutableStateOf("") }
    var inviteGuest by remember { mutableStateOf("") }
    var inviteRole by remember { mutableStateOf("viewer") }
    var inviteGroups by remember { mutableStateOf(groups.filter { it.slug == "famille-proche" }.map { it.id }.toSet()) }
    var newGroupName by remember { mutableStateOf("") }

    LaunchedEffect(Unit) {
        if (actor.isParent) {
            api.listPrintOrders(credentials).onSuccess { orders = it.orders }
            api.listInvites(credentials).onSuccess { invites = it }
        }
    }

    LazyColumn(
        modifier = modifier.fillMaxSize().padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        item {
            Card(modifier = Modifier.fillMaxWidth()) {
                Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("📦 Export 1 clic Cheerz", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                    Text(
                        "Télécharge les photos HD numérotées dans Pictures/AlbumFamilial/ et ouvre Cheerz (ou le sélecteur Android).",
                        style = MaterialTheme.typography.bodySmall,
                    )
                    if (albums.isNotEmpty()) {
                        Row(modifier = Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            FilterChip(
                                selected = chosenAlbumId.isBlank(),
                                onClick = { chosenAlbumId = "" },
                                label = { Text("Sélection (${selectedPhotoIds.size})") },
                            )
                            albums.forEach { a ->
                                FilterChip(
                                    selected = chosenAlbumId == a.id,
                                    onClick = { chosenAlbumId = a.id },
                                    label = { Text("${a.title} (${a.photoCount})") },
                                )
                            }
                        }
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                        Button(
                            onClick = { onExportCheerz(chosenAlbumId, selectedPhotoIds.toList()) },
                            modifier = Modifier.weight(1f),
                        ) { Text("Exporter vers Cheerz") }
                        OutlinedButton(onClick = { AlbumMediaHelper.openCheerzWeb(context) }) { Text("cheerz.com") }
                    }
                }
            }
        }

        if (actor.isParent) {
            item {
                Card(modifier = Modifier.fillMaxWidth()) {
                    Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text("🖨️ Impression directe Prodigi", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                        Text(
                            if (printConfig.prodigiConfigured) "API Prodigi active (${printConfig.prodigiEnv})"
                            else "Mode simulation / devis (ajoutez PRODIGI_API_KEY dans Secret Manager pour les vraies commandes).",
                            style = MaterialTheme.typography.bodySmall,
                            color = Color(0xFF92400E),
                        )
                        Row(modifier = Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            products.forEach { p ->
                                FilterChip(
                                    selected = chosenProductId == p.id,
                                    onClick = { chosenProductId = p.id },
                                    label = { Text(p.name) },
                                )
                            }
                        }
                        OutlinedTextField(value = recName, onValueChange = { recName = it }, label = { Text("Destinataire") }, modifier = Modifier.fillMaxWidth())
                        OutlinedTextField(value = recLine1, onValueChange = { recLine1 = it }, label = { Text("Adresse") }, modifier = Modifier.fillMaxWidth())
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            OutlinedTextField(value = recZip, onValueChange = { recZip = it }, label = { Text("Code postal") }, modifier = Modifier.weight(1f))
                            OutlinedTextField(value = recCity, onValueChange = { recCity = it }, label = { Text("Ville") }, modifier = Modifier.weight(1f))
                        }
                        OutlinedTextField(value = recEmail, onValueChange = { recEmail = it }, label = { Text("Email suivi") }, modifier = Modifier.fillMaxWidth())
                        quote?.let { q ->
                            Text("Estimation : ${"%.2f".format(q.totalEur)} ${q.currency} (${q.photoCount} photos) — ${q.note}", style = MaterialTheme.typography.bodySmall)
                        }
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            OutlinedButton(onClick = {
                                val count = albums.find { it.id == chosenAlbumId }?.photoCount ?: selectedPhotoIds.size
                                if (count <= 0) {
                                    onError("Sélectionnez d’abord un album ou des photos.")
                                } else {
                                    scope.launch {
                                        api.quotePrintOrder(credentials, PrintQuoteRequest(chosenProductId, count))
                                            .onSuccess { quote = it }
                                            .onFailure { onError(it.message ?: "Devis impossible.") }
                                    }
                                }
                            }) { Text("Devis") }
                            Button(onClick = {
                                scope.launch {
                                    api.createPrintOrder(
                                        credentials,
                                        CreatePrintOrderRequest(
                                            albumId = chosenAlbumId,
                                            photoIds = if (chosenAlbumId.isBlank()) selectedPhotoIds.toList() else emptyList(),
                                            productId = chosenProductId,
                                            recipient = PrintRecipient(
                                                name = recName.trim(),
                                                email = recEmail.trim(),
                                                address = PrintAddress(
                                                    line1 = recLine1.trim(),
                                                    postalOrZipCode = recZip.trim(),
                                                    townOrCity = recCity.trim(),
                                                    countryCode = "FR",
                                                ),
                                            ),
                                        ),
                                    ).onSuccess { order ->
                                        orders = listOf(order) + orders
                                        onMessage(order.message.ifBlank { "Commande créée." })
                                    }.onFailure { onError(it.message ?: "Commande impossible.") }
                                }
                            }) { Text("Commander") }
                        }
                        if (orders.isNotEmpty()) {
                            Spacer(Modifier.height(4.dp))
                            orders.take(5).forEach { o ->
                                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                    Text("${o.title} (${o.status})", style = MaterialTheme.typography.bodySmall, modifier = Modifier.weight(1f))
                                    if (o.prodigiOrderId.isNotBlank()) {
                                        TextButton(onClick = {
                                            scope.launch {
                                                api.syncPrintOrder(credentials, o.id).onSuccess { updated ->
                                                    orders = orders.map { if (it.id == updated.id) updated else it }
                                                }
                                            }
                                        }) { Text("Sync") }
                                    }
                                }
                            }
                        }
                    }
                }
            }

            item {
                Card(modifier = Modifier.fillMaxWidth()) {
                    Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text("🔗 Partager l’album Web (iPhone / PC)", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                        OutlinedTextField(value = inviteLabel, onValueChange = { inviteLabel = it }, label = { Text("Nom du lien (ex : Papi & Mamie)") }, modifier = Modifier.fillMaxWidth())
                        OutlinedTextField(value = inviteGuest, onValueChange = { inviteGuest = it }, label = { Text("Prénom affiché") }, modifier = Modifier.fillMaxWidth())
                        Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            listOf("viewer" to "Lecteur", "contributor" to "Contributeur", "parent" to "Parent").forEach { (r, lbl) ->
                                FilterChip(selected = inviteRole == r, onClick = { inviteRole = r }, label = { Text(lbl) })
                            }
                        }
                        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            groups.forEach { g ->
                                FilterChip(
                                    selected = inviteGroups.contains(g.id),
                                    onClick = { inviteGroups = if (inviteGroups.contains(g.id)) inviteGroups - g.id else inviteGroups + g.id },
                                    label = { Text("${g.emoji} ${g.name}") },
                                )
                            }
                        }
                        Button(
                            enabled = inviteLabel.isNotBlank(),
                            onClick = {
                                scope.launch {
                                    api.createInvite(
                                        credentials,
                                        CreateInviteRequest(
                                            label = inviteLabel.trim(),
                                            guestName = inviteGuest.trim().ifBlank { inviteLabel.trim() },
                                            role = inviteRole,
                                            groupIds = inviteGroups.toList(),
                                        ),
                                    ).onSuccess { created ->
                                        invites = listOf(created.invite) + invites
                                        inviteLabel = ""
                                        inviteGuest = ""
                                        AlbumMediaHelper.shareInviteText(context, created.inviteUrl, created.invite.guestName)
                                    }.onFailure { onError(it.message ?: "Création lien impossible.") }
                                }
                            },
                            modifier = Modifier.fillMaxWidth(),
                        ) { Text("Créer & partager un lien privé") }

                        invites.filter { !it.revoked }.take(6).forEach { inv ->
                            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                                Text("${inv.label} (${inv.role})", style = MaterialTheme.typography.bodySmall, modifier = Modifier.weight(1f))
                                TextButton(onClick = {
                                    scope.launch {
                                        api.revokeInvite(credentials, inv.id).onSuccess {
                                            invites = invites.map { if (it.id == inv.id) it.copy(revoked = true) else it }
                                            onMessage("Lien révoqué.")
                                        }
                                    }
                                }) { Text("Révoquer", color = Color(0xFFB91C1C)) }
                            }
                        }

                        Spacer(Modifier.height(6.dp))
                        Text("Nouveau groupe de partage", style = MaterialTheme.typography.labelLarge)
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                            OutlinedTextField(value = newGroupName, onValueChange = { newGroupName = it }, placeholder = { Text("Ex : Amis proches") }, modifier = Modifier.weight(1f))
                            Button(
                                enabled = newGroupName.isNotBlank(),
                                onClick = {
                                    scope.launch {
                                        api.createGroup(credentials, CreateGroupRequest(name = newGroupName.trim()))
                                            .onSuccess {
                                                newGroupName = ""
                                                onRefreshBootstrap()
                                                onMessage("Groupe créé !")
                                            }
                                            .onFailure { onError(it.message ?: "Erreur création groupe.") }
                                    }
                                },
                            ) { Text("+") }
                        }
                    }
                }
            }
        }
    }
}
