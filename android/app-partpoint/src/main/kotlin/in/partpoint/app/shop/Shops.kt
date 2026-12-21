package `in`.partpoint.app.shop

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Handshake
import androidx.compose.material.icons.outlined.LocationOn
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material.icons.outlined.ShoppingCart
import androidx.compose.material.icons.outlined.Storefront
import androidx.compose.material3.Badge
import androidx.compose.material3.BadgedBox
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import `in`.partpoint.core.ui.BrandColors
import `in`.partpoint.core.ui.BrandGradient
import `in`.partpoint.core.ui.ErrorState
import `in`.partpoint.core.ui.Load
import `in`.partpoint.core.ui.LoadingScreen
import `in`.partpoint.core.ui.LoadingViewModel
import `in`.partpoint.core.ui.MessageState
import `in`.partpoint.core.ui.RemoteImage
import `in`.partpoint.core.ui.distance
import `in`.partpoint.core.ui.hueFor
import `in`.partpoint.core.ui.itemsLabel
import `in`.partpoint.core.ui.points
import kotlinx.coroutines.FlowPreview
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.debounce
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import javax.inject.Inject

/** The search field used on every list: a clear shape, an icon and a one-tap way to empty it. */
@Composable
fun SearchField(value: String, onChange: (String) -> Unit, hint: String, modifier: Modifier = Modifier) {
    OutlinedTextField(
        value = value,
        onValueChange = { onChange(it.take(80)) },
        placeholder = { Text(hint, maxLines = 1, overflow = TextOverflow.Ellipsis) },
        leadingIcon = { Icon(Icons.Outlined.Search, null) },
        trailingIcon = if (value.isEmpty()) null else ({ IconButton(onClick = { onChange("") }) { Icon(Icons.Outlined.Close, contentDescription = "Clear search") } }),
        singleLine = true,
        shape = RoundedCornerShape(16.dp),
        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
        colors = OutlinedTextFieldDefaults.colors(
            focusedContainerColor = MaterialTheme.colorScheme.surfaceContainerLow,
            unfocusedContainerColor = MaterialTheme.colorScheme.surfaceContainerLow,
            focusedBorderColor = BrandColors.Orange,
            unfocusedBorderColor = MaterialTheme.colorScheme.outlineVariant,
        ),
        modifier = modifier.fillMaxWidth(),
    )
}

/** What the server searches for: at least two letters, else everything. */
fun searchTerm(text: String): String? = text.trim().takeIf { it.length >= 2 }

/** The shop's initial on a colour of its own, for shops without photos. */
@Composable
private fun ShopAvatar(name: String, size: Int = 52) {
    val (tint, ink) = hueFor(name)
    Box(Modifier.size(size.dp).clip(RoundedCornerShape(16.dp)).background(tint), contentAlignment = Alignment.Center) {
        Text(name.trim().take(1).uppercase(), color = ink, fontWeight = FontWeight.Black, fontSize = (size * 0.42f).sp)
    }
}

