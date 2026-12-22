import QtQuick
import qs.Commons as Commons

// Lightweight rolling sparkline graph with explicit visual gaps whenever
// collection pauses or a metric sample is null.
Item {
  id: graph

  property var samples: []
  property string valueKey: "gpuUsedPercent"
  property real minValue: 0
  property real maxValue: 100
  property bool autoScaleMax: false
  property real windowMs: 300000
  property real gapThresholdMs: 45000
  property color lineColor: Commons.Color.accent
  property color fillColor: Commons.Util.alpha(Commons.Color.accent, 0.2)
  property color gridColor: Commons.Util.alpha(Commons.Color.popups.text, 0.16)

  implicitHeight: Commons.Style.space(34)

  onSamplesChanged: canvas.requestPaint()
  onLineColorChanged: canvas.requestPaint()
  onFillColorChanged: canvas.requestPaint()
  onWidthChanged: canvas.requestPaint()
  onHeightChanged: canvas.requestPaint()

  Canvas {
    id: canvas
    anchors.fill: parent
    antialiasing: true

    onPaint: {
      const ctx = getContext("2d")
      const w = width
      const h = height
      ctx.clearRect(0, 0, w, h)
      if (w <= 4 || h <= 4) return

      const padTop = 3
      const padBottom = 3
      const plotH = Math.max(1, h - padTop - padBottom)

      // Subtle 50% guide line
      ctx.strokeStyle = graph.gridColor
      ctx.lineWidth = 1
      ctx.beginPath()
      const midY = Math.round(padTop + plotH / 2) + 0.5
      ctx.moveTo(0, midY)
      ctx.lineTo(w, midY)
      ctx.stroke()

      const list = graph.samples
      if (!list || typeof list.length !== "number" || list.length === 0) return

      let latestTs = 0
      let observedMax = 0
      for (let i = 0; i < list.length; i += 1) {
        const s = list[i]
        if (!s || typeof s.tsMs !== "number") continue
        if (s.tsMs > latestTs) latestTs = s.tsMs
        const v = s[graph.valueKey]
        if (typeof v === "number" && Number.isFinite(v) && v > observedMax) {
          observedMax = v
        }
      }
      if (latestTs <= 0) return

      const startTs = latestTs - Math.max(30000, graph.windowMs)
      const spanMs = Math.max(1, latestTs - startTs)
      const yMin = graph.minValue
      const yMax = graph.autoScaleMax
        ? Math.max(10, observedMax * 1.15)
        : Math.max(yMin + 1, graph.maxValue)
      const ySpan = Math.max(1, yMax - yMin)

      // Group contiguous non-gap, non-null points into segments
      const segments = []
      let current = []
      let prevTs = -1

      for (let i = 0; i < list.length; i += 1) {
        const s = list[i]
        if (!s || typeof s.tsMs !== "number" || s.tsMs < startTs) continue
        const raw = s[graph.valueKey]
        const valid = raw !== null && raw !== undefined && typeof raw === "number" && Number.isFinite(raw)

        if (!valid) {
          if (current.length > 0) {
            segments.push(current)
            current = []
          }
          prevTs = s.tsMs
          continue
        }

        if (prevTs > 0 && (s.tsMs - prevTs) > graph.gapThresholdMs && current.length > 0) {
          segments.push(current)
          current = []
        }

        const x = Math.max(1, Math.min(w - 1, ((s.tsMs - startTs) / spanMs) * (w - 2) + 1))
        const norm = Math.max(0, Math.min(1, (raw - yMin) / ySpan))
        const y = padTop + (1 - norm) * plotH
        current.push({ x: x, y: y })
        prevTs = s.tsMs
      }
      if (current.length > 0) segments.push(current)

      const baseY = padTop + plotH
      for (let sIdx = 0; sIdx < segments.length; sIdx += 1) {
        const seg = segments[sIdx]
        if (seg.length === 1) {
          ctx.fillStyle = graph.lineColor
          ctx.beginPath()
          ctx.arc(seg[0].x, seg[0].y, 2, 0, Math.PI * 2)
          ctx.fill()
          continue
        }

        // Translucent area under this contiguous segment (never bridging gaps)
        ctx.fillStyle = graph.fillColor
        ctx.beginPath()
        ctx.moveTo(seg[0].x, baseY)
        for (let p = 0; p < seg.length; p += 1) {
          ctx.lineTo(seg[p].x, seg[p].y)
        }
        ctx.lineTo(seg[seg.length - 1].x, baseY)
        ctx.closePath()
        ctx.fill()

        // Crisp stroke
        ctx.strokeStyle = graph.lineColor
        ctx.lineWidth = 1.6
        ctx.lineJoin = "round"
        ctx.lineCap = "round"
        ctx.beginPath()
        ctx.moveTo(seg[0].x, seg[0].y)
        for (let p = 1; p < seg.length; p += 1) {
          ctx.lineTo(seg[p].x, seg[p].y)
        }
        ctx.stroke()
      }
    }
  }
}
