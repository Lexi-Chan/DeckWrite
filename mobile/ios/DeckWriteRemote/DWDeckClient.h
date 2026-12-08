#import <Foundation/Foundation.h>
#import <UIKit/UIKit.h>

typedef void (^DWJsonCompletion)(NSDictionary *json, NSError *error);
typedef void (^DWFrameCallback)(UIImage *image);

@interface DWMjpegStreamer : NSObject
- (void)startWithUrlString:(NSString *)urlString onFrame:(DWFrameCallback)onFrame;
- (void)stop;
@end

@interface DWAudioStreamer : NSObject
- (void)startWithUrlString:(NSString *)urlString;
- (void)stop;
@end

@interface DWDeckClient : NSObject
+ (void)getRemoteInfo:(NSString *)baseUrl completion:(DWJsonCompletion)completion;
+ (void)sendSoapAction:(NSString *)baseUrl
                action:(NSString *)action
              innerXml:(NSString *)innerXml
            completion:(void (^)(NSError *error))completion;
+ (void)postJson:(NSString *)urlString
            body:(NSDictionary *)body
      completion:(DWJsonCompletion)completion;
+ (NSString *)escapeXml:(NSString *)str;
@end
