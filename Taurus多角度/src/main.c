/* HiSpark Taurus IMX335, OpenHarmony small Linux, 800 x 480 kit LCD. */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <signal.h>
#include <poll.h>
#include <unistd.h>
#include <fcntl.h>
#include <errno.h>
#include <time.h>
#include "sdk.h"
#include "panel.h"
#include "infer.h"
#include "output.h"
#include "selftest.h"
#include "vgs_img.h"

static volatile sig_atomic_t stop_requested;
static void stop_handler(int sig) { (void)sig; stop_requested=1; }

typedef struct { int mode,hdf,headless,voice,uart,limit,angles,trace,retry180; } Options;

static void usage(void)
{
    puts("taurus_angles 0|1 [--hdf|--mpp|--headless] [--voice] [--uart] [--frames N]\n"
         "  Default: headless. Hand only: --angles multi|90|original --trace\n"
         "  --retry180: multi only, retry detector upside down if no usable box.\n"
         "  0 = waste cards; 1 = hand gestures. Enter or q: quit; r: rearm; c: clear.\n"
         "  --selftest runs offline and does not open devices.");
}

static int parse_args(int argc,char **argv,Options *o)
{
    if (argc<2 || (strcmp(argv[1],"0") && strcmp(argv[1],"1"))) return -1;
    *o=(Options){.mode=argv[1][0]-'0',.headless=1,.angles=ANGLES_MULTI};
    for (int i=2;i<argc;i++) {
        if (!strcmp(argv[i],"--hdf")) {o->hdf=1; o->headless=0;}
        else if (!strcmp(argv[i],"--mpp")) {o->hdf=0; o->headless=0;}
        else if (!strcmp(argv[i],"--headless")) o->headless=1;
        else if (!strcmp(argv[i],"--voice")) o->voice=1;
        else if (!strcmp(argv[i],"--uart")) o->uart=1;
        else if (o->mode==HAND && !strcmp(argv[i],"--trace")) o->trace=1;
        else if (o->mode==HAND && !strcmp(argv[i],"--retry180")) o->retry180=1;
        else if (o->mode==HAND && !strcmp(argv[i],"--angles") && i+1<argc) {
            const char *name=argv[++i];
            if (!strcmp(name,"multi")) o->angles=ANGLES_MULTI;
            else if (!strcmp(name,"90")) o->angles=ANGLES_90;
            else if (!strcmp(name,"original")) o->angles=ANGLES_ORIGINAL;
            else return -1;
        }
        else if (!strcmp(argv[i],"--frames") && i+1<argc) {
            char *end=NULL;
            long n=strtol(argv[++i],&end,10);
            if (*end || n<=0 || n>1000000) return -1;
            o->limit=(int)n;
        } else return -1;
    }
    return o->retry180 && o->angles!=ANGLES_MULTI ? -1 : 0;
}

static int render(const VIDEO_FRAME_INFO_S *src,const Decision *state,const HandBoxes *hands)
{
    VIDEO_FRAME_INFO_S view={0};
    if (MppFrmResize(src,&view,PANEL_WIDTH,PANEL_HEIGHT)!=0) return -1;
    VIDEO_FRAME_S *v=&view.stVFrame;
    int rc=-1;
    if (v->u64VirAddr[0] && v->u64VirAddr[1] && v->enCompressMode==COMPRESS_MODE_NONE &&
        v->enPixelFormat==PIXEL_FORMAT_YVU_SEMIPLANAR_420) {
        Screen screen={(uint8_t *)(uintptr_t)v->u64VirAddr[0],(uint8_t *)(uintptr_t)v->u64VirAddr[1],
                       (int)v->u32Stride[0],(int)v->u32Stride[1]};
        draw_hud(screen,state,hands);
        v->u64PTS=src->stVFrame.u64PTS;
        v->u32TimeRef=src->stVFrame.u32TimeRef;
        rc=HI_MPI_VO_SendFrame(0,0,&view,80);
    }
    MppFrmDestroy(&view);
    return rc;
}

