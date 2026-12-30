/* Compare fixed 90 degrees and four directions on the SAME detections.
 * NV21 samples are ephemeral. No LCD, file writes, UART control or audio. */
#include <stdint.h>
#include <stdlib.h>
#include <time.h>
#include "sdk.h"
#include "infer.c"
typedef struct {int id,q;} Vote;
typedef struct {Vote a[4],out; int r,found,conflict,b[4];} Result;
static unsigned char pixels[640*360*3/2];
static double now_s(void){
    struct timespec t;clock_gettime(CLOCK_MONOTONIC,&t);
    return (double)(uint32_t)t.tv_sec+(double)(uint32_t)t.tv_nsec/1e9;
}
/* Inverse coordinate mapping for clockwise rotation. Units are pixels on Y
 * and interleaved VU pairs on chroma. Use the same sampling as hand90. */
static void draw(const IVE_IMAGE_S *src,IVE_IMAGE_S *dst,int x0,int y0,int w,int h,
                 int dx,int dy,int ow,int oh,int r){
    for(int p=0;p<2;p++){
        const uint8_t *in=(const uint8_t*)(uintptr_t)src->au64VirAddr[p];
        uint8_t *out=(uint8_t*)(uintptr_t)dst->au64VirAddr[p];
        int width=ow>>p,height=oh>>p;
        int a[640],b[640];
        for(int x=0;x<width;x++){
            int u=(r==1||r==2)?width-1-x:x;
            a[x]=((r&1?y0:x0)+(2*u+1)*(r&1?h:w)/(2*width))>>p;
        }
        for(int y=0;y<height;y++){
            int v=(r==2||r==3)?height-1-y:y;
            b[y]=((r&1?x0:y0)+(2*v+1)*(r&1?w:h)/(2*height))>>p;
        }
        for(int y=0;y<height;y++){
            uint8_t *row=out+((dy>>p)+y)*dst->au32Stride[p]+dx;
            for(int x=0;x<width;x++){
                int sx=(r&1)?b[y]:a[x],sy=(r&1)?a[x]:b[y];
                const uint8_t *s=in+sy*src->au32Stride[p]+(sx<<p);
                row[x<<p]=s[0];if(p)row[2*x+1]=s[1];
            }
        }
    }
}
static int predict(Models *m,const IVE_IMAGE_S *in,IVE_IMAGE_S *dst,Result *z){
    *z=(Result){.out={NONE,0},.r=-1};
    for(int r=0;r<4;r++)z->a[r].id=NONE;
    DetectObjInfo obj[32]={0};int boxes[32][4],n=0;
    if(Yolo2CalImg(m->detector,in,obj,32,&n)||n<0||n>32)return -1;
    for(int i=0;i<n;i++){
        RectBox v=obj[i].box;
        boxes[i][0]=even_limit(v.xmin,640);boxes[i][1]=even_limit(v.ymin,384);
        boxes[i][2]=even_limit(v.xmax,640);boxes[i][3]=even_limit(v.ymax,384);
    }
    int best=best_hand(boxes,n,640,384);
    if(best<0){
        if(n){z->out.id=7;for(int r=0;r<4;r++)z->a[r].id=7;}
        return 0;
    }
    z->found=1;memcpy(z->b,boxes[best],sizeof(z->b));
    int *b=z->b,w=b[2]-b[0],h=b[3]-b[1];
    int scores[7]={0},angle[7]={0};
    for(int r=0;r<4;r++){
        int x0=even_limit(b[0]-w/(r==1?2:r==3?10:6),640);
        int x1=even_limit(b[2]+w/(r==3?2:r==1?10:6),640);
        int y0=even_limit(b[1]-h/(r==0?2:r==2?10:6),384);
        int y1=even_limit(b[3]+h/(r==2?2:r==0?10:6),384);
        draw(in,dst,x0,y0,x1-x0,y1-y0,0,0,224,224,r);
        Observation o={0};
        if(classify(m,dst,&o))return -1;
        z->a[r]=(Vote){o.id,o.score};
        if(o.id>=0 && o.id<7 && o.score>scores[o.id]){
            scores[o.id]=o.score;angle[o.id]=r;
        }
    }
    int top=-1,high=0,next=0;
    for(int i=0;i<7;i++){
        if(scores[i]>high){next=high;high=scores[i];top=i;}
        else if(scores[i]>next)next=scores[i];
    }
    z->conflict=(next>0 && high-next<410);
    z->out=(Vote){7,0};
    if(top>=0 && high>=sample_q12(MIN_PERCENT) && !z->conflict){
        z->out=(Vote){top,high};z->r=angle[top];
    }
    return 0;
}
static void show(const Result *z){
    printf(" box=%d,%d,%d,%d votes=",z->b[0],z->b[1],z->b[2],z->b[3]);
    for(int i=0;i<4;i++)printf("%s%d/%d",i?",":"",z->a[i].id,z->a[i].q);
    printf(" rot=%d pred=%s q=%d conflict=%d",z->r<0?-1:z->r*90,
        class_name(HAND,z->out.id),z->out.q,z->conflict);
}
static int replay(Models *m,IVE_IMAGE_S *dst){
    IVE_IMAGE_S src={0},in={0};
    if(IveImgCreate(&src,IVE_IMAGE_TYPE_YUV420SP,640,360))return 20;
    int rc=21;
    if(IveImgCreate(&in,IVE_IMAGE_TYPE_YUV420SP,640,384))goto end;
    for(int p=0;p<2;p++)for(int j=0;j<(360>>p);j++){
        memcpy((uint8_t*)(uintptr_t)src.au64VirAddr[p]+j*src.au32Stride[p],
               pixels+(p*360+j)*640,640);
    }
    for(int i=-1;i<5;i++){
        for(int p=0;p<2;p++)memset((void*)(uintptr_t)in.au64VirAddr[p],p?128:16,
                                     in.au32Stride[p]*(384>>p));
        if(i==-1)draw(&src,&in,0,0,640,360,0,0,640,384,0);
        else if(i<4){
            int w=i%2?216:384,h=i%2?384:216;
            draw(&src,&in,0,0,640,360,(640-w)/2,(384-h)/2,w,h,i);
        }
        Result z;
        if(predict(m,&in,dst,&z))goto free_in;
        printf("CASE input=%d",i<0?-1:i==4?-2:i*90);show(&z);printf("\n");fflush(stdout);
    }
    rc=0;
free_in:IveImgDestroy(&in);
end:IveImgDestroy(&src);return rc;
}
static int live(Models *m,IVE_IMAGE_S *dst,int seconds){
    Decision base,all;decision_init(&base,HAND);decision_init(&all,HAND);
    int frame=0,errors=0,bad=0,seen=0,amb=0,angles[4]={0},nobody=0;
    double start=now_s(),work=0;
    puts("MULTI Ready");fflush(stdout);
    while(now_s()-start<seconds && bad<5){
        VIDEO_FRAME_INFO_S src={0},small={0};Result z={0};int rc=-1;
        if(!HI_MPI_VPSS_GetChnFrame(AIC_VPSS_GRP,AIC_VPSS_ZOUT_CHN,&src,1000)){
            frame++;
            double t=now_s();
            if(!MppFrmResize(&src,&small,640,384)){
                IVE_IMAGE_S in={0};
                if(small.stVFrame.enPixelFormat==PIXEL_FORMAT_YVU_SEMIPLANAR_420 &&
                   small.stVFrame.enCompressMode==COMPRESS_MODE_NONE &&
                   !FrmToOrigImg(&small,&in) && in.au64VirAddr[0] && in.au64VirAddr[1])
                    rc=predict(m,&in,dst,&z);
                MppFrmDestroy(&small);
            }
            if(HI_MPI_VPSS_ReleaseChnFrame(AIC_VPSS_GRP,AIC_VPSS_ZOUT_CHN,&src)){
                errors++;bad=5;break;
            }
            if(!rc && z.found){work+=now_s()-t;seen++;}
        }
        if(rc){
            errors++;bad++;decision_step(&all,INPUT_ERROR,0);
            decision_step(&base,INPUT_ERROR,0);continue;
        }
        bad=0;amb+=z.conflict;nobody+=z.out.id==NONE;
        int e=decision_step(&all,z.out.id,z.out.q);
        int b=decision_step(&base,z.a[1].id,z.a[1].q);
        if(e && z.r>=0)angles[z.r]++;
        if(e||b||frame%20==0||frame==1){
            printf("F=%d ms=%d ev=%d fixedEv=%d count=%u fixed=%u",frame,
                (int)((now_s()-start)*1000),e,b,all.total,base.total);
            show(&z);puts("");fflush(stdout);
        }
    }
    printf("STOP frames=%d ms=%d hand=%d handMs=%d empty=%d ambiguous=%d multi=%u fixed=%u angles=%d,%d,%d,%d errors=%d\n",
           frame,(int)((now_s()-start)*1000),seen,(int)(work*1000),nobody,amb,
           all.total,base.total,angles[0],angles[1],angles[2],angles[3],errors);
    return bad>=5?16:0;
}
int main(int argc,char **argv,char **envp){
    (void)envp;int offline=argc==3&&!strcmp(argv[1],"replay");
    if(!offline && (argc!=3||strcmp(argv[1],"live")))return 1;
    if(offline){
        puts("WAIT_NV21");fflush(stdout);
        if(fread(pixels,1,sizeof(pixels),stdin)!=sizeof(pixels))return 2;
        uint32_t check=0;for(unsigned i=0;i<sizeof(pixels);i++)check=check*33u+pixels[i];
        printf("INPUT %08x\n",check);fflush(stdout);
        if(check!=strtoul(argv[2],0,16))return 3;
    }
    int secs=offline?0:atoi(argv[2]);
    if(!offline && (secs<5 || secs>150))return 4;
    AicMediaInfo *a=&g_aicMediaInfo;Models m={0};IVE_IMAGE_S dst={0};int rc=10;
    if(sdk_init()!=SDK_INIT_SUCC)return rc;
    ViPramCfg();
    if(SAMPLE_COMM_VI_GetSizeBySensor(a->viCfg.astViInfo[0].stSnsInfo.enSnsType,&a->enPicSize)||
       SAMPLE_COMM_SYS_GetPicSize(a->enPicSize,&a->stSize))goto done;
    StVbParamCfg(&a->vbCfg);
    if(SAMPLE_COMM_SYS_Init(&a->vbCfg))goto done;
    if(!offline){
        VpssParamCfg();
        if(ViVpssCreate(&a->viSess,&a->viCfg,&a->vpssCfg))goto sys;
    }
    if(!models_open(&m,HAND)){
        if(!IveImgCreate(&dst,IVE_IMAGE_TYPE_YUV420SP,224,224)){
            rc=offline?replay(&m,&dst):live(&m,&dst,secs);
            IveImgDestroy(&dst);
        }
        models_close(&m);
    }
    if(!offline){
        if(SAMPLE_COMM_VI_UnBind_VPSS(a->viCfg.astViInfo[0].stPipeInfo.aPipe[0],
            a->viCfg.astViInfo[0].stChnInfo.ViChn,a->vpssCfg.grpId) && !rc)rc=17;
        VpssStop(&a->vpssCfg);ViStop(&a->viCfg);free(a->viSess);
    }
sys:SAMPLE_COMM_SYS_Exit();
done:sdk_exit();return rc;
}
