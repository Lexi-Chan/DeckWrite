#import "DWDeckViewController.h"
#import "DWDeckClient.h"

@interface DWDeckViewController () <UITextFieldDelegate>
@property (nonatomic, strong) DWHost *host;
@property (nonatomic, strong) UIScrollView *scrollView;
@property (nonatomic, strong) UILabel *statusLabel;
@property (nonatomic, strong) UIImageView *previewImageView;
@property (nonatomic, strong) UIButton *togglePreviewButton;
@property (nonatomic, strong) UIButton *recordNowButton;
@property (nonatomic, strong) UIButton *formatNowButton;
@property (nonatomic, strong) UIButton *stopAuthorButton;
@property (nonatomic, strong) UIButton *abortButton;
@property (nonatomic, strong) UIButton *ejectButton;
@property (nonatomic, strong) UIButton *legacyBrowserButton;

@property (nonatomic, strong) UITextField *delayField;
@property (nonatomic, strong) UITextField *durationField;
@property (nonatomic, strong) UITextField *driveField;
@property (nonatomic, strong) UITextField *labelField;
@property (nonatomic, strong) UISegmentedControl *standardSegment;
@property (nonatomic, strong) UISegmentedControl *qualitySegment;
@property (nonatomic, strong) UIButton *scheduleButton;
@property (nonatomic, strong) UIView *schedulesContainer;

@property (nonatomic, strong) DWMjpegStreamer *streamer;
@property (nonatomic, strong) NSTimer *pollTimer;
@property (nonatomic, assign) BOOL previewPlaying;
@property (nonatomic, assign) BOOL driveInitialized;
@property (nonatomic, copy) NSString *defaultVideoNode;
@property (nonatomic, copy) NSString *defaultAudioId;
@property (nonatomic, copy) NSString *defaultAudioBackend;
@property (nonatomic, strong) NSArray *schedules;
@end

@implementation DWDeckViewController

- (instancetype)initWithHost:(DWHost *)host {
    self = [super init];
    if (self) {
        _host = host;
        _previewPlaying = YES;
        _defaultVideoNode = @"/dev/video0";
        _defaultAudioId = @"";
        _defaultAudioBackend = @"pulse";
        _schedules = @[];
    }
    return self;
}

- (UIButton *)makeButtonWithTitle:(NSString *)title color:(UIColor *)bg target:(SEL)sel {
    UIButton *b = [UIButton buttonWithType:UIButtonTypeSystem];
    b.backgroundColor = bg;
    [b setTitle:title forState:UIControlStateNormal];
    [b setTitleColor:[UIColor whiteColor] forState:UIControlStateNormal];
    b.titleLabel.font = [UIFont boldSystemFontOfSize:13.0];
    b.layer.cornerRadius = 6.0;
    [b addTarget:self action:sel forControlEvents:UIControlEventTouchUpInside];
    return b;
}

- (UITextField *)makeTextFieldWithText:(NSString *)text keyboard:(UIKeyboardType)kb {
    UITextField *tf = [[UITextField alloc] init];
    tf.backgroundColor = [UIColor colorWithRed:0.043 green:0.051 blue:0.063 alpha:1.0];
    tf.textColor = [UIColor whiteColor];
    tf.text = text;
    tf.keyboardType = kb;
    tf.autocorrectionType = UITextAutocorrectionTypeNo;
    tf.font = [UIFont systemFontOfSize:13.0];
    tf.layer.cornerRadius = 6.0;
    tf.layer.borderColor = [UIColor colorWithWhite:0.20 alpha:1.0].CGColor;
    tf.layer.borderWidth = 1.0;
    tf.leftView = [[UIView alloc] initWithFrame:CGRectMake(0, 0, 8, 10)];
    tf.leftViewMode = UITextFieldViewModeAlways;
    tf.delegate = self;
    return tf;
}

