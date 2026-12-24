"""Sound for the second film: the voice in front, and music that moves with it.
python features/sound.py timing   -> writes features/timing.json from the recorded lines in features/vo
python features/sound.py          -> writes features/out/sound.wav
"""
import json,sys,pathlib
here=pathlib.Path(__file__).parent;sys.path.insert(0,str(here.parent))
import numpy as np
from scipy.signal import fftconvolve
from scipy.io import wavfile
from synth import *
GAP={'hook':.3,'rest':.7,'hand':.6,'log':.6,'tap':.6,'hear':.7,'undo':.6,'close':.7,'try':.7,'end':2.6}
script=json.loads((here/'script.json').read_text('utf8'));ids=[q['id'] for q in script];vo={i:voice(here/'vo',i) for i in ids}
D={i:round(np.ceil(max(1.9,.15+len(vo[i])/SR+GAP.get(i,.32))/beat-.1)*beat,4) for i in ids}  # cuts stay on the beat
# whole bars per chapter, so the tune always turns the page with the picture
for last in('rest','hand','log','tap','hear','paste','undo','close','try','end'):
    e=sum(D[i] for i in ids[:ids.index(last)+1]);D[last]=round(D[last]+(np.ceil(e/HALF-.02)*HALF-e),4)
(here/'timing.json').write_text(json.dumps([{'id':i,'dur':D[i]} for i in ids]))
if len(sys.argv)>1:print(sum(D.values()));sys.exit()
S={};k=0
for i in ids:S[i]=k;k+=D[i]
END=k;N=int((END+.05)*SR);mus=np.zeros((N,2));fx=np.zeros((N,2))
CH=[(33,[57,60,64,69]),(29,[57,60,65,69]),(36,[60,64,67,72]),(31,[59,62,67,71])]  # Am F C G
PAT=[0,2,1,3,2,1,3,2];ANS=[[(1.5,72),(2,76),(3.5,74)],[(1.5,77),(2,81),(3.5,77)],[(1.5,76),(2,79),(3.5,76)],[(1.5,74),(2,79),(3.5,74)]]
TUNE=[[(0,76),(.75,74),(1.5,72)],[(0,72),(.75,77),(1.5,81),(2.5,79)],[(0,76),(.75,79),(1.5,81),(2.5,79)],[(0,79),(1.5,74),(2.5,76)]]
#        guitar answer bass drums hand shake clap tune pad
LV=dict(hook=(.8,0,.6,.5,0,.7,0,0,.5),rest=(.55,0,.8,.75,.5,.8,0,0,.4),ask=(0,0,0,0,0,0,0,0,1.1),answer=(.7,.3,.45,0,.3,.55,0,.25,.9),hand=(.8,.5,.6,0,.5,.7,0,.4,.8),
 staff=(.95,0,.9,.6,.4,.8,0,0,.6),cant=(.95,.35,.9,.65,.5,.9,0,0,.6),log=(1,.6,.9,.65,.6,.9,.6,.3,.7),app=(1,.8,1,.8,.8,1,.8,.7,.8),tap=(1,.9,1,.8,.8,1,.8,.9,.8),
 rate=(.7,.2,.6,0,.4,.6,0,.2,.8),hear=(.8,.5,.6,0,.5,.6,0,.5,.9),paste=(.95,0,1,.7,.5,1,0,0,.5),move=(1,.6,1,.75,.7,1,.6,.3,.7),undo=(.9,.4,.8,.5,.5,.8,0,.3,.7),
 close=(1.05,1,1.1,1,1,1.1,1,1.1,1.25),end=(1,.6,.7,0,0,.3,0,1,1.1));LV['try']=(1.05,1,1.1,1,1,1.1,1,1,1.1)
hum=lambda:rng.normal(0,.0045);stop=S['end'];b=0;t=0.
level=lambda q:LV[[i for i in ids if S[i]<=q+.02][-1]]
while t<stop-.05:
    bs,ch=CH[b%4];PD=level(t)[8];put(mus,t,pad(ch,min(bar+.7,stop-t+.8),1500,.35),.15*PD)
    def go(q):return t+q*beat<stop-.03  # the last chord starts clean
    for i in range(8):
        if go(i/2):G=level(t+i*beat/2)[0];put(mus,t+i*beat/2+(.018 if i%2 else 0)+hum(),guitar(ch[PAT[i]],1.4,.5),.2*G*(1.15 if i in(0,3,6) else .85),-.42)
    for q,m in ANS[b%4]:
        if go(q):put(mus,t+q*beat+hum(),guitar(m,1.1,.8),.12*level(t+q*beat)[1],.45)
    for q,e,l in((0,0,1.4),(1.5,0,.5),(2.5,7 if b%2 else 12,.5),(3,7,.9)):
        if go(q):put(mus,t+q*beat,bass(bs+12+e,l*beat),.17*level(t+q*beat)[2])
    for q,g in((0,1),(1,.7),(2,.95),(3,.7)):
        if go(q):put(mus,t+q*beat,kick(),.42*g*level(t+q*beat)[3])
    for q,fr,k,sl,g in((.5,210,20,.3,.6),(1,300,24,.6,.7),(1.75,165,11,.1,1),(2.5,210,20,.3,.7),(3,300,24,.6,.8),(3.5,165,11,.1,.9),(3.75,210,18,.2,.6)):
        if go(q):put(mus,t+q*beat+hum(),drum(fr,k,sl),.16*g*level(t+q*beat)[4],.22)
    for i in range(16):
        if go(i/4):put(mus,t+i*beat/4+(.014 if i%2 else 0),shake(),.055*level(t+i*beat/4)[5]*(1 if i%4==2 else .5 if i%2==0 else .33),-.3)
    for q in(1,3):
        if go(q):put(mus,t+q*beat+hum(),clap(),.085*level(t+q*beat)[6],.12)
    for q,m in TUNE[b%4]:
        TU=level(t+q*beat)[7]
        if go(q) and TU:put(mus,t+q*beat,thumb(m,1.7),.15*TU,.08);put(mus,t+q*beat+.008,guitar(m,1.4,.7),.08*TU,.25)
    b+=1;t+=bar
