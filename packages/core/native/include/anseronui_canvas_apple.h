#pragma once
#include <CoreGraphics/CoreGraphics.h>
#include <math.h>
#include <stdbool.h>

// Shared by UIKit and AppKit. Validate the whole picture before replacing a live one.
static inline bool anseronui_canvas_validate(const double *a, size_t count) {
    const size_t lengths[] = {1,3,3,1,2,3,7,5,6,7};
    for (size_t i = 0; i < count; ++i)
        if (!isfinite(a[i]) || fabs(a[i]) > 4294967295.) return false;
    for (size_t i = 0; i < count;) {
        if (a[i] < 0 || a[i] > 9 || floor(a[i]) != a[i]) return false;
        size_t op = (size_t)a[i], size = lengths[op];
        if (size > count - i) return false;
        if ((op == 5 || op == 9) && a[i+size-1] <= 0) return false;
        i += size;
    }
    return true;
}

static inline void anseronui_canvas_color(CGContextRef c, double value, bool stroke) {
    uint32_t v = (uint32_t)(int64_t)value;
    CGFloat r = (v >> 24)/255., g = ((v >> 16)&255)/255., b = ((v >> 8)&255)/255., alpha = (v&255)/255.;
    if (stroke) CGContextSetRGBStrokeColor(c,r,g,b,alpha);
    else CGContextSetRGBFillColor(c,r,g,b,alpha);
}

static inline void anseronui_canvas_paint(CGContextRef c, const double *a, size_t count) {
    CGContextSaveGState(c);
    CGContextBeginTransparencyLayer(c, NULL);
    // CGContext consumes its path on fill/stroke. Keep a separate reusable path.
    CGMutablePathRef path = CGPathCreateMutable();
    for (size_t i = 0; i < count;) {
        int op = (int)a[i++];
        const double *p = a+i;
        switch (op) {
            case 0: CGPathRelease(path); path = CGPathCreateMutable(); break;
            case 1: CGPathMoveToPoint(path,NULL,p[0],p[1]); i+=2; break;
            case 2: CGPathAddLineToPoint(path,NULL,p[0],p[1]); i+=2; break;
            case 3: CGPathCloseSubpath(path); break;
            case 4: anseronui_canvas_color(c,p[0],false); CGContextAddPath(c,path); CGContextFillPath(c); i++; break;
            case 5: anseronui_canvas_color(c,p[0],true); CGContextSetLineWidth(c,p[1]);
                    CGContextAddPath(c,path); CGContextStrokePath(c); i+=2; break;
            case 6: CGPathAddCurveToPoint(path,NULL,p[0],p[1],p[2],p[3],p[4],p[5]); i+=6; break;
            case 7: CGContextClearRect(c,CGRectMake(p[0],p[1],p[2],p[3])); i+=4; break;
            case 8: anseronui_canvas_color(c,p[4],false); CGContextFillRect(c,CGRectMake(p[0],p[1],p[2],p[3])); i+=5; break;
            case 9: anseronui_canvas_color(c,p[4],true); CGContextSetLineWidth(c,p[5]);
                    CGContextStrokeRect(c,CGRectMake(p[0],p[1],p[2],p[3])); i+=6; break;
            default: i = count; break;
        }
    }
    CGPathRelease(path);
    CGContextEndTransparencyLayer(c);
    CGContextRestoreGState(c);
}
