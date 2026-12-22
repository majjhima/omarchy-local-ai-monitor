import QtQuick
import QtQuick.Shapes
import qs.Commons as Commons

// Monochrome vector AI compute-chip icon (24x24 viewBox):
// clean square chip outline with perimeter pins and bold centered 4-point AI spark.
Shape {
  id: root

  property color iconColor: Commons.Color.foreground
  property real iconSize: 16

  width: iconSize
  height: iconSize
  implicitWidth: iconSize
  implicitHeight: iconSize
  antialiasing: true
  smooth: true

  ShapePath {
    strokeColor: "transparent"
    strokeWidth: 0
    fillColor: root.iconColor
    fillRule: ShapePath.OddEvenFill

    PathSvg {
      path: "M 6.5,4.8 L 17.5,4.8 Q 19.2,4.8 19.2,6.5 L 19.2,17.5 Q 19.2,19.2 17.5,19.2 L 6.5,19.2 Q 4.8,19.2 4.8,17.5 L 4.8,6.5 Q 4.8,4.8 6.5,4.8 Z "
        + "M 7.2,6.6 L 16.8,6.6 Q 17.4,6.6 17.4,7.2 L 17.4,16.8 Q 17.4,17.4 16.8,17.4 L 7.2,17.4 Q 6.6,17.4 6.6,16.8 L 6.6,7.2 Q 6.6,6.6 7.2,6.6 Z "
        + "M 8.2,1.6 L 10.2,1.6 L 10.2,4.0 L 8.2,4.0 Z "
        + "M 13.8,1.6 L 15.8,1.6 L 15.8,4.0 L 13.8,4.0 Z "
        + "M 8.2,20.0 L 10.2,20.0 L 10.2,22.4 L 8.2,22.4 Z "
        + "M 13.8,20.0 L 15.8,20.0 L 15.8,22.4 L 13.8,22.4 Z "
        + "M 1.6,8.2 L 4.0,8.2 L 4.0,10.2 L 1.6,10.2 Z "
        + "M 1.6,13.8 L 4.0,13.8 L 4.0,15.8 L 1.6,15.8 Z "
        + "M 20.0,8.2 L 22.4,8.2 L 22.4,10.2 L 20.0,10.2 Z "
        + "M 20.0,13.8 L 22.4,13.8 L 22.4,15.8 L 20.0,15.8 Z "
        + "M 12,7.6 L 13.4,10.6 L 16.4,12 L 13.4,13.4 L 12,16.4 L 10.6,13.4 L 7.6,12 L 10.6,10.6 Z"
    }
  }

  transform: Scale {
    xScale: root.width / 24.0
    yScale: root.height / 24.0
  }
}