# night: the band drops out for one line, and a piano takes it
for q,m in((0,69),(2,64),(3,72)):put(mus,S['ask']+q*beat,piano(m),.2,-.1);put(mus,S['ask']+q*beat+.012,piano(m-12),.09,.1)
for i in('app','close','try'):
    [put(mus,S[i]-(1-q/4)*beat,drum(fr,14,.3),.17+.03*q,.1) for q,fr in enumerate((165,210,250,300))];put(mus,S[i]-HALF,swell(HALF,600,9000),.05)
e=S['end']
for i,m in enumerate([48,55,60,64,67,72,76,79]):put(mus,e+i*.05,guitar(m,3.6,.6),.24,(i-3.5)/9)
put(mus,e,bass(36,2.4),.18);put(mus,e+2*beat,thumb(84,2.4),.1);put(mus,e,pad([48,55,60,64,67],END-e,1500,.3),.17)
# effects, each on the thing it belongs to (same moments as scenes.js)
at=lambda i,q:S[i]+D[i]*q
def ding(t,g=.075):put(fx,t,tone(1318,.35),g,.35);put(fx,t+.07,tone(1760,.45),g*.8,.35)
def pop(t,g=.13,p=.35):n=int(.09*SR);put(fx,t,np.sin(2*np.pi*np.cumsum(np.linspace(340,720,n))/SR)*np.sin(np.linspace(0,np.pi,n))**1.5,g,p)
def click(t,g=.2,p=.3):put(fx,t,filt(rng.normal(0,1,1300),2800)*np.exp(-np.arange(1300)/110),g,p)
for i in range(9):pop(S['hook']+.2+i*.2,.06)
for q in(.17,.26,.34,.43,.52,.7):ding(at('rest',q),.06)
pop(at('ask',.42))
for q in(.27,.47,.66,.76):pop(at('answer',q))
click(at('answer',.62));pop(S['hand']+.15);pop(at('hand',.42));ding(at('hand',.68))
for q in(.25,.76):click(at('cant',q),.25)
for i in range(4):click(S['log']+.4+i*.34,.13)
click(at('tap',.16),.3)
for i,m in enumerate((72,76,79,84)):put(fx,at('tap',.66)+i*.06,thumb(m,1.5),.15,.3);put(fx,S['paste']+max(D['paste']*.44+1.1,D['paste']*.66)+.68+i*.05,thumb(m,1.2),.1,.3)
for i in range(5):put(fx,at('rate',.16)+i*.13,thumb(76+i*2,.9),.1,.35);put(fx,S['try']+1.111+i*.2778,tone(1046,.1,38),.06,.4)
ding(at('rate',.62));pop(at('hear',.3));click(at('paste',.44)+.1,.3)
for i in range(5):put(fx,at('move',.3)+i*.2,swell(.4,500,5000)[::-1],.035,-.3+i*.15)
click(at('undo',.6),.25)
# one room for the band; the voice gets only a trace of it, so it sits in the same place
L=int(1.7*SR);ir=np.stack([filt(rng.normal(0,1,L),4500)*np.exp(-np.arange(L)/SR*3.6) for _ in'lr'],1);ir/=np.sqrt((ir**2).sum(0))
wet=lambda b,g:b+g*np.stack([fftconvolve(b[:,i],ir[:,i])[:N] for i in(0,1)],1)
mus=wet(mus,.28);fx=wet(fx,.2);v=np.zeros(N)
for i in ids:a=int((S[i]+.15)*SR);z=vo[i][:N-a];v[a:a+len(z)]+=z/np.sqrt((z[abs(z)>.02]**2).mean())
v=filt(v,75,'high');v=v-.22*filt(v,[240,420],'band',1)+.16*filt(v,[2600,5200],'band',1);v*=.17/np.sqrt((v[abs(v)>.3]**2).mean())
r=np.sqrt(np.convolve(v**2,np.ones(960)/960,'same'));v*=(np.maximum(r,.12)/.12)**-.35  # even out loud and quiet words
e=np.convolve(np.pad(abs(v)[::480],(0,1)),np.hanning(45)/22,'same');e=np.interp(np.arange(N),np.arange(len(e))*480,np.clip(e/.07,0,1))
mix=mus*(np.interp(np.arange(N)/SR,[S['end'],S['end']+1.2],[.8,1.5])*(1-.7*e))[:,None]+fx*(.75*(1-.35*e))[:,None]+wet(np.stack([v,v],1),.035)*1.15
mix*=np.clip((END-np.arange(N)/SR)/1.2,0,1)[:,None];pk=np.percentile(abs(mix),99.95);mix=np.tanh(mix*1.05/pk)*.86
(here/'out').mkdir(exist_ok=True);wavfile.write(here/'out/sound.wav',SR,(mix*32767).astype(np.int16));np.save(here/'out/voice.npy',v.astype(np.float32));print(f'{END:.1f}s')