static void controls(Decision *s)
{
    struct pollfd p={.fd=STDIN_FILENO,.events=POLLIN};
    if (poll(&p,1,0)>0 && (p.revents&POLLIN)) {
        char buf[64];
        ssize_t n=read(STDIN_FILENO,buf,sizeof(buf));
        if (n<1) return;
        switch (buf[0]) {
        case 'r': decision_rearm(s); puts("REARM"); break;
        case 'c': decision_init(s,s->mode); puts("CLEAR"); break;
        case 'q': case '\n': case '\r': stop_requested=1; break;
        default: puts("r = rearm, c = clear, Enter = exit"); break;
        }
    }
}

static unsigned now_ms(void)
{
    struct timespec t={0};
    clock_gettime(CLOCK_MONOTONIC,&t);
    return (unsigned)t.tv_sec*1000u+(unsigned)t.tv_nsec/1000000u;
}

static void report(unsigned frame,const Observation *o,const Decision *s,unsigned ms,int trace)
{
    printf("F=%u raw=%d q12=%d state=%s id=%s score=%d count=%u event=%d",
        frame,o->id,o->score,state_name(s->status),class_name(s->mode,s->label),
        s->percent,s->total,s->event);
    if (s->mode==TRASH) printf(" group=%s bins=%u,%u,%u,%u",
        group_name(trash_group(s->label)),s->counts[0],s->counts[1],s->counts[2],s->counts[3]);
    if (trace) {
        const Angles *a=&o->detail;
        const int empty[4]={0};
        const int *b=o->hands.main>=0?o->hands.boxes[o->hands.main]:empty;
        printf(" ms=%u boxes=%d box=%d,%d,%d,%d rot=%d conflict=%d retry=%d recovered=%d votes=",
               ms,o->hands.count,b[0],b[1],b[2],b[3],a->rotation,a->conflict,a->retried,a->recovered);
        for (int i=0;i<4;i++) printf("%s%d/%d",i?",":"",a->votes[i].id,a->votes[i].score);
        printf(" candidate=%d streak=%d locked=%d absent=%d",s->candidate,s->streak,s->locked,s->absent);
    }
    printf("\n");
    fflush(stdout);
}

static int capture(const Options *o,Models *m)
{
    Decision state;
    decision_init(&state,o->mode);
    unsigned frame=0, start=now_ms(), retried=0, recovered=0, accepted_retry=0, failures=0;
    int timeouts=0,errors=0,display_errors=0;
    if (o->mode==HAND) printf("HAND angles=%s trace=%d retry180=%d\n",
        o->angles==ANGLES_MULTI?"multi":o->angles==ANGLES_90?"90":"original",o->trace,o->retry180);
    puts("Ready. Enter to exit, r + Enter to rearm, c + Enter to clear.");
    fflush(stdout);
    while (!stop_requested && (!o->limit || frame<(unsigned)o->limit)) {
        controls(&state);
        if (stop_requested) break;
        VIDEO_FRAME_INFO_S src={0};
        int rc=HI_MPI_VPSS_GetChnFrame(AIC_VPSS_GRP,AIC_VPSS_ZOUT_CHN,&src,1000);
        if (rc!=0) {
            /* A failed read never owns a frame. Break any pending streak. */
            decision_step(&state,INPUT_ERROR,0);
            ++failures;
            fprintf(stderr,"VPSS timeout/error %#x\n",rc);
            if (++timeouts>=5) return 21;
            continue;
        }
        timeouts=0;
        ++frame;
        Observation obs;
        int prior=state.status;
        rc=infer_frame(m,&src,&obs);
        if (rc!=0) { obs.id=INPUT_ERROR; obs.score=0; ++errors; ++failures; }
        else errors=0;
        if (decision_step(&state,obs.id,obs.score)) outputs_emit(&state);
        retried+=obs.detail.retried;
        recovered+=obs.detail.recovered;
        accepted_retry+=obs.detail.recovered && state.event;
        if (o->trace || frame==1 || frame%30==0 || prior!=state.status || state.event)
            report(frame,&obs,&state,now_ms()-start,o->trace);
        if (!o->headless) {
            rc=render(&src,&state,&obs.hands);
            if (rc!=0) {
                if (display_errors++==0) fprintf(stderr,"VO frame error %#x\n",rc);
            } else display_errors=0;
        }
        rc=HI_MPI_VPSS_ReleaseChnFrame(AIC_VPSS_GRP,AIC_VPSS_ZOUT_CHN,&src);
        if (rc!=0) {fprintf(stderr,"VPSS release error %#x\n",rc);return 22;}
        if (errors>=5) {fprintf(stderr,"Repeated inference failure\n");return 23;}
        if (display_errors>=10) {fprintf(stderr,"Display failed, retry --headless\n");return 24;}
    }
    printf("STOP frames=%u total=%u ms=%u retry=%u recovered=%u acceptedRetry=%u errors=%u\n",
           frame,state.total,now_ms()-start,retried,recovered,accepted_retry,failures);
    return 0;
}

