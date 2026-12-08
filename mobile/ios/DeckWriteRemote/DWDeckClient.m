#import "DWDeckClient.h"

@interface DWMjpegStreamer () <NSURLSessionDataDelegate>
@property (nonatomic, copy) NSString *urlString;
@property (nonatomic, copy) DWFrameCallback onFrame;
@property (nonatomic, strong) NSURLSession *session;
@property (nonatomic, strong) NSURLSessionDataTask *task;
@property (nonatomic, strong) NSMutableData *buffer;
@property (nonatomic, assign) BOOL active;
@end

@implementation DWMjpegStreamer

- (void)startWithUrlString:(NSString *)urlString onFrame:(DWFrameCallback)onFrame {
    [self stop];
    self.urlString = urlString;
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
    self.session = [NSURLSession sessionWithConfiguration:cfg delegate:self delegateQueue:nil];
    self.task = [self.session dataTaskWithURL:url];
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

@implementation DWDeckClient

+ (void)getRemoteInfo:(NSString *)baseUrl completion:(DWJsonCompletion)completion {
    NSURL *url = [NSURL URLWithString:[baseUrl stringByAppendingString:@"/api/remote/info"]];
    NSURLSessionConfiguration *cfg = [NSURLSessionConfiguration ephemeralSessionConfiguration];
    cfg.timeoutIntervalForRequest = 4.0;
    NSURLSession *sess = [NSURLSession sessionWithConfiguration:cfg];

    NSURLSessionDataTask *task = [sess dataTaskWithURL:url completionHandler:^(NSData *data, NSURLResponse *response, NSError *error) {
        [sess finishTasksAndInvalidate];
        if (error) {
            dispatch_async(dispatch_get_main_queue(), ^{ completion(nil, error); });
            return;
        }
        NSError *jsonErr = nil;
        NSDictionary *dict = [NSJSONSerialization JSONObjectWithData:data options:0 error:&jsonErr];
        dispatch_async(dispatch_get_main_queue(), ^{
            completion([dict isKindOfClass:[NSDictionary class]] ? dict : nil, jsonErr);
        });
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
    req.timeoutInterval = 25.0;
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
                NSString *txt = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding] ?: @"SOAP fault";
                outErr = [NSError errorWithDomain:@"DeckWriteUPnP" code:status userInfo:@{ NSLocalizedDescriptionKey: txt }];
            }
        }
        if (completion) {
            dispatch_async(dispatch_get_main_queue(), ^{ completion(outErr); });
        }
    }];
    [task resume];
}

+ (void)postJson:(NSString *)urlString body:(NSDictionary *)body completion:(DWJsonCompletion)completion {
    NSURL *url = [NSURL URLWithString:urlString];
    NSMutableURLRequest *req = [NSMutableURLRequest requestWithURL:url];
    req.HTTPMethod = @"POST";
    req.timeoutInterval = 15.0;
    req.HTTPBody = [NSJSONSerialization dataWithJSONObject:(body ?: @{}) options:0 error:nil];
    [req setValue:@"application/json; charset=utf-8" forHTTPHeaderField:@"Content-Type"];

    NSURLSession *sess = [NSURLSession sessionWithConfiguration:[NSURLSessionConfiguration ephemeralSessionConfiguration]];
    NSURLSessionDataTask *task = [sess dataTaskWithRequest:req completionHandler:^(NSData *data, NSURLResponse *response, NSError *error) {
        [sess finishTasksAndInvalidate];
        if (error) {
            if (completion) dispatch_async(dispatch_get_main_queue(), ^{ completion(nil, error); });
            return;
        }
        NSDictionary *dict = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
        NSInteger status = [response isKindOfClass:[NSHTTPURLResponse class]] ? ((NSHTTPURLResponse *)response).statusCode : 200;
        NSError *outErr = nil;
        if (status >= 400) {
            NSString *msg = [dict[@"error"] isKindOfClass:[NSString class]] ? dict[@"error"] : [NSString stringWithFormat:@"HTTP %ld", (long)status];
            outErr = [NSError errorWithDomain:@"DeckWriteHTTP" code:status userInfo:@{ NSLocalizedDescriptionKey: msg }];
        }
        if (completion) dispatch_async(dispatch_get_main_queue(), ^{ completion(dict, outErr); });
    }];
    [task resume];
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
