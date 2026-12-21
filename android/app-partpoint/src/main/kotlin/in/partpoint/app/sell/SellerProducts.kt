package `in`.partpoint.app.sell

import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.AddAPhoto
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.HourglassTop
import androidx.compose.material.icons.outlined.Inventory2
import androidx.compose.material.icons.outlined.PhotoLibrary
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExtendedFloatingActionButton
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import `in`.partpoint.app.shop.PendingChange
import `in`.partpoint.app.shop.ProductDetail
import `in`.partpoint.app.shop.ProductSummary
import `in`.partpoint.app.shop.SearchField
import `in`.partpoint.app.shop.Variant
import `in`.partpoint.app.shop.searchTerm
import `in`.partpoint.core.network.ApiException
import `in`.partpoint.core.network.apiCall
import `in`.partpoint.core.ui.BrandColors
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
import `in`.partpoint.core.ui.dateTime
import `in`.partpoint.core.ui.partIcon
import `in`.partpoint.core.ui.points
import kotlinx.coroutines.FlowPreview
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.debounce
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import javax.inject.Inject

private val GREEN = Color(0xFF15803D)
private val AMBER = Color(0xFFB45309)
private val RED = Color(0xFFC0262D)
private val GREY = Color(0xFF6B7280)

private fun statusLook(status: String) = when (status) {
    "active" -> "On sale" to GREEN
    "pending", "draft" -> "Waiting for approval" to AMBER
    "blocked" -> "Not approved" to RED
    "hidden" -> "Hidden by Rabzo" to GREY
    else -> status to GREY
}

// ------------------------------------------------------------------------------------- list

/** What the wholesaler wants to look at; each maps to one server filter. */
enum class ProductFilter(val label: String, val status: String? = null, val stock: String? = null) {
    ALL("All"),
    ON_SALE("On sale", status = "active"),
    WAITING("Waiting", status = "pending"),
    NOT_APPROVED("Not approved", status = "blocked"),
    LOW("Low stock", stock = "low"),
    OUT("Out of stock", stock = "out"),
}

data class ProductListState(
    val items: List<ProductSummary> = emptyList(),
    val loading: Boolean = false,
    val refreshing: Boolean = false,
    val endReached: Boolean = false,
    val error: String? = null,
    val loaded: Boolean = false,
)

@HiltViewModel
class SellerProductsViewModel @Inject constructor(private val api: SellerApi) : ViewModel() {
    private val _state = MutableStateFlow(ProductListState())
    val state: StateFlow<ProductListState> = _state.asStateFlow()
    private val query = MutableStateFlow("")
    private val _filter = MutableStateFlow(ProductFilter.ALL)
    val filter: StateFlow<ProductFilter> = _filter.asStateFlow()
    private var cursor: String? = null
    private var job: Job? = null
    private var fresher: Job? = null
    private var pages = 0

    init {
        @OptIn(FlowPreview::class)
        viewModelScope.launch { query.debounce(300).map(::searchTerm).distinctUntilChanged().collect { restart() } }
    }

    fun onQuery(q: String) {
        query.value = q
    }

    fun show(f: ProductFilter) {
        _filter.value = f
        restart()
    }

    fun restart(pull: Boolean = false) {
        job?.cancel()
        fresher?.cancel()
        cursor = null
        pages = 0
        _state.value = ProductListState(refreshing = pull)
        loadMore()
    }

    fun loadMore() {
        val s = _state.value
        if (s.loading || s.endReached) return
        _state.update { it.copy(loading = true, error = null) }
        job = viewModelScope.launch {
            try {
                val f = _filter.value
                val page = apiCall { api.products(searchTerm(query.value), f.status, f.stock, cursor) }
                cursor = page.nextCursor
                pages++
                _state.update { it.copy(items = (it.items + page.items).distinctBy { p -> p.id }, loading = false, refreshing = false, endReached = page.nextCursor == null, loaded = true) }
            } catch (e: ApiException) {
                _state.update { it.copy(loading = false, refreshing = false, error = e.message, loaded = true) }
            }
        }
    }

