#import "DWDeckClient.h"
#import "DWHost.h"
#import <dlfcn.h>
#import <objc/message.h>
@import AudioToolbox;

@interface DWMjpegStreamer () <NSURLSessionDataDelegate>
@property (nonatomic, copy) NSString *urlString;
@property (nonatomic, copy) NSString *bearerToken;
@property (nonatomic, copy) DWFrameCallback onFrame;
@property (nonatomic, strong) NSURLSession *session;
@property (nonatomic, strong) NSURLSessionDataTask *task;
@property (nonatomic, strong) NSMutableData *buffer;
@property (nonatomic, assign) BOOL active;
@end

@implementation DWMjpegStreamer

- (void)startWithUrlString:(NSString *)urlString onFrame:(DWFrameCallback)onFrame {
    [self startWithUrlString:urlString bearerToken:nil onFrame:onFrame];
}

- (void)startWithUrlString:(NSString *)urlString
               bearerToken:(NSString *)bearerToken
                   onFrame:(DWFrameCallback)onFrame {
    [self stop];
    self.urlString = urlString;
    self.bearerToken = bearerToken;
    self.onFrame = onFrame;
    self.active = YES;
    self.buffer = [NSMutableData data];
    [self openConnection];
}

- (void)openConnection {
    if (!self.active || !self.urlString) return;
    NSURL *url = [NSURL URLWithString:self.urlString];
    if (!url) return;

    NSURLSessionConfiguration *cfg = [NSURLSessionConfiguration ephemeralSessionConfiguration];
    cfg.requestCachePolicy = NSURLRequestReloadIgnoringLocalCacheData;
    cfg.timeoutIntervalForRequest = 10.0;
    NSMutableURLRequest *req = [NSMutableURLRequest requestWithURL:url];
    req.cachePolicy = NSURLRequestReloadIgnoringLocalCacheData;
    req.timeoutInterval = 10.0;
    if (self.bearerToken.length > 0) {
        [req setValue:[NSString stringWithFormat:@"Bearer %@", self.bearerToken]
            forHTTPHeaderField:@"Authorization"];
    }
    self.session = [NSURLSession sessionWithConfiguration:cfg delegate:self delegateQueue:nil];
    self.task = [self.session dataTaskWithRequest:req];
    [self.task resume];
}

- (void)stop {
    self.active = NO;
    [self.task cancel];
    self.task = nil;
    [self.session invalidateAndCancel];
    self.session = nil;
    self.buffer = nil;
}

- (void)URLSession:(NSURLSession *)session dataTask:(NSURLSessionDataTask *)dataTask didReceiveData:(NSData *)data {
    if (!self.active) return;
    [self.buffer appendData:data];

    if (self.buffer.length > 2 * 1024 * 1024) {
        self.buffer.length = 0;
        return;
    }

    const unsigned char soiBytes[2] = { 0xFF, 0xD8 };
    const unsigned char eoiBytes[2] = { 0xFF, 0xD9 };
    NSData *soi = [NSData dataWithBytes:soiBytes length:2];
    NSData *eoi = [NSData dataWithBytes:eoiBytes length:2];

    while (self.active) {
        NSRange startRange = [self.buffer rangeOfData:soi options:0 range:NSMakeRange(0, self.buffer.length)];
        if (startRange.location == NSNotFound) {
            if (self.buffer.length > 1) {
                [self.buffer replaceBytesInRange:NSMakeRange(0, self.buffer.length - 1) withBytes:NULL length:0];
            }
            break;
        }
        NSRange searchEoi = NSMakeRange(startRange.location + 2, self.buffer.length - (startRange.location + 2));
        NSRange endRange = [self.buffer rangeOfData:eoi options:0 range:searchEoi];
        if (endRange.location == NSNotFound) {
            if (startRange.location > 0) {
                [self.buffer replaceBytesInRange:NSMakeRange(0, startRange.location) withBytes:NULL length:0];
            }
            break;
        }

        NSUInteger frameEnd = endRange.location + 2;
        NSData *jpegData = [self.buffer subdataWithRange:NSMakeRange(startRange.location, frameEnd - startRange.location)];
        [self.buffer replaceBytesInRange:NSMakeRange(0, frameEnd) withBytes:NULL length:0];

        UIImage *img = [UIImage imageWithData:jpegData];
        if (img && self.onFrame && self.active) {
            DWFrameCallback cb = self.onFrame;
            dispatch_async(dispatch_get_main_queue(), ^{
                cb(img);
            });
        }
    }
}

