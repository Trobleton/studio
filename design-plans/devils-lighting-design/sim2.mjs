import {readFileSync,writeFileSync,readdirSync,statSync} from 'node:fs';import {createRequire} from 'node:module';import {pathToFileURL} from 'node:url';
const R='D:/VRChat Projects/KohadaShowStudio';const here=process.argv[2];
const items={};let cur;
for(const l of readFileSync(here+'/design.txt','utf8').split(/\r?\n/)){if(!l||l[0]==='#')continue;if(l[0]==='['){cur=items[l.slice(1,-1)]=[];continue}
 const [t,...k]=l.split(' ');const at={sec:+t};for(const w of k){const v=w.slice(1);
 cur.push(w==='R'?{type:'release',at}:w[0]==='b'?{type:'bpm',at,bpm:+v}:w[0]==='s'?{type:'speed',at,speed:v+'x'}:w[0]==='c'?{type:'color',at,color:v.replace('_',' ')}:w[0]==='m'?{type:'master',at,percent:+v}:w[0]==='x'?{type:'strobe',at,beats:+v}:w[0]==='B'?{type:'blackout',at,until:{sec:+v}}:w[0]==='W'?{type:'white',at,until:{sec:+v}}:w[0]==='q'?{type:'cue',at,cue:w.slice(2).split('/')[0],fade:w.split('/')[1]}:{type:'hit',at,hit:w.slice(2).split('/')[0],beats:+w.split('/')[1]})}}
writeFileSync(here+'/items.json',JSON.stringify(items));
const {loadElectronModules}=await import(pathToFileURL(R+'/tests/loadTs.mjs').href);
const lib=await loadElectronModules(['transitionMath','kohadaMidi','playbackState','stateSpans','timelineLayout','spanCuts','songAnalysis','beatGrid','audioAnalyzer','showValidator','showReadiness.mjs','midiExporter','agent/grid','agent/sectionItems','agent/readShow','agent/validateSection','agent/exportCheck','agent/compileSection'],'src/lib');
const req=createRequire(R+'/package.json');const {parseKohadaShowAsset}=req(R+'/.agents/skills/kohada-song-show-generator/scripts/load_parser.cjs');
const palette=parseKohadaShowAsset('D:/VRChat Projects/Unity/2027 Home/Assets/KHDakaKohada/KohadaLX/Core/Presets/KohadaLX_PresetShow.asset');palette.sourcePath??='x';
const H=R+'/shows/.history';const f=readdirSync(H).filter(x=>x.endsWith('.json')).map(x=>H+'/'+x).filter(x=>readFileSync(x,'utf8').includes('DeViLs')).sort((a,b)=>statSync(b).mtimeMs-statSync(a).mtimeMs)[0];
let song;(function w(o){if(!o||typeof o!=='object'||song)return;if(o.id==='song_1798705848836_0'){song=o;return}Object.values(o).forEach(w)})(JSON.parse(readFileSync(f,'utf8')));
song=structuredClone(song);song.kind??='song';const secs=song.sections;
if(process.argv[3]!=='asis')secs[secs.length-1].end=song.duration;
const P=palette.pages[0].cues.find(c=>c.cueId==='K02_RearSilhouette');song.events=[...(song.events??[]),{id:'owner',type:'cue',time:267,lane:'cues',label:P.name,duration:1,page:0,slot:P.slot,cueId:P.cueId}];let ok=0,bad=0;
for(let i=secs.length-1;i>=0;i--){const s=secs[i];try{const r=lib['agent/compileSection'].compileSection(song,s,secs[i+1]?.name??null,palette,items[s.id]);song={...song,events:r.events};ok++;console.log(s.id,s.name,'OK',items[s.id].length,'items',r.carry.join(' | '),r.warnings.join(' | '))}catch(e){bad++;console.log(s.id,s.name,'REFUSED',JSON.stringify(e.failure??e.stack).slice(0,900))}}
const view={show:{title:'x',items:[song]},palette};
try{const c=lib['agent/readShow'].checkSong(view,song.id,200);console.log('CHECK',JSON.stringify(c).slice(0,6000))}catch(e){console.log('check failed',e.stack)}
const n={};for(const e of song.events??[])n[e.type]=(n[e.type]??0)+1;console.log('ok',ok,'refused',bad,'events',JSON.stringify(n));
