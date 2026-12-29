package com.familyfactory.plantcare

import android.Manifest
import android.content.pm.PackageManager
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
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
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import com.familyfactory.aiclient.CreateEventRequest
import com.familyfactory.aiclient.CreateItemRequest
import com.familyfactory.aiclient.HouseholdApiClient
import com.familyfactory.aiclient.HouseholdEvent
import com.familyfactory.aiclient.HouseholdItem
import com.familyfactory.aiclient.ImageCompressor
import com.familyfactory.aiclient.StructuredTaskRequest
import com.familyfactory.aiclient.compressUriToThumbnailBase64
import com.familyfactory.auth.FamilyCredentials
import com.familyfactory.designsystem.Base64PhotoImage
import com.familyfactory.designsystem.CapturePhotoRow
import com.familyfactory.designsystem.CautionBg
import com.familyfactory.designsystem.CautionFg
import com.familyfactory.designsystem.FamilyEventCard
import com.familyfactory.designsystem.FamilyFilterChips
import com.familyfactory.designsystem.FamilyStatusBadge
import com.familyfactory.designsystem.PushToTalkButton
import com.familyfactory.designsystem.StatusTone
import com.familyfactory.designsystem.TtsReadbackBar
import com.familyfactory.designsystem.rememberTtsController
import com.familyfactory.designsystem.statusLabelFromKey
import com.familyfactory.designsystem.statusToneFromKey
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private val DEFAULT_ROOMS = listOf("Salon", "Cuisine", "Chambre", "Salle de bain", "Balcon", "Jardin")
private val SYMPTOM_CHIPS = listOf("Feuilles jaunes", "Pointes brunes/sèches", "Feuilles tombantes", "Taches ou parasites", "Terreau trop humide")

