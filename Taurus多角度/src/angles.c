#include "angles.h"

Vote fuse_angles(Angles *a)
{
    int scores[OTHER_HAND]={0}, turns[OTHER_HAND]={0};
    for (int r=0;r<4;r++) {
        Vote v=a->votes[r];
        if (v.id>=0 && v.id<OTHER_HAND && v.score>scores[v.id]) {
            scores[v.id]=v.score;
            turns[v.id]=r;
        }
    }
    int top=NONE, high=0, next=0;
    for (int i=0;i<OTHER_HAND;i++) {
        if (scores[i]>high) {next=high; high=scores[i]; top=i;}
        else if (scores[i]>next) next=scores[i];
    }
    a->rotation=NONE;
    a->conflict=next>0 && high-next<ANGLE_GAP;
    if (top==NONE || high<sample_q12(MIN_PERCENT) || a->conflict)
        return (Vote){OTHER_HAND,0};
    a->rotation=turns[top]*90;
    return (Vote){top,high};
}

static int clip(int x, int limit)
{
    return (x<0 ? 0 : x>limit ? limit : x)&~1;
}

void expand_hand(const int b[4], int r, int roi[4])
{
    int w=b[2]-b[0], h=b[3]-b[1];
    roi[0]=clip(b[0]-w/(r==1?2:r==3?10:6),640);
    roi[1]=clip(b[1]-h/(r==0?2:r==2?10:6),384);
    roi[2]=clip(b[2]+w/(r==3?2:r==1?10:6),640);
    roi[3]=clip(b[3]+h/(r==2?2:r==0?10:6),384);
}

void flip_box(int b[4])
{
    int x=b[0], y=b[1];
    b[0]=640-b[2]; b[1]=384-b[3];
    b[2]=640-x; b[3]=384-y;
}

void rotate_plane(const uint8_t *src, int stride, uint8_t *dst, int pitch,
                  const int roi[4], int width, int height, int r, int p)
{
    /* Match the prototype's center sampling on both Y and VU planes. */
    int w=roi[2]-roi[0], h=roi[3]-roi[1], xs[640];
    width>>=p;
    height>>=p;
    for (int x=0;x<width;x++) {
        int u=(r==1||r==2)?width-1-x:x;
        xs[x]=((r&1?roi[1]:roi[0])+(2*u+1)*(r&1?h:w)/(2*width))>>p;
    }
    for (int y=0;y<height;y++) {
        int v=(r==2||r==3)?height-1-y:y;
        int t=((r&1?roi[0]:roi[1])+(2*v+1)*(r&1?w:h)/(2*height))>>p;
        uint8_t *row=dst+y*pitch;
        for (int x=0;x<width;x++) {
            int sx=(r&1)?t:xs[x], sy=(r&1)?xs[x]:t;
            const uint8_t *s=src+sy*stride+(sx<<p);
            row[x<<p]=s[0];
            if (p) row[2*x+1]=s[1];
        }
    }
}
