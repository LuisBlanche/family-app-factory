package com.familyfactory.designsystem

import android.content.Context
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import java.util.Locale

@Stable
class TtsController(context: Context) {
    private var engine: TextToSpeech? = null
    var isReady by mutableStateOf(false)
        private set
    var isSpeaking by mutableStateOf(false)
        private set
    var speechRate by mutableFloatStateOf(1.0f)
        private set

    init {
        engine = TextToSpeech(context.applicationContext) { status ->
            isReady = status == TextToSpeech.SUCCESS
            if (isReady) {
                val res = engine?.setLanguage(Locale.FRENCH)
                if (res == TextToSpeech.LANG_MISSING_DATA || res == TextToSpeech.LANG_NOT_SUPPORTED) {
                    engine?.language = Locale.getDefault()
                }
                engine?.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                    override fun onStart(utteranceId: String?) { isSpeaking = true }
                    override fun onDone(utteranceId: String?) { isSpeaking = false }
                    @Deprecated("Deprecated in Java")
                    override fun onError(utteranceId: String?) { isSpeaking = false }
                })
            }
        }
    }

    fun speak(text: String) {
        if (!isReady || text.isBlank()) return
        engine?.setSpeechRate(speechRate)
        engine?.speak(text, TextToSpeech.QUEUE_FLUSH, null, "family_reply")
    }

    fun stop() {
        engine?.stop()
        isSpeaking = false
    }

    fun toggleSlowRate() {
        speechRate = if (speechRate > 0.9f) 0.78f else 1.0f
    }

    fun shutdown() {
        engine?.stop()
        engine?.shutdown()
        engine = null
    }
}

@Composable
fun rememberTtsController(): TtsController {
    val context = LocalContext.current
    val controller = remember(context) { TtsController(context) }
    DisposableEffect(controller) {
        onDispose { controller.shutdown() }
    }
    return controller
}

@Composable
fun TtsReadbackBar(
    spokenText: String,
    controller: TtsController,
    modifier: Modifier = Modifier,
) {
    Surface(modifier = modifier.fillMaxWidth(), tonalElevation = 2.dp) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(8.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            FilledTonalButton(
                onClick = { if (controller.isSpeaking) controller.stop() else controller.speak(spokenText) },
                modifier = Modifier.weight(1f),
            ) {
                Text(if (controller.isSpeaking) "Arrêter" else "Lire à voix haute")
            }
            OutlinedButton(onClick = { controller.speak(spokenText) }) {
                Text("Relire")
            }
            OutlinedButton(onClick = { controller.toggleSlowRate() }) {
                Text(if (controller.speechRate < 0.9f) "Lent" else "Normal")
            }
        }
    }
}
