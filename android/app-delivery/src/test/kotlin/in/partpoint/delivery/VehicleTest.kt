package `in`.partpoint.delivery

import `in`.partpoint.core.network.apiJson
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class VehicleTest {
    @Test fun `number plates are accepted however they are typed`() {
        listOf("MH12AB1234", "mh 12 ab 1234", "MH-12-AB-1234", "DL1CAB1234", "22BH1234AA").forEach { assertTrue(it, isVehicleNumber(it)) }
        assertEquals("MH12AB1234", cleanVehicleNumber("mh 12-ab 1234"))
    }

    @Test fun `anything else is refused`() =
        listOf("", "bike", "1234", "MH12AB12", "MH12AB12345").forEach { assertFalse(it, isVehicleNumber(it)) }

    @Test fun `open job carries both full addresses`() {
        val json = """{"id":"o1","orderNumber":"PP-1","itemCount":2,
            "pickup":{"businessName":"Lamington Mobile Hub","addressLine":"12 Lamington Road","city":"Mumbai","pincode":"400007","latitude":18.9,"longitude":72.8},
            "drop":{"line1":"Shop 4","line2":null,"landmark":"Near station","city":"Mumbai","pincode":"400014","latitude":null,"longitude":null},
            "distanceKm":4.2,"collectPaise":86000,"earningPaise":3000,"readySince":"2026-12-21T10:00:00Z"}"""
        val j = apiJson.decodeFromString(OpenJob.serializer(), json)
        assertEquals("12 Lamington Road, Mumbai 400007", j.pickup.full())
        assertEquals("Shop 4, Near station, Mumbai 400014", j.drop.full())
        assertEquals(86000L, j.collectPaise)
    }
}
