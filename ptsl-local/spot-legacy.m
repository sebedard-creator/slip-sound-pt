#import <AppKit/AppKit.h>
#import <CoreServices/CoreServices.h>
#include <errno.h>
#include <limits.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

// Historical Pro Tools Spot event: https://gist.github.com/iluvcapra/5208960
// Audio must already be rendered into the session's persistent Audio Files folder.
static int respond(NSDictionary *result) {
    NSData *json = [NSJSONSerialization dataWithJSONObject:result options:0 error:nil];
    fwrite(json.bytes, 1, json.length, stdout);
    fputc('\n', stdout);
    return 0;
}

static int reject(NSString *message, BOOL retryable) {
    return respond(@{@"error": message, @"retryable": @(retryable)});
}

static NSAppleEventDescriptor *shortValue(int16_t value) {
    return [NSAppleEventDescriptor descriptorWithDescriptorType:typeSInt16 bytes:&value length:sizeof(value)];
}

static NSAppleEventDescriptor *fileReference(NSURL *url, OSStatus *status) {
    FSRef reference;
    *status = FSPathMakeRef((const UInt8 *)url.path.fileSystemRepresentation, &reference, NULL);
    if (*status != noErr) return nil;
    AliasHandle alias = NULL;
    *status = FSNewAliasMinimal(&reference, &alias);
    if (*status != noErr) {
        if (alias) DisposeHandle((Handle)alias);
        return nil;
    }
    if (!alias) {
        *status = memFullErr;
        return nil;
    }
    Size size = GetHandleSize((Handle)alias);
    NSAppleEventDescriptor *descriptor = nil;
    if (size > 0) {
        HLock((Handle)alias);
        descriptor = [NSAppleEventDescriptor descriptorWithDescriptorType:typeAlias bytes:*alias length:(NSUInteger)size];
        HUnlock((Handle)alias);
    }
    DisposeHandle((Handle)alias);
    if (!descriptor) *status = memFullErr;
    return descriptor;
}

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        if (argc == 3 && strcmp(argv[1], "--check-file") == 0) {
            NSString *path = [NSString stringWithUTF8String:argv[2]];
            if (![path isAbsolutePath]) return reject(@"Expected an absolute file path.", YES);
            OSStatus status = noErr;
            NSAppleEventDescriptor *file = fileReference([NSURL fileURLWithPath:path], &status);
            NSNumber *valid = (file != nil && file.descriptorType == typeAlias) ? @YES : @NO;
            return respond(@{@"fileReference": valid, @"status": @(status)});
        }
        BOOL authorize = argc == 2 && strcmp(argv[1], "--authorize") == 0;
        if (!authorize && argc != 4 && argc != 5 && argc != 6) return reject(@"Expected a WAV, region end, authorized Pro Tools process and optional placement offset and region start.", YES);
        NSArray<NSRunningApplication *> *apps = [NSRunningApplication runningApplicationsWithBundleIdentifier:@"com.avid.ProTools"];
        if (apps.count != 1) return reject(@"Open one Pro Tools instance before placing audio.", YES);
        pid_t pid = apps.firstObject.processIdentifier;
        NSAppleEventDescriptor *address = [NSAppleEventDescriptor descriptorWithDescriptorType:typeKernelProcessID
            bytes:&pid length:sizeof(pid)];
        OSStatus permission = AEDeterminePermissionToAutomateTarget(address.aeDesc, 'Sd2a', 'SRgn', authorize);
        if (permission != noErr) {
            return reject(@"Allow Slip Sound Beta to control Pro Tools in System Preferences > Security & Privacy > Privacy > Automation.", YES);
        }
        if (authorize) return respond(@{@"authorized": @YES, @"pid": @(pid)});

        char *end = NULL;
        errno = 0;
        unsigned long long frames = strtoull(argv[2], &end, 10);
        if (errno || !end || *end || frames == 0 || frames > INT32_MAX) {
            return reject(@"Audio exceeds the frame range supported by the legacy Spot protocol.", YES);
        }
        end = NULL;
        long expectedPID = strtol(argv[3], &end, 10);
        if (!end || *end || expectedPID != pid) return reject(@"Pro Tools restarted. Refresh the target before placing.", YES);
        long sampleOffset = 0;
        if (argc >= 5) {
            errno = 0;
            sampleOffset = strtol(argv[4], &end, 10);
            if (errno || !end || *end || end == argv[4] || sampleOffset < INT32_MIN || sampleOffset > INT32_MAX) {
                return reject(@"Invalid Spot sample offset.", YES);
            }
        }
        unsigned long long regionStart = 0;
        if (argc == 6) {
            errno = 0;
            regionStart = strtoull(argv[5], &end, 10);
            if (errno || !end || *end || end == argv[5] || regionStart >= frames) {
                return reject(@"Invalid source region start.", YES);
            }
        }
        NSString *path = [NSString stringWithUTF8String:argv[1]];
        if (![path isAbsolutePath]) return reject(@"Expected an absolute WAV path.", YES);
        NSURL *url = [NSURL fileURLWithPath:path];
        NSNumber *regular = nil;
        if (![url getResourceValue:&regular forKey:NSURLIsRegularFileKey error:nil] || !regular.boolValue) {
            return reject(@"The prepared WAV is unavailable.", YES);
        }
        OSStatus aliasStatus = noErr;
        NSAppleEventDescriptor *file = fileReference(url, &aliasStatus);
        if (!file) return reject([NSString stringWithFormat:@"Could not create the Pro Tools file reference (macOS error %d).", (int)aliasStatus], YES);

        NSAppleEventDescriptor *event = [NSAppleEventDescriptor appleEventWithEventClass:'Sd2a' eventID:'SRgn'
            targetDescriptor:address returnID:kAutoGenerateReturnID transactionID:kAnyTransactionID];
        [event setParamDescriptor:file forKeyword:'FILE'];
        [event setParamDescriptor:shortValue(-99) forKeyword:'Trak'];
        [event setParamDescriptor:shortValue(1) forKeyword:'FFrm'];
        [event setParamDescriptor:shortValue(0) forKeyword:'TkOf'];
        [event setParamDescriptor:[NSAppleEventDescriptor descriptorWithInt32:(int32_t)sampleOffset] forKeyword:'SMSt'];
        [event setParamDescriptor:shortValue(1) forKeyword:'Strm'];

        NSAppleEventDescriptor *region = [NSAppleEventDescriptor recordDescriptor];
        [region setDescriptor:[NSAppleEventDescriptor descriptorWithInt32:(int32_t)regionStart] forKeyword:'Star'];
        [region setDescriptor:[NSAppleEventDescriptor descriptorWithInt32:(int32_t)frames] forKeyword:'Stop'];
        NSData *title = [[path.lastPathComponent stringByDeletingPathExtension]
            dataUsingEncoding:NSISOLatin1StringEncoding allowLossyConversion:YES];
        uint8_t name[256] = {0};
        name[0] = (uint8_t)MIN(title.length, 255);
        if (name[0]) memcpy(name + 1, title.bytes, name[0]);
        [region setDescriptor:[NSAppleEventDescriptor descriptorWithDescriptorType:typeChar
            bytes:name length:sizeof(name)] forKeyword:'Name'];
        [event setParamDescriptor:region forKeyword:'Rgn '];

        // Once sent, a timeout cannot prove that Pro Tools did not place the clip.
        AppleEvent reply = {typeNull, NULL};
        OSStatus status = AESendMessage(event.aeDesc, &reply, kAEWaitReply | kAECanInteract, 60 * 60);
        if (status != noErr) {
            AEDisposeDesc(&reply);
            return reject([NSString stringWithFormat:@"Pro Tools Spot returned error %d. Check the Clip List and timeline before retrying.", (int)status], NO);
        }
        NSAppleEventDescriptor *answer = [[NSAppleEventDescriptor alloc] initWithAEDescNoCopy:&reply];
        int32_t error = [answer paramDescriptorForKeyword:keyErrorNumber].int32Value;
        if (error) {
            return reject([NSString stringWithFormat:@"Pro Tools rejected Spot with error %d. Check the Clip List and timeline before retrying.", error], NO);
        }
        return respond(@{@"message": @"Placed at the Pro Tools edit insertion.", @"retryable": @NO});
    }
}
