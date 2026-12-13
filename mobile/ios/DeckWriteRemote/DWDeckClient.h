#import <Foundation/Foundation.h>
#import <UIKit/UIKit.h>

@class DWHost;

typedef void (^DWJsonCompletion)(NSDictionary *json, NSError *error);
typedef void (^DWHostCompletion)(DWHost *host, NSError *error);
typedef void (^DWFrameCallback)(UIImage *image);

@interface DWMjpegStreamer : NSObject
- (void)startWithUrlString:(NSString *)urlString onFrame:(DWFrameCallback)onFrame;
- (void)startWithUrlString:(NSString *)urlString
               bearerToken:(NSString *)bearerToken
                   onFrame:(DWFrameCallback)onFrame;
- (void)stop;
@end

@interface DWAudioStreamer : NSObject
- (void)startWithUrlString:(NSString *)urlString;
- (void)startWithUrlString:(NSString *)urlString bearerToken:(NSString *)bearerToken;
- (void)stop;
@end

@interface DWDeckClient : NSObject
+ (void)getRemoteInfo:(NSString *)baseUrl completion:(DWJsonCompletion)completion;
+ (void)getJson:(NSString *)urlString
    bearerToken:(NSString *)bearerToken
     completion:(DWJsonCompletion)completion;
+ (void)sendSoapAction:(NSString *)baseUrl
                action:(NSString *)action
              innerXml:(NSString *)innerXml
            completion:(void (^)(NSError *error))completion;
+ (void)postJson:(NSString *)urlString
            body:(NSDictionary *)body
      completion:(DWJsonCompletion)completion;
+ (void)postJson:(NSString *)urlString
            body:(NSDictionary *)body
     bearerToken:(NSString *)bearerToken
      completion:(DWJsonCompletion)completion;
+ (NSString *)normalizeOtgBaseUrl:(NSString *)rawInput;
+ (NSString *)extractPairCode:(NSString *)rawInput;
+ (void)connectOtgWithUrlInput:(NSString *)rawUrlInput
                      passcode:(NSString *)passcode
                    completion:(DWHostCompletion)completion;
+ (NSString *)escapeXml:(NSString *)str;
@end
