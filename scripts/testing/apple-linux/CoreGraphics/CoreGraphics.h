// Test-only Cairo adapter for the subset used by anseronui_canvas_apple.h.
// This include directory is private to the Linux Canvas test executable.
#pragma once
#include <cairo/cairo.h>
#include <stdint.h>
#include <stdlib.h>

typedef double CGFloat;
typedef cairo_t *CGContextRef;
typedef cairo_t *CGMutablePathRef;
typedef cairo_rectangle_t CGRect;
#define CGRectMake(x,y,w,h) ((CGRect){x,y,w,h})
#define CGContextSaveGState cairo_save
#define CGContextRestoreGState cairo_restore
#define CGContextBeginTransparencyLayer(c,opts) cairo_push_group(c)
static inline void CGContextEndTransparencyLayer(CGContextRef c) {
    cairo_pop_group_to_source(c);
    cairo_paint(c);
}

static inline CGMutablePathRef CGPathCreateMutable(void) {
    cairo_surface_t *surface = cairo_recording_surface_create(CAIRO_CONTENT_COLOR_ALPHA, NULL);
    cairo_t *path = cairo_create(surface);
    cairo_surface_destroy(surface);
    return path;
}
#define CGPathRelease cairo_destroy
#define CGPathMoveToPoint(path,t,x,y) cairo_move_to(path,x,y)
#define CGPathAddLineToPoint(path,t,x,y) cairo_line_to(path,x,y)
#define CGPathAddCurveToPoint(path,t,...) cairo_curve_to(path,__VA_ARGS__)
#define CGPathCloseSubpath cairo_close_path
static inline void CGContextAddPath(CGContextRef c, CGMutablePathRef path) {
    cairo_path_t *copy = cairo_copy_path(path);
    cairo_append_path(c, copy);
    cairo_path_destroy(copy);
}
// The painter sets the source immediately before every fill or stroke.
#define CGContextSetRGBFillColor cairo_set_source_rgba
#define CGContextSetRGBStrokeColor cairo_set_source_rgba
#define CGContextSetLineWidth cairo_set_line_width
#define CGContextFillPath cairo_fill
#define CGContextStrokePath cairo_stroke
static inline void CGContextFillRect(CGContextRef c, CGRect r) {
    cairo_rectangle(c,r.x,r.y,r.width,r.height);
    cairo_fill(c);
}
static inline void CGContextStrokeRect(CGContextRef c, CGRect r) {
    cairo_rectangle(c,r.x,r.y,r.width,r.height);
    cairo_stroke(c);
}
static inline void CGContextClearRect(CGContextRef c, CGRect r) {
    cairo_save(c);
    cairo_set_operator(c, CAIRO_OPERATOR_CLEAR);
    CGContextFillRect(c,r);
    cairo_restore(c);
}