- (void)URLSession:(NSURLSession *)session task:(NSURLSessionTask *)task didCompleteWithError:(NSError *)error {
    if (!self.active) return;
    [self.session invalidateAndCancel];
    self.session = nil;
    self.task = nil;
    self.buffer.length = 0;

    __weak typeof(self) weakSelf = self;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(1.0 * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
        if (weakSelf.active) {
            [weakSelf openConnection];
        }
    });
}

@end

static const UInt32 DWPcmBufferBytes = 2048;
static const int DWPcmBufferCount = 6;

@interface DWAudioStreamer () <NSURLSessionDataDelegate> {
    AudioQueueRef _queue;
}
@property (nonatomic, copy) NSString *urlString;
@property (nonatomic, copy) NSString *bearerToken;
@property (nonatomic, strong) NSURLSession *session;
@property (nonatomic, strong) NSURLSessionDataTask *task;
@property (nonatomic, strong) NSMutableData *pcmBuffer;
@property (nonatomic, strong) NSMutableArray *freeBuffers;
@property (nonatomic, strong) NSObject *audioLock;
@property (nonatomic, assign) BOOL active;
@property (nonatomic, assign) BOOL queueStarted;
- (void)handleBufferConsumed:(AudioQueueBufferRef)buffer;
@end

static void DWAudioQueueOutputCallback(void *inUserData, AudioQueueRef inAQ, AudioQueueBufferRef inBuffer) {
    DWAudioStreamer *streamer = (__bridge DWAudioStreamer *)inUserData;
    if (streamer) {
        [streamer handleBufferConsumed:inBuffer];
    }
}

@implementation DWAudioStreamer

- (instancetype)init {
    self = [super init];
    if (self) {
        _audioLock = [[NSObject alloc] init];
        _pcmBuffer = [NSMutableData data];
        _freeBuffers = [NSMutableArray array];
    }
    return self;
}

- (void)dealloc {
    [self stop];
}

- (void)configurePlaybackAudioSession {
    dlopen("/System/Library/Frameworks/AVFAudio.framework/AVFAudio", RTLD_LAZY);
    dlopen("/System/Library/Frameworks/AVFoundation.framework/AVFoundation", RTLD_LAZY);
    Class sessionCls = NSClassFromString(@"AVAudioSession");
    if (!sessionCls) return;

    typedef id (*SharedFn)(id, SEL);
    id session = ((SharedFn)objc_msgSend)(sessionCls, NSSelectorFromString(@"sharedInstance"));
    if (!session) return;

    NSError *err = nil;
    typedef BOOL (*SetCatFn)(id, SEL, NSString *, NSError *__autoreleasing *);
    SEL setCatSel = NSSelectorFromString(@"setCategory:error:");
    if ([session respondsToSelector:setCatSel]) {
        ((SetCatFn)objc_msgSend)(session, setCatSel, @"AVAudioSessionCategoryPlayback", &err);
    }
    typedef BOOL (*SetActiveFn)(id, SEL, BOOL, NSError *__autoreleasing *);
    SEL setActiveSel = NSSelectorFromString(@"setActive:error:");
    if ([session respondsToSelector:setActiveSel]) {
        ((SetActiveFn)objc_msgSend)(session, setActiveSel, YES, &err);
    }
}

- (void)startWithUrlString:(NSString *)urlString {
    [self startWithUrlString:urlString bearerToken:nil];
}

- (void)startWithUrlString:(NSString *)urlString bearerToken:(NSString *)bearerToken {
    [self stop];
    if (!urlString || urlString.length == 0) return;

    self.urlString = urlString;
    self.bearerToken = bearerToken;
    self.active = YES;
    self.queueStarted = NO;

    [self configurePlaybackAudioSession];

    [self setupAudioQueue];
    [self openConnection];
}