@Composable
fun PlantHomeScreen(
    plants: List<HouseholdItem>,
    isLoading: Boolean,
    errorMsg: String?,
    statusMsg: String?,
    onWaterPlant: (HouseholdItem) -> Unit,
    onOpenPlant: (HouseholdItem) -> Unit,
    onAddPlant: () -> Unit,
    onEnableReminders: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    var selectedRoom by remember { mutableStateOf("Toutes") }
    val rooms = remember(plants) {
        listOf("Toutes") + plants.map { it.groupName.ifBlank { "Maison" } }.distinct().sorted()
    }
    val visiblePlants = remember(plants, selectedRoom) {
        if (selectedRoom == "Toutes") plants else plants.filter { it.groupName.ifBlank { "Maison" } == selectedRoom }
    }
    val dueCount = remember(plants) { plants.count { it.nextDueAtMs > 0L && daysUntilDue(it.nextDueAtMs) <= 0 } }

    val notifLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) onEnableReminders()
    }

    LazyColumn(
        modifier = modifier.fillMaxSize().padding(horizontal = 16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item {
            Spacer(Modifier.height(4.dp))
            Card(
                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.primaryContainer),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        text = when {
                            plants.isEmpty() -> "Bienvenue dans votre jardin d’intérieur"
                            dueCount == 0 -> "Toutes les plantes sont en forme !"
                            dueCount == 1 -> "1 plante a besoin d’eau aujourd’hui"
                            else -> "$dueCount plantes ont besoin d’eau aujourd’hui"
                        },
                        style = MaterialTheme.typography.titleLarge,
                    )
                    Text(
                        text = "${plants.size} enregistrée${if (plants.size > 1) "s" else ""} · synchronisées sur tous les téléphones",
                        style = MaterialTheme.typography.bodyMedium,
                    )
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Button(onClick = onAddPlant, modifier = Modifier.weight(1f)) {
                            Text("+ Ajouter")
                        }
                        OutlinedButton(
                            onClick = {
                                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                                    val granted = ContextCompat.checkSelfPermission(
                                        context,
                                        Manifest.permission.POST_NOTIFICATIONS,
                                    ) == PackageManager.PERMISSION_GRANTED
                                    if (granted) onEnableReminders()
                                    else notifLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
                                } else {
                                    onEnableReminders()
                                }
                            },
                        ) {
                            Text("🔔 Rappels")
                        }
                    }
                }
            }
        }

        statusMsg?.let { msg ->
            item {
                Surface(color = MaterialTheme.colorScheme.secondaryContainer, shape = MaterialTheme.shapes.small, modifier = Modifier.fillMaxWidth()) {
                    Text(msg, modifier = Modifier.padding(12.dp))
                }
            }
        }

        errorMsg?.let { msg ->
            item {
                Surface(color = CautionBg, shape = MaterialTheme.shapes.small, modifier = Modifier.fillMaxWidth()) {
                    Text(msg, color = CautionFg, modifier = Modifier.padding(12.dp))
                }
            }
        }

        if (rooms.size > 2) {
            item {
                FamilyFilterChips(options = rooms, selected = selectedRoom, onSelect = { selectedRoom = it })
            }
        }

        if (isLoading && plants.isEmpty()) {
            item {
                Row(
                    modifier = Modifier.fillMaxWidth().padding(24.dp),
                    horizontalArrangement = Arrangement.Center,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    CircularProgressIndicator(strokeWidth = 2.dp, modifier = Modifier.padding(end = 12.dp))
                    Text("Chargement des plantes…")
                }
            }
        } else if (visiblePlants.isEmpty()) {
            item {
                Card(modifier = Modifier.fillMaxWidth()) {
                    Column(modifier = Modifier.padding(20.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text("Aucune plante enregistrée", style = MaterialTheme.typography.titleMedium)
                        Text(
                            "Prenez en photo n’importe quelle plante de la maison. L’IA l’identifie, conseille l’arrosage et la suit pour toute la famille.",
                            style = MaterialTheme.typography.bodyMedium,
                        )
                        Button(onClick = onAddPlant, modifier = Modifier.fillMaxWidth()) {
                            Text("📸 Ajouter ma première plante")
                        }
                    }
                }
            }
        } else {
            items(visiblePlants, key = { it.id }) { plant ->
                val dueDays = daysUntilDue(plant.nextDueAtMs)
                val dueLabel = formatWateringDueLabel(plant.nextDueAtMs)
                Card(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable { onOpenPlant(plant) },
                    elevation = CardDefaults.cardElevation(defaultElevation = 2.dp),
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(12.dp),
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Base64PhotoImage(
                            base64 = plant.thumbnailBase64,
                            contentDescription = plant.title,
                            modifier = Modifier.size(76.dp),
                        )
                        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(
                                    plant.title,
                                    style = MaterialTheme.typography.titleMedium,
                                    fontWeight = FontWeight.Bold,
                                    modifier = Modifier.weight(1f).padding(end = 6.dp),
                                )
                                FamilyStatusBadge(
                                    label = statusLabelFromKey(plant.status),
                                    tone = statusToneFromKey(plant.status),
                                )
                            }
                            if (plant.subtitle.isNotBlank()) {
                                Text(
                                    plant.subtitle,
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Column {
                                    Text(
                                        "${plant.groupName.ifBlank { "Maison" }} · $dueLabel",
                                        style = MaterialTheme.typography.bodySmall,
                                        color = if (dueDays <= 0) CautionFg else MaterialTheme.colorScheme.onSurface,
                                        fontWeight = if (dueDays <= 0) FontWeight.SemiBold else FontWeight.Normal,
                                    )
                                    if (plant.lastActionBy.isNotBlank() && plant.lastActionAtMs > 0L) {
                                        Text(
                                            "Arrosée le ${formatShortDate(plant.lastActionAtMs)} par ${plant.lastActionBy}",
                                            style = MaterialTheme.typography.labelSmall,
                                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        )
                                    }
                                }
                                OutlinedButton(onClick = { onWaterPlant(plant) }) {
                                    Text("💧 Arroser")
                                }
                            }
                        }
                    }
                }
            }
        }
        item { Spacer(Modifier.height(24.dp)) }
    }
}

