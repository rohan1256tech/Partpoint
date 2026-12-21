package `in`.partpoint.app.shop

import `in`.partpoint.app.AtShopCard
import `in`.partpoint.app.GeoPoint
import `in`.partpoint.core.ui.Load
import `in`.partpoint.core.ui.LoadingViewModel
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyGridState
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material.icons.outlined.LocalShipping
import androidx.compose.material.icons.outlined.LocationOn
import androidx.compose.material.icons.outlined.KeyboardArrowDown
import androidx.compose.material.icons.outlined.DeliveryDining
import androidx.compose.material.icons.outlined.Smartphone
import androidx.compose.ui.unit.sp
import androidx.compose.material.icons.outlined.Storefront
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material.icons.outlined.SearchOff
import androidx.compose.material.icons.outlined.Star
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.layout
import androidx.compose.ui.graphics.luminance
import androidx.compose.foundation.layout.windowInsetsTopHeight
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import `in`.partpoint.core.network.ApiException
import `in`.partpoint.core.network.apiCall
import `in`.partpoint.core.ui.BrandColors
import androidx.compose.foundation.layout.fillMaxHeight
import `in`.partpoint.core.ui.BrandPhotos
import `in`.partpoint.core.ui.hueFor
import `in`.partpoint.core.ui.BrandGradient
import `in`.partpoint.core.ui.ErrorState
import `in`.partpoint.core.ui.LoadingScreen
import `in`.partpoint.core.ui.MessageState
import `in`.partpoint.core.ui.PriceLine
import `in`.partpoint.core.ui.RemoteImage
import `in`.partpoint.core.ui.SectionHeader
import `in`.partpoint.core.ui.Wordmark
import `in`.partpoint.core.ui.discountPercent
import `in`.partpoint.core.ui.partIcon
import kotlinx.coroutines.FlowPreview
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.debounce
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import javax.inject.Inject

const val SEARCH_HINT = "Search shops, parts, models"

/** Shops shown on the home screen; the rest are one tap away. */
private const val HOME_SHOPS = 5

// ------------------------------------------------------------------------------------- home

data class HomeData(
    val banners: List<Banner>,
    val shops: List<Shop>,
    val categories: List<Category>,
    val brands: List<Brand>,
    /** Where orders go, and what the shops' distances are measured from. */
    val address: Address? = null,
)

@HiltViewModel
class HomeViewModel @Inject constructor(private val api: ShopApi, val feed: ProductFeed) : LoadingViewModel<HomeData>() {
    init {
        reload()
        feed.start(viewModelScope, ProductQuery())
    }

    override suspend fun fetch(): HomeData = coroutineScope {
        val banners = async { runCatching { api.banners().items }.getOrDefault(emptyList()) }
        val categories = async { api.categories().items }
        val brands = async { runCatching { api.brands().items }.getOrDefault(emptyList()) }
        val shops = async { api.shops().items }
        val address = async { runCatching { api.addresses().items.let { a -> a.firstOrNull { it.isDefault } ?: a.firstOrNull() } }.getOrNull() }
        HomeData(banners.await(), shops.await(), categories.await(), brands.await(), address.await())
    }

    fun refreshAll() {
        reload(pullToRefresh = true)
        feed.restart()
    }

    private val _askLocation = MutableStateFlow(true)
    val askLocation: StateFlow<Boolean> = _askLocation.asStateFlow()

    /** "Not now": ask again the next time the app is opened. */
    fun skipLocation() {
        _askLocation.value = false
    }