- (void)setupAudioQueue {
    AudioStreamBasicDescription asbd;
    memset(&asbd, 0, sizeof(asbd));
    asbd.mSampleRate = 22050.0;
    asbd.mFormatID = kAudioFormatLinearPCM;
    asbd.mFormatFlags = kAudioFormatFlagIsSignedInteger | kAudioFormatFlagIsPacked;
    asbd.mBitsPerChannel = 16;
    asbd.mChannelsPerFrame = 1;
    asbd.mBytesPerFrame = 2;
    asbd.mFramesPerPacket = 1;
    asbd.mBytesPerPacket = 2;

    @synchronized (self.audioLock) {
        self.pcmBuffer.length = 0;
        [self.freeBuffers removeAllObjects];
        OSStatus status = AudioQueueNewOutput(&asbd, DWAudioQueueOutputCallback, (__bridge void *)self, NULL, NULL, 0, &_queue);
        if (status != noErr || !_queue) {
            _queue = NULL;
            return;
        }
        for (int i = 0; i < DWPcmBufferCount; i++) {
            AudioQueueBufferRef buf = NULL;
            if (AudioQueueAllocateBuffer(_queue, DWPcmBufferBytes, &buf) == noErr && buf) {
                [self.freeBuffers addObject:[NSValue valueWithPointer:buf]];
            }
        }
    }
}

- (void)openConnection {
    if (!self.active || !self.urlString) return;
    NSURL *url = [NSURL URLWithString:self.urlString];
    if (!url) return;

    NSURLSessionConfiguration *cfg = [NSURLSessionConfiguration ephemeralSessionConfiguration];
    cfg.requestCachePolicy = NSURLRequestReloadIgnoringLocalCacheData;
    cfg.timeoutIntervalForRequest = 10.0;
    NSMutableURLRequest *req = [NSMutableURLRequest requestWithURL:url];
    req.cachePolicy = NSURLRequestReloadIgnoringLocalCacheData;
    req.timeoutInterval = 10.0;
    if (self.bearerToken.length > 0) {
        [req setValue:[NSString stringWithFormat:@"Bearer %@", self.bearerToken]
            forHTTPHeaderField:@"Authorization"];
    }
    self.session = [NSURLSession sessionWithConfiguration:cfg delegate:self delegateQueue:nil];
    self.task = [self.session dataTaskWithRequest:req];
    [self.task resume];
}

- (void)stop {
    self.active = NO;
    [self.task cancel];
    self.task = nil;
    [self.session invalidateAndCancel];
    self.session = nil;

    AudioQueueRef qToDispose = NULL;
    @synchronized (self.audioLock) {
        qToDispose = _queue;
        _queue = NULL;
        self.queueStarted = NO;
        [self.freeBuffers removeAllObjects];
        self.pcmBuffer.length = 0;
    }
    if (qToDispose) {
        AudioQueueStop(qToDispose, true);
        AudioQueueDispose(qToDispose, true);
    }
}

- (void)handleBufferConsumed:(AudioQueueBufferRef)buffer {
    @synchronized (self.audioLock) {
        if (!self.active || !_queue) return;
        [self.freeBuffers addObject:[NSValue valueWithPointer:buffer]];
        [self pumpLocked];
    }
}

- (void)pumpLocked {
    if (!self.active || !_queue) return;
    while (self.freeBuffers.count > 0 && self.pcmBuffer.length >= 2) {
        NSValue *val = self.freeBuffers.firstObject;
        [self.freeBuffers removeObjectAtIndex:0];
        AudioQueueBufferRef buf = (AudioQueueBufferRef)[val pointerValue];

        NSUInteger take = MIN(self.pcmBuffer.length, (NSUInteger)DWPcmBufferBytes);
        take = take & ~(NSUInteger)1; // Keep 16-bit sample frame alignment
        if (take < 2) {
            [self.freeBuffers addObject:val];
            break;
        }

        memcpy(buf->mAudioData, self.pcmBuffer.bytes, take);
        buf->mAudioDataByteSize = (UInt32)take;
        [self.pcmBuffer replaceBytesInRange:NSMakeRange(0, take) withBytes:NULL length:0];

        if (AudioQueueEnqueueBuffer(_queue, buf, 0, NULL) != noErr) {
            [self.freeBuffers addObject:val];
            break;
        }
    }
    if (!self.queueStarted && (DWPcmBufferCount - (int)self.freeBuffers.count) >= 2) {
        OSStatus startStatus = AudioQueueStart(_queue, NULL);
        if (startStatus == noErr) {
            self.queueStarted = YES;
        }
    }
}

