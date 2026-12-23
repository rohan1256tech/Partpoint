package `in`.partpoint.app.shop

import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.AddAPhoto
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Schedule
import androidx.compose.material.icons.outlined.SwapHoriz
import androidx.compose.material3.Checkbox
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import `in`.partpoint.core.ui.BrandColors
import `in`.partpoint.core.ui.CardDivider
import `in`.partpoint.core.ui.NoticeBanner
import `in`.partpoint.core.ui.PrimaryButton
import `in`.partpoint.core.ui.QtyStepper
import `in`.partpoint.core.ui.RemoteImage
import `in`.partpoint.core.ui.SecondaryButton
import `in`.partpoint.core.ui.SectionCard
import `in`.partpoint.core.ui.Tone
import `in`.partpoint.core.ui.dateTime
import kotlinx.coroutines.delay
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

private val CLOCK = DateTimeFormatter.ofPattern("h:mm a", Locale.ENGLISH).withZone(ZoneId.of("Asia/Kolkata"))

/** "Arriving by 3:45 PM · in about 25 min", like the food and grocery apps. Ticks while the screen is open. */
@Composable
fun ArrivalCard(estimatedAt: String, status: String) {
    val at = remember(estimatedAt) { runCatching { Instant.parse(estimatedAt) }.getOrNull() } ?: return
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(at) {
        while (true) {
            delay(30_000)
            now = System.currentTimeMillis()
        }
    }
    val minutes = ((at.toEpochMilli() - now) / 60_000).coerceAtLeast(1)
    val left = if (minutes >= 60) "${minutes / 60} h ${minutes % 60} min" else "$minutes min"
    Surface(shape = RoundedCornerShape(20.dp), color = BrandColors.Green, modifier = Modifier.fillMaxWidth()) {
        Row(Modifier.padding(16.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
            Box(Modifier.size(48.dp).clip(RoundedCornerShape(14.dp)).background(androidx.compose.ui.graphics.Color.White.copy(alpha = 0.18f)), contentAlignment = Alignment.Center) {
                Icon(Icons.Outlined.Schedule, null, tint = androidx.compose.ui.graphics.Color.White)
            }
            Column(Modifier.weight(1f)) {
                Text(
                    if (status == "out_for_delivery") "Arriving in $left" else "Arriving in about $left",
                    style = MaterialTheme.typography.titleLarge,
                    fontWeight = FontWeight.Bold,
                    color = androidx.compose.ui.graphics.Color.White,
                )
                Text(
                    "Expected by ${CLOCK.format(at)} · may change with traffic",
                    style = MaterialTheme.typography.bodySmall,
                    color = androidx.compose.ui.graphics.Color.White.copy(alpha = 0.85f),
                )
            }
        }
    }
}

private fun replacementHeadline(r: Replacement) = when (r.status) {
    "requested" -> "Waiting for ${r.wholesaler.businessName}"
    "approved" -> "Approved: new parts are on the way"
    "completed" -> "Replaced"
    "rejected" -> "Not approved"
    else -> "Request withdrawn"
}

/** What happened to a replacement request, or the button to ask for one. */
@Composable
fun ReplacementSection(o: OrderDetail, onAsk: () -> Unit, onWithdraw: () -> Unit, onOrder: (String) -> Unit) {
    val r = o.replacement
    if (r != null && r.status != "cancelled") {
        SectionCard(title = "Replacement", icon = Icons.Outlined.SwapHoriz, highlight = r.status == "requested" || r.status == "approved") {
            Text(replacementHeadline(r), style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
            r.items.forEach { i -> Text("${i.qty} × ${i.productName}${if (i.variantName.isNotBlank()) " (${i.variantName})" else ""}", style = MaterialTheme.typography.bodyMedium) }
            Text("Your reason: ${r.reason}", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            r.decisionNote?.let { NoticeBanner(it, title = "Note from the shop", tone = if (r.status == "rejected") Tone.Error else Tone.Info) }
            when (r.status) {
                "requested" -> TextButton(onClick = onWithdraw) { Text("Withdraw request", color = MaterialTheme.colorScheme.error) }
                "approved" -> {
                    Text("Keep the faulty parts ready. The delivery partner takes them back when they hand over the new ones.", style = MaterialTheme.typography.bodySmall)
                    r.replacementOrder?.let { n -> SecondaryButton(onClick = { onOrder(n.id) }, modifier = Modifier.fillMaxWidth()) { Text("Track replacement ${n.orderNumber}") } }
                }
                else -> r.replacementOrder?.let { n -> TextButton(onClick = { onOrder(n.id) }) { Text("View replacement ${n.orderNumber}") } }
            }
        }
    }
    if (o.replaceableUntil != null) {
        SectionCard {
            Text("Part faulty or wrong?", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
            Text(
                "Ask the shop for a free replacement until ${dateTime(o.replaceableUntil)}. Add a photo to help them decide.",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            SecondaryButton(onClick = onAsk, modifier = Modifier.fillMaxWidth()) { Text("Ask for a replacement") }
        }
    }
}

/** Full-screen form: which parts, how many, why, and up to four photos. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ReplacementForm(o: OrderDetail, already: Map<String, Int>, onClose: () -> Unit, onSend: suspend (List<ReplacementPick>, String, List<Uri>) -> String?) {
    val picked = remember { mutableStateMapOf<String, Int>() }
    var reason by remember { mutableStateOf("") }
    val photos = remember { mutableStateListOf<Uri>() }
    var sending by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val pick = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia(4)) { uris ->
        uris.forEach { if (photos.size < 4 && it !in photos) photos.add(it) }
    }
    val items = o.items.filter { it.id.isNotBlank() && it.qty - (already[it.id] ?: 0) > 0 }
    var send by remember { mutableStateOf(false) }
    LaunchedEffect(send) {
        if (!send) return@LaunchedEffect
        sending = true
        error = onSend(picked.map { (id, q) -> ReplacementPick(id, q) }, reason.trim(), photos.toList())
        sending = false
        send = false
    }

    Dialog(onDismissRequest = { if (!sending) onClose() }, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Scaffold(
            topBar = {
                TopAppBar(
                    title = { Text("Ask for a replacement") },
                    navigationIcon = { IconButton(onClick = onClose, enabled = !sending) { Icon(Icons.Outlined.Close, contentDescription = "Close") } },
                )
            },
        ) { padding ->
            Column(
                Modifier.fillMaxSize().padding(padding).verticalScroll(rememberScrollState()).padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(16.dp),
            ) {
                SectionCard(title = "Which parts?") {
                    items.forEachIndexed { idx, i ->
                        if (idx > 0) CardDivider()
                        val max = i.qty - (already[i.id] ?: 0)
                        val q = picked[i.id]
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Checkbox(checked = q != null, onCheckedChange = { if (it) picked[i.id] = max else picked.remove(i.id) })
                            Column(Modifier.weight(1f)) {
                                Text(i.productName, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold)
                                Text(listOf(i.variantName, "$max can be replaced").filter { it.isNotBlank() }.joinToString(" · "), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            }
                        }
                        if (q != null && max > 1) QtyStepper(q, { picked[i.id] = it }, Modifier.padding(start = 48.dp), min = 1, max = max)
                    }
                }
                OutlinedTextField(
                    reason,
                    { reason = it.take(500) },
                    label = { Text("What is wrong?") },
                    placeholder = { Text("Display has lines, touch not working") },
                    minLines = 3,
                    modifier = Modifier.fillMaxWidth(),
                )
                SectionCard(title = "Photos (up to 4)") {
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        photos.forEach { uri ->
                            Box {
                                RemoteImage(uri.toString(), modifier = Modifier.size(72.dp))
                                IconButton(onClick = { photos.remove(uri) }, modifier = Modifier.size(24.dp).align(Alignment.TopEnd)) {
                                    Icon(Icons.Outlined.Close, contentDescription = "Remove photo", tint = androidx.compose.ui.graphics.Color.White)
                                }
                            }
                        }
                        if (photos.size < 4) {
                            Surface(
                                onClick = { pick.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) },
                                shape = RoundedCornerShape(12.dp),
                                color = MaterialTheme.colorScheme.surfaceVariant,
                                modifier = Modifier.size(72.dp),
                            ) {
                                Box(contentAlignment = Alignment.Center) { Icon(Icons.Outlined.AddAPhoto, contentDescription = "Add photo") }
                            }
                        }
                    }
                }
                error?.let { NoticeBanner(it, tone = Tone.Error) }
                PrimaryButton(
                    if (sending) "Sending…" else "Send request",
                    onClick = { send = true },
                    modifier = Modifier.fillMaxWidth(),
                    enabled = picked.isNotEmpty() && reason.trim().length >= 5 && !sending,
                    loading = sending,
                )
                Text(
                    "The shop checks your request. If they approve it, the new parts come as a free order and the delivery partner takes the faulty ones back.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
    }
}
