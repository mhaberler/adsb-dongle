// Host harness for the firmware's decoder, built and run by
// libmodes.test.ts. Prints the ICAO cache size, then one line per hex frame
// given as argument.
#include <mode-s.h>
#include <stdio.h>
#include <string.h>

int main(int argc, char **argv) {
  static mode_s_t ctx; // zeroed = the firmware's config (no error fixing)
  ctx.check_crc = 1;
  printf("cache %zu %d\n", sizeof(ctx.icao_cache) / sizeof(ctx.icao_cache[0]),
         MODE_S_ICAO_CACHE_LEN);
  for (int a = 1; a < argc; a++) {
    unsigned char msg[MODE_S_LONG_MSG_BYTES] = {0};
    struct mode_s_msg mm;
    for (int i = 0; i < MODE_S_LONG_MSG_BYTES; i++) {
      unsigned byte = 0;
      sscanf(argv[a] + 2 * i, "%2x", &byte);
      msg[i] = (unsigned char)byte;
    }
    memset(&mm, 0, sizeof(mm));
    mode_s_decode(&ctx, &mm, msg);
    printf("DF%d crcok=%d bits=%d alt=%d\n", mm.msgtype, mm.crcok, mm.msgbits,
           mm.altitude);
  }
  return 0;
}