- (void)URLSession:(NSURLSession *)session dataTask:(NSURLSessionDataTask *)dataTask didReceiveData:(NSData *)data {
    if (!self.active || data.length == 0) return;
    @synchronized (self.audioLock) {
        if (!self.active || !_queue) return;
        [self.pcmBuffer appendData:data];
        // Bound latency under ~1.5s if background stalls occur
        if (self.pcmBuffer.length > 65536) {
            NSUInteger trim = (self.pcmBuffer.length - 16384) & ~(NSUInteger)1;
            [self.pcmBuffer replaceBytesInRange:NSMakeRange(0, trim) withBytes:NULL length:0];
        }
        [self pumpLocked];
    }
}

- (void)URLSession:(NSURLSession *)session task:(NSURLSessionTask *)task didCompleteWithError:(NSError *)error {
    if (!self.active) return;
    [self.session invalidateAndCancel];
    self.session = nil;
    self.task = nil;

    __weak typeof(self) weakSelf = self;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(1.0 * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
        if (weakSelf.active) {
            [weakSelf openConnection];
        }
    });
}

@end

@implementation DWDeckClient

+ (void)getRemoteInfo:(NSString *)baseUrl completion:(DWJsonCompletion)completion {
    [self getJson:[baseUrl stringByAppendingString:@"/api/remote/info"] bearerToken:nil completion:completion];
}

+ (void)getJson:(NSString *)urlString
    bearerToken:(NSString *)bearerToken
     completion:(DWJsonCompletion)completion {
    NSURL *url = [NSURL URLWithString:urlString];
    if (!url) {
        if (completion) {
            NSError *badUrl = [NSError errorWithDomain:@"DeckWriteHTTP" code:400 userInfo:@{ NSLocalizedDescriptionKey: @"Invalid URL" }];
            dispatch_async(dispatch_get_main_queue(), ^{ completion(nil, badUrl); });
        }
        return;
    }

    NSURLSessionConfiguration *cfg = [NSURLSessionConfiguration ephemeralSessionConfiguration];
    cfg.timeoutIntervalForRequest = 8.0;
    NSMutableURLRequest *req = [NSMutableURLRequest requestWithURL:url];
    req.timeoutInterval = 8.0;
    if (bearerToken.length > 0) {
        [req setValue:[NSString stringWithFormat:@"Bearer %@", bearerToken]
            forHTTPHeaderField:@"Authorization"];
    }

    NSURLSession *sess = [NSURLSession sessionWithConfiguration:cfg];
    NSURLSessionDataTask *task = [sess dataTaskWithRequest:req completionHandler:^(NSData *data, NSURLResponse *response, NSError *error) {
        [sess finishTasksAndInvalidate];
        if (error) {
            if (completion) dispatch_async(dispatch_get_main_queue(), ^{ completion(nil, error); });
            return;
        }
        NSError *jsonErr = nil;
        NSDictionary *dict = nil;
        if (data && data.length > 0) {
            id parsed = [NSJSONSerialization JSONObjectWithData:data options:0 error:&jsonErr];
            if ([parsed isKindOfClass:[NSDictionary class]]) {
                dict = (NSDictionary *)parsed;
            }
        }
        NSInteger status = [response isKindOfClass:[NSHTTPURLResponse class]] ? ((NSHTTPURLResponse *)response).statusCode : 200;
        NSError *outErr = nil;
        if (status >= 400) {
            NSString *msg = (dict && [dict[@"error"] isKindOfClass:[NSString class]])
                ? dict[@"error"]
                : [NSString stringWithFormat:@"HTTP %ld", (long)status];
            outErr = [NSError errorWithDomain:@"DeckWriteHTTP" code:status userInfo:@{ NSLocalizedDescriptionKey: msg }];
        } else if (!dict) {
            outErr = jsonErr ?: [NSError errorWithDomain:@"DeckWriteHTTP" code:500 userInfo:@{ NSLocalizedDescriptionKey: @"Unexpected non-JSON server response" }];
        }
        if (completion) {
            dispatch_async(dispatch_get_main_queue(), ^{ completion(dict, outErr); });
        }
    }];
    [task resume];
}

