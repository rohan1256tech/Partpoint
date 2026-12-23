package `in`.partpoint.delivery

import `in`.partpoint.core.ui.itemsLabel
import `in`.partpoint.core.ui.distance
import androidx.compose.foundation.selection.toggleable
import androidx.compose.ui.semantics.Role
import `in`.partpoint.core.ui.SecondaryButton
import `in`.partpoint.core.auth.push.NotificationPrompt
import `in`.partpoint.core.auth.push.RefreshOnOrderPush
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.Call
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.Directions
import androidx.compose.material.icons.outlined.DeliveryDining
import androidx.compose.material.icons.outlined.Storefront
import androidx.compose.material.icons.outlined.Store
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Checkbox
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import `in`.partpoint.core.network.ApiException
import `in`.partpoint.core.network.apiCall
import `in`.partpoint.core.ui.ErrorState
import `in`.partpoint.core.ui.Load
import `in`.partpoint.core.ui.StatusHero
import `in`.partpoint.core.ui.SectionCard
import `in`.partpoint.core.ui.InfoRow
import `in`.partpoint.core.ui.ItemLine
import `in`.partpoint.core.ui.BillRow
import `in`.partpoint.core.ui.CardDivider
import `in`.partpoint.core.ui.NoticeBanner
import `in`.partpoint.core.ui.Tone
import `in`.partpoint.core.ui.StepProgress
import `in`.partpoint.core.ui.IconTile
import `in`.partpoint.core.ui.LoadingScreen
import `in`.partpoint.core.ui.LoadingViewModel
import `in`.partpoint.core.ui.MessageState
import `in`.partpoint.core.ui.PrimaryButton
import `in`.partpoint.core.ui.SavingGreen
import `in`.partpoint.core.ui.SecureScreen
import `in`.partpoint.core.ui.StatusPill
import `in`.partpoint.core.ui.orderStatusColor
import `in`.partpoint.core.ui.dateTime
import `in`.partpoint.core.ui.rupees
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import javax.inject.Inject

fun riderStatus(status: String, accepted: Boolean = true) = when {
    status == "assigned" && !accepted -> "New offer"
    status == "assigned" -> "Go to pickup"
    status == "picked_up" -> "Picked up"
    status == "out_for_delivery" -> "Delivering"
    status == "delivered" -> "Delivered"
    status == "cancelled" -> "Cancelled"
    else -> status
}

// ------------------------------------------------------------------------------------- home (jobs)

data class Home(val online: Boolean, val jobs: List<Job>, val open: List<OpenJob> = emptyList())

@HiltViewModel
class JobsViewModel @Inject constructor(private val api: DeliveryApi) : LoadingViewModel<Home>() {
    private val _toggling = MutableStateFlow(false)
    val toggling: StateFlow<Boolean> = _toggling.asStateFlow()

    init {
        reload()
    }

    /** A rider has only a few active jobs; their details carry accepted state, pickup and drop. */
    override suspend fun fetch(): Home = coroutineScope {
        val me = async { api.me() }
        val active = api.jobs(scope = "active").items
        val jobs = active.map { j -> async { api.job(j.id) } }.awaitAll()
        val open = async { runCatching { api.openJobs().items }.getOrDefault(emptyList()) }
        Home(me.await().profile?.isAvailable ?: false, jobs.sortedWith(compareByDescending<Job> { it.isOffer }.thenBy { it.createdAt }), open.await())
    }

    private val _taking = MutableStateFlow<String?>(null)
    val taking: StateFlow<String?> = _taking.asStateFlow()

    /** First come, first served: another rider may have taken it a moment ago. */
    fun take(id: String, onTaken: (String) -> Unit, onError: (String) -> Unit) = viewModelScope.launch {
        _taking.value = id
        try {
            apiCall { api.take(id) }
            onTaken(id)
        } catch (e: ApiException) {
            onError(e.message ?: "Couldn't take this job")
            reload(pullToRefresh = true)
        } finally {
            _taking.value = null
        }
    }

