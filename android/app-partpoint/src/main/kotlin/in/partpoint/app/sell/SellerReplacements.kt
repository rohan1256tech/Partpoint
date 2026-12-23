package `in`.partpoint.app.sell

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.SwapHoriz
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dagger.hilt.android.lifecycle.HiltViewModel
import `in`.partpoint.app.shop.Replacement
import `in`.partpoint.core.network.ApiException
import `in`.partpoint.core.network.apiCall
import `in`.partpoint.core.ui.ErrorState
import `in`.partpoint.core.ui.Load
import `in`.partpoint.core.ui.LoadingScreen
import `in`.partpoint.core.ui.LoadingViewModel
import `in`.partpoint.core.ui.MessageState
import `in`.partpoint.core.ui.NoticeBanner
import `in`.partpoint.core.ui.PrimaryButton
import `in`.partpoint.core.ui.RemoteImage
import `in`.partpoint.core.ui.SecondaryButton
import `in`.partpoint.core.ui.SectionCard
import `in`.partpoint.core.ui.StatusPill
import `in`.partpoint.core.ui.Tone
import `in`.partpoint.core.ui.BrandColors
import `in`.partpoint.core.ui.dateTime
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import javax.inject.Inject

@HiltViewModel
class SellerReplacementsViewModel @Inject constructor(private val api: SellerApi) : LoadingViewModel<List<Replacement>>() {
    val waitingOnly = MutableStateFlow(true)

    init {
        reload()
    }

    override suspend fun fetch() = api.replacements(if (waitingOnly.value) "requested" else null).items

    fun show(waiting: Boolean) {
        waitingOnly.value = waiting
        reload()
    }

    suspend fun decide(id: String, approve: Boolean, note: String?) {
        apiCall { if (approve) api.approveReplacement(id, NoteBody(note)) else api.rejectReplacement(id, NoteBody(note)) }
        reload()
    }
}

private fun statusLabel(s: String) = when (s) {
    "requested" -> "Waiting for you"
    "approved" -> "Approved"
    "completed" -> "Replaced"
    "rejected" -> "Rejected"
    else -> "Withdrawn"
}

private fun statusColor(s: String) = when (s) {
    "requested" -> BrandColors.Orange
    "approved", "completed" -> BrandColors.Green
    "rejected" -> androidx.compose.ui.graphics.Color(0xFFC62828)
    else -> androidx.compose.ui.graphics.Color.Gray
}

