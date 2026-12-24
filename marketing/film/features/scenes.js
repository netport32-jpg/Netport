// The second film: what NetPort does besides collecting money. Uses the drawing tools in ../film.js.
// Everything shown is something the product does; Baraka Fibre and the people are made up (and the film says so).
window.FILM={dir:'features/',images:{app:'/public/site/phone-home.webp'},scenes(){
const at=(id,f)=>S[id].s+S[id].d*f;            // a moment inside a scene, 0 to 1
const on=(t,a,d=.35)=>out(P(t,a,a+d));
const box=(a,b,w,h,r,col)=>{x.fillStyle=col;rr(a,b,w,h,r);x.fill()};
const lift=(a,b,w,h,r,col,o=.16)=>{x.save();shadow(o,46,18);box(a,b,w,h,r,col);x.restore()};
const txt=(s,a,b,size,col,w=500,align='left',f)=>{font(size,w,f);x.fillStyle=col;x.textAlign=align;x.fillText(s,a,b);x.textAlign='left'};
const tick=(a,b,s,col=GRN)=>{x.strokeStyle=col;x.lineWidth=s*.2;x.lineCap=x.lineJoin='round';x.beginPath();x.moveTo(a-s*.45,b);x.lineTo(a-s*.1,b+s*.35);x.lineTo(a+s*.5,b-s*.4);x.stroke()};
const padlock=(a,b,s,col='#8b949c')=>{x.strokeStyle=col;x.lineWidth=s*.16;x.beginPath();x.arc(a,b-s*.12,s*.28,Math.PI,0);x.stroke();box(a-s*.42,b-s*.1,s*.84,s*.62,s*.12,col)};
const foot=(s,col='#59616a')=>txt(s,120,1022,24,col);
const paper=()=>{const g=x.createLinearGradient(0,0,0,H);g.addColorStop(0,'#fff');g.addColorStop(1,'#e8ecee');x.fillStyle=g;x.fillRect(0,0,W,H)};

/* ---------- a chat on a phone. rows: [time, who, lines, extra] */
const LH=27;
function chat(t,rows,typing=[]){
  x.fillStyle='#ece5dc';x.fillRect(-180,-380,360,760);
  let y=0;const laid=rows.filter(r=>t>=r[0]).map(r=>{const h=(r[2].length*LH+26+(r[3]?.btn?r[3].btn.length*46+4:0));const o={r,y,h,p:back(P(t,r[0],r[0]+.32))};y+=h+10;return o});
  const ty=typing.find(([a,b])=>t>=a&&t<b);if(ty)y+=56;
  // old messages slide up smoothly as new ones arrive
  const room=560,last=laid[laid.length-1];let sc=Math.max(0,y-room);if(last&&!ty){const prev=Math.max(0,y-last.h-10-room);sc=L(prev,sc,on(t,last.r[0],.3))}
  x.save();x.beginPath();x.rect(-180,-268,360,650);x.clip();x.translate(0,-250-sc);
  laid.forEach(({r,y,h,p})=>{const me=r[1]==='me',sys=r[1]==='sys';font(20,500);
    if(sys){al(p,()=>{const w=x.measureText(r[2][0]).width+28;box(-w/2,y+4,w,36,18,'rgba(20,23,26,.72)');txt(r[2][0],0,y+29,18,'#fff',560,'center')});return}
    const w=Math.min(300,Math.max(...r[2].map(l=>x.measureText(l).width))+30),bx=me?166-w:-166;
    al(p*1.6,()=>{x.save();x.translate(me?166:-166,y);x.scale(L(.8,1,p),L(.8,1,p));x.translate(me?-166:166,-y);x.save();x.shadowColor='rgba(0,0,0,.14)';x.shadowBlur=5;x.shadowOffsetY=2;box(bx,y,w,r[2].length*LH+18,14,me?'#d5f5c6':'#fff');x.restore();
      r[2].forEach((l,i)=>txt(l,bx+15,y+29+i*LH,20,INK));
      (r[3]?.btn??[]).forEach((b,i)=>{const yy=y+r[2].length*LH+24+i*46,hit=r[3].hit===i?P(t,r[3].when,r[3].when+.12):0;box(bx,yy,w,40,12,mix('#ffffff','#1746d1',hit));txt(b,bx+w/2,yy+27,20,mix('#1746d1','#ffffff',hit),640,'center')});
      x.restore()})});
  if(ty){const yy=y-56;box(-166,yy,86,42,16,'#fff');for(let i=0;i<3;i++){x.fillStyle=`rgba(90,98,106,${.35+.55*Math.max(0,Math.sin(t*9-i*.9))})`;x.beginPath();x.arc(-144+i*21,yy+21,6,0,7);x.fill()}}
  x.restore();
  box(-180,-380,360,112,0,'#0f5c4c');x.fillStyle=YEL;x.beginPath();x.arc(-136,-300,23,0,7);x.fill();txt('B',-136,-291,25,INK,760,'center');txt('Baraka Fibre',-102,-304,23,'#fff',680);txt('usually replies at once',-102,-279,17,'#cfe6df');
}
const phoneAt=(t,a,X,Y,s,rot,draw)=>{const u=on(t,a,.7);phone(X,L(Y+900,Y,u),s,L(rot+.12,rot,u),draw)};

/* ---------- conversation times */
const A=S.answer.s,D=S.answer.d,HA=S.hand.s;
const CH=[[at('ask',.42),'me',['Hi, net iko down','tangu jioni 😩']],
 [A+D*.27,'them',['Pole, Amina. I\'ve checked','your line. Your package','ended today at 6 pm.']],
 [A+D*.47,'them',['Shall I send the M‑Pesa','prompt for KES 2,500?'],{btn:['Yes, renew','Not now'],hit:0,when:A+D*.62}],
 [A+D*.66,'me',['Yes, renew']],
 [A+D*.76,'them',['Sent. Enter your PIN','and you\'re back online.']],
 [HA+.15,'me',['Can I talk to someone','about a second router?']],
 [HA+S.hand.d*.42,'them',['I\'ve passed this to a','colleague, who will reply','here shortly.']],
 [HA+S.hand.d*.68,'sys',['Faith joined the chat']]];
const TY=[[A+.1,A+D*.27],[A+D*.36,A+D*.47],[A+D*.7,A+D*.76],[HA+S.hand.d*.28,HA+S.hand.d*.42]];

const TEAM=[['Faith','Support',['Customer chats',1],['Tickets',1],['Extend up to 3 days',1],['Refunds',0],['Your books',0]],
 ['Kevin','Technician',['Routers',1],['Field jobs',1],['Equipment',1],['Refunds',0],['Your books',0]],
 ['Njeri','Accounts',['Payments',1],['Refunds',1],['Expenses',1],['Customer chats',0],['Routers',0]]];
const LOG=[['14:06','Faith','extended Amina\'s internet by 2 days'],['14:31','Kevin','closed the installation at Block C'],['15:12','Njeri','refunded KES 500 to Otieno'],['15:13','Kevin','restarted the Kilimani router']];

return [
/* 1. every system collects the money; then it leaves you the rest */
['hook','rest',t=>{const a=S.hook.s,b=S.rest.s;x.fillStyle=INK;x.fillRect(0,0,W,H);
  const sink=io(P(t,b-.1,b+.6));
  al(1-sink,()=>{for(let i=0;i<9;i++){const p=on(t,a+.15+i*.2,.6);if(p>0){const col=i%2,row=i,yy=70+row*112+sink*200;al(p,()=>{lift(1130+col*46+(1-p)*260,yy,600,92,18,i===8?YEL:'#fff',.4);tick(1180+col*46+(1-p)*260,yy+46,26,i===8?INK:GRN);
      txt(['KES 2,500','KES 1,500','KES 3,000','KES 2,000'][i%4]+' received',1224+col*46+(1-p)*260,yy+57,31,INK,680);txt('M‑Pesa',1700+col*46+(1-p)*260,yy+57,24,'#69727a',500,'right')})}}});
  say('hook',['Every system','collects','the *money.*'],120,400,136,{hold:b})(t);
  const N=[['Amina, 4B',['Net iko down??'],1140,90,.17],['Kevin, technician',['Which house is it, boss?'],1290,230,.26],['Mama Njeri, 2A',['I paid. Why am I off?'],1080,370,.34],['Faith, support',['Can you log in and refund him?'],1240,510,.43],['Otieno, 5C',['Hello? Anyone there?'],1110,650,.52],['Block C caretaker',['Three houses have moved to','another provider.'],1230,790,.7]];
  N.forEach(([who,l,px,py,f],i)=>note(px,py,540,who,l,'now',P(t,at('rest',f),at('rest',f)+.3),{s:1.12,bg:i===5?YEL:'#fff',tc:i===5?INK:undefined}));
  say('rest',['Then it leaves','*the* *rest*','to you.'],120,400,136)(t)}],

/* 2. the assistant on WhatsApp, at night */
['ask','hand',t=>{const a=S.ask.s,b=S.hand.e,back1=A+D*.84,AM=[2,4];
  cam(L(1.02,1.1,P(t,a,b)),W/2+80,H/2+20,()=>{sky(0);skyline(0);flats(MX-90,GY,COLS,ROWS,{lit:(q,r,n)=>q===AM[0]&&r===AM[1]?{a:P(t,back1,back1+.4)}:{a:rnd(n+3)>.45?.75:0}})});
  shade(.86);phoneAt(t,a+.1,1430,560,1.27,-.03,()=>chat(t,CH,TY));
  say('ask',['It\'s *9* *pm.*','Her internet','is down.'],120,400,124,{hold:A})(t);
  const T=(f,g,l)=>say('answer',l,120,400,124,{from:A+D*f,to:A+D*g,hold:A+D*g})(t);
  T(0,.27,['NetPort','*answers* on','*your* WhatsApp.']);T(.27,.47,['Checks','her *account.*']);T(.47,.74,['Helps her','*pay.*']);T(.74,1,['English.','Swahili.','*Even* *Sheng.*']);
  say('hand',['She wants','a person?','*Your* *team*','steps in.'],120,340,118)(t);
  al(P(t,A+.3,A+.8),()=>foot('Example chat. The WhatsApp assistant is part of the Pro plan and the free trial.','#aab2b8'))}],

/* 3. the team: each person's own doors */
['staff','log',t=>{const a=S.staff.s,c=S.cant.s,l=S.log.s;paper();const away=io(P(t,l-.2,l+.5));
  say('staff',['Everyone sees *only* *what* *their* *job* *needs.*'],W/2,190,84,{center:1,col:INK,hi:GRN,from:at('staff',.22),to:S.cant.e,hold:l})(t);
  // whose turn it is while the voice talks
  const who=t<c?-1:t<at('cant',.5)?0:t<l?1:-1;
  TEAM.forEach(([n,r,...acc],i)=>{const p=on(t,at('staff',.3)+i*.22,.5),dim=who>=0&&who!==i?1:0;al(p*(1-away),()=>{const X=150+i*550,Y=290+(1-p)*60-(who===i?14:0);lift(X,Y,520,640,28,'#fff');
    x.fillStyle=[YEL,'#cfe0ff','#cdeedd'][i];x.beginPath();x.arc(X+74,Y+78,40,0,7);x.fill();txt(n[0],X+74,Y+93,42,INK,740,'center');txt(n,X+134,Y+72,40,INK,720);txt(r,X+134,Y+110,27,'#59616a');
    acc.forEach(([k,ok],j)=>{const q=on(t,at('staff',.42)+i*.18+j*.1,.3),yy=Y+202+j*88,mark=who===i&&!ok&&(i===0?k==='Refunds':k==='Your books');al(q,()=>{if(mark){const z=on(t,(i===0?at('cant',.25):at('cant',.76)),.25);al(z,()=>{x.strokeStyle='#c0392b';x.lineWidth=5;rr(X+30,yy-46,460,72,16);x.stroke()})}
      ok?tick(X+68,yy-8,28):padlock(X+68,yy-14,34);txt(k,X+112,yy+3,31,ok?INK:'#7b848c',ok?600:500)})});if(dim)al(.6*P(t,c,c+.3),()=>box(X,Y,520,640,28,'#eef1f2'))})});
  if(away>0){say('log',['Who did what.','*And* *when.*'],120,430,118,{col:INK,hi:GRN})(t);
    LOG.forEach(([h,n,s],i)=>{const p=on(t,l+.35+i*.34,.4);al(p,()=>{const Y=230+i*160+(1-p)*50;lift(970,Y,840,128,20,'#fff');txt(h,1008,Y+76,32,'#59616a',500,'left','Plex');x.fillStyle=[YEL,'#cfe0ff','#cdeedd','#cfe0ff'][i];x.beginPath();x.arc(1162,Y+64,30,0,7);x.fill();txt(n[0],1162,Y+75,30,INK,740,'center');txt(n,1212,Y+54,30,INK,720);txt(s,1212,Y+94,27,'#3a4149')})})}
  foot('Example team')}],

/* 4. the customers' own app */
['app','tap',t=>{const a=S.app.s,k=S.tap.s,d=S.tap.d;x.fillStyle=YEL;x.fillRect(0,0,W,H);
  const hit=k+d*.16,pin=k+d*.27,done=k+d*.66,im=IMG.app;
  x.fillStyle='#ffe04a';x.beginPath();x.arc(1420,560,L(300,470,io(P(t,a,S.tap.e))),0,7);x.fill();
  phoneAt(t,a+.05,1420,560,1.27,.03,()=>{x.fillStyle='#fafafa';x.fillRect(-180,-380,360,760);x.drawImage(im,0,0,im.width,832,-174,-334,348,348*832/im.width);
    const press=P(t,hit,hit+.12)*(1-P(t,hit+.2,hit+.35));if(press>0)al(press*.35,()=>box(-141,24,282,43,7,'#000'));
    const r=P(t,hit,hit+.55);if(r>0&&r<1)al(1-r,()=>{x.strokeStyle=INK;x.lineWidth=5;x.beginPath();x.arc(0,45,12+r*75,0,7);x.stroke()});
    const m=on(t,pin,.3)*(1-P(t,done-.25,done));al(m,()=>{x.fillStyle='rgba(10,12,14,.5)';x.fillRect(-180,-380,360,760);box(-150,-130,300,240,18,'#fff');txt('M‑PESA',0,-84,26,GRN,760,'center');txt('Pay KES 2,500 to',0,-42,21,'#3a4149',500,'center');txt('BARAKA FIBRE?',0,-14,21,INK,680,'center');
      for(let i=0;i<4;i++){const f=P(t,pin+.45+i*(done-pin-.95)/4,pin+.5+i*(done-pin-.95)/4);x.strokeStyle='#8b949c';x.lineWidth=2.5;x.beginPath();x.arc(-54+i*36,32,10,0,7);x.stroke();if(f>.5){x.fillStyle=INK;x.beginPath();x.arc(-54+i*36,32,10,0,7);x.fill()}}txt('Enter M‑Pesa PIN',0,84,19,'#59616a',500,'center')});
    const g=on(t,done,.4);al(g,()=>{x.fillStyle='#fafafa';x.fillRect(-180,-380,360,760);x.fillStyle=GRN;x.beginPath();x.arc(0,-90,64*back(P(t,done,done+.45)),0,7);x.fill();if(g>.3)tick(0,-88,58,'#fff');txt('You\'re online',0,40,36,INK,720,'center');txt('Home 20 Mbps, 1 more month',0,78,20,'#59616a',500,'center')})});
  say('app',['An app with','your name','on it.'],120,400,136,{col:INK,hold:k})(t);
  const T=(f,g,l)=>say('tap',l,120,470,136,{col:INK,hi:INK,from:k+d*f,to:k+d*g,hold:k+d*g})(t);T(0,.27,['Tap *Renew.*']);T(.27,.66,['Enter','the PIN.']);T(.66,1,['Back to','the match.']);
  foot('Baraka Fibre is an example',INK)}],

/* 5. hear it before they leave */
['rate','hear',t=>{const a=S.rate.s,m=at('rate',.42),h=S.hear.s;x.fillStyle=INK;x.fillRect(0,0,W,H);
  const p=on(t,a+.15,.5);al(p,()=>{const Y=120+(1-p)*60;lift(1010,Y,780,360,28,'#fff',.45);txt('How was the installation visit today?',1062,Y+76,34,INK,680);x.fillStyle='#cfe0ff';x.beginPath();x.arc(1096,Y+150,34,0,7);x.fill();txt('K',1096,Y+162,34,INK,740,'center');txt('Kevin, technician',1150,Y+161,29,'#3a4149');
    for(let i=0;i<5;i++){const f=back(P(t,at('rate',.16)+i*.13,at('rate',.16)+i*.13+.28)),X=1108+i*128,yy=Y+268;x.save();x.translate(X,yy);x.beginPath();for(let k=0;k<10;k++){const r=k%2?22:50,g=-Math.PI/2+k*Math.PI/5;x[k?'lineTo':'moveTo'](Math.cos(g)*r,Math.sin(g)*r)}x.closePath();x.lineJoin='round';x.fillStyle='#e3e7ea';x.fill();if(f>0){x.scale(f,f);x.fillStyle='#ffb800';x.fill()}x.restore()}});
  note(1010,540,780,'Mama Njeri, 2A · WhatsApp',['The internet is slow every evening','since last week.'],'19:42',P(t,at('rate',.62),at('rate',.62)+.35),{s:1.5});
  note(1010,790,780,'Faith · your team',['Thank you for telling us. Kevin will','check your line tomorrow at 10.'],'19:44',P(t,h+S.hear.d*.3,h+S.hear.d*.3+.35),{s:1.5,bg:YEL,tc:INK});
  say('rate',['They *rate*','every visit.'],120,430,128,{to:m,hold:m})(t);say('rate',['They tell you','on *WhatsApp.*'],120,430,120,{from:m,to:h,hold:h})(t);
  say('hear',['You hear it','while you can','still *fix* *it.*'],120,390,124)(t)}],

/* 6. one line, and the router is in */
['paste','paste',t=>{const a=S.paste.s,d=S.paste.d,g=a+d*.44;paper();
  say('paste',['Connecting','your MikroTik?'],120,250,118,{col:INK,to:g,hold:g})(t);say('paste',['Paste','*one* *line.*'],120,250,118,{col:INK,hi:GRN,from:g,to:a+d*.68,hold:a+d*.68})(t);say('paste',['Watch it','come *online.*'],120,250,118,{col:INK,hi:GRN,from:a+d*.68,to:S.paste.e})(t);
  const p=on(t,a+.2,.6);al(p,()=>{const Y=500+(1-p)*70;lift(120,Y,1000,330,22,INK,.3);['#ff6b5e','#ffc93d','#45c463'].forEach((k,i)=>{x.fillStyle=k;x.beginPath();x.arc(160+i*32,Y+38,9,0,7);x.fill()});
    txt('[admin@Kilimani] >',160,Y+118,30,MUT,500,'left','Plex');const L1='/tool fetch url="https://…/r/kilimani" ',L2='dst-path=np.rsc; /import np.rsc',k=P(t,g+.1,g+.35);al(k,()=>{box(152,Y+134,920,104,8,`rgba(255,213,0,${.28*(1-P(t,g+.4,g+1))})`);txt(L1,160,Y+172,30,'#fff',500,'left','Plex');txt(L2,160,Y+218,30,'#fff',500,'left','Plex')});
    if(k<=0&&Math.floor(t*2.2)%2){x.fillStyle='#fff';x.fillRect(500,Y+92,16,34)}al(P(t,g+.9,g+1.1),()=>txt('NetPort: done.',160,Y+286,30,'#7be0a5',500,'left','Plex'))});
  // the router, and what NetPort sees
  const e=on(t,a+.35,.7);x.save();x.translate(L(2300,1530,e),330);lift(-270,-75,540,165,20,INK,.3);for(let i=0;i<5;i++){box(-235+i*78,12,62,50,6,'#2b3238');x.fillStyle=t>g+1+i*.18?'#4fd18b':'#3c444b';x.beginPath();x.arc(-204+i*78,-25,8,0,7);x.fill()}x.restore();
  ['Setup downloaded','Secure tunnel up','Router is online'].forEach((s,i)=>{const q=on(t,Math.max(g+1.1,a+d*.66)+i*.34,.3);al(q,()=>{lift(1260,500+i*116+(1-q)*30,540,94,18,i===2?GRN:'#fff',.13);tick(1310,547+i*116+(1-q)*30,28,i===2?'#fff':GRN);txt(s,1352,558+i*116+(1-q)*30,32,i===2?'#fff':INK,640)})})}],

/* 7. moving from another system */
['move','undo',t=>{const a=S.move.s,d=S.move.d,u=S.undo.s;x.fillStyle=MIST;x.fillRect(0,0,W,H);
  say('move',['Already on another system?'],W/2,180,100,{center:1,col:INK,to:a+d*.29,hold:a+d*.29})(t);say('move',['Bring your customers *with* *you.*'],W/2,180,100,{center:1,col:INK,hi:GRN,from:a+d*.29,to:u,hold:u})(t);
  say('undo',['Check it first. *Undo* it for a day.'],W/2,180,100,{center:1,col:INK,hi:GRN})(t);
  const R=[['Amina Abdi','Home 20','KES 0','5 Jan'],['Otieno Were','Home 10','KES 500','11 Jan'],['Mama Njeri','Home 10','KES 0','19 Jan'],['Block C Shop','Biz 40','KES 1,200','2 Jan'],['Grace Wambui','Home 20','KES 0','27 Jan']];
  const p=on(t,a+.15,.5);al(p,()=>{lift(110,270,760,620,20,'#fff',.1);box(110,270,760,72,[20,20,0,0],'#dfe4e7');txt('Your old system',146,317,29,'#3a4149',640);lift(1050,270,760,620,20,'#fff',.16);box(1050,270,760,72,[20,20,0,0],INK);mark(1070,284,1.4);txt('NetPort',1130,317,29,'#fff',680)});
  const heads=['Customer','Package','Balance','Paid until'],cx=[30,270,440,600],lit=[-1,at('move',.55),at('move',.68),at('move',.8)];
  [110,1050].forEach((X,s)=>heads.forEach((h,i)=>al(p,()=>txt(h,X+cx[i],388,23,'#59616a',560))));
  R.forEach((r,i)=>{const go=io(P(t,a+d*.3+i*.2,a+d*.3+i*.2+.75)),Y=412+i*92;al(p,()=>{const X=L(110,1050,go),arc=Math.sin(go*Math.PI)*-34;
      if(go>0)al(.3,()=>r.forEach((c,j)=>txt(c,110+cx[j],Y+50,26,'#8b949c')));
      if(go>0&&go<1)lift(X+14,Y+arc+6,732,74,12,YEL,.2);else{x.strokeStyle='#e3e7ea';x.lineWidth=2;x.beginPath();x.moveTo(X+24,Y+84);x.lineTo(X+736,Y+84);x.stroke()}
      r.forEach((c,j)=>{const hl=j&&go===1&&t>=lit[j]&&t<(lit[j+1]??u)?1:0;if(hl)box(X+cx[j]-10,Y+14,j===3?128:j===2?146:128,52,8,YEL);txt(c,X+cx[j],Y+50+arc,26,INK,j?hl?700:500:660)})})});
  if(t>=u){const c=on(t,u+.15,.35),z=on(t,at('undo',.6),.35);al(c,()=>{lift(1050,916,470,88,44,GRN,.2);tick(1102,961,28,'#fff');txt('5 ready, 0 to fix',1140,971,32,'#fff',680)});al(z,()=>{lift(1540,916,270,88,44,'#fff',.2);txt('↶  Undo',1675,971,32,INK,700,'center')})}
  foot('Example customers')}],

/* 8. the whole estate, awake */
['close','close',t=>{const a=S.close.s,b=S.close.e,m=at('close',.46),p=io(P(t,a,b)),g=.75;
  cam(L(.8,.64,p),L(980,960,p),L(470,400,p),()=>{sky(1,g);x.fillStyle='#ffd21f';x.beginPath();x.arc(960,GY-90,L(220,330,p),0,7);x.fill();x.fillStyle='#c9b765';x.fillRect(-1500,GY,W+3000,1500);
   [[-760,5,5],[-180,6,5],[MX-560,5,5],[1960,5,6],[2540,4,5]].forEach(([bx,q,r],i)=>flats(bx,GY,q,r,{day:.72,seed:i*70+9,wallDay:['#c5cbd0','#d8d2c2','#cfd6d2','#d9cfc6','#c5cbd0'][i],lit:(u,v,n)=>({a:P(t,m+rnd(n+i)*1.3,m+.25+rnd(n+i)*1.3)})}));
   flats(MX,GY,COLS,ROWS,{day:.72,lit:(q,r,n)=>({a:P(t,m-.3+rnd(n)*.8,m+rnd(n)*.8)})});
   cord(`M ${MX+360} ${GY+34} C ${MX+800} ${GY+90}, 2200 ${GY}, 2900 ${GY+50}`,io(P(t,m-.4,m+1.4)),18);cord(`M ${MX+360} ${GY+34} C ${MX-200} ${GY+90}, 300 ${GY}, -900 ${GY+50}`,io(P(t,m-.4,m+1.4)),18)});
  say('close',['Any system can','collect a payment.'],120,150,108,{col:INK,to:m,hold:m})(t);say('close',['NetPort helps you','run what comes after.'],120,150,108,{col:INK,from:m,to:b})(t)}],

/* 9. the offer */
['try','try',t=>{const a=S.try.s,d=S.try.d;x.fillStyle=YEL;x.fillRect(0,0,W,H);
  say('try',['Try it on','one router.'],120,330,176,{col:INK,to:a+d*.36,hold:S.try.e})(t);say('try',['14 days free.'],120,770,120,{col:INK,from:a+d*.36,to:a+d*.66,hold:S.try.e})(t);say('try',['No card.'],120,900,120,{col:INK,from:a+d*.66,to:S.try.e})(t);
  const e=on(t,a+.1,.7);x.save();x.translate(L(2300,1440,e),600);lift(-310,-90,620,190,22,INK,.3);for(let i=0;i<5;i++){box(-270+i*88,0,70,58,6,'#2b3238');x.fillStyle=t>a+1.111+i*.2778?'#4fd18b':'#3c444b';x.beginPath();x.arc(-235+i*88,-34,9,0,7);x.fill()}
   [-230,230].forEach(k=>{x.strokeStyle=INK;x.lineWidth=20;x.lineCap='round';x.beginPath();x.moveTo(k,-90);x.lineTo(k*1.12,-290);x.stroke()});x.restore();
  cord('M 1275 660 C 1275 900, 1500 1000, 1960 940',io(P(t,a+.7,a+1.7)),16,'#fff')}],
['end','end',t=>{const a=S.end.s;x.fillStyle=INK;x.fillRect(0,0,W,H);
  const e=back(P(t,a,a+.5));x.save();x.translate(W/2-40,430);x.scale(e,e);box(-262,-84,168,168,34,'#fff');mark(-254,-76,4.75);font(130,680);x.fillStyle='#fff';x.fillText('NetPort',-60,46);x.restore();
  say('end',['*Karibu.*'],W/2,700,140,{center:1,from:a+.75,to:a+1.6,hold:END+9})(t);al(P(t,a+1.5,a+2),()=>txt('netport.vercel.app',W/2,820,40,'#c5ccd1',560,'center'))}]];
}};
