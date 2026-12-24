// The NetPort film. Every frame is a pure function of time, so it renders the same every run.
// Scene times come from script.json; change a "dur" there (or drop in a recording) and the film follows.
const W=1920,H=1080,INK='#14171a',PAPER='#ffffff',MIST='#f1f4f5',YEL='#ffd500',GRN='#1c7a4a',MUT='#8b949c';
const c=document.getElementById('c'),x=c.getContext('2d');
const cl=(v,a=0,b=1)=>Math.min(b,Math.max(a,v)),P=(t,a,b)=>cl((t-a)/(b-a)),L=(a,b,p)=>a+(b-a)*p;
const out=p=>1-Math.pow(1-p,3),io=p=>p<.5?4*p*p*p:1-Math.pow(-2*p+2,3)/2,back=p=>{const s=1.4,q=p-1;return 1+q*q*((s+1)*q+s)};
const rnd=n=>{const s=Math.sin(n*127.1+311.7)*43758.5453;return s-Math.floor(s)};
const hex=h=>h[0]==='r'?h.match(/\d+/g).map(Number):[1,3,5].map(i=>parseInt(h.slice(i,i+2),16)),mix=(a,b,p)=>{a=hex(a);b=hex(b);return `rgb(${a.map((v,i)=>Math.round(L(v,b[i],p)))})`};
const font=(s,w=700,f='Archivo')=>{x.font=`${w} ${s}px ${f}`;x.letterSpacing=f==='Archivo'&&s>40?`${-s*.035}px`:'0px'};
const rr=(a,b,w,h,r)=>{x.beginPath();x.roundRect(a,b,w,h,r)};
const al=(a,f)=>{if(a<=.002)return;x.save();x.globalAlpha*=cl(a);f();x.restore()};
const shadow=(o=.35,b=50,y=24)=>{x.shadowColor=`rgba(0,0,0,${o})`;x.shadowBlur=b;x.shadowOffsetY=y};
let S={},END=0,IMG={},noise;

/* ---------- type: words arrive as they are spoken. *word* = yellow or green */
function say(id,lines,px,py,size,o={}){return t=>{
  const s=S[id],a=o.from??s.s,b=o.to??s.e,words=lines.join(' ').split(' ').length,span=Math.min((b-a)*.62,words*.27);
  const gone=1-P(t,(o.hold??b)-.22,o.hold??b); if(t<a||gone<=0)return; font(size,o.w??720);x.textBaseline='alphabetic';
  let k=0;lines.forEach((ln,i)=>{const ws=ln.split(' ');let cx=px;
    if(o.center){cx=px-x.measureText(ln.replace(/\*/g,'')).width/2}
    ws.forEach(w=>{const hi=w.includes('*');w=w.replace(/\*/g,'');const st=a+.05+k++*span/words,p=out(P(t,st,st+.38));
      al(p*gone,()=>{x.fillStyle=hi?(o.hi??YEL):(o.col??PAPER);x.fillText(w,cx,py+i*size*1.06+(1-p)*size*.28)});
      cx+=x.measureText(w+' ').width})})}}

