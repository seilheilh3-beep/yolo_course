#include <stdio.h>
#include <string.h>
#include "decision.h"
#include "hud.h"
#include "selftest.h"
#include "angles.h"

static int angle_tests(void)
{
    /* Padded planes check orientation, stride and VU pair ordering. */
    const uint8_t y[24]={1,2,3,4,0,0, 5,6,7,8,0,0, 9,10,11,12,0,0, 13,14,15,16,0,0};
    const uint8_t vu[12]={11,21,12,22,0,0, 13,23,14,24,0,0};
    const uint8_t expected[4][4]={{1,4,13,16},{13,1,16,4},{16,13,4,1},{4,16,1,13}};
    const uint8_t pairs[4][4]={{1,2,3,4},{3,1,4,2},{4,3,2,1},{2,4,1,3}};
    const int full[4]={0,0,4,4};
    for (int r=0;r<4;r++) {
        uint8_t out[24]={0};
        rotate_plane(y,6,out,6,full,4,4,r,0);
        if (out[0]!=expected[r][0] || out[3]!=expected[r][1] ||
            out[18]!=expected[r][2] || out[21]!=expected[r][3] || out[4]) return 31;
        rotate_plane(vu,6,out,6,full,4,4,r,1);
        for (int j=0;j<4;j++) {
            int index=(j/2)*6+(j%2)*2;
            if (out[index]!=10+pairs[r][j] || out[index+1]!=20+pairs[r][j]) return 32;
        }
        int roi[4], edge[4]={0,0,640,384};
        expand_hand(edge,r,roi);
        if (memcmp(edge,roi,sizeof(roi))) return 33;
    }
    int box[4]={10,20,90,120};
    flip_box(box);
    if (box[0]!=550 || box[1]!=264 || box[2]!=630 || box[3]!=364) return 34;
    flip_box(box);
    if (box[0]!=10 || box[1]!=20 || box[2]!=90 || box[3]!=120) return 35;
    Angles a={.votes={{7,4096},{3,3900},{7,4096},{3,4036}}};
    Vote v=fuse_angles(&a);
    if (v.id!=3 || v.score!=4036 || a.rotation!=270 || a.conflict) return 36;
    a.votes[0]=(Vote){1,3627};
    if (fuse_angles(&a).id!=OTHER_HAND || !a.conflict) return 37;
    a.votes[0].score--;
    if (fuse_angles(&a).id!=3 || a.conflict) return 38;
    a=(Angles){.votes={{7,4096},{7,4096},{7,4096},{7,4096}}};
    if (fuse_angles(&a).id!=OTHER_HAND || a.rotation!=NONE) return 39;
    a.votes[2]=(Vote){3,sample_q12(MIN_PERCENT)-1};
    if (fuse_angles(&a).id!=OTHER_HAND) return 40;
    a.votes[2].score++;
    v=fuse_angles(&a);
    if (v.id!=3 || a.rotation!=180) return 41;
    Decision s;
    decision_init(&s,HAND);
    for (int i=0;i<6;i++)
        if (decision_step(&s,v.id,v.score)!=(i==2)) return 42;
    for (int i=0;i<5;i++) decision_step(&s,OTHER_HAND,0);
    if (s.locked!=3 || s.total!=1) return 43;
    for (int i=0;i<5;i++) decision_step(&s,NONE,0);
    if (s.locked!=NONE) return 44;
    puts("TEST ANGLES rotation=4 chroma=VU boxes=OK fusion=OK lock=OK");
    return 0;
}

/* Runs before any SDK/device initialization, including on a host CPU emulator. */
int selftest(void)
{
    int rc=angle_tests();
    if (rc) return rc;
    static uint8_t frame[800*480*3/2];
    Screen screen={frame,frame+800*480,800,800};
    Decision s;
    unsigned checksum=0;
    for (int mode=TRASH;mode<=HAND;mode++) {
        int id=mode==HAND?4:1;
        int exit_id=mode==HAND?NONE:20;
        decision_init(&s,mode);
        for (int i=0;i<18;i++) {
            const int empty=i>=10 && i<15;
            int percent=i==1?52:94;
            int event=decision_step(&s,empty?exit_id:id,sample_q12(percent));
            if (event!=(i==4 || i==17)) return 11+mode;
            memset(frame,128,sizeof(frame));
            draw_hud(screen,&s,NULL);
            for (unsigned j=0;j<sizeof(frame);j+=13u) checksum=checksum*33u+frame[j];
        }
        printf("TEST %s frames=18 events=%u\n",mode==HAND?"HAND":"TRASH",s.total);
        if (s.total!=2) return 13+mode;
    }
    printf("SELFTEST PASS hud=%08x (no camera or NNIE)\n",checksum);
    return 0;
}
