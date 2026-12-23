"""Sound for the film: original music and effects made here (nothing to license), plus the voice.
python sound.py timing   -> writes timing.json (scene lengths follow vo/<scene id>.wav|mp3 when they exist)
python sound.py          -> writes out/sound.wav
"""
import json,sys,subprocess,pathlib
import numpy as np
from scipy.signal import butter,sosfilt,fftconvolve
from scipy.io import wavfile
SR=48000; here=pathlib.Path(__file__).parent; VO=here/'vo'
GAP={'run':1.2,'build':.7,'leave':.9,'touch':1.0,'end':2.2}
BPM=108;beat=60/BPM;bar=4*beat;HALF=2*beat
rng=np.random.default_rng(7)
def voice(i):
    for e in('wav','mp3','m4a'):
        f=VO/f'{i}.{e}'
        if f.exists():
            b=subprocess.run(['ffmpeg','-v','error','-i',str(f),'-af','silenceremove=1:0:-48dB,areverse,silenceremove=1:0:-48dB,areverse','-ac','1','-ar',str(SR),'-f','f32le','-'],capture_output=True,check=True).stdout
            return np.frombuffer(b,np.float32)
script=json.loads((here/'script.json').read_text('utf8')); vo={q['id']:voice(q['id']) for q in script}
for q in script:
    v=vo[q['id']]
    if v is not None:q['dur']=round(np.ceil(max(1.9,.15+len(v)/SR+GAP.get(q['id'],.45))/HALF-.12)*HALF,4)  # cuts stay on the beat
