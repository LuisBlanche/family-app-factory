package com.familyfactory.aiclient

import android.content.Context
import android.net.Uri
import com.familyfactory.auth.FamilyCredentials
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException

@Serializable
data class HouseholdItem(
    val id: String,
    val appSlug: String = "",
    val kind: String = "item",
    val title: String,
    val subtitle: String = "",
    val groupName: String = "",
    val status: String = "healthy",
    val thumbnailBase64: String = "",
    val scheduleIntervalDays: Int = 0,
    val lastActionAtMs: Long = 0L,
    val nextDueAtMs: Long = 0L,
    val lastActionBy: String = "",
    val data: Map<String, String> = emptyMap(),
    val createdBy: String = "",
    val createdAtMs: Long = 0L,
    val updatedAtMs: Long = 0L,
)

@Serializable
data class HouseholdItemListResponse(
    val items: List<HouseholdItem> = emptyList(),
)

@Serializable
data class HouseholdItemResponse(
    val item: HouseholdItem,
)

@Serializable
data class CreateItemRequest(
    val kind: String = "item",
    val title: String,
    val subtitle: String = "",
    val groupName: String = "",
    val status: String = "healthy",
    val thumbnailBase64: String = "",
    val scheduleIntervalDays: Int = 0,
    val data: Map<String, String> = emptyMap(),
)

@Serializable
data class UpdateItemRequest(
    val action: String? = null,
    val title: String? = null,
    val subtitle: String? = null,
    val groupName: String? = null,
    val status: String? = null,
    val scheduleIntervalDays: Int? = null,
    val thumbnailBase64: String? = null,
    val data: Map<String, String>? = null,
)

@Serializable
data class HouseholdEvent(
    val id: String,
    val itemId: String = "",
    val eventType: String = "note",
    val title: String,
    val summary: String = "",
    val healthStatus: String = "",
    val bullets: List<String> = emptyList(),
    val warning: String = "",
    val thumbnailBase64: String = "",
    val actorName: String = "",
    val createdAtMs: Long = 0L,
)

@Serializable
data class HouseholdEventListResponse(
    val events: List<HouseholdEvent> = emptyList(),
)

@Serializable
data class HouseholdEventResponse(
    val event: HouseholdEvent,
)

@Serializable
data class CreateEventRequest(
    val eventType: String = "checkup",
    val title: String,
    val summary: String = "",
    val healthStatus: String = "",
    val bullets: List<String> = emptyList(),
    val warning: String = "",
    val thumbnailBase64: String = "",
    val updateThumbnail: Boolean = false,
)

@Serializable
data class StructuredTaskRequest(
    val appSlug: String,
    val task: String,
    val prompt: String = "",
    val imageBase64: String = "",
    val mimeType: String = "image/jpeg",
    val context: Map<String, String> = emptyMap(),
    val schemaHint: String = "",
    val language: String = "French",
)

@Serializable
data class StructuredTaskResponse(
    val data: JsonObject,
    val spokenText: String = "",
    val meta: AiMeta = AiMeta(),
)

@Serializable
private data class HouseholdErrorBody(val error: String = "")

fun compressUriToThumbnailBase64(context: Context, uri: Uri): String =
    ImageCompressor.compressUriToBase64Jpeg(
        context = context,
        uri = uri,
        maxEdgePx = 280,
        quality = 65,
    )

