/* One session, one authorized laptop. Pixels never go to disk. */
#include <arpa/inet.h>
#include <sys/socket.h>
#include <sys/time.h>
#include <netinet/tcp.h>
#include <poll.h>
#include <errno.h>
#include <stdlib.h>
#include <stdint.h>
#include <unistd.h>
#include <string.h>
#include <signal.h>
#include <stdio.h>
#include <time.h>
#include "sdk.h"
#include "infer.h"
#include "vgs_img.h"
enum { W=384,H=216,N=W*H*3/2,WORDS=20 };
static struct {int32_t meta[WORDS]; unsigned char pixels[N];} packet;
static volatile sig_atomic_t stopping;
static void request_stop(int sig){(void)sig;stopping=1;}
static unsigned ticks(void){
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC,&t);
    return (unsigned)t.tv_sec*1000u+(unsigned)t.tv_nsec/1000000u;
}
static int session(const char *ip,const char *peer,int port,const char *token){
    struct sockaddr_in here={.sin_family=AF_INET,.sin_port=htons(port)},remote={0};
    struct in_addr pc;
    if(inet_pton(AF_INET,ip,&here.sin_addr)!=1 || inet_pton(AF_INET,peer,&pc)!=1)return -1;
    int server=socket(AF_INET,SOCK_STREAM,0),fd=-1;
    if(server<0)return -1;
    if(bind(server,(void*)&here,sizeof(here))||listen(server,1))goto close_server;
    puts("VIEW_LISTEN");fflush(stdout);
    struct pollfd f={.fd=server,.events=POLLIN};
    unsigned start=ticks();
    while(!stopping && ticks()-start<30000u){
        if(poll(&f,1,500)<=0)continue;
        socklen_t len=sizeof(remote);
        int sock=accept(server,(void*)&remote,&len);
        if(sock<0)break;
        struct timeval wait={.tv_sec=3,.tv_usec=0};
        int one=1;
        setsockopt(sock,IPPROTO_TCP,TCP_NODELAY,&one,sizeof one);
        char check[32];
        if(remote.sin_addr.s_addr==pc.s_addr &&
           setsockopt(sock,SOL_SOCKET,SO_RCVTIMEO,&wait,sizeof wait)==0 &&
           setsockopt(sock,SOL_SOCKET,SO_SNDTIMEO,&wait,sizeof wait)==0 &&
           recv(sock,check,32,MSG_WAITALL)==32 && !memcmp(check,token,32)){
            wait.tv_sec=38;
            if(!setsockopt(sock,SOL_SOCKET,SO_RCVTIMEO,&wait,sizeof wait) &&
               !setsockopt(sock,SOL_SOCKET,SO_SNDTIMEO,&wait,sizeof wait)){
                fd=sock;break;
            }
        }
        close(sock);
    }
close_server:
    close(server);return fd;
}
static int preview_pixels(const VIDEO_FRAME_INFO_S *src){
    VIDEO_FRAME_INFO_S dst={0};
    if(MppFrmResize(src,&dst,W,H))return -1;
    VIDEO_FRAME_S *v=&dst.stVFrame;
    int ok=v->enPixelFormat==PIXEL_FORMAT_YVU_SEMIPLANAR_420 &&
           v->enCompressMode==COMPRESS_MODE_NONE && v->u64VirAddr[0] && v->u64VirAddr[1] &&
           v->u32Stride[0]>=W && v->u32Stride[1]>=W;
    if(ok)for(int y=0;y<H+H/2;y++){
        int p=y>=H;
        memcpy(packet.pixels+y*W,(void*)(uintptr_t)(v->u64VirAddr[p]+(y-p*H)*v->u32Stride[p]),W);
    }
    MppFrmDestroy(&dst);
    return ok?0:-1;
}
static int stream(int fd,Models *m){
    Decision states[2];
    decision_init(&states[HAND],HAND);
    decision_init(&states[TRASH],TRASH);
    unsigned start=ticks(),frames=0;
    int errors=0,rc=0;
    puts("VIEW_READY");fflush(stdout);
    while(!stopping && ticks()-start<600000u){
        unsigned then=ticks();
        char req=0;
        ssize_t got=recv(fd,&req,1,0);
        if(got<0 && errno==EINTR)continue;
        if(got!=1 || (req!='F' && req!='T')){
            if(got<0)rc=31;
            if(got>0)rc=32;
            printf("VIEW_IO recv %d %d\n",(int)got,got<0?errno:0);
            break;
        }
        int mode=req=='F'?HAND:TRASH;
        if(mode!=m->mode){
            models_close(m);
            if(models_open(m,mode,ANGLES_MULTI,0)){
                *m=(Models){0};
                rc=25;break;
            }
            decision_rearm(&states[mode]);
            errors=0;
        }
        Decision *s=&states[mode];
        VIDEO_FRAME_INFO_S src={0};
        if(HI_MPI_VPSS_GetChnFrame(AIC_VPSS_GRP,AIC_VPSS_ZOUT_CHN,&src,1000)){rc=21;break;}
        Observation o={0};
        int bad=infer_frame(m,&src,&o);
        int missing=preview_pixels(&src);
        if(HI_MPI_VPSS_ReleaseChnFrame(AIC_VPSS_GRP,AIC_VPSS_ZOUT_CHN,&src)){rc=22;break;}
        if(missing){rc=23;break;}
        if(bad){o.id=INPUT_ERROR;o.score=0;o.hands.main=NONE;if(++errors>=5){rc=24;break;}}
        else errors=0;
        decision_step(s,o.id,o.score);
        const int empty[4]={0};
        const int *b=o.hands.main>=0?o.hands.boxes[o.hands.main]:empty;
        int32_t meta[WORDS]={0x31564154,++frames,ticks()-start,s->status,o.id,o.score,
            s->label,s->total,s->event,b[0],b[1],b[2],b[3],o.detail.rotation,o.detail.conflict,
            s->streak,s->absent,s->locked,mode==HAND?o.hands.count:-1,N};
        memcpy(packet.meta,meta,sizeof meta);
        for(size_t n=0;n<sizeof packet;){
            size_t chunk=sizeof packet-n;
            if(chunk>16384)chunk=16384;
            ssize_t k=send(fd,((unsigned char*)&packet)+n,chunk,MSG_NOSIGNAL);
            if(k<0 && errno==EINTR && !stopping)continue;
            if(k<=0){printf("VIEW_IO send %u %d\n",(unsigned)n,errno);rc=33;goto finished;}
            n+=(size_t)k;
            if(n<sizeof packet)usleep(4500);
        }
        unsigned elapsed=ticks()-then;
        if(elapsed<160)usleep((160-elapsed)*1000);
    }
finished:
    printf("VIEW_STOP frames=%u count=%u rc=%d\n",frames,states[HAND].total+states[TRASH].total,rc);fflush(stdout);
    return rc;
}
int main(int argc,char **argv,char **envp){
    (void)envp;
    if(argc!=5||strlen(argv[4])!=32)return 2;
    signal(SIGPIPE,SIG_IGN);signal(SIGTERM,request_stop);signal(SIGINT,request_stop);
    int fd=session(argv[1],argv[2],atoi(argv[3]),argv[4]);
    if(fd<0)return 3;
    AicMediaInfo *a=&g_aicMediaInfo;
    Models m={0};int rc=10;
    if(sdk_init()!=SDK_INIT_SUCC)goto done;
    ViPramCfg();
    if(SAMPLE_COMM_VI_GetSizeBySensor(a->viCfg.astViInfo[0].stSnsInfo.enSnsType,&a->enPicSize) ||
       SAMPLE_COMM_SYS_GetPicSize(a->enPicSize,&a->stSize))goto sdk;
    StVbParamCfg(&a->vbCfg);rc=11;
    if(SAMPLE_COMM_SYS_Init(&a->vbCfg))goto sdk;
    VpssParamCfg();rc=13;
    if(ViVpssCreate(&a->viSess,&a->viCfg,&a->vpssCfg))goto sys;
    rc=15;
    if(!models_open(&m,HAND,ANGLES_MULTI,0)){
        rc=stream(fd,&m);
        models_close(&m);
    }
    SAMPLE_COMM_VI_UnBind_VPSS(a->viCfg.astViInfo[0].stPipeInfo.aPipe[0],a->viCfg.astViInfo[0].stChnInfo.ViChn,a->vpssCfg.grpId);
    VpssStop(&a->vpssCfg);ViStop(&a->viCfg);free(a->viSess);
sys:SAMPLE_COMM_SYS_Exit();
sdk:sdk_exit();
done:close(fd);return rc;
}