@Composable
fun AddPlantScreen(
    credentials: FamilyCredentials,
    api: HouseholdApiClient,
    initialPhotoUri: Uri?,
    onSaved: (HouseholdItem) -> Unit,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val tts = rememberTtsController()

    var photoUri by remember(initialPhotoUri) { mutableStateOf(initialPhotoUri) }
    var nickname by remember { mutableStateOf("") }
    var scientificName by remember { mutableStateOf("") }
    var room by remember { mutableStateOf("Salon") }
    var wateringDaysText by remember { mutableStateOf("7") }
    var lightLevel by remember { mutableStateOf("") }
    var humidityTip by remember { mutableStateOf("") }
    var petSafety by remember { mutableStateOf("") }
    var careSummary by remember { mutableStateOf("") }
    var spokenGuide by remember { mutableStateOf("") }

    var isIdentifying by remember { mutableStateOf(false) }
    var isRegeneratingCare by remember { mutableStateOf(false) }
    var isSaving by remember { mutableStateOf(false) }
    var errorMsg by remember { mutableStateOf<String?>(null) }

    var lastGeneratedSpecies by remember { mutableStateOf("") }
    var lastAutoCommonName by remember { mutableStateOf("") }
    var identificationBadge by remember { mutableStateOf("") }
    var speciesCandidates by remember { mutableStateOf<List<PlantSpeciesCandidate>>(emptyList()) }
    var careRegenStatus by remember { mutableStateOf<String?>(null) }

    suspend fun regenerateCareForSpecies(targetSpecies: String) {
        val trimmed = targetSpecies.trim()
        if (trimmed.length < 3) return
        errorMsg = null
        isRegeneratingCare = true
        careRegenStatus = null
        api.runStructuredTask(
            credentials,
            StructuredTaskRequest(
                appSlug = "plant-care",
                task = "plant-care-guide",
                prompt = "Génère les conseils d’entretien complets en français pour cette plante : $trimmed",
                context = mapOf(
                    "species" to trimmed,
                    "room" to room,
                    "plantName" to nickname,
                ),
                language = "French",
            ),
        ).onSuccess { res ->
            if (scientificName.trim().equals(trimmed, ignoreCase = true)) {
                val id = PlantJson.parseIdentification(res.data)
                if (id.commonName.isNotBlank() && (nickname.isBlank() || nickname.trim().equals(lastAutoCommonName, ignoreCase = true))) {
                    nickname = id.commonName
                    lastAutoCommonName = id.commonName.trim()
                }
                if (id.suggestedRoom in DEFAULT_ROOMS) {
                    room = id.suggestedRoom
                }
                wateringDaysText = id.wateringIntervalDays.coerceIn(1, 60).toString()
                lightLevel = id.lightLevel
                humidityTip = id.humidityTip
                petSafety = id.petSafety
                careSummary = id.careSummary
                spokenGuide = res.spokenText.ifBlank { id.spokenText }.ifBlank { id.careSummary }
                lastGeneratedSpecies = trimmed
                careRegenStatus = "Conseils d’entretien mis à jour pour $trimmed"
            }
        }.onFailure { err ->
            if (scientificName.trim().equals(trimmed, ignoreCase = true)) {
                errorMsg = err.message ?: "Impossible de régénérer les conseils pour cette espèce."
            }
        }
        if (scientificName.trim().equals(trimmed, ignoreCase = true)) {
            isRegeneratingCare = false
        }
    }

    LaunchedEffect(scientificName) {
        val trimmed = scientificName.trim()
        if (trimmed.length >= 3 && !isIdentifying && !trimmed.equals(lastGeneratedSpecies, ignoreCase = true)) {
            delay(1200)
            if (scientificName.trim().equals(trimmed, ignoreCase = true) && !isIdentifying && !trimmed.equals(lastGeneratedSpecies, ignoreCase = true)) {
                regenerateCareForSpecies(trimmed)
            }
        }
    }

    val previewBitmap = remember(photoUri) {
        photoUri?.let { uri ->
            runCatching {
                context.contentResolver.openInputStream(uri)?.use { stream ->
                    val opts = BitmapFactory.Options().apply { inSampleSize = 4 }
                    BitmapFactory.decodeStream(stream, null, opts)?.asImageBitmap()
                }
            }.getOrNull()
        }
    }

    Column(
        modifier = modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text("Enregistrer une plante", style = MaterialTheme.typography.headlineSmall)
        CapturePhotoRow(onPhotoPicked = { photoUri = it }, onError = { errorMsg = it })

        if (previewBitmap != null) {
            Image(
                bitmap = previewBitmap,
                contentDescription = "Photo de la plante",
                contentScale = ContentScale.Crop,
                modifier = Modifier
                    .fillMaxWidth()
                    .height(210.dp)
                    .clip(MaterialTheme.shapes.medium),
            )
            Button(
                enabled = !isIdentifying,
                onClick = {
                    val targetUri = photoUri ?: return@Button
                    errorMsg = null
                    careRegenStatus = null
                    isIdentifying = true
                    scope.launch {
                        val b64 = withContext(Dispatchers.IO) {
                            runCatching { ImageCompressor.compressUriToBase64Jpeg(context, targetUri) }.getOrNull()
                        }
                        if (b64.isNullOrBlank()) {
                            errorMsg = "Impossible de lire la photo sélectionnée."
                            isIdentifying = false
                            return@launch
                        }
                        api.runStructuredTask(
                            credentials,
                            StructuredTaskRequest(
                                appSlug = "plant-care",
                                task = "identify-plant",
                                prompt = "Identifie cette plante d’intérieur et donne des conseils d’entretien pratiques en français.",
                                imageBase64 = b64,
                                language = "French",
                            ),
                        ).onSuccess { res ->
                            val id = PlantJson.parseIdentification(res.data)
                            val sci = id.scientificName.trim()
                            lastGeneratedSpecies = sci
                            lastAutoCommonName = id.commonName.trim()
                            if (id.commonName.isNotBlank()) nickname = id.commonName
                            if (sci.isNotBlank()) scientificName = sci
                            if (id.suggestedRoom in DEFAULT_ROOMS) room = id.suggestedRoom
                            wateringDaysText = id.wateringIntervalDays.coerceIn(1, 60).toString()
                            lightLevel = id.lightLevel
                            humidityTip = id.humidityTip
                            petSafety = id.petSafety
                            careSummary = id.careSummary
                            spokenGuide = res.spokenText.ifBlank { id.spokenText }.ifBlank { id.careSummary }
                            speciesCandidates = id.speciesCandidates
                            identificationBadge = if (id.identificationSource == "plantnet" && id.identificationConfidence > 0) {
                                "Identifiée par Pl@ntNet (${id.identificationConfidence} %)"
                            } else {
                                "Identifiée par l’IA"
                            }
                        }.onFailure { err ->
                            errorMsg = err.message ?: "Impossible d’identifier la plante."
                        }
                        isIdentifying = false
                    }
                },
                modifier = Modifier.fillMaxWidth().height(52.dp),
            ) {
                if (isIdentifying) {
                    CircularProgressIndicator(strokeWidth = 2.dp, modifier = Modifier.padding(end = 8.dp))
                    Text("Identification en cours…")
                } else {
                    Text("✨ Identifier avec Pl@ntNet")
                }
            }
        }

        if (identificationBadge.isNotBlank()) {
            FamilyStatusBadge(label = identificationBadge, tone = StatusTone.INFO)
        }

        if (speciesCandidates.size > 1) {
            val candidateLabels = speciesCandidates.map { cand ->
                "${cand.commonName.ifBlank { cand.scientificName }} (${cand.scorePercent} %)"
            }
            val selectedLabel = speciesCandidates.firstOrNull {
                it.scientificName.equals(scientificName.trim(), ignoreCase = true)
            }?.let { "${it.commonName.ifBlank { it.scientificName }} (${it.scorePercent} %)" }.orEmpty()

            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text("Autres espèces possibles (Pl@ntNet) :", style = MaterialTheme.typography.labelLarge)
                FamilyFilterChips(
                    options = candidateLabels,
                    selected = selectedLabel,
                    onSelect = { label ->
                        val idx = candidateLabels.indexOf(label)
                        val cand = speciesCandidates.getOrNull(idx) ?: return@FamilyFilterChips
                        val nextSci = cand.scientificName.trim()
                        val nextCommon = cand.commonName.ifBlank { nextSci }.trim()
                        if (nickname.isBlank() || nickname.trim().equals(lastAutoCommonName, ignoreCase = true)) {
                            nickname = nextCommon
                        }
                        lastAutoCommonName = nextCommon
                        lastGeneratedSpecies = nextSci
                        scientificName = nextSci
                        identificationBadge = "Espèce Pl@ntNet sélectionnée (${cand.scorePercent} %)"
                        scope.launch {
                            regenerateCareForSpecies(nextSci)
                        }
                    },
                )
            }
        }

        if (spokenGuide.isNotBlank()) {
            TtsReadbackBar(spokenText = spokenGuide, controller = tts)
        }

        OutlinedTextField(
            value = nickname,
            onValueChange = { nickname = it },
            label = { Text("Nom / surnom de la plante *") },
            modifier = Modifier.fillMaxWidth(),
        )
        OutlinedTextField(
            value = scientificName,
            onValueChange = { scientificName = it },
            label = { Text("Espèce (nom scientifique)") },
            modifier = Modifier.fillMaxWidth(),
        )
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (isRegeneratingCare) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier.weight(1f),
                ) {
                    CircularProgressIndicator(strokeWidth = 2.dp, modifier = Modifier.size(16.dp))
                    Text(
                        "  Mise à jour des conseils pour cette espèce…",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            } else {
                Text(
                    careRegenStatus ?: "Changer l’espèce régénère les conseils d’entretien.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.weight(1f),
                )
            }
            TextButton(
                enabled = scientificName.trim().length >= 3 && !isRegeneratingCare && !isIdentifying,
                onClick = {
                    val target = scientificName.trim()
                    scope.launch { regenerateCareForSpecies(target) }
                },
            ) {
                Text("🔄 Régénérer")
            }
        }

        Text("Pièce", style = MaterialTheme.typography.labelLarge)
        FamilyFilterChips(options = DEFAULT_ROOMS, selected = room, onSelect = { room = it })

        OutlinedTextField(
            value = wateringDaysText,
            onValueChange = { wateringDaysText = it.filter { ch -> ch.isDigit() }.take(3) },
            label = { Text("Arroser tous les N jours") },
            modifier = Modifier.fillMaxWidth(),
        )
        OutlinedTextField(
            value = lightLevel,
            onValueChange = { lightLevel = it },
            label = { Text("Lumière") },
            modifier = Modifier.fillMaxWidth(),
        )
        OutlinedTextField(
            value = petSafety,
            onValueChange = { petSafety = it },
            label = { Text("Sécurité animaux") },
            modifier = Modifier.fillMaxWidth(),
        )
        OutlinedTextField(
            value = humidityTip,
            onValueChange = { humidityTip = it },
            label = { Text("Humidité") },
            modifier = Modifier.fillMaxWidth(),
        )
        OutlinedTextField(
            value = careSummary,
            onValueChange = { careSummary = it },
            label = { Text("Notes d’entretien") },
            modifier = Modifier.fillMaxWidth(),
            minLines = 2,
        )

        errorMsg?.let { msg ->
            Surface(color = CautionBg, shape = MaterialTheme.shapes.small, modifier = Modifier.fillMaxWidth()) {
                Text(msg, color = CautionFg, modifier = Modifier.padding(12.dp))
            }
        }

        Button(
            enabled = !isSaving && nickname.isNotBlank(),
            onClick = {
                errorMsg = null
                isSaving = true
                scope.launch {
                    val thumb = photoUri?.let { uri ->
                        withContext(Dispatchers.IO) {
                            runCatching { compressUriToThumbnailBase64(context, uri) }.getOrDefault("")
                        }
                    }.orEmpty()
                    val interval = wateringDaysText.toIntOrNull()?.coerceIn(1, 365) ?: 7
                    api.createItem(
                        credentials,
                        "plant-care",
                        CreateItemRequest(
                            kind = "plant",
                            title = nickname.trim(),
                            subtitle = scientificName.trim(),
                            groupName = room,
                            status = "healthy",
                            thumbnailBase64 = thumb,
                            scheduleIntervalDays = interval,
                            data = mapOf(
                                "lightLevel" to lightLevel.trim(),
                                "humidityTip" to humidityTip.trim(),
                                "petSafety" to petSafety.trim(),
                                "careSummary" to careSummary.trim(),
                            ),
                        ),
                    ).onSuccess { saved ->
                        onSaved(saved)
                    }.onFailure { err ->
                        errorMsg = err.message ?: "Impossible d’enregistrer la plante."
                    }
                    isSaving = false
                }
            },
            modifier = Modifier.fillMaxWidth().height(54.dp),
        ) {
            if (isSaving) {
                CircularProgressIndicator(strokeWidth = 2.dp, modifier = Modifier.padding(end = 8.dp))
                Text("Enregistrement…")
            } else {
                Text("Enregistrer la plante")
            }
        }
        Spacer(Modifier.height(20.dp))
    }
}

