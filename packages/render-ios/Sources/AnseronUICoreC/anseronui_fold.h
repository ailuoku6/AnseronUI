#ifndef ANSERONUI_FOLD_H
#define ANSERONUI_FOLD_H

#ifdef __OBJC__
#import <UIKit/UIView.h>
#import <UIKit/UIInteraction.h>

#if __has_include(<UIKit/UIHingeInteraction.h>)
#import <UIKit/UIHingeInteraction.h>
#endif

// Keep the Swift renderer buildable with SDKs that predate these UIKit headers.
static inline id<UIInteraction> _Nullable AnseronUIObserveHinge(
    UIView * _Nonnull view, void (^ _Nonnull onStatus)(NSString * _Nonnull)
) {
#if __has_include(<UIKit/UIHingeInteraction.h>)
    if (@available(iOS 27.1, *)) {
        Class interactionClass = NSClassFromString(@"UIHingeInteraction");
        if (!interactionClass) return nil;
        UIHingeInteraction *interaction = [[interactionClass alloc] initWithUpdateHandler:
            ^(UIHingeInteraction *interaction, UIHingeInteractionUpdate *update) {
                switch (update.hinge.status) {
                    case UIHingeStatusClosed: onStatus(@"closed"); break;
                    case UIHingeStatusPartiallyOpen: onStatus(@"partiallyOpen"); break;
                    case UIHingeStatusFullyOpen: onStatus(@"fullyOpen"); break;
                    default: onStatus(@"unknown"); break;
                }
            }];
        [view addInteraction:interaction];
        return interaction;
    }
#endif
    return nil;
}

static inline NSArray<NSDictionary<NSString *, id> *> * _Nonnull AnseronUIReservedRegions(
    UIView * _Nonnull root
) {
#if __has_include(<UIKit/UIViewReservedRegion.h>)
    if (@available(iOS 27.1, *)) {
        // Class references emitted by the Clang importer can be strong even
        // behind @available; resolve new UIKit classes only at runtime.
        Class kindClass = NSClassFromString(@"UIViewReservedRegionKind");
        if (!kindClass) return @[];
        NSMutableArray<NSDictionary<NSString *, id> *> *regions = [NSMutableArray array];
        void (^append)(UIViewReservedRegionKind *, NSString *) = ^(UIViewReservedRegionKind *kind, NSString *name) {
            for (UIViewReservedRegion *region in [root reservedRegionsOfKind:kind options:UIViewReservedRegionQueryOptionsIncludeInactive]) {
                CGRect frame = region.frame;
                UIEdgeInsets margins = region.margins;
                [regions addObject:@{@"kind": name, @"active": @(region.isActive),
                    @"x": @(CGRectGetMinX(frame)), @"y": @(CGRectGetMinY(frame)),
                    @"width": @(CGRectGetWidth(frame)), @"height": @(CGRectGetHeight(frame)),
                    @"margins": @{@"top": @(margins.top), @"right": @(margins.right),
                                  @"bottom": @(margins.bottom), @"left": @(margins.left)}}];
            }
        };
        append([kindClass occlusionRegionKind], @"occlusion");
        append([kindClass divisionRegionKind], @"division");
        return regions;
    }
#endif
    return @[];
}
#endif

#endif
