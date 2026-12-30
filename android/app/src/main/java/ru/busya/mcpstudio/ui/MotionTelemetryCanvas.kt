package ru.busya.mcpstudio.ui

import androidx.compose.foundation.Canvas
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.Stroke
import ru.busya.mcpstudio.model.ActivityEvent
import ru.busya.mcpstudio.model.PermissionMode
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.min
import kotlin.math.sin
import kotlin.random.Random

private class SparkParticle(
    var x: Float,
    var y: Float,
    var vx: Float,
    var vy: Float,
    var radius: Float,
    var life: Float,
    var decay: Float,
    val color: Color,
)

private class PulseRing(
    var x: Float,
    var y: Float,
    var r: Float,
    val maxR: Float,
    var alpha: Float,
    val color: Color,
)

@Composable
fun MotionTelemetryCanvas(
    mode: PermissionMode,
    latestEvent: ActivityEvent?,
    modifier: Modifier = Modifier,
) {
    val samples = 56
    val addWave = remember { FloatArray(samples) }
    val delWave = remember { FloatArray(samples) }
    val particles = remember { mutableListOf<SparkParticle>() }
    val pulses = remember { mutableListOf<PulseRing>() }
    var time by remember { mutableFloatStateOf(0f) }
    var frameTick by remember { mutableIntStateOf(0) }
    var sampleAccum by remember { mutableFloatStateOf(0f) }

    val modeAccent = when (mode) {
        PermissionMode.DEFAULT -> Color(0xFF60A5FA)
        PermissionMode.AUTO -> Color(0xFF34D399)
        PermissionMode.TURBO -> Color(0xFFFBBF24)
    }

    // Trigger burst on new event
    LaunchedEffect(latestEvent?.id) {
        val ev = latestEvent ?: return@LaunchedEffect
        val isEdit = ev.tool == "write_file" || ev.tool == "edit_file"
        val addImp = min(1f, ev.linesAdded / 28f + if (isEdit) 0.28f else 0.16f)
        val delImp = min(1f, ev.linesRemoved / 28f)
        for (i in 0 until samples - 1) {
            addWave[i] = addWave[i + 1]
            delWave[i] = delWave[i + 1]
        }
        addWave[samples - 1] = addImp
        delWave[samples - 1] = delImp

        val cx = 0.35f + Random.nextFloat() * 0.3f
        val cy = 0.52f
        if (isEdit && ev.status == "ok") {
            val addCount = min(28, (ev.linesAdded.coerceAtLeast(4)))
            repeat(addCount) {
                particles.add(
                    SparkParticle(
                        x = cx + (Random.nextFloat() - 0.5f) * 0.16f,
                        y = cy,
                        vx = (Random.nextFloat() - 0.5f) * 0.35f,
                        vy = -(0.18f + Random.nextFloat() * 0.45f),
                        radius = 3f + Random.nextFloat() * 5f,
                        life = 1f,
                        decay = 0.55f + Random.nextFloat() * 0.5f,
                        color = Color(0xFF34D399),
                    )
                )
            }
            val delCount = min(22, ev.linesRemoved)
            repeat(delCount) {
                particles.add(
                    SparkParticle(
                        x = cx + (Random.nextFloat() - 0.5f) * 0.16f,
                        y = cy,
                        vx = (Random.nextFloat() - 0.5f) * 0.3f,
                        vy = 0.16f + Random.nextFloat() * 0.4f,
                        radius = 3f + Random.nextFloat() * 4.5f,
                        life = 1f,
                        decay = 0.55f + Random.nextFloat() * 0.45f,
                        color = Color(0xFFFB7185),
                    )
                )
            }
            pulses.add(PulseRing(cx, cy, 8f, 240f, 0.72f, Color(0xFF34D399)))
        } else {
            val col = when {
                ev.status != "ok" -> Color(0xFFFB7185)
                ev.tool == "run_command" -> Color(0xFFFBBF24)
                else -> Color(0xFF22D3EE)
            }
            pulses.add(PulseRing(cx, cy, 8f, 190f, 0.6f, col))
            repeat(8) { idx ->
                val a = (2.0 * PI * idx / 8.0).toFloat()
                particles.add(
                    SparkParticle(
                        x = cx,
                        y = cy,
                        vx = cos(a) * 0.25f,
                        vy = sin(a) * 0.25f,
                        radius = 3.5f,
                        life = 1f,
                        decay = 0.85f,
                        color = col,
                    )
                )
            }
        }
    }

    // 60fps animation loop
    LaunchedEffect(mode) {
        pulses.add(PulseRing(0.5f, 0.52f, 10f, 340f, 0.45f, modeAccent))
        var lastNanos = 0L
        while (true) {
            withFrameNanos { nanos ->
                val dt = if (lastNanos == 0L) 0.016f else ((nanos - lastNanos) / 1_000_000_000f).coerceAtMost(0.05f)
                lastNanos = nanos
                time += dt
                sampleAccum += dt
                if (sampleAccum >= 0.14f) {
                    sampleAccum = 0f
                    for (i in 0 until samples - 1) {
                        addWave[i] = addWave[i + 1]
                        delWave[i] = delWave[i + 1]
                    }
                    val speed = if (mode == PermissionMode.TURBO) 2.2f else 1.1f
                    addWave[samples - 1] = 0.045f + 0.025f * sin(time * 2.1f * speed)
                    delWave[samples - 1] = 0.01f
                }
                val pit = particles.iterator()
                while (pit.hasNext()) {
                    val p = pit.next()
                    p.life -= p.decay * dt
                    if (p.life <= 0f) {
                        pit.remove()
                    } else {
                        p.x += p.vx * dt
                        p.y += p.vy * dt
                        p.vx *= 0.96f
                        p.vy *= 0.96f
                    }
                }
                val rit = pulses.iterator()
                while (rit.hasNext()) {
                    val r = rit.next()
                    r.r += (r.maxR - r.r) * min(1f, dt * 4f) + dt * 36f
                    r.alpha -= dt * 0.9f
                    if (r.alpha <= 0.01f) rit.remove()
                }
                frameTick++
            }
        }
    }

    Canvas(modifier = modifier) {
        // Read frameTick so Compose redraws smoothly each frame
        val _t = frameTick
        val w = size.width
        val h = size.height
        val midY = h * 0.54f
        val amp = h * 0.34f

        // Background aura
        drawRect(
            brush = Brush.radialGradient(
                colors = listOf(modeAccent.copy(alpha = 0.2f), Color.Transparent),
                center = Offset(w * 0.5f, midY),
                radius = w * 0.55f,
            )
        )

        // Subtle grid
        var gy = 48f
        while (gy < h) {
            drawLine(Color(0x1494A3B8), Offset(0f, gy), Offset(w, gy), strokeWidth = 1f)
            gy += 48f
        }
        drawLine(Color(0x28E2E8F0), Offset(0f, midY), Offset(w, midY), strokeWidth = 1.5f)

        val stepX = w / (samples - 1)

        fun buildSpline(values: FloatArray, dir: Float, waveScale: Float, rippleAmp: Float): Pair<Path, Path> {
            val pts = Array(samples) { i ->
                val x = i * stepX
                val y = midY + dir * (values[i] * amp * waveScale + abs(sin(time * 2.3f + i * 0.28f)) * rippleAmp)
                Offset(x, y)
            }
            val stroke = Path()
            val fill = Path()
            stroke.moveTo(pts[0].x, pts[0].y)
            fill.moveTo(0f, midY)
            fill.lineTo(pts[0].x, pts[0].y)
            for (i in 0 until samples - 1) {
                val p0 = pts[if (i == 0) i else i - 1]
                val p1 = pts[i]
                val p2 = pts[i + 1]
                val p3 = pts[if (i + 2 < samples) i + 2 else i + 1]
                val cp1x = p1.x + (p2.x - p0.x) / 6f
                val cp1y = p1.y + (p2.y - p0.y) / 6f
                val cp2x = p2.x - (p3.x - p1.x) / 6f
                val cp2y = p2.y - (p3.y - p1.y) / 6f
                stroke.cubicTo(cp1x, cp1y, cp2x, cp2y, p2.x, p2.y)
                fill.cubicTo(cp1x, cp1y, cp2x, cp2y, p2.x, p2.y)
            }
            fill.lineTo(w, midY)
            fill.close()
            return stroke to fill
        }

        // Emerald upward (+lines) glowing spline
        val (addStroke, addFill) = buildSpline(addWave, -1f, 1f, 5f)
        drawPath(
            path = addFill,
            brush = Brush.verticalGradient(
                colors = listOf(Color(0x5534D399), Color(0x0634D399)),
                startY = midY - amp,
                endY = midY,
            )
        )
        drawPath(addStroke, Color(0x3F34D399), style = Stroke(width = 7.5f))
        drawPath(addStroke, Color(0xEE34D399), style = Stroke(width = 2.8f))

        // Rose downward (-lines) glowing spline
        val (delStroke, delFill) = buildSpline(delWave, 1f, 0.9f, 3f)
        drawPath(
            path = delFill,
            brush = Brush.verticalGradient(
                colors = listOf(Color(0x06FB7185), Color(0x55FB7185)),
                startY = midY,
                endY = midY + amp,
            )
        )
        drawPath(delStroke, Color(0x3FFB7185), style = Stroke(width = 7.5f))
        drawPath(delStroke, Color(0xEEFB7185), style = Stroke(width = 2.8f))

        // Expanding pulse rings
        for (r in pulses) {
            drawCircle(
                color = r.color.copy(alpha = r.alpha.coerceIn(0f, 1f)),
                radius = r.r,
                center = Offset(r.x * w, r.y * h),
                style = Stroke(width = 3f),
            )
        }

        // Physics spark particles
        for (p in particles) {
            drawCircle(
                color = p.color.copy(alpha = (p.life * 0.95f).coerceIn(0f, 1f)),
                radius = p.radius * p.life,
                center = Offset(p.x * w, p.y * h),
            )
        }
    }
}