/** Requests from retailers to replace faulty or wrong parts from a delivered order. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SellerReplacementsScreen(onBack: () -> Unit, onOrder: (String) -> Unit, vm: SellerReplacementsViewModel = hiltViewModel()) {
    val state by vm.state.collectAsStateWithLifecycle()
    val refreshing by vm.refreshing.collectAsStateWithLifecycle()
    val waiting by vm.waitingOnly.collectAsStateWithLifecycle()
    val snackbar = remember { SnackbarHostState() }
    val scope = rememberCoroutineScope()
    var rejecting by remember { mutableStateOf<Replacement?>(null) }
    var approving by remember { mutableStateOf<Replacement?>(null) }
    `in`.partpoint.core.auth.push.RefreshOnOrderPush(intervalMs = 30_000) { vm.reload() }

    fun decide(r: Replacement, approve: Boolean, note: String?) {
        scope.launch {
            try {
                vm.decide(r.id, approve, note)
                snackbar.showSnackbar(if (approve) "Approved. Pack the new parts from your Orders tab" else "Rejected. The retailer was told why")
            } catch (e: ApiException) {
                snackbar.showSnackbar(e.message ?: "Couldn't save")
            }
        }
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text("Replacements") },
                navigationIcon = { IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Outlined.ArrowBack, contentDescription = "Back") } },
            )
        },
        snackbarHost = { SnackbarHost(snackbar) },
    ) { padding ->
        Column(Modifier.padding(padding)) {
            Row(Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                FilterChip(selected = waiting, onClick = { vm.show(true) }, label = { Text("Waiting for you") })
                FilterChip(selected = !waiting, onClick = { vm.show(false) }, label = { Text("All") })
            }
            when (val s = state) {
                Load.Loading -> LoadingScreen()
                is Load.Failed -> ErrorState(s.message) { vm.reload() }
                is Load.Ready -> PullToRefreshBox(isRefreshing = refreshing, onRefresh = { vm.reload(pullToRefresh = true) }) {
                    if (s.data.isEmpty()) {
                        MessageState(Icons.Outlined.SwapHoriz, if (waiting) "No requests waiting" else "No replacement requests yet", "When a retailer reports a faulty or wrong part after delivery, it shows here.")
                    } else {
                        LazyColumn(contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp), modifier = Modifier.fillMaxSize()) {
                            items(s.data, key = { it.id }) { r ->
                                ReplacementCard(r, onOrder, onApprove = { approving = r }, onReject = { rejecting = r })
                            }
                        }
                    }
                }
            }
        }
    }

    approving?.let { r ->
        AlertDialog(
            onDismissRequest = { approving = null },
            title = { Text("Approve this replacement?") },
            text = { Text("A free order for the same parts is added to your Orders tab, ready to pack. The pieces come out of your stock. The delivery partner brings the faulty parts back to you.") },
            confirmButton = { TextButton(onClick = { approving = null; decide(r, true, null) }) { Text("Approve") } },
            dismissButton = { TextButton(onClick = { approving = null }) { Text("Not now") } },
        )
    }
    rejecting?.let { r ->
        var note by remember { mutableStateOf("") }
        AlertDialog(
            onDismissRequest = { rejecting = null },
            title = { Text("Reject this request?") },
            text = {
                OutlinedTextField(note, { note = it.take(300) }, label = { Text("Reason for the retailer") }, placeholder = { Text("The part was damaged after fitting") })
            },
            confirmButton = {
                TextButton(enabled = note.trim().length >= 3, onClick = { rejecting = null; decide(r, false, note.trim()) }) {
                    Text("Reject", color = MaterialTheme.colorScheme.error)
                }
            },
            dismissButton = { TextButton(onClick = { rejecting = null }) { Text("Cancel") } },
        )
    }
}

@Composable
private fun ReplacementCard(r: Replacement, onOrder: (String) -> Unit, onApprove: () -> Unit, onReject: () -> Unit) {
    SectionCard(highlight = r.status == "requested") {
        Row {
            Column(Modifier.weight(1f)) {
                Text(r.retailer.shopName, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
                Text("Order ${r.orderNumber} · ${dateTime(r.createdAt)}", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            StatusPill(statusLabel(r.status), statusColor(r.status))
        }
        r.items.forEach { i -> Text("${i.qty} × ${i.productName}${if (i.variantName.isNotBlank()) " (${i.variantName})" else ""}", style = MaterialTheme.typography.bodyMedium) }
        NoticeBanner(r.reason, title = "What the retailer says", tone = Tone.Warning)
        if (r.photoUrls.isNotEmpty()) {
            Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                r.photoUrls.forEach { RemoteImage(it, modifier = Modifier.size(96.dp)) }
            }
        }
        r.decisionNote?.let { Text("Note: $it", style = MaterialTheme.typography.bodySmall) }
        if (r.status == "requested") {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                SecondaryButton(onClick = onReject, modifier = Modifier.weight(1f)) { Text("Reject") }
                PrimaryButton("Approve", onClick = onApprove, modifier = Modifier.weight(1f))
            }
        }
        r.replacementOrder?.let { n ->
            TextButton(onClick = { onOrder(n.id) }, modifier = Modifier.fillMaxWidth()) { Text("Open replacement order ${n.orderNumber}") }
        }
        TextButton(onClick = { onOrder(r.orderId) }) { Text("Open original order") }
    }
}