/* ---------- the flats */
const COLS=7,ROWS=7;
function flats(bx,by,cols,rows,o={}){ // bx,by = ground left
  const cw=o.cw??92,ch=o.ch??92,w=cols*cw+40,h=rows*ch+30,top=by-h,day=o.day??0,wall=mix(o.wall??'#333c44',o.wallDay??'#c9cfd3',day);
  x.fillStyle=wall;x.fillRect(bx,top,w,h);
  x.fillStyle=mix('#262d33','#b3bbc0',day);x.fillRect(bx+w-26,top,26,h); // shaded side
  x.fillStyle=mix('#48535c','#dfe3e5',day);x.fillRect(bx-10,top-12,w+20,14); // parapet
  // rooftop water tanks and mast
  const k=cw/92;x.fillStyle=mix('#39424a','#3a4149',day);
  [[.12,1],[.28,.85]].forEach(([f,s])=>{rr(bx+w*f,top-12-74*k*s,62*k*s,74*k*s,[16*k,16*k,3,3]);x.fill()});
  x.strokeStyle=x.fillStyle;x.lineWidth=5*k;x.beginPath();x.moveTo(bx+w*.8,top-10);x.lineTo(bx+w*.8,top-150*k);x.stroke();
  x.lineWidth=3*k;[60,95,130].forEach((y,i)=>{x.beginPath();x.moveTo(bx+w*.8-(26-i*5)*k,top-y*k);x.lineTo(bx+w*.8+(26-i*5)*k,top-y*k);x.stroke()});
  for(let r=0;r<rows;r++){x.fillStyle=mix('#434d56','#e6e9eb',day);x.fillRect(bx,top+22+r*ch+ch*.76,w-26,ch*.07);
   for(let q=0;q<cols;q++){const n=r*cols+q+(o.seed??0),wx=bx+20+q*cw,wy=top+22+r*ch,ww=cw*.62,wh=ch*.6,v=o.lit?o.lit(q,r,n):{a:1};
    x.fillStyle=mix('#15191d','#7d888f',day);x.fillRect(wx,wy,ww,wh);
    if(v.a>0){const warm=['#ffcf70','#ffdc94','#ffc457','#ffe3a8'][Math.floor(rnd(n)*4)];x.save();x.globalAlpha*=v.a;
      if(!day){x.shadowColor=v.c??'rgba(255,196,87,.55)';x.shadowBlur=22*k}
      x.fillStyle=v.c??warm;x.fillRect(wx,wy,ww,wh);x.shadowBlur=0;
      const g=x.createLinearGradient(0,wy,0,wy+wh);g.addColorStop(0,'rgba(255,255,255,.22)');g.addColorStop(1,'rgba(120,60,0,.28)');x.fillStyle=g;x.fillRect(wx,wy,ww,wh);
      if(rnd(n+9)>.45){x.fillStyle='rgba(80,38,0,.24)';x.fillRect(wx,wy,ww*.24,wh);x.fillRect(wx+ww*.76,wy,ww*.24,wh)} // curtains
      if(rnd(n+30)>.7){x.fillStyle='rgba(40,22,0,.55)';x.beginPath();x.arc(wx+ww*.5,wy+wh*.55,ww*.12,0,7);x.fill();rr(wx+ww*.32,wy+wh*.7,ww*.36,wh*.3,[8*k,8*k,0,0]);x.fill()}
      x.restore()}
    x.strokeStyle=mix('#0f1215','#eef0f1',day);x.lineWidth=2.5*k;x.strokeRect(wx,wy,ww,wh);x.beginPath();x.moveTo(wx+ww/2,wy);x.lineTo(wx+ww/2,wy+wh);x.stroke();
    if(rnd(n+60)>.83){[0,1,2].forEach(i=>{x.fillStyle=mix(['#5b3b3b','#3d5066','#5d5534'][i],['#c96f6f','#6f9ac9','#e0c35a'][i],day);x.fillRect(wx+4+i*ww*.32,wy+wh+2,ww*.22,ch*.2)})}}}
  return {x:bx,top,w,h,win:(q,r)=>[bx+20+q*cw+cw*.31,top+22+r*ch+ch*.3]}}

const GY=985,MX=1120;
function sky(d,g=0){const G=x.createLinearGradient(0,0,0,H);G.addColorStop(0,mix(mix('#0c0f12','#ffffff',d),'#fff3b8',g));G.addColorStop(.75,mix(mix('#262f38','#eef1f2',d),'#ffe57a',g));G.addColorStop(1,mix(mix('#3a4650','#e2e7e9',d),'#ffdf4d',g));x.fillStyle=G;x.fillRect(-600,-600,W+1200,H+1200);
  if(d<1)for(let i=0;i<70;i++)al((.12+.3*rnd(i+5))*(1-d),()=>{x.fillStyle='#fff';x.fillRect(rnd(i)*W,rnd(i+200)*430,2,2)})}
function skyline(d){for(let i=0;i<13;i++){const w=120+rnd(i)*120,h=110+rnd(i+40)*210,bx=-80+i*165;x.fillStyle=mix('#1c2329','#d6dcdf',d);x.fillRect(bx,GY-h,w,h);
  if(d<.9)for(let k=0;k<9;k++)if(rnd(i*20+k)>.45)al(.42*(1-d),()=>{x.fillStyle='#d8a94f';x.fillRect(bx+14+(k%3)*w*.3,GY-h+18+Math.floor(k/3)*38,13,15)})}
  x.fillStyle=mix('#101316','#c4ccd0',d);x.fillRect(-600,GY,W+1200,700)}
function cam(z,cx,cy,f){x.save();x.translate(W/2,H/2);x.scale(z,z);x.translate(-cx,-cy);f();x.restore()}
function cord(pts,p,w=11,col=YEL){if(p<=0)return;const path=new Path2D(pts);const el=cord.el??=document.createElementNS('http://www.w3.org/2000/svg','path');el.setAttribute('d',pts);const len=el.getTotalLength();
  x.save();x.lineCap='round';x.setLineDash([len*p,len*2]);x.strokeStyle='rgba(0,0,0,.35)';x.lineWidth=w+6;x.stroke(path);x.strokeStyle=col;x.lineWidth=w;x.stroke(path);x.restore();return el.getPointAtLength(len*p)}

