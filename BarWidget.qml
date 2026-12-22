pragma ComponentBehavior: Bound

import QtQuick
import Quickshell
import Quickshell.Io
import qs.Commons as Commons
import qs.Ui as Ui
import "Model.js" as Model

Ui.BarWidget {
  id: root
  moduleName: "io.github.majjhima.local-ai-monitor"

  Commons.Translations {
    id: translations
    directory: Qt.resolvedUrl("i18n")
  }

  // Preview overrides for `omarchy agent look plugin --set ...` and scripts/preview.sh
  property string previewState: ""
  property string previewTab: ""
  property bool previewOpen: false
  property bool previewShowMetrics: false

  // ---------------------------------------------------------------- state

  readonly property string collectorPath: Qt.resolvedUrl("dist/collect.mjs").toString().replace(/^file:\/\//, "")
  readonly property string configFilePath: {
    const xdg = String(Quickshell.env("XDG_CONFIG_HOME") || "").trim()
    const base = xdg !== "" ? xdg : (String(Quickshell.env("HOME") || "") + "/.config")
    return base + "/omarchy-local-ai-monitor/config.json"
  }
  readonly property int maxOutputBytes: 512 * 1024

  property var liveSnapshot: Model.emptySnapshot()
  property bool refreshing: false
  property bool busyAction: false
  property bool popupOpen: false
  property string activeTab: "overview"
  property string selectedEndpointId: ""
  property int selectedModelIndex: 0
  property string actionNotice: ""
  property bool actionNoticeIsError: false
  property var pendingActionArgs: null

  readonly property var snapshot: root.previewState !== ""
    ? Model.buildPreviewSnapshot(root.previewState)
    : root.liveSnapshot
  readonly property var cfg: snapshot && snapshot.config ? snapshot.config : Model.defaultPublicConfig()

  readonly property var activeEndpoint: Model.selectEndpoint(snapshot.endpoints, root.selectedEndpointId)
  readonly property var primaryModel: Model.selectPrimaryModel(root.activeEndpoint)
  readonly property var gpuBreakdown: Model.computeGpuBreakdown(snapshot.gpu)
  readonly property var ramBreakdown: Model.computeRamBreakdown(snapshot.system, snapshot.gpu)
  readonly property var slotFill: Model.computeMaxSlotFill(root.activeEndpoint)
  readonly property var pressure: Model.evaluatePressure(snapshot)
  readonly property string severity: Model.evaluateSeverity(snapshot, root.selectedEndpointId)

  readonly property bool sessionLocked: !!root.bar && root.bar.sessionLocked === true
  readonly property bool barActive: root.visible && !root.underFullscreen
    && (!root.bar || (!root.bar.barHidden && !root.sessionLocked))
  readonly property bool opened: root.popupOpen || root.previewOpen

  readonly property string effectivePollTier: Model.computePollTier(
    root.snapshot,
    root.opened,
    root.selectedEndpointId
  )
  readonly property int pollIntervalSec: Model.computeRecommendedPollSec(
    root.snapshot,
    root.opened,
    root.selectedEndpointId
  )

  readonly property string barLabel: Model.formatBarLabel(root.snapshot, {
    selectedEndpointId: root.selectedEndpointId,
    showBarSpeed: root.previewShowMetrics || root.cfg.showBarSpeed,
    showBarGpuMem: root.previewShowMetrics || root.cfg.showBarGpuMem,
    showBarContext: root.previewShowMetrics || root.cfg.showBarContext,
    showBarModel: root.cfg.showBarModel,
    loading: root.refreshing
  })

  readonly property string tooltipSummary: Model.buildTooltipText(root.snapshot, {
    selectedEndpointId: root.selectedEndpointId
  })

  readonly property real contentAlignX: root.vertical ? 0
    : (root.fixedEdge === "end" ? Math.max(0, root.width - button.implicitWidth)
      : (root.fixedEdge === "center" ? Math.max(0, (root.width - button.implicitWidth) / 2) : 0))

  implicitWidth: button.implicitWidth
  implicitHeight: button.implicitHeight

  function open() {
    if (root.sessionLocked) return
    root.popupOpen = true
  }

  function close() {
    root.popupOpen = false
    root.previewOpen = false
  }

  function toggle() {
    if (root.opened) root.close()
    else root.open()
  }

  function selectTab(tabId) {
    if (tabId === "overview" || tabId === "models" || tabId === "processes") {
      root.activeTab = tabId
    }
  }

  function selectEndpoint(endpointId) {
    root.selectedEndpointId = String(endpointId || "")
    root.selectedModelIndex = 0
  }

  function setNotice(msg, isErr) {
    root.actionNotice = Model.sanitizePlainText(msg, 180)
    root.actionNoticeIsError = !!isErr
    noticeClearTimer.restart()
  }

  function refresh() {
    if (root.previewState !== "") return
    if (root.busyAction || actionProc.running || collectProc.running) return
    root.refreshing = true
    collectProc.command = ["node", root.collectorPath, "--mode=" + root.effectivePollTier]
    collectProc.running = true
    collectTimeout.restart()
  }

  function startActionProcess(args) {
    actionProc.command = ["node", root.collectorPath].concat(args)
    actionProc.running = true
    actionTimeout.restart()
  }

  // Strictly serialize actions against background polling so no in-flight
  // /metrics?model= or /slots?model= probe can trigger --models-autoload during unload/switch.
  function runAction(args) {
    if (root.previewState !== "") return
    if (root.busyAction || actionProc.running) return
    root.busyAction = true
    if (collectProc.running) {
      collectTimeout.stop()
      collectProc.running = false
      root.refreshing = false
      root.pendingActionArgs = args
      actionDelayTimer.restart()
      return
    }
    root.startActionProcess(args)
  }

  function loadModel(modelId) {
    const ep = root.activeEndpoint
    if (!ep || !modelId) return
    root.runAction(["--action=load", "--endpoint=" + ep.id, "--model=" + modelId])
  }

  function unloadModel(modelId) {
    const ep = root.activeEndpoint
    if (!ep) return
    const args = ["--action=unload", "--endpoint=" + ep.id]
    if (modelId && modelId !== "") args.push("--model=" + modelId)
    root.runAction(args)
  }

  function toggleFavorite(modelId) {
    const ep = root.activeEndpoint
    if (!ep || !modelId) return
    root.runAction(["--action=toggle-favorite", "--endpoint=" + ep.id, "--model=" + modelId])
  }

  function serviceOp(op) {
    const ep = root.activeEndpoint
    if (!ep || !ep.isLocal || ep.systemdUnit === "") return
    root.runAction(["--action=service", "--endpoint=" + ep.id, "--op=" + op])
  }

  function openConfigInEditor() {
    if (!root.bar) return
    root.close()
    root.bar.run(
      "node " + Commons.Util.shellQuote(root.collectorPath)
        + " --init-config >/dev/null && omarchy-launch-editor "
        + Commons.Util.shellQuote(root.configFilePath)
    )
  }

  function launchInTerminal(innerCommand) {
    if (!root.bar) return
    const term = String(root.cfg.terminalCommand || "xdg-terminal-exec").trim()
    if (!/^[A-Za-z0-9._\/-]+$/.test(term)) return
    root.close()
    root.bar.run(Commons.Util.shellQuote(term) + " " + innerCommand)
  }

  function openLogs() {
    const ep = root.activeEndpoint
    if (!ep || !ep.isLocal || ep.systemdUnit === "") return
    if (!/^[A-Za-z0-9@._:-]+\.service$/.test(ep.systemdUnit)) return
    const scopeFlag = ep.systemdScope === "user" ? "--user " : ""
    root.launchInTerminal(
      "journalctl " + scopeFlag + "-u " + Commons.Util.shellQuote(ep.systemdUnit) + " -n 100 -f"
    )
  }

  function openTool(toolName) {
    if (toolName !== "btop" && toolName !== "amdgpu_top") return
    root.launchInTerminal(Commons.Util.shellQuote(toolName))
  }

  function applyCollectorOutput(rawText) {
    collectTimeout.stop()
    if (root.busyAction) return
    const text = String(rawText || "").trim()
    if (text === "" || text.length > root.maxOutputBytes) {
      root.liveSnapshot = Model.normalizeSnapshot({
        ok: false,
        fetchedAtMs: Date.now(),
        error: text === "" ? "Empty response from collector" : "Collector response exceeded size cap"
      })
      return
    }
    try {
      const parsed = JSON.parse(text)
      root.liveSnapshot = Model.normalizeSnapshot(parsed)
    } catch (e) {
      root.liveSnapshot = Model.normalizeSnapshot({
        ok: false,
        fetchedAtMs: Date.now(),
        error: "Malformed JSON from collector"
      })
    }
  }

  function applyActionOutput(rawText) {
    actionTimeout.stop()
    const text = String(rawText || "").trim()
    let ok = false
    let message = "Action completed"
    try {
      const parsed = JSON.parse(text)
      ok = parsed && parsed.ok === true
      message = parsed && parsed.message ? String(parsed.message) : (ok ? "Done" : "Action failed")
    } catch (e) {
      ok = false
      message = text !== "" ? text : "Action failed"
    }
    root.busyAction = false
    root.setNotice(message, !ok)
    root.refresh()
  }

  onSessionLockedChanged: {
    if (root.sessionLocked && root.popupOpen) root.popupOpen = false
  }

  onBarActiveChanged: {
    if (root.barActive && root.previewState === "" && root.liveSnapshot.fetchedAtMs === 0) {
      root.refresh()
    }
  }

  onPopupOpenChanged: {
    if (root.popupOpen && root.previewState === "") {
      root.refresh()
    }
  }

  onPreviewTabChanged: {
    if (root.previewTab === "overview" || root.previewTab === "models" || root.previewTab === "processes") {
      root.activeTab = root.previewTab
    }
  }

  Component.onCompleted: {
    if (root.previewTab !== "") {
      root.activeTab = root.previewTab
    }
    if (root.previewState === "" && root.barActive) {
      root.refresh()
    }
  }

  // ---------------------------------------------------------------- config watch, processes & timers

  // Watch config.json for saves without ever loading secret text into QML memory.
  FileView {
    id: configWatcher
    path: root.configFilePath
    watchChanges: true
    preload: false
    printErrors: false
    onFileChanged: {
      configWatcher.reload()
      root.refresh()
    }
  }

  Process {
    id: collectProc
    running: false
    command: ["node", root.collectorPath, "--mode=active"]

    stdout: StdioCollector {
      waitForEnd: true
      onStreamFinished: root.applyCollectorOutput(text)
    }

    stderr: StdioCollector {
      waitForEnd: true
      onStreamFinished: {
        if (text && text.trim() !== "") {
          console.warn("local-ai-monitor", Model.sanitizePlainText(text, 160))
        }
      }
    }

    onExited: {
      collectTimeout.stop()
      root.refreshing = false
    }
  }

  Timer {
    id: collectTimeout
    interval: 15000
    repeat: false
    onTriggered: {
      if (collectProc.running) {
        collectProc.running = false
        root.refreshing = false
        root.liveSnapshot = Model.normalizeSnapshot({
          ok: false,
          fetchedAtMs: Date.now(),
          error: "Collector timed out after 15s"
        })
      }
    }
  }

  Timer {
    id: actionDelayTimer
    interval: 160
    repeat: false
    onTriggered: {
      const args = root.pendingActionArgs
      root.pendingActionArgs = null
      if (args) root.startActionProcess(args)
      else root.busyAction = false
    }
  }

  Process {
    id: actionProc
    running: false
    command: ["node", root.collectorPath]

    stdout: StdioCollector {
      waitForEnd: true
      onStreamFinished: root.applyActionOutput(text)
    }

    stderr: StdioCollector {
      waitForEnd: true
      onStreamFinished: {
        if (text && text.trim() !== "") {
          console.warn("local-ai-monitor-action", Model.sanitizePlainText(text, 160))
        }
      }
    }

    onExited: {
      actionTimeout.stop()
      root.busyAction = false
    }
  }

  Timer {
    id: actionTimeout
    interval: 30000
    repeat: false
    onTriggered: {
      if (actionProc.running) {
        actionProc.running = false
        root.busyAction = false
        root.setNotice("Action timed out after 30s", true)
      }
    }
  }

  Timer {
    id: noticeClearTimer
    interval: 6000
    repeat: false
    onTriggered: {
      root.actionNotice = ""
      root.actionNoticeIsError = false
    }
  }

  Timer {
    id: pollTimer
    interval: Math.max(1000, root.pollIntervalSec * 1000)
    repeat: true
    running: root.cfg.autoRefresh && root.barActive && root.previewState === "" && !root.busyAction
    onTriggered: root.refresh()
  }

  // ---------------------------------------------------------------- bar trigger

  Ui.BarIconButton {
    id: button
    x: root.contentAlignX
    y: 0
    height: root.vertical ? implicitHeight : root.barSize
    width: root.vertical ? root.barSize : implicitWidth
    bar: root.bar
    iconComponent: Component {
      AiMonitorIcon {
        iconSize: Commons.Style.bar.iconCanvas
        iconColor: button.active && button.useActiveColor
          ? button.activeColor
          : (root.severity === "active" ? Commons.Color.accent : button.foreground)
      }
    }
    labelText: root.vertical ? "" : root.barLabel
    slotSize: (root.vertical || root.barLabel === "") ? Commons.Style.bar.iconSlot : Commons.Style.bar.statusSlot
    active: root.severity === "urgent" || root.severity === "error"
    dimmed: root.severity === "warn" && !root.opened
    tooltipText: root.opened ? "" : Model.sanitizePlainText(root.tooltipSummary, 280)

    onPressed: function(mouseButton) {
      if (mouseButton === Qt.MiddleButton) root.refresh()
      else if (mouseButton === Qt.LeftButton) root.toggle()
    }
  }

  // ---------------------------------------------------------------- popup card

  Ui.PopupCard {
    id: popup
    anchorItem: root
    bar: root.bar
    owner: root
    open: root.opened
    contentWidth: popup.fittedContentWidth(Commons.Style.space(416))
    contentHeight: popup.fittedContentHeight(Math.min(contentCol.implicitHeight, Commons.Style.space(780)))

    PopupContent {
      id: contentCol
      width: parent.width
      focus: root.opened
      strings: translations
      snapshot: root.snapshot
      activeEndpoint: root.activeEndpoint
      primaryModel: root.primaryModel
      gpuBreakdown: root.gpuBreakdown
      ramBreakdown: root.ramBreakdown
      slotFill: root.slotFill
      pressure: root.pressure
      severity: root.severity
      refreshing: root.refreshing
      busyAction: root.busyAction
      activeTab: root.activeTab
      selectedModelIndex: root.selectedModelIndex
      actionNotice: root.actionNotice
      actionNoticeIsError: root.actionNoticeIsError
      pollIntervalSec: root.pollIntervalSec

      onTabSelected: function(tabId) { root.selectTab(tabId) }
      onEndpointSelected: function(epId) { root.selectEndpoint(epId) }
      onModelIndexSelected: function(idx) { root.selectedModelIndex = idx }
      onRefreshRequested: root.refresh()
      onOpenConfigRequested: root.openConfigInEditor()
      onLoadModelRequested: function(modelId) { root.loadModel(modelId) }
      onUnloadModelRequested: function(modelId) { root.unloadModel(modelId) }
      onToggleFavoriteRequested: function(modelId) { root.toggleFavorite(modelId) }
      onServiceOpRequested: function(op) { root.serviceOp(op) }
      onOpenLogsRequested: root.openLogs()
      onOpenToolRequested: function(toolName) { root.openTool(toolName) }
      onCloseRequested: root.close()
    }
  }
}
