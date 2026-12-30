#ifndef TAURUS_INFER_H
#define TAURUS_INFER_H
#include "board.h"
#include "ai_infer_process.h"
#include "hud.h"
#include "angles.h"
typedef struct {
    int mode, angles, retry180;
    IVE_IMAGE_S patch, flipped;
    SAMPLE_SVP_NNIE_CFG_S *cnn;
    SAMPLE_SVP_NNIE_CFG_S *detector;
} Models;

typedef struct { int id,score; HandBoxes hands; Angles detail; } Observation;

int models_open(Models *model, int mode, int angles, int retry180);
void models_close(Models *model);
int infer_frame(Models *model, const VIDEO_FRAME_INFO_S *src, Observation *out);
#endif
