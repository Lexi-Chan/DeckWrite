#import "DWDeckViewController.h"
#import "DWDeckClient.h"

@interface DWDeckViewController () <UITextFieldDelegate>
@property (nonatomic, strong) DWHost *host;
@property (nonatomic, strong) UIScrollView *scrollView;
@property (nonatomic, strong) UILabel *statusLabel;
@property (nonatomic, strong) UIImageView *previewImageView;
@property (nonatomic, strong) UIButton *wakePreviewButton;
@property (nonatomic, strong) UIButton *toggleAudioButton;
@property (nonatomic, strong) UIButton *togglePreviewButton;
@property (nonatomic, strong) UIButton *recordNowButton;
@property (nonatomic, strong) UIButton *formatNowButton;
@property (nonatomic, strong) UIButton *stopAuthorButton;
@property (nonatomic, strong) UIButton *abortButton;
@property (nonatomic, strong) UIButton *ejectButton;
@property (nonatomic, strong) UIButton *legacyBrowserButton;

@property (nonatomic, strong) UISegmentedControl *engineSegment;
@property (nonatomic, strong) UIButton *videoDeviceButton;
@property (nonatomic, strong) UIButton *audioDeviceButton;
@property (nonatomic, strong) UITextField *delayField;
@property (nonatomic, strong) UITextField *durationField;
@property (nonatomic, strong) UITextField *driveField;
@property (nonatomic, strong) UITextField *labelField;
@property (nonatomic, strong) UISegmentedControl *standardSegment;
@property (nonatomic, strong) UISegmentedControl *qualitySegment;
@property (nonatomic, strong) UIButton *scheduleButton;
@property (nonatomic, strong) UIView *schedulesContainer;

@property (nonatomic, strong) DWMjpegStreamer *streamer;
@property (nonatomic, strong) DWAudioStreamer *audioStreamer;
@property (nonatomic, strong) NSTimer *pollTimer;
@property (nonatomic, assign) BOOL previewPlaying;
@property (nonatomic, assign) BOOL audioPlaying;
@property (nonatomic, assign) BOOL driveInitialized;
@property (nonatomic, assign) BOOL devicesInitialized;
@property (nonatomic, assign) BOOL engineInitialized;
@property (nonatomic, copy) NSString *lastSchedulesKey;
@property (nonatomic, strong) UILabel *noticeLabel;

@property (nonatomic, copy) NSString *hostOs;
@property (nonatomic, strong) NSDictionary *cachedCaps;
@property (nonatomic, strong) NSDictionary *cachedBrowserDevices;
@property (nonatomic, copy) NSString *selectedDirectVideoId;
@property (nonatomic, copy) NSString *selectedDirectVideoLabel;
@property (nonatomic, copy) NSString *selectedDirectAudioId;
@property (nonatomic, copy) NSString *selectedDirectAudioBackend;
@property (nonatomic, copy) NSString *selectedDirectAudioLabel;
@property (nonatomic, copy) NSString *selectedBrowserVideoId;
@property (nonatomic, copy) NSString *selectedBrowserVideoLabel;
@property (nonatomic, copy) NSString *selectedBrowserAudioId;
@property (nonatomic, copy) NSString *selectedBrowserAudioLabel;
@property (nonatomic, strong) NSArray *schedules;
@end

@implementation DWDeckViewController

