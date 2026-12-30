#include <string.h>
#include <stdio.h>
#include "infer.h"
#include "ive_img.h"
#include "vgs_img.h"

#define WASTE_MODEL "./models/cnn_trash_classify/resnet_inst.wk"
#define HAND_MODEL  "./models/hand_classify/hand_detect.wk"
#define POSE_MODEL  "./models/hand_classify/hand_gesture.wk"

int models_open(Models *m, int mode, int angles, int retry180)
{
    *m=(Models){.mode=mode,.angles=angles,.retry180=retry180};
    if (CnnCreate(&m->cnn, mode==HAND?POSE_MODEL:WASTE_MODEL)) return -1;
    if (mode==HAND && (Yolo2Create(&m->detector,HAND_MODEL) ||
        (angles!=ANGLES_ORIGINAL && IveImgCreate(&m->patch,IVE_IMAGE_TYPE_YUV420SP,224,224)) ||
        (retry180 && IveImgCreate(&m->flipped,IVE_IMAGE_TYPE_YUV420SP,640,384)))) {
        models_close(m);
        return -1;
    }
    return 0;
}

void models_close(Models *m)
{
    if (m->flipped.au64VirAddr[0]) IveImgDestroy(&m->flipped);
    if (m->patch.au64VirAddr[0]) IveImgDestroy(&m->patch);
    if (m->detector) Yolo2Destory(m->detector);
    if (m->cnn) CnnDestroy(m->cnn);
    m->cnn=NULL;
    m->detector=NULL;
}

static int classify(Models *m, const IVE_IMAGE_S *img, Observation *o)
{
    RecogNumInfo top[5]={{0}};
    int n=0;
    if (CnnCalU8c1Img(m->cnn,img,top,5,&n)!=0 || n<1 || n>5) return -1;
    if (top[0].num>(m->mode==HAND?7u:20u) || top[0].score>SCORE_ONE) {
        fprintf(stderr,"Unexpected class or score: %u / %u\n",top[0].num,top[0].score);
        return -1;
    }
    o->id=(int)top[0].num;
    o->score=(int)top[0].score;
    return 0;
}

static int classify_waste(Models *m,const IVE_IMAGE_S *img,Observation *o)
{
    /* The training crop is [16,240) in a 256 x 256 frame. */
    RectBox roi={.xmin=16,.xmax=240,.ymin=16,.ymax=240};
    IVE_IMAGE_S crop={0};
    if (ImgYuvCrop(img,&crop,&roi)) return -1;
    int rc=classify(m,&crop,o);
    IveImgDestroy(&crop);
    return rc;
}

static int even_limit(int x,int max)
{
    return (x<0 ? 0 : x>max ? max : x)&~1;
}

static int detect(Models *m,const IVE_IMAGE_S *img,HandBoxes *hands,int flipped)
{
    DetectObjInfo detected[32]={0};
    int n=0;
    if (Yolo2CalImg(m->detector,img,detected,32,&n) || n<0 || n>32) return -1;
    hands->count=n;
    for (int i=0;i<n;i++) {
        RectBox r=detected[i].box;
        int *b=hands->boxes[i];
        b[0]=even_limit(r.xmin,640);
        b[1]=even_limit(r.ymin,384);
        b[2]=even_limit(r.xmax,640);
        b[3]=even_limit(r.ymax,384);
        if (flipped) flip_box(b);
    }
    hands->main=best_hand(hands->boxes,n,640,384);
    return 0;
}

static void rotate_image(const IVE_IMAGE_S *src, IVE_IMAGE_S *dst, const int roi[4], int turn)
{
    for (int p=0;p<2;p++)
        rotate_plane((const uint8_t *)(uintptr_t)src->au64VirAddr[p],src->au32Stride[p],
                     (uint8_t *)(uintptr_t)dst->au64VirAddr[p],dst->au32Stride[p],
                     roi,dst->u32Width,dst->u32Height,turn,p);
}

static int classify_hand(Models *m,const IVE_IMAGE_S *img,Observation *o)
{
    Angles *a=&o->detail;
    if (detect(m,img,&o->hands,0)) return -1;
    if (o->hands.main<0 && m->retry180) {
        const int full[4]={0,0,640,384};
        HandBoxes second={.main=NONE};
        a->retried=1;
        rotate_image(img,&m->flipped,full,2);
        if (detect(m,&m->flipped,&second,1)) return -1;
        /* Keep uncertain tiny detections from either pass from releasing a lock. */
        if (second.count) o->hands=second;
        a->recovered=second.main>=0;
    }
    int best=o->hands.main;
    if (best<0) {
        /* Tiny detections are uncertain. Only a missing hand releases the lock. */
        o->id=o->hands.count?OTHER_HAND:NONE;
        o->score=0;
        return 0;
    }
    const int *b=o->hands.boxes[best];
    if (m->angles!=ANGLES_ORIGINAL) {
        for (int r=0;r<4;r++) {
            if (m->angles==ANGLES_90 && r!=1) continue;
            int region[4];
            expand_hand(b,r,region);
            rotate_image(img,&m->patch,region,r);
            if (classify(m,&m->patch,o)) return -1;
            a->votes[r]=(Vote){o->id,o->score};
        }
        if (m->angles==ANGLES_90) a->rotation=90;
        else {
            Vote winner=fuse_angles(a);
            o->id=winner.id;
            o->score=winner.score;
        }
        return 0;
    }
    RectBox roi={.xmin=b[0],.xmax=b[2],.ymin=b[1],.ymax=b[3]};
    IVE_IMAGE_S crop={0},input={0};
    VIDEO_FRAME_INFO_S cropped={0},scaled={0};
    if (ImgYuvCrop(img,&crop,&roi)) return -1;
    int rc=-1;
    if (OrigImgToFrm(&crop,&cropped)) goto out;
    cropped.stVFrame.enCompressMode=COMPRESS_MODE_NONE;
    if (MppFrmResize(&cropped,&scaled,224,224)) goto out;
    if (FrmToOrigImg(&scaled,&input)==0) rc=classify(m,&input,o);
    MppFrmDestroy(&scaled);
out:
    IveImgDestroy(&crop);
    return rc;
}

int infer_frame(Models *m,const VIDEO_FRAME_INFO_S *src,Observation *o)
{
    *o=(Observation){.id=INPUT_ERROR,.hands.main=NONE,.detail.rotation=NONE};
    for (int r=0;r<4;r++) o->detail.votes[r].id=NONE;
    VIDEO_FRAME_INFO_S resized={0};
    IVE_IMAGE_S img={0};
    int w=m->mode==HAND?640:256, h=m->mode==HAND?384:256;
    if (src->stVFrame.enPixelFormat!=PIXEL_FORMAT_YVU_SEMIPLANAR_420 ||
        src->stVFrame.enCompressMode!=COMPRESS_MODE_NONE) return -1;
    if (MppFrmResize(src,&resized,w,h)) return -1;
    int rc=-1;
    if (!FrmToOrigImg(&resized,&img) && img.au64VirAddr[0] && img.au64VirAddr[1])
        rc=m->mode==HAND?classify_hand(m,&img,o):classify_waste(m,&img,o);
    MppFrmDestroy(&resized);
    return rc;
}
