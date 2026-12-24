// node render.mjs            → out/picture.mp4 (no sound)
// node render.mjs 1.5 9 40   → out/still-*.jpg at those seconds
// FILM=features node render.mjs → the second film, in features/out
import {spawn} from 'node:child_process';import http from 'node:http';import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import {fileURLToPath} from 'node:url';
const here=path.dirname(fileURLToPath(import.meta.url)),root=path.resolve(here,'../..'),FILM=process.env.FILM??'',FPS=30,N=3,sink=[];
const types={'.html':'text/html','.js':'text/javascript','.json':'application/json','.webp':'image/webp','.woff2':'font/woff2'};
const srv=http.createServer((q,r)=>{if(q.method==='POST'){const s=sink[+new URL(q.url,'http://x').searchParams.get('k')],b=[];q.on('data',d=>b.push(d));q.on('end',()=>{const ok=()=>{r.writeHead(204);r.end()};s?.write(Buffer.concat(b))?ok():s.once('drain',ok)});return}const u=decodeURIComponent(new URL(q.url,'http://x').pathname),f=path.join(root,u);if(!f.startsWith(root)||!types[path.extname(f)]||!fs.existsSync(f)){r.writeHead(404);return r.end()}r.writeHead(200,{'content-type':types[path.extname(f)]});fs.createReadStream(f).pipe(r)}).listen(0,'127.0.0.1');
await new Promise(r=>srv.on('listening',r));const url=`http://127.0.0.1:${srv.address().port}/marketing/film/film.html${FILM?'?'+FILM:''}#render`;
const EDGE=process.env.BROWSER_PATH??'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
async function tab(i){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'film-'));const b=spawn(EDGE,['--headless=new','--remote-debugging-port=0','--no-first-run','--disable-extensions',`--user-data-dir=${dir}`,'about:blank'],{stdio:['ignore','ignore','pipe']});
  const ws=await new Promise((ok,no)=>{let s='';b.stderr.on('data',d=>{s+=d;const m=/ws:\/\/[^\s]+/.exec(s);if(m)ok(m[0])});setTimeout(()=>no(new Error('browser did not start')),20000)});
  const port=new URL(ws).port,pg=(await(await fetch(`http://127.0.0.1:${port}/json`)).json()).find(p=>p.type==='page');const w=new WebSocket(pg.webSocketDebuggerUrl);await new Promise(r=>w.onopen=r);
  let id=0;const wait=new Map();w.onmessage=m=>{const d=JSON.parse(m.data);if(d.id){wait.get(d.id)(d);wait.delete(d.id)}};
  const cmd=(method,params={})=>new Promise(r=>{wait.set(++id,r);w.send(JSON.stringify({id,method,params}))});
  const ev=async e=>{const r=await cmd('Runtime.evaluate',{expression:e,awaitPromise:true,returnByValue:true});if(r.result?.exceptionDetails)throw new Error(r.result.exceptionDetails.exception?.description??'page error');return r.result?.result?.value};
  await cmd('Page.navigate',{url});for(let k=0;k<80&&!(await ev('typeof window.ready'))?.includes('object');k++)await new Promise(r=>setTimeout(r,100));
  return{ev,len:await ev('window.ready'),close:async()=>{await cmd('Browser.close').catch(()=>{});w.close();b.kill();await new Promise(r=>setTimeout(r,500));try{fs.rmSync(dir,{recursive:true,force:true,maxRetries:5})}catch{}}}}
const jpg=s=>Buffer.from(s.slice(s.indexOf(',')+1),'base64'),o=path.join(here,FILM,'out');fs.mkdirSync(o,{recursive:true});
const at=process.argv.slice(2).map(Number);
if(at.length){const p=await tab(0);console.log('length',p.len);for(const t of at)fs.writeFileSync(path.join(o,`still-${t}.jpg`),jpg(await p.ev(`grab(${t})`)));await p.close()}
else{const t0=Date.now();const parts=await Promise.all(Array.from({length:N},async(_,i)=>{const p=await tab(i),total=Math.round(p.len*FPS),a=Math.round(total*i/N),b=Math.round(total*(i+1)/N),f=path.join(o,`part-${i}.mp4`);
  const ff=spawn('ffmpeg',['-v','error','-y','-f','image2pipe','-framerate',String(FPS),'-c:v','mjpeg','-i','-','-vf','scale=out_color_matrix=bt709:out_range=tv,format=yuv420p','-colorspace','bt709','-color_primaries','bt709','-color_trc','bt709','-c:v','libx264','-preset','medium','-crf','21','-pix_fmt','yuv420p','-threads','3',f],{stdio:['pipe','inherit','inherit']});
  const done=new Promise((r,j)=>ff.on('close',c=>c?j(new Error('ffmpeg '+c)):r()));sink[i]=ff.stdin;const sent=await p.ev(`send(${a},${b},${FPS},${i})`);if(sent!==b-a)throw new Error('frames missing');ff.stdin.end();await done;await p.close();return f}));
  fs.writeFileSync(path.join(o,'parts.txt'),parts.map(f=>`file '${path.basename(f)}'`).join('\n'));await new Promise((r,j)=>spawn('ffmpeg',['-v','error','-y','-f','concat','-i',path.join(o,'parts.txt'),'-c','copy',path.join(o,'picture.mp4')],{stdio:'inherit'}).on('close',c=>c?j(new Error('concat')):r()));
  parts.forEach(f=>fs.unlinkSync(f));fs.unlinkSync(path.join(o,'parts.txt'));console.log('picture.mp4 in',((Date.now()-t0)/1000).toFixed(0)+'s')}
srv.close();process.exit(0);