static int start_board(const Options *o)
{
    int fd=-1,rc=10,screen=0;
    AicMediaInfo *a=&g_aicMediaInfo;
    Models models={0};
    if (sdk_init()!=SDK_INIT_SUCC) {
        fprintf(stderr,"sdk_init failed. Check the image, MPP libraries and media services.\n");
        return 10;
    }
    ViPramCfg();
    if (SAMPLE_COMM_VI_GetSizeBySensor(a->viCfg.astViInfo[0].stSnsInfo.enSnsType,&a->enPicSize) ||
        SAMPLE_COMM_SYS_GetPicSize(a->enPicSize,&a->stSize)) goto sdk;
    StVbParamCfg(&a->vbCfg);
    rc=11;
    if (SAMPLE_COMM_SYS_Init(&a->vbCfg)) goto sdk;
    if (!o->headless) {
        rc=12;
        panel_use_hdf(o->hdf);
        if (SAMPLE_VO_CONFIG_MIPI(&fd)) {
            fprintf(stderr,"MIPI setup failed (%s). Try --headless to isolate the camera.\n",o->hdf?"HDF":"MPP");
            goto display;
        }
        screen=1;
        (void)system("cd /sys/class/gpio && { [ -d gpio55 ] || echo 55 > export; } && echo out > gpio55/direction && echo 1 > gpio55/value");
    }
    rc=13;
    VpssParamCfg();
    if (ViVpssCreate(&a->viSess,&a->viCfg,&a->vpssCfg)) goto display;
    a->vpssGrp=AIC_VPSS_GRP; a->vpssChn0=AIC_VPSS_ZOUT_CHN;
    if (!o->headless) {
        StVoParamCfg(&a->voCfg);
        rc=14;
        if (SampleCommVoStartMipi(&a->voCfg)) goto camera;
    }
    /* Send HUD frames explicitly. No simultaneous VPSS -> VO binding. */
    rc=15;
    if (models_open(&models,o->mode,o->angles,o->retry180)) {
        fprintf(stderr,"Model initialization failed. Check ./models and MMZ.\n");
        goto vo;
    }
    outputs_start(o->voice && o->mode==TRASH,o->uart && o->mode==HAND);
    rc=capture(o,&models);
    outputs_stop();
    models_close(&models);
vo:
    if (!o->headless) SAMPLE_COMM_VO_StopVO(&a->voCfg);
camera:
    SAMPLE_COMM_VI_UnBind_VPSS(a->viCfg.astViInfo[0].stPipeInfo.aPipe[0],
        a->viCfg.astViInfo[0].stChnInfo.ViChn,a->vpssGrp);
    VpssStop(&a->vpssCfg); ViStop(&a->viCfg);
    free(a->viSess); a->viSess=NULL;
display:
    if (screen) {
        (void)system("echo 0 > /sys/class/gpio/gpio55/value");
        SAMPLE_VO_DISABLE_MIPITx(fd);
    }
    if (fd>=0) SampleCloseMipiTxFd(fd);
    SAMPLE_COMM_SYS_Exit();
sdk:
    sdk_exit();
    if (rc!=0) fprintf(stderr,"Taurus exit code %d\n",rc);
    return rc;
}

int main(int argc,char **argv,char **envp)
{
    (void)envp;
    if (argc==2 && !strcmp(argv[1],"--selftest")) return selftest();
    if (argc==2 && !strcmp(argv[1],"--help")) {usage();return 0;}
    Options options;
    if (parse_args(argc,argv,&options)) {usage();return 2;}
    signal(SIGINT,stop_handler);
    signal(SIGTERM,stop_handler);
    return start_board(&options);
}