/* ---------- props */
function phone(px,py,s,rot,draw,on=1){x.save();x.translate(px,py);x.rotate(rot);x.scale(s,s);x.save();shadow(.6,90,40);x.fillStyle='#050607';rr(-190,-390,380,780,56);x.fill();x.restore();
  x.strokeStyle='#3c444b';x.lineWidth=4;rr(-190,-390,380,780,56);x.stroke();x.save();rr(-174,-374,348,748,42);x.clip();x.fillStyle='#07090a';x.fillRect(-180,-380,360,760);
  al(on,()=>{const g=x.createLinearGradient(0,-380,0,380);g.addColorStop(0,'#2d353c');g.addColorStop(1,'#171b1f');x.fillStyle=g;x.fillRect(-180,-380,360,760);draw()});x.restore();
  x.fillStyle='#050607';rr(-50,-358,100,24,12);x.fill();x.restore()}
function lock(time){x.textAlign='center';x.fillStyle='#fff';font(92,600);x.fillText(time,0,-205);font(25,500);x.fillStyle='#c5ccd1';x.fillText('Sunday',0,-298);x.textAlign='left'}
function note(px,py,w,who,txt,time,p,o={}){if(p<=0)return;const e=back(cl(p));al(p*2,()=>{x.save();x.translate(px+w/2,py);x.scale(L(.86,1,e),L(.86,1,e));x.translate(-w/2,(1-out(cl(p)))*30);
  const s=o.s??1,hh=(txt.length*29+66)*s;x.save();shadow(.35,34,14);x.fillStyle=o.bg??'#fff';rr(0,0,w,hh,18*s);x.fill();x.restore();font(21*s,720);x.fillStyle=o.wc??INK;x.fillText(who,22*s,37*s);
  font(18*s,500);x.fillStyle='#69727a';x.textAlign='right';x.fillText(time,w-22*s,37*s);x.textAlign='left';txt.forEach((l,i)=>{font(21*s,500);x.fillStyle=o.tc??'#3a4149';x.fillText(l,22*s,(70+i*29)*s)});x.restore()})}
function mark(px,py,s){x.save();x.translate(px,py);x.scale(s,s);x.fillStyle=INK;rr(0,0,32,32,6);x.fill();x.strokeStyle='#fff';x.lineWidth=3;x.lineCap=x.lineJoin='round';x.stroke(new Path2D('M11 23.5V8.5h5.5a5.25 5.25 0 0 1 0 10.5H11'));x.fillStyle=YEL;x.beginPath();x.arc(22,23.25,2.25,0,7);x.fill();x.restore()}
function pill(txt,px,py,bg,fg,size=26){font(size,680);const w=x.measureText(txt).width+size*1.5;x.fillStyle=bg;rr(px-w/2,py-size*.95,w,size*1.9,size);x.fill();x.fillStyle=fg;x.textAlign='center';x.fillText(txt,px,py+size*.36);x.textAlign='left'}
function shade(a=.8){const g=x.createLinearGradient(0,0,1250,0);g.addColorStop(0,`rgba(12,15,18,${a})`);g.addColorStop(.62,`rgba(12,15,18,${a*.75})`);g.addColorStop(1,'rgba(12,15,18,0)');x.fillStyle=g;x.fillRect(0,0,W,H)}