- (void)viewDidLoad {
    [super viewDidLoad];
    self.title = self.host.friendlyName ?: @"DeckWrite";
    self.view.backgroundColor = [UIColor colorWithRed:0.043 green:0.051 blue:0.063 alpha:1.0];

    self.scrollView = [[UIScrollView alloc] init];
    self.scrollView.keyboardDismissMode = UIScrollViewKeyboardDismissModeOnDrag;
    [self.view addSubview:self.scrollView];

    self.statusLabel = [[UILabel alloc] init];
    self.statusLabel.backgroundColor = [UIColor colorWithRed:0.071 green:0.082 blue:0.106 alpha:1.0];
    self.statusLabel.textColor = [UIColor whiteColor];
    self.statusLabel.font = [UIFont systemFontOfSize:13.0];
    self.statusLabel.numberOfLines = 0;
    self.statusLabel.layer.cornerRadius = 6.0;
    self.statusLabel.clipsToBounds = YES;
    self.statusLabel.text = @"Connecting to DeckWrite...";
    [self.scrollView addSubview:self.statusLabel];

    self.previewImageView = [[UIImageView alloc] init];
    self.previewImageView.backgroundColor = [UIColor blackColor];
    self.previewImageView.contentMode = UIViewContentModeScaleAspectFit;
    self.previewImageView.layer.cornerRadius = 6.0;
    self.previewImageView.clipsToBounds = YES;
    [self.scrollView addSubview:self.previewImageView];

    self.togglePreviewButton = [self makeButtonWithTitle:@"Pause Live Preview" color:[UIColor colorWithRed:0.12 green:0.14 blue:0.19 alpha:1.0] target:@selector(togglePreview)];
    [self.scrollView addSubview:self.togglePreviewButton];

    self.recordNowButton = [self makeButtonWithTitle:@"Format, Record & Burn" color:[UIColor colorWithRed:0.86 green:0.15 blue:0.15 alpha:1.0] target:@selector(onRecordNow)];
    [self.scrollView addSubview:self.recordNowButton];

    self.formatNowButton = [self makeButtonWithTitle:@"Format Now" color:[UIColor colorWithRed:0.12 green:0.14 blue:0.19 alpha:1.0] target:@selector(onFormatNow)];
    [self.scrollView addSubview:self.formatNowButton];

    self.stopAuthorButton = [self makeButtonWithTitle:@"Stop & Author" color:[UIColor colorWithRed:0.85 green:0.47 blue:0.02 alpha:1.0] target:@selector(onStopAuthor)];
    [self.scrollView addSubview:self.stopAuthorButton];

    self.abortButton = [self makeButtonWithTitle:@"Abort" color:[UIColor colorWithRed:0.20 green:0.25 blue:0.33 alpha:1.0] target:@selector(onAbort)];
    [self.scrollView addSubview:self.abortButton];

    self.ejectButton = [self makeButtonWithTitle:@"Eject" color:[UIColor colorWithRed:0.12 green:0.14 blue:0.19 alpha:1.0] target:@selector(onEject)];
    [self.scrollView addSubview:self.ejectButton];

    self.legacyBrowserButton = [self makeButtonWithTitle:@"Open Legacy Browser Remote (/remote)" color:[UIColor colorWithRed:0.06 green:0.09 blue:0.16 alpha:1.0] target:@selector(onOpenBrowser)];
    [self.scrollView addSubview:self.legacyBrowserButton];

    self.delayField = [self makeTextFieldWithText:@"15" keyboard:UIKeyboardTypeNumberPad];
    [self.scrollView addSubview:self.delayField];

    self.durationField = [self makeTextFieldWithText:@"120" keyboard:UIKeyboardTypeNumberPad];
    [self.scrollView addSubview:self.durationField];

    self.driveField = [self makeTextFieldWithText:@"/dev/sr0" keyboard:UIKeyboardTypeASCIICapable];
    [self.scrollView addSubview:self.driveField];

    self.labelField = [self makeTextFieldWithText:@"REMOTE_RECORDING" keyboard:UIKeyboardTypeASCIICapable];
    [self.scrollView addSubview:self.labelField];

    self.standardSegment = [[UISegmentedControl alloc] initWithItems:@[ @"NTSC", @"PAL" ]];
    self.standardSegment.selectedSegmentIndex = 0;
    self.standardSegment.tintColor = [UIColor lightGrayColor];
    [self.scrollView addSubview:self.standardSegment];

    self.qualitySegment = [[UISegmentedControl alloc] initWithItems:@[ @"Adapt <2.35G", @"Exact 2.35G", @"Fixed 2500k" ]];
    self.qualitySegment.selectedSegmentIndex = 0;
    self.qualitySegment.tintColor = [UIColor lightGrayColor];
    [self.scrollView addSubview:self.qualitySegment];

    self.scheduleButton = [self makeButtonWithTitle:@"Queue Scheduled Recording" color:[UIColor colorWithRed:0.02 green:0.59 blue:0.41 alpha:1.0] target:@selector(onSchedule)];
    [self.scrollView addSubview:self.scheduleButton];

    self.schedulesContainer = [[UIView alloc] init];
    [self.scrollView addSubview:self.schedulesContainer];

    self.streamer = [[DWMjpegStreamer alloc] init];
}

