package com.familyfactory.designsystem

import android.content.Intent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.AssistChip
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import com.familyfactory.aiclient.StructuredAiResponse

@Composable
fun StructuredResultCard(
    response: StructuredAiResponse,
    onReadAloud: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    Card(
        modifier = modifier.fillMaxWidth(),
        elevation = CardDefaults.cardElevation(defaultElevation = 2.dp),
    ) {
        Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = response.headline,
                    style = MaterialTheme.typography.titleLarge,
                    modifier = Modifier.weight(1f).padding(end = 8.dp),
                )
                AssistChip(onClick = {}, label = { Text(response.badge) })
            }

            if (response.summary.isNotBlank()) {
                Text(text = response.summary, style = MaterialTheme.typography.bodyLarge)
            }

            if (response.bullets.isNotEmpty()) {
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    response.bullets.forEach { bullet ->
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text("•", style = MaterialTheme.typography.bodyLarge)
                            Text(bullet, style = MaterialTheme.typography.bodyMedium)
                        }
                    }
                }
            }

            if (response.warning.isNotBlank()) {
                Surface(color = CautionBg, shape = MaterialTheme.shapes.small, modifier = Modifier.fillMaxWidth()) {
                    Text(
                        text = response.warning,
                        color = CautionFg,
                        style = MaterialTheme.typography.bodyMedium,
                        modifier = Modifier.padding(12.dp),
                    )
                }
            }

            Spacer(Modifier.height(2.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedButton(onClick = onReadAloud, modifier = Modifier.weight(1f)) {
                    Text("Lire à voix haute")
                }
                OutlinedButton(
                    onClick = {
                        val shareBody = buildString {
                            appendLine(response.headline)
                            appendLine(response.summary)
                            response.bullets.forEach { appendLine("- $it") }
                        }.trim()
                        val intent = Intent(Intent.ACTION_SEND).apply {
                            type = "text/plain"
                            putExtra(Intent.EXTRA_TEXT, shareBody)
                        }
                        context.startActivity(Intent.createChooser(intent, "Partager la réponse"))
                    },
                    modifier = Modifier.weight(1f),
                ) {
                    Text("Partager")
                }
            }
        }
    }
}
