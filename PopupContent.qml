pragma ComponentBehavior: Bound

import QtQuick
import qs.Commons as Commons
import qs.Ui as Ui
import "Model.js" as Model

FocusScope {
  id: panel

  required property var strings
  required property var snapshot
  required property var activeEndpoint
  required property var primaryModel
  required property var gpuBreakdown
  required property var ramBreakdown
  required property var slotFill
  required property var pressure
  required property string severity
  required property bool refreshing
  required property bool busyAction
  property string activeTab: "overview"
  property int selectedModelIndex: 0
  property string actionNotice: ""
  property bool actionNoticeIsError: false
  property int pollIntervalSec: 10

  signal tabSelected(string tabId)
  signal endpointSelected(string endpointId)
  signal modelIndexSelected(int index)
  signal refreshRequested()
  signal openConfigRequested()
  signal loadModelRequested(string modelId)
  signal unloadModelRequested(string modelId)
  signal toggleFavoriteRequested(string modelId)
  signal serviceOpRequested(string op)
  signal openLogsRequested()
  signal openToolRequested(string toolName)
  signal closeRequested()

  readonly property color popupText: Commons.Color.popups.text
  // High-legibility secondary text derived from popupText so captions stay easy to read on all themes
  readonly property color popupSecondary: Commons.Util.alpha(panel.popupText, 0.78)
  readonly property color accentColor: Commons.Color.accent
  readonly property color warningColor: Commons.Color.warning
  readonly property color urgentColor: Commons.Color.urgent
  // Solid opaque mid-tone between popup background and text so the "Other" bar segment
  // and legend dot render with identical color (zero alpha-compositing mismatch against the track).
  readonly property color otherMemColor: Qt.rgba(
    Commons.Color.popups.background.r * 0.52 + panel.popupText.r * 0.48,
    Commons.Color.popups.background.g * 0.52 + panel.popupText.g * 0.48,
    Commons.Color.popups.background.b * 0.52 + panel.popupText.b * 0.48,
    1.0
  )

  readonly property color gpuAiColor: panel.pressure && panel.pressure.gpuUrgent
    ? panel.urgentColor
    : (panel.pressure && panel.pressure.gpuWarn ? panel.warningColor : panel.accentColor)
  readonly property color ramAiColor: panel.pressure && panel.pressure.ramUrgent
    ? panel.urgentColor
    : (panel.pressure && panel.pressure.ramWarn ? panel.warningColor : panel.accentColor)

  readonly property real gpuTotalGib: panel.gpuBreakdown && panel.gpuBreakdown.hasGpu && panel.gpuBreakdown.pool.totalBytes > 0
    ? panel.gpuBreakdown.pool.totalBytes / (1024 * 1024 * 1024)
    : 0
  readonly property real gpuWarnGib: panel.snapshot && panel.snapshot.config
    ? panel.snapshot.config.warnGpuAvailableGib
    : 8
  readonly property real gpuUrgentGib: panel.snapshot && panel.snapshot.config
    ? panel.snapshot.config.urgentGpuAvailableGib
    : 4
  readonly property real gpuWarnPct: panel.gpuTotalGib > 0 && panel.snapshot && panel.snapshot.config
    ? Math.max(0, Math.min(100, ((panel.gpuTotalGib - panel.gpuWarnGib) / panel.gpuTotalGib) * 100))
    : -1
  readonly property real gpuUrgentPct: panel.gpuTotalGib > 0 && panel.snapshot && panel.snapshot.config
    ? Math.max(0, Math.min(100, ((panel.gpuTotalGib - panel.gpuUrgentGib) / panel.gpuTotalGib) * 100))
    : -1
  readonly property real ramTotalGib: panel.snapshot && panel.snapshot.system && panel.snapshot.system.memTotalBytes > 0
    ? panel.snapshot.system.memTotalBytes / (1024 * 1024 * 1024)
    : 0
  readonly property real ramWarnGib: panel.snapshot && panel.snapshot.config
    ? panel.snapshot.config.warnRamAvailableGib
    : 12
  readonly property real ramUrgentGib: panel.snapshot && panel.snapshot.config
    ? panel.snapshot.config.urgentRamAvailableGib
    : 4
  readonly property real ramWarnPct: panel.ramTotalGib > 0 && panel.snapshot && panel.snapshot.config
    ? Math.max(0, Math.min(100, ((panel.ramTotalGib - panel.ramWarnGib) / panel.ramTotalGib) * 100))
    : -1
  readonly property real ramUrgentPct: panel.ramTotalGib > 0 && panel.snapshot && panel.snapshot.config
    ? Math.max(0, Math.min(100, ((panel.ramTotalGib - panel.ramUrgentGib) / panel.ramTotalGib) * 100))
    : -1

  readonly property bool isRemoteEndpoint: panel.activeEndpoint !== null && !panel.activeEndpoint.isLocal
  readonly property bool hasInstalledUnit: panel.activeEndpoint !== null
    && panel.activeEndpoint.isLocal
    && panel.activeEndpoint.systemdUnit !== ""
    && panel.activeEndpoint.systemdUnitInstalled === true
  readonly property var modelCounts: Model.summarizeEndpointModels(panel.activeEndpoint)
  readonly property var sortedModels: panel.activeEndpoint
    ? Model.sortModelsForDisplay(panel.activeEndpoint.models)
    : []
  readonly property var processList: panel.snapshot && panel.snapshot.processes
    ? panel.snapshot.processes
    : []
  readonly property var endpointList: panel.snapshot && panel.snapshot.endpoints
    ? panel.snapshot.endpoints
    : []
  readonly property var historyList: panel.snapshot && panel.snapshot.history
    ? panel.snapshot.history
    : []
  readonly property var remoteHistoryList: panel.activeEndpoint && panel.activeEndpoint.history
    ? panel.activeEndpoint.history
    : []
  readonly property var activeSlotsList: panel.activeEndpoint && panel.activeEndpoint.slots
    ? panel.activeEndpoint.slots
    : []
  readonly property string lifecycle: panel.activeEndpoint ? panel.activeEndpoint.lifecycle : "stopped"

  implicitHeight: mainCol.implicitHeight

  function lifecycleLabel(lc) {
    switch (lc) {
      case "generating": return panel.strings.t("state.generating")
      case "loading": return panel.strings.t("state.loading")
      case "ready": return panel.strings.t("state.ready")
      case "sleeping": return panel.strings.t("state.sleeping")
      case "idle": return panel.strings.t("state.idle")
      case "error": return panel.strings.t("state.error")
      default: return panel.strings.t("state.stopped")
    }
  }

  function lifecycleColor(lc) {
    if (lc === "generating" || lc === "loading") return panel.accentColor
    if (lc === "error") return panel.urgentColor
    if (lc === "sleeping") return panel.warningColor
    if (lc === "ready") return panel.popupText
    return panel.popupSecondary
  }

  function formatUpdatedTime(tsMs) {
    if (!tsMs || tsMs <= 0) return ""
    const dt = new Date(tsMs)
    return dt.toLocaleTimeString(Qt.locale(Commons.I18n.formatLocale), Locale.ShortFormat)
  }

  function formatThresholdGib(val) {
    const n = Number(val)
    if (!Number.isFinite(n)) return "--"
    const decimals = Math.abs(n - Math.round(n)) < 0.05 ? 0 : 1
    return Commons.I18n.formatNumber(n, decimals)
  }

  function cycleEndpoint(delta) {
    const count = panel.endpointList.length
    if (count <= 1) return
    let idx = 0
    if (panel.activeEndpoint) {
      for (let i = 0; i < count; i += 1) {
        const ep = panel.endpointList[i]
        if (ep && ep.id === panel.activeEndpoint.id) {
          idx = i
          break
        }
      }
    }
    const next = (idx + delta + count) % count
    const target = panel.endpointList[next]
    if (target) panel.endpointSelected(target.id)
  }

  function cycleTab(delta) {
    const order = panel.isRemoteEndpoint ? ["overview", "models"] : ["overview", "models", "processes"]
    const idx = Math.max(0, order.indexOf(panel.activeTab))
    const next = (idx + delta + order.length) % order.length
    panel.tabSelected(order[next])
  }

  function ensureSelectedModelVisible(idx) {
    if (panel.activeTab !== "models") return
    const item = modelRepeater.itemAt(idx)
    if (!item) return
    const topY = item.y
    const bottomY = item.y + item.height
    if (topY < bodyFlick.contentY) {
      bodyFlick.contentY = Math.max(0, topY)
    } else if (bottomY > bodyFlick.contentY + bodyFlick.height) {
      bodyFlick.contentY = Math.min(Math.max(0, bodyFlick.contentHeight - bodyFlick.height), bottomY - bodyFlick.height)
    }
  }

  function moveModelSelection(delta) {
    if (panel.activeTab !== "models") return
    const count = panel.sortedModels.length
    if (count === 0) return
    const next = Math.max(0, Math.min(count - 1, panel.selectedModelIndex + delta))
    panel.modelIndexSelected(next)
    Qt.callLater(function() { panel.ensureSelectedModelVisible(next) })
  }

  function activateSelectedModel() {
    if (panel.sortedModels.length === 0) return
    const idx = Math.max(0, Math.min(panel.sortedModels.length - 1, panel.selectedModelIndex))
    const m = panel.sortedModels[idx]
    if (!m) return
    if (m.status === "loaded" || m.status === "sleeping") {
      panel.unloadModelRequested(m.id)
    } else if (m.status !== "loading") {
      panel.loadModelRequested(m.id)
    }
  }

  function favoriteSelectedModel() {
    if (panel.sortedModels.length === 0) return
    const idx = Math.max(0, Math.min(panel.sortedModels.length - 1, panel.selectedModelIndex))
    const m = panel.sortedModels[idx]
    if (!m) return
    panel.toggleFavoriteRequested(m.id)
  }

  Keys.priority: Keys.BeforeItem
  Keys.onPressed: function(event) {
    const rk = Commons.Util.readingKey(event, false)
    const noMod = (event.modifiers & (Qt.ControlModifier | Qt.AltModifier | Qt.MetaModifier)) === 0
    const ch = event.text ? event.text.toLowerCase() : ""
    if (event.key === Qt.Key_Escape) {
      panel.closeRequested()
      event.accepted = true
    } else if (event.key === Qt.Key_Tab) {
      panel.cycleEndpoint((event.modifiers & Qt.ShiftModifier) ? -1 : 1)
      event.accepted = true
    } else if (event.key === Qt.Key_Backtab) {
      panel.cycleEndpoint(-1)
      event.accepted = true
    } else if (rk === Qt.Key_Left) {
      panel.cycleTab(-1)
      event.accepted = true
    } else if (rk === Qt.Key_Right) {
      panel.cycleTab(1)
      event.accepted = true
    } else if (event.key === Qt.Key_Down || (noMod && ch === "j")) {
      if (panel.activeTab === "models") {
        panel.moveModelSelection(1)
        event.accepted = true
      }
    } else if (event.key === Qt.Key_Up || (noMod && ch === "k")) {
      if (panel.activeTab === "models") {
        panel.moveModelSelection(-1)
        event.accepted = true
      }
    } else if (event.key === Qt.Key_Return || event.key === Qt.Key_Enter || event.key === Qt.Key_Space) {
      if (panel.activeTab === "models") {
        panel.activateSelectedModel()
        event.accepted = true
      }
    } else if (noMod && ch === "f") {
      if (panel.activeTab === "models") {
        panel.favoriteSelectedModel()
        event.accepted = true
      }
    } else if (noMod && ch === "u") {
      if (panel.activeEndpoint && panel.activeEndpoint.activeModelId !== "") {
        panel.unloadModelRequested(panel.activeEndpoint.activeModelId)
      }
      event.accepted = true
    } else if (noMod && ch === "r") {
      panel.refreshRequested()
      event.accepted = true
    } else if (noMod && ch === "l") {
      if (panel.hasInstalledUnit) {
        panel.openLogsRequested()
        event.accepted = true
      }
    }
  }

  Column {
    id: mainCol
    width: parent.width
    spacing: Commons.Style.space(9)

    // ── Header row ──
    Item {
      width: parent.width
      height: Commons.Style.space(26)

      Row {
        anchors.left: parent.left
        anchors.verticalCenter: parent.verticalCenter
        spacing: Commons.Style.space(8)

        AiMonitorIcon {
          iconSize: Commons.Style.space(18)
          iconColor: panel.severity === "urgent" || panel.severity === "error"
            ? panel.urgentColor
            : panel.accentColor
          anchors.verticalCenter: parent.verticalCenter
        }

        PlainText {
          text: panel.strings.t("title")
          font.pixelSize: Commons.Style.font.subtitle
          font.bold: true
          anchors.verticalCenter: parent.verticalCenter
        }

        Rectangle {
          anchors.verticalCenter: parent.verticalCenter
          radius: Math.max(Commons.Style.space(4), Commons.Style.cornerRadius)
          color: panel.lifecycle === "generating"
            ? Commons.Style.selectedAccentFill
            : Commons.Style.selectedFill
          implicitWidth: stateLabel.implicitWidth + Commons.Style.space(10)
          implicitHeight: stateLabel.implicitHeight + Commons.Style.space(4)

          PlainText {
            id: stateLabel
            anchors.centerIn: parent
            text: panel.lifecycleLabel(panel.lifecycle)
            font.pixelSize: Commons.Style.font.caption
            font.bold: panel.lifecycle === "generating" || panel.lifecycle === "error"
            color: panel.lifecycleColor(panel.lifecycle)
          }
        }
      }

      Row {
        anchors.right: parent.right
        anchors.verticalCenter: parent.verticalCenter
        spacing: Commons.Style.space(4)

        Rectangle {
          width: Commons.Style.space(24)
          height: Commons.Style.space(24)
          radius: Math.max(Commons.Style.space(4), Commons.Style.cornerRadius)
          color: refreshArea.containsMouse ? Commons.Style.hoverFill : Commons.Style.normalFill

          PlainText {
            anchors.centerIn: parent
            text: "\u{F0450}"
            font.pixelSize: Commons.Style.font.body
            color: panel.popupText
          }

          MouseArea {
            id: refreshArea
            anchors.fill: parent
            hoverEnabled: true
            cursorShape: Qt.PointingHandCursor
            onClicked: panel.refreshRequested()
          }
        }

        Rectangle {
          width: Commons.Style.space(24)
          height: Commons.Style.space(24)
          radius: Math.max(Commons.Style.space(4), Commons.Style.cornerRadius)
          color: cfgArea.containsMouse ? Commons.Style.hoverFill : Commons.Style.normalFill

          PlainText {
            anchors.centerIn: parent
            text: "\u{F0493}"
            font.pixelSize: Commons.Style.font.body
            color: panel.popupText
          }

          MouseArea {
            id: cfgArea
            anchors.fill: parent
            hoverEnabled: true
            cursorShape: Qt.PointingHandCursor
            onClicked: panel.openConfigRequested()
          }
        }
      }
    }

    // ── Multi-endpoint chips (shown only when >1 endpoint configured) ──
    Flow {
      visible: panel.endpointList.length > 1
      width: parent.width
      spacing: Commons.Style.space(5)

      Repeater {
        model: panel.endpointList
        delegate: Rectangle {
          id: epChip
          required property var modelData
          readonly property bool isSelected: panel.activeEndpoint && panel.activeEndpoint.id === epChip.modelData.id
          height: Commons.Style.space(22)
          width: epChipLabel.implicitWidth + Commons.Style.space(12)
          radius: Math.max(Commons.Style.space(4), Commons.Style.cornerRadius)
          color: epChip.isSelected
            ? Commons.Style.selectedAccentFill
            : (epChipMouse.containsMouse ? Commons.Style.hoverFill : Commons.Style.normalFill)
          border.width: epChip.isSelected ? 1 : 0
          border.color: panel.accentColor

          PlainText {
            id: epChipLabel
            anchors.centerIn: parent
            text: epChip.modelData.name
            font.pixelSize: Commons.Style.font.caption
            font.bold: epChip.isSelected
            color: !epChip.modelData.reachable
              ? panel.popupSecondary
              : (epChip.isSelected ? panel.accentColor : panel.popupText)
          }

          MouseArea {
            id: epChipMouse
            anchors.fill: parent
            hoverEnabled: true
            cursorShape: Qt.PointingHandCursor
            onClicked: {
              panel.endpointSelected(epChip.modelData.id)
              panel.forceActiveFocus()
            }
          }
        }
      }
    }

    // ── Tab switcher ──
    Row {
      width: parent.width
      spacing: Commons.Style.space(6)

      Repeater {
        model: {
          const tabs = [
            { id: "overview", label: panel.strings.t("tab.overview") },
            {
              id: "models",
              label: panel.strings.t("tab.models").arg(Commons.I18n.formatNumber(panel.sortedModels.length, 0))
            }
          ]
          if (!panel.isRemoteEndpoint) {
            tabs.push({
              id: "processes",
              label: panel.strings.t("tab.processes").arg(Commons.I18n.formatNumber(panel.processList.length, 0))
            })
          }
          return tabs
        }

        delegate: Rectangle {
          id: tabDelegate
          required property var modelData
          readonly property bool selected: panel.activeTab === tabDelegate.modelData.id
          height: Commons.Style.space(26)
          width: tabLabel.implicitWidth + Commons.Style.space(16)
          radius: Math.max(Commons.Style.space(4), Commons.Style.cornerRadius)
          color: tabDelegate.selected
            ? Commons.Style.selectedAccentFill
            : (tabMouse.containsMouse ? Commons.Style.hoverFill : Commons.Style.normalFill)
          border.width: tabDelegate.selected ? 1 : 0
          border.color: panel.accentColor

          PlainText {
            id: tabLabel
            anchors.centerIn: parent
            text: tabDelegate.modelData.label
            font.pixelSize: Commons.Style.font.bodySmall
            font.bold: tabDelegate.selected
            color: tabDelegate.selected ? panel.accentColor : panel.popupText
          }

          MouseArea {
            id: tabMouse
            anchors.fill: parent
            hoverEnabled: true
            cursorShape: Qt.PointingHandCursor
            onClicked: {
              panel.tabSelected(tabDelegate.modelData.id)
              panel.forceActiveFocus()
            }
          }
        }
      }
    }

    // ── Pressure alert banner (local endpoints only, when warn or urgent) ──
    Rectangle {
      visible: !panel.isRemoteEndpoint && panel.pressure && panel.pressure.level !== "ok"
      width: parent.width
      radius: Math.max(Commons.Style.space(5), Commons.Style.cornerRadius)
      color: Commons.Util.alpha(
        panel.pressure && panel.pressure.level === "urgent" ? panel.urgentColor : panel.warningColor,
        0.16
      )
      border.width: 1
      border.color: panel.pressure && panel.pressure.level === "urgent"
        ? panel.urgentColor
        : panel.warningColor
      implicitHeight: pressureText.implicitHeight + Commons.Style.space(10)

      PlainText {
        id: pressureText
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.verticalCenter: parent.verticalCenter
        anchors.margins: Commons.Style.space(8)
        wrapMode: Text.Wrap
        elide: Text.ElideNone
        font.pixelSize: Commons.Style.font.caption
        font.bold: true
        color: panel.pressure && panel.pressure.level === "urgent"
          ? panel.urgentColor
          : panel.warningColor
        text: panel.pressure
          ? panel.strings.t(panel.pressure.level === "urgent" ? "pressure.urgent" : "pressure.warn")
              .arg(panel.pressure.reason)
          : ""
      }
    }

    // ── Scrollable body ──
    Flickable {
      id: bodyFlick
      width: parent.width
      height: Math.min(bodyStack.implicitHeight, Commons.Style.space(720))
      contentWidth: width
      contentHeight: bodyStack.implicitHeight
      clip: true
      boundsBehavior: Flickable.StopAtBounds

      Item {
        id: bodyStack
        width: bodyFlick.width
        implicitHeight: panel.activeTab === "overview"
          ? overviewCol.implicitHeight
          : (panel.activeTab === "models" ? modelsCol.implicitHeight : procsCol.implicitHeight)

        // ==================== OVERVIEW TAB ====================
        Column {
          id: overviewCol
          visible: panel.activeTab === "overview"
          width: parent.width
          spacing: Commons.Style.space(9)

          // 1. Inference Engine card
          Rectangle {
            width: parent.width
            radius: Math.max(Commons.Style.space(6), Commons.Style.cornerRadius)
            color: Commons.Style.normalFill
            border.width: 1
            border.color: Commons.Style.normalBorderColor
            implicitHeight: engineCol.implicitHeight + Commons.Style.space(16)

            Column {
              id: engineCol
              anchors.left: parent.left
              anchors.right: parent.right
              anchors.top: parent.top
              anchors.margins: Commons.Style.space(8)
              spacing: Commons.Style.space(6)

              Item {
                width: parent.width
                height: Commons.Style.space(20)

                PlainText {
                  anchors.left: parent.left
                  anchors.verticalCenter: parent.verticalCenter
                  text: panel.activeEndpoint ? panel.activeEndpoint.name : panel.strings.t("engine.title")
                  font.pixelSize: Commons.Style.font.body
                  font.bold: true
                }

                Rectangle {
                  visible: panel.activeEndpoint !== null
                  anchors.right: parent.right
                  anchors.verticalCenter: parent.verticalCenter
                  radius: Math.max(Commons.Style.space(4), Commons.Style.cornerRadius)
                  color: Commons.Style.selectedFill
                  implicitWidth: modeChipText.implicitWidth + Commons.Style.space(8)
                  implicitHeight: modeChipText.implicitHeight + Commons.Style.space(3)

                  PlainText {
                    id: modeChipText
                    anchors.centerIn: parent
                    font.pixelSize: Commons.Style.font.caption
                    color: panel.popupSecondary
                    text: panel.activeEndpoint && panel.activeEndpoint.mode === "standalone"
                      ? panel.strings.t("engine.modeStandalone")
                      : panel.strings.t("engine.modeRouter")
                  }
                }
              }

              // Active model title
              PlainText {
                width: parent.width
                font.pixelSize: Commons.Style.font.body
                font.bold: panel.primaryModel !== null
                color: panel.primaryModel
                  ? panel.popupText
                  : (panel.activeEndpoint && !panel.activeEndpoint.reachable ? panel.urgentColor : panel.popupSecondary)
                text: {
                  if (!panel.activeEndpoint) return panel.strings.t("engine.noEndpoint")
                  if (!panel.activeEndpoint.reachable) return panel.strings.t("engine.unreachable")
                  if (panel.primaryModel) return panel.primaryModel.displayName
                  return panel.strings.t("engine.noModel")
                }
              }

              // Preset ctx + modalities pills
              Flow {
                visible: panel.primaryModel !== null
                width: parent.width
                spacing: Commons.Style.space(4)

                Rectangle {
                  visible: panel.primaryModel && panel.primaryModel.ctxSize > 0
                  radius: Commons.Style.space(4)
                  color: Commons.Style.selectedFill
                  implicitWidth: ctxPillText.implicitWidth + Commons.Style.space(8)
                  implicitHeight: ctxPillText.implicitHeight + Commons.Style.space(3)

                  PlainText {
                    id: ctxPillText
                    anchors.centerIn: parent
                    font.pixelSize: Commons.Style.font.caption
                    color: panel.popupText
                    text: panel.primaryModel
                      ? panel.strings.t("engine.ctxLabel").arg(Model.formatContext(panel.primaryModel.ctxSize))
                      : ""
                  }
                }

                Repeater {
                  model: panel.primaryModel ? panel.primaryModel.inputModalities : []
                  delegate: Rectangle {
                    id: modBadge
                    required property string modelData
                    radius: Commons.Style.space(4)
                    color: Commons.Style.selectedFill
                    implicitWidth: modText.implicitWidth + Commons.Style.space(8)
                    implicitHeight: modText.implicitHeight + Commons.Style.space(3)

                    PlainText {
                      id: modText
                      anchors.centerIn: parent
                      font.pixelSize: Commons.Style.font.caption
                      color: panel.popupSecondary
                      text: modBadge.modelData
                    }
                  }
                }
              }

              // Live throughput row (Generation + Prompt tok/s)
              Row {
                visible: panel.primaryModel !== null && panel.activeEndpoint && panel.activeEndpoint.reachable
                width: parent.width
                spacing: Commons.Style.space(8)

                Column {
                  width: (parent.width - Commons.Style.space(8)) / 2
                  spacing: Commons.Style.space(2)

                  PlainText {
                    text: panel.strings.t("engine.genSpeed")
                    font.pixelSize: Commons.Style.font.caption
                    color: panel.popupSecondary
                  }
                  PlainText {
                    text: panel.activeEndpoint
                      ? Model.formatTokPerSec(panel.activeEndpoint.metrics.genTokPerSec)
                      : "--"
                    font.pixelSize: Commons.Style.font.heading
                    font.bold: true
                    color: panel.lifecycle === "generating" ? panel.accentColor : panel.popupText
                  }
                }

                Column {
                  width: (parent.width - Commons.Style.space(8)) / 2
                  spacing: Commons.Style.space(2)

                  PlainText {
                    text: panel.strings.t("engine.promptSpeed")
                    font.pixelSize: Commons.Style.font.caption
                    color: panel.popupSecondary
                  }
                  PlainText {
                    text: panel.activeEndpoint
                      ? Model.formatTokPerSec(panel.activeEndpoint.metrics.promptTokPerSec)
                      : "--"
                    font.pixelSize: Commons.Style.font.heading
                    font.bold: true
                    color: panel.popupText
                  }
                }
              }

              // Rolling min/avg/max sub-line
              PlainText {
                visible: panel.activeEndpoint
                  && panel.activeEndpoint.metrics.minGenTokPerSec !== null
                  && panel.activeEndpoint.metrics.avgGenTokPerSec !== null
                  && panel.activeEndpoint.metrics.maxGenTokPerSec !== null
                width: parent.width
                font.pixelSize: Commons.Style.font.caption
                color: panel.popupSecondary
                text: panel.activeEndpoint
                  ? panel.strings.t("engine.speedRange")
                      .arg(Model.formatTokPerSec(panel.activeEndpoint.metrics.minGenTokPerSec))
                      .arg(Model.formatTokPerSec(panel.activeEndpoint.metrics.avgGenTokPerSec))
                      .arg(Model.formatTokPerSec(panel.activeEndpoint.metrics.maxGenTokPerSec))
                  : ""
              }

              // Context slot fill bar
              Column {
                visible: panel.slotFill && panel.slotFill.nCtx > 0
                width: parent.width
                spacing: Commons.Style.space(4)

                Item {
                  width: parent.width
                  height: Commons.Style.space(16)
                  PlainText {
                    anchors.left: parent.left
                    text: panel.strings.t("engine.context")
                    font.pixelSize: Commons.Style.font.caption
                    color: panel.popupSecondary
                  }
                  PlainText {
                    anchors.right: parent.right
                    font.pixelSize: Commons.Style.font.caption
                    font.bold: true
                    text: panel.slotFill
                      ? panel.strings.t("engine.contextPair")
                          .arg(Model.formatContext(panel.slotFill.usedTokens))
                          .arg(Model.formatContext(panel.slotFill.nCtx))
                          .arg(Commons.I18n.formatNumber(Math.round(panel.slotFill.fillPercent), 0))
                      : ""
                  }
                }

                Rectangle {
                  width: parent.width
                  height: Commons.Style.space(8)
                  radius: Commons.Style.space(4)
                  color: Commons.Style.selectedFill
                  clip: true

                  Rectangle {
                    width: panel.slotFill
                      ? Math.max(0, Math.min(parent.width, parent.width * (panel.slotFill.fillPercent / 100)))
                      : 0
                    height: parent.height
                    radius: parent.radius
                    color: panel.slotFill && panel.slotFill.fillPercent >= 90
                      ? panel.warningColor
                      : panel.accentColor

                    Behavior on width {
                      NumberAnimation {
                        duration: Commons.Style.duration(180)
                        easing.type: Easing.Bezier
                        easing.bezierCurve: Commons.Style.easeOut
                      }
                    }
                  }
                }
              }

              // Quick engine action row (Unload when loaded; Start Service when local installed service stopped)
              Row {
                visible: panel.activeEndpoint !== null
                  && ((panel.activeEndpoint.reachable && panel.primaryModel !== null)
                    || (!panel.activeEndpoint.reachable && panel.hasInstalledUnit))
                width: parent.width
                spacing: Commons.Style.space(6)

                Rectangle {
                  visible: panel.activeEndpoint && panel.activeEndpoint.reachable && panel.primaryModel !== null
                  height: Commons.Style.space(26)
                  width: unloadBtnLabel.implicitWidth + Commons.Style.space(16)
                  radius: Math.max(Commons.Style.space(4), Commons.Style.cornerRadius)
                  color: unloadMouse.containsMouse ? Commons.Style.hoverFill : Commons.Style.selectedFill
                  border.width: 1
                  border.color: Commons.Style.normalBorderColor
                  opacity: panel.busyAction ? 0.5 : 1

                  PlainText {
                    id: unloadBtnLabel
                    anchors.centerIn: parent
                    text: panel.strings.t("action.unload")
                    font.pixelSize: Commons.Style.font.caption
                    font.bold: true
                  }

                  MouseArea {
                    id: unloadMouse
                    anchors.fill: parent
                    hoverEnabled: true
                    enabled: !panel.busyAction
                    cursorShape: Qt.PointingHandCursor
                    onClicked: {
                      if (panel.primaryModel) panel.unloadModelRequested(panel.primaryModel.id)
                    }
                  }
                }

                Rectangle {
                  visible: panel.activeEndpoint
                    && !panel.activeEndpoint.reachable
                    && panel.hasInstalledUnit
                  height: Commons.Style.space(26)
                  width: startSvcLabel.implicitWidth + Commons.Style.space(16)
                  radius: Math.max(Commons.Style.space(4), Commons.Style.cornerRadius)
                  color: startSvcMouse.containsMouse ? Commons.Style.selectedAccentFill : Commons.Style.selectedFill
                  border.width: 1
                  border.color: panel.accentColor
                  opacity: panel.busyAction ? 0.5 : 1

                  PlainText {
                    id: startSvcLabel
                    anchors.centerIn: parent
                    text: panel.strings.t("action.startService")
                    font.pixelSize: Commons.Style.font.caption
                    font.bold: true
                    color: panel.accentColor
                  }

                  MouseArea {
                    id: startSvcMouse
                    anchors.fill: parent
                    hoverEnabled: true
                    enabled: !panel.busyAction
                    cursorShape: Qt.PointingHandCursor
                    onClicked: panel.serviceOpRequested("start")
                  }
                }
              }
            }
          }

          // Remote Connection & Server card (remote endpoints only)
          Rectangle {
            visible: panel.isRemoteEndpoint && panel.activeEndpoint !== null
            width: parent.width
            radius: Math.max(Commons.Style.space(6), Commons.Style.cornerRadius)
            color: Commons.Style.normalFill
            border.width: 1
            border.color: Commons.Style.normalBorderColor
            implicitHeight: remoteConnCol.implicitHeight + Commons.Style.space(16)

            Column {
              id: remoteConnCol
              anchors.left: parent.left
              anchors.right: parent.right
              anchors.top: parent.top
              anchors.margins: Commons.Style.space(8)
              spacing: Commons.Style.space(6)

              Item {
                width: parent.width
                height: Commons.Style.space(20)

                PlainText {
                  anchors.left: parent.left
                  anchors.verticalCenter: parent.verticalCenter
                  text: panel.strings.t("remote.title")
                  font.pixelSize: Commons.Style.font.body
                  font.bold: true
                }

                Row {
                  anchors.right: parent.right
                  anchors.verticalCenter: parent.verticalCenter
                  spacing: Commons.Style.space(6)

                  Rectangle {
                    visible: panel.activeEndpoint !== null && panel.activeEndpoint.baseUrl !== ""
                    radius: Commons.Style.space(4)
                    color: panel.activeEndpoint && Model.isHttpsEndpoint(panel.activeEndpoint.baseUrl)
                      ? Commons.Style.selectedFill
                      : Commons.Util.alpha(panel.warningColor, 0.18)
                    implicitWidth: transportLabel.implicitWidth + Commons.Style.space(8)
                    implicitHeight: transportLabel.implicitHeight + Commons.Style.space(3)

                    PlainText {
                      id: transportLabel
                      anchors.centerIn: parent
                      font.pixelSize: Commons.Style.font.caption
                      font.bold: true
                      color: panel.activeEndpoint && Model.isHttpsEndpoint(panel.activeEndpoint.baseUrl)
                        ? panel.popupSecondary
                        : panel.warningColor
                      text: panel.activeEndpoint && Model.isHttpsEndpoint(panel.activeEndpoint.baseUrl)
                        ? panel.strings.t("remote.https")
                        : panel.strings.t("remote.http")
                    }
                  }

                  Rectangle {
                    visible: panel.activeEndpoint !== null && panel.activeEndpoint.latencyMs !== null
                    radius: Commons.Style.space(4)
                    color: Commons.Style.selectedFill
                    implicitWidth: latencyLabel.implicitWidth + Commons.Style.space(8)
                    implicitHeight: latencyLabel.implicitHeight + Commons.Style.space(3)

                    PlainText {
                      id: latencyLabel
                      anchors.centerIn: parent
                      font.pixelSize: Commons.Style.font.caption
                      font.bold: true
                      color: panel.activeEndpoint && panel.activeEndpoint.latencyMs !== null && panel.activeEndpoint.latencyMs >= 150
                        ? panel.warningColor
                        : panel.popupText
                      text: panel.activeEndpoint && panel.activeEndpoint.latencyMs !== null
                        ? panel.strings.t("remote.latency").arg(Commons.I18n.formatNumber(panel.activeEndpoint.latencyMs, 0))
                        : ""
                    }
                  }
                }
              }

              PlainText {
                width: parent.width
                font.pixelSize: Commons.Style.font.bodySmall
                color: panel.popupText
                text: panel.activeEndpoint ? Model.formatEndpointHost(panel.activeEndpoint.baseUrl) : ""
              }

              Item {
                visible: panel.activeEndpoint !== null && panel.activeEndpoint.reachable
                width: parent.width
                height: Commons.Style.space(16)

                PlainText {
                  anchors.left: parent.left
                  anchors.verticalCenter: parent.verticalCenter
                  font.pixelSize: Commons.Style.font.caption
                  color: panel.popupSecondary
                  text: {
                    const c = panel.modelCounts
                    if (c.loading > 0) {
                      return panel.strings.t("remote.modelsLoading")
                        .arg(Commons.I18n.formatNumber(c.loading, 0))
                        .arg(Commons.I18n.formatNumber(c.total, 0))
                    }
                    if (c.loaded === 0 && c.sleeping > 0) {
                      return panel.strings.t("remote.modelsSleeping")
                        .arg(Commons.I18n.formatNumber(c.sleeping, 0))
                        .arg(Commons.I18n.formatNumber(c.total, 0))
                    }
                    return panel.strings.t("remote.modelsLoaded")
                      .arg(Commons.I18n.formatNumber(c.loaded, 0))
                      .arg(Commons.I18n.formatNumber(c.total, 0))
                  }
                }

                PlainText {
                  visible: panel.activeEndpoint !== null && panel.activeEndpoint.totalSlots > 0
                  anchors.right: parent.right
                  anchors.verticalCenter: parent.verticalCenter
                  font.pixelSize: Commons.Style.font.caption
                  color: panel.popupSecondary
                  text: panel.activeEndpoint && panel.activeEndpoint.totalSlots > 0
                    ? panel.strings.tn("remote.slotsCount", panel.activeEndpoint.totalSlots)
                        .arg(Commons.I18n.formatNumber(panel.activeEndpoint.totalSlots, 0))
                    : ""
                }
              }

              PlainText {
                visible: panel.activeEndpoint !== null && panel.activeEndpoint.buildInfo !== ""
                width: parent.width
                font.pixelSize: Commons.Style.font.caption
                color: panel.popupSecondary
                text: panel.activeEndpoint && panel.activeEndpoint.buildInfo !== ""
                  ? panel.strings.t("remote.build").arg(panel.activeEndpoint.buildInfo)
                  : ""
              }

              PlainText {
                visible: panel.activeEndpoint !== null && panel.activeEndpoint.metricsAvailable === false
                width: parent.width
                wrapMode: Text.Wrap
                elide: Text.ElideNone
                font.pixelSize: Commons.Style.font.caption
                color: panel.warningColor
                text: panel.strings.t("remote.metricsDisabled")
              }

              PlainText {
                visible: panel.activeEndpoint !== null && panel.activeEndpoint.slotsAvailable === false
                width: parent.width
                wrapMode: Text.Wrap
                elide: Text.ElideNone
                font.pixelSize: Commons.Style.font.caption
                color: panel.warningColor
                text: panel.strings.t("remote.slotsDisabled")
              }
            }
          }

          // Slots, Queue & Session Stats card (both local and remote endpoints)
          Rectangle {
            visible: panel.activeEndpoint !== null
              && panel.activeEndpoint.reachable
              && panel.primaryModel !== null
            width: parent.width
            radius: Math.max(Commons.Style.space(6), Commons.Style.cornerRadius)
            color: Commons.Style.normalFill
            border.width: 1
            border.color: Commons.Style.normalBorderColor
            implicitHeight: remoteSessionCol.implicitHeight + Commons.Style.space(16)

            Column {
              id: remoteSessionCol
              anchors.left: parent.left
              anchors.right: parent.right
              anchors.top: parent.top
              anchors.margins: Commons.Style.space(8)
              spacing: Commons.Style.space(6)

              Item {
                width: parent.width
                height: Commons.Style.space(20)

                PlainText {
                  anchors.left: parent.left
                  anchors.verticalCenter: parent.verticalCenter
                  text: panel.strings.t("remote.sessionTitle")
                  font.pixelSize: Commons.Style.font.body
                  font.bold: true
                }

                PlainText {
                  anchors.right: parent.right
                  anchors.verticalCenter: parent.verticalCenter
                  font.pixelSize: Commons.Style.font.caption
                  font.bold: panel.activeEndpoint !== null
                    && (panel.activeEndpoint.metrics.requestsProcessing > 0 || panel.activeEndpoint.metrics.requestsDeferred > 0)
                  color: panel.activeEndpoint && panel.activeEndpoint.metrics.requestsDeferred > 0
                    ? panel.warningColor
                    : (panel.activeEndpoint && panel.activeEndpoint.metrics.requestsProcessing > 0
                        ? panel.accentColor
                        : panel.popupSecondary)
                  text: panel.activeEndpoint
                    ? panel.strings.t("engine.requestsValue")
                        .arg(Commons.I18n.formatNumber(panel.activeEndpoint.metrics.requestsProcessing, 0))
                        .arg(Commons.I18n.formatNumber(panel.activeEndpoint.metrics.requestsDeferred, 0))
                    : ""
                }
              }

              // Per-slot occupancy bars when multiple slots exist
              Column {
                visible: panel.activeSlotsList.length > 1
                width: parent.width
                spacing: Commons.Style.space(5)

                Repeater {
                  model: panel.activeSlotsList.slice(0, 6)
                  delegate: Column {
                    id: slotRowItem
                    required property var modelData
                    width: remoteSessionCol.width
                    spacing: Commons.Style.space(2)

                    Item {
                      width: parent.width
                      height: Commons.Style.space(14)

                      PlainText {
                        anchors.left: parent.left
                        font.pixelSize: Commons.Style.font.caption
                        font.bold: slotRowItem.modelData.isProcessing
                        color: slotRowItem.modelData.isProcessing ? panel.accentColor : panel.popupSecondary
                        text: panel.strings.t("remote.slotRow")
                            .arg(Commons.I18n.formatNumber(slotRowItem.modelData.id, 0))
                          + " · "
                          + panel.strings.t(slotRowItem.modelData.isProcessing ? "remote.slotActive" : "remote.slotIdle")
                      }

                      PlainText {
                        anchors.right: parent.right
                        font.pixelSize: Commons.Style.font.caption
                        color: panel.popupSecondary
                        text: panel.strings.t("engine.contextPair")
                          .arg(Model.formatContext(slotRowItem.modelData.usedTokens))
                          .arg(Model.formatContext(slotRowItem.modelData.nCtx))
                          .arg(Commons.I18n.formatNumber(Math.round(slotRowItem.modelData.fillPercent), 0))
                      }
                    }

                    Rectangle {
                      width: parent.width
                      height: Commons.Style.space(5)
                      radius: Commons.Style.space(2.5)
                      color: Commons.Style.selectedFill
                      clip: true

                      Rectangle {
                        width: Math.max(0, Math.min(parent.width, parent.width * (slotRowItem.modelData.fillPercent / 100)))
                        height: parent.height
                        radius: parent.radius
                        color: slotRowItem.modelData.fillPercent >= 90
                          ? panel.warningColor
                          : (slotRowItem.modelData.isProcessing ? panel.accentColor : panel.otherMemColor)
                      }
                    }
                  }
                }
              }

              // Session token totals + KV cache usage (compact single row)
              Item {
                visible: panel.activeEndpoint !== null
                  && (panel.activeEndpoint.metrics.promptTokensTotal !== null
                    || panel.activeEndpoint.metrics.tokensPredictedTotal !== null
                    || panel.activeEndpoint.metrics.kvCacheUsageRatio !== null)
                width: parent.width
                height: Commons.Style.space(16)

                PlainText {
                  visible: panel.activeEndpoint !== null
                    && (panel.activeEndpoint.metrics.promptTokensTotal !== null
                      || panel.activeEndpoint.metrics.tokensPredictedTotal !== null)
                  anchors.left: parent.left
                  font.pixelSize: Commons.Style.font.caption
                  color: panel.popupText
                  text: panel.activeEndpoint
                    ? panel.strings.t("remote.sessionTokens")
                        .arg(Model.formatTokenCount(panel.activeEndpoint.metrics.promptTokensTotal))
                        .arg(Model.formatTokenCount(panel.activeEndpoint.metrics.tokensPredictedTotal))
                    : ""
                }

                PlainText {
                  visible: panel.activeEndpoint !== null
                    && panel.activeEndpoint.metrics.kvCacheUsageRatio !== null
                  anchors.right: parent.right
                  font.pixelSize: Commons.Style.font.caption
                  color: panel.popupSecondary
                  text: panel.activeEndpoint && panel.activeEndpoint.metrics.kvCacheUsageRatio !== null
                    ? panel.strings.t("remote.kvCache")
                        .arg(Commons.I18n.formatNumber(Math.round(panel.activeEndpoint.metrics.kvCacheUsageRatio * 100), 0))
                    : ""
                }
              }

              // Active model specs + KV preemptions (compact single row)
              Item {
                visible: (panel.primaryModel !== null
                    && (panel.primaryModel.params > 0 || Model.formatModelMemoryLabel(panel.primaryModel) !== ""))
                  || (panel.activeEndpoint !== null && panel.activeEndpoint.metrics.kvPreemptions > 0)
                width: parent.width
                height: Commons.Style.space(16)

                PlainText {
                  visible: panel.primaryModel !== null
                    && (panel.primaryModel.params > 0 || Model.formatModelMemoryLabel(panel.primaryModel) !== "")
                  anchors.left: parent.left
                  font.pixelSize: Commons.Style.font.caption
                  color: panel.popupSecondary
                  text: {
                    if (!panel.primaryModel) return ""
                    const paramsStr = Model.formatParamsCount(panel.primaryModel.params)
                    const memStr = Model.formatModelMemoryLabel(panel.primaryModel)
                    if (paramsStr !== "" && memStr !== "") {
                      return panel.strings.t("remote.modelSpecs").arg(paramsStr).arg(memStr)
                    }
                    if (paramsStr !== "") {
                      return panel.strings.t("remote.modelParamsOnly").arg(paramsStr)
                    }
                    return memStr
                  }
                }

                PlainText {
                  visible: panel.activeEndpoint !== null
                    && panel.activeEndpoint.metrics.kvPreemptions > 0
                  anchors.right: parent.right
                  font.pixelSize: Commons.Style.font.caption
                  font.bold: true
                  color: panel.warningColor
                  text: panel.activeEndpoint && panel.activeEndpoint.metrics.kvPreemptions > 0
                    ? panel.strings.tn("remote.kvPreemptions", panel.activeEndpoint.metrics.kvPreemptions)
                        .arg(Commons.I18n.formatNumber(panel.activeEndpoint.metrics.kvPreemptions, 0))
                    : ""
                }
              }
            }
          }

          // 2. GPU Memory card (local endpoints only; 3-tier bar: AI / Other / Free)
          Rectangle {
            visible: !panel.isRemoteEndpoint
            width: parent.width
            radius: Math.max(Commons.Style.space(6), Commons.Style.cornerRadius)
            color: Commons.Style.normalFill
            border.width: 1
            border.color: Commons.Style.normalBorderColor
            implicitHeight: gpuCol.implicitHeight + Commons.Style.space(16)

            Column {
              id: gpuCol
              anchors.left: parent.left
              anchors.right: parent.right
              anchors.top: parent.top
              anchors.margins: Commons.Style.space(8)
              spacing: Commons.Style.space(6)

              Item {
                width: parent.width
                height: Commons.Style.space(20)

                PlainText {
                  anchors.left: parent.left
                  anchors.right: gpuTotalText.left
                  anchors.rightMargin: Commons.Style.space(6)
                  anchors.verticalCenter: parent.verticalCenter
                  font.pixelSize: Commons.Style.font.body
                  font.bold: true
                  text: panel.gpuBreakdown && panel.gpuBreakdown.hasGpu
                    ? (panel.gpuBreakdown.unifiedMemory
                        ? panel.strings.t("gpu.unifiedTitle")
                        : panel.strings.t("gpu.title"))
                    : panel.strings.t("gpu.title")
                }

                PlainText {
                  id: gpuTotalText
                  anchors.right: parent.right
                  anchors.verticalCenter: parent.verticalCenter
                  font.pixelSize: Commons.Style.font.bodySmall
                  font.bold: true
                  color: panel.pressure && panel.pressure.gpuUrgent
                    ? panel.urgentColor
                    : (panel.pressure && panel.pressure.gpuWarn ? panel.warningColor : panel.popupText)
                  text: panel.gpuBreakdown && panel.gpuBreakdown.hasGpu
                    ? Model.formatBytes(panel.gpuBreakdown.pool.usedBytes) + " / " + Model.formatBytes(panel.gpuBreakdown.pool.totalBytes)
                    : ""
                }
              }

              PlainText {
                visible: !panel.gpuBreakdown || !panel.gpuBreakdown.hasGpu
                width: parent.width
                font.pixelSize: Commons.Style.font.bodySmall
                color: panel.popupSecondary
                text: panel.snapshot.gpu.suspended
                  ? panel.strings.t("gpu.suspended")
                  : panel.strings.t("gpu.noGpu")
              }

              Column {
                visible: panel.gpuBreakdown && panel.gpuBreakdown.hasGpu
                width: parent.width
                spacing: Commons.Style.space(5)

                PlainText {
                  width: parent.width
                  font.pixelSize: Commons.Style.font.caption
                  color: panel.popupSecondary
                  text: panel.snapshot.gpu.name
                }

                // 3-tier GPU bar (AI / Other / Free) with warn & urgent threshold markers
                Item {
                  width: parent.width
                  height: Commons.Style.space(16)

                  Rectangle {
                    anchors.left: parent.left
                    anchors.right: parent.right
                    anchors.verticalCenter: parent.verticalCenter
                    height: Commons.Style.space(12)
                    radius: Commons.Style.space(6)
                    color: Commons.Style.selectedFill
                    clip: true

                    Rectangle {
                      id: gpuAiSeg
                      anchors.left: parent.left
                      height: parent.height
                      width: panel.gpuBreakdown
                        ? Math.max(0, Math.min(parent.width, parent.width * (panel.gpuBreakdown.pool.aiPercent / 100)))
                        : 0
                      color: panel.gpuAiColor

                      Behavior on width {
                        NumberAnimation {
                          duration: Commons.Style.duration(180)
                          easing.type: Easing.Bezier
                          easing.bezierCurve: Commons.Style.easeOut
                        }
                      }
                    }

                    Rectangle {
                      anchors.left: gpuAiSeg.right
                      height: parent.height
                      width: panel.gpuBreakdown
                        ? Math.max(0, Math.min(parent.width - gpuAiSeg.width, parent.width * (panel.gpuBreakdown.pool.otherPercent / 100)))
                        : 0
                      color: panel.otherMemColor

                      Behavior on width {
                        NumberAnimation {
                          duration: Commons.Style.duration(180)
                          easing.type: Easing.Bezier
                          easing.bezierCurve: Commons.Style.easeOut
                        }
                      }
                    }
                  }

                  Rectangle {
                    visible: panel.gpuWarnPct > 0 && panel.gpuWarnPct < 100
                      && Math.abs(panel.gpuWarnPct - panel.gpuUrgentPct) >= 0.8
                    x: Math.max(1, Math.min(parent.width - 3, Math.round(parent.width * (panel.gpuWarnPct / 100)) - 1))
                    y: 0
                    width: 2
                    height: parent.height
                    radius: 1
                    color: panel.warningColor
                    z: 2

                    MouseArea {
                      id: gpuWarnMouse
                      anchors.fill: parent
                      anchors.leftMargin: -5
                      anchors.rightMargin: -5
                      hoverEnabled: true
                    }

                    Ui.PanelToolTip {
                      visible: gpuWarnMouse.containsMouse
                      delay: 150
                      text: panel.strings.t("threshold.gpuWarnTip")
                        .arg(panel.formatThresholdGib(panel.gpuWarnGib))
                    }
                  }

                  Rectangle {
                    visible: panel.gpuUrgentPct > 0 && panel.gpuUrgentPct < 100
                    x: Math.max(1, Math.min(parent.width - 3, Math.round(parent.width * (panel.gpuUrgentPct / 100)) - 1))
                    y: 0
                    width: 2
                    height: parent.height
                    radius: 1
                    color: panel.urgentColor
                    z: 3

                    MouseArea {
                      id: gpuUrgentMouse
                      anchors.fill: parent
                      anchors.leftMargin: -5
                      anchors.rightMargin: -5
                      hoverEnabled: true
                    }

                    Ui.PanelToolTip {
                      visible: gpuUrgentMouse.containsMouse
                      delay: 150
                      text: panel.strings.t("threshold.gpuUrgentTip")
                        .arg(panel.formatThresholdGib(panel.gpuUrgentGib))
                    }
                  }
                }

                // 3-tier GPU legend row (dot color matches bar dynamically!)
                Item {
                  width: parent.width
                  height: Commons.Style.space(16)

                  Row {
                    anchors.left: parent.left
                    anchors.verticalCenter: parent.verticalCenter
                    spacing: Commons.Style.space(10)

                    Row {
                      spacing: Commons.Style.space(4)
                      Rectangle {
                        width: Commons.Style.space(7); height: Commons.Style.space(7); radius: Commons.Style.space(3.5)
                        anchors.verticalCenter: parent.verticalCenter
                        color: panel.gpuAiColor
                      }
                      PlainText {
                        font.pixelSize: Commons.Style.font.caption
                        text: panel.strings.t("mem.legendAi").arg(Model.formatBytes(panel.gpuBreakdown.pool.aiBytes))
                      }
                    }

                    Row {
                      spacing: Commons.Style.space(4)
                      Rectangle {
                        width: Commons.Style.space(7); height: Commons.Style.space(7); radius: Commons.Style.space(3.5)
                        anchors.verticalCenter: parent.verticalCenter
                        color: panel.otherMemColor
                      }
                      PlainText {
                        font.pixelSize: Commons.Style.font.caption
                        color: panel.popupSecondary
                        text: panel.strings.t("mem.legendOther").arg(Model.formatBytes(panel.gpuBreakdown.pool.otherBytes))
                      }
                    }
                  }

                  PlainText {
                    anchors.right: parent.right
                    anchors.verticalCenter: parent.verticalCenter
                    font.pixelSize: Commons.Style.font.caption
                    color: panel.popupSecondary
                    text: panel.strings.t("mem.legendFree").arg(Model.formatBytes(panel.gpuBreakdown.pool.freeBytes))
                  }
                }

                // AMD Unified VRAM + GTT separate breakdown line
                Item {
                  visible: panel.gpuBreakdown && panel.gpuBreakdown.unifiedMemory
                  width: parent.width
                  height: Commons.Style.space(16)

                  PlainText {
                    anchors.left: parent.left
                    font.pixelSize: Commons.Style.font.caption
                    color: panel.popupSecondary
                    text: panel.strings.t("gpu.vram") + " "
                      + Model.formatBytes(panel.snapshot.gpu.vramUsedBytes)
                      + " / " + Model.formatBytes(panel.snapshot.gpu.vramTotalBytes)
                  }

                  PlainText {
                    anchors.right: parent.right
                    font.pixelSize: Commons.Style.font.caption
                    color: panel.popupSecondary
                    text: panel.strings.t("gpu.gtt") + " "
                      + Model.formatBytes(panel.snapshot.gpu.gttUsedBytes)
                      + " / " + Model.formatBytes(panel.snapshot.gpu.gttTotalBytes)
                  }
                }

                // GPU telemetry (busy %, temp, power, clock)
                Item {
                  visible: panel.snapshot.gpu.busyPercent !== null
                    || panel.snapshot.gpu.tempC !== null
                    || panel.snapshot.gpu.powerWatts !== null
                  width: parent.width
                  height: Commons.Style.space(16)

                  PlainText {
                    anchors.left: parent.left
                    font.pixelSize: Commons.Style.font.caption
                    color: panel.popupSecondary
                    text: panel.strings.t("gpu.telemetry")
                      .arg(panel.snapshot.gpu.busyPercent !== null ? Commons.I18n.formatNumber(panel.snapshot.gpu.busyPercent, 0) : "--")
                      .arg(panel.snapshot.gpu.tempC !== null ? Commons.I18n.formatNumber(panel.snapshot.gpu.tempC, 0) : "--")
                      .arg(panel.snapshot.gpu.powerWatts !== null ? Commons.I18n.formatNumber(panel.snapshot.gpu.powerWatts, 1) : "--")
                  }

                  PlainText {
                    visible: panel.snapshot.gpu.clockMhz !== null
                    anchors.right: parent.right
                    font.pixelSize: Commons.Style.font.caption
                    color: panel.popupSecondary
                    text: panel.snapshot.gpu.clockMhz !== null
                      ? panel.strings.t("gpu.clock").arg(Commons.I18n.formatNumber(panel.snapshot.gpu.clockMhz, 0))
                      : ""
                  }
                }
              }
            }
          }

          // 3. System Memory & CPU card (local endpoints only; 3-tier bar with matching color legend)
          Rectangle {
            visible: !panel.isRemoteEndpoint
            width: parent.width
            radius: Math.max(Commons.Style.space(6), Commons.Style.cornerRadius)
            color: Commons.Style.normalFill
            border.width: 1
            border.color: Commons.Style.normalBorderColor
            implicitHeight: ramCol.implicitHeight + Commons.Style.space(16)

            Column {
              id: ramCol
              anchors.left: parent.left
              anchors.right: parent.right
              anchors.top: parent.top
              anchors.margins: Commons.Style.space(8)
              spacing: Commons.Style.space(6)

              Item {
                width: parent.width
                height: Commons.Style.space(20)

                PlainText {
                  anchors.left: parent.left
                  anchors.verticalCenter: parent.verticalCenter
                  text: panel.strings.t("ram.title")
                  font.pixelSize: Commons.Style.font.body
                  font.bold: true
                }

                PlainText {
                  anchors.right: parent.right
                  anchors.verticalCenter: parent.verticalCenter
                  font.pixelSize: Commons.Style.font.bodySmall
                  font.bold: true
                  color: panel.pressure && panel.pressure.ramUrgent
                    ? panel.urgentColor
                    : (panel.pressure && panel.pressure.ramWarn ? panel.warningColor : panel.popupText)
                  text: Model.formatBytes(panel.snapshot.system.memUsedBytes)
                    + " / " + Model.formatBytes(panel.snapshot.system.memTotalBytes)
                }
              }

              // 3-tier System RAM bar with warn & urgent threshold markers
              Item {
                width: parent.width
                height: Commons.Style.space(16)

                Rectangle {
                  anchors.left: parent.left
                  anchors.right: parent.right
                  anchors.verticalCenter: parent.verticalCenter
                  height: Commons.Style.space(12)
                  radius: Commons.Style.space(6)
                  color: Commons.Style.selectedFill
                  clip: true

                  Rectangle {
                    id: ramAiSeg
                    anchors.left: parent.left
                    height: parent.height
                    width: panel.ramBreakdown
                      ? Math.max(0, Math.min(parent.width, parent.width * (panel.ramBreakdown.ram.aiPercent / 100)))
                      : 0
                    color: panel.ramAiColor

                    Behavior on width {
                      NumberAnimation {
                        duration: Commons.Style.duration(180)
                        easing.type: Easing.Bezier
                        easing.bezierCurve: Commons.Style.easeOut
                      }
                    }
                  }

                  Rectangle {
                    anchors.left: ramAiSeg.right
                    height: parent.height
                    width: panel.ramBreakdown
                      ? Math.max(0, Math.min(parent.width - ramAiSeg.width, parent.width * (panel.ramBreakdown.ram.otherPercent / 100)))
                      : 0
                    color: panel.otherMemColor

                    Behavior on width {
                      NumberAnimation {
                        duration: Commons.Style.duration(180)
                        easing.type: Easing.Bezier
                        easing.bezierCurve: Commons.Style.easeOut
                      }
                    }
                  }
                }

                Rectangle {
                  visible: panel.ramWarnPct > 0 && panel.ramWarnPct < 100
                    && Math.abs(panel.ramWarnPct - panel.ramUrgentPct) >= 0.8
                  x: Math.max(1, Math.min(parent.width - 3, Math.round(parent.width * (panel.ramWarnPct / 100)) - 1))
                  y: 0
                  width: 2
                  height: parent.height
                  radius: 1
                  color: panel.warningColor
                  z: 2

                  MouseArea {
                    id: ramWarnMouse
                    anchors.fill: parent
                    anchors.leftMargin: -5
                    anchors.rightMargin: -5
                    hoverEnabled: true
                  }

                  Ui.PanelToolTip {
                    visible: ramWarnMouse.containsMouse
                    delay: 150
                    text: panel.strings.t("threshold.ramWarnTip")
                      .arg(panel.formatThresholdGib(panel.ramWarnGib))
                  }
                }

                Rectangle {
                  visible: panel.ramUrgentPct > 0 && panel.ramUrgentPct < 100
                  x: Math.max(1, Math.min(parent.width - 3, Math.round(parent.width * (panel.ramUrgentPct / 100)) - 1))
                  y: 0
                  width: 2
                  height: parent.height
                  radius: 1
                  color: panel.urgentColor
                  z: 3

                  MouseArea {
                    id: ramUrgentMouse
                    anchors.fill: parent
                    anchors.leftMargin: -5
                    anchors.rightMargin: -5
                    hoverEnabled: true
                  }

                  Ui.PanelToolTip {
                    visible: ramUrgentMouse.containsMouse
                    delay: 150
                    text: panel.strings.t("threshold.ramUrgentTip")
                      .arg(panel.formatThresholdGib(panel.ramUrgentGib))
                  }
                }
              }

              // 3-tier System RAM color legend
              Item {
                width: parent.width
                height: Commons.Style.space(16)

                Row {
                  anchors.left: parent.left
                  anchors.verticalCenter: parent.verticalCenter
                  spacing: Commons.Style.space(10)

                  Row {
                    spacing: Commons.Style.space(4)
                    Rectangle {
                      width: Commons.Style.space(7); height: Commons.Style.space(7); radius: Commons.Style.space(3.5)
                      anchors.verticalCenter: parent.verticalCenter
                      color: panel.ramAiColor
                    }
                    PlainText {
                      font.pixelSize: Commons.Style.font.caption
                      text: panel.ramBreakdown
                        ? panel.strings.t("mem.legendAi").arg(Model.formatBytes(panel.ramBreakdown.ram.aiBytes))
                        : ""
                    }
                  }

                  Row {
                    spacing: Commons.Style.space(4)
                    Rectangle {
                      width: Commons.Style.space(7); height: Commons.Style.space(7); radius: Commons.Style.space(3.5)
                      anchors.verticalCenter: parent.verticalCenter
                      color: panel.otherMemColor
                    }
                    PlainText {
                      font.pixelSize: Commons.Style.font.caption
                      color: panel.popupSecondary
                      text: panel.ramBreakdown
                        ? panel.strings.t("mem.legendOther").arg(Model.formatBytes(panel.ramBreakdown.ram.otherBytes))
                        : ""
                    }
                  }
                }

                PlainText {
                  anchors.right: parent.right
                  anchors.verticalCenter: parent.verticalCenter
                  font.pixelSize: Commons.Style.font.caption
                  color: panel.popupSecondary
                  text: panel.strings.t("mem.legendFree").arg(Model.formatBytes(panel.snapshot.system.memAvailableBytes))
                }
              }

              // AI GTT/RssAnon breakdown + CPU & Swap
              Item {
                width: parent.width
                height: Commons.Style.space(16)

                PlainText {
                  anchors.left: parent.left
                  font.pixelSize: Commons.Style.font.caption
                  color: panel.popupSecondary
                  text: panel.ramBreakdown && panel.ramBreakdown.unifiedContribution
                    ? panel.strings.t("ram.aiSplit")
                        .arg(Model.formatBytes(panel.ramBreakdown.aiGttBytes))
                        .arg(Model.formatBytes(panel.ramBreakdown.aiAnonBytes))
                    : panel.strings.t("ram.aiAnonOnly")
                        .arg(Model.formatBytes(panel.snapshot.system.aiRssAnonBytes))
                }

                PlainText {
                  anchors.right: parent.right
                  font.pixelSize: Commons.Style.font.caption
                  color: panel.popupSecondary
                  text: panel.strings.t("ram.cpu").arg(
                    panel.snapshot.system.cpuPercent !== null
                      ? Commons.I18n.formatNumber(Math.round(panel.snapshot.system.cpuPercent), 0)
                      : "--"
                  )
                }
              }

              PlainText {
                visible: panel.snapshot.config.showSwap && panel.snapshot.system.swapTotalBytes > 0
                width: parent.width
                font.pixelSize: Commons.Style.font.caption
                color: panel.popupSecondary
                text: panel.strings.t("ram.swap")
                  .arg(Model.formatBytes(panel.snapshot.system.swapUsedBytes))
                  .arg(Model.formatBytes(panel.snapshot.system.swapTotalBytes))
              }
            }
          }

          // 4. Rolling Activity History card (local endpoints only; gaps where data was not collected)
          Rectangle {
            visible: !panel.isRemoteEndpoint && panel.historyList.length > 0
            width: parent.width
            radius: Math.max(Commons.Style.space(6), Commons.Style.cornerRadius)
            color: Commons.Style.normalFill
            border.width: 1
            border.color: Commons.Style.normalBorderColor
            implicitHeight: historyCol.implicitHeight + Commons.Style.space(14)

            Column {
              id: historyCol
              anchors.left: parent.left
              anchors.right: parent.right
              anchors.top: parent.top
              anchors.margins: Commons.Style.space(8)
              spacing: Commons.Style.space(6)

              Item {
                width: parent.width
                height: Commons.Style.space(18)

                PlainText {
                  anchors.left: parent.left
                  anchors.verticalCenter: parent.verticalCenter
                  text: panel.strings.t("history.title")
                  font.pixelSize: Commons.Style.font.bodySmall
                  font.bold: true
                }

                PlainText {
                  anchors.right: parent.right
                  anchors.verticalCenter: parent.verticalCenter
                  text: panel.strings.t("history.window")
                  font.pixelSize: Commons.Style.font.caption
                  color: panel.popupSecondary
                }
              }

              Row {
                width: parent.width
                spacing: Commons.Style.space(6)

                // Sparkline 1: GPU Memory %
                Rectangle {
                  width: (parent.width - Commons.Style.space(12)) / 3
                  radius: Commons.Style.space(4)
                  color: Commons.Style.selectedFill
                  implicitHeight: gpuSparkCol.implicitHeight + Commons.Style.space(10)

                  Column {
                    id: gpuSparkCol
                    anchors.left: parent.left
                    anchors.right: parent.right
                    anchors.top: parent.top
                    anchors.margins: Commons.Style.space(5)
                    spacing: Commons.Style.space(3)

                    Item {
                      width: parent.width
                      height: Commons.Style.space(14)
                      PlainText {
                        anchors.left: parent.left
                        text: panel.strings.t("history.gpuMem")
                        font.pixelSize: Commons.Style.font.caption
                        color: panel.popupSecondary
                      }
                      PlainText {
                        anchors.right: parent.right
                        font.pixelSize: Commons.Style.font.caption
                        font.bold: true
                        color: panel.gpuAiColor
                        text: panel.gpuBreakdown && panel.gpuBreakdown.hasGpu
                          ? Commons.I18n.formatNumber(Math.round(panel.gpuBreakdown.pool.usedPercent), 0) + "%"
                          : "--"
                      }
                    }

                    SparklineGraph {
                      width: parent.width
                      height: Commons.Style.space(28)
                      samples: panel.historyList
                      valueKey: "gpuUsedPercent"
                      minValue: 0
                      maxValue: 100
                      gapThresholdMs: Math.max(45000, panel.snapshot.config.pollIdleSec * 2200)
                      lineColor: panel.gpuAiColor
                      fillColor: Commons.Util.alpha(panel.gpuAiColor, 0.2)
                    }
                  }
                }

                // Sparkline 2: System RAM %
                Rectangle {
                  width: (parent.width - Commons.Style.space(12)) / 3
                  radius: Commons.Style.space(4)
                  color: Commons.Style.selectedFill
                  implicitHeight: ramSparkCol.implicitHeight + Commons.Style.space(10)

                  Column {
                    id: ramSparkCol
                    anchors.left: parent.left
                    anchors.right: parent.right
                    anchors.top: parent.top
                    anchors.margins: Commons.Style.space(5)
                    spacing: Commons.Style.space(3)

                    Item {
                      width: parent.width
                      height: Commons.Style.space(14)
                      PlainText {
                        anchors.left: parent.left
                        text: panel.strings.t("history.ramMem")
                        font.pixelSize: Commons.Style.font.caption
                        color: panel.popupSecondary
                      }
                      PlainText {
                        anchors.right: parent.right
                        font.pixelSize: Commons.Style.font.caption
                        font.bold: true
                        color: panel.ramAiColor
                        text: panel.ramBreakdown && panel.ramBreakdown.ram.totalBytes > 0
                          ? Commons.I18n.formatNumber(Math.round(panel.ramBreakdown.ram.usedPercent), 0) + "%"
                          : "--"
                      }
                    }

                    SparklineGraph {
                      width: parent.width
                      height: Commons.Style.space(28)
                      samples: panel.historyList
                      valueKey: "ramUsedPercent"
                      minValue: 0
                      maxValue: 100
                      gapThresholdMs: Math.max(45000, panel.snapshot.config.pollIdleSec * 2200)
                      lineColor: panel.ramAiColor
                      fillColor: Commons.Util.alpha(panel.ramAiColor, 0.2)
                    }
                  }
                }

                // Sparkline 3: Generation tok/s
                Rectangle {
                  width: (parent.width - Commons.Style.space(12)) / 3
                  radius: Commons.Style.space(4)
                  color: Commons.Style.selectedFill
                  implicitHeight: speedSparkCol.implicitHeight + Commons.Style.space(10)

                  Column {
                    id: speedSparkCol
                    anchors.left: parent.left
                    anchors.right: parent.right
                    anchors.top: parent.top
                    anchors.margins: Commons.Style.space(5)
                    spacing: Commons.Style.space(3)

                    Item {
                      width: parent.width
                      height: Commons.Style.space(14)
                      PlainText {
                        anchors.left: parent.left
                        text: panel.strings.t("history.genSpeed")
                        font.pixelSize: Commons.Style.font.caption
                        color: panel.popupSecondary
                      }
                      PlainText {
                        anchors.right: parent.right
                        font.pixelSize: Commons.Style.font.caption
                        font.bold: true
                        color: panel.accentColor
                        text: panel.activeEndpoint && panel.activeEndpoint.metrics.genTokPerSec !== null
                          ? Commons.I18n.formatNumber(panel.activeEndpoint.metrics.genTokPerSec, 0)
                          : "--"
                      }
                    }

                    SparklineGraph {
                      width: parent.width
                      height: Commons.Style.space(28)
                      samples: panel.remoteHistoryList.length > 0 ? panel.remoteHistoryList : panel.historyList
                      valueKey: "genTokPerSec"
                      minValue: 0
                      autoScaleMax: true
                      gapThresholdMs: Math.max(45000, panel.snapshot.config.pollIdleSec * 2200)
                      lineColor: panel.accentColor
                      fillColor: Commons.Util.alpha(panel.accentColor, 0.2)
                    }
                  }
                }
              }
            }
          }

          // R3. Remote Activity History card (Gen Speed, Context %, Latency ms)
          Rectangle {
            visible: panel.isRemoteEndpoint && panel.remoteHistoryList.length > 0
            width: parent.width
            radius: Math.max(Commons.Style.space(6), Commons.Style.cornerRadius)
            color: Commons.Style.normalFill
            border.width: 1
            border.color: Commons.Style.normalBorderColor
            implicitHeight: remoteHistCol.implicitHeight + Commons.Style.space(14)

            Column {
              id: remoteHistCol
              anchors.left: parent.left
              anchors.right: parent.right
              anchors.top: parent.top
              anchors.margins: Commons.Style.space(8)
              spacing: Commons.Style.space(6)

              Item {
                width: parent.width
                height: Commons.Style.space(18)

                PlainText {
                  anchors.left: parent.left
                  anchors.verticalCenter: parent.verticalCenter
                  text: panel.strings.t("remote.historyTitle")
                  font.pixelSize: Commons.Style.font.bodySmall
                  font.bold: true
                }

                PlainText {
                  anchors.right: parent.right
                  anchors.verticalCenter: parent.verticalCenter
                  text: panel.strings.t("history.window")
                  font.pixelSize: Commons.Style.font.caption
                  color: panel.popupSecondary
                }
              }

              Row {
                width: parent.width
                spacing: Commons.Style.space(6)

                // Remote Sparkline 1: Gen Speed tok/s
                Rectangle {
                  width: (parent.width - Commons.Style.space(12)) / 3
                  radius: Commons.Style.space(4)
                  color: Commons.Style.selectedFill
                  implicitHeight: rSpeedSparkCol.implicitHeight + Commons.Style.space(10)

                  Column {
                    id: rSpeedSparkCol
                    anchors.left: parent.left
                    anchors.right: parent.right
                    anchors.top: parent.top
                    anchors.margins: Commons.Style.space(5)
                    spacing: Commons.Style.space(3)

                    Item {
                      width: parent.width
                      height: Commons.Style.space(14)
                      PlainText {
                        anchors.left: parent.left
                        text: panel.strings.t("history.genSpeed")
                        font.pixelSize: Commons.Style.font.caption
                        color: panel.popupSecondary
                      }
                      PlainText {
                        anchors.right: parent.right
                        font.pixelSize: Commons.Style.font.caption
                        font.bold: true
                        color: panel.accentColor
                        text: panel.activeEndpoint && panel.activeEndpoint.metrics.genTokPerSec !== null
                          ? Commons.I18n.formatNumber(panel.activeEndpoint.metrics.genTokPerSec, 0)
                          : "--"
                      }
                    }

                    SparklineGraph {
                      width: parent.width
                      height: Commons.Style.space(28)
                      samples: panel.remoteHistoryList
                      valueKey: "genTokPerSec"
                      minValue: 0
                      autoScaleMax: true
                      gapThresholdMs: Math.max(45000, panel.snapshot.config.pollIdleSec * 2200)
                      lineColor: panel.accentColor
                      fillColor: Commons.Util.alpha(panel.accentColor, 0.2)
                    }
                  }
                }

                // Remote Sparkline 2: Context Fill %
                Rectangle {
                  width: (parent.width - Commons.Style.space(12)) / 3
                  radius: Commons.Style.space(4)
                  color: Commons.Style.selectedFill
                  implicitHeight: rCtxSparkCol.implicitHeight + Commons.Style.space(10)

                  Column {
                    id: rCtxSparkCol
                    anchors.left: parent.left
                    anchors.right: parent.right
                    anchors.top: parent.top
                    anchors.margins: Commons.Style.space(5)
                    spacing: Commons.Style.space(3)

                    Item {
                      width: parent.width
                      height: Commons.Style.space(14)
                      PlainText {
                        anchors.left: parent.left
                        text: panel.strings.t("history.context")
                        font.pixelSize: Commons.Style.font.caption
                        color: panel.popupSecondary
                      }
                      PlainText {
                        anchors.right: parent.right
                        font.pixelSize: Commons.Style.font.caption
                        font.bold: true
                        color: panel.slotFill && panel.slotFill.fillPercent >= 90 ? panel.warningColor : panel.accentColor
                        text: panel.slotFill && panel.slotFill.nCtx > 0
                          ? Commons.I18n.formatNumber(Math.round(panel.slotFill.fillPercent), 0) + "%"
                          : "--"
                      }
                    }

                    SparklineGraph {
                      width: parent.width
                      height: Commons.Style.space(28)
                      samples: panel.remoteHistoryList
                      valueKey: "contextFillPercent"
                      minValue: 0
                      maxValue: 100
                      gapThresholdMs: Math.max(45000, panel.snapshot.config.pollIdleSec * 2200)
                      lineColor: panel.slotFill && panel.slotFill.fillPercent >= 90 ? panel.warningColor : panel.accentColor
                      fillColor: Commons.Util.alpha(panel.slotFill && panel.slotFill.fillPercent >= 90 ? panel.warningColor : panel.accentColor, 0.2)
                    }
                  }
                }

                // Remote Sparkline 3: Latency ms
                Rectangle {
                  width: (parent.width - Commons.Style.space(12)) / 3
                  radius: Commons.Style.space(4)
                  color: Commons.Style.selectedFill
                  implicitHeight: rLatSparkCol.implicitHeight + Commons.Style.space(10)

                  Column {
                    id: rLatSparkCol
                    anchors.left: parent.left
                    anchors.right: parent.right
                    anchors.top: parent.top
                    anchors.margins: Commons.Style.space(5)
                    spacing: Commons.Style.space(3)

                    Item {
                      width: parent.width
                      height: Commons.Style.space(14)
                      PlainText {
                        anchors.left: parent.left
                        text: panel.strings.t("history.latency")
                        font.pixelSize: Commons.Style.font.caption
                        color: panel.popupSecondary
                      }
                      PlainText {
                        anchors.right: parent.right
                        font.pixelSize: Commons.Style.font.caption
                        font.bold: true
                        color: panel.activeEndpoint && panel.activeEndpoint.latencyMs !== null && panel.activeEndpoint.latencyMs >= 150
                          ? panel.warningColor
                          : panel.popupText
                        text: panel.activeEndpoint && panel.activeEndpoint.latencyMs !== null
                          ? Commons.I18n.formatNumber(panel.activeEndpoint.latencyMs, 0) + "ms"
                          : "--"
                      }
                    }

                    SparklineGraph {
                      width: parent.width
                      height: Commons.Style.space(28)
                      samples: panel.remoteHistoryList
                      valueKey: "latencyMs"
                      minValue: 0
                      autoScaleMax: true
                      gapThresholdMs: Math.max(45000, panel.snapshot.config.pollIdleSec * 2200)
                      lineColor: panel.otherMemColor
                      fillColor: Commons.Util.alpha(panel.otherMemColor, 0.2)
                    }
                  }
                }
              }
            }
          }
        }

        // ==================== MODELS TAB ====================
        Column {
          id: modelsCol
          visible: panel.activeTab === "models"
          width: parent.width
          spacing: Commons.Style.space(7)

          PlainText {
            width: parent.width
            wrapMode: Text.Wrap
            elide: Text.ElideNone
            font.pixelSize: Commons.Style.font.caption
            color: panel.popupSecondary
            text: panel.hasInstalledUnit
              ? panel.strings.t("models.hint")
              : panel.strings.t("models.hintNoLogs")
          }

          Rectangle {
            visible: panel.sortedModels.length === 0
            width: parent.width
            radius: Math.max(Commons.Style.space(6), Commons.Style.cornerRadius)
            color: Commons.Style.normalFill
            border.width: 1
            border.color: Commons.Style.normalBorderColor
            implicitHeight: emptyModelsText.implicitHeight + Commons.Style.space(20)

            PlainText {
              id: emptyModelsText
              anchors.centerIn: parent
              font.pixelSize: Commons.Style.font.bodySmall
              color: panel.popupSecondary
              text: panel.strings.t("models.empty")
            }
          }

          Repeater {
            id: modelRepeater
            model: panel.sortedModels
            delegate: Rectangle {
              id: modelRow
              required property var modelData
              required property int index
              readonly property bool isLoaded: modelRow.modelData.status === "loaded"
              readonly property bool isLoading: modelRow.modelData.status === "loading"
              readonly property bool isSleeping: modelRow.modelData.status === "sleeping"
              readonly property bool isFocused: panel.selectedModelIndex === modelRow.index
              readonly property bool isFav: modelRow.modelData.isFavorite === true

              width: modelsCol.width
              radius: Math.max(Commons.Style.space(6), Commons.Style.cornerRadius)
              color: modelRow.isLoaded
                ? Commons.Style.selectedAccentFill
                : (modelMouse.containsMouse ? Commons.Style.hoverFill : Commons.Style.normalFill)
              border.width: 1
              border.color: modelRow.isFocused
                ? panel.accentColor
                : (modelRow.isLoaded ? Commons.Util.alpha(panel.accentColor, 0.7) : Commons.Style.normalBorderColor)
              implicitHeight: modelRowCol.implicitHeight + Commons.Style.space(14)

              MouseArea {
                id: modelMouse
                anchors.fill: parent
                hoverEnabled: true
                onClicked: {
                  panel.modelIndexSelected(modelRow.index)
                  panel.forceActiveFocus()
                }
              }

              Column {
                id: modelRowCol
                anchors.left: parent.left
                anchors.right: parent.right
                anchors.top: parent.top
                anchors.margins: Commons.Style.space(7)
                spacing: Commons.Style.space(4)

                Item {
                  width: parent.width
                  height: Commons.Style.space(22)

                  // Favorite toggle star
                  Rectangle {
                    id: favBtn
                    anchors.left: parent.left
                    anchors.verticalCenter: parent.verticalCenter
                    width: Commons.Style.space(20)
                    height: Commons.Style.space(20)
                    radius: Commons.Style.space(4)
                    color: favMouse.containsMouse ? Commons.Style.hoverFill : "transparent"

                    PlainText {
                      anchors.centerIn: parent
                      text: modelRow.isFav ? "★" : "☆"
                      font.pixelSize: Commons.Style.font.body
                      color: modelRow.isFav ? panel.warningColor : panel.popupSecondary
                    }

                    MouseArea {
                      id: favMouse
                      anchors.fill: parent
                      hoverEnabled: true
                      enabled: !panel.busyAction
                      cursorShape: Qt.PointingHandCursor
                      onClicked: {
                        panel.modelIndexSelected(modelRow.index)
                        panel.toggleFavoriteRequested(modelRow.modelData.id)
                      }
                    }
                  }

                  PlainText {
                    anchors.left: favBtn.right
                    anchors.leftMargin: Commons.Style.space(4)
                    anchors.right: modelActionBtn.left
                    anchors.rightMargin: Commons.Style.space(8)
                    anchors.verticalCenter: parent.verticalCenter
                    text: modelRow.modelData.displayName
                    font.pixelSize: Commons.Style.font.bodySmall
                    font.bold: modelRow.isLoaded || modelRow.isFocused || modelRow.isFav
                    color: modelRow.isLoaded ? panel.accentColor : panel.popupText
                  }

                  Rectangle {
                    id: modelActionBtn
                    anchors.right: parent.right
                    anchors.verticalCenter: parent.verticalCenter
                    height: Commons.Style.space(22)
                    width: modelBtnText.implicitWidth + Commons.Style.space(12)
                    radius: Math.max(Commons.Style.space(4), Commons.Style.cornerRadius)
                    color: modelBtnMouse.containsMouse
                      ? Commons.Style.selectedAccentFill
                      : Commons.Style.selectedFill
                    border.width: 1
                    border.color: modelRow.isLoaded
                      ? Commons.Util.alpha(panel.urgentColor, 0.7)
                      : Commons.Style.normalBorderColor
                    opacity: panel.busyAction || modelRow.isLoading ? 0.5 : 1

                    PlainText {
                      id: modelBtnText
                      anchors.centerIn: parent
                      font.pixelSize: Commons.Style.font.caption
                      font.bold: true
                      color: modelRow.isLoaded ? panel.urgentColor : panel.popupText
                      text: {
                        if (modelRow.isLoading) return panel.strings.t("state.loading")
                        if (modelRow.isLoaded || modelRow.isSleeping) return panel.strings.t("action.unload")
                        return panel.primaryModel ? panel.strings.t("action.switch") : panel.strings.t("action.load")
                      }
                    }

                    MouseArea {
                      id: modelBtnMouse
                      anchors.fill: parent
                      hoverEnabled: true
                      enabled: !panel.busyAction && !modelRow.isLoading
                      cursorShape: Qt.PointingHandCursor
                      onClicked: {
                        panel.modelIndexSelected(modelRow.index)
                        if (modelRow.isLoaded || modelRow.isSleeping) {
                          panel.unloadModelRequested(modelRow.modelData.id)
                        } else {
                          panel.loadModelRequested(modelRow.modelData.id)
                        }
                      }
                    }
                  }
                }

                // Metadata line: expected/remembered memory, ctx, modalities, source, and cached tok/s
                Item {
                  width: parent.width
                  height: Commons.Style.space(16)

                  PlainText {
                    anchors.left: parent.left
                    anchors.leftMargin: Commons.Style.space(24)
                    anchors.right: speedCacheText.left
                    anchors.rightMargin: Commons.Style.space(6)
                    font.pixelSize: Commons.Style.font.caption
                    color: panel.popupSecondary
                    text: {
                      const bits = []
                      const memLabel = Model.formatModelMemoryLabel(modelRow.modelData)
                      if (memLabel !== "") bits.push(memLabel)
                      if (modelRow.modelData.ctxSize > 0) {
                        bits.push(panel.strings.t("engine.ctxLabel").arg(Model.formatContext(modelRow.modelData.ctxSize)))
                      }
                      if (modelRow.modelData.inputModalities && modelRow.modelData.inputModalities.length > 0) {
                        bits.push(modelRow.modelData.inputModalities.join("/"))
                      }
                      if (modelRow.isSleeping) bits.push(panel.strings.t("state.sleeping"))
                      else if (!modelRow.isLoaded && !modelRow.isLoading) {
                        bits.push(
                          modelRow.modelData.source === "cache"
                            ? panel.strings.t("models.sourceCache")
                            : panel.strings.t("models.sourcePreset")
                        )
                      }
                      return bits.join(" · ")
                    }
                  }

                  PlainText {
                    id: speedCacheText
                    anchors.right: parent.right
                    font.pixelSize: Commons.Style.font.caption
                    font.bold: modelRow.modelData.cachedSpeed !== null
                    color: modelRow.isLoaded ? panel.accentColor : panel.popupSecondary
                    text: {
                      const cs = modelRow.modelData.cachedSpeed
                      if (!cs) return ""
                      if (cs.avgGenTokPerSec !== null) {
                        return panel.strings.t("models.cachedSpeed").arg(Model.formatTokPerSec(cs.avgGenTokPerSec))
                      }
                      if (cs.lastGenTokPerSec !== null) {
                        return panel.strings.t("models.lastSpeed").arg(Model.formatTokPerSec(cs.lastGenTokPerSec))
                      }
                      return ""
                    }
                  }
                }
              }
            }
          }
        }

        // ==================== PROCESSES & SERVICE TAB ====================
        Column {
          id: procsCol
          visible: panel.activeTab === "processes"
          width: parent.width
          spacing: Commons.Style.space(8)

          Rectangle {
            visible: panel.processList.length === 0
            width: parent.width
            radius: Math.max(Commons.Style.space(6), Commons.Style.cornerRadius)
            color: Commons.Style.normalFill
            border.width: 1
            border.color: Commons.Style.normalBorderColor
            implicitHeight: emptyProcsText.implicitHeight + Commons.Style.space(20)

            PlainText {
              id: emptyProcsText
              anchors.centerIn: parent
              font.pixelSize: Commons.Style.font.bodySmall
              color: panel.popupSecondary
              text: panel.strings.t("procs.empty")
            }
          }

          Repeater {
            model: panel.processList
            delegate: Rectangle {
              id: procCard
              required property var modelData
              width: procsCol.width
              radius: Math.max(Commons.Style.space(6), Commons.Style.cornerRadius)
              color: Commons.Style.normalFill
              border.width: 1
              border.color: procCard.modelData.isStray
                ? Commons.Util.alpha(panel.warningColor, 0.7)
                : Commons.Style.normalBorderColor
              implicitHeight: procCardCol.implicitHeight + Commons.Style.space(14)

              Column {
                id: procCardCol
                anchors.left: parent.left
                anchors.right: parent.right
                anchors.top: parent.top
                anchors.margins: Commons.Style.space(7)
                spacing: Commons.Style.space(4)

                Item {
                  width: parent.width
                  height: Commons.Style.space(20)

                  Row {
                    anchors.left: parent.left
                    anchors.verticalCenter: parent.verticalCenter
                    spacing: Commons.Style.space(6)

                    PlainText {
                      text: procCard.modelData.name + " (#" + procCard.modelData.pid + ")"
                      font.pixelSize: Commons.Style.font.bodySmall
                      font.bold: true
                    }

                    Rectangle {
                      visible: procCard.modelData.childCount > 0
                      radius: Commons.Style.space(4)
                      color: Commons.Style.selectedFill
                      implicitWidth: workerLabel.implicitWidth + Commons.Style.space(8)
                      implicitHeight: workerLabel.implicitHeight + Commons.Style.space(2)
                      anchors.verticalCenter: parent.verticalCenter

                      PlainText {
                        id: workerLabel
                        anchors.centerIn: parent
                        font.pixelSize: Commons.Style.font.caption
                        color: panel.popupSecondary
                        text: panel.strings.tn("procs.workers", procCard.modelData.childCount)
                          .arg(Commons.I18n.formatNumber(procCard.modelData.childCount, 0))
                      }
                    }

                    Rectangle {
                      visible: procCard.modelData.isStray
                      radius: Commons.Style.space(4)
                      color: Commons.Util.alpha(panel.warningColor, 0.2)
                      implicitWidth: strayLabel.implicitWidth + Commons.Style.space(8)
                      implicitHeight: strayLabel.implicitHeight + Commons.Style.space(2)
                      anchors.verticalCenter: parent.verticalCenter

                      PlainText {
                        id: strayLabel
                        anchors.centerIn: parent
                        font.pixelSize: Commons.Style.font.caption
                        font.bold: true
                        color: panel.warningColor
                        text: panel.strings.t("procs.strayBadge")
                      }
                    }
                  }

                  PlainText {
                    anchors.right: parent.right
                    anchors.verticalCenter: parent.verticalCenter
                    font.pixelSize: Commons.Style.font.caption
                    font.bold: true
                    text: panel.strings.t("procs.memSummary")
                      .arg(Model.formatBytes(procCard.modelData.gpuBytes))
                      .arg(Model.formatBytes(procCard.modelData.rssAnonBytes))
                  }
                }

                PlainText {
                  visible: procCard.modelData.gttBytes > 0
                  width: parent.width
                  font.pixelSize: Commons.Style.font.caption
                  color: panel.popupSecondary
                  text: panel.strings.t("procs.vramGtt")
                    .arg(Model.formatBytes(procCard.modelData.vramBytes))
                    .arg(Model.formatBytes(procCard.modelData.gttBytes))
                }

                PlainText {
                  width: parent.width
                  wrapMode: Text.WrapAtWordBoundaryOrAnywhere
                  elide: Text.ElideNone
                  font.pixelSize: Commons.Style.font.caption
                  color: panel.popupSecondary
                  text: procCard.modelData.command
                }
              }
            }
          }

          // Service & diagnostic tools card
          Rectangle {
            width: parent.width
            radius: Math.max(Commons.Style.space(6), Commons.Style.cornerRadius)
            color: Commons.Style.normalFill
            border.width: 1
            border.color: Commons.Style.normalBorderColor
            implicitHeight: svcCol.implicitHeight + Commons.Style.space(16)

            Column {
              id: svcCol
              anchors.left: parent.left
              anchors.right: parent.right
              anchors.top: parent.top
              anchors.margins: Commons.Style.space(8)
              spacing: Commons.Style.space(6)

              PlainText {
                width: parent.width
                text: panel.strings.t("procs.serviceTitle")
                font.pixelSize: Commons.Style.font.bodySmall
                font.bold: true
              }

              PlainText {
                visible: panel.hasInstalledUnit
                width: parent.width
                font.pixelSize: Commons.Style.font.caption
                color: panel.popupSecondary
                text: panel.activeEndpoint
                  ? panel.strings.t("procs.unitLabel")
                      .arg(panel.activeEndpoint.systemdUnit)
                      .arg(panel.activeEndpoint.systemdState || "unknown")
                  : ""
              }

              Flow {
                width: parent.width
                spacing: Commons.Style.space(6)

                Repeater {
                  model: {
                    const btns = []
                    if (panel.hasInstalledUnit) {
                      btns.push({ id: "start", label: panel.strings.t("action.startUnit") })
                      btns.push({ id: "stop", label: panel.strings.t("action.stopUnit") })
                      btns.push({ id: "restart", label: panel.strings.t("action.restartUnit") })
                      btns.push({ id: "logs", label: panel.strings.t("action.logs") })
                    }
                    if (panel.snapshot.config.showBtop) {
                      btns.push({ id: "btop", label: panel.strings.t("action.btop") })
                    }
                    if (panel.snapshot.config.showAmdgpuTop && panel.snapshot.gpu.vendor === "amd") {
                      btns.push({ id: "amdgpu_top", label: panel.strings.t("action.amdgpuTop") })
                    }
                    btns.push({ id: "config", label: panel.strings.t("action.openConfig") })
                    return btns
                  }

                  delegate: Rectangle {
                    id: svcBtn
                    required property var modelData
                    height: Commons.Style.space(26)
                    width: svcBtnText.implicitWidth + Commons.Style.space(14)
                    radius: Math.max(Commons.Style.space(4), Commons.Style.cornerRadius)
                    color: svcBtnMouse.containsMouse ? Commons.Style.hoverFill : Commons.Style.selectedFill
                    border.width: 1
                    border.color: Commons.Style.normalBorderColor

                    PlainText {
                      id: svcBtnText
                      anchors.centerIn: parent
                      font.pixelSize: Commons.Style.font.caption
                      font.bold: true
                      text: svcBtn.modelData.label
                    }

                    MouseArea {
                      id: svcBtnMouse
                      anchors.fill: parent
                      hoverEnabled: true
                      cursorShape: Qt.PointingHandCursor
                      onClicked: {
                        const actionId = svcBtn.modelData.id
                        if (actionId === "start" || actionId === "stop" || actionId === "restart") {
                          panel.serviceOpRequested(actionId)
                        } else if (actionId === "logs") {
                          panel.openLogsRequested()
                        } else if (actionId === "btop" || actionId === "amdgpu_top") {
                          panel.openToolRequested(actionId)
                        } else if (actionId === "config") {
                          panel.openConfigRequested()
                        }
                      }
                    }
                  }
                }
              }
            }
          }
        }
      }
    }

    // ── Action / warning / error notice ──
    PlainText {
      visible: panel.actionNotice !== "" || panel.snapshot.warning !== "" || panel.snapshot.error !== ""
      width: parent.width
      wrapMode: Text.Wrap
      elide: Text.ElideNone
      font.pixelSize: Commons.Style.font.caption
      color: (panel.actionNotice !== "" && panel.actionNoticeIsError) || panel.snapshot.error !== ""
        ? panel.urgentColor
        : (panel.snapshot.warning !== "" ? panel.warningColor : panel.accentColor)
      text: panel.actionNotice !== ""
        ? panel.actionNotice
        : (panel.snapshot.error !== "" ? panel.snapshot.error : panel.snapshot.warning)
    }

    // ── Footer (steady Updated timestamp without flashing on routine polls) ──
    Item {
      width: parent.width
      height: Commons.Style.space(16)

      PlainText {
        anchors.left: parent.left
        font.pixelSize: Commons.Style.font.caption
        color: panel.popupSecondary
        text: panel.snapshot.fetchedAtMs > 0
          ? panel.strings.t("footer.updated").arg(panel.formatUpdatedTime(panel.snapshot.fetchedAtMs))
          : (panel.refreshing ? panel.strings.t("footer.loading") : "")
      }

      PlainText {
        anchors.right: parent.right
        font.pixelSize: Commons.Style.font.caption
        color: panel.popupSecondary
        text: panel.strings.t("footer.pollEvery").arg(Commons.I18n.formatNumber(panel.pollIntervalSec, 0))
      }
    }
  }
}