- (void)viewDidAppear:(BOOL)animated {
    [super viewDidAppear:animated];
    [self startPollingAndPreview];
}

- (void)viewWillDisappear:(BOOL)animated {
    [super viewWillDisappear:animated];
    [self.pollTimer invalidate];
    self.pollTimer = nil;
    [self.streamer stop];
}

- (void)startPollingAndPreview {
    [self.pollTimer invalidate];
    [self refreshInfo];
    self.pollTimer = [NSTimer scheduledTimerWithTimeInterval:2.0 target:self selector:@selector(refreshInfo) userInfo:nil repeats:YES];
    if (self.previewPlaying) {
        __weak typeof(self) weakSelf = self;
        [self.streamer startWithUrlString:[self.host.baseUrl stringByAppendingString:@"/api/remote/preview.mjpeg"] onFrame:^(UIImage *image) {
            weakSelf.previewImageView.image = image;
        }];
    }
}

- (void)viewDidLayoutSubviews {
    [super viewDidLayoutSubviews];
    [self layoutControls];
}

- (void)layoutControls {
    CGFloat w = self.view.bounds.size.width;
    CGFloat h = self.view.bounds.size.height;
    self.scrollView.frame = CGRectMake(0, 0, w, h);

    CGFloat pad = 12.0;
    CGFloat cw = w - pad * 2;
    CGFloat y = 12.0;

    self.statusLabel.frame = CGRectMake(pad, y, cw, 56.0);
    y += 64.0;

    CGFloat videoH = MIN(230.0, cw * 0.5625);
    self.previewImageView.frame = CGRectMake(pad, y, cw, videoH);
    y += videoH + 8.0;

    self.togglePreviewButton.frame = CGRectMake(pad, y, cw, 34.0);
    y += 42.0;

    CGFloat recW = cw * 0.63;
    self.recordNowButton.frame = CGRectMake(pad, y, recW, 40.0);
    self.formatNowButton.frame = CGRectMake(pad + recW + 8.0, y, cw - recW - 8.0, 40.0);
    y += 48.0;

    CGFloat thirdW = (cw - 16.0) / 3.0;
    self.stopAuthorButton.frame = CGRectMake(pad, y, thirdW, 36.0);
    self.abortButton.frame = CGRectMake(pad + thirdW + 8.0, y, thirdW, 36.0);
    self.ejectButton.frame = CGRectMake(pad + (thirdW + 8.0) * 2.0, y, thirdW, 36.0);
    y += 44.0;

    self.legacyBrowserButton.frame = CGRectMake(pad, y, cw, 34.0);
    y += 46.0;

    CGFloat halfW = (cw - 8.0) / 2.0;
    self.delayField.frame = CGRectMake(pad, y, halfW, 36.0);
    self.durationField.frame = CGRectMake(pad + halfW + 8.0, y, halfW, 36.0);
    y += 44.0;

    self.driveField.frame = CGRectMake(pad, y, halfW * 0.8, 36.0);
    self.labelField.frame = CGRectMake(pad + halfW * 0.8 + 8.0, y, cw - (halfW * 0.8 + 8.0), 36.0);
    y += 44.0;

    self.standardSegment.frame = CGRectMake(pad, y, cw, 32.0);
    y += 40.0;

    self.qualitySegment.frame = CGRectMake(pad, y, cw, 32.0);
    y += 40.0;

    self.scheduleButton.frame = CGRectMake(pad, y, cw, 40.0);
    y += 50.0;

    CGFloat listH = [self rebuildScheduleRowsWithWidth:cw];
    self.schedulesContainer.frame = CGRectMake(pad, y, cw, listH);
    y += listH + 24.0;

    self.scrollView.contentSize = CGSizeMake(w, y);
}