    suspend fun saveLocation(address: Address, at: GeoPoint) {
        apiCall { api.updateAddress(address.id, address.toInput().copy(latitude = at.latitude, longitude = at.longitude)) }
        reload()
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun HomeScreen(
    onSearch: () -> Unit,
    onCategory: (Category) -> Unit,
    onBrand: (Brand) -> Unit,
    onProduct: (String) -> Unit,
    onShop: (String) -> Unit,
    onShops: () -> Unit,
    onCategories: () -> Unit,
    onOrders: () -> Unit,
    onAddresses: () -> Unit,
    vm: HomeViewModel = hiltViewModel(),
) {
    val state by vm.state.collectAsStateWithLifecycle()
    `in`.partpoint.core.auth.push.RefreshOnOrderPush(intervalMs = 30_000) {
        vm.reload()
        vm.feed.refresh()
    }
    val refreshing by vm.refreshing.collectAsStateWithLifecycle()
    val feed by vm.feed.state.collectAsStateWithLifecycle()
    val askLocation by vm.askLocation.collectAsStateWithLifecycle()
    val grid = rememberLazyGridState()
    LoadMoreWhenNearEnd(grid) { vm.feed.loadMore() }
    `in`.partpoint.core.ui.LightStatusBarIcons()

    Scaffold { padding ->
        when (val s = state) {
            Load.Loading -> Column(Modifier.fillMaxSize()) {
                HomeHeader(onSearch, null, onAddresses, Modifier)
                LoadingScreen()
            }
            is Load.Failed -> ErrorState(s.message) { vm.reload() }
            is Load.Ready -> Box(Modifier.padding(bottom = padding.calculateBottomPadding())) {
             PullToRefreshBox(isRefreshing = refreshing, onRefresh = vm::refreshAll) {
                LazyVerticalGrid(
                    columns = GridCells.Adaptive(minSize = 148.dp),
                    state = grid,
                    contentPadding = PaddingValues(start = 16.dp, end = 16.dp, bottom = 16.dp),
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                    modifier = Modifier.fillMaxSize(),
                ) {
                    item(span = { GridItemSpan(maxLineSpan) }) { HomeHeader(onSearch, s.data.address?.city, onAddresses, Modifier.bleed(16.dp)) }
                    if (s.data.banners.isEmpty()) {
                        item(span = { GridItemSpan(maxLineSpan) }) { PromoCard(onShops) }
                    }
                    item(span = { GridItemSpan(maxLineSpan) }) { QuickActions(onShops, onCategories, onOrders) }
                    val address = s.data.address
                    if (address != null && !address.hasLocation && askLocation) {
                        item(key = "at-shop", span = { GridItemSpan(maxLineSpan) }) {
                            AtShopCard("We save this place for \"${address.label}\", so riders find your door and you see how far each shop is.", onLocated = { vm.saveLocation(address, it) }, onSkip = vm::skipLocation)
                        }
                    }
                    if (s.data.banners.isNotEmpty()) {
                        item(span = { GridItemSpan(maxLineSpan) }) {
                            BannerCarousel(s.data.banners) { b ->
                                when (b.linkType) {
                                    "category" -> s.data.categories.flatMap { listOf(it) + it.children }.firstOrNull { it.id == b.linkValue }?.let(onCategory)
                                    "brand" -> s.data.brands.firstOrNull { it.id == b.linkValue }?.let(onBrand)
                                    "product" -> b.linkValue?.let(onProduct)
                                }
                            }
                        }
                    }
                    item(span = { GridItemSpan(maxLineSpan) }) { SectionHeader(if (address?.hasLocation == true) "Shops near you" else "Wholesaler shops", action = if (s.data.shops.size > HOME_SHOPS) "See all" to onShops else null) }
                    if (s.data.shops.isEmpty()) {
                        item(span = { GridItemSpan(maxLineSpan) }) {
                            Text("No shops are open yet. They appear here as soon as their products are published.", style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                    items(s.data.shops.take(HOME_SHOPS), key = { "shop-" + it.id }, span = { GridItemSpan(maxLineSpan) }) { shop -> ShopCard(shop) { onShop(shop.id) } }
                    if (s.data.categories.isNotEmpty()) {
                        // Shoppers think in part types (displays, batteries…), so show subcategories first.
                        val tiles = s.data.categories.flatMap { it.children.ifEmpty { listOf(it) } }
                        item(span = { GridItemSpan(maxLineSpan) }) { SectionHeader("Find by category", action = "See all" to onCategories) }
                        item(span = { GridItemSpan(maxLineSpan) }) {
                            LazyRow(Modifier.bleed(16.dp), contentPadding = PaddingValues(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                                items(tiles, key = { it.id }) { c -> CategoryTile(c) { onCategory(c) } }
                            }
                        }
                    }
                    if (s.data.brands.isNotEmpty()) {
                        item(span = { GridItemSpan(maxLineSpan) }) { SectionHeader("Popular brands") }
                        item(span = { GridItemSpan(maxLineSpan) }) {
                            LazyRow(Modifier.bleed(16.dp), contentPadding = PaddingValues(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                                items(s.data.brands, key = { it.id }) { b -> BrandChip(b) { onBrand(b) } }
                            }
                        }
                    }
                    item(span = { GridItemSpan(maxLineSpan) }) { SectionHeader("New in the shops") }
                    productItems(feed, onProduct, onRetry = vm.feed::loadMore)
                }
             }
             // Keeps scrolled content from running under the status bar.
             Box(Modifier.fillMaxWidth().windowInsetsTopHeight(WindowInsets.statusBars).background(BrandColors.Ink))
            }
        }
    }
}

/** Lets a grid item span the grid's side padding, edge to edge. */
private fun Modifier.bleed(side: androidx.compose.ui.unit.Dp) = layout { measurable, constraints ->
    val extra = side.roundToPx() * 2
    val placeable = measurable.measure(constraints.copy(minWidth = constraints.minWidth + extra, maxWidth = constraints.maxWidth + extra))
    layout(placeable.width - extra, placeable.height) { placeable.place(-extra / 2, 0) }
}

/** The brand panel: logo, where orders are delivered, and the search bar. */
@Composable
private fun HomeHeader(onSearch: () -> Unit, city: String?, onAddresses: () -> Unit, modifier: Modifier) {
    Box(
        modifier.fillMaxWidth().background(BrandGradient, RoundedCornerShape(bottomStart = 28.dp, bottomEnd = 28.dp)),
    ) {
        Column(Modifier.statusBarsPadding().padding(start = 16.dp, end = 16.dp, top = 12.dp, bottom = 20.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Wordmark(onDark = true, markSize = 34.dp, textSize = 22.sp, modifier = Modifier.weight(1f))
            }
            Surface(onClick = onAddresses, shape = RoundedCornerShape(14.dp), color = Color.White.copy(alpha = 0.08f), modifier = Modifier.fillMaxWidth()) {
                Row(Modifier.padding(horizontal = 12.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.size(32.dp).background(BrandColors.Orange, CircleShape), contentAlignment = Alignment.Center) {
                        Icon(Icons.Outlined.LocationOn, contentDescription = null, tint = BrandColors.Ink, modifier = Modifier.size(18.dp))
                    }
                    Column(Modifier.padding(start = 10.dp).weight(1f)) {
                        Text("Delivering to", style = MaterialTheme.typography.labelSmall, color = Color.White.copy(alpha = 0.6f))
                        Text(city ?: "Add your shop address", style = MaterialTheme.typography.titleSmall, color = Color.White, fontWeight = FontWeight.Bold)
                    }
                    Icon(Icons.Outlined.KeyboardArrowDown, contentDescription = "Change address", tint = Color.White.copy(alpha = 0.8f))
                }
            }
            SearchBarButton(onSearch)
        }
    }
}

/** The promise over a photo of real parts, when the admin has no banners running. */
@Composable
private fun PromoCard(onShops: () -> Unit) {
    Surface(onClick = onShops, shape = RoundedCornerShape(22.dp), color = Color.Transparent, modifier = Modifier.fillMaxWidth().padding(top = 4.dp)) {
        Box(Modifier.height(188.dp)) {
            androidx.compose.foundation.Image(
                androidx.compose.ui.res.painterResource(BrandPhotos.Parts),
                contentDescription = null,
                contentScale = androidx.compose.ui.layout.ContentScale.Crop,
                modifier = Modifier.matchParentSize(),
            )
            Box(
                Modifier.matchParentSize().background(
                    androidx.compose.ui.graphics.Brush.horizontalGradient(listOf(Color.Black.copy(alpha = 0.95f), Color.Black.copy(alpha = 0.82f), Color.Black.copy(alpha = 0.25f))),
                ),
            )
            Column(Modifier.padding(18.dp).fillMaxHeight(), verticalArrangement = Arrangement.Center) {
                Text("WHOLESALE RATES", style = MaterialTheme.typography.labelSmall, color = BrandColors.Orange, letterSpacing = 1.5.sp, fontWeight = FontWeight.Bold)
                Text("Mobile spare parts\nfor your repair shop", style = MaterialTheme.typography.titleLarge, color = Color.White, fontWeight = FontWeight.ExtraBold, modifier = Modifier.padding(top = 6.dp))
                Text("Straight from the wholesaler · GST invoice · fast delivery", style = MaterialTheme.typography.bodySmall, color = Color.White.copy(alpha = 0.8f), modifier = Modifier.padding(top = 6.dp))
                Surface(shape = RoundedCornerShape(10.dp), color = BrandColors.Orange, modifier = Modifier.padding(top = 12.dp)) {
                    Text("Visit the shops", color = BrandColors.Ink, style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.Bold, modifier = Modifier.padding(horizontal = 14.dp, vertical = 7.dp))
                }
            }
        }
    }
}

/** The three things a shop owner does most, one tap each. */
@Composable
private fun QuickActions(onShops: () -> Unit, onCategories: () -> Unit, onOrders: () -> Unit) {
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        QuickTile(Icons.Outlined.Storefront, "Shops", "All wholesalers", Modifier.weight(1f), onShops)
        QuickTile(Icons.Outlined.Smartphone, "Parts", "By category", Modifier.weight(1f), onCategories)
        QuickTile(Icons.Outlined.LocalShipping, "My orders", "Live tracking", Modifier.weight(1f), onOrders)
    }
}

@Composable
private fun QuickTile(icon: ImageVector, label: String, hint: String, modifier: Modifier, onClick: () -> Unit) {
    val (tint, ink) = hueFor(label)
    Surface(
        onClick = onClick,
        shape = RoundedCornerShape(18.dp),
        color = MaterialTheme.colorScheme.surfaceContainerLow,
        border = androidx.compose.foundation.BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        modifier = modifier,
    ) {
        Column(Modifier.padding(12.dp)) {
            Box(Modifier.size(40.dp).background(tint, RoundedCornerShape(12.dp)), contentAlignment = Alignment.Center) {
                Icon(icon, contentDescription = null, tint = ink, modifier = Modifier.size(22.dp))
            }
            Text(label, style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.Bold, modifier = Modifier.padding(top = 10.dp))
            Text(hint, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

@Composable
private fun SearchBarButton(onClick: () -> Unit) {
    Surface(
        onClick = onClick,
        shape = RoundedCornerShape(16.dp),
        color = MaterialTheme.colorScheme.surfaceContainerLowest,
        shadowElevation = 2.dp,
        modifier = Modifier.fillMaxWidth().height(52.dp),
    ) {
        Row(Modifier.padding(horizontal = 16.dp), verticalAlignment = Alignment.CenterVertically) {
            Icon(Icons.Outlined.Search, contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant)
            Spacer(Modifier.width(12.dp))
            Text(SEARCH_HINT, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

@Composable
private fun BannerCarousel(banners: List<Banner>, modifier: Modifier = Modifier, onOpen: (Banner) -> Unit) {
    val pager = rememberPagerState { banners.size }
    Column(modifier, horizontalAlignment = Alignment.CenterHorizontally) {
        HorizontalPager(state = pager, pageSpacing = 12.dp) { page ->
            val b = banners[page]
            RemoteImage(
                b.imageUrl,
                modifier = Modifier.fillMaxWidth().aspectRatio(2.2f).clickable(enabled = b.linkType != "none", role = Role.Button, onClickLabel = b.title) { onOpen(b) },
                corner = 20.dp,
            )
        }
        if (banners.size > 1) {
            Row(Modifier.padding(top = 8.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                repeat(banners.size) { i ->
                    val current = i == pager.currentPage
                    Surface(
                        shape = CircleShape,
                        color = if (current) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant,
                        modifier = Modifier.size(width = if (current) 18.dp else 6.dp, height = 6.dp),
                    ) {}
                }
            }
        }
    }
}

@Composable
private fun CategoryTile(c: Category, onClick: () -> Unit) {
    val (tint, ink) = hueFor(c.name)
    Column(
        Modifier.width(84.dp).clickable(role = Role.Button, onClick = onClick),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        if (c.imageUrl != null) {
            RemoteImage(c.imageUrl, Modifier.size(72.dp), corner = 22.dp, fallback = partIcon(c.name))
        } else {
            Box(Modifier.size(72.dp).background(tint, RoundedCornerShape(22.dp)), contentAlignment = Alignment.Center) {
                Icon(partIcon(c.name), contentDescription = null, tint = ink, modifier = Modifier.size(32.dp))
            }
        }
        Text(
            c.name,
            style = MaterialTheme.typography.labelMedium,
            maxLines = 2,
            textAlign = TextAlign.Center,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.padding(top = 6.dp),
        )
    }
}

@Composable
private fun BrandChip(b: Brand, onClick: () -> Unit) {
    Surface(onClick = onClick, shape = RoundedCornerShape(14.dp), color = MaterialTheme.colorScheme.surfaceContainerLow, border = androidx.compose.foundation.BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)) {
        Row(Modifier.padding(start = 6.dp, end = 14.dp, top = 6.dp, bottom = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            if (b.logoUrl != null) {
                RemoteImage(b.logoUrl, Modifier.size(28.dp), corner = 8.dp, contentScale = androidx.compose.ui.layout.ContentScale.Fit)
            } else {
                Box(Modifier.size(28.dp).background(hueFor(b.name).first, RoundedCornerShape(8.dp)), contentAlignment = Alignment.Center) {
                    Text(b.name.take(1), color = hueFor(b.name).second, fontWeight = FontWeight.Bold)
                }
            }
            Text(b.name, style = MaterialTheme.typography.labelLarge, modifier = Modifier.padding(start = 8.dp))
        }
    }
}

// ------------------------------------------------------------------------------------- product feed (paged)

data class ProductQuery(val q: String? = null, val categoryId: String? = null, val brandId: String? = null, val shopId: String? = null)

data class FeedState(
    val items: List<ProductSummary> = emptyList(),
    val loading: Boolean = false,
    val endReached: Boolean = false,
    val error: String? = null,
    val initialLoadDone: Boolean = false,
)

/** Cursor-paged product list. One instance per screen (not a singleton). */
class ProductFeed @Inject constructor(private val api: ShopApi) {
    private val _state = MutableStateFlow(FeedState())
    val state: StateFlow<FeedState> = _state.asStateFlow()
    private var scope: kotlinx.coroutines.CoroutineScope? = null
    private var query = ProductQuery()
    private var cursor: String? = null
    private var job: Job? = null
    private var refreshing: Job? = null
    private var pages = 0

    fun start(scope: kotlinx.coroutines.CoroutineScope, query: ProductQuery) {
        this.scope = scope
        this.query = query
        restart()
    }

    fun restart() {
        job?.cancel()
        refreshing?.cancel()
        cursor = null
        pages = 0
        _state.value = FeedState()
        loadMore()
    }

    fun loadMore() {
        val s = _state.value
        if (s.loading || s.endReached) return
        val scope = scope ?: return
        job = scope.launch {
            _state.update { it.copy(loading = true, error = null) }
            try {
                val page = apiCall { api.products(query.q, query.categoryId, query.brandId, query.shopId, cursor) }
                cursor = page.nextCursor
                pages++
                _state.update { it.copy(items = (it.items + page.items).distinctBy { p -> p.id }, loading = false, endReached = page.nextCursor == null, initialLoadDone = true) }
            } catch (e: ApiException) {
                _state.update { it.copy(loading = false, error = e.message, initialLoadDone = true) }
            }
        }
    }

    /** Newest stock, rates and products, without a spinner and without losing the reader's place. */
    fun refresh() {
        val scope = scope ?: return
        if (_state.value.loading || !_state.value.initialLoadDone) return
        refreshing?.cancel()
        refreshing = scope.launch {
            try {
                val page = apiCall { api.products(query.q, query.categoryId, query.brandId, query.shopId, null) }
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

/** Calls [loadMore] when the user scrolls within a few items of the end. */
@Composable
fun LoadMoreWhenNearEnd(grid: LazyGridState, loadMore: () -> Unit) {
    val nearEnd by remember {
        derivedStateOf {
            val last = grid.layoutInfo.visibleItemsInfo.lastOrNull()?.index ?: 0
            last >= grid.layoutInfo.totalItemsCount - 6
        }
    }
    LaunchedEffect(grid) { snapshotFlow { nearEnd }.distinctUntilChanged().filter { it }.collect { loadMore() } }
}

fun androidx.compose.foundation.lazy.grid.LazyGridScope.productItems(feed: FeedState, onProduct: (String) -> Unit, onRetry: () -> Unit, emptyText: String = "No products here yet", showShop: Boolean = true) {
    items(feed.items, key = { it.id }) { p -> ProductCard(p, showShop = showShop) { onProduct(p.id) } }
    when {
        feed.loading -> item(span = { GridItemSpan(maxLineSpan) }) {
            Box(Modifier.fillMaxWidth().padding(16.dp), contentAlignment = Alignment.Center) { CircularProgressIndicator() }
        }
        feed.error != null -> item(span = { GridItemSpan(maxLineSpan) }) {
            Column(Modifier.fillMaxWidth().padding(16.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                Text(feed.error, color = MaterialTheme.colorScheme.error)
                androidx.compose.material3.TextButton(onClick = onRetry) { Text("Try again") }
            }
        }
        feed.initialLoadDone && feed.items.isEmpty() -> item(span = { GridItemSpan(maxLineSpan) }) {
            Box(Modifier.height(280.dp)) { MessageState(Icons.Outlined.SearchOff, emptyText, "Try another search or category.") }
        }
    }
}

@Composable
fun ProductCard(p: ProductSummary, modifier: Modifier = Modifier, showShop: Boolean = true, onClick: () -> Unit) {
    val off = discountPercent(p.mrpPaise, p.minPricePaise)
    Card(
        onClick = onClick,
        modifier = modifier,
        shape = RoundedCornerShape(18.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow),
        elevation = CardDefaults.cardElevation(defaultElevation = 1.dp),
    ) {
        Box {
            RemoteImage(p.thumbnailUrl, Modifier.fillMaxWidth().aspectRatio(1f).padding(6.dp), corner = 14.dp, fallback = partIcon(p.name, p.categoryName))
            if (p.totalStock <= 0) {
                Surface(color = Color.Black.copy(alpha = 0.62f), shape = RoundedCornerShape(10.dp), modifier = Modifier.padding(12.dp)) {
                    Text("Out of stock", color = Color.White, style = MaterialTheme.typography.labelSmall, modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp))
                }
            } else if (off != null && off >= 5) {
                Surface(color = BrandColors.Green, shape = RoundedCornerShape(8.dp), modifier = Modifier.padding(12.dp)) {
                    Text("$off% OFF", color = Color.White, style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.Bold, modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp))
                }
            }
        }
        Column(Modifier.padding(start = 12.dp, end = 12.dp, bottom = 12.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(
                listOfNotNull(p.brandName, p.categoryName).joinToString(" · ").ifEmpty { " " },
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Text(p.name, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium, maxLines = 2, overflow = TextOverflow.Ellipsis, minLines = 2)
            if (p.minPricePaise != null) PriceLine(p.minPricePaise, p.mrpPaise, Modifier.padding(top = 4.dp), showOff = false)
            if (showShop && p.shop != null) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Icon(Icons.Outlined.Storefront, contentDescription = "Shop", tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(14.dp))
                    Text(p.shop.name, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(start = 4.dp))
                }
            }
            Row(verticalAlignment = Alignment.CenterVertically) {
                if (p.ratingCount > 0) {
                    Icon(Icons.Outlined.Star, contentDescription = null, tint = BrandColors.Amber, modifier = Modifier.size(14.dp))
                    Text(" %.1f (%d)".format(p.ratingAvg, p.ratingCount), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    Spacer(Modifier.weight(1f))
                }
                if (p.totalStock > 0) {
                    Text("In stock", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.secondary, fontWeight = FontWeight.SemiBold)
                }
            }
        }
    }
}

// ------------------------------------------------------------------------------------- product list (category, brand, search)

@HiltViewModel
class ProductListViewModel @Inject constructor(private val api: ShopApi, val feed: ProductFeed) : ViewModel() {
    private val queryText = MutableStateFlow("")
    private var searching = false
    private val _shops = MutableStateFlow<List<Shop>>(emptyList())
    /** Shops matching the search, shown above the parts. */
    val shops: StateFlow<List<Shop>> = _shops.asStateFlow()
    private var base = ProductQuery()

    fun open(query: ProductQuery) {
        base = query
        feed.start(viewModelScope, query)
    }

    @OptIn(FlowPreview::class)
    fun startSearch() {
        if (searching) return
        searching = true
        viewModelScope.launch {
            queryText.debounce(350).map(::searchTerm).distinctUntilChanged().collectLatest { q ->
                _shops.value = emptyList()
                if (q == null) return@collectLatest
                feed.start(viewModelScope, base.copy(q = q))
                _shops.value = try {
                    apiCall { api.shops(q) }.items
                } catch (_: ApiException) {
                    emptyList() // the parts below show the error
                }
            }
        }
    }

    fun onQuery(q: String) {
        queryText.value = q
    }
}

/** Products in a category or brand ([title] set), or the search screen ([title] null). */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ProductListScreen(title: String?, query: ProductQuery, onBack: () -> Unit, onProduct: (String) -> Unit, onShop: (String) -> Unit, vm: ProductListViewModel = hiltViewModel()) {
    val isSearch = title == null
    LaunchedEffect(query) { if (isSearch) vm.startSearch() else if (!vm.feed.state.value.initialLoadDone) vm.open(query) }
    val feed by vm.feed.state.collectAsStateWithLifecycle()
    val shops by vm.shops.collectAsStateWithLifecycle()
    var text by androidx.compose.runtime.saveable.rememberSaveable { androidx.compose.runtime.mutableStateOf("") }
    val focus = remember { FocusRequester() }
    LaunchedEffect(Unit) { if (isSearch) { vm.onQuery(text); if (text.isEmpty()) focus.requestFocus() } }
    val grid = rememberLazyGridState()
    LoadMoreWhenNearEnd(grid) { vm.feed.loadMore() }
    `in`.partpoint.core.auth.push.RefreshOnOrderPush(intervalMs = 30_000) { vm.feed.refresh() }

    Scaffold(
        topBar = {
            TopAppBar(
                navigationIcon = { IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Outlined.ArrowBack, contentDescription = "Back") } },
                title = {
                    if (isSearch) {
                        SearchField(
                            text,
                            {
                                text = it
                                vm.onQuery(it)
                            },
                            SEARCH_HINT,
                            Modifier.padding(end = 12.dp).focusRequester(focus),
                        )
                    } else {
                        Text(title ?: "")
                    }
                },
            )
        },
    ) { padding ->
        if (isSearch && text.trim().length < 2) {
            Box(Modifier.padding(padding)) {
                MessageState(Icons.Outlined.Search, "Find the right part", "Type a shop, part, phone model or brand, e.g. \"Note 12 battery\" or \"20W charger\".")
            }
        } else {
            LazyVerticalGrid(
                columns = GridCells.Adaptive(minSize = 148.dp),
                state = grid,
                contentPadding = PaddingValues(16.dp),
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
                modifier = Modifier.padding(padding).fillMaxSize(),
            ) {
                if (isSearch && shops.isNotEmpty()) {
                    item(span = { GridItemSpan(maxLineSpan) }) { SectionHeader("Shops") }
                    items(shops.take(HOME_SHOPS), key = { "shop-" + it.id }, span = { GridItemSpan(maxLineSpan) }) { shop -> ShopCard(shop) { onShop(shop.id) } }
                    item(span = { GridItemSpan(maxLineSpan) }) { SectionHeader("Parts") }
                }
                productItems(feed, onProduct, onRetry = vm.feed::loadMore, emptyText = if (isSearch) "No parts match \"${text.trim()}\"" else "No products here yet")
            }
        }
    }
}

// ------------------------------------------------------------------------------------- categories tab

@HiltViewModel
class CategoriesViewModel @Inject constructor(private val api: ShopApi) : LoadingViewModel<List<Category>>() {
    init {
        reload()
    }

    override suspend fun fetch() = api.categories().items
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun CategoriesScreen(onBack: () -> Unit, onCategory: (Category) -> Unit, vm: CategoriesViewModel = hiltViewModel()) {
    val state by vm.state.collectAsStateWithLifecycle()
    Scaffold(topBar = { TopAppBar(title = { Text("Categories") }, navigationIcon = { IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Outlined.ArrowBack, contentDescription = "Back") } }) }) { padding ->
        when (val s = state) {
            Load.Loading -> LoadingScreen()
            is Load.Failed -> ErrorState(s.message) { vm.reload() }
            is Load.Ready -> androidx.compose.foundation.lazy.LazyColumn(
                contentPadding = PaddingValues(16.dp),
                verticalArrangement = Arrangement.spacedBy(16.dp),
                modifier = Modifier.padding(padding),
            ) {
                items(s.data, key = { it.id }) { top ->
                    Card(shape = RoundedCornerShape(20.dp), colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow)) {
                        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
                            Row(
                                Modifier.fillMaxWidth().clickable(role = Role.Button) { onCategory(top) },
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(top.name, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
                                Text("See all", color = MaterialTheme.colorScheme.primary, style = MaterialTheme.typography.labelLarge)
                                Icon(Icons.AutoMirrored.Outlined.KeyboardArrowRight, null, tint = MaterialTheme.colorScheme.primary)
                            }
                            if (top.children.isNotEmpty()) {
                                FlowRow(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalArrangement = Arrangement.spacedBy(14.dp), maxItemsInEachRow = 4) {
                                    top.children.forEach { c -> CategoryTile(c) { onCategory(c) } }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
