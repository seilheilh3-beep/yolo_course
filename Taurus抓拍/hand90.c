/* Temporary headless test for a sideways hand, fingertips pointing left.
 * Reuses the course detector, classifier and counting logic without editing them. */
#include <stdint.h>
#include <stdlib.h>
#include <time.h>
#include "sdk.h"
#include "infer.c"
static int predict90(Models *m,IVE_IMAGE_S *input,IVE_IMAGE_S *dst,Observation *obs){
    DetectObjInfo objects[32]={0};
    int n=0,boxes[32][4];
    if(Yolo2CalImg(m->detector,input,objects,32,&n)||n<0||n>32)return -1;
    for(int i=0;i<n;i++){
        RectBox r=objects[i].box;
        boxes[i][0]=even_limit(r.xmin,640);boxes[i][1]=even_limit(r.ymin,384);
        boxes[i][2]=even_limit(r.xmax,640);boxes[i][3]=even_limit(r.ymax,384);
    }
    int best=best_hand(boxes,n,640,384);
    if(best<0){obs->id=n?7:NONE;obs->score=0;return 0;}
    int *b=boxes[best],w=b[2]-b[0],h=b[3]-b[1];
    int x0=even_limit(b[0]-w/2,640),y0=even_limit(b[1]-h/6,384);
    int x1=even_limit(b[2]+w/10,640),y1=even_limit(b[3]+h/6,384);
    if(x1<=x0||y1<=y0)return -1;
    /* Inverse map a clockwise quarter-turn, preserving each interleaved VU pair. */
    for(int p=0;p<2;p++){
        int size=224>>p;
        const uint8_t *src=(const uint8_t*)(uintptr_t)input->au64VirAddr[p];
        uint8_t *out=(uint8_t*)(uintptr_t)dst->au64VirAddr[p];
        if(!src||!out)return -1;
        for(int y=0;y<size;y++){
            int sx=(x0+(2*y+1)*(x1-x0)/(2*size))>>p;
            for(int x=0;x<size;x++){
                int sy=(y0+(2*(size-1-x)+1)*(y1-y0)/(2*size))>>p;
                memcpy(out+y*dst->au32Stride[p]+(x<<p),src+sy*input->au32Stride[p]+(sx<<p),1<<p);
            }
        }
    }
    return classify(m,dst,obs);
}
static int run(Models *m){
    IVE_IMAGE_S dst={0};
    if(IveImgCreate(&dst,IVE_IMAGE_TYPE_YUV420SP,224,224))return 15;
    Decision s;decision_init(&s,HAND);
    unsigned frame=0,err=0;
    struct timespec start,now;
    clock_gettime(CLOCK_MONOTONIC,&start);
    puts("HAND90 Ready");fflush(stdout);
    while(frame<2200 && err<5){
        clock_gettime(CLOCK_MONOTONIC,&now);
        if(now.tv_sec-start.tv_sec>=105)break;
        VIDEO_FRAME_INFO_S src={0},small={0};
        if(HI_MPI_VPSS_GetChnFrame(AIC_VPSS_GRP,AIC_VPSS_ZOUT_CHN,&src,1000)){
            err++;decision_step(&s,INPUT_ERROR,0);continue;
        }
        frame++;
        Observation obs={0}; int rc=-1;
        if(!MppFrmResize(&src,&small,640,384)){
            IVE_IMAGE_S input={0};
            if(small.stVFrame.enPixelFormat==PIXEL_FORMAT_YVU_SEMIPLANAR_420 &&
               small.stVFrame.enCompressMode==COMPRESS_MODE_NONE &&
               !FrmToOrigImg(&small,&input))rc=predict90(m,&input,&dst,&obs);
            MppFrmDestroy(&small);
        }
        if(HI_MPI_VPSS_ReleaseChnFrame(AIC_VPSS_GRP,AIC_VPSS_ZOUT_CHN,&src)){err=5;break;}
        if(rc){obs.id=INPUT_ERROR;obs.score=0;err++;}else err=0;
        int event=decision_step(&s,obs.id,obs.score);
        if(frame==1||event||frame%30==0){
            printf("F=%u raw=%d q12=%d state=%s id=%s score=%d count=%u event=%d\n",
                frame,obs.id,obs.score,state_name(s.status),class_name(HAND,s.label),s.percent,s.total,event);
            fflush(stdout);
        }
    }
    printf("STOP frames=%u total=%u errors=%u\n",frame,s.total,err);
    IveImgDestroy(&dst);return err>=5?16:0;
}
int main(int argc,char **argv,char **envp){
    (void)argc;(void)argv;(void)envp;
    AicMediaInfo *a=&g_aicMediaInfo;Models m={0};int rc=10;
    if(sdk_init()!=SDK_INIT_SUCC)return rc;
    ViPramCfg();
    if(SAMPLE_COMM_VI_GetSizeBySensor(a->viCfg.astViInfo[0].stSnsInfo.enSnsType,&a->enPicSize)||
       SAMPLE_COMM_SYS_GetPicSize(a->enPicSize,&a->stSize))goto done;
    StVbParamCfg(&a->vbCfg);
    if(SAMPLE_COMM_SYS_Init(&a->vbCfg))goto done;
    VpssParamCfg();
    if(ViVpssCreate(&a->viSess,&a->viCfg,&a->vpssCfg))goto sys;
    if(!models_open(&m,HAND)){rc=run(&m);models_close(&m);}
    if(SAMPLE_COMM_VI_UnBind_VPSS(a->viCfg.astViInfo[0].stPipeInfo.aPipe[0],
        a->viCfg.astViInfo[0].stChnInfo.ViChn,a->vpssCfg.grpId) && !rc)rc=17;
    VpssStop(&a->vpssCfg);ViStop(&a->viCfg);free(a->viSess);
sys:SAMPLE_COMM_SYS_Exit();
done:sdk_exit();return rc;
}
