package com.familyfactory.plantcare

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
import androidx.compose.material3.MaterialTheme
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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import com.familyfactory.aiclient.CreateEventRequest
import com.familyfactory.aiclient.HouseholdApiClient
import com.familyfactory.aiclient.HouseholdEvent
import com.familyfactory.aiclient.HouseholdItem
import com.familyfactory.aiclient.StructuredTaskRequest
import com.familyfactory.aiclient.UpdateItemRequest
import com.familyfactory.auth.FamilyAuthClient
import com.familyfactory.auth.FamilyCredentials
import com.familyfactory.designsystem.FamilyTheme
import com.familyfactory.designsystem.parseHexColor
import kotlinx.coroutines.launch

private sealed interface PlantRoute {
    data object Home : PlantRoute
    data class Add(val sharedUri: Uri? = null) : PlantRoute
    data class Detail(val plant: HouseholdItem) : PlantRoute
    data class Diagnose(val plant: HouseholdItem) : PlantRoute
}

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val sharedImageUri = extractSharedImage(intent)

        setContent {
            val authClient = remember { FamilyAuthClient(this) }
            val credentials = remember { authClient.resolveCredentials() }

            FamilyTheme(accentColor = parseHexColor("#15803D")) {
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
                                    Text("Ouvrez Family Hub et scannez votre QR code familial une seule fois pour synchroniser vos plantes.")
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
                        PlantCareApp(credentials = credentials, initialSharedUri = sharedImageUri)
                    }
                }
            }
        }
    }

    private fun extractSharedImage(intent: Intent?): Uri? {
        if (intent?.action != Intent.ACTION_SEND || intent.type?.startsWith("image/") != true) return null
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
        } else {
            @Suppress("DEPRECATION")
            intent.getParcelableExtra(Intent.EXTRA_STREAM)
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun PlantCareApp(
    credentials: FamilyCredentials,
    initialSharedUri: Uri?,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val api = remember { HouseholdApiClient() }

    var route by remember {
        mutableStateOf<PlantRoute>(if (initialSharedUri != null) PlantRoute.Add(initialSharedUri) else PlantRoute.Home)
    }
    var plants by remember { mutableStateOf<List<HouseholdItem>>(emptyList()) }
    var events by remember { mutableStateOf<List<HouseholdEvent>>(emptyList()) }
    var isLoadingPlants by remember { mutableStateOf(false) }
    var isLoadingEvents by remember { mutableStateOf(false) }
    var isUpdatingSpecies by remember { mutableStateOf(false) }
    var statusMsg by remember { mutableStateOf<String?>(null) }
    var errorMsg by remember { mutableStateOf<String?>(null) }

    fun refreshPlants() {
        scope.launch {
            isLoadingPlants = true
            errorMsg = null
            api.listItems(credentials, "plant-care").onSuccess {
                plants = it
            }.onFailure { err ->
                errorMsg = err.message ?: "Impossible de charger les plantes."
            }
            isLoadingPlants = false
        }
    }

    fun loadEventsFor(plantId: String) {
        scope.launch {
            isLoadingEvents = true
            api.listEvents(credentials, "plant-care", plantId).onSuccess {
                events = it
            }.onFailure { err ->
                errorMsg = err.message ?: "Impossible de charger l’historique."
            }
            isLoadingEvents = false
        }
    }

    fun markWatered(plant: HouseholdItem) {
        scope.launch {
            errorMsg = null
            api.updateItem(
                credentials,
                "plant-care",
                plant.id,
                UpdateItemRequest(action = "water"),
            ).onSuccess { updated ->
                plants = plants.map { if (it.id == updated.id) updated else it }
                statusMsg = "${updated.title} marquée arrosée !"
                val r = route
                if (r is PlantRoute.Detail && r.plant.id == updated.id) {
                    route = PlantRoute.Detail(updated)
                    loadEventsFor(updated.id)
                }
            }.onFailure { err ->
                errorMsg = err.message ?: "Impossible de mettre à jour l’arrosage."
            }
        }
    }

    fun updatePlantSpecies(plant: HouseholdItem, newSpecies: String, newTitle: String) {
        val cleanSpecies = newSpecies.trim()
        if (cleanSpecies.length < 2) {
            errorMsg = "Veuillez saisir un nom d’espèce valide."
            return
        }
        val cleanTitle = newTitle.trim().ifBlank { plant.title }
        scope.launch {
            isUpdatingSpecies = true
            errorMsg = null
            statusMsg = "Régénération des conseils pour « $cleanSpecies »…"
            api.runStructuredTask(
                credentials,
                StructuredTaskRequest(
                    appSlug = "plant-care",
                    task = "plant-care-guide",
                    prompt = "Génère les conseils d’entretien complets en français pour cette plante : $cleanSpecies",
                    context = mapOf(
                        "species" to cleanSpecies,
                        "room" to plant.groupName,
                        "plantName" to cleanTitle,
                    ),
                    language = "French",
                ),
            ).onSuccess { res ->
                val id = PlantJson.parseIdentification(res.data)
                val finalSpecies = id.scientificName.ifBlank { cleanSpecies }
                val finalTitle = if (cleanTitle.equals(plant.subtitle, ignoreCase = true) && id.commonName.isNotBlank()) {
                    id.commonName
                } else {
                    cleanTitle
                }
                val interval = id.wateringIntervalDays.coerceIn(1, 60)
                val updatedData = plant.data + mapOf(
                    "lightLevel" to id.lightLevel.trim(),
                    "humidityTip" to id.humidityTip.trim(),
                    "petSafety" to id.petSafety.trim(),
                    "careSummary" to id.careSummary.trim(),
                )
                api.updateItem(
                    credentials,
                    "plant-care",
                    plant.id,
                    UpdateItemRequest(
                        title = finalTitle,
                        subtitle = finalSpecies,
                        scheduleIntervalDays = interval,
                        data = updatedData,
                    ),
                ).onSuccess { updated ->
                    api.createEvent(
                        credentials,
                        "plant-care",
                        plant.id,
                        CreateEventRequest(
                            eventType = "species_updated",
                            title = "Espèce mise à jour",
                            summary = "Espèce changée en $finalSpecies. Fiche d’entretien régénérée (arrosage tous les $interval j).",
                        ),
                    )
                    plants = plants.map { if (it.id == updated.id) updated else it }
                    val r = route
                    if (r is PlantRoute.Detail && r.plant.id == updated.id) {
                        route = PlantRoute.Detail(updated)
                        loadEventsFor(updated.id)
                    }
                    statusMsg = "Espèce et conseils d’entretien mis à jour !"
                }.onFailure { err ->
                    statusMsg = null
                    errorMsg = err.message ?: "Impossible d’enregistrer la nouvelle espèce."
                }
            }.onFailure { err ->
                statusMsg = null
                errorMsg = err.message ?: "Impossible de régénérer les conseils d’entretien."
            }
            isUpdatingSpecies = false
        }
    }

    LaunchedEffect(Unit) {
        refreshPlants()
    }

    BackHandler(enabled = route !is PlantRoute.Home) {
        route = when (val r = route) {
            is PlantRoute.Diagnose -> PlantRoute.Detail(r.plant)
            else -> PlantRoute.Home
        }
    }

    val titleText = when (val r = route) {
        PlantRoute.Home -> "🌿 Mes Plantes"
        is PlantRoute.Add -> "Ajouter une plante"
        is PlantRoute.Detail -> r.plant.title
        is PlantRoute.Diagnose -> "Bilan santé"
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(titleText) },
                navigationIcon = {
                    if (route !is PlantRoute.Home) {
                        TextButton(onClick = {
                            route = when (val r = route) {
                                is PlantRoute.Diagnose -> PlantRoute.Detail(r.plant)
                                else -> PlantRoute.Home
                            }
                        }) {
                            Text("Retour")
                        }
                    }
                },
                actions = {
                    if (route is PlantRoute.Home) {
                        TextButton(onClick = { statusMsg = null; refreshPlants() }) {
                            Text("Actualiser")
                        }
                    }
                },
            )
        },
    ) { padding ->
        when (val r = route) {
            PlantRoute.Home -> PlantHomeScreen(
                plants = plants,
                isLoading = isLoadingPlants,
                errorMsg = errorMsg,
                statusMsg = statusMsg,
                onWaterPlant = ::markWatered,
                onOpenPlant = { plant ->
                    statusMsg = null
                    errorMsg = null
                    events = emptyList()
                    route = PlantRoute.Detail(plant)
                    loadEventsFor(plant.id)
                },
                onAddPlant = {
                    statusMsg = null
                    errorMsg = null
                    route = PlantRoute.Add()
                },
                onEnableReminders = {
                    PlantReminderScheduler.scheduleDaily(context)
                    PlantReminderScheduler.checkNow(context)
                    statusMsg = "Rappels quotidiens d’arrosage activés !"
                },
                modifier = Modifier.padding(padding),
            )

            is PlantRoute.Add -> AddPlantScreen(
                credentials = credentials,
                api = api,
                initialPhotoUri = r.sharedUri,
                onSaved = { saved ->
                    plants = listOf(saved) + plants.filterNot { it.id == saved.id }
                    events = emptyList()
                    route = PlantRoute.Detail(saved)
                    loadEventsFor(saved.id)
                },
                modifier = Modifier.padding(padding),
            )

            is PlantRoute.Detail -> PlantDetailScreen(
                plant = r.plant,
                events = events,
                isLoadingEvents = isLoadingEvents,
                statusMsg = statusMsg,
                errorMsg = errorMsg,
                isUpdatingSpecies = isUpdatingSpecies,
                onWater = { markWatered(r.plant) },
                onDiagnose = { route = PlantRoute.Diagnose(r.plant) },
                onChangeSpecies = { newSpecies, newTitle ->
                    updatePlantSpecies(r.plant, newSpecies, newTitle)
                },
                onDelete = {
                    scope.launch {
                        api.deleteItem(credentials, "plant-care", r.plant.id).onSuccess {
                            plants = plants.filterNot { it.id == r.plant.id }
                            statusMsg = "${r.plant.title} supprimée."
                            route = PlantRoute.Home
                        }.onFailure { err ->
                            errorMsg = err.message ?: "Impossible de supprimer la plante."
                        }
                    }
                },
                modifier = Modifier.padding(padding),
            )

            is PlantRoute.Diagnose -> DiagnosePlantScreen(
                credentials = credentials,
                api = api,
                plant = r.plant,
                recentEvents = events,
                onSaved = {
                    refreshPlants()
                    loadEventsFor(r.plant.id)
                    val refreshed = plants.find { it.id == r.plant.id } ?: r.plant
                    route = PlantRoute.Detail(refreshed)
                },
                modifier = Modifier.padding(padding),
            )
        }
    }
}