- (instancetype)initWithHost:(DWHost *)host {
    self = [super init];
    if (self) {
        _host = host;
        _previewPlaying = YES;
        _audioPlaying = YES;
        _hostOs = @"linux";
        _selectedDirectVideoId = @"/dev/video0";
        _selectedDirectVideoLabel = @"/dev/video0 (Default)";
        _selectedDirectAudioId = @"";
        _selectedDirectAudioBackend = @"pulse";
        _selectedDirectAudioLabel = @"No Audio / Silent";
        _selectedBrowserVideoId = @"";
        _selectedBrowserVideoLabel = @"Default Browser Video";
        _selectedBrowserAudioId = @"";
        _selectedBrowserAudioLabel = @"Default Browser Audio";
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
    b.titleLabel.lineBreakMode = NSLineBreakByTruncatingTail;
    b.contentEdgeInsets = UIEdgeInsetsMake(0, 8, 0, 8);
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

    self.wakePreviewButton = [self makeButtonWithTitle:@"Wake Feed" color:[UIColor colorWithRed:0.12 green:0.23 blue:0.54 alpha:1.0] target:@selector(onWakePreview)];
    [self.scrollView addSubview:self.wakePreviewButton];

    self.toggleAudioButton = [self makeButtonWithTitle:@"Audio: On" color:[UIColor colorWithRed:0.02 green:0.47 blue:0.34 alpha:1.0] target:@selector(toggleAudio)];
    [self.scrollView addSubview:self.toggleAudioButton];

    self.togglePreviewButton = [self makeButtonWithTitle:@"Pause Video" color:[UIColor colorWithRed:0.12 green:0.14 blue:0.19 alpha:1.0] target:@selector(togglePreview)];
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

    NSString *browserTitle = self.host.otgMode ? @"Open OTG Web App (/otg)" : @"Open Legacy Browser Remote (/remote)";
    self.legacyBrowserButton = [self makeButtonWithTitle:browserTitle color:[UIColor colorWithRed:0.06 green:0.09 blue:0.16 alpha:1.0] target:@selector(onOpenBrowser)];
    [self.scrollView addSubview:self.legacyBrowserButton];

    self.engineSegment = [[UISegmentedControl alloc] initWithItems:@[ @"Direct Hardware", @"Browser Capture" ]];
    self.engineSegment.selectedSegmentIndex = 0;
    self.engineSegment.tintColor = [UIColor lightGrayColor];
    [self.engineSegment addTarget:self action:@selector(onEngineChanged) forControlEvents:UIControlEventValueChanged];
    [self.scrollView addSubview:self.engineSegment];

    self.videoDeviceButton = [self makeButtonWithTitle:@"Video: Default" color:[UIColor colorWithRed:0.11 green:0.13 blue:0.18 alpha:1.0] target:@selector(onPickVideoDevice:)];
    self.videoDeviceButton.contentHorizontalAlignment = UIControlContentHorizontalAlignmentLeft;
    [self.scrollView addSubview:self.videoDeviceButton];

    self.audioDeviceButton = [self makeButtonWithTitle:@"Audio: Default" color:[UIColor colorWithRed:0.11 green:0.13 blue:0.18 alpha:1.0] target:@selector(onPickAudioDevice:)];
    self.audioDeviceButton.contentHorizontalAlignment = UIControlContentHorizontalAlignmentLeft;
    [self.scrollView addSubview:self.audioDeviceButton];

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
    self.audioStreamer = [[DWAudioStreamer alloc] init];

    self.noticeLabel = [[UILabel alloc] init];
    self.noticeLabel.backgroundColor = [UIColor colorWithRed:0.06 green:0.16 blue:0.12 alpha:0.95];
    self.noticeLabel.textColor = [UIColor whiteColor];
    self.noticeLabel.font = [UIFont boldSystemFontOfSize:12.5];
    self.noticeLabel.textAlignment = NSTextAlignmentCenter;
    self.noticeLabel.numberOfLines = 2;
    self.noticeLabel.layer.cornerRadius = 8.0;
    self.noticeLabel.clipsToBounds = YES;
    self.noticeLabel.alpha = 0.0;
    [self.view addSubview:self.noticeLabel];

    [self updateDeviceButtonTitles];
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
    [self.audioStreamer stop];
}

- (NSString *)authToken {
    return self.host.otgMode ? self.host.otgToken : nil;
}

- (NSString *)previewMjpegUrl {
    return self.host.otgMode
        ? [self.host.baseUrl stringByAppendingString:@"/api/otg/preview.mjpeg?fps=12"]
        : [self.host.baseUrl stringByAppendingString:@"/api/remote/preview.mjpeg"];
}

- (NSString *)previewPcmUrl {
    return self.host.otgMode
        ? [self.host.baseUrl stringByAppendingString:@"/api/otg/preview.pcm"]
        : [self.host.baseUrl stringByAppendingString:@"/api/remote/preview.pcm"];
}

- (void)startPollingAndPreview {
    [self.pollTimer invalidate];
    [self refreshInfo];
    self.pollTimer = [NSTimer scheduledTimerWithTimeInterval:2.0 target:self selector:@selector(refreshInfo) userInfo:nil repeats:YES];
    if (self.previewPlaying) {
        __weak typeof(self) weakSelf = self;
        [self.streamer startWithUrlString:[self previewMjpegUrl] bearerToken:[self authToken] onFrame:^(UIImage *image) {
            weakSelf.previewImageView.image = image;
        }];
    }
    if (self.audioPlaying) {
        [self.audioStreamer startWithUrlString:[self previewPcmUrl] bearerToken:[self authToken]];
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
    self.noticeLabel.frame = CGRectMake(16.0, MAX(24.0, h - 72.0), w - 32.0, 44.0);

    CGFloat pad = 12.0;
    CGFloat cw = w - pad * 2;
    CGFloat y = 12.0;

    self.statusLabel.frame = CGRectMake(pad, y, cw, 56.0);
    y += 64.0;

    CGFloat videoH = MIN(230.0, cw * 0.5625);
    self.previewImageView.frame = CGRectMake(pad, y, cw, videoH);
    y += videoH + 8.0;

    CGFloat halfW = (cw - 8.0) / 2.0;
    CGFloat thirdMediaW = (cw - 16.0) / 3.0;
    self.wakePreviewButton.frame = CGRectMake(pad, y, thirdMediaW, 34.0);
    self.toggleAudioButton.frame = CGRectMake(pad + thirdMediaW + 8.0, y, thirdMediaW, 34.0);
    self.togglePreviewButton.frame = CGRectMake(pad + (thirdMediaW + 8.0) * 2.0, y, thirdMediaW, 34.0);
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

    self.engineSegment.frame = CGRectMake(pad, y, cw, 32.0);
    y += 40.0;

    self.videoDeviceButton.frame = CGRectMake(pad, y, cw, 36.0);
    y += 42.0;

    self.audioDeviceButton.frame = CGRectMake(pad, y, cw, 36.0);
    y += 44.0;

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

- (void)updateDeviceButtonTitles {
    BOOL isBrowser = (self.engineSegment.selectedSegmentIndex == 1);
    NSString *vLabel = isBrowser ? self.selectedBrowserVideoLabel : self.selectedDirectVideoLabel;
    NSString *aLabel = isBrowser ? self.selectedBrowserAudioLabel : self.selectedDirectAudioLabel;
    [self.videoDeviceButton setTitle:[NSString stringWithFormat:@"Video Device: %@", vLabel ?: @"Default"] forState:UIControlStateNormal];
    [self.audioDeviceButton setTitle:[NSString stringWithFormat:@"Audio Device: %@", aLabel ?: @"Default"] forState:UIControlStateNormal];
}

- (void)onEngineChanged {
    [self updateDeviceButtonTitles];
}

- (void)onPickVideoDevice:(UIButton *)sender {
    [self.view endEditing:YES];
    BOOL isBrowser = (self.engineSegment.selectedSegmentIndex == 1);
    UIAlertController *ac = [UIAlertController alertControllerWithTitle:@"Select Video Capture Device"
                                                               message:isBrowser ? @"Desktop browser cameras/capture cards" : @"Host direct capture devices"
                                                        preferredStyle:UIAlertControllerStyleActionSheet];
    __weak typeof(self) weakSelf = self;

    if (isBrowser) {
        NSArray *bv = [self.cachedBrowserDevices[@"videoDevices"] isKindOfClass:[NSArray class]]
            ? self.cachedBrowserDevices[@"videoDevices"]
            : @[];
        if (bv.count == 0) {
            [ac addAction:[UIAlertAction actionWithTitle:@"Default Browser Video" style:UIAlertActionStyleDefault handler:^(UIAlertAction *a) {
                weakSelf.selectedBrowserVideoId = @"";
                weakSelf.selectedBrowserVideoLabel = @"Default Browser Video";
                [weakSelf updateDeviceButtonTitles];
            }]];
        } else {
            for (NSUInteger i = 0; i < bv.count; i++) {
                NSDictionary *item = bv[i];
                NSString *devId = [item[@"deviceId"] isKindOfClass:[NSString class]] ? item[@"deviceId"] : @"";
                NSString *lbl = [item[@"label"] isKindOfClass:[NSString class]] ? item[@"label"] : [NSString stringWithFormat:@"Camera %lu", (unsigned long)(i + 1)];
                [ac addAction:[UIAlertAction actionWithTitle:lbl style:UIAlertActionStyleDefault handler:^(UIAlertAction *a) {
                    weakSelf.selectedBrowserVideoId = devId;
                    weakSelf.selectedBrowserVideoLabel = lbl;
                    [weakSelf updateDeviceButtonTitles];
                }]];
            }
        }
    } else {
        NSArray *lv = [self.cachedCaps[@"linuxVideoDevices"] isKindOfClass:[NSArray class]]
            ? self.cachedCaps[@"linuxVideoDevices"]
            : @[];
        if (lv.count == 0) {
            NSString *defId = [self.hostOs isEqualToString:@"darwin"] ? @"0" : @"/dev/video0";
            [ac addAction:[UIAlertAction actionWithTitle:defId style:UIAlertActionStyleDefault handler:^(UIAlertAction *a) {
                weakSelf.selectedDirectVideoId = defId;
                weakSelf.selectedDirectVideoLabel = defId;
                [weakSelf updateDeviceButtonTitles];
            }]];
        } else {
            for (NSDictionary *item in lv) {
                NSString *dev = [item[@"device"] isKindOfClass:[NSString class]] ? item[@"device"] : @"/dev/video0";
                NSString *name = [item[@"name"] isKindOfClass:[NSString class]] ? item[@"name"] : dev;
                NSString *title = [NSString stringWithFormat:@"%@ (%@)", name, dev];
                [ac addAction:[UIAlertAction actionWithTitle:title style:UIAlertActionStyleDefault handler:^(UIAlertAction *a) {
                    weakSelf.selectedDirectVideoId = dev;
                    weakSelf.selectedDirectVideoLabel = title;
                    [weakSelf updateDeviceButtonTitles];
                }]];
            }
        }
    }

    [ac addAction:[UIAlertAction actionWithTitle:@"Cancel" style:UIAlertActionStyleCancel handler:nil]];
    if (ac.popoverPresentationController) {
        ac.popoverPresentationController.sourceView = sender;
        ac.popoverPresentationController.sourceRect = sender.bounds;
    }
    [self presentViewController:ac animated:YES completion:nil];
}

- (void)onPickAudioDevice:(UIButton *)sender {
    [self.view endEditing:YES];
    BOOL isBrowser = (self.engineSegment.selectedSegmentIndex == 1);
    UIAlertController *ac = [UIAlertController alertControllerWithTitle:@"Select Audio Capture Device"
                                                               message:isBrowser ? @"Desktop browser microphones / line-in" : @"Host direct audio inputs"
                                                        preferredStyle:UIAlertControllerStyleActionSheet];
    __weak typeof(self) weakSelf = self;

    if (isBrowser) {
        [ac addAction:[UIAlertAction actionWithTitle:@"Default Browser Audio" style:UIAlertActionStyleDefault handler:^(UIAlertAction *a) {
            weakSelf.selectedBrowserAudioId = @"";
            weakSelf.selectedBrowserAudioLabel = @"Default Browser Audio";
            [weakSelf updateDeviceButtonTitles];
        }]];
        NSArray *ba = [self.cachedBrowserDevices[@"audioDevices"] isKindOfClass:[NSArray class]]
            ? self.cachedBrowserDevices[@"audioDevices"]
            : @[];
        for (NSUInteger i = 0; i < ba.count; i++) {
            NSDictionary *item = ba[i];
            NSString *devId = [item[@"deviceId"] isKindOfClass:[NSString class]] ? item[@"deviceId"] : @"";
            NSString *lbl = [item[@"label"] isKindOfClass:[NSString class]] ? item[@"label"] : [NSString stringWithFormat:@"Audio %lu", (unsigned long)(i + 1)];
            [ac addAction:[UIAlertAction actionWithTitle:lbl style:UIAlertActionStyleDefault handler:^(UIAlertAction *a) {
                weakSelf.selectedBrowserAudioId = devId;
                weakSelf.selectedBrowserAudioLabel = lbl;
                [weakSelf updateDeviceButtonTitles];
            }]];
        }
    } else {
        [ac addAction:[UIAlertAction actionWithTitle:@"No Audio / Silent" style:UIAlertActionStyleDefault handler:^(UIAlertAction *a) {
            weakSelf.selectedDirectAudioId = @"";
            weakSelf.selectedDirectAudioBackend = @"pulse";
            weakSelf.selectedDirectAudioLabel = @"No Audio / Silent";
            [weakSelf updateDeviceButtonTitles];
        }]];
        NSArray *la = [self.cachedCaps[@"linuxAudioDevices"] isKindOfClass:[NSArray class]]
            ? self.cachedCaps[@"linuxAudioDevices"]
            : @[];
        for (NSDictionary *item in la) {
            NSString *devId = [item[@"id"] isKindOfClass:[NSString class]] ? item[@"id"] : @"";
            NSString *backend = [item[@"backend"] isKindOfClass:[NSString class]] ? item[@"backend"] : @"pulse";
            NSString *lbl = [item[@"label"] isKindOfClass:[NSString class]] ? item[@"label"] : devId;
            [ac addAction:[UIAlertAction actionWithTitle:lbl style:UIAlertActionStyleDefault handler:^(UIAlertAction *a) {
                weakSelf.selectedDirectAudioId = devId;
                weakSelf.selectedDirectAudioBackend = backend;
                weakSelf.selectedDirectAudioLabel = lbl;
                [weakSelf updateDeviceButtonTitles];
            }]];
        }
    }

    [ac addAction:[UIAlertAction actionWithTitle:@"Cancel" style:UIAlertActionStyleCancel handler:nil]];
    if (ac.popoverPresentationController) {
        ac.popoverPresentationController.sourceView = sender;
        ac.popoverPresentationController.sourceRect = sender.bounds;
    }
    [self presentViewController:ac animated:YES completion:nil];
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
        NSString *eng = [payload[@"captureEngine"] isKindOfClass:[NSString class]] ? payload[@"captureEngine"] : @"linux-v4l2";
        NSString *vDesc = [eng isEqualToString:@"browser-stream"]
            ? ([payload[@"browserVideoDeviceId"] isKindOfClass:[NSString class]] && [payload[@"browserVideoDeviceId"] length] > 0 ? payload[@"browserVideoDeviceId"] : @"Default Browser Video")
            : ([payload[@"linuxVideoDevice"] isKindOfClass:[NSString class]] ? payload[@"linuxVideoDevice"] : @"/dev/video0");
        NSString *aDesc = [eng isEqualToString:@"browser-stream"]
            ? ([payload[@"browserAudioDeviceId"] isKindOfClass:[NSString class]] && [payload[@"browserAudioDeviceId"] length] > 0 ? payload[@"browserAudioDeviceId"] : @"Default Browser Audio")
            : ([payload[@"linuxAudioDevice"] isKindOfClass:[NSString class]] && [payload[@"linuxAudioDevice"] length] > 0 ? payload[@"linuxAudioDevice"] : @"Silent");

        UIView *card = [[UIView alloc] initWithFrame:CGRectMake(0, y, cw, 66.0)];
        card.backgroundColor = [UIColor colorWithRed:0.071 green:0.082 blue:0.106 alpha:1.0];
        card.layer.cornerRadius = 6.0;

        BOOL isPending = [status isEqualToString:@"pending"];
        UILabel *lbl = [[UILabel alloc] initWithFrame:CGRectMake(10, 6, isPending ? cw - 90.0 : cw - 20.0, 54.0)];
        lbl.textColor = [UIColor whiteColor];
        lbl.font = [UIFont systemFontOfSize:11.5];
        lbl.numberOfLines = 3;
        lbl.text = [NSString stringWithFormat:@"%@ [%@]\n%@\nVid: %@ • Aud: %@", vol, [status uppercaseString], when, vDesc, aDesc];
        [card addSubview:lbl];

        if (isPending) {
            UIButton *btn = [UIButton buttonWithType:UIButtonTypeSystem];
            btn.frame = CGRectMake(cw - 76.0, 17, 66.0, 32.0);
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
        y += 74.0;
    }
    return y;
}

- (void)cancelScheduleByTag:(UIButton *)sender {
    NSInteger idx = sender.tag;
    if (idx < 0 || (NSUInteger)idx >= self.schedules.count) return;
    NSDictionary *item = self.schedules[(NSUInteger)idx];
    NSString *sid = item[@"id"];
    if (![sid isKindOfClass:[NSString class]]) return;

    NSString *fmt = self.host.otgMode ? @"%@/api/otg/schedule/%@/cancel" : @"%@/api/schedule/%@/cancel";
    NSString *url = [NSString stringWithFormat:fmt, self.host.baseUrl, sid];
    __weak typeof(self) weakSelf = self;
    [DWDeckClient postJson:url body:@{} bearerToken:[self authToken] completion:^(NSDictionary *json, NSError *error) {
        if (error) [weakSelf showError:error.localizedDescription];
        [weakSelf refreshInfo];
    }];
}

- (void)onWakePreview {
    [self showNotice:@"Waking capture input..."];
    NSMutableDictionary *body = [NSMutableDictionary dictionary];
    if (self.engineSegment.selectedSegmentIndex == 0) {
        if (self.selectedDirectVideoId.length > 0) body[@"videoDevice"] = self.selectedDirectVideoId;
        if (self.selectedDirectAudioId.length > 0) {
            body[@"audioDevice"] = self.selectedDirectAudioId;
            body[@"audioBackend"] = self.selectedDirectAudioBackend ?: @"pulse";
        }
    }
    NSString *endpoint = self.host.otgMode ? @"/api/otg/preview/start" : @"/api/preview/v4l2/start";
    __weak typeof(self) weakSelf = self;
    [DWDeckClient postJson:[self.host.baseUrl stringByAppendingString:endpoint]
                      body:body
               bearerToken:[self authToken]
                completion:^(NSDictionary *json, NSError *error) {
        if (error) {
            [weakSelf showError:error.localizedDescription];
            return;
        }
        [weakSelf showNotice:@"Capture feed awakened."];
        if (weakSelf.previewPlaying) {
            [weakSelf.streamer startWithUrlString:[weakSelf previewMjpegUrl] bearerToken:[weakSelf authToken] onFrame:^(UIImage *image) {
                weakSelf.previewImageView.image = image;
            }];
        }
        if (weakSelf.audioPlaying) {
            [weakSelf.audioStreamer startWithUrlString:[weakSelf previewPcmUrl] bearerToken:[weakSelf authToken]];
        }
    }];
}

- (void)toggleAudio {
    self.audioPlaying = !self.audioPlaying;
    if (self.audioPlaying) {
        [self.toggleAudioButton setTitle:@"Audio: On" forState:UIControlStateNormal];
        self.toggleAudioButton.backgroundColor = [UIColor colorWithRed:0.02 green:0.47 blue:0.34 alpha:1.0];
        [self.audioStreamer startWithUrlString:[self previewPcmUrl] bearerToken:[self authToken]];
    } else {
        [self.toggleAudioButton setTitle:@"Audio: Muted" forState:UIControlStateNormal];
        self.toggleAudioButton.backgroundColor = [UIColor colorWithRed:0.20 green:0.25 blue:0.33 alpha:1.0];
        [self.audioStreamer stop];
    }
}

- (void)togglePreview {
    self.previewPlaying = !self.previewPlaying;
    if (self.previewPlaying) {
        [self.togglePreviewButton setTitle:@"Pause Video" forState:UIControlStateNormal];
        __weak typeof(self) weakSelf = self;
        [self.streamer startWithUrlString:[self previewMjpegUrl] bearerToken:[self authToken] onFrame:^(UIImage *image) {
            weakSelf.previewImageView.image = image;
        }];
    } else {
        [self.togglePreviewButton setTitle:@"Resume Video" forState:UIControlStateNormal];
        [self.streamer stop];
    }
}

- (void)refreshInfo {
    __weak typeof(self) weakSelf = self;
    DWJsonCompletion handleInfo = ^(NSDictionary *json, NSError *error) {
        if (error || !json) {
            if (weakSelf.host.otgMode && error.code == 401) {
                [weakSelf.pollTimer invalidate];
                weakSelf.pollTimer = nil;
                [weakSelf.streamer stop];
                [weakSelf.audioStreamer stop];
                weakSelf.statusLabel.text = @"OTG session expired. Return and reconnect with your passcode.";
                [weakSelf showNotice:@"OTG session expired — sign in again."];
                return;
            }
            weakSelf.statusLabel.text = [NSString stringWithFormat:@"Connection warning: %@", error.localizedDescription ?: @"unreachable"];
            return;
        }
        NSDictionary *caps = [json[@"capabilities"] isKindOfClass:[NSDictionary class]] ? json[@"capabilities"] : nil;
        NSDictionary *bdev = [json[@"browserDevices"] isKindOfClass:[NSDictionary class]] ? json[@"browserDevices"] : nil;
        if (caps) weakSelf.cachedCaps = caps;
        if (bdev) weakSelf.cachedBrowserDevices = bdev;

        if (caps && !weakSelf.driveInitialized) {
            weakSelf.driveInitialized = YES;
            NSString *osName = [caps[@"hostOs"] isKindOfClass:[NSString class]] ? caps[@"hostOs"] : @"linux";
            weakSelf.hostOs = osName;
            NSArray *drives = [caps[@"opticalDrives"] isKindOfClass:[NSArray class]] ? caps[@"opticalDrives"] : nil;
            if (drives.count > 0 && [drives[0][@"device"] isKindOfClass:[NSString class]]) {
                weakSelf.driveField.text = drives[0][@"device"];
            } else {
                if ([osName isEqualToString:@"win32"]) weakSelf.driveField.text = @"D:";
                else if ([osName isEqualToString:@"darwin"]) weakSelf.driveField.text = @"drutil:1";
            }
        }

        if (caps && !weakSelf.devicesInitialized) {
            weakSelf.devicesInitialized = YES;
            NSArray *vids = [caps[@"linuxVideoDevices"] isKindOfClass:[NSArray class]] ? caps[@"linuxVideoDevices"] : nil;
            if (vids.count > 0 && [vids[0][@"device"] isKindOfClass:[NSString class]]) {
                weakSelf.selectedDirectVideoId = vids[0][@"device"];
                NSString *vName = [vids[0][@"name"] isKindOfClass:[NSString class]] ? vids[0][@"name"] : weakSelf.selectedDirectVideoId;
                weakSelf.selectedDirectVideoLabel = [NSString stringWithFormat:@"%@ (%@)", vName, weakSelf.selectedDirectVideoId];
            }
            NSArray *auds = [caps[@"linuxAudioDevices"] isKindOfClass:[NSArray class]] ? caps[@"linuxAudioDevices"] : nil;
            if (auds.count > 0) {
                weakSelf.selectedDirectAudioId = [auds[0][@"id"] isKindOfClass:[NSString class]] ? auds[0][@"id"] : @"";
                weakSelf.selectedDirectAudioBackend = [auds[0][@"backend"] isKindOfClass:[NSString class]] ? auds[0][@"backend"] : @"pulse";
                weakSelf.selectedDirectAudioLabel = [auds[0][@"label"] isKindOfClass:[NSString class]] ? auds[0][@"label"] : weakSelf.selectedDirectAudioId;
            }
            [weakSelf updateDeviceButtonTitles];
        }

        NSDictionary *job = [json[@"jobState"] isKindOfClass:[NSDictionary class]] ? json[@"jobState"] : @{};
        if (caps && !weakSelf.engineInitialized) {
            weakSelf.engineInitialized = YES;
            NSArray *vids = [caps[@"linuxVideoDevices"] isKindOfClass:[NSArray class]] ? caps[@"linuxVideoDevices"] : @[];
            NSArray *bvids = (bdev && [bdev[@"videoDevices"] isKindOfClass:[NSArray class]]) ? bdev[@"videoDevices"] : @[];
            NSString *curEng = [job[@"captureEngine"] isKindOfClass:[NSString class]] ? job[@"captureEngine"] : @"";
            if (vids.count == 0 && (bvids.count > 0 || [curEng isEqualToString:@"browser-stream"])) {
                weakSelf.engineSegment.selectedSegmentIndex = 1;
                [weakSelf updateDeviceButtonTitles];
            }
        }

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

        NSArray *nextScheds = [json[@"schedules"] isKindOfClass:[NSArray class]] ? json[@"schedules"] : @[];
        NSData *schedData = [NSJSONSerialization dataWithJSONObject:nextScheds options:0 error:nil];
        NSString *schedKey = schedData ? [[NSString alloc] initWithData:schedData encoding:NSUTF8StringEncoding] : @"";
        if (![schedKey isEqualToString:(weakSelf.lastSchedulesKey ?: @"")]) {
            weakSelf.lastSchedulesKey = schedKey;
            weakSelf.schedules = nextScheds;
            [weakSelf layoutControls];
        }
    };
    if (self.host.otgMode) {
        [DWDeckClient getJson:[self.host.baseUrl stringByAppendingString:@"/api/otg/overview"]
                  bearerToken:[self authToken]
                   completion:handleInfo];
    } else {
        [DWDeckClient getRemoteInfo:self.host.baseUrl completion:handleInfo];
    }
}

- (NSDictionary *)buildPayloadDict {
    BOOL isBrowser = (self.engineSegment.selectedSegmentIndex == 1);
    NSInteger durMins = MAX(1, [self.durationField.text integerValue] ?: 120);
    NSString *std = self.standardSegment.selectedSegmentIndex == 1 ? @"pal" : @"ntsc";
    NSInteger qIdx = self.qualitySegment.selectedSegmentIndex;
    NSString *qMode = qIdx == 1 ? @"lock-235" : (qIdx == 2 ? @"fixed-2500" : @"adaptive-235");

    NSMutableDictionary *d = [NSMutableDictionary dictionaryWithDictionary:@{
        @"captureEngine": isBrowser ? @"browser-stream" : @"linux-v4l2",
        @"drive": self.driveField.text ?: @"/dev/sr0",
        @"volumeLabel": self.labelField.text ?: @"REMOTE_RECORDING",
        @"tvStandard": std,
        @"aspectRatio": @"16:9",
        @"formatMode": @"quick",
        @"qualityMode": qMode,
        @"durationSeconds": @(durMins * 60),
        @"cpuProfile": @"standard"
    }];

    if (isBrowser) {
        if (self.selectedBrowserVideoId.length > 0) d[@"browserVideoDeviceId"] = self.selectedBrowserVideoId;
        if (self.selectedBrowserAudioId.length > 0) d[@"browserAudioDeviceId"] = self.selectedBrowserAudioId;
    } else {
        d[@"linuxVideoDevice"] = self.selectedDirectVideoId ?: @"/dev/video0";
        d[@"linuxAudioBackend"] = self.selectedDirectAudioBackend ?: @"pulse";
        if (self.selectedDirectAudioId.length > 0) {
            d[@"linuxAudioDevice"] = self.selectedDirectAudioId;
        }
    }
    return d;
}

- (void)onRecordNow {
    [self.view endEditing:YES];
    [self showNotice:@"Starting recording..."];
    NSDictionary *payload = [self buildPayloadDict];
    __weak typeof(self) weakSelf = self;
    if (self.host.otgMode) {
        [DWDeckClient postJson:[self.host.baseUrl stringByAppendingString:@"/api/otg/job/start"]
                          body:payload
                   bearerToken:[self authToken]
                    completion:^(NSDictionary *json, NSError *error) {
            if (error) [weakSelf showError:error.localizedDescription];
            else [weakSelf showNotice:@"Recording started!"];
            [weakSelf refreshInfo];
        }];
        return;
    }
    NSData *jsonData = [NSJSONSerialization dataWithJSONObject:payload options:0 error:nil];
    NSString *jsonStr = [[NSString alloc] initWithData:jsonData encoding:NSUTF8StringEncoding];
    NSString *inner = [NSString stringWithFormat:@"<PayloadJson>%@</PayloadJson>", [DWDeckClient escapeXml:jsonStr]];
    [DWDeckClient sendSoapAction:self.host.baseUrl action:@"StartRecording" innerXml:inner completion:^(NSError *error) {
        if (error) [weakSelf showError:error.localizedDescription];
        else [weakSelf showNotice:@"Recording started!"];
        [weakSelf refreshInfo];
    }];
}

- (void)onFormatNow {
    [self.view endEditing:YES];
    NSString *drv = self.driveField.text ?: @"";
    [self showNotice:[NSString stringWithFormat:@"Formatting %@...", drv]];
    __weak typeof(self) weakSelf = self;
    if (self.host.otgMode) {
        [DWDeckClient postJson:[self.host.baseUrl stringByAppendingString:@"/api/otg/disc/format"]
                          body:@{ @"drive": drv, @"formatMode": @"quick" }
                   bearerToken:[self authToken]
                    completion:^(NSDictionary *json, NSError *error) {
            if (error) [weakSelf showError:error.localizedDescription];
            else [weakSelf showNotice:@"Disc formatted!"];
            [weakSelf refreshInfo];
        }];
        return;
    }
    NSString *inner = [NSString stringWithFormat:@"<Drive>%@</Drive><FormatMode>quick</FormatMode>", [DWDeckClient escapeXml:drv]];
    [DWDeckClient sendSoapAction:self.host.baseUrl action:@"FormatDisc" innerXml:inner completion:^(NSError *error) {
        if (error) [weakSelf showError:error.localizedDescription];
        else [weakSelf showNotice:@"Disc formatted!"];
        [weakSelf refreshInfo];
    }];
}

- (void)onStopAuthor {
    [self showNotice:@"Stopping recording & authoring DVD..."];
    __weak typeof(self) weakSelf = self;
    if (self.host.otgMode) {
        [DWDeckClient postJson:[self.host.baseUrl stringByAppendingString:@"/api/otg/job/stop"]
                          body:@{}
                   bearerToken:[self authToken]
                    completion:^(NSDictionary *json, NSError *error) {
            if (error) [weakSelf showError:error.localizedDescription];
            else [weakSelf showNotice:@"Authoring DVD-Video..."];
            [weakSelf refreshInfo];
        }];
        return;
    }
    [DWDeckClient sendSoapAction:self.host.baseUrl action:@"StopRecording" innerXml:@"" completion:^(NSError *error) {
        if (error) [weakSelf showError:error.localizedDescription];
        else [weakSelf showNotice:@"Authoring DVD-Video..."];
        [weakSelf refreshInfo];
    }];
}

- (void)onAbort {
    [self showNotice:@"Aborting job..."];
    __weak typeof(self) weakSelf = self;
    if (self.host.otgMode) {
        [DWDeckClient postJson:[self.host.baseUrl stringByAppendingString:@"/api/otg/job/abort"]
                          body:@{}
                   bearerToken:[self authToken]
                    completion:^(NSDictionary *json, NSError *error) {
            if (error) [weakSelf showError:error.localizedDescription];
            else [weakSelf showNotice:@"Abort signal sent."];
            [weakSelf refreshInfo];
        }];
        return;
    }
    [DWDeckClient sendSoapAction:self.host.baseUrl action:@"AbortRecording" innerXml:@"" completion:^(NSError *error) {
        if (error) [weakSelf showError:error.localizedDescription];
        else [weakSelf showNotice:@"Abort signal sent."];
        [weakSelf refreshInfo];
    }];
}

- (void)onEject {
    NSString *drv = self.driveField.text ?: @"";
    [self showNotice:[NSString stringWithFormat:@"Ejecting %@...", drv]];
    __weak typeof(self) weakSelf = self;
    if (self.host.otgMode) {
        [DWDeckClient postJson:[self.host.baseUrl stringByAppendingString:@"/api/otg/disc/eject"]
                          body:@{ @"drive": drv }
                   bearerToken:[self authToken]
                    completion:^(NSDictionary *json, NSError *error) {
            if (error) [weakSelf showError:error.localizedDescription];
            else [weakSelf showNotice:@"Disc tray ejected."];
            [weakSelf refreshInfo];
        }];
        return;
    }
    NSString *inner = [NSString stringWithFormat:@"<Drive>%@</Drive>", [DWDeckClient escapeXml:drv]];
    [DWDeckClient sendSoapAction:self.host.baseUrl action:@"EjectDisc" innerXml:inner completion:^(NSError *error) {
        if (error) [weakSelf showError:error.localizedDescription];
        else [weakSelf showNotice:@"Disc tray ejected."];
        [weakSelf refreshInfo];
    }];
}

- (void)onSchedule {
    [self.view endEditing:YES];
    [self showNotice:@"Queueing scheduled recording..."];
    NSInteger delayMins = MAX(0, [self.delayField.text integerValue]);
    NSDictionary *schedObj = @{
        @"delayMinutes": @(delayMins),
        @"payload": [self buildPayloadDict]
    };
    __weak typeof(self) weakSelf = self;
    if (self.host.otgMode) {
        [DWDeckClient postJson:[self.host.baseUrl stringByAppendingString:@"/api/otg/schedule"]
                          body:schedObj
                   bearerToken:[self authToken]
                    completion:^(NSDictionary *json, NSError *error) {
            if (error) [weakSelf showError:error.localizedDescription];
            else [weakSelf showNotice:@"Scheduled recording queued."];
            [weakSelf refreshInfo];
        }];
        return;
    }
    NSData *jsonData = [NSJSONSerialization dataWithJSONObject:schedObj options:0 error:nil];
    NSString *jsonStr = [[NSString alloc] initWithData:jsonData encoding:NSUTF8StringEncoding];
    NSString *inner = [NSString stringWithFormat:@"<ScheduleJson>%@</ScheduleJson>", [DWDeckClient escapeXml:jsonStr]];
    [DWDeckClient sendSoapAction:self.host.baseUrl action:@"ScheduleRecording" innerXml:inner completion:^(NSError *error) {
        if (error) [weakSelf showError:error.localizedDescription];
        else [weakSelf showNotice:@"Scheduled recording queued."];
        [weakSelf refreshInfo];
    }];
}

- (void)onOpenBrowser {
    NSString *path = self.host.otgMode ? @"/otg" : @"/remote";
    NSURL *url = [NSURL URLWithString:[self.host.baseUrl stringByAppendingString:path]];
    UIApplication *app = [UIApplication sharedApplication];
    if ([app respondsToSelector:@selector(openURL:options:completionHandler:)]) {
        [app openURL:url options:@{} completionHandler:nil];
    } else {
        #pragma clang diagnostic push
        #pragma clang diagnostic ignored "-Wdeprecated-declarations"
        [app openURL:url];
        #pragma clang diagnostic pop
    }
}

- (BOOL)textFieldShouldReturn:(UITextField *)textField {
    [textField resignFirstResponder];
    return YES;
}

- (void)showNotice:(NSString *)msg {
    self.noticeLabel.text = msg ?: @"";
    [self.view bringSubviewToFront:self.noticeLabel];
    self.noticeLabel.alpha = 1.0;
    __weak typeof(self) weakSelf = self;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(2.4 * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
        if ([weakSelf.noticeLabel.text isEqualToString:(msg ?: @"")]) {
            weakSelf.noticeLabel.alpha = 0.0;
        }
    });
}

- (void)showError:(NSString *)msg {
    UIAlertController *ac = [UIAlertController alertControllerWithTitle:@"DeckWrite Error" message:msg preferredStyle:UIAlertControllerStyleAlert];
    [ac addAction:[UIAlertAction actionWithTitle:@"OK" style:UIAlertActionStyleDefault handler:nil]];
    [self presentViewController:ac animated:YES completion:nil];
}

@end
