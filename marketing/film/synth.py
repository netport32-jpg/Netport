"""Instruments shared by the films. Everything is made here, so there is nothing to license."""
import subprocess
import numpy as np
from scipy.signal import butter,sosfilt,fftconvolve
SR=48000;BPM=108;beat=60/BPM;bar=4*beat;HALF=2*beat
rng=np.random.default_rng(7)
def voice(VO,i):
    for e in('wav','mp3','m4a'):
        f=VO/f'{i}.{e}'
        if f.exists():
            b=subprocess.run(['ffmpeg','-v','error','-i',str(f),'-af','silenceremove=1:0:-48dB,areverse,silenceremove=1:0:-48dB,areverse','-ac','1','-ar',str(SR),'-f','f32le','-'],capture_output=True,check=True).stdout
            return np.frombuffer(b,np.float32)
def put(bus,t,s,g=1,pan=0):
    i=int(t*SR)
    if i<0 or i>=len(bus):return
    s=s[:len(bus)-i];bus[i:i+len(s),0]+=s*g*np.sqrt((1-pan)/2);bus[i:i+len(s),1]+=s*g*np.sqrt((1+pan)/2)
f=lambda m:440*2**((m-69)/12)
def filt(s,fc,kind='low',o=2):return sosfilt(butter(o,fc,kind,fs=SR,output='sos'),s)
_c={}
def pluck(m,d=1.6,br=.5):
    if(m,d,br)in _c:return _c[m,d,br]
    n=int(d*SR);P=SR/f(m);p=int(P);b=filt(rng.uniform(-1,1,p),3000+6000*br);b/=abs(b).max();o=np.empty(n);o[:p]=b;prev=0
    for a in range(p,n,p):  # Karplus-Strong, one period at a time
        q=o[a-p:a];z=.996*(.5*q+.5*np.concatenate([[prev],q[:-1]]));prev=q[-1];e=min(n,a+p);o[a:e]=z[:e-a]
    o*=np.minimum(1,np.arange(n)/60)*np.exp(-np.arange(n)/SR*1.5);_c[m,d,br]=o;return o
def thumb(m,d=1.4):  # kalimba-like
    t=np.arange(int(d*SR))/SR;w=2*np.pi*f(m)*t;return(np.sin(w)*np.exp(-3.2*t)+.28*np.sin(5.4*w)*np.exp(-22*t)+.12*np.sin(2*w)*np.exp(-6*t))*np.minimum(1,t*400)
def pad(ms,d,fc=900,at=1.2):
    t=np.arange(int(d*SR))/SR;s=sum(sum(2*((f(m)*(1+dt)*t+ph)%1)-1 for dt,ph in((-.0025,.1),(.0025,.6))) for m in ms)/len(ms)/2
    return filt(s,fc)*np.clip(t/at,0,1)*np.clip((d-t)/at,0,1)
env=lambda n,k:np.exp(-np.arange(n)/SR*k)
def body(s):return .62*s+.5*filt(s,[95,135],'band',1)+.45*filt(s,[190,270],'band',1)+.2*filt(s,[2300,3600],'band',1)  # wooden box
def guitar(m,d=1.5,br=.55):
    k=('g',m,d,br)
    if k not in _c:
        n=int(d*SR);tick=np.zeros(n);w=int(.006*SR);tick[:w]=filt(rng.normal(0,1,w),[1800,5000],'band')*env(w,500);_c[k]=body(pluck(m,d,br)*.94+pluck(m+.04,d,br*.8)[:n]*.35+tick*.22)
    return _c[k]
def piano(m,d=3.4):  # felt upright: soft hammer, upper notes die first
    t=np.arange(int(d*SR))/SR;s=sum(a*np.sin(2*np.pi*f(m)*h*np.sqrt(1+.0004*h*h)*t)*np.exp(-t*(.9+.75*h)) for h,a in((1,1),(2,.42),(3,.2),(4,.09),(5,.04)))
    w=int(.012*SR);s[:w]+=filt(rng.normal(0,1,w),900)*.35*env(w,300);return s*np.minimum(1,t*180)
def bass(m,d=1):
    t=np.arange(int(d*SR))/SR;return np.tanh(1.5*(np.sin(2*np.pi*f(m)*t)+.35*np.sin(4*np.pi*f(m)*t)*np.exp(-5*t)))*np.minimum(1,t*150)*np.exp(-1.7*t)*np.clip((d-t)*20,0,1)
def kick():t=np.arange(int(.32*SR))/SR;return np.sin(2*np.pi*(46*t+7*(1-np.exp(-32*t))))*np.exp(-11*t)
def drum(fr,k=13,slap=.12):t=np.arange(int(.34*SR))/SR;return np.sin(2*np.pi*(fr*t+fr*.012*(1-np.exp(-45*t))))*np.exp(-k*t)*np.minimum(1,t*900)+filt(rng.normal(0,1,len(t)),[700,3500],'band')*np.exp(-t*85)*slap
def shake(l=.06):n=int(l*SR);return filt(rng.normal(0,1,n),[5200,12000],'band')*np.minimum(1,np.arange(n)/(.012*SR))*env(n,42)
def clap():
    n=int(.2*SR);s=np.zeros(n)
    for o in(0,.011,.021):q=int(o*SR);s[q:]+=(filt(rng.normal(0,1,n),[900,4200],'band')*env(n,34))[:n-q]
    return s
def swell(d,lo=500,hi=6000):
    n=int(d*SR);w=rng.normal(0,1,n);q=np.linspace(0,1,n);return(filt(w,lo)*(1-q)+filt(w,[lo,hi],'band')*q)*q**2.6
def tone(fr,d,k=9):t=np.arange(int(d*SR))/SR;return np.sin(2*np.pi*fr*t)*np.exp(-k*t)*np.minimum(1,t*300)