/* ---------- scenes: [first line, last line, draw] */
const AM=[2,4]; // Amina's window
const scenes=()=>[
['ask','run',t=>{const a=S.ask.s,off=S.off.s+S.off.d*.8,z=L(1.0,1.1,io(P(t,a,S.run.e)));
  cam(z,W/2+40*P(t,a,S.run.e),H/2+20,()=>{sky(0);skyline(0);flats(MX,GY,COLS,ROWS,{lit:(q,r,n)=>({a:1-P(t,off+.25+rnd(n+3)*1.7,off+.33+rnd(n+3)*1.7)})})});
  shade(.72);
  const up=out(P(t,S.off.s,S.off.s+.7)),dn=io(P(t,S.run.s+.7,S.run.s+1.5));
  if(up>0&&dn<1){const slide=io(P(t,S.off.s+1.5,off)),on=1-P(t,off,off+.12);phone(1400,L(1500,570,up)+dn*1100,1.06,L(.12,-.06,up),()=>{lock('20:06');
     al(P(t,S.off.s+.7,S.off.s+1),()=>{x.fillStyle='rgba(255,255,255,.14)';rr(-140,20,280,84,42);x.fill();font(24,560);x.fillStyle=`rgba(255,255,255,${.85*(1-slide)})`;x.fillText('slide to power off',-46,71);
      x.fillStyle='#fff';x.beginPath();x.arc(-98+196*slide,62,35,0,7);x.fill();x.strokeStyle='#c0392b';x.lineWidth=5;x.beginPath();x.arc(-98+196*slide,63,13,-.9,4.05);x.moveTo(-98+196*slide,45);x.lineTo(-98+196*slide,60);x.stroke()})},on)}
  say('ask',['Let me ask you','something.'],120,500,112)(t);
  say('off',['If you *switched* *off*','your phone','this Sunday…'],120,440,108)(t);
  say('run',['Would your ISP','*still* *run?*'],120,500,128)(t)}],
['check','call',t=>{const a=S.check.s,b=S.call.e;
  cam(L(1.1,1.16,P(t,a,b)),W/2+60,H/2+20,()=>{sky(0);skyline(0);const F=flats(MX,GY,COLS,ROWS,{lit:(q,r,n)=>({a:rnd(n+3)>.86?1:0})})});
  x.fillStyle='rgba(12,15,18,.5)';x.fillRect(0,0,W,H);shade(.6);
  // every customer's cable ends at one phone
  for(let i=0;i<9;i++){const y=60+i*120,p=out(P(t,a+.1+i*.06,a+1.1+i*.06));cord(`M 1960 ${y} C 1800 ${y+60}, 1760 ${L(y,560,.7)}, 1560 ${L(y,560,.86)}`,p,7)}
  const ring=P(t,S.call.s+.4,S.call.s+.6),sh=ring*Math.sin(t*62)*(Math.sin(t*4.2)>-.2?1:0)*.014;
  phone(1400,565,1.14,-.03+sh,()=>{lock('20:'+String(6+Math.floor(P(t,a,b)*41)).padStart(2,'0'))});
  const X=1400-222;const gone=1-ring;
  al(gone,()=>{note(X,430,444,'M-PESA',['Confirmed. Ksh2,500.00 sent','for account BF1007'],'now',P(t,a+.5,a+.85));
   note(X,574,444,'Amina, 4B',['Nimelipa. Still no internet?'],'now',P(t,a+1.7,a+2.05));
   note(X,686,444,'Router: Kilimani',['Find BF1007. Enable. Again.'],'you',P(t,S.switch.s+.4,S.switch.s+.75),{bg:'#20262b',wc:YEL,tc:'#dfe3e6'});
   note(X,798,444,'Mama Njeri, 2A',['Boss, nimetuma pesa…'],'now',P(t,S.switch.s+1.6,S.switch.s+1.95))});
  al(ring,()=>{const n=1+Math.floor(P(t,S.call.s+.6,S.call.e-.4)*16);x.save();x.translate(1400,565);x.rotate(-.03+sh);x.textAlign='center';x.fillStyle='#fff';font(46,680);x.fillText(['Caretaker, Block B','Amina, 4B','Mama Njeri, 2A','Kevo, shop'][Math.floor((t-S.call.s)*1.5)%4],0,30);font(25,500);x.fillStyle='#c5ccd1';x.fillText('calling…',0,76);
    [[-95,'#c0392b',2.36],[95,GRN,0]].forEach(([px,col,r])=>{x.fillStyle=col;x.beginPath();x.arc(px,250,46,0,7);x.fill();x.save();x.translate(px,250);x.rotate(r);x.strokeStyle='#fff';x.lineWidth=9;x.lineCap='round';x.beginPath();x.arc(8,-8,26,1.75,2.95);x.stroke();x.restore()});
    x.textAlign='left';x.restore();pill(n+(n>1?' missed calls':' missed call'),1400,985,'#c0392b','#fff',34)});
  say('check',['Who checks the','M-Pesa message?','*You.*'],120,430,104)(t);
  say('switch',['Who switches them','back on?','*You.*'],120,430,104)(t);
  say('call',['And at night,','si it\'s *you*','they call?'],120,430,112)(t)}],
['build','build',t=>{const a=S.build.s,m=a+S.build.d*.5;x.fillStyle=INK;x.fillRect(0,0,W,H);
  say('build',['You started this','to build a business.'],W/2,360,124,{center:1,to:m,hold:S.build.e})(t);
  const e=out(P(t,m-.1,m+.4));al(e*(1-P(t,S.build.e-.2,S.build.e)),()=>{const f=Math.floor((t-m)/.5556),q=io(P((t-m)%.5556,0,.16)),k=f%2?q:1-q,kx=L(-125,125,k);x.save();x.translate(W/2,860);
    x.fillStyle=mix('#343b42',GRN,k);rr(-230,-105,460,210,105);x.fill();x.fillStyle=YEL;x.beginPath();x.arc(kx,0,88,0,7);x.fill();x.fillStyle=INK;font(56,800);x.textAlign='center';x.fillText('YOU',kx-1,20);x.textAlign='left';x.restore()});
  say('build',['Not to become *its* *switch.*'],W/2,665,124,{center:1,from:m,to:S.build.e})(t)}],
['leave','leave',t=>{const a=S.leave.s,b=S.leave.e,cut=a+S.leave.d*.6667,z=L(1.7,2.15,io(P(t,a,b)));let F;const ax=MX+20+AM[0]*92+28,ay=GY-7*92-30+22+AM[1]*92+27;
  cam(z,ax-250/z*1.55,ay+10,()=>{sky(0);skyline(0);F=flats(MX,GY,COLS,ROWS,{lit:(q,r,n)=>q===AM[0]&&r===AM[1]?{a:P(t,cut+.25,cut+.5),c:'#7fb4ff'}:{a:rnd(n+3)>.35?.8:0}})});
  shade(.86);
  const [sx,sy]=[W/2+(250/z*1.55)*z,H/2-10*z];
  x.strokeStyle=t<cut+.25?YEL:'#7fb4ff';x.lineWidth=6;rr(sx-42*z,sy-42*z,84*z,84*z,10);x.stroke();
  const mins=Math.floor(P(t,a+.4,cut)*164),hh=20+Math.floor((6+mins)/60),mm=String((6+mins)%60).padStart(2,'0');
  al(P(t,a+.3,a+.6),()=>pill(t<cut+.25?`Paid 20:06.  Now ${hh}:${mm}.  Still offline.`:'Now someone else\'s customer',sx,sy+42*z+62,t<cut+.25?'#fff':'#7fb4ff',INK,34));
  say('leave',['A customer who','paid, but is','still offline,','won\'t complain','forever.'],120,310,98,{to:cut,hold:cut})(t);
  say('leave',['They\'ll just','*leave.*'],120,500,136,{from:cut,to:b,hi:'#7fb4ff'})(t)}],
['same','same',t=>{const a=S.same.s,p=io(P(t,a+S.same.d*.42,a+S.same.d*.8));x.fillStyle=INK;x.fillRect(0,0,W,H);
  const w=io(P(t,S.same.e-.55,S.same.e));
  say('same',['Same Sunday.'],W/2,470,150,{center:1,to:a+1.4,hold:S.same.e-.3})(t);
  cord('M -40 700 C 240 560, 420 900, 700 748',cl(p*2.2),16);cord('M 1296 748 C 1500 600, 1700 880, 1960 720',cl(p*2.2-1.2),16);
  al(P(t,a+S.same.d*.48,a+S.same.d*.6)*(1-w),()=>{x.fillStyle='#fff';rr(690,658,180,180,36);x.fill();mark(699,667,5.06);font(104,680);x.fillStyle='#fff';x.fillText('NetPort',900,784)})}],
['pays','touch',t=>{const a=S.pays.s,b=S.touch.e,tch=S.touch.s,all=P(t,tch,tch+.1);
  const z=L(1.22,1.02,io(P(t,S.sms.e-.6,tch+.9)))+.03*P(t,a,b);let F;const lift=io(P(t,S.sms.e-.4,tch+.6));
  const cx=L(1130,W/2+10,lift),cy=L(610,H/2+10,lift);
  cam(z,cx,cy,()=>{sky(0);skyline(0);F=flats(MX,GY,COLS,ROWS,{lit:(q,r,n)=>{if(q===AM[0]&&r===AM[1])return{a:back(P(t,S.online.s+.2,S.online.s+.6))};const o=rnd(n+3);return{a:o>.35?1:P(t,tch+.1+o*3,tch+.3+o*3)}}})});
  shade(.8*(1-lift*.35));
  const ax=(MX+20+AM[0]*92+28-cx)*z+W/2,ay=(GY-7*92-30+22+AM[1]*92+27-cy)*z+H/2;
  al(1-P(t,tch-.3,tch),()=>{cord(`M 684 715 C 800 715, 860 ${ay+150}, 980 ${ay+90} S ${ax-150} ${ay+10}, ${ax-46} ${ay}`,io(P(t,a+.9,S.online.s+.35)),13);
   const r=P(t,S.online.s+.25,S.online.s+1.2);if(r>0&&r<1)al(1-r,()=>{x.strokeStyle=YEL;x.lineWidth=8;x.beginPath();x.arc(ax,ay,40+r*220,0,7);x.stroke()});
   note(120,640,560,'Amina\'s phone',['Confirmed. Ksh2,500.00 sent to','BARAKA FIBRE for account BF1007.'],'Sun 20:06',P(t,a+.35,a+.75),{s:1.22});
   const on=P(t,S.online.s+.5,S.online.s+.8);al(on,()=>pill('Online  20 Mbps',ax,ay-92,GRN,'#fff',32));
   note(120,830,560,'Baraka Fibre',['We got your KES 2,500. Your','internet is on until 19 January.'],'Sun 20:06',P(t,S.sms.s+.4,S.sms.s+.8),{s:1.22,bg:YEL,tc:INK})});
  say('pays',['Amina *pays.*'],120,430,140)(t);say('online',['She\'s *back*','*online.*'],120,350,140)(t);
  say('sms',['An SMS, with','*your* *name* on it.'],120,370,108)(t);
  // your evening: a table, tea, and a phone face down
  const tb=out(P(t,tch+.15,tch+.9));if(tb>0){const y=L(1200,905,tb);x.save();x.fillStyle='#0b0d0f';x.fillRect(0,y,W,300);x.fillStyle='#39424a';x.fillRect(0,y,W,5);
    x.save();shadow(.5,30,10);x.fillStyle='#2b3238';rr(120,y-24,360,24,[12,12,4,4]);x.fill();x.restore();x.fillStyle='#4a545c';rr(150,y-30,74,8,4);x.fill();
    x.fillStyle='#f1f4f5';rr(600,y-128,128,128,[8,8,34,34]);x.fill();x.strokeStyle='#f1f4f5';x.lineWidth=15;x.beginPath();x.arc(732,y-74,31,-1.5,1.5);x.stroke();x.fillStyle='#8a5a33';x.beginPath();x.ellipse(664,y-126,56,9,0,0,7);x.fill();
    x.lineCap='round';for(let i=0;i<3;i++){x.strokeStyle='rgba(255,255,255,.28)';x.lineWidth=7;x.beginPath();for(let k=0;k<=20;k++){const yy=y-150-k*6,xx=640+i*24+Math.sin(k*.35-t*2.6+i*1.7)*9*(k/12);k?x.lineTo(xx,yy):x.moveTo(xx,yy)}x.stroke()}
    x.restore()}
  say('touch',['And you?','You didn\'t','touch *a* *thing.*'],120,330,124)(t)}],
['monday','monday',t=>{const a=S.monday.s,b=S.monday.e,d=S.monday.d;const g=x.createLinearGradient(0,0,0,H);g.addColorStop(0,'#fff');g.addColorStop(1,'#e9edef');x.fillStyle=g;x.fillRect(0,0,W,H);
  const im=IMG.console,e=out(P(t,a+.7,a+1.5)),iw=1230,ih=iw*im.height/im.width,K=[.25,.5,.75].map(f=>a+d*f);
  al(e,()=>{const ix=L(900,650,e),iy=(H-ih)/2+10;x.save();shadow(.22,80,34);x.fillStyle='#fff';rr(ix,iy,iw,ih,18);x.fill();x.restore();x.save();rr(ix,iy,iw,ih,18);x.clip();x.drawImage(im,ix,iy,iw,ih);x.fillStyle='#fafafa';x.fillRect(ix+iw*.198,iy+ih*.143,iw*.22,ih*.03);x.fillStyle='#59616a';font(18,500);x.fillText('Monday · Baraka Fibre',ix+iw*.2,iy+ih*.163);
    BOX.forEach(([bx,by,bw,bh],i)=>{const s=K[i],f=K[i+1]??b,o=P(t,s-.05,s+.2)*(1-P(t,f-.1,f+.1));if(o>0){x.save();x.globalAlpha*=o;x.fillStyle='rgba(20,23,26,.42)';x.beginPath();x.rect(ix,iy,iw,ih);x.roundRect(ix+bx*iw,iy+by*ih,bw*iw,bh*ih,10);x.fill('evenodd');x.strokeStyle=YEL;x.lineWidth=7;rr(ix+bx*iw,iy+by*ih,bw*iw,bh*ih,10);x.stroke();x.restore()}});x.restore()});
  say('monday',['Monday.','One','screen.'],90,430,124,{col:INK,to:K[0],hold:K[0]})(t);
  const T=(f,to,l)=>say('monday',l,90,470,118,{col:INK,hi:GRN,from:f,to,hold:to})(t);T(K[0],K[1],['What','*came* *in.*']);T(K[1],K[2],['Who\'s','*online.*']);T(K[2],b,['What','*needs*','*you.*']);
  x.font='500 22px Archivo';x.letterSpacing='0px';x.fillStyle='#59616a';x.fillText('Demo data',90,1010)}],
['money','money',t=>{const a=S.money.s,m=a+S.money.d*.5;x.fillStyle=MIST;x.fillRect(0,0,W,H);
  say('money',['Straight to *your* *own* Paybill.'],W/2,260,112,{center:1,col:INK,hi:GRN,to:m,hold:S.money.e})(t);
  cord('M 470 600 C 760 480, 1080 720, 1420 600',io(P(t,a+.5,a+1.7)),16);
  const card=(cx,big,small,p,bg='#fff')=>al(p,()=>{x.save();shadow(.14,50,20);x.fillStyle=bg;rr(cx-215,510+(1-out(p))*40,430,180,24);x.fill();x.restore();x.textAlign='center';x.fillStyle=INK;font(46,720);x.fillText(big,cx,592+(1-out(p))*40);font(26,500);x.fillStyle='#3a4149';x.fillText(small,cx,640+(1-out(p))*40);x.textAlign='left'});
  card(330,'Amina','pays KES 2,500',P(t,a+.2,a+.6));card(1590,'Your Paybill','your account, your money',P(t,a+1.2,a+1.6),YEL);
  const k=P(t,a+.7,a+2.0);if(k>0&&k<1)al((1-k)*8,()=>{const q=io(k),cx=L(640,1270,q),cy=600+Math.sin(q*6.28)*-46;x.fillStyle=GRN;rr(cx-86,cy-34,172,68,34);x.fill();x.fillStyle='#fff';font(30,720);x.textAlign='center';x.fillText('2,500',cx,cy+11);x.textAlign='left'});
  al(P(t,m-.1,m+.3),()=>{x.setLineDash([4,18]);x.lineCap='round';x.strokeStyle='#8b949c';x.lineWidth=7;x.beginPath();x.moveTo(1590,712);x.bezierCurveTo(1590,900,1340,880,1215,880);x.stroke();x.setLineDash([]);mark(880,832,3);font(46,680);x.fillStyle=INK;x.fillText('NetPort',990,896);font(26,500);x.fillStyle='#59616a';x.fillText('only hears that it arrived',1180,935)});
  say('money',['We never','hold it.'],120,850,96,{col:INK,from:m,to:S.money.e})(t)}],
['next','next',t=>{const a=S.next.s,b=S.next.e,p=io(P(t,a,b-.6)),g=.75;
  cam(L(.98,.62,p),L(990,960,p),L(560,390,p),()=>{sky(1,g);x.fillStyle='#ffd21f';x.beginPath();x.arc(960,GY-90,L(200,330,p),0,7);x.fill();x.fillStyle='#c9b765';x.fillRect(-1500,GY,W+3000,1500);
   const B=[[-760,5,5],[-180,6,5],[MX-560,5,5],[1960,5,6],[2540,4,5]];
   B.forEach(([bx,q,r],i)=>{const e=out(P(t,a+1.0+i*.42,a+1.8+i*.42));if(e>0){x.save();x.beginPath();x.rect(bx-60,-900,1200,900+GY);x.clip();x.translate(0,(1-e)*(r*92+200));flats(bx,GY,q,r,{day:.72,seed:i*70+9,wallDay:['#c5cbd0','#d8d2c2','#cfd6d2','#d9cfc6','#c5cbd0'][i],lit:(u,v,n)=>({a:P(t,a+1.7+i*.42+rnd(n)*.7,a+1.9+i*.42+rnd(n)*.7)})});x.restore()}});
   flats(MX,GY,COLS,ROWS,{day:.72,lit:()=>({a:1})});
   cord(`M ${MX+360} ${GY+34} C ${MX+800} ${GY+90}, 2200 ${GY}, 2900 ${GY+50}`,io(P(t,a+.9,a+3.2)),18);cord(`M ${MX+360} ${GY+34} C ${MX-200} ${GY+90}, 300 ${GY}, -900 ${GY+50}`,io(P(t,a+.9,a+3.2)),18)});
  const m=a+S.next.d*.667;say('next',['Think about the','next estate.'],120,150,108,{col:INK,hi:INK,to:m,hold:m})(t);say('next',['Not the next','phone call.'],120,150,108,{col:INK,from:m,to:b})(t)}],
['try','try',t=>{const a=S.try.s,d=S.try.d;x.fillStyle=YEL;x.fillRect(0,0,W,H);
  say('try',['Try it on','*one* *router.*'],120,330,176,{col:INK,hi:INK,to:a+d*.5,hold:S.try.e})(t);
  say('try',['14 days free.'],120,770,120,{col:INK,from:a+d*.5,to:a+d*.75,hold:S.try.e})(t);say('try',['No card.'],120,900,120,{col:INK,from:a+d*.75,to:S.try.e})(t);
  // one small router; its lights come on with the words
  const e=out(P(t,a+.1,a+.8));x.save();x.translate(L(2300,1440,e),600);x.save();shadow(.3,60,34);x.fillStyle=INK;rr(-310,-90,620,190,22);x.fill();x.restore();x.fillStyle='#2b3238';for(let i=0;i<5;i++){rr(-270+i*88,0,70,58,6);x.fill()}
   for(let i=0;i<5;i++){x.fillStyle=P(t,a+1.111+i*.2778,a+1.2+i*.2778)>.5?'#4fd18b':'#3c444b';x.beginPath();x.arc(-235+i*88,-34,9,0,7);x.fill()}
   [-230,230].forEach(k=>{x.strokeStyle=INK;x.lineWidth=20;x.lineCap='round';x.beginPath();x.moveTo(k,-90);x.lineTo(k*1.12,-290);x.stroke()});x.restore();
  cord('M 1275 660 C 1275 900, 1500 1000, 1960 940',io(P(t,a+.7,a+1.7)),16,'#fff')}],
['end','end',t=>{const a=S.end.s,d=S.end.d;x.fillStyle=INK;x.fillRect(0,0,W,H);const n=12;for(let i=0;i<n;i++){const o=P(t,a+.4+i*.12,a+.8+i*.12);al(o*.9,()=>{x.fillStyle=['#ffcf70','#ffdc94','#ffc457'][i%3];x.fillRect(W/2-n*32+i*64+12,930,40,46)})}
  const e=back(P(t,a,a+.5));x.save();x.translate(W/2-40,330);x.scale(e,e);x.save();x.shadowColor='rgba(0,0,0,.4)';x.shadowBlur=40;x.fillStyle='#fff';rr(-262,-84,168,168,34);x.fill();x.restore();mark(-254,-76,4.75);font(130,680);x.fillStyle='#fff';x.fillText('NetPort',-60,46);x.restore();
  say('end',['Biashara iendelee.'],W/2,640,124,{center:1,from:a+d*.2,to:a+d*.45,hold:END+9})(t);say('end',['Wewe *pumzika.*'],W/2,780,124,{center:1,from:a+d*.45,to:a+d*.7,hold:END+9})(t)}]];