- (CGFloat)rebuildScheduleRowsWithWidth:(CGFloat)cw {
    for (UIView *sub in [self.schedulesContainer.subviews copy]) {
        [sub removeFromSuperview];
    }
    if (self.schedules.count == 0) {
        UILabel *lbl = [[UILabel alloc] initWithFrame:CGRectMake(0, 0, cw, 28.0)];
        lbl.text = @"No scheduled recordings queued.";
        lbl.textColor = [UIColor colorWithWhite:0.55 alpha:1.0];
        lbl.font = [UIFont systemFontOfSize:12.0];
        [self.schedulesContainer addSubview:lbl];
        return 32.0;
    }

    CGFloat y = 0;
    for (NSUInteger i = 0; i < self.schedules.count; i++) {
        NSDictionary *item = self.schedules[i];
        if (![item isKindOfClass:[NSDictionary class]]) continue;
        NSString *status = [item[@"status"] isKindOfClass:[NSString class]] ? item[@"status"] : @"pending";
        NSString *when = [item[@"scheduledAt"] isKindOfClass:[NSString class]] ? item[@"scheduledAt"] : @"";
        NSDictionary *payload = [item[@"payload"] isKindOfClass:[NSDictionary class]] ? item[@"payload"] : @{};
        NSString *vol = [payload[@"volumeLabel"] isKindOfClass:[NSString class]] ? payload[@"volumeLabel"] : @"DVD";

        UIView *card = [[UIView alloc] initWithFrame:CGRectMake(0, y, cw, 54.0)];
        card.backgroundColor = [UIColor colorWithRed:0.071 green:0.082 blue:0.106 alpha:1.0];
        card.layer.cornerRadius = 6.0;

        BOOL isPending = [status isEqualToString:@"pending"];
        UILabel *lbl = [[UILabel alloc] initWithFrame:CGRectMake(10, 6, isPending ? cw - 90.0 : cw - 20.0, 42.0)];
        lbl.textColor = [UIColor whiteColor];
        lbl.font = [UIFont systemFontOfSize:12.0];
        lbl.numberOfLines = 2;
        lbl.text = [NSString stringWithFormat:@"%@ [%@]\n%@", vol, [status uppercaseString], when];
        [card addSubview:lbl];

        if (isPending) {
            UIButton *btn = [UIButton buttonWithType:UIButtonTypeSystem];
            btn.frame = CGRectMake(cw - 76.0, 11, 66.0, 32.0);
            btn.backgroundColor = [UIColor colorWithRed:0.45 green:0.12 blue:0.12 alpha:1.0];
            [btn setTitle:@"Cancel" forState:UIControlStateNormal];
            [btn setTitleColor:[UIColor whiteColor] forState:UIControlStateNormal];
            btn.titleLabel.font = [UIFont boldSystemFontOfSize:11.0];
            btn.layer.cornerRadius = 4.0;
            btn.tag = (NSInteger)i;
            [btn addTarget:self action:@selector(cancelScheduleByTag:) forControlEvents:UIControlEventTouchUpInside];
            [card addSubview:btn];
        }

        [self.schedulesContainer addSubview:card];
        y += 62.0;
    }
    return y;
}

- (void)cancelScheduleByTag:(UIButton *)sender {
    NSInteger idx = sender.tag;
    if (idx < 0 || (NSUInteger)idx >= self.schedules.count) return;
    NSDictionary *item = self.schedules[(NSUInteger)idx];
    NSString *sid = item[@"id"];
    if (![sid isKindOfClass:[NSString class]]) return;

    NSString *url = [NSString stringWithFormat:@"%@/api/schedule/%@/cancel", self.host.baseUrl, sid];
    __weak typeof(self) weakSelf = self;
    [DWDeckClient postJson:url body:@{} completion:^(NSDictionary *json, NSError *error) {
        if (error) [weakSelf showError:error.localizedDescription];
        [weakSelf refreshInfo];
    }];
}

- (void)togglePreview {
    self.previewPlaying = !self.previewPlaying;
    if (self.previewPlaying) {
        [self.togglePreviewButton setTitle:@"Pause Live Preview" forState:UIControlStateNormal];
        __weak typeof(self) weakSelf = self;
        [self.streamer startWithUrlString:[self.host.baseUrl stringByAppendingString:@"/api/remote/preview.mjpeg"] onFrame:^(UIImage *image) {
            weakSelf.previewImageView.image = image;
        }];
    } else {
        [self.togglePreviewButton setTitle:@"Resume Live Preview" forState:UIControlStateNormal];
        [self.streamer stop];
    }
}

