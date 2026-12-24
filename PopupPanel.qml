pragma ComponentBehavior: Bound

import QtQuick
import qs.Commons as Commons
import qs.Ui as Ui

Ui.KeyboardPanel {
  id: popup

  property var widget: null

  anchorItem: popup.widget
  bar: popup.widget ? popup.widget.bar : null
  owner: popup.widget
  open: popup.widget ? popup.widget.opened : false
  centerOnBar: false
  focusTarget: contentCol
  contentWidth: popup.fittedContentWidth(Commons.Style.space(480))
  contentHeight: popup.fittedContentHeight(Math.min(contentCol.implicitHeight, Commons.Style.space(860)))

  onFocusPrimedChanged: {
    if (popup.open && popup.focusPrimed) contentCol.forceActiveFocus()
  }

  PopupContent {
    id: contentCol
    width: parent.width
    focus: true
    strings: popup.widget ? popup.widget.translations : null
    snapshot: popup.widget ? popup.widget.snapshot : null
    activeEndpoint: popup.widget ? popup.widget.activeEndpoint : null
    primaryModel: popup.widget ? popup.widget.primaryModel : null
    gpuBreakdown: popup.widget ? popup.widget.gpuBreakdown : null
    ramBreakdown: popup.widget ? popup.widget.ramBreakdown : null
    slotFill: popup.widget ? popup.widget.slotFill : null
    pressure: popup.widget ? popup.widget.pressure : null
    severity: popup.widget ? popup.widget.severity : "ok"
    refreshing: popup.widget ? popup.widget.refreshing : false
    busyAction: popup.widget ? popup.widget.busyAction : false
    activeTab: popup.widget ? popup.widget.activeTab : "overview"
    selectedModelIndex: popup.widget ? popup.widget.selectedModelIndex : 0
    actionNotice: popup.widget ? popup.widget.actionNotice : ""
    actionNoticeIsError: popup.widget ? popup.widget.actionNoticeIsError : false
    pollIntervalSec: popup.widget ? popup.widget.pollIntervalSec : 10

    onTabSelected: function(tabId) { if (popup.widget) popup.widget.selectTab(tabId) }
    onEndpointSelected: function(epId) { if (popup.widget) popup.widget.selectEndpoint(epId) }
    onModelIndexSelected: function(idx) { if (popup.widget) popup.widget.selectedModelIndex = idx }
    onRefreshRequested: if (popup.widget) popup.widget.refresh()
    onOpenConfigRequested: if (popup.widget) popup.widget.openConfigInEditor()
    onLoadModelRequested: function(modelId) { if (popup.widget) popup.widget.loadModel(modelId) }
    onUnloadModelRequested: function(modelId) { if (popup.widget) popup.widget.unloadModel(modelId) }
    onToggleFavoriteRequested: function(modelId) { if (popup.widget) popup.widget.toggleFavorite(modelId) }
    onServiceOpRequested: function(op) { if (popup.widget) popup.widget.serviceOp(op) }
    onOpenLogsRequested: if (popup.widget) popup.widget.openLogs()
    onOpenToolRequested: function(toolName) { if (popup.widget) popup.widget.openTool(toolName) }
    onCloseRequested: if (popup.widget) popup.widget.close()
  }
}
