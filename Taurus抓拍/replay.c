/* A single in-memory NV21 input on stdin. No camera or display access. */
#include <stdint.h>
#include <stdlib.h>
#include "sdk.h"
#include "infer.c"
static uint8_t pixels[640*360*3/2];
static void test_box(Models *m, IVE_IMAGE_S *dst, const char *name,int l,int t,int w,int h,int rot,int flip){
    if (l<0 || t<0 || w<2 || h<2 || l+w>640 || t+h>360) return;
    for(int p=0;p<=1;p++){
        int n=224>>p;
        uint8_t *out=(uint8_t*)(uintptr_t)dst->au64VirAddr[p];
        const uint8_t *src=pixels+p*640*360;
        for(int y=0;y<n;y++)for(int x=0;x<n;x++){
            int u=flip?n-1-x:x,v=y;
            for(int r=0;r<rot;r++){int b=u;u=v;v=n-1-b;}
            int sx=(l+(2*u+1)*w/(2*n))>>p,sy=(t+(2*v+1)*h/(2*n))>>p;
            memcpy(out+y*dst->au32Stride[p]+(x<<p),src+sy*640+(sx<<p),1<<p);
        }
    }
    RecogNumInfo result[5]={{0}};int k=0;
    int rc=CnnCalU8c1Img(m->cnn,dst,result,5,&k);
    printf("BOX %s %d,%d,%d,%d rot=%d flip=%d rc=%d top",name,l,t,w,h,rot*90,flip,rc);
    for(int i=0;i<k && i<5;i++) printf(" %u:%u",result[i].num,result[i].score);
    puts("");fflush(stdout);
}
int main(int argc,char **argv,char **envp){
    (void)envp;
    if(argc!=2)return 1;
    puts("WAIT_NV21");fflush(stdout);
    if(fread(pixels,1,sizeof(pixels),stdin)!=sizeof(pixels))return 2;
    uint32_t check=0;
    for(unsigned i=0;i<sizeof(pixels);i++)check=check*33u+pixels[i];
    printf("INPUT %08x\n",check);fflush(stdout);
    if (check!=strtoul(argv[1],0,16))return 3;
    if(sdk_init()!=SDK_INIT_SUCC)return 4;
    int rc=5;
    AicMediaInfo *a=&g_aicMediaInfo;
    ViPramCfg();
    if(SAMPLE_COMM_VI_GetSizeBySensor(a->viCfg.astViInfo[0].stSnsInfo.enSnsType,&a->enPicSize) ||
       SAMPLE_COMM_SYS_GetPicSize(a->enPicSize,&a->stSize))goto done;
    StVbParamCfg(&a->vbCfg);
    if(SAMPLE_COMM_SYS_Init(&a->vbCfg))goto done;
    Models m={0};
    if(models_open(&m,HAND))goto sys;
    IVE_IMAGE_S src={0},dst={0};
    if(IveImgCreate(&src,IVE_IMAGE_TYPE_YUV420SP,640,360))goto models;
    if(IveImgCreate(&dst,IVE_IMAGE_TYPE_YUV420SP,224,224))goto input;
    for(int p=0;p<2;p++) for(int y=0;y<(360>>p);y++)
        memcpy((uint8_t*)(uintptr_t)src.au64VirAddr[p]+y*src.au32Stride[p],pixels+(p*360+y)*640,640);
    VIDEO_FRAME_INFO_S frame={0};
    Observation obs={0};
    if(!OrigImgToFrm(&src,&frame)){
        frame.stVFrame.enCompressMode=COMPRESS_MODE_NONE;
        int status=infer_frame(&m,&frame,&obs);
        printf("AUTO rc=%d hands=%d index=%d id=%d score=%d\n",status,obs.hands.count,obs.hands.main,obs.id,obs.score);
        if(!status && obs.hands.main>=0 && obs.hands.main<obs.hands.count){
            const int *b=obs.hands.boxes[obs.hands.main];
            int t=b[1]*360/384,h=b[3]*360/384-t;
            for(int r=0;r<4;r++)test_box(&m,&dst,"detector",b[0],t,b[2]-b[0],h,r,0);
        }
    }
    for(int r=0;r<4;r++)for(int flip=0;flip<2;flip++){
        test_box(&m,&dst,"palm",124,0,448,266,r,flip);
        test_box(&m,&dst,"wide",80,0,540,318,r,flip);
    }
    rc=0;
    IveImgDestroy(&dst);
input: IveImgDestroy(&src);
models: models_close(&m);
sys: SAMPLE_COMM_SYS_Exit();
done: sdk_exit();return rc;
}
