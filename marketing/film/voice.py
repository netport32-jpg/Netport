"""Speaks a film's lines with Kokoro-82M (Apache 2.0, free for commercial use).
python voice.py <folder with model.onnx and <voice>.bin> <film folder> <voice> [speed] [out folder]
Each line's "ipa" in script.json is what is spoken, so names like MikroTik and Karibu come out right.
"""
import sys,json,pathlib
import numpy as np,onnxruntime as ort
from scipy.io import wavfile
VOCAB={c:i for c,i in zip(';:,.!?',range(1,7))}
VOCAB.update({'—':9,'…':10,' ':16,'A':24,'I':25,'O':31,'Q':33,'S':35,'T':36,'W':39,'Y':41,'ᵊ':42,'ʤ':82,'ʧ':133,'æ':72,'ð':81,'ə':83,'ɛ':86,'ɜ':87,'ɡ':92,'ɪ':102,'ŋ':112,'ɑ':69,'ɒ':71,'ɔ':76,'θ':119,'ɹ':123,'ɾ':125,'ʃ':131,'ʊ':135,'ʌ':138,'ʒ':147,'ˈ':156,'ˌ':157,'ː':158})
VOCAB.update({c:i for c,i in zip('abcdefhijklmnopqrstuvwxyz',[43,44,45,46,47,48,50,51,52,53,54,55,56,57,58,59,60,61,62,63,64,65,66,67,68])})
model,film,name=pathlib.Path(sys.argv[1]),pathlib.Path(sys.argv[2]),sys.argv[3];speed=float(sys.argv[4]) if len(sys.argv)>4 else 1.
out=pathlib.Path(sys.argv[5]) if len(sys.argv)>5 else film/'vo';out.mkdir(parents=True,exist_ok=True)
o=ort.SessionOptions();o.intra_op_num_threads=4
s=ort.InferenceSession(str(model/'model.onnx'),o,providers=['CPUExecutionProvider'])
style=np.fromfile(model/f'{name}.bin',np.float32).reshape(-1,1,256);total=0
for q in json.loads((film/'script.json').read_text('utf8')):
    ids=[VOCAB[c] for c in q['ipa']]  # an unknown sound stops here rather than being dropped
    a=s.run(None,{'input_ids':np.array([[0,*ids,0]],np.int64),'style':style[len(ids)],'speed':np.array([speed*q.get('speed',1)],np.float32)})[0].squeeze()
    wavfile.write(out/f"{q['id']}.wav",24000,(np.clip(a,-1,1)*32767).astype(np.int16));total+=len(a)/24000
print(name,f'{total:.1f}s of speech')
