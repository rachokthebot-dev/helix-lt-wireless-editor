// hxprobe - read-only USB probe for Line 6 Helix devices.
//
//   hxprobe            list every Line 6 (VID 0x0E41) device: ids, strings,
//                      speed, interfaces and endpoints
//   hxprobe claim      also try to claim interface 0 (editor), then release it
//
// Sends no data to the device: descriptor reads plus an optional claim/release.
//
// Build: cc -O2 hxprobe.c $(pkg-config --cflags --libs libusb-1.0) -o hxprobe

#include <stdio.h>
#include <string.h>
#include <libusb.h>

#define LINE6_VID 0x0e41

static const char *speed_name(int s) {
    switch (s) {
        case LIBUSB_SPEED_LOW:   return "low (1.5M)";
        case LIBUSB_SPEED_FULL:  return "full (12M)";
        case LIBUSB_SPEED_HIGH:  return "high (480M)";
        case LIBUSB_SPEED_SUPER: return "super (5G)";
        default:                 return "unknown";
    }
}

static const char *xfer_name(int attrs) {
    static const char *n[] = {"control", "iso", "bulk", "interrupt"};
    return n[attrs & LIBUSB_TRANSFER_TYPE_MASK];
}

static void str_desc(libusb_device_handle *h, uint8_t idx, char *out, int len) {
    out[0] = 0;
    if (h && idx) libusb_get_string_descriptor_ascii(h, idx, (unsigned char *)out, len);
}

static void probe(libusb_device *dev, int try_claim) {
    struct libusb_device_descriptor dd;
    libusb_get_device_descriptor(dev, &dd);

    libusb_device_handle *h = NULL;
    int orc = libusb_open(dev, &h);
    char mfr[128], prod[128], serial[128];
    str_desc(h, dd.iManufacturer, mfr, sizeof mfr);
    str_desc(h, dd.iProduct, prod, sizeof prod);
    str_desc(h, dd.iSerialNumber, serial, sizeof serial);

    printf("%04x:%04x  \"%s\" \"%s\"  bcdDevice=%x.%02x  serial=%s\n",
           dd.idVendor, dd.idProduct, mfr, prod,
           dd.bcdDevice >> 8, dd.bcdDevice & 0xff, serial[0] ? serial : "-");
    printf("  bus %d addr %d  speed %s  open=%s\n",
           libusb_get_bus_number(dev), libusb_get_device_address(dev),
           speed_name(libusb_get_device_speed(dev)),
           orc ? libusb_error_name(orc) : "ok");

    for (int c = 0; c < dd.bNumConfigurations; c++) {
        struct libusb_config_descriptor *cfg;
        if (libusb_get_config_descriptor(dev, c, &cfg)) continue;
        printf("  config %d: %d interfaces\n", cfg->bConfigurationValue, cfg->bNumInterfaces);
        for (int i = 0; i < cfg->bNumInterfaces; i++) {
            const struct libusb_interface *itf = &cfg->interface[i];
            for (int a = 0; a < itf->num_altsetting; a++) {
                const struct libusb_interface_descriptor *d = &itf->altsetting[a];
                printf("    if %d alt %d  class %02x/%02x/%02x\n", d->bInterfaceNumber,
                       d->bAlternateSetting, d->bInterfaceClass,
                       d->bInterfaceSubClass, d->bInterfaceProtocol);
                for (int e = 0; e < d->bNumEndpoints; e++) {
                    const struct libusb_endpoint_descriptor *ep = &d->endpoint[e];
                    printf("      ep 0x%02x %-3s %-9s maxpkt %d\n", ep->bEndpointAddress,
                           (ep->bEndpointAddress & 0x80) ? "in" : "out",
                           xfer_name(ep->bmAttributes), ep->wMaxPacketSize);
                }
            }
        }
        libusb_free_config_descriptor(cfg);
    }

    if (try_claim && h) {
        int rc = libusb_claim_interface(h, 0);
        printf("  claim if 0: %s\n", rc ? libusb_error_name(rc) : "ok");
        if (!rc) libusb_release_interface(h, 0);
    }
    if (h) libusb_close(h);
}

int main(int argc, char **argv) {
    int try_claim = argc > 1 && !strcmp(argv[1], "claim");
    libusb_context *ctx;
    if (libusb_init(&ctx)) { fprintf(stderr, "libusb_init failed\n"); return 2; }

    libusb_device **list;
    ssize_t n = libusb_get_device_list(ctx, &list);
    int found = 0;
    for (ssize_t i = 0; i < n; i++) {
        struct libusb_device_descriptor dd;
        if (libusb_get_device_descriptor(list[i], &dd) || dd.idVendor != LINE6_VID) continue;
        probe(list[i], try_claim);
        found++;
    }
    libusb_free_device_list(list, 1);
    libusb_exit(ctx);

    if (!found) { fprintf(stderr, "no Line 6 device (VID 0x0e41) found\n"); return 1; }
    return 0;
}