    fun setOnline(online: Boolean, onError: (String) -> Unit) = viewModelScope.launch {
        _toggling.value = true
        try {
            val res = apiCall { api.setAvailability(Availability(online)) }
            update { it.copy(online = res.isAvailable) }
        } catch (e: ApiException) {
            onError(e.message ?: "Couldn't change availability")
        } finally {
            _toggling.value = false
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun JobsScreen(onJob: (String) -> Unit, vm: JobsViewModel = hiltViewModel()) {
    val state by vm.state.collectAsStateWithLifecycle()
    val refreshing by vm.refreshing.collectAsStateWithLifecycle()
    val toggling by vm.toggling.collectAsStateWithLifecycle()
    val taking by vm.taking.collectAsStateWithLifecycle()
    val snackbar = remember { SnackbarHostState() }
    val scope = rememberCoroutineScope()
    LaunchedEffect(Unit) { vm.reload() }
    RefreshOnOrderPush { vm.reload() }

    Scaffold(topBar = { TopAppBar(title = { `in`.partpoint.core.ui.Wordmark(markSize = 28.dp, textSize = 19.sp, suffix = "Delivery") }) }, snackbarHost = { SnackbarHost(snackbar) }) { padding ->
        when (val s = state) {
            Load.Loading -> LoadingScreen()
            is Load.Failed -> ErrorState(s.message) { vm.reload() }
            is Load.Ready -> PullToRefreshBox(isRefreshing = refreshing, onRefresh = { vm.reload(pullToRefresh = true) }, modifier = Modifier.padding(padding)) {
                val home = s.data
                LazyColumn(contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp), modifier = Modifier.fillMaxSize()) {
                    item {
                        Surface(
                            shape = RoundedCornerShape(20.dp),
                            color = if (home.online) SavingGreen.copy(alpha = 0.14f) else MaterialTheme.colorScheme.surfaceContainerHigh,
                        ) {
                            Row(Modifier.fillMaxWidth().padding(18.dp), verticalAlignment = Alignment.CenterVertically) {
                                Column(Modifier.weight(1f)) {
                                    Text(if (home.online) "You're online" else "You're offline", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.SemiBold)
                                    Text(
                                        if (home.online && home.jobs.isNotEmpty()) "Finish your deliveries before you go offline." else if (home.online) "Packed orders near you are offered here." else "Go online to get delivery jobs.",
                                        style = MaterialTheme.typography.bodyMedium,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                }
                                Switch(
                                    checked = home.online,
                                    enabled = !toggling,
                                    onCheckedChange = { vm.setOnline(it) { msg -> scope.launch { snackbar.showSnackbar(msg) } } },
                                )
                            }
                        }
                    }
                    item { NotificationPrompt("rider_jobs", "Get job offers instantly", "New delivery jobs are offered by notification. Without it you'll only see them when you open the app.") }
                    if (home.online && home.open.isNotEmpty()) {
                        item { Text("Ready for pickup (${home.open.size})", style = MaterialTheme.typography.titleSmall) }
                        items(home.open, key = { "open-" + it.id }) { j ->
                            OpenJobCard(j, busy = taking == j.id, enabled = taking == null) {
                                vm.take(j.id, onTaken = onJob, onError = { msg -> scope.launch { snackbar.showSnackbar(msg) } })
                            }
                        }
                    }
                    if (home.jobs.isEmpty() && (!home.online || home.open.isEmpty())) {
                        item {
                            Column(Modifier.fillMaxWidth().padding(top = 48.dp)) {
                                MessageState(
                                    Icons.Outlined.DeliveryDining,
                                    "No jobs right now",
                                    if (home.online) "New jobs appear here by themselves, and your phone rings." else "Switch on to start getting jobs.",
                                )
                            }
                        }
                    } else if (home.jobs.isNotEmpty()) {
                        item { Text("Your jobs", style = MaterialTheme.typography.titleSmall) }
                        items(home.jobs, key = { it.id }) { j -> JobCard(j) { onJob(j.id) } }
                    }
                }
            }
        }
    }
}

/** An order waiting for any rider: where to collect, where it goes, how far, and what they get. */
@Composable
private fun OpenJobCard(j: OpenJob, busy: Boolean, enabled: Boolean, onTake: () -> Unit) {
    Card(shape = RoundedCornerShape(18.dp), colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface), border = androidx.compose.foundation.BorderStroke(1.5.dp, `in`.partpoint.core.ui.BrandColors.Orange)) {
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text(j.orderNumber, style = MaterialTheme.typography.labelLarge)
                    Text("Ready ${dateTime(j.readySince)} · ${itemsLabel(j.itemCount)}", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                if (j.earningPaise > 0) {
                    Text(rupees(j.earningPaise), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold, color = SavingGreen)
                }
            }
            Leg(Icons.Outlined.Storefront, "Pick up", j.pickup.businessName.orEmpty(), j.pickup.full())
            Leg(Icons.Outlined.Store, "Deliver to", j.drop.full(), null)
            JobFacts(j.distanceKm, j.collectPaise)
            PrimaryButton("Take this job", onClick = onTake, enabled = enabled, loading = busy)
        }
    }
}

@Composable
private fun JobCard(j: Job, onClick: () -> Unit) {
    Card(
        onClick = onClick,
        shape = RoundedCornerShape(20.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        border = androidx.compose.foundation.BorderStroke(if (j.isOffer) 2.dp else 1.dp, if (j.isOffer) `in`.partpoint.core.ui.BrandColors.Orange else MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.7f)),
    ) {
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(j.orderNumber, style = MaterialTheme.typography.labelLarge, modifier = Modifier.weight(1f))
                StatusPill(riderStatus(j.status, j.deliveryAccepted), orderStatusColor(j.status))
            }
            Leg(Icons.Outlined.Storefront, "Pick up", j.pickup?.businessName ?: j.wholesaler.businessName.orEmpty(), j.pickup?.full())
            Leg(Icons.Outlined.Store, "Deliver to", j.retailer?.shopName ?: j.address.contactName.orEmpty(), j.address.full())
            Text(itemsLabel(j.itemCount), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            JobFacts(j.distanceKm, j.collectPaise.takeIf { j.collectedAt == null })
        }
    }
}

