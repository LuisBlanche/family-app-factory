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
data class PlantIdentification(
    val commonName: String = "",
    val scientificName: String = "",
    val suggestedRoom: String = "Living Room",
    val lightLevel: String = "",
    val wateringIntervalDays: Int = 7,
    val humidityTip: String = "",
    val petSafety: String = "",
    val careSummary: String = "",
    val spokenText: String = "",
)

@Serializable
data class PlantDiagnosis(
    val healthStatus: String = "needs_attention",
    val headline: String = "Plant Health Check",
    val likelyCause: String = "",
    val confidence: String = "Medium",
    val immediateActions: List<String> = emptyList(),
    val whatToAvoid: List<String> = emptyList(),
    val followUpDays: Int = 3,
    val warning: String = "",
    val spokenText: String = "",
)

object PlantJson {
    private val json = Json { ignoreUnknownKeys = true; coerceInputValues = true }

    fun parseIdentification(obj: JsonObject): PlantIdentification =
        runCatching { json.decodeFromJsonElement<PlantIdentification>(obj) }
            .getOrElse { PlantIdentification(commonName = "Houseplant", careSummary = obj.toString()) }

    fun parseDiagnosis(obj: JsonObject): PlantDiagnosis =
        runCatching { json.decodeFromJsonElement<PlantDiagnosis>(obj) }
            .getOrElse { PlantDiagnosis(headline = "Health Check", likelyCause = obj.toString()) }
}

fun daysUntilDue(nextDueAtMs: Long, nowMs: Long = System.currentTimeMillis()): Int {
    if (nextDueAtMs <= 0L) return 999
    val diff = nextDueAtMs - nowMs
    return ceil(diff.toDouble() / 86_400_000.0).toInt()
}

fun formatWateringDueLabel(nextDueAtMs: Long): String {
    if (nextDueAtMs <= 0L) return "No schedule"
    val days = daysUntilDue(nextDueAtMs)
    return when {
        days < 0 -> "Overdue by ${-days}d"
        days == 0 -> "Water today"
        days == 1 -> "Water tomorrow"
        else -> "Water in ${days}d"
    }
}

fun formatShortDate(epochMs: Long): String {
    if (epochMs <= 0L) return "—"
    return SimpleDateFormat("MMM d", Locale.getDefault()).format(Date(epochMs))
}