@Composable
fun PlantDetailScreen(
    plant: HouseholdItem,
    events: List<HouseholdEvent>,
    isLoadingEvents: Boolean,
    statusMsg: String?,
    errorMsg: String?,
    isUpdatingSpecies: Boolean,
    onWater: () -> Unit,
    onDiagnose: () -> Unit,
    onChangeSpecies: (newSpecies: String, newTitle: String) -> Unit,
    onDelete: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val tts = rememberTtsController()
    var showDeleteDialog by remember { mutableStateOf(false) }
    var showEditSpeciesDialog by remember { mutableStateOf(false) }
    var editedSpecies by remember(plant.id, plant.subtitle) { mutableStateOf(plant.subtitle) }
    var editedTitle by remember(plant.id, plant.title) { mutableStateOf(plant.title) }

    if (showDeleteDialog) {
        AlertDialog(
            onDismissRequest = { showDeleteDialog = false },
            title = { Text("Supprimer ${plant.title} ?") },
            text = { Text("Cette plante et son historique photo seront retirés pour toute la famille.") },
            confirmButton = {
                TextButton(onClick = { showDeleteDialog = false; onDelete() }) { Text("Supprimer") }
            },
            dismissButton = {
                TextButton(onClick = { showDeleteDialog = false }) { Text("Annuler") }
            },
        )
    }

    if (showEditSpeciesDialog) {
        AlertDialog(
            onDismissRequest = { showEditSpeciesDialog = false },
            title = { Text("Modifier l’espèce") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    OutlinedTextField(
                        value = editedSpecies,
                        onValueChange = { editedSpecies = it },
                        label = { Text("Espèce (nom scientifique)") },
                        modifier = Modifier.fillMaxWidth(),
                        singleLine = true,
                    )
                    OutlinedTextField(
                        value = editedTitle,
                        onValueChange = { editedTitle = it },
                        label = { Text("Nom / surnom") },
                        modifier = Modifier.fillMaxWidth(),
                        singleLine = true,
                    )
                    Text(
                        "Changer l’espèce régénérera automatiquement les conseils d’entretien (arrosage, lumière, humidité, animaux).",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            },
            confirmButton = {
                TextButton(
                    enabled = editedSpecies.trim().length >= 2 && !isUpdatingSpecies,
                    onClick = {
                        showEditSpeciesDialog = false
                        onChangeSpecies(editedSpecies.trim(), editedTitle.trim())
                    },
                ) {
                    Text("Mettre à jour & régénérer")
                }
            },
            dismissButton = {
                TextButton(onClick = { showEditSpeciesDialog = false }) { Text("Annuler") }
            },
        )
    }

    LazyColumn(
        modifier = modifier.fillMaxSize().padding(horizontal = 16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item {
            Spacer(Modifier.height(4.dp))
            Base64PhotoImage(
                base64 = plant.thumbnailBase64,
                contentDescription = plant.title,
                modifier = Modifier.fillMaxWidth().height(210.dp),
            )
        }
        item {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(modifier = Modifier.weight(1f).padding(end = 8.dp)) {
                    Text(plant.title, style = MaterialTheme.typography.headlineSmall)
                    if (plant.subtitle.isNotBlank()) {
                        Text(plant.subtitle, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    Text(
                        "${plant.groupName.ifBlank { "Maison" }} · ${formatWateringDueLabel(plant.nextDueAtMs)}",
                        style = MaterialTheme.typography.bodyMedium,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
                FamilyStatusBadge(
                    label = statusLabelFromKey(plant.status),
                    tone = statusToneFromKey(plant.status),
                )
            }
        }
        item {
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp), modifier = Modifier.fillMaxWidth()) {
                Button(onClick = onWater, modifier = Modifier.weight(1f).height(52.dp)) {
                    Text("💧 Marquer arrosée")
                }
                OutlinedButton(onClick = onDiagnose, modifier = Modifier.weight(1f).height(52.dp)) {
                    Text("🩺 Bilan santé")
                }
            }
        }
        if (isUpdatingSpecies) {
            item {
                Surface(color = MaterialTheme.colorScheme.secondaryContainer, shape = MaterialTheme.shapes.small, modifier = Modifier.fillMaxWidth()) {
                    Row(
                        modifier = Modifier.padding(12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        CircularProgressIndicator(strokeWidth = 2.dp, modifier = Modifier.size(18.dp))
                        Text("Régénération des conseils d’entretien pour la nouvelle espèce…")
                    }
                }
            }
        } else {
            statusMsg?.let { msg ->
                item {
                    Surface(color = MaterialTheme.colorScheme.secondaryContainer, shape = MaterialTheme.shapes.small, modifier = Modifier.fillMaxWidth()) {
                        Text(msg, modifier = Modifier.padding(12.dp))
                    }
                }
            }
        }
        errorMsg?.let { msg ->
            item {
                Surface(color = CautionBg, shape = MaterialTheme.shapes.small, modifier = Modifier.fillMaxWidth()) {
                    Text(msg, color = CautionFg, modifier = Modifier.padding(12.dp))
                }
            }
        }
        item {
            val light = plant.data["lightLevel"].orEmpty()
            val humidity = plant.data["humidityTip"].orEmpty()
            val pet = plant.data["petSafety"].orEmpty()
            val summary = plant.data["careSummary"].orEmpty()
            Card(modifier = Modifier.fillMaxWidth()) {
                Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text("Fiche d’entretien", style = MaterialTheme.typography.titleMedium)
                        TextButton(
                            enabled = !isUpdatingSpecies,
                            onClick = {
                                editedSpecies = plant.subtitle
                                editedTitle = plant.title
                                showEditSpeciesDialog = true
                            },
                        ) {
                            Text("✏️ Modifier l’espèce")
                        }
                    }
                    val every = plant.scheduleIntervalDays.coerceAtLeast(1)
                    Text("Arrosage : tous les $every jour${if (every > 1) "s" else ""}", style = MaterialTheme.typography.bodyMedium)
                    if (light.isNotBlank()) Text("Lumière : $light", style = MaterialTheme.typography.bodyMedium)
                    if (humidity.isNotBlank()) Text("Humidité : $humidity", style = MaterialTheme.typography.bodyMedium)
                    if (pet.isNotBlank()) Text("Animaux : $pet", style = MaterialTheme.typography.bodyMedium)
                    if (summary.isNotBlank()) {
                        Spacer(Modifier.height(4.dp))
                        Text(summary, style = MaterialTheme.typography.bodyMedium)
                        TtsReadbackBar(spokenText = summary, controller = tts)
                    }
                }
            }
        }
        item {
            Text("Historique & photos", style = MaterialTheme.typography.titleLarge)
        }
        if (isLoadingEvents && events.isEmpty()) {
            item { CircularProgressIndicator(strokeWidth = 2.dp) }
        } else if (events.isEmpty()) {
            item { Text("Aucun suivi enregistré pour le moment.", color = MaterialTheme.colorScheme.onSurfaceVariant) }
        } else {
            items(events, key = { it.id }) { event ->
                FamilyEventCard(event = event)
            }
        }
        item {
            OutlinedButton(
                onClick = { showDeleteDialog = true },
                modifier = Modifier.fillMaxWidth().padding(vertical = 8.dp),
            ) {
                Text("Supprimer la plante")
            }
            Spacer(Modifier.height(16.dp))
        }
    }
}

@Composable
fun DiagnosePlantScreen(
    credentials: FamilyCredentials,
    api: HouseholdApiClient,
    plant: HouseholdItem,
    recentEvents: List<HouseholdEvent>,
    onSaved: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val tts = rememberTtsController()

    var photoUri by remember { mutableStateOf<Uri?>(null) }
    var symptomText by remember { mutableStateOf("") }
    var isDiagnosing by remember { mutableStateOf(false) }
    var errorMsg by remember { mutableStateOf<String?>(null) }
    var diagnosis by remember { mutableStateOf<PlantDiagnosis?>(null) }
    var savedNotice by remember { mutableStateOf(false) }

    val previewBitmap = remember(photoUri) {
        photoUri?.let { uri ->
            runCatching {
                context.contentResolver.openInputStream(uri)?.use { stream ->
                    val opts = BitmapFactory.Options().apply { inSampleSize = 4 }
                    BitmapFactory.decodeStream(stream, null, opts)?.asImageBitmap()
                }
            }.getOrNull()
        }
    }

    Column(
        modifier = modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text("Bilan santé : ${plant.title}", style = MaterialTheme.typography.headlineSmall)
        Text(
            "Photographiez les feuilles abîmées ou le terreau. L’IA tient compte de l’espèce, de la pièce et des derniers arrosages.",
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )

        CapturePhotoRow(
            onPhotoPicked = { photoUri = it },
            onError = { errorMsg = it },
            takeLabel = "Photo du problème",
        )

        if (previewBitmap != null) {
            Image(
                bitmap = previewBitmap,
                contentDescription = "Photo du symptôme",
                contentScale = ContentScale.Crop,
                modifier = Modifier
                    .fillMaxWidth()
                    .height(200.dp)
                    .clip(MaterialTheme.shapes.medium),
            )
        }

        FamilyFilterChips(
            options = SYMPTOM_CHIPS,
            selected = symptomText,
            onSelect = { symptomText = it },
        )

        PushToTalkButton(
            onTranscript = { spoken -> symptomText = spoken },
            onUnavailable = { msg -> errorMsg = msg },
            label = "Décrire à la voix",
        )

        OutlinedTextField(
            value = symptomText,
            onValueChange = { symptomText = it },
            label = { Text("Que remarquez-vous ?") },
            modifier = Modifier.fillMaxWidth(),
            minLines = 2,
        )

        Button(
            enabled = !isDiagnosing && (photoUri != null || symptomText.isNotBlank()),
            onClick = {
                errorMsg = null
                savedNotice = false
                isDiagnosing = true
                scope.launch {
                    val imgB64 = photoUri?.let { uri ->
                        withContext(Dispatchers.IO) {
                            runCatching { ImageCompressor.compressUriToBase64Jpeg(context, uri) }.getOrNull()
                        }
                    }.orEmpty()
                    val thumbB64 = photoUri?.let { uri ->
                        withContext(Dispatchers.IO) {
                            runCatching { compressUriToThumbnailBase64(context, uri) }.getOrDefault("")
                        }
                    }.orEmpty()

                    val history = recentEvents.take(3).joinToString("; ") { "${it.title}: ${it.summary}" }
                    val ctxMap = mapOf(
                        "plantName" to plant.title,
                        "species" to plant.subtitle,
                        "room" to plant.groupName,
                        "wateringIntervalDays" to plant.scheduleIntervalDays.toString(),
                        "lastWatered" to formatShortDate(plant.lastActionAtMs),
                        "lastWateredBy" to plant.lastActionBy,
                        "lightLevel" to plant.data["lightLevel"].orEmpty(),
                        "recentHistory" to history,
                    )

                    api.runStructuredTask(
                        credentials,
                        StructuredTaskRequest(
                            appSlug = "plant-care",
                            task = "diagnose-plant",
                            prompt = symptomText.ifBlank { "Observe cette photo et explique en français ce qui ne va pas avec cette plante." },
                            imageBase64 = imgB64,
                            context = ctxMap,
                            language = "French",
                        ),
                    ).onSuccess { res ->
                        val diag = PlantJson.parseDiagnosis(res.data)
                        diagnosis = diag

                        val bullets = buildList {
                            diag.immediateActions.forEach { add("À faire : $it") }
                            diag.whatToAvoid.forEach { add("À éviter : $it") }
                        }
                        api.createEvent(
                            credentials,
                            "plant-care",
                            plant.id,
                            CreateEventRequest(
                                eventType = "diagnosis",
                                title = diag.headline,
                                summary = diag.likelyCause,
                                healthStatus = diag.healthStatus,
                                bullets = bullets,
                                warning = diag.warning,
                                thumbnailBase64 = thumbB64,
                                updateThumbnail = false,
                            ),
                        ).onSuccess {
                            savedNotice = true
                        }
                    }.onFailure { err ->
                        errorMsg = err.message ?: "Impossible d’analyser la plante."
                    }
                    isDiagnosing = false
                }
            },
            modifier = Modifier.fillMaxWidth().height(54.dp),
        ) {
            if (isDiagnosing) {
                CircularProgressIndicator(strokeWidth = 2.dp, modifier = Modifier.padding(end = 8.dp))
                Text("Analyse en cours…")
            } else {
                Text("🩺 Diagnostiquer")
            }
        }

        errorMsg?.let { msg ->
            Surface(color = CautionBg, shape = MaterialTheme.shapes.small, modifier = Modifier.fillMaxWidth()) {
                Text(msg, color = CautionFg, modifier = Modifier.padding(12.dp))
            }
        }

        diagnosis?.let { diag ->
            Card(modifier = Modifier.fillMaxWidth(), elevation = CardDefaults.cardElevation(defaultElevation = 2.dp)) {
                Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(diag.headline, style = MaterialTheme.typography.titleLarge, modifier = Modifier.weight(1f).padding(end = 8.dp))
                        FamilyStatusBadge(
                            label = statusLabelFromKey(diag.healthStatus),
                            tone = statusToneFromKey(diag.healthStatus),
                        )
                    }
                    Text("Cause probable (confiance : ${diag.confidence}) : ${diag.likelyCause}", style = MaterialTheme.typography.bodyLarge)
                    if (diag.diseaseHints.isNotEmpty()) {
                        Text(
                            "Indice Pl@ntNet (bêta) : " + diag.diseaseHints.joinToString(", ") { "${it.description} (${it.scorePercent} %)" },
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    if (diag.immediateActions.isNotEmpty()) {
                        Text("À faire maintenant :", style = MaterialTheme.typography.titleMedium)
                        diag.immediateActions.forEach { Text("• $it", style = MaterialTheme.typography.bodyMedium) }
                    }
                    if (diag.whatToAvoid.isNotEmpty()) {
                        Text("À éviter :", style = MaterialTheme.typography.titleMedium)
                        diag.whatToAvoid.forEach { Text("• $it", style = MaterialTheme.typography.bodyMedium) }
                    }
                    if (diag.warning.isNotBlank()) {
                        Surface(color = CautionBg, shape = MaterialTheme.shapes.small, modifier = Modifier.fillMaxWidth()) {
                            Text(diag.warning, color = CautionFg, modifier = Modifier.padding(10.dp))
                        }
                    }
                    TtsReadbackBar(spokenText = diag.spokenText.ifBlank { diag.likelyCause }, controller = tts)
                    if (savedNotice) {
                        FamilyStatusBadge(label = "Ajouté à l’historique", tone = StatusTone.INFO)
                    }
                    Button(onClick = onSaved, modifier = Modifier.fillMaxWidth()) {
                        Text("Retour à l’historique")
                    }
                }
            }
        }
        Spacer(Modifier.height(20.dp))
    }
}