/** How far the trip is, and what to take at the door. */
@Composable
private fun JobFacts(distanceKm: Double?, collectPaise: Long?) {
    val facts = listOfNotNull(distanceKm?.let { "${distance(it)} trip" }, collectPaise?.let { "Collect ${rupees(it)} at the door" })
    if (facts.isNotEmpty()) Text(facts.joinToString(" · "), style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold)
}

@Composable
private fun Leg(icon: androidx.compose.ui.graphics.vector.ImageVector, label: String, name: String, area: String?) {
    Row {
        Icon(icon, null, modifier = Modifier.size(20.dp), tint = MaterialTheme.colorScheme.primary)
        Column(Modifier.padding(start = 10.dp)) {
            Text(label, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Text(name, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium)
            area?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
        }
    }
}

// ------------------------------------------------------------------------------------- job (guided steps)

@HiltViewModel
class JobViewModel @Inject constructor(private val api: DeliveryApi, handle: SavedStateHandle) : LoadingViewModel<Job>() {
    private val id: String = checkNotNull(handle["id"])
    private val _busy = MutableStateFlow(false)
    val busy: StateFlow<Boolean> = _busy.asStateFlow()

    init {
        reload()
    }

    override suspend fun fetch() = api.job(id)

    private fun step(onError: (String) -> Unit, call: suspend () -> Job) = viewModelScope.launch {
        _busy.value = true
        try {
            val j = apiCall { call() }
            update { j }
        } catch (e: ApiException) {
            onError(e.message ?: "Something went wrong")
        } finally {
            _busy.value = false
        }
    }

    fun accept(onError: (String) -> Unit) = step(onError) { api.accept(id) }
    fun pickup(onError: (String) -> Unit) = step(onError) { api.pickup(id) }
    fun startDelivery(onError: (String) -> Unit) = step(onError) { api.outForDelivery(id) }
    fun deliver(code: String, collected: Boolean, onError: (String) -> Unit) = step(onError) { api.deliver(id, DeliverBody(code, collected)) }

    fun arriving(onError: (String) -> Unit) = step(onError) { api.arriving(id) }

    fun decline(reason: String?, onDone: () -> Unit, onError: (String) -> Unit) = viewModelScope.launch {
        _busy.value = true
        try {
            apiCall { api.decline(id, DeclineBody(reason)) }
            onDone()
        } catch (e: ApiException) {
            onError(e.message ?: "Couldn't decline")
        } finally {
            _busy.value = false
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun JobScreen(onBack: () -> Unit, vm: JobViewModel = hiltViewModel()) {
    val state by vm.state.collectAsStateWithLifecycle()
    val busy by vm.busy.collectAsStateWithLifecycle()
    val snackbar = remember { SnackbarHostState() }
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val showError: (String) -> Unit = { msg -> scope.launch { snackbar.showSnackbar(msg) } }
    var declining by remember { mutableStateOf(false) }
    RefreshOnOrderPush { vm.reload() }
    val checked = remember { mutableStateListOf<Int>() }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text((state as? Load.Ready)?.data?.orderNumber ?: "Job") },
                navigationIcon = { IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Outlined.ArrowBack, contentDescription = "Back") } },
            )
        },
        snackbarHost = { SnackbarHost(snackbar) },
    ) { padding ->
        when (val s = state) {
            Load.Loading -> LoadingScreen()
            is Load.Failed -> ErrorState(s.message) { vm.reload() }
            is Load.Ready -> {
                val j = s.data
                // imePadding keeps the action bar (e.g. Confirm delivery) above the keyboard.
                Column(Modifier.padding(padding).fillMaxSize().imePadding()) {
                    Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
                        StepBanner(j)
                        if (j.status !in setOf("delivered", "cancelled")) CollectNotice(j)
                        if (j.status == "out_for_delivery") {
                            SecondaryButton(onClick = { vm.arriving(showError) }, enabled = !busy && !j.arriving, modifier = Modifier.fillMaxWidth()) {
                                Text(if (j.arriving) "Shop told you're almost there" else "Tell the shop I'm almost there")
                            }
                        }
                        val pickup = j.pickup
                        if (pickup != null && j.status in setOf("assigned", "picked_up")) {
                            PlaceCard("Pick up from", pickup.businessName ?: j.wholesaler.businessName.orEmpty(), pickup, context, highlight = j.status == "assigned" && j.deliveryAccepted)
                        }
                        j.replacementFor?.let {
                            `in`.partpoint.core.ui.NoticeBanner(
                                if (j.status == "delivered") "Take the faulty parts back to ${j.wholesaler.businessName ?: "the shop"}."
                                else "This replaces parts from order ${it.orderNumber}. Nothing to collect in money. At the door, take the faulty parts back and return them to the shop.",
                                title = "Collect the faulty parts",
                                tone = `in`.partpoint.core.ui.Tone.Warning,
                            )
                        }
                        if (j.status != "delivered") {
                            PlaceCard("Deliver to", j.retailer?.shopName ?: j.address.contactName.orEmpty(), j.address, context, highlight = j.status == "picked_up" || j.status == "out_for_delivery")
                        }

                        if (j.status != "delivered") {
                            val pickingUp = j.status == "assigned" && j.deliveryAccepted
                            SectionCard(
                                title = if (pickingUp) "Check items (${checked.size}/${j.items.size})" else "Items (${j.itemCount})",
                                icon = Icons.Outlined.CheckCircle,
                            ) {
                                if (pickingUp) StepProgress(checked.size, j.items.size.coerceAtLeast(1), fill = SavingGreen)
                                j.items.forEachIndexed { i, item ->
                                    if (i > 0) CardDivider()
                                    ItemLine(
                                        name = item.productName,
                                        detail = "${item.variantName} · Qty ${item.qty}",
                                        amount = null,
                                        leading = if (pickingUp) {
                                            { Checkbox(checked = i in checked, onCheckedChange = { if (it) checked.add(i) else checked.remove(i) }) }
                                        } else null,
                                    )
                                }
                                if (pickingUp) {
                                    Text("Tick each item as you check it.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                }
                            }
                        }
                    }
                    ActionBar(j, busy, allChecked = checked.size >= j.items.size, vm, showError, onDecline = { declining = true })
                }
            }
        }
    }

    if (declining) {
        var reason by remember { mutableStateOf("") }
        AlertDialog(
            onDismissRequest = { declining = false },
            title = { Text("Give this job back?") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    Text("It is offered again to other delivery partners nearby. Please only do this before you pick up the parcel.")
                    OutlinedTextField(reason, { reason = it.take(300) }, label = { Text("Reason (optional)") }, placeholder = { Text("My bike broke down") })
                }
            },
            confirmButton = {
                TextButton(onClick = {
                    declining = false
                    vm.decline(reason.trim().ifEmpty { null }, onDone = onBack, onError = showError)
                }) { Text("Give back", color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = { TextButton(onClick = { declining = false }) { Text("Keep job") } },
        )
    }
}

@Composable
private fun StepBanner(j: Job) {
    val (title, body) = when {
        j.isOffer -> "New delivery job" to "Accept to confirm you'll pick this up, or decline so another rider gets it."
        j.status == "assigned" -> "Go to the pickup" to "Collect the parcel, tick each item, then tap Picked up."
        j.status == "picked_up" -> "Parcel collected" to "Start the delivery when you leave for the shop."
        j.status == "out_for_delivery" -> "Deliver the parcel" to "Hand it over, then ask the shop for their 4-digit delivery code."
        j.status == "delivered" -> "Delivered" to "Well done. Your pay for this job has been added."
        j.status == "cancelled" -> "Cancelled" to "This order was cancelled. Nothing more to do."
        else -> riderStatus(j.status) to ""
    }
    // Accept → pick up → start → deliver.
    val step = when {
        j.isOffer -> 0
        j.status == "assigned" -> 1
        j.status == "picked_up" -> 2
        j.status == "out_for_delivery" -> 3
        j.status == "delivered" -> 4
        else -> 0
    }
    StatusHero(
        eyebrow = "Order ${j.orderNumber} · ${itemsLabel(j.itemCount)}",
        title = title,
        subtitle = body.ifEmpty { null },
        statusLabel = riderStatus(j.status, j.deliveryAccepted),
        progress = if (j.status == "cancelled") null else step to 4,
        trailing = j.riderPayPaise?.takeIf { it > 0 }?.let { pay ->
            {
                Column(horizontalAlignment = Alignment.End, modifier = Modifier.padding(start = 12.dp)) {
                    Text(if (j.status == "delivered") "You got" else "For you", style = MaterialTheme.typography.labelMedium, color = androidx.compose.ui.graphics.Color.White.copy(alpha = 0.7f))
                    Text(rupees(pay), style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold, color = `in`.partpoint.core.ui.BrandColors.Orange)
                }
            }
        },
    )
}

/** Says plainly whether the rider takes anything at the door, so nobody asks the shop twice. */
@Composable
private fun CollectNotice(j: Job) {
    val collect = j.collectPaise
    if (collect != null && j.collectedAt == null) {
        NoticeBanner(
            "Take ${rupees(collect)} from the shop before you hand over the parcel, then bring it to ${j.wholesaler.businessName ?: "the wholesaler"}.",
            title = "Collect ${rupees(collect)} at the door",
            tone = Tone.Warning,
        )
    } else {
        NoticeBanner("The shop settles this order with the wholesaler. Take nothing at the door.", title = "Nothing to collect")
    }
}

@Composable
private fun PlaceCard(label: String, name: String, place: Place, context: Context, highlight: Boolean) {
    SectionCard(highlight = highlight) {
        InfoRow(
            if (label.startsWith("Pick")) Icons.Outlined.Storefront else Icons.Outlined.Store,
            label,
            name.ifBlank { "—" },
            detail = place.full(),
        )
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            FilledTonalButton(onClick = { context.navigateTo(place) }, modifier = Modifier.weight(1f)) {
                Icon(Icons.Outlined.Directions, null, modifier = Modifier.size(18.dp))
                Spacer(Modifier.width(6.dp))
                Text("Navigate")
            }
            place.phoneNumber()?.let { phone ->
                SecondaryButton(onClick = { context.call(phone) }, modifier = Modifier.weight(1f)) {
                    Icon(Icons.Outlined.Call, null, modifier = Modifier.size(18.dp))
                    Spacer(Modifier.width(6.dp))
                    Text("Call")
                }
            }
        }
    }
}

@Composable
private fun ActionBar(j: Job, busy: Boolean, allChecked: Boolean, vm: JobViewModel, showError: (String) -> Unit, onDecline: () -> Unit) {
    if (j.status in setOf("delivered", "cancelled")) return
    Surface(tonalElevation = 3.dp, shadowElevation = 8.dp) {
        Column(Modifier.fillMaxWidth().navigationBarsPadding().padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            when {
                j.isOffer -> Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    SecondaryButton(onClick = onDecline, enabled = !busy) { Text("Decline") }
                    Column(Modifier.weight(1f)) { PrimaryButton("Accept job", onClick = { vm.accept(showError) }, loading = busy) }
                }
                j.status == "assigned" -> {
                    PrimaryButton(
                        if (allChecked) "Picked up" else "Tick all items to confirm pickup",
                        onClick = { vm.pickup(showError) },
                        enabled = allChecked,
                        loading = busy,
                    )
                    // Before pickup a rider can still give the job back; it is offered to others again.
                    TextButton(onClick = onDecline, enabled = !busy, modifier = Modifier.fillMaxWidth()) { Text("Can't do this job? Give it back") }
                }
                j.status == "picked_up" -> PrimaryButton("Start delivery", onClick = { vm.startDelivery(showError) }, loading = busy)
                j.status == "out_for_delivery" -> CodeEntry(busy, j.collectPaise.takeIf { j.collectedAt == null }) { code, collected -> vm.deliver(code, collected, showError) }
            }
        }
    }
}

