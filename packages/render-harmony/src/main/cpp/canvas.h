#pragma once
#include <native_drawing/drawing_brush.h>
#include <native_drawing/drawing_canvas.h>
#include <native_drawing/drawing_path.h>
#include <native_drawing/drawing_pen.h>
#include <native_drawing/drawing_rect.h>
#include <arkui/native_node.h>
#include <cmath>
#include <vector>

namespace anseronui {
struct CanvasPicture {
  float density;
  std::vector<double> commands;

  static bool valid(const std::vector<double>& values) {
    constexpr size_t lengths[] = {1,3,3,1,2,3,7,5,6,7};
    for (auto v : values) if (!std::isfinite(v) || std::abs(v)>4294967295.) return false;
    for (size_t i=0; i<values.size();) {
      double op=values[i];
      if (op<0 || op>9 || std::floor(op)!=op) return false;
      i+=lengths[static_cast<int>(op)];
      if (i>values.size() || ((op==5 || op==9) && values[i-1]<=0)) return false;
    }
    return true;
  }

  static void draw(ArkUI_NodeCustomEvent* event) {
    auto* picture=static_cast<CanvasPicture*>(OH_ArkUI_NodeCustomEvent_GetUserData(event));
    auto* context=OH_ArkUI_NodeCustomEvent_GetDrawContextInDraw(event);
    if (!context || !picture) return;
    auto* canvas=static_cast<OH_Drawing_Canvas*>(OH_ArkUI_DrawContext_GetCanvas(context));
    if (canvas) picture->paint(canvas);
  }

  static uint32_t argb(double value) {
    auto rgba=static_cast<uint32_t>(static_cast<int64_t>(value));
    return (rgba>>8) | (rgba<<24);
  }

  void paint(OH_Drawing_Canvas* canvas) const {
    auto* path=OH_Drawing_PathCreate();
    auto* pen=OH_Drawing_PenCreate();
    auto* brush=OH_Drawing_BrushCreate();
    if (path && pen && brush) {
      OH_Drawing_CanvasSaveLayer(canvas,nullptr,nullptr);
      OH_Drawing_CanvasScale(canvas,density,density);
      OH_Drawing_PenSetAntiAlias(pen,true);
      OH_Drawing_PenSetMiterLimit(pen,10);
      OH_Drawing_BrushSetAntiAlias(brush,true);
      for (size_t i=0; i<commands.size();) {
        int op=static_cast<int>(commands[i++]);
        const double* p=commands.data()+i;
        switch (op) {
          case 0: OH_Drawing_PathReset(path); break;
          case 1: OH_Drawing_PathMoveTo(path,p[0],p[1]); i+=2; break;
          case 2: OH_Drawing_PathLineTo(path,p[0],p[1]); i+=2; break;
          case 3: OH_Drawing_PathClose(path); break;
          case 6: OH_Drawing_PathCubicTo(path,p[0],p[1],p[2],p[3],p[4],p[5]); i+=6; break;
          default: {
            const bool stroke=op==5 || op==9;
            const bool rectangle=op>=7;
            const double* style=p+(rectangle ? 4 : 0);
            if (stroke) {
              OH_Drawing_PenSetColor(pen,argb(style[0]));
              OH_Drawing_PenSetWidth(pen,style[1]);
              OH_Drawing_CanvasAttachPen(canvas,pen);
            } else {
              OH_Drawing_BrushSetBlendMode(brush,op==7 ? BLEND_MODE_CLEAR : BLEND_MODE_SRC_OVER);
              OH_Drawing_BrushSetColor(brush,op==7 ? 0xff000000u : argb(style[0]));
              OH_Drawing_CanvasAttachBrush(canvas,brush);
            }
            if (rectangle) {
              auto* rect=OH_Drawing_RectCreate(p[0],p[1],p[0]+p[2],p[1]+p[3]);
              if (rect) { OH_Drawing_CanvasDrawRect(canvas,rect); OH_Drawing_RectDestroy(rect); }
              i+=4;
            } else OH_Drawing_CanvasDrawPath(canvas,path);
            if (stroke) OH_Drawing_CanvasDetachPen(canvas);
            else OH_Drawing_CanvasDetachBrush(canvas);
            i+=stroke ? 2 : op==7 ? 0 : 1;
          }
        }
      }
      OH_Drawing_CanvasRestore(canvas);
    }
    if (path) OH_Drawing_PathDestroy(path);
    if (brush) OH_Drawing_BrushDestroy(brush);
    if (pen) OH_Drawing_PenDestroy(pen);
  }
};
}
