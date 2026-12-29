package com.familyfactory.aiclient

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.media.ExifInterface
import android.net.Uri
import android.util.Base64
import com.familyfactory.auth.FamilyCredentials
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.util.concurrent.TimeUnit

@Serializable
data class CatalogApp(
    val slug: String,
    val name: String,
    val description: String,
    val iconEmoji: String = "✨",
    val accentHex: String = "#0F766E",
    val deliveryMode: String = "applet",
    val packageName: String = "",
    val latestVersionCode: Int = 1,
    val latestVersionName: String = "1.0.0",
    val apkDownloadUrl: String = "",
    val apkSha256: String = "",
    val modelAlias: String = "vision-default",
    val inputModes: List<String> = listOf("camera", "voice", "text"),
    val quickPrompts: List<String> = emptyList(),
)

@Serializable
data class DeviceQuotaInfo(
    val memberName: String = "Family Member",
    val label: String = "Phone",
    val dailyLimit: Int = 100,
    val remainingToday: Int = 100,
)

@Serializable
data class CatalogResponse(
    val device: DeviceQuotaInfo = DeviceQuotaInfo(),
    val apps: List<CatalogApp> = emptyList(),
)

@Serializable
data class AiMeta(
    val provider: String = "",
    val modelId: String = "",
    val modelAlias: String = "",
    val latencyMs: Long = 0,
    val demo: Boolean = false,
)

@Serializable
data class StructuredAiResponse(
    val headline: String,
    val badge: String = "Answer",
    val summary: String,
    val bullets: List<String> = emptyList(),
    val warning: String = "",
    val spokenText: String = "",
    val meta: AiMeta = AiMeta(),
)

@Serializable
data class VisionRequest(
    val appSlug: String,
    val prompt: String,
    val imageBase64: String = "",
    val mimeType: String = "image/jpeg",
    val language: String = "",
)

@Serializable
data class VoiceRequest(
    val appSlug: String,
    val transcript: String,
    val imageBase64: String = "",
    val mimeType: String = "image/jpeg",
    val language: String = "",
)

@Serializable
private data class ErrorBody(val error: String = "")

object ImageCompressor {
    fun compressUriToBase64Jpeg(
        context: Context,
        uri: Uri,
        maxEdgePx: Int = 1280,
        quality: Int = 80,
    ): String {
        val resolver = context.contentResolver
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        resolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }

        val longest = maxOf(bounds.outWidth, bounds.outHeight).coerceAtLeast(1)
        var sampleSize = 1
        while (longest / sampleSize > maxEdgePx * 2) {
            sampleSize *= 2
        }

        val decodeOpts = BitmapFactory.Options().apply { inSampleSize = sampleSize }
        val decoded = resolver.openInputStream(uri)?.use {
            BitmapFactory.decodeStream(it, null, decodeOpts)
        } ?: throw IOException("Could not read selected photo.")

        val rotation = runCatching {
            resolver.openInputStream(uri)?.use { stream ->
                when (ExifInterface(stream).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)) {
                    ExifInterface.ORIENTATION_ROTATE_90 -> 90f
                    ExifInterface.ORIENTATION_ROTATE_180 -> 180f
                    ExifInterface.ORIENTATION_ROTATE_270 -> 270f
                    else -> 0f
                }
            } ?: 0f
        }.getOrDefault(0f)

        val scale = if (maxOf(decoded.width, decoded.height) > maxEdgePx) {
            maxEdgePx.toFloat() / maxOf(decoded.width, decoded.height).toFloat()
        } else {
            1f
        }

        val matrix = Matrix().apply {
            if (scale < 1f) postScale(scale, scale)
            if (rotation != 0f) postRotate(rotation)
        }
        val transformed = Bitmap.createBitmap(decoded, 0, 0, decoded.width, decoded.height, matrix, true)
        if (transformed !== decoded) decoded.recycle()

        val out = ByteArrayOutputStream()
        transformed.compress(Bitmap.CompressFormat.JPEG, quality, out)
        transformed.recycle()
        return Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
    }
}

class FamilyGatewayClient(
    private val http: OkHttpClient = defaultHttpClient(),
) {
    private val json = Json { ignoreUnknownKeys = true; encodeDefaults = true }
    private val jsonMedia = "application/json; charset=utf-8".toMediaType()

    suspend fun fetchCatalog(credentials: FamilyCredentials): Result<CatalogResponse> = withContext(Dispatchers.IO) {
        runCatching {
            val req = Request.Builder()
                .url("${credentials.gatewayUrl.trimEnd('/')}/v1/catalog")
                .header("Authorization", "Bearer ${credentials.deviceToken}")
                .get()
                .build()
            executeJson(req)
        }
    }

    suspend fun askVision(
        credentials: FamilyCredentials,
        appSlug: String,
        prompt: String,
        imageBase64: String,
        language: String = "French",
    ): Result<StructuredAiResponse> = withContext(Dispatchers.IO) {
        runCatching {
            val payload = json.encodeToString(
                VisionRequest(
                    appSlug = appSlug,
                    prompt = prompt,
                    imageBase64 = imageBase64,
                    language = language,
                )
            )
            val req = Request.Builder()
                .url("${credentials.gatewayUrl.trimEnd('/')}/v1/vision")
                .header("Authorization", "Bearer ${credentials.deviceToken}")
                .post(payload.toRequestBody(jsonMedia))
                .build()
            executeJson(req)
        }
    }

    suspend fun askVoice(
        credentials: FamilyCredentials,
        appSlug: String,
        transcript: String,
        imageBase64: String = "",
        language: String = "French",
    ): Result<StructuredAiResponse> = withContext(Dispatchers.IO) {
        runCatching {
            val payload = json.encodeToString(
                VoiceRequest(
                    appSlug = appSlug,
                    transcript = transcript,
                    imageBase64 = imageBase64,
                    language = language,
                )
            )
            val req = Request.Builder()
                .url("${credentials.gatewayUrl.trimEnd('/')}/v1/voice")
                .header("Authorization", "Bearer ${credentials.deviceToken}")
                .post(payload.toRequestBody(jsonMedia))
                .build()
            executeJson(req)
        }
    }

    private inline fun <reified T> executeJson(request: Request): T {
        http.newCall(request).execute().use { res ->
            val raw = res.body?.string().orEmpty()
            if (!res.isSuccessful) {
                val msg = runCatching { json.decodeFromString<ErrorBody>(raw).error }
                    .getOrNull()
                    ?.takeIf { it.isNotBlank() }
                    ?: when (res.code) {
                        401 -> "Association expirée. Scannez un nouveau QR code dans Family Hub."
                        403 -> "Accès révoqué par l’administrateur familial."
                        429 -> "Limite quotidienne atteinte. Réessayez demain."
                        else -> "Connexion impossible (${res.code}). Veuillez réessayer."
                    }
                throw IOException(msg)
            }
            return json.decodeFromString(raw)
        }
    }

    companion object {
        fun defaultHttpClient(): OkHttpClient = OkHttpClient.Builder()
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(45, TimeUnit.SECONDS)
            .writeTimeout(45, TimeUnit.SECONDS)
            .build()
    }
}