/** The retailer reads out their code; wrong codes are limited by the admin, so the field is explicit. */
@Composable
private fun CodeEntry(busy: Boolean, collectPaise: Long?, onSubmit: (code: String, collected: Boolean) -> Unit) {
    SecureScreen()
    var code by rememberSaveable { mutableStateOf("") }
    var collected by rememberSaveable { mutableStateOf(false) }
    val ready = code.length == 4 && (collectPaise == null || collected)
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (collectPaise != null) {
            Row(
                Modifier.fillMaxWidth().toggleable(value = collected, enabled = !busy, role = Role.Checkbox, onValueChange = { collected = it }).padding(vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Checkbox(checked = collected, onCheckedChange = null)
                Text("I have collected ${rupees(collectPaise)} from the shop", style = MaterialTheme.typography.titleSmall, modifier = Modifier.padding(start = 12.dp))
            }
        }
        OutlinedTextField(
            value = code,
            onValueChange = { code = it.filter(Char::isDigit).take(4) },
            label = { Text("Retailer's 4-digit delivery code") }, placeholder = { Text("0000") },
            singleLine = true,
            textStyle = MaterialTheme.typography.headlineSmall.copy(letterSpacing = 12.sp, textAlign = TextAlign.Center),
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.NumberPassword, imeAction = ImeAction.Done),
            keyboardActions = KeyboardActions(onDone = { if (ready && !busy) onSubmit(code, collected) }),
            modifier = Modifier.fillMaxWidth(),
        )
        PrimaryButton("Confirm delivery", onClick = { onSubmit(code, collected) }, enabled = ready, loading = busy)
    }
}

/** Opens Google Maps (or any maps app) with directions; no location permission needed in our app. */
fun Context.navigateTo(place: Place) {
    val destination = if (place.latitude != null && place.longitude != null) "${place.latitude},${place.longitude}" else place.full()
    val uri = Uri.parse("https://www.google.com/maps/dir/?api=1&destination=${Uri.encode(destination)}&travelmode=two-wheeler")
    try {
        startActivity(Intent(Intent.ACTION_VIEW, uri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    } catch (_: ActivityNotFoundException) {
        // No browser or maps app at all: nothing sensible to do.
    }
}

fun Context.call(phone: String) {
    try {
        startActivity(Intent(Intent.ACTION_DIAL, Uri.parse("tel:$phone")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    } catch (_: ActivityNotFoundException) {
    }
}

