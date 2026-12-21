package `in`.partpoint.app.shop

import `in`.partpoint.app.sell.FinanceView
import `in`.partpoint.core.network.apiJson
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Replies shaped like the real API's, so a model that does not match fails here and not on a phone. */
class ResponseShapesTest {
    @Test fun `order placed reply`() {
        val json = """{"checkoutId":"c1","subtotalPaise":91500,"discountPaise":9150,"deliveryFeePaise":0,"totalPaise":82350,
            "orders":[{"id":"o1","orderNumber":"PP-20261221-000012","totalPaise":82350}]}"""
        val placed = apiJson.decodeFromString(PlacedOrders.serializer(), json)
        assertEquals("PP-20261221-000012", placed.orders.single().orderNumber)
    }

    @Test fun `order that settles on delivery`() {
        val json = """{"id":"o1","orderNumber":"PP-1","status":"accepted","paymentMethod":"on_delivery","totalPaise":54500,"subtotalPaise":54500,"itemCount":1,
            "wholesaler":{"id":"w1","businessName":"Lamington Mobile Hub"},"retailer":{"id":"r1","shopName":"Patil Mobile Care"},
            "commissionPaise":2725,"collectPaise":54500,"collectedAt":null,"settledAt":null,"distanceKm":3.4,
            "address":{"contactName":"Anil","contactPhone":"+919000000202","line1":"Main Road","line2":null,"landmark":null,"city":"Pune","state":"Maharashtra","pincode":"411014"},
            "items":[{"id":"i1","productId":"p1","variantId":"v1","productName":"Battery","variantName":"5000 mAh","qty":5,"unitPricePaise":10900,"lineTotalPaise":54500}],
            "timeline":[{"status":"placed","note":null,"at":"2026-12-21T00:13:00Z"}],"createdAt":"2026-12-21T00:13:00Z"}"""
        val o = apiJson.decodeFromString(OrderDetail.serializer(), json)
        assertEquals("Main Road", o.address.line1)
        assertEquals(54500L, o.collectPaise)
        assertNull(o.settledAt)
    }

    @Test fun `cart is grouped by shop`() {
        val json = """{"lines":[{"shopId":"w1","shopName":"Lamington Mobile Hub","variantId":"v1","productId":"p1","productName":"20W USB-C fast charger","variantName":"White","thumbnailUrl":null,
            "qty":10,"unitPricePaise":39900,"mrpPaise":99900,"lineTotalPaise":399000,"minOrderQty":1,"stockQty":440,"issue":null}],
            "shops":[{"id":"w1","name":"Lamington Mobile Hub","itemCount":1,"subtotalPaise":399000,"belowMinOrder":false,"canCheckout":true,"onDelivery":true}],
            "itemCount":1,"subtotalPaise":399000,"discountPaise":0,"deliveryFeePaise":4000,"totalPaise":403000,"coupon":null,"couponError":null,
            "minOrderPaise":50000,"belowMinOrder":false,"canCheckout":true}"""
        val cart = apiJson.decodeFromString(Cart.serializer(), json)
        assertTrue(cart.shops.single().onDelivery)
        assertEquals(cart.shops.single().id, cart.lines.single().shopId)
    }

    @Test fun `own product carries the change waiting for approval`() {
        val json = """{"id":"p1","name":"Battery for Pulse Note 12","description":null,"partNumber":"NC-BAT-N12","hsnCode":"85076000","gstRateBps":1800,
            "status":"active","statusReason":null,"ratingAvg":0,"ratingCount":0,"category":{"id":"c1","name":"Batteries"},"brand":{"id":"b1","name":"NexCell"},
            "images":[],"variants":[{"id":"v1","name":"5000 mAh","sku":null,"mrpPaise":125000,"pricePaise":72000,"stockQty":180,"minOrderQty":1,
              "isActive":true,"slabs":[],"pendingChange":{"id":"ch1","addStock":40,"newPricePaise":null,"newMrpPaise":null,"createdAt":"2026-12-21T00:13:00Z"}}],
            "createdAt":"2026-12-21T00:13:00Z","updatedAt":"2026-12-21T00:13:00Z"}"""
        val p = apiJson.decodeFromString(ProductDetail.serializer(), json)
        assertEquals(40, p.variants.single().pendingChange?.addStock)
    }

    @Test fun `settlements list what has not reached the wholesaler`() {
        val json = """{"balance":{"deliveredOrders":2,"commissionOwedPaise":5000,"commissionReceivedPaise":1000,"commissionDuePaise":4000},"payouts":[],
            "receipts":[{"id":"x1","amountPaise":1000,"reference":null,"receivedAt":"2026-12-20T10:00:00Z"}],
            "toReceive":[{"orderId":"o1","orderNumber":"PP-1","retailer":"Patil Mobile Care","rider":null,"amountPaise":54500,"deliveredAt":"2026-12-20T10:00:00Z"}]}"""
        val f = apiJson.decodeFromString(FinanceView.serializer(), json)
        assertEquals(4000L, f.balance?.commissionDuePaise)
        assertNull(f.toReceive.single().rider)
    }
}