class HouseholdApiClient(
    private val http: okhttp3.OkHttpClient = FamilyGatewayClient.defaultHttpClient(),
) {
    private val json = Json { ignoreUnknownKeys = true; encodeDefaults = true; explicitNulls = false }
    private val jsonMedia = "application/json; charset=utf-8".toMediaType()

    suspend fun listItems(credentials: FamilyCredentials, appSlug: String): Result<List<HouseholdItem>> =
        withContext(Dispatchers.IO) {
            runCatching {
                val req = Request.Builder()
                    .url("${credentials.gatewayUrl.trimEnd('/')}/v1/apps/$appSlug/items")
                    .header("Authorization", "Bearer ${credentials.deviceToken}")
                    .get()
                    .build()
                executeJson<HouseholdItemListResponse>(req).items
            }
        }

    suspend fun createItem(
        credentials: FamilyCredentials,
        appSlug: String,
        body: CreateItemRequest,
    ): Result<HouseholdItem> = withContext(Dispatchers.IO) {
        runCatching {
            val req = Request.Builder()
                .url("${credentials.gatewayUrl.trimEnd('/')}/v1/apps/$appSlug/items")
                .header("Authorization", "Bearer ${credentials.deviceToken}")
                .post(json.encodeToString(body).toRequestBody(jsonMedia))
                .build()
            executeJson<HouseholdItemResponse>(req).item
        }
    }

    suspend fun updateItem(
        credentials: FamilyCredentials,
        appSlug: String,
        itemId: String,
        body: UpdateItemRequest,
    ): Result<HouseholdItem> = withContext(Dispatchers.IO) {
        runCatching {
            val req = Request.Builder()
                .url("${credentials.gatewayUrl.trimEnd('/')}/v1/apps/$appSlug/items/$itemId")
                .header("Authorization", "Bearer ${credentials.deviceToken}")
                .patch(json.encodeToString(body).toRequestBody(jsonMedia))
                .build()
            executeJson<HouseholdItemResponse>(req).item
        }
    }

    suspend fun deleteItem(
        credentials: FamilyCredentials,
        appSlug: String,
        itemId: String,
    ): Result<Unit> = withContext(Dispatchers.IO) {
        runCatching {
            val req = Request.Builder()
                .url("${credentials.gatewayUrl.trimEnd('/')}/v1/apps/$appSlug/items/$itemId")
                .header("Authorization", "Bearer ${credentials.deviceToken}")
                .delete()
                .build()
            http.newCall(req).execute().use { res ->
                if (!res.isSuccessful) {
                    val raw = res.body?.string().orEmpty()
                    val msg = runCatching { json.decodeFromString<HouseholdErrorBody>(raw).error }
                        .getOrNull()?.takeIf { it.isNotBlank() } ?: "Could not delete item (${res.code})."
                    throw IOException(msg)
                }
            }
        }
    }

    suspend fun listEvents(
        credentials: FamilyCredentials,
        appSlug: String,
        itemId: String,
    ): Result<List<HouseholdEvent>> = withContext(Dispatchers.IO) {
        runCatching {
            val req = Request.Builder()
                .url("${credentials.gatewayUrl.trimEnd('/')}/v1/apps/$appSlug/items/$itemId/events")
                .header("Authorization", "Bearer ${credentials.deviceToken}")
                .get()
                .build()
            executeJson<HouseholdEventListResponse>(req).events
        }
    }

    suspend fun createEvent(
        credentials: FamilyCredentials,
        appSlug: String,
        itemId: String,
        body: CreateEventRequest,
    ): Result<HouseholdEvent> = withContext(Dispatchers.IO) {
        runCatching {
            val req = Request.Builder()
                .url("${credentials.gatewayUrl.trimEnd('/')}/v1/apps/$appSlug/items/$itemId/events")
                .header("Authorization", "Bearer ${credentials.deviceToken}")
                .post(json.encodeToString(body).toRequestBody(jsonMedia))
                .build()
            executeJson<HouseholdEventResponse>(req).event
        }
    }

    suspend fun runStructuredTask(
        credentials: FamilyCredentials,
        body: StructuredTaskRequest,
    ): Result<StructuredTaskResponse> = withContext(Dispatchers.IO) {
        runCatching {
            val req = Request.Builder()
                .url("${credentials.gatewayUrl.trimEnd('/')}/v1/ai/structured")
                .header("Authorization", "Bearer ${credentials.deviceToken}")
                .post(json.encodeToString(body).toRequestBody(jsonMedia))
                .build()
            executeJson<StructuredTaskResponse>(req)
        }
    }

    private inline fun <reified T> executeJson(request: Request): T {
        http.newCall(request).execute().use { res ->
            val raw = res.body?.string().orEmpty()
            if (!res.isSuccessful) {
                val msg = runCatching { json.decodeFromString<HouseholdErrorBody>(raw).error }
                    .getOrNull()?.takeIf { it.isNotBlank() }
                    ?: when (res.code) {
                        401 -> "Association expirée. Scannez un nouveau QR code dans Family Hub."
                        403 -> "Accès révoqué par l’administrateur familial."
                        429 -> "Limite quotidienne atteinte. Réessayez demain."
                        else -> "Échec de la requête (${res.code}). Veuillez réessayer."
                    }
                throw IOException(msg)
            }
            return json.decodeFromString(raw)
        }
    }
}
