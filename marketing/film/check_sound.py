"""Level and brightness of each scene, so the build-up can be checked by numbers."""
import json,numpy as np
from scipy.io import wavfile
sr,a=wavfile.read('out/sound.wav');a=a/32768;t=0
for q in json.load(open('timing.json')):
    s=a[int(t*sr):int((t+q['dur'])*sr)];m=s.mean(1);F=abs(np.fft.rfft(m))**2;f=np.fft.rfftfreq(len(m),1/sr);T=F.sum()
    print(f"{q['id']:7}{t:6.1f}s {20*np.log10(np.sqrt((s**2).mean())+1e-9):6.1f} dB  <150 {F[f<150].sum()/T:4.0%}  >2k {F[f>=2000].sum()/T:5.1%}");t+=q['dur']
print('peak',abs(a).max().round(3))