/** One wholesaler's shop: who they are, how far, what they stock. Tapping it walks into the shop. */
@Composable
fun ShopCard(shop: Shop, modifier: Modifier = Modifier, onClick: () -> Unit) {
    Card(
        onClick = onClick,
        modifier = modifier.fillMaxWidth(),
        shape = RoundedCornerShape(20.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    ) {
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                ShopAvatar(shop.name)
                Column(Modifier.padding(start = 12.dp).weight(1f)) {
                    Text(shop.name, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Icon(Icons.Outlined.LocationOn, null, tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(14.dp))
                        Text(
                            listOfNotNull(shop.city, shop.distanceKm?.let { "${distance(it)} away" }).joinToString(" · "),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.padding(start = 3.dp),
                        )
                    }
                    Text(if (shop.productCount == 1) "1 product" else "${shop.productCount} products", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                Icon(Icons.AutoMirrored.Outlined.KeyboardArrowRight, contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            if (shop.photos.isNotEmpty()) {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    shop.photos.take(3).forEach { RemoteImage(it, Modifier.weight(1f).height(76.dp), corner = 12.dp) }
                    repeat(3 - shop.photos.take(3).size) { Spacer(Modifier.weight(1f)) }
                }
            }
            if (shop.paired) PairedBadge()
        }
    }
}

@Composable
private fun PairedBadge(onDark: Boolean = false) {
    Surface(shape = RoundedCornerShape(50), color = if (onDark) Color.White.copy(alpha = 0.14f) else BrandColors.OrangeSoft) {
        Row(Modifier.padding(horizontal = 10.dp, vertical = 5.dp), verticalAlignment = Alignment.CenterVertically) {
            Icon(Icons.Outlined.Handshake, null, tint = if (onDark) BrandColors.Orange else BrandColors.Ink, modifier = Modifier.size(16.dp))
            Text("Paired · settle on delivery", style = MaterialTheme.typography.labelMedium, color = if (onDark) Color.White else BrandColors.Ink, modifier = Modifier.padding(start = 6.dp))
        }
    }
}

// ------------------------------------------------------------------------------------- all shops

@HiltViewModel
class ShopsViewModel @Inject constructor(private val api: ShopApi) : LoadingViewModel<List<Shop>>() {
    private val query = MutableStateFlow("")

    init {
        reload()
        @OptIn(FlowPreview::class)
        viewModelScope.launch { query.debounce(300).map(::searchTerm).distinctUntilChanged().drop(1).collect { reload() } }
    }

    override suspend fun fetch() = api.shops(searchTerm(query.value)).items

    fun onQuery(q: String) {
        query.value = q
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ShopsScreen(onShop: (String) -> Unit, vm: ShopsViewModel = hiltViewModel()) {
    val state by vm.state.collectAsStateWithLifecycle()
    val refreshing by vm.refreshing.collectAsStateWithLifecycle()
    var text by rememberSaveable { mutableStateOf("") }
    `in`.partpoint.core.auth.push.RefreshOnOrderPush(intervalMs = 30_000) { vm.reload() }
    // The view model may be new (the app was closed) while the typed text was kept.
    LaunchedEffect(Unit) { vm.onQuery(text) }
    Scaffold(topBar = { TopAppBar(title = { Text("Wholesaler shops") }) }) { padding ->
        Column(Modifier.padding(padding)) {
            SearchField(text, { text = it; vm.onQuery(it) }, "Search shops, cities or parts", Modifier.padding(horizontal = 16.dp))
            when (val s = state) {
                Load.Loading -> LoadingScreen()
                is Load.Failed -> ErrorState(s.message) { vm.reload() }
                is Load.Ready -> PullToRefreshBox(isRefreshing = refreshing, onRefresh = { vm.reload(pullToRefresh = true) }) {
                    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                        if (s.data.isEmpty()) {
                            item {
                                Box(Modifier.fillMaxWidth().height(320.dp)) {
                                    if (searchTerm(text) == null) MessageState(Icons.Outlined.Storefront, "No shops are open yet", "Wholesaler shops appear here as soon as their products are published.")
                                    else MessageState(Icons.Outlined.Search, "No shop matches \"${text.trim()}\"", "Try a part name, a brand or a city.")
                                }
                            }
                        }
                        items(s.data, key = { it.id }) { shop -> ShopCard(shop) { onShop(shop.id) } }
                    }
                }
            }
        }
    }
}

// ------------------------------------------------------------------------------------- inside one shop

@HiltViewModel
class ShopViewModel @Inject constructor(private val api: ShopApi, val feed: ProductFeed, val cart: CartStore, handle: SavedStateHandle) : LoadingViewModel<Shop>() {
    private val id: String = checkNotNull(handle["id"])
    private val query = MutableStateFlow("")

    init {
        reload()
        feed.start(viewModelScope, ProductQuery(shopId = id))
        @OptIn(FlowPreview::class)
        viewModelScope.launch {
            query.debounce(300).map(::searchTerm).distinctUntilChanged().drop(1).collect { feed.start(viewModelScope, ProductQuery(q = it, shopId = id)) }
        }
    }

    override suspend fun fetch() = api.shop(id)

    fun onQuery(q: String) {
        query.value = q
    }

    fun refreshAll() {
        reload(pullToRefresh = true)
        feed.restart()
    }
}

/** Walking into a wholesaler's shop: their name on top, a search of just this shop, and their products. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ShopScreen(onBack: () -> Unit, onProduct: (String) -> Unit, onCart: () -> Unit, vm: ShopViewModel = hiltViewModel()) {
    val state by vm.state.collectAsStateWithLifecycle()
    val refreshing by vm.refreshing.collectAsStateWithLifecycle()
    val feed by vm.feed.state.collectAsStateWithLifecycle()
    val cart by vm.cart.cart.collectAsStateWithLifecycle()
    var text by rememberSaveable { mutableStateOf("") }
    LaunchedEffect(Unit) { vm.onQuery(text) }
    val grid = rememberLazyGridState()
    LoadMoreWhenNearEnd(grid) { vm.feed.loadMore() }
    `in`.partpoint.core.auth.push.RefreshOnOrderPush(intervalMs = 30_000) {
        vm.reload()
        vm.feed.refresh()
    }
    val shop = (state as? Load.Ready)?.data
    val inCart = cart.shops.firstOrNull { it.id == shop?.id }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(shop?.name ?: "Shop", maxLines = 1, overflow = TextOverflow.Ellipsis) },
                navigationIcon = { IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Outlined.ArrowBack, contentDescription = "Back") } },
                actions = {
                    IconButton(onClick = onCart) {
                        BadgedBox(badge = { if (cart.itemCount > 0) Badge { Text(cart.itemCount.toString()) } }) { Icon(Icons.Outlined.ShoppingCart, contentDescription = "Cart") }
                    }
                },
            )
        },
        bottomBar = { if (inCart != null) CartBar(inCart, onCart) },
    ) { padding ->
        when (val s = state) {
            Load.Loading -> LoadingScreen()
            is Load.Failed -> ErrorState(s.message) { vm.reload() }
            is Load.Ready -> PullToRefreshBox(isRefreshing = refreshing, onRefresh = vm::refreshAll, modifier = Modifier.padding(padding)) {
                LazyVerticalGrid(
                    columns = GridCells.Adaptive(minSize = 148.dp),
                    state = grid,
                    contentPadding = PaddingValues(16.dp),
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                    modifier = Modifier.fillMaxSize(),
                ) {
                    item(span = { GridItemSpan(maxLineSpan) }) { ShopHeader(s.data) }
                    item(key = "search", span = { GridItemSpan(maxLineSpan) }) { SearchField(text, { text = it; vm.onQuery(it) }, "Search in ${s.data.name}") }
                    productItems(
                        feed,
                        onProduct,
                        onRetry = vm.feed::loadMore,
                        emptyText = if (searchTerm(text) == null) "Nothing for sale here right now" else "Nothing in this shop matches \"${text.trim()}\"",
                        showShop = false,
                    )
                }
            }
        }
    }
}

@Composable
private fun ShopHeader(shop: Shop) {
    Box(Modifier.fillMaxWidth().clip(RoundedCornerShape(24.dp)).background(BrandGradient)) {
        Column(Modifier.padding(18.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                ShopAvatar(shop.name, 60)
                Column(Modifier.padding(start = 14.dp)) {
                    Text(shop.name, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold, color = Color.White)
                    Text(listOf(shop.city, shop.state).filter { it.isNotBlank() }.joinToString(", "), style = MaterialTheme.typography.bodyMedium, color = Color.White.copy(alpha = 0.75f))
                }
            }
            Row(horizontalArrangement = Arrangement.spacedBy(18.dp)) {
                HeaderFact(Icons.Outlined.Storefront, if (shop.productCount == 1) "1 product" else "${shop.productCount} products")
                shop.distanceKm?.let { HeaderFact(Icons.Outlined.LocationOn, "${distance(it)} away") }
            }
            if (shop.paired) PairedBadge(onDark = true)
            else Text("You settle directly with this shop.", style = MaterialTheme.typography.bodySmall, color = Color.White.copy(alpha = 0.75f))
        }
    }
}

@Composable
private fun HeaderFact(icon: ImageVector, text: String) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Icon(icon, null, tint = BrandColors.Orange, modifier = Modifier.size(18.dp))
        Text(text, style = MaterialTheme.typography.labelLarge, color = Color.White, modifier = Modifier.padding(start = 6.dp))
    }
}

/** What is in the cart from this shop, always one tap from the cart. */
@Composable
private fun CartBar(shop: CartShop, onCart: () -> Unit) {
    Surface(onClick = onCart, color = BrandColors.Orange, contentColor = BrandColors.Ink) {
        Row(Modifier.fillMaxWidth().navigationBarsPadding().padding(horizontal = 18.dp, vertical = 14.dp), verticalAlignment = Alignment.CenterVertically) {
            Icon(Icons.Outlined.ShoppingCart, null)
            Spacer(Modifier.width(10.dp))
            Text("${itemsLabel(shop.itemCount)} · ${points(shop.subtotalPaise)}", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
            Text("View cart", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold)
            Icon(Icons.AutoMirrored.Outlined.KeyboardArrowRight, null)
        }
    }
}