+ (void)sendSoapAction:(NSString *)baseUrl
                action:(NSString *)action
              innerXml:(NSString *)innerXml
            completion:(void (^)(NSError *error))completion {
    NSURL *url = [NSURL URLWithString:[baseUrl stringByAppendingString:@"/upnp/control"]];
    NSString *envelope = [NSString stringWithFormat:
        @"<?xml version=\"1.0\" encoding=\"utf-8\"?>"
        "<s:Envelope xmlns:s=\"http://schemas.xmlsoap.org/soap/envelope/\" s:encodingStyle=\"http://schemas.xmlsoap.org/soap/encoding/\">"
        "<s:Body>"
        "<u:%@ xmlns:u=\"urn:deckwrite-io:service:RecorderControl:1\">%@</u:%@>"
        "</s:Body>"
        "</s:Envelope>", action, innerXml ?: @"", action];

    NSMutableURLRequest *req = [NSMutableURLRequest requestWithURL:url];
    req.HTTPMethod = @"POST";
    req.timeoutInterval = 90.0;
    req.HTTPBody = [envelope dataUsingEncoding:NSUTF8StringEncoding];
    [req setValue:@"text/xml; charset=\"utf-8\"" forHTTPHeaderField:@"Content-Type"];
    [req setValue:[NSString stringWithFormat:@"\"urn:deckwrite-io:service:RecorderControl:1#%@\"", action] forHTTPHeaderField:@"SOAPAction"];

    NSURLSession *sess = [NSURLSession sessionWithConfiguration:[NSURLSessionConfiguration ephemeralSessionConfiguration]];
    NSURLSessionDataTask *task = [sess dataTaskWithRequest:req completionHandler:^(NSData *data, NSURLResponse *response, NSError *error) {
        [sess finishTasksAndInvalidate];
        NSError *outErr = error;
        if (!outErr && [response isKindOfClass:[NSHTTPURLResponse class]]) {
            NSInteger status = ((NSHTTPURLResponse *)response).statusCode;
            if (status >= 400) {
                NSString *txt = data ? [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding] : nil;
                NSString *cleanMsg = txt ?: [NSString stringWithFormat:@"HTTP %ld", (long)status];
                if (txt) {
                    NSRegularExpression *re = [NSRegularExpression regularExpressionWithPattern:@"<(?:[a-zA-Z0-9_-]+:)?errorDescription[^>]*>([\\s\\S]*?)</(?:[a-zA-Z0-9_-]+:)?errorDescription>" options:NSRegularExpressionCaseInsensitive error:nil];
                    NSTextCheckingResult *m = [re firstMatchInString:txt options:0 range:NSMakeRange(0, txt.length)];
                    if (m && m.numberOfRanges > 1) {
                        NSString *desc = [txt substringWithRange:[m rangeAtIndex:1]];
                        desc = [desc stringByReplacingOccurrencesOfString:@"&lt;" withString:@"<"];
                        desc = [desc stringByReplacingOccurrencesOfString:@"&gt;" withString:@">"];
                        desc = [desc stringByReplacingOccurrencesOfString:@"&quot;" withString:@"\""];
                        desc = [desc stringByReplacingOccurrencesOfString:@"&apos;" withString:@"'"];
                        desc = [desc stringByReplacingOccurrencesOfString:@"&amp;" withString:@"&"];
                        cleanMsg = [desc stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
                    }
                }
                outErr = [NSError errorWithDomain:@"DeckWriteUPnP" code:status userInfo:@{ NSLocalizedDescriptionKey: cleanMsg }];
            }
        }
        if (completion) {
            dispatch_async(dispatch_get_main_queue(), ^{ completion(outErr); });
        }
    }];
    [task resume];
}

+ (void)postJson:(NSString *)urlString body:(NSDictionary *)body completion:(DWJsonCompletion)completion {
    [self postJson:urlString body:body bearerToken:nil completion:completion];
}

+ (void)postJson:(NSString *)urlString
            body:(NSDictionary *)body
     bearerToken:(NSString *)bearerToken
      completion:(DWJsonCompletion)completion {
    NSURL *url = [NSURL URLWithString:urlString];
    if (!url) {
        if (completion) {
            NSError *badUrl = [NSError errorWithDomain:@"DeckWriteHTTP" code:400 userInfo:@{ NSLocalizedDescriptionKey: @"Invalid URL" }];
            dispatch_async(dispatch_get_main_queue(), ^{ completion(nil, badUrl); });
        }
        return;
    }

    NSMutableURLRequest *req = [NSMutableURLRequest requestWithURL:url];
    req.HTTPMethod = @"POST";
    req.timeoutInterval = 35.0;
    req.HTTPBody = [NSJSONSerialization dataWithJSONObject:(body ?: @{}) options:0 error:nil];
    [req setValue:@"application/json; charset=utf-8" forHTTPHeaderField:@"Content-Type"];
    if (bearerToken.length > 0) {
        [req setValue:[NSString stringWithFormat:@"Bearer %@", bearerToken]
            forHTTPHeaderField:@"Authorization"];
    }

    NSURLSession *sess = [NSURLSession sessionWithConfiguration:[NSURLSessionConfiguration ephemeralSessionConfiguration]];
    NSURLSessionDataTask *task = [sess dataTaskWithRequest:req completionHandler:^(NSData *data, NSURLResponse *response, NSError *error) {
        [sess finishTasksAndInvalidate];
        if (error) {
            if (completion) dispatch_async(dispatch_get_main_queue(), ^{ completion(nil, error); });
            return;
        }
        NSDictionary *dict = nil;
        if (data && data.length > 0) {
            id parsed = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
            if ([parsed isKindOfClass:[NSDictionary class]]) {
                dict = (NSDictionary *)parsed;
            }
        }
        NSInteger status = [response isKindOfClass:[NSHTTPURLResponse class]] ? ((NSHTTPURLResponse *)response).statusCode : 200;
        NSError *outErr = nil;
        if (status >= 400) {
            NSString *msg = (dict && [dict[@"error"] isKindOfClass:[NSString class]])
                ? dict[@"error"]
                : [NSString stringWithFormat:@"HTTP %ld", (long)status];
            outErr = [NSError errorWithDomain:@"DeckWriteHTTP" code:status userInfo:@{ NSLocalizedDescriptionKey: msg }];
        }
        if (completion) dispatch_async(dispatch_get_main_queue(), ^{ completion(dict, outErr); });
    }];
    [task resume];
}

+ (NSString *)extractPairCode:(NSString *)rawInput {
    if (!rawInput) return nil;
    NSRange pairRange = [rawInput rangeOfString:@"pair=" options:NSCaseInsensitiveSearch];
    if (pairRange.location == NSNotFound) return nil;
    NSString *tail = [rawInput substringFromIndex:(pairRange.location + pairRange.length)];
    NSRange ampRange = [tail rangeOfString:@"&"];
    if (ampRange.location != NSNotFound) {
        tail = [tail substringToIndex:ampRange.location];
    }
    NSRange hashRange = [tail rangeOfString:@"#"];
    if (hashRange.location != NSNotFound) {
        tail = [tail substringToIndex:hashRange.location];
    }
    NSString *trimmed = [tail stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
    return trimmed.length > 0 ? trimmed : nil;
}

+ (NSString *)normalizeOtgBaseUrl:(NSString *)rawInput {
    NSString *s = [rawInput ?: @"" stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
    if (s.length == 0) return @"";

    NSRange hashRange = [s rangeOfString:@"#"];
    if (hashRange.location != NSNotFound) {
        s = [s substringToIndex:hashRange.location];
    }
    NSRange qRange = [s rangeOfString:@"?"];
    if (qRange.location != NSNotFound) {
        s = [s substringToIndex:qRange.location];
    }
    if (![s hasPrefix:@"http://"] && ![s hasPrefix:@"https://"]) {
        if ([s hasPrefix:@"192.168."] || [s hasPrefix:@"10."] || [s hasPrefix:@"127."] || [s hasPrefix:@"localhost"]) {
            s = [@"http://" stringByAppendingString:s];
        } else {
            s = [@"https://" stringByAppendingString:s];
        }
    }
    if ([s hasSuffix:@"/otg/"]) {
        s = [s substringToIndex:s.length - 5];
    } else if ([s hasSuffix:@"/otg"]) {
        s = [s substringToIndex:s.length - 4];
    }
    while ([s hasSuffix:@"/"]) {
        s = [s substringToIndex:s.length - 1];
    }
    return s;
}

+ (void)fetchOtgHostForBaseUrl:(NSString *)baseUrl
                         token:(NSString *)token
                    completion:(DWHostCompletion)completion {
    if (!token || token.length == 0) {
        NSError *err = [NSError errorWithDomain:@"DeckWriteOTG" code:401 userInfo:@{ NSLocalizedDescriptionKey: @"Server did not return an OTG session token." }];
        completion(nil, err);
        return;
    }
    [self getJson:[baseUrl stringByAppendingString:@"/api/otg/overview"] bearerToken:token completion:^(NSDictionary *json, NSError *error) {
        if (error || !json) {
            completion(nil, error);
            return;
        }
        NSDictionary *caps = [json[@"capabilities"] isKindOfClass:[NSDictionary class]] ? json[@"capabilities"] : nil;
        NSDictionary *otg = [json[@"otg"] isKindOfClass:[NSDictionary class]] ? json[@"otg"] : nil;
        NSString *hostname = [caps[@"hostname"] isKindOfClass:[NSString class]] ? caps[@"hostname"] : ([otg[@"hostname"] isKindOfClass:[NSString class]] ? otg[@"hostname"] : @"DeckWrite");
        NSString *hostOs = [caps[@"hostOs"] isKindOfClass:[NSString class]] ? caps[@"hostOs"] : ([otg[@"hostOs"] isKindOfClass:[NSString class]] ? otg[@"hostOs"] : @"linux");

        DWHost *host = [[DWHost alloc] init];
        host.baseUrl = baseUrl;
        host.hostname = hostname;
        host.hostOs = hostOs;
        host.friendlyName = [NSString stringWithFormat:@"%@ (OTG)", hostname];
        host.udn = [@"otg:" stringByAppendingString:baseUrl];
        host.discoverySource = @"OTG Anywhere";
        host.otgMode = YES;
        host.otgToken = token;
        completion(host, nil);
    }];
}

+ (void)connectOtgWithUrlInput:(NSString *)rawUrlInput
                      passcode:(NSString *)passcode
                    completion:(DWHostCompletion)completion {
    NSString *baseUrl = [self normalizeOtgBaseUrl:rawUrlInput];
    if (baseUrl.length == 0) {
        NSError *err = [NSError errorWithDomain:@"DeckWriteOTG" code:400 userInfo:@{ NSLocalizedDescriptionKey: @"Enter your DeckWrite OTG URL or pairing link first." }];
        completion(nil, err);
        return;
    }

    NSString *pairCode = [self extractPairCode:rawUrlInput];
    if (pairCode.length > 0) {
        [self postJson:[baseUrl stringByAppendingString:@"/api/otg/pair"]
                  body:@{ @"code": pairCode }
           bearerToken:nil
            completion:^(NSDictionary *json, NSError *error) {
            if (error || !json) {
                completion(nil, error);
                return;
            }
            NSString *token = [json[@"token"] isKindOfClass:[NSString class]] ? json[@"token"] : @"";
            [self fetchOtgHostForBaseUrl:baseUrl token:token completion:completion];
        }];
        return;
    }

    NSString *trimmedPass = [(passcode ?: @"") stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
    if (trimmedPass.length < 6) {
        NSError *err = [NSError errorWithDomain:@"DeckWriteOTG" code:400 userInfo:@{ NSLocalizedDescriptionKey: @"Enter your OTG passcode (6+ characters) or paste a Phone QR link." }];
        completion(nil, err);
        return;
    }

    [self getJson:[baseUrl stringByAppendingString:@"/api/otg/status"] bearerToken:nil completion:^(NSDictionary *statusJson, NSError *statusErr) {
        if (statusErr || !statusJson) {
            completion(nil, statusErr);
            return;
        }
        NSString *authMode = [statusJson[@"authMode"] isKindOfClass:[NSString class]] ? statusJson[@"authMode"] : @"claimed";
        NSString *endpoint = [authMode isEqualToString:@"unclaimed"] ? @"/api/otg/claim" : @"/api/otg/login";
        [self postJson:[baseUrl stringByAppendingString:endpoint]
                  body:@{ @"passcode": trimmedPass }
           bearerToken:nil
            completion:^(NSDictionary *authJson, NSError *authErr) {
            if (authErr || !authJson) {
                completion(nil, authErr);
                return;
            }
            NSString *token = [authJson[@"token"] isKindOfClass:[NSString class]] ? authJson[@"token"] : @"";
            [self fetchOtgHostForBaseUrl:baseUrl token:token completion:completion];
        }];
    }];
}

+ (NSString *)escapeXml:(NSString *)str {
    if (!str) return @"";
    NSString *s = [str stringByReplacingOccurrencesOfString:@"&" withString:@"&amp;"];
    s = [s stringByReplacingOccurrencesOfString:@"<" withString:@"&lt;"];
    s = [s stringByReplacingOccurrencesOfString:@">" withString:@"&gt;"];
    s = [s stringByReplacingOccurrencesOfString:@"\"" withString:@"&quot;"];
    s = [s stringByReplacingOccurrencesOfString:@"'" withString:@"&apos;"];
    return s;
}

@end
