package com.familyfactory.plantcare

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlin.math.ceil

@Serializable
data class PlantSpeciesCandidate(
    val commonName: String = "",
    val scientificName: String = "",
    val scorePercent: Int = 0,
    val family: String = "",
)

@Serializable
data class PlantDiseaseHint(
    val code: String = "",
    val description: String = "",
    val scorePercent: Int = 0,
)

@Serializable
data class PlantIdentification(
    val commonName: String = "",
    val scientificName: String = "",
    val suggestedRoom: String = "Salon",
    val lightLevel: String = "",
    val wateringIntervalDays: Int = 7,
    val humidityTip: String = "",
    val petSafety: String = "",
    val careSummary: String = "",
    val spokenText: String = "",
    val identificationSource: String = "",
    val identificationConfidence: Int = 0,
    val speciesCandidates: List<PlantSpeciesCandidate> = emptyList(),
)

@Serializable
data class PlantDiagnosis(
    val healthStatus: String = "needs_attention",
    val headline: String = "Bilan santé",
    val likelyCause: String = "",
    val confidence: String = "Moyenne",
    val immediateActions: List<String> = emptyList(),
    val whatToAvoid: List<String> = emptyList(),
    val followUpDays: Int = 3,
    val warning: String = "",
    val spokenText: String = "",
    val diseaseHints: List<PlantDiseaseHint> = emptyList(),
)

object PlantJson {
    private val json = Json { ignoreUnknownKeys = true; coerceInputValues = true }

    fun parseIdentification(obj: JsonObject): PlantIdentification =
        runCatching { json.decodeFromJsonElement<PlantIdentification>(obj) }
            .getOrElse { PlantIdentification(commonName = "Plante d’intérieur", careSummary = obj.toString()) }

    fun parseDiagnosis(obj: JsonObject): PlantDiagnosis =
        runCatching { json.decodeFromJsonElement<PlantDiagnosis>(obj) }
            .getOrElse { PlantDiagnosis(headline = "Bilan santé", likelyCause = obj.toString()) }
}

fun daysUntilDue(nextDueAtMs: Long, nowMs: Long = System.currentTimeMillis()): Int {
    if (nextDueAtMs <= 0L) return 999
    val diff = nextDueAtMs - nowMs
    return ceil(diff.toDouble() / 86_400_000.0).toInt()
}

fun formatWateringDueLabel(nextDueAtMs: Long): String {
    if (nextDueAtMs <= 0L) return "Aucun rappel"
    val days = daysUntilDue(nextDueAtMs)
    return when {
        days < 0 -> "En retard de ${-days} j"
        days == 0 -> "Arroser aujourd’hui"
        days == 1 -> "Arroser demain"
        else -> "Dans ${days} j"
    }
}

fun formatShortDate(epochMs: Long): String {
    if (epochMs <= 0L) return "—"
    return SimpleDateFormat("d MMM", Locale.FRENCH).format(Date(epochMs))
}