(here/'timing.json').write_text(json.dumps([{'id':q['id'],'dur':q['dur']} for q in script]))
if len(sys.argv)>1:sys.exit()
S={};k=0
for q in script:S[q['id']]=k;k+=q['dur']
END=k;N=int((END+.05)*SR);mus=np.zeros((N,2));fx=np.zeros((N,2))
def put(bus,t,s,g=1,pan=0):
    i=int(t*SR)
    if i<0 or i>=N:return
    s=s[:N-i];bus[i:i+len(s),0]+=s*g*np.sqrt((1-pan)/2);bus[i:i+len(s),1]+=s*g*np.sqrt((1+pan)/2)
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
turn=S['pays'];tense=S['same'];D={q['id']:q['dur'] for q in script};off=S['off']+D['off']*.8;ids=[q['id'] for q in script]
# ---- 1. the night: a few piano notes, then nothing at all when the phone goes off
for t,m,g in((0,69,.2),(beat*2,64,.13),(bar,72,.2),(bar+2*beat,71,.17)):put(mus,t,piano(m),g,-.15);put(mus,t+.012,piano(m-12),g*.45,.1)
put(mus,0,pad([45,52,57],off+.1,700,.8),.13)
put(mus,S['run']+beat*3,piano(57,4),.2);put(mus,S['run']+beat*3+.01,piano(45,4),.2)
# a muted guitar that never settles, joined by a pulse; it tightens until the calls start
t=S['check'];i=0;SEQ=[45,57,52,60,45,57,53,60]
while t<S['build']-.05:
    q=(t-S['check'])/(S['build']-S['check']);n=body(filt(pluck(SEQ[i%8]+(0 if (i//8)%2==0 else (-2 if i%8<4 else 0)),.5,.3),1500+2600*q))*env(int(.5*SR),7)
    put(mus,t,n,.24+.24*q,-.2 if i%2 else .2)
    if i%2==0:put(mus,t,kick(),.2+.22*q)
    if t>=S['call']:put(mus,t+beat/4,shake(.04),.05+.04*q,.4)
    t+=beat/2;i+=1
put(mus,S['check'],pad([33,45,52],S['build']-S['check']+.2,500,1.5),.17);put(mus,S['call'],pad([53,57,60,64],D['call']+.1,1300,1.6),.13)
put(mus,S['build'],piano(41,4),.3);put(mus,S['build'],piano(53,4),.2)
for t,m,g in((0,69,.17),(2,67,.15),(4,64,.17),(6,60,.15)):put(mus,S['leave']+t*beat,piano(m),g);put(mus,S['leave']+t*beat+.012,piano(m-12),g*.5)
put(mus,S['leave'],pad([41,48,57],D['leave']*.667,600,1),.12);cut=S['leave']+D['leave']*.6667;put(mus,cut,piano(38,4),.34);put(mus,cut,piano(45,4),.2)
# ---- 2. "Same Sunday": the air changes, the guitar picks its way in
put(mus,tense,pad([48,55,62,64],D['same']+.6,1500,1.5),.17);put(mus,turn-bar,swell(bar,400,7000),.05)
for k,m in enumerate((67,69,72,74,76,79)):put(mus,turn-(6-k)*beat/2,guitar(m,1.2),.11+.022*k,-.25)
# ---- 3. with NetPort: C Am F G, two guitars answering each other, and a tune to go home with
CH=[(36,[60,64,67,72]),(33,[57,60,64,69]),(29,[57,60,65,69]),(31,[59,62,67,71])];PAT=[0,2,1,3,2,1,3,2];ANS=[[(1.5,76),(2,79),(3.5,76)],[(1.5,72),(2,76),(3.5,74)],[(1.5,77),(2,81),(3.5,77)],[(1.5,74),(2,79),(3.5,74)]]
TUNE=[[(0,76),(.75,79),(1.5,81),(2.5,79)],[(0,76),(.75,74),(1.5,72)],[(0,72),(.75,77),(1.5,81),(2.5,79)],[(0,79),(1.5,74),(2.5,76)]]
#        guitar answer bass drums hand  shake clap tune pad
LV=dict(pays=(1,0,0,0,0,0,0,0,.6),online=(1,.5,.5,0,0,.4,0,0,.7),sms=(1,.7,.7,0,.35,.7,0,0,.7),touch=(1,.9,1,.8,.7,.9,0,.8,.9),monday=(1,.9,1,.75,.8,1,0,.35,.8),
 money=(.95,0,.65,0,0,.35,0,.55,1),next=(1.05,1,1.1,1,1,1.1,1,1.15,1.25),end=(1,.6,.7,0,0,.3,0,1,1.1)); LV['try']=(1.05,1,1.1,1,1,1.1,1,1,1.2)
b=0;t=turn;stop=END-bar*1.25;hum=lambda:rng.normal(0,.0045)
while t<stop:
    G,A,B,K,HD,SH,CL,TU,PD=LV[[i for i in ids if S[i]<=t+.02][-1]];bs,ch=CH[b%4]
    put(mus,t,pad(ch,bar+.7,1500,.35),.15*PD)
    for i in range(8):
        sw=.018 if i%2 else 0;put(mus,t+i*beat/2+sw+hum(),guitar(ch[PAT[i]],1.4,.5),.2*G*(1.15 if i in(0,3,6) else .85),-.42)
    if A:[put(mus,t+q*beat+hum(),guitar(m,1.1,.8),.12*A,.45) for q,m in ANS[b%4]]
    if B:[put(mus,t+q*beat,bass(bs+12+e,l*beat),.17*B) for q,e,l in((0,0,1.4),(1.5,0,.5),(2.5,7 if b%2 else 12,.5),(3,7,.9))]
    if K:[put(mus,t+q*beat,kick(),.42*K*g) for q,g in((0,1),(1,.7),(2,.95),(3,.7))]
    if HD:[put(mus,t+q*beat+hum(),drum(fr,k,sl),.16*HD*g,.22) for q,fr,k,sl,g in((.5,210,20,.3,.6),(1,300,24,.6,.7),(1.75,165,11,.1,1),(2.5,210,20,.3,.7),(3,300,24,.6,.8),(3.5,165,11,.1,.9),(3.75,210,18,.2,.6))]
    if SH:[put(mus,t+i*beat/4+(.014 if i%2 else 0),shake(),.055*SH*(1 if i%4==2 else .5 if i%2==0 else .33),-.3) for i in range(16)]
    if CL:[put(mus,t+q*beat+hum(),clap(),.085*CL,.12) for q in(1,3)]
    if TU:
        for q,m in TUNE[b%4]:
            put(mus,t+q*beat,thumb(m,1.7),.15*TU,.08)
            if TU>=1:put(mus,t+q*beat+.008,guitar(m,1.4,.7),.1*TU,.25);put(mus,t+q*beat,thumb(m+12,1.2),.04*TU,-.2)
    nxt=[i for i in ids if abs(S[i]-t-bar)<.05]
    if nxt and nxt[0] in('touch','next'):  # hand-drum pick-up into the lift
        [put(mus,t+(3+q/4)*beat,drum(fr,14,.3),.17+.03*q,.1) for q,fr in enumerate((165,210,250,300))];put(mus,t+bar/2,swell(bar/2,600,9000),.05)
    b+=1;t+=bar
for i,m in enumerate([48,55,60,64,67,72,76,79]):put(mus,t+i*.055,guitar(m,3.6,.6),.24,(i-3.5)/9)
put(mus,t,bass(36,2.4),.18);put(mus,t+beat,thumb(84,2.4),.1);put(mus,t,pad([48,55,60,64,67],END-t,1500,.3),.17)
# effects
def tone(fr,d,k=9):t=np.arange(int(d*SR))/SR;return np.sin(2*np.pi*fr*t)*np.exp(-k*t)*np.minimum(1,t*300)
ding=lambda t,g=.1:(put(fx,t,tone(1318,.35),g,.35),put(fx,t+.07,tone(1760,.45),g*.8,.35))
n=int(.5*SR);put(fx,off,np.sin(2*np.pi*np.cumsum(np.linspace(420,60,n))/SR)*np.linspace(1,0,n)**2,.3)
for i in range(34):put(fx,off+.3+rng.random()*1.6,filt(rng.normal(0,1,900),1800)*np.exp(-np.arange(900)/110),.1,rng.random()*.8)
for a in(S['check']+.55,S['check']+1.75,S['switch']+1.65):ding(a)
put(fx,S['switch']+.45,filt(rng.normal(0,1,1500),2500)*np.exp(-np.arange(1500)/160),.22,.3)
t=S['call']+.4
while t<S['build']-.5:
    q=np.arange(int(.62*SR))/SR;put(fx,t,filt(np.sign(np.sin(2*np.pi*152*q)),700)*np.minimum(1,q*60)*np.minimum(1,(.62-q)*40),.055,.3);t+=bar/2
m=S['build']+D['build']*.5;t=m
while t<S['leave']-.3:put(fx,t+.05,filt(rng.normal(0,1,1400),3200)*np.exp(-np.arange(1400)/90),.26);t+=beat
ding(S['pays']+.4,.1);ding(S['sms']+.45,.1)
for i,mm in enumerate((72,76,79,84)):put(fx,S['online']+.25+i*.06,thumb(mm,1.5),.17,.3)
for fr in(.25,.5,.75):put(fx,S['monday']+D['monday']*fr,tone(880,.12,30),.1)
for i in range(5):put(fx,S['try']+1.111+i*.2778,tone(1046,.1,38),.07,.4)
# one room for everything
L=int(1.7*SR);ir=np.stack([filt(rng.normal(0,1,L),4500)*np.exp(-np.arange(L)/SR*3.6) for _ in'lr'],1);ir/=np.sqrt((ir**2).sum(0))
wet=lambda b,g:b+g*np.stack([fftconvolve(b[:,i],ir[:,i])[:N] for i in(0,1)],1)
T=np.arange(N)/SR;mus*=np.interp(T,[0,tense-.1,tense+.2,turn+bar,turn+2*bar],[.68,.68,1.7,1.7,1.15])[:,None]  # night low, the turn close and warm
mus=wet(mus,.28);fx=wet(fx,.2);have=[i for i in vo if vo[i] is not None];mix=mus*1.0+fx
if have:
    v=np.zeros(N)
    for i in have:
        a=int((S[i]+.15)*SR);z=vo[i][:N-a];v[a:a+len(z)]+=z
    v=filt(v,75,'high');v*=.16/np.sqrt((v[abs(v)>.01]**2).mean())
    e=np.convolve(np.pad(abs(v)[::480],(0,1)),np.hanning(45)/22,'same');e=np.interp(np.arange(N),np.arange(len(e))*480,np.clip(e/.09,0,1))
    mix=mus*(.62*(1-.62*e))[:,None]+fx*(.8*(1-.4*e))[:,None]+v[:,None]*1.0
mix*=np.clip((END-np.arange(N)/SR)/1.2,0,1)[:,None];pk=np.percentile(abs(mix),99.95);mix=np.tanh(mix*1.05/pk)*.86
(here/'out').mkdir(exist_ok=True);wavfile.write(here/'out/sound.wav',SR,(mix*32767).astype(np.int16));print(f'{END:.1f}s, voice lines: {len(have)}/{len(script)}')
