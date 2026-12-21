package `in`.partpoint.core.ui

import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.unit.IntSize
import org.junit.Assert.assertEquals
import org.junit.Test

class PhotoViewerTest {
    private val screen = IntSize(1000, 2000)

    @Test fun `a zoomed photo cannot be dragged off the screen`() {
        assertEquals(Offset(500f, -1000f), keepInside(Offset(9_000f, -9_000f), 2f, screen))
        assertEquals(Offset(100f, 200f), keepInside(Offset(100f, 200f), 2f, screen))
    }

    @Test fun `a photo at its normal size stays in the middle`() = assertEquals(0f, keepInside(Offset(80f, 80f), 1f, screen).getDistance(), 0f)
}