// what the voice names on the Overview screen: money in, online now, network + renewals
const BOX=[[.2,.197,.249,.578],[.46,.197,.248,.293],[.46,.509,.508,.266]];let SC;
window.draw=t=>{x.setTransform(1,0,0,1,0,0);x.globalAlpha=1;x.textAlign='left';x.fillStyle='#000';x.fillRect(0,0,W,H);
  const s=SC.find(([a,b])=>t>=S[a].s&&t<S[b].e)??SC[SC.length-1];x.save();s[2](t);x.restore();
  al(.022,()=>{x.fillStyle=noise;x.translate(-Math.floor(rnd(Math.floor(t*30))*200),-Math.floor(rnd(Math.floor(t*30)+7)*200));x.fillRect(0,0,W+256,H+256)});
  al(P(t,END-.5,END-.05),()=>{x.fillStyle=INK;x.fillRect(0,0,W,H)})};
window.grab=t=>{draw(t);return c.toDataURL('image/jpeg',.94)};
// posts each frame to the render server, which answers once ffmpeg has taken it (keeps memory flat)
window.send=async(a,b,fps,k)=>{for(let i=a;i<b;i++){draw(i/fps);const q=await new Promise(r=>c.toBlob(r,'image/jpeg',.95));await fetch('/frame?k='+k,{method:'POST',body:q})}return b-a};
window.ready=(async()=>{const F=window.FILM??{dir:'',scenes,images:{console:'/public/site/console-today.webp'}};const j=await(await fetch(F.dir+'timing.json').then(r=>r.ok?r:fetch(F.dir+'script.json'))).json();let k=0;j.forEach(q=>{S[q.id]={s:k,d:q.dur,e:k+q.dur};k+=q.dur});END=k;
  const nc=document.createElement('canvas');nc.width=nc.height=256;const n=nc.getContext('2d'),d=n.createImageData(256,256);for(let i=0;i<65536;i++){const v=rnd(i)*255;d.data.set([v,v,v,255],i*4)}n.putImageData(d,0,0);noise=x.createPattern(nc,'repeat');
  await Promise.all(Object.entries(F.images).map(async([k,u])=>{const im=new Image();im.src=u;await im.decode();IMG[k]=im}));
  await Promise.all(['700 40px Archivo','500 20px Plex'].map(f=>document.fonts.load(f)));SC=F.scenes();draw(0);
  if(!navigator.webdriver&&!location.hash){const t0=performance.now();(function f(){draw(((performance.now()-t0)/1000)%END);requestAnimationFrame(f)})()}
  return END})();
