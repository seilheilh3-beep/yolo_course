/* One camera frame. No panel, network, shell, or storage on the board. */
#include <stdio.h>
#include <stdlib.h>
#include <stdint.h>
#include <string.h>
#include <poll.h>
#include <unistd.h>
#include "sdk.h"
#include "board.h"
#include "vgs_img.h"
enum {W=640,H=360,N=W*H*3/2,CHUNK=120};
static unsigned char img[N];
static int take(void) {
    AicMediaInfo *a=&g_aicMediaInfo;
    int rc=1;
    if(sdk_init()!=SDK_INIT_SUCC) return 2;
    ViPramCfg();
    if(SAMPLE_COMM_VI_GetSizeBySensor(a->viCfg.astViInfo[0].stSnsInfo.enSnsType,&a->enPicSize) ||
       SAMPLE_COMM_SYS_GetPicSize(a->enPicSize,&a->stSize)) goto sdk;
    StVbParamCfg(&a->vbCfg);
    if(SAMPLE_COMM_SYS_Init(&a->vbCfg)) goto sdk;
    VpssParamCfg();
    if(ViVpssCreate(&a->viSess,&a->viCfg,&a->vpssCfg)) goto sys;
    int good=0;
    for(int k=0;k<76;k++){
        VIDEO_FRAME_INFO_S src={0},dst={0};
        if(HI_MPI_VPSS_GetChnFrame(AIC_VPSS_GRP,AIC_VPSS_ZOUT_CHN,&src,1000)) {
            if(k-good>=4)break;
            continue;
        }
        if(++good==60 && MppFrmResize(&src,&dst,W,H)==0){
            VIDEO_FRAME_S *v=&dst.stVFrame;
            if(v->enPixelFormat==PIXEL_FORMAT_YVU_SEMIPLANAR_420 &&
               v->enCompressMode==COMPRESS_MODE_NONE && v->u64VirAddr[0] && v->u64VirAddr[1] &&
               v->u32Stride[0]>=W && v->u32Stride[1]>=W){
                for(int y=0;y<H+H/2;y++){
                    int p=y>=H;
                    memcpy(img+y*W,(void*)(uintptr_t)(v->u64VirAddr[p]+(y-p*H)*v->u32Stride[p]),W);
                }
                rc=0;
            }
            MppFrmDestroy(&dst);
        }
        HI_MPI_VPSS_ReleaseChnFrame(AIC_VPSS_GRP,AIC_VPSS_ZOUT_CHN,&src);
        if(good>=60)break;
    }
    SAMPLE_COMM_VI_UnBind_VPSS(a->viCfg.astViInfo[0].stPipeInfo.aPipe[0],
        a->viCfg.astViInfo[0].stChnInfo.ViChn,a->vpssCfg.grpId);
    VpssStop(&a->vpssCfg); ViStop(&a->viCfg); free(a->viSess);
sys: SAMPLE_COMM_SYS_Exit();
sdk: sdk_exit(); return rc;
}
static void send_line(int i){
    static const char tab[]="ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    const unsigned char *b=img+i*CHUNK;
    char out[200]; int pos=snprintf(out,sizeof(out),"@PIC%04d:",i);
    unsigned check=0;
    for(int j=0;j<CHUNK;j++)check=check*33u+b[j];
    for(int j=0;j<CHUNK;j+=3){
        unsigned x=(b[j]<<16)|(b[j+1]<<8)|b[j+2];
        for(int n=18;n>=0;n-=6)out[pos++]=tab[(x>>n)&63];
    }
    snprintf(out+pos,sizeof(out)-pos,":%08x!",check);
    puts(out);
}
int main(int argc,char **argv,char **envp){
    (void)argc;(void)argv;(void)envp;
    int r=take();
    if(r){printf("@CAMFAIL%d\n",r);return r;}
    puts("@FRAME640x360");
    for(int i=0;i<N/CHUNK;i++)send_line(i);
    for(int round=0;round<24;round++){
        puts("@FRAMEEND");fflush(stdout);
        struct pollfd p={0,POLLIN,0};
        char line[512];
        if(poll(&p,1,60000)<=0 || !fgets(line,sizeof(line),stdin) || line[0]!='R')break;
        for(char *s=line+1,*e;;s=e){
            long i=strtol(s,&e,10);
            if(s==e||i<0||i>=N/CHUNK)break;
            send_line((int)i);
        }
    }
    return 0;
}