    /** Newest stock and approvals, without a spinner and without losing the reader's place. */
    fun refresh() {
        if (_state.value.loading || !_state.value.loaded) return
        fresher?.cancel()
        fresher = viewModelScope.launch {
            try {
                val f = _filter.value
                val page = apiCall { api.products(searchTerm(query.value), f.status, f.stock, null) }
                if (pages <= 1) {
                    if (!_state.value.loading) cursor = page.nextCursor
                    pages = 1
                    _state.update { it.copy(items = page.items, error = null, endReached = page.nextCursor == null) }
                } else {
                    val fresh = page.items.associateBy { it.id }
                    _state.update { it.copy(items = it.items.map { p -> fresh[p.id] ?: p }) }
                }
            } catch (_: ApiException) {
                // What is on screen stays; the next try is seconds away.
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SellerProductsScreen(onProduct: (String) -> Unit, onAdd: () -> Unit, onRequests: () -> Unit, vm: SellerProductsViewModel = hiltViewModel()) {
    val state by vm.state.collectAsStateWithLifecycle()
    val filter by vm.filter.collectAsStateWithLifecycle()
    var text by rememberSaveable { mutableStateOf("") }
    val list = rememberLazyListState()
    val nearEnd by remember { derivedStateOf { (list.layoutInfo.visibleItemsInfo.lastOrNull()?.index ?: 0) >= list.layoutInfo.totalItemsCount - 5 } }
    LaunchedEffect(list) { snapshotFlow { nearEnd }.distinctUntilChanged().filter { it }.collect { if (vm.state.value.loaded) vm.loadMore() } }
    // Coming back from a product: show what was just saved.
    LaunchedEffect(Unit) {
        vm.onQuery(text)
        vm.refresh()
    }
    `in`.partpoint.core.auth.push.RefreshOnOrderPush(intervalMs = 30_000) { vm.refresh() }

    Scaffold(
        topBar = {
            TopAppBar(title = { Text("My products") }, actions = {
                TextButton(onClick = onRequests) { Text("Stock requests", color = MaterialTheme.colorScheme.onSurface) }
            })
        },
        floatingActionButton = {
            ExtendedFloatingActionButton(
                onClick = onAdd,
                containerColor = BrandColors.Orange,
                contentColor = BrandColors.Ink,
                icon = { Icon(Icons.Outlined.Add, null) },
                text = { Text("Add product") },
            )
        },
    ) { padding ->
        Column(Modifier.padding(padding).fillMaxSize()) {
            SearchField(text, { text = it; vm.onQuery(it) }, "Search your products", Modifier.padding(horizontal = 16.dp))
            Row(Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                ProductFilter.entries.forEach { f -> FilterChip(selected = f == filter, onClick = { vm.show(f) }, label = { Text(f.label) }) }
            }
            PullToRefreshBox(isRefreshing = state.refreshing, onRefresh = { vm.restart(pull = true) }, modifier = Modifier.weight(1f)) {
                LazyColumn(
                    state = list,
                    contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 96.dp), // clear of the Add button
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                    modifier = Modifier.fillMaxSize(),
                ) {
                    items(state.items, key = { it.id }) { p -> ProductRow(p) { onProduct(p.id) } }
                    when {
                        state.loading && !state.refreshing -> item { Box(Modifier.fillMaxWidth().padding(16.dp), contentAlignment = Alignment.Center) { CircularProgressIndicator() } }
                        state.error != null -> item {
                            Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
                                Text(state.error ?: "", color = MaterialTheme.colorScheme.error)
                                TextButton(onClick = { vm.restart() }) { Text("Try again") }
                            }
                        }
                        state.loaded && state.items.isEmpty() -> item {
                            Box(Modifier.fillMaxWidth().padding(top = 24.dp)) {
                                if (searchTerm(text) == null && filter == ProductFilter.ALL) {
                                    MessageState(Icons.Outlined.Inventory2, "Your shop is empty", "Add your first product. It goes on sale once Rabzo approves it.", "Add product" to onAdd)
                                } else {
                                    MessageState(Icons.Outlined.Search, "Nothing here", "Try another name, model or filter.")
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun ProductRow(p: ProductSummary, onClick: () -> Unit) {
    val (label, color) = statusLook(p.status)
    Card(
        onClick = onClick,
        shape = RoundedCornerShape(20.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    ) {
        Row(Modifier.padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
            RemoteImage(p.thumbnailUrl, Modifier.size(68.dp), corner = 14.dp, fallback = partIcon(p.name, p.categoryName))
            Column(Modifier.padding(start = 12.dp).weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(p.name, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold, maxLines = 2, overflow = TextOverflow.Ellipsis)
                Row {
                    Text(p.minPricePaise?.let { points(it) } ?: "No points yet", style = MaterialTheme.typography.bodyMedium, modifier = Modifier.weight(1f))
                    Text(
                        if (p.totalStock <= 0) "Out of stock" else pieces(p.totalStock),
                        style = MaterialTheme.typography.bodyMedium,
                        fontWeight = FontWeight.SemiBold,
                        color = if (p.totalStock <= 0) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface,
                    )
                }
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    StatusPill(label, color)
                    if (p.pendingChanges > 0) StatusPill("Change waiting", AMBER)
                }
            }
        }
    }
}

internal fun pieces(n: Int) = if (n == 1) "1 piece" else "$n pieces"

// ------------------------------------------------------------------------------------- one product

@HiltViewModel
class SellerProductViewModel @Inject constructor(private val api: SellerApi, private val photos: PhotoUploader, handle: SavedStateHandle) : LoadingViewModel<ProductDetail>() {
    val id: String = checkNotNull(handle["id"])
    private val _busy = MutableStateFlow(false)
    val busy: StateFlow<Boolean> = _busy.asStateFlow()

    init {
        reload()
    }

    override suspend fun fetch() = api.product(id)

    /** Runs one change, shows the product as the server now has it, and reports the outcome in words. */
    fun change(tell: suspend (String) -> Unit, done: (before: ProductDetail?, after: ProductDetail) -> String, call: suspend () -> ProductDetail) = viewModelScope.launch {
        if (_busy.value) return@launch
        val before = (state.value as? Load.Ready)?.data
        _busy.value = true
        val message = try {
            val after = apiCall { call() }
            update { after }
            done(before, after)
        } catch (e: ApiException) {
            e.message ?: "Could not save"
        } finally {
            _busy.value = false
        }
        tell(message)
    }

    fun saveVariant(variantId: String, patch: VariantPatch, tell: suspend (String) -> Unit) = change(tell, { before, after ->
        val was = before?.variants?.firstOrNull { it.id == variantId }?.pendingChange?.id
        val now = after.variants.firstOrNull { it.id == variantId }?.pendingChange?.id
        when {
            after.status != "active" -> "Saved. Rabzo checks it before it goes on sale."
            now != null && now != was -> "Sent to Rabzo for approval"
            else -> "Saved"
        }
    }) { api.updateVariant(variantId, patch) }

    /** Takes the whole product off sale, or puts it back, without touching the stock. */
    fun sell(on: Boolean, tell: suspend (String) -> Unit) = change(tell, { _, _ -> if (on) "On sale again" else "Not for sale now. Your stock is kept." }) {
        var last = api.product(id)
        last.variants.filter { it.isActive != on }.forEach { last = api.updateVariant(it.id, VariantPatch(isActive = on)) }
        last
    }

    fun addVariant(body: VariantBody, tell: suspend (String) -> Unit) = change(tell, { _, _ -> "Added" }) { api.addVariant(id, body) }

    fun addPhotos(uris: List<Uri>, tell: suspend (String) -> Unit) = change(tell, { _, _ -> if (uris.size == 1) "Photo added" else "Photos added" }) {
        var last = api.product(id)
        uris.forEach { last = photos.add(id, it) }
        last
    }

    fun removePhoto(imageId: String, tell: suspend (String) -> Unit) = change(tell, { _, _ -> "Photo removed" }) {
        api.removeImage(id, imageId)
        api.product(id)
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SellerProductScreen(onBack: () -> Unit, onEdit: () -> Unit, vm: SellerProductViewModel = hiltViewModel()) {
    val state by vm.state.collectAsStateWithLifecycle()
    val busy by vm.busy.collectAsStateWithLifecycle()
    val snackbar = remember { SnackbarHostState() }
    val tell: suspend (String) -> Unit = { snackbar.showSnackbar(it) }
    var adding by rememberSaveable { mutableStateOf(false) }
    LaunchedEffect(Unit) { vm.reload() } // back from the edit form
    `in`.partpoint.core.auth.push.RefreshOnOrderPush(intervalMs = 30_000) { if (!busy) vm.reload() }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text("Product") },
                navigationIcon = { IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Outlined.ArrowBack, contentDescription = "Back") } },
            )
        },
        snackbarHost = { SnackbarHost(snackbar) },
    ) { padding ->
        when (val s = state) {
            Load.Loading -> LoadingScreen()
            is Load.Failed -> ErrorState(s.message) { vm.reload() }
            is Load.Ready -> {
                val p = s.data
                // The admin approved exactly what is published, so its details are only changed by the admin.
                val published = p.status == "active"
                LazyColumn(contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp), modifier = Modifier.padding(padding).fillMaxSize().imePadding()) {
                    item {
                        val (label, color) = statusLook(p.status)
                        SectionCard {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                    Text(p.name, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                                    Text(listOfNotNull(p.brand?.name, p.category.name, p.partNumber).joinToString(" · "), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                    StatusPill(label, color)
                                }
                                if (!published) TextButton(onClick = onEdit) { Text("Edit") }
                            }
                            if (!p.description.isNullOrBlank()) Text(p.description, style = MaterialTheme.typography.bodyMedium)
                        }
                    }
                    when (p.status) {
                        "pending", "draft" -> item { NoticeBanner("Rabzo checks every new product. It goes on sale in your shop once it is approved.", title = "Waiting for approval", icon = Icons.Outlined.HourglassTop) }
                        "blocked" -> item { NoticeBanner((p.statusReason ?: "Please check the details.") + " Change it, and it goes back to Rabzo for approval.", title = "Not approved", tone = Tone.Error) }
                        "hidden" -> item { NoticeBanner((p.statusReason ?: "Rabzo has taken this product off sale.") + " Changing it sends it for approval again.", title = "Hidden", tone = Tone.Warning) }
                    }
                    if (published) item {
                        val selling = p.variants.any { it.isActive }
                        SectionCard(highlight = !selling) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Column(Modifier.weight(1f)) {
                                    Text(if (selling) "On sale in your shop" else "Not for sale", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                                    Text(if (selling) "Switch off to stop selling it. Your stock is kept." else "Retailers cannot order it. Switch on to sell it again.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                }
                                Switch(checked = selling, enabled = !busy, onCheckedChange = { vm.sell(it, tell) })
                            }
                        }
                    }
                    item { PhotoStrip(p, editable = !published, busy = busy, onAdd = { vm.addPhotos(it, tell) }, onRemove = { vm.removePhoto(it, tell) }) }
                    item {
                        Column {
                            Text("Stock and points", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                            if (published) Text("Fewer pieces and pausing apply at once. More pieces and new points go to Rabzo for approval. To change the name, photos or description, ask Rabzo.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                    items(p.variants, key = { it.id }) { v -> VariantCard(v, published, busy) { vm.saveVariant(v.id, it, tell) } }
                    if (!published && p.variants.size < 20) {
                        item {
                            if (adding) NewVariantCard(busy, onCancel = { adding = false }) { vm.addVariant(it, tell); adding = false }
                            else SecondaryButton(onClick = { adding = true }, modifier = Modifier.fillMaxWidth()) { Text("Add another type (colour, size, quality)") }
                        }
                    }
                }
            }
        }
    }
}

const val MAX_PHOTOS = 8

@Composable
private fun PhotoStrip(p: ProductDetail, editable: Boolean, busy: Boolean, onAdd: (List<Uri>) -> Unit, onRemove: (String) -> Unit) {
    val room = (MAX_PHOTOS - p.images.size).coerceAtLeast(0)
    val pick = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia(MAX_PHOTOS)) { if (it.isNotEmpty()) onAdd(it.take(room)) }
    if (p.images.isEmpty() && !editable) return
    val photos = p.images.sortedBy { it.sortOrder }
    var open by remember { mutableStateOf<Int?>(null) }
    open?.let { `in`.partpoint.core.ui.PhotoViewer(photos.map { i -> i.url }, it) { open = null } }
    SectionCard(title = "Photos", icon = Icons.Outlined.PhotoLibrary) {
        if (p.images.isEmpty()) Text("Products with clear photos sell better.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        else Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            photos.forEachIndexed { i, image ->
                Box {
                    RemoteImage(image.url, Modifier.size(104.dp).clickable(onClickLabel = "View larger") { open = i }, corner = 14.dp)
                    if (editable) FilledIconButton(onClick = { onRemove(image.id) }, enabled = !busy, modifier = Modifier.align(Alignment.TopEnd).padding(4.dp).size(30.dp)) {
                        Icon(Icons.Outlined.Close, contentDescription = "Remove photo", modifier = Modifier.size(18.dp))
                    }
                }
            }
        }
        if (editable && room > 0) {
            SecondaryButton(onClick = { pick.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) }, enabled = !busy) {
                Icon(Icons.Outlined.AddAPhoto, null, modifier = Modifier.size(18.dp))
                Text(if (busy) "  Working…" else "  Add photos")
            }
        }
    }
}

/** "+20 pieces, new points 900": what a request asks for. */
internal fun changeText(addStock: Int, newPricePaise: Long?, newMrpPaise: Long?) = listOfNotNull(
    addStock.takeIf { it > 0 }?.let { "+${pieces(it)}" },
    newPricePaise?.let { "new points ${points(it)}" },
    newMrpPaise?.let { "list points ${points(it)}" },
).joinToString(", ")

private fun PendingChange.text() = changeText(addStock, newPricePaise, newMrpPaise)

@Composable
private fun VariantCard(v: Variant, published: Boolean, busy: Boolean, onSave: (VariantPatch) -> Unit) {
    var stock by rememberSaveable(v.id, v.stockQty) { mutableStateOf(v.stockQty.toString()) }
    var rate by rememberSaveable(v.id, v.pricePaise) { mutableStateOf(paiseToText(v.pricePaise)) }
    var mrp by rememberSaveable(v.id, v.mrpPaise) { mutableStateOf(paiseToText(v.mrpPaise)) }
    val stockQty = stock.toIntOrNull()
    val ratePaise = textToPaise(rate)
    val mrpPaise = textToPaise(mrp)
    val problem = rateProblem(ratePaise, mrpPaise)
    val patch = VariantPatch(
        stockQty = stockQty?.takeIf { it != v.stockQty },
        pricePaise = ratePaise?.takeIf { it != v.pricePaise },
        mrpPaise = mrpPaise?.takeIf { it != v.mrpPaise },
    )
    val changed = patch != VariantPatch()
    val needsApproval = published && ((stockQty ?: 0) > v.stockQty || patch.pricePaise != null || patch.mrpPaise != null)

    SectionCard(highlight = changed) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(v.name, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold)
                Text(
                    listOfNotNull(if (v.stockQty <= 0) "Out of stock" else "${pieces(v.stockQty)} now", v.minOrderQty.takeIf { it > 1 }?.let { "min order $it" }).joinToString(" · "),
                    style = MaterialTheme.typography.bodySmall,
                    color = if (v.stockQty <= 0) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            Text(if (v.isActive) "Selling" else "Not selling", style = MaterialTheme.typography.labelMedium, modifier = Modifier.padding(end = 8.dp))
            Switch(checked = v.isActive, enabled = !busy, onCheckedChange = { onSave(VariantPatch(isActive = it)) })
        }
        v.pendingChange?.let { NoticeBanner("${it.text()}. Asked on ${dateTime(it.createdAt)}. Saving a new change replaces it.", title = "Waiting for approval", icon = Icons.Outlined.HourglassTop) }
        NumberField("Pieces in stock", stock, Modifier.fillMaxWidth(), decimal = false, hint = "50") { stock = it }
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            NumberField("Points", rate, Modifier.weight(1f), hint = "1650") { rate = it }
            NumberField("List points", mrp, Modifier.weight(1f), hint = "2000") { mrp = it }
        }
        problem?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error) }
        if (changed) PrimaryButton(if (needsApproval) "Send for approval" else "Save", enabled = stockQty != null && problem == null, loading = busy, onClick = { onSave(patch) })
    }
}

/** What is wrong with the two amounts, if anything. The server checks the same. */
internal fun rateProblem(ratePaise: Long?, mrpPaise: Long?): String? = when {
    ratePaise == null || ratePaise <= 0 -> "Enter the points, e.g. 1650"
    mrpPaise == null || mrpPaise <= 0 -> "Enter the list points"
    ratePaise > mrpPaise -> "The points cannot be higher than the list points"
    else -> null
}

@Composable
internal fun NumberField(label: String, value: String, modifier: Modifier = Modifier, decimal: Boolean = true, hint: String? = null, onChange: (String) -> Unit) {
    OutlinedTextField(
        value = value,
        onValueChange = { t -> onChange(t.filter { it.isDigit() || (decimal && it == '.') }.take(if (decimal) 11 else 7)) },
        label = { Text(label) },
        placeholder = hint?.let { { Text(it) } },
        singleLine = true,
        keyboardOptions = KeyboardOptions(keyboardType = if (decimal) KeyboardType.Decimal else KeyboardType.Number),
        modifier = modifier,
    )
}

@Composable
private fun NewVariantCard(busy: Boolean, onCancel: () -> Unit, onAdd: (VariantBody) -> Unit) {
    var draft by remember { mutableStateOf(VariantDraft()) }
    SectionCard(title = "Another type") {
        VariantFields(draft) { draft = it }
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
            TextButton(onClick = onCancel) { Text("Cancel") }
            PrimaryButton("Add", enabled = draft.body() != null, loading = busy, onClick = { draft.body()?.let(onAdd) }, modifier = Modifier.weight(1f))
        }
    }
}

// ------------------------------------------------------------------------------------- stock requests

data class Requests(val waiting: List<ChangeRequest>, val done: List<ChangeRequest>)

@HiltViewModel
class RequestsViewModel @Inject constructor(private val api: SellerApi) : LoadingViewModel<Requests>() {
    init {
        reload()
    }

    override suspend fun fetch() = Requests(api.changes("pending").items, api.changes("done").items)
}

/** Every stock and rate change sent for approval, with the admin's answer. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun RequestsScreen(onBack: () -> Unit, onProduct: (String) -> Unit, vm: RequestsViewModel = hiltViewModel()) {
    val state by vm.state.collectAsStateWithLifecycle()
    val refreshing by vm.refreshing.collectAsStateWithLifecycle()
    `in`.partpoint.core.auth.push.RefreshOnOrderPush(intervalMs = 30_000) { vm.reload() }
    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text("Stock requests") },
                navigationIcon = { IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Outlined.ArrowBack, contentDescription = "Back") } },
            )
        },
    ) { padding ->
        when (val s = state) {
            Load.Loading -> LoadingScreen()
            is Load.Failed -> ErrorState(s.message) { vm.reload() }
            is Load.Ready -> PullToRefreshBox(isRefreshing = refreshing, onRefresh = { vm.reload(pullToRefresh = true) }, modifier = Modifier.padding(padding)) {
                LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    if (s.data.waiting.isEmpty() && s.data.done.isEmpty()) {
                        item { Box(Modifier.padding(top = 32.dp)) { MessageState(Icons.Outlined.Inventory2, "No requests yet", "When you add pieces or change the points of a published product, Rabzo approves it first. It shows here.") } }
                    }
                    if (s.data.waiting.isNotEmpty()) item { Text("Waiting for approval", style = MaterialTheme.typography.titleSmall) }
                    items(s.data.waiting, key = { it.id }) { r -> RequestRow(r) { onProduct(r.product.id) } }
                    if (s.data.done.isNotEmpty()) item { Text("Answered", style = MaterialTheme.typography.titleSmall) }
                    items(s.data.done, key = { it.id }) { r -> RequestRow(r) { onProduct(r.product.id) } }
                }
            }
        }
    }
}

@Composable
private fun RequestRow(r: ChangeRequest, onClick: () -> Unit) {
    val (label, color) = when (r.status) {
        "pending" -> "Waiting" to AMBER
        "approved" -> "Approved" to GREEN
        "rejected" -> "Not approved" to RED
        else -> "Withdrawn" to GREY
    }
    Card(onClick = onClick, shape = RoundedCornerShape(18.dp), colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow)) {
        Column(Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(r.product.name, style = MaterialTheme.typography.titleSmall, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                StatusPill(label, color)
            }
            Text("${r.variant.name}: ${changeText(r.addStock, r.newPricePaise, r.newMrpPaise)}", style = MaterialTheme.typography.bodyMedium)
            r.reason?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error) }
            Text(dateTime(r.decidedAt ?: r.createdAt), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

// ------------------------------------------------------------------------------------- amounts

/** "1650.5" → 165050 paise; null when it is not a valid amount. */
internal fun textToPaise(text: String): Long? {
    val t = text.trim()
    if (!Regex("""^\d{1,8}(\.\d{0,2})?$""").matches(t)) return null
    val (whole, decimals) = t.split('.').let { it[0] to it.getOrElse(1) { "" } }
    return whole.toLong() * 100 + decimals.padEnd(2, '0').toLong()
}

internal fun paiseToText(paise: Long): String = if (paise % 100 == 0L) (paise / 100).toString() else "%d.%02d".format(paise / 100, paise % 100)
