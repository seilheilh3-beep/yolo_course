/* Board-only regression test. Reuse the production detector and classifier.
 * Input: the existing 640x360 NV21 reference on stdin. No VI, VO or file IO. */
#include <stdlib.h>
#include "sdk.h"
#include "infer.c"

static uint8_t pixels[640*360*3/2];

static int evaluate(Models *m, IVE_IMAGE_S *in)
{
    const int full[4]={0,0,640,360};
    for (int i=-1;i<=4;i++) {
        int w=i==-1?640:(i%2?216:384), h=i==-1?384:(i%2?384:216);
        for (int p=0;p<2;p++) {
            int pitch=in->au32Stride[p];
            uint8_t *dst=(uint8_t *)(uintptr_t)in->au64VirAddr[p];
            memset(dst,p?128:16,pitch*(384>>p));
            if (i!=4) rotate_plane(pixels+p*640*360,640,
                dst+((384-h)>>(p+1))*pitch+(640-w)/2,pitch,full,w,h,i<0?0:i,p);
        }
        for (int retry=0;retry<=1;retry++) {
            m->retry180=retry;
            Observation o={.id=NONE,.hands.main=NONE,.detail.rotation=NONE};
            for (int r=0;r<4;r++) o.detail.votes[r].id=NONE;
            if (classify_hand(m,in,&o)) return 21;
            const int empty[4]={0};
            const int *box=o.hands.main>=0?o.hands.boxes[o.hands.main]:empty;
            printf("CASE input=%d retry180=%d tried=%d recovered=%d box=%d,%d,%d,%d votes=",
                   i<0?-1:i==4?-2:i*90,retry,o.detail.retried,o.detail.recovered,
                   box[0],box[1],box[2],box[3]);
            for (int r=0;r<4;r++) printf("%s%d/%d",r?",":"",o.detail.votes[r].id,o.detail.votes[r].score);
            printf(" rot=%d pred=%s q=%d conflict=%d\n",o.detail.rotation,class_name(HAND,o.id),
                   o.score,o.detail.conflict);
            fflush(stdout);
        }
    }
    return 0;
}

int main(int argc,char **argv,char **envp)
{
    (void)envp;
    if (argc!=3 || strcmp(argv[1],"replay")) return 1;
    puts("WAIT_NV21"); fflush(stdout);
    if (fread(pixels,1,sizeof(pixels),stdin)!=sizeof(pixels)) return 2;
    uint32_t sum=0;
    for (unsigned i=0;i<sizeof(pixels);i++) sum=sum*33u+pixels[i];
    printf("INPUT %08x\n",sum); fflush(stdout);
    if (sum!=strtoul(argv[2],NULL,16)) return 3;
    AicMediaInfo *a=&g_aicMediaInfo;
    Models m={0};
    IVE_IMAGE_S in={0};
    int rc=10;
    if (sdk_init()!=SDK_INIT_SUCC) return rc;
    ViPramCfg();
    if (SAMPLE_COMM_VI_GetSizeBySensor(a->viCfg.astViInfo[0].stSnsInfo.enSnsType,&a->enPicSize) ||
        SAMPLE_COMM_SYS_GetPicSize(a->enPicSize,&a->stSize)) goto done;
    StVbParamCfg(&a->vbCfg);
    if (SAMPLE_COMM_SYS_Init(&a->vbCfg)) goto done;
    if (!models_open(&m,HAND,ANGLES_MULTI,1)) {
        if (!IveImgCreate(&in,IVE_IMAGE_TYPE_YUV420SP,640,384)) {
            rc=evaluate(&m,&in);
            IveImgDestroy(&in);
        }
        models_close(&m);
    }
    SAMPLE_COMM_SYS_Exit();
done:
    sdk_exit();
    return rc;
}