- (void)refreshInfo {
    __weak typeof(self) weakSelf = self;
    [DWDeckClient getRemoteInfo:self.host.baseUrl completion:^(NSDictionary *json, NSError *error) {
        if (error || !json) {
            weakSelf.statusLabel.text = [NSString stringWithFormat:@"Connection warning: %@", error.localizedDescription ?: @"unreachable"];
            return;
        }
        NSDictionary *caps = [json[@"capabilities"] isKindOfClass:[NSDictionary class]] ? json[@"capabilities"] : nil;
        if (caps && !weakSelf.driveInitialized) {
            weakSelf.driveInitialized = YES;
            NSArray *drives = [caps[@"opticalDrives"] isKindOfClass:[NSArray class]] ? caps[@"opticalDrives"] : nil;
            if (drives.count > 0 && [drives[0][@"device"] isKindOfClass:[NSString class]]) {
                weakSelf.driveField.text = drives[0][@"device"];
            } else {
                NSString *osName = [caps[@"hostOs"] isKindOfClass:[NSString class]] ? caps[@"hostOs"] : @"linux";
                if ([osName isEqualToString:@"win32"]) weakSelf.driveField.text = @"D:";
                else if ([osName isEqualToString:@"darwin"]) weakSelf.driveField.text = @"drutil:1";
            }
            NSArray *vids = [caps[@"linuxVideoDevices"] isKindOfClass:[NSArray class]] ? caps[@"linuxVideoDevices"] : nil;
            if (vids.count > 0 && [vids[0][@"device"] isKindOfClass:[NSString class]]) {
                weakSelf.defaultVideoNode = vids[0][@"device"];
            }
            NSArray *auds = [caps[@"linuxAudioDevices"] isKindOfClass:[NSArray class]] ? caps[@"linuxAudioDevices"] : nil;
            if (auds.count > 0) {
                weakSelf.defaultAudioId = [auds[0][@"id"] isKindOfClass:[NSString class]] ? auds[0][@"id"] : @"";
                weakSelf.defaultAudioBackend = [auds[0][@"backend"] isKindOfClass:[NSString class]] ? auds[0][@"backend"] : @"pulse";
            }
        }

        NSDictionary *job = [json[@"jobState"] isKindOfClass:[NSDictionary class]] ? json[@"jobState"] : @{};
        NSString *phase = [[job[@"phase"] isKindOfClass:[NSString class]] ? job[@"phase"] : @"idle" uppercaseString];
        double mb = [job[@"tempMpgBytes"] doubleValue] / (1024.0 * 1024.0);
        NSInteger rem = [job[@"remainingSeconds"] integerValue];
        NSInteger vKbps = [job[@"videoBitrateKbps"] integerValue];
        NSInteger aKbps = [job[@"audioBitrateKbps"] integerValue];
        weakSelf.statusLabel.text = [NSString stringWithFormat:@"Phase: %@  •  Left %lds  •  MPG %.1f MB\n%ld kbps MPEG-2 / %ld kbps AC-3",
            phase, (long)rem, mb, (long)vKbps, (long)aKbps];

        NSArray *preFmt = [job[@"preFormattedDrives"] isKindOfClass:[NSArray class]] ? job[@"preFormattedDrives"] : @[];
        BOOL isPreFmt = [preFmt containsObject:weakSelf.driveField.text ?: @""];
        [weakSelf.recordNowButton setTitle:(isPreFmt ? @"Record & Burn" : @"Format, Record & Burn") forState:UIControlStateNormal];

        weakSelf.schedules = [json[@"schedules"] isKindOfClass:[NSArray class]] ? json[@"schedules"] : @[];
        [weakSelf layoutControls];
    }];
}

- (NSDictionary *)buildPayloadDict {
    NSInteger durMins = MAX(1, [self.durationField.text integerValue] ?: 120);
    NSString *std = self.standardSegment.selectedSegmentIndex == 1 ? @"pal" : @"ntsc";
    NSInteger qIdx = self.qualitySegment.selectedSegmentIndex;
    NSString *qMode = qIdx == 1 ? @"lock-235" : (qIdx == 2 ? @"fixed-2500" : @"adaptive-235");

    NSMutableDictionary *d = [NSMutableDictionary dictionaryWithDictionary:@{
        @"captureEngine": @"linux-v4l2",
        @"drive": self.driveField.text ?: @"/dev/sr0",
        @"volumeLabel": self.labelField.text ?: @"REMOTE_RECORDING",
        @"tvStandard": std,
        @"aspectRatio": @"16:9",
        @"formatMode": @"quick",
        @"qualityMode": qMode,
        @"durationSeconds": @(durMins * 60),
        @"linuxVideoDevice": self.defaultVideoNode ?: @"/dev/video0",
        @"linuxAudioBackend": self.defaultAudioBackend ?: @"pulse",
        @"cpuProfile": @"standard"
    }];
    if (self.defaultAudioId.length > 0) {
        d[@"linuxAudioDevice"] = self.defaultAudioId;
    }
    return d;
}

