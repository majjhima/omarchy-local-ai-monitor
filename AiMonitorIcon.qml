import QtQuick
import QtQuick.Shapes
import qs.Commons as Commons

// Monochrome vector AI compute-chip icon (24x24 viewBox):
// rounded processor frame with perimeter pins and a centered 4-point neural spark.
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

  // Chip outline (outer rounded rect minus inner cavity) + pins
  ShapePath {
    strokeColor: "transparent"
    strokeWidth: 0
    fillColor: root.iconColor
    fillRule: ShapePath.OddEvenFill

    PathSvg {
      path: "M 7,5 L 17,5 Q 19,5 19,7 L 19,17 Q 19,19 17,19 L 7,19 Q 5,19 5,17 L 5,7 Q 5,5 7,5 Z "
        + "M 7.8,7.2 L 16.2,7.2 Q 16.8,7.2 16.8,7.8 L 16.8,16.2 Q 16.8,16.8 16.2,16.8 L 7.8,16.8 Q 7.2,16.8 7.2,16.2 L 7.2,7.8 Q 7.2,7.2 7.8,7.2 Z "
        + "M 8.5,1.8 L 10.3,1.8 L 10.3,4.2 L 8.5,4.2 Z "
        + "M 13.7,1.8 L 15.5,1.8 L 15.5,4.2 L 13.7,4.2 Z "
        + "M 8.5,19.8 L 10.3,19.8 L 10.3,22.2 L 8.5,22.2 Z "
        + "M 13.7,19.8 L 15.5,19.8 L 15.5,22.2 L 13.7,22.2 Z "
        + "M 1.8,8.5 L 4.2,8.5 L 4.2,10.3 L 1.8,10.3 Z "
        + "M 1.8,13.7 L 4.2,13.7 L 4.2,15.5 L 1.8,15.5 Z "
        + "M 19.8,8.5 L 22.2,8.5 L 22.2,10.3 L 19.8,10.3 Z "
        + "M 19.8,13.7 L 22.2,13.7 L 22.2,15.5 L 19.8,15.5 Z "
        + "M 12,8.2 L 13.1,10.9 L 15.8,12 L 13.1,13.1 L 12,15.8 L 10.9,13.1 L 8.2,12 L 10.9,10.9 Z"
    }
  }

  transform: Scale {
    xScale: root.width / 24.0
    yScale: root.height / 24.0
  }
}
