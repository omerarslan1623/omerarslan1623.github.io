// Dil desteği. Türkçe metinler kodda olduğu gibi durur, anahtar olarak kullanılır.
// Diğer dillerin sözlükleri lib/lang/xx.js dosyalarındadır: SDM_LANG('en',{"Türkçe metin":"English text",...}).
// tx('metin') ya da tx`metin ${x}` → seçili dildeki karşılığı ({0}, {1}… yer tutucularıyla).
// nx('metin') → hiçbir şey yapmaz; sadece "bu metin çevrilecek" diye işaretler. Gösterirken tx(değişken) kullanılır.
(function(){
'use strict';
const LANGS=[['tr','Türkçe'],['en','English'],['de','Deutsch'],['es','Español'],['fr','Français'],['pt','Português'],['ru','Русский'],['ar','العربية'],['hi','हिन्दी'],['zh','中文'],['ja','日本語'],['ko','한국어']];
const RTL=new Set(['ar']);
const COMMA=new Set(['tr','de','es','fr','pt','ru']);
const KEY='sanal-deney-dil';
const D={};
const has=c=>LANGS.some(l=>l[0]===c);
let lang='tr',dict=null,fb=null;
function pick(){
  try{const s=localStorage.getItem(KEY);if(s&&has(s))return s}catch(e){}
  const L=(navigator.languages&&navigator.languages.length?navigator.languages:[navigator.language||'tr']);
  for(const l of L){const p=String(l).toLowerCase().split(/[-_]/)[0];if(has(p))return p}
  return 'tr';
}
function look(k){
  if(lang==='tr')return k;
  let r=dict&&dict[k];
  if(r==null&&fb)r=fb[k];
  return r==null?k:r;
}
function fill(r,v){return v.length?r.replace(/\{(\d+)\}/g,(m,i)=>i<v.length?String(v[i]):m):r}
function tx(s,...v){
  if(Array.isArray(s)&&s.raw){
    let k=s[0];for(let i=1;i<s.length;i++)k+='{'+(i-1)+'}'+s[i];
    return fill(look(k),v);
  }
  if(s==null)return s;
  s=String(s);
  return v.length?fill(look(s),v):look(s);
}
window.tx=tx;
window.nx=s=>s;
window.SDM_LANG=(c,d)=>{D[c]=d};
// ondalık ayırıcı
window.dsep=()=>COMMA.has(lang)?',':'.';
window.dnum=s=>String(s).replace('.',COMMA.has(lang)?',':'.');

// ---- sayfadaki sabit (HTML'de yazılı) metinler ----
// Sadece satır içi etiketler içeren öğeler bütün olarak (innerHTML) çevrilir; diğerlerinde metin düğümleri tek tek.
const INLINE=new Set(['B','I','EM','STRONG','SMALL','SUB','SUP','BR','CODE','KBD','U','SPAN','A','MARK','Q','ABBR']);
const SKIP=new Set(['SCRIPT','STYLE','TEXTAREA','CANVAS','NOSCRIPT','TEMPLATE','style']);
const ATTRS=['placeholder','aria-label','title','alt'];
const norm=s=>s.replace(/\s+/g,' ').trim();
const recs=[];   // {node, kind:'html'|'text'|'attr', attr, key, pre, post}
let walked=false;
function inlineOnly(el){
  for(const c of el.children){
    if(!INLINE.has(c.tagName)||c.id||c.hasAttribute('data-noi18n'))return false;
    if(!inlineOnly(c))return false;
  }
  return true;
}
let known=k=>!!k&&(k in (D.en||{})||(!!dict&&k in dict));
function walk(el){
  if(el.hasAttribute('data-noi18n'))return;
  for(const a of ATTRS){const v=el.getAttribute(a);if(v&&known(norm(v)))recs.push({node:el,kind:'attr',attr:a,key:norm(v)})}
  if(SKIP.has(el.tagName))return;
  const hasText=[...el.childNodes].some(n=>n.nodeType===3&&n.nodeValue.trim());
  if(hasText&&el.children.length&&inlineOnly(el)){
    const k=norm(el.innerHTML);
    if(known(k)){recs.push({node:el,kind:'html',key:k});return}
  }
  for(const n of [...el.childNodes]){
    if(n.nodeType===3){const t=n.nodeValue,k=norm(t);
      if(k&&known(k)){const m=t.match(/^\s*/)[0],e=t.match(/\s*$/)[0];recs.push({node:n,kind:'text',key:k,pre:m,post:e})}}
    else if(n.nodeType===1)walk(n);
  }
}
function cur(r){return r.kind==='attr'?r.node.getAttribute(r.attr):r.kind==='html'?norm(r.node.innerHTML):norm(r.node.nodeValue)}
function capture(){
  if(walked)return;walked=true;
  const k0=known;known=k=>!!k&&/[A-Za-zÇĞİÖŞÜçğıöşü]{2}/.test(k.replace(/<[^>]*>/g,''));
  walk(document.body);const t=document.querySelector('title');if(t&&t.firstChild)recs.push({node:t.firstChild,kind:'text',key:norm(t.textContent),pre:'',post:''});
  known=k0;recs.forEach(r=>{r.val=r.key;r.seen=cur(r)});
}
function applyStatic(){
  capture();
  for(const r of recs){
    if(!r.node.isConnected)continue;
    // uygulama bu metni sonradan kendisi değiştirdiyse dokunma
    if(cur(r)!==r.seen)continue;
    const v=look(r.key);if(v===r.val)continue;
    if(r.kind==='attr')r.node.setAttribute(r.attr,v);
    else if(r.kind==='html')r.node.innerHTML=v;
    else r.node.nodeValue=r.pre+v+r.post;
    r.val=v;r.seen=cur(r);
  }
}
function setDoc(){
  const h=document.documentElement;h.lang=lang;h.dir=RTL.has(lang)?'rtl':'ltr';
}
function activate(c){
  lang=c;dict=D[c]||null;fb=c!=='en'&&c!=='tr'?(D.en||null):null;setDoc();
}
function load(c){
  return new Promise((res,rej)=>{
    if(c==='tr'||D[c])return res();
    const s=document.createElement('script');s.src='lib/lang/'+c+'.js';s.onload=()=>res();s.onerror=()=>rej(new Error('dil dosyası yüklenemedi'));document.head.appendChild(s);
  });
}
async function set(c){
  if(!has(c)||c===lang)return false;
  await load('en');if(c!=='en')await load(c);
  activate(c);
  try{localStorage.setItem(KEY,c)}catch(e){}
  applyStatic();
  document.dispatchEvent(new CustomEvent('sdm-lang',{detail:c}));
  return true;
}
window.I18N={LANGS,get lang(){return lang},set,applyStatic,rtl:()=>RTL.has(lang),
  // katalog çıkarma (geliştirme): sayfadaki bütün sabit metinleri anahtar listesi olarak verir
  _dicts:D,_static(){return [...new Set(recs.map(r=>r.key))]}};

// ---- açılış: dili seç ve sözlüğü eşzamanlı yükle ----
const first=pick();
lang=first;setDoc();
if(first!=='tr'){
  document.write('<script src="lib/lang/en.js"><\/script>');
  if(first!=='en')document.write('<script src="lib/lang/'+first+'.js"><\/script>');
  document.write('<script>I18N._boot()<\/script>');
}
window.I18N._boot=()=>{activate(first)};
})();
