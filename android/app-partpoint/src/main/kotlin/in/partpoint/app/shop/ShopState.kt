package `in`.partpoint.app.shop

import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import `in`.partpoint.core.network.apiCall
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import retrofit2.Retrofit
import javax.inject.Inject
import javax.inject.Singleton

@Module
@InstallIn(SingletonComponent::class)
object ShopModule {
    @Provides
    @Singleton
    fun shopApi(retrofit: Retrofit): ShopApi = retrofit.create(ShopApi::class.java)
}

/**
 * The cart, shared by every screen (badge, product page, cart, checkout). Changes are serialised
 * so fast taps on + never race; the server's reply is always the source of truth.
 */
@Singleton
class CartStore @Inject constructor(private val api: ShopApi) {
    private val mutex = Mutex()
    private val _cart = MutableStateFlow(Cart())
    val cart: StateFlow<Cart> = _cart.asStateFlow()

    suspend fun refresh() = mutex.withLock { _cart.value = apiCall { api.cart() } }

    suspend fun setQty(variantId: String, qty: Int) = mutex.withLock {
        _cart.value = apiCall { api.setQty(variantId, QtyBody(qty)) }
    }

    suspend fun remove(variantId: String) = mutex.withLock {
        _cart.value = apiCall { api.removeLine(variantId) }
    }

    fun qtyOf(variantId: String): Int = _cart.value.lines.firstOrNull { it.variantId == variantId }?.qty ?: 0
}
