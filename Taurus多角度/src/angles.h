#ifndef TAURUS_ANGLES_H
#define TAURUS_ANGLES_H
#include "decision.h"

enum { ANGLES_MULTI, ANGLES_90, ANGLES_ORIGINAL };
enum { OTHER_HAND=7, ANGLE_GAP=410 };
typedef struct { int id, score; } Vote;
typedef struct {
    Vote votes[4]; /* clockwise 0, 90, 180, 270. NONE for unused branches. */
    int rotation, conflict, retried, recovered;
} Angles;

Vote fuse_angles(Angles *a);
void expand_hand(const int box[4], int turn, int roi[4]);
void flip_box(int box[4]);
/* Even, nonempty half-open ROI. Chroma samples are interleaved VU pairs. */
void rotate_plane(const uint8_t *src, int stride, uint8_t *dst, int pitch,
                  const int roi[4], int width, int height, int turn, int chroma);
#endif