- (void)onRecordNow {
    [self.view endEditing:YES];
    NSData *jsonData = [NSJSONSerialization dataWithJSONObject:[self buildPayloadDict] options:0 error:nil];
    NSString *jsonStr = [[NSString alloc] initWithData:jsonData encoding:NSUTF8StringEncoding];
    NSString *inner = [NSString stringWithFormat:@"<PayloadJson>%@</PayloadJson>", [DWDeckClient escapeXml:jsonStr]];
    __weak typeof(self) weakSelf = self;
    [DWDeckClient sendSoapAction:self.host.baseUrl action:@"StartRecording" innerXml:inner completion:^(NSError *error) {
        if (error) [weakSelf showError:error.localizedDescription];
        [weakSelf refreshInfo];
    }];
}

- (void)onFormatNow {
    [self.view endEditing:YES];
    NSString *inner = [NSString stringWithFormat:@"<Drive>%@</Drive><FormatMode>quick</FormatMode>", [DWDeckClient escapeXml:self.driveField.text]];
    __weak typeof(self) weakSelf = self;
    [DWDeckClient sendSoapAction:self.host.baseUrl action:@"FormatDisc" innerXml:inner completion:^(NSError *error) {
        if (error) [weakSelf showError:error.localizedDescription];
        [weakSelf refreshInfo];
    }];
}

- (void)onStopAuthor {
    __weak typeof(self) weakSelf = self;
    [DWDeckClient sendSoapAction:self.host.baseUrl action:@"StopRecording" innerXml:@"" completion:^(NSError *error) {
        if (error) [weakSelf showError:error.localizedDescription];
        [weakSelf refreshInfo];
    }];
}

- (void)onAbort {
    __weak typeof(self) weakSelf = self;
    [DWDeckClient sendSoapAction:self.host.baseUrl action:@"AbortRecording" innerXml:@"" completion:^(NSError *error) {
        if (error) [weakSelf showError:error.localizedDescription];
        [weakSelf refreshInfo];
    }];
}

- (void)onEject {
    NSString *inner = [NSString stringWithFormat:@"<Drive>%@</Drive>", [DWDeckClient escapeXml:self.driveField.text]];
    __weak typeof(self) weakSelf = self;
    [DWDeckClient sendSoapAction:self.host.baseUrl action:@"EjectDisc" innerXml:inner completion:^(NSError *error) {
        if (error) [weakSelf showError:error.localizedDescription];
        [weakSelf refreshInfo];
    }];
}

- (void)onSchedule {
    [self.view endEditing:YES];
    NSInteger delayMins = MAX(0, [self.delayField.text integerValue]);
    NSDictionary *schedObj = @{
        @"delayMinutes": @(delayMins),
        @"payload": [self buildPayloadDict]
    };
    NSData *jsonData = [NSJSONSerialization dataWithJSONObject:schedObj options:0 error:nil];
    NSString *jsonStr = [[NSString alloc] initWithData:jsonData encoding:NSUTF8StringEncoding];
    NSString *inner = [NSString stringWithFormat:@"<ScheduleJson>%@</ScheduleJson>", [DWDeckClient escapeXml:jsonStr]];
    __weak typeof(self) weakSelf = self;
    [DWDeckClient sendSoapAction:self.host.baseUrl action:@"ScheduleRecording" innerXml:inner completion:^(NSError *error) {
        if (error) [weakSelf showError:error.localizedDescription];
        [weakSelf refreshInfo];
    }];
}

- (void)onOpenBrowser {
    NSURL *url = [NSURL URLWithString:[self.host.baseUrl stringByAppendingString:@"/remote"]];
    if (@available(iOS 10.0, *)) {
        [[UIApplication sharedApplication] openURL:url options:@{} completionHandler:nil];
    } else {
        #pragma clang diagnostic push
        #pragma clang diagnostic ignored "-Wdeprecated-declarations"
        [[UIApplication sharedApplication] openURL:url];
        #pragma clang diagnostic pop
    }
}

- (BOOL)textFieldShouldReturn:(UITextField *)textField {
    [textField resignFirstResponder];
    return YES;
}

- (void)showError:(NSString *)msg {
    UIAlertController *ac = [UIAlertController alertControllerWithTitle:@"DeckWrite Error" message:msg preferredStyle:UIAlertControllerStyleAlert];
    [ac addAction:[UIAlertAction actionWithTitle:@"OK" style:UIAlertActionStyleDefault handler:nil]];
    [self presentViewController:ac animated:YES completion:nil];
}

@end
