'use strict';
const {test}=require('node:test'),a=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),C=require('node:crypto');
const M=require('../app/product-readonly-release.cjs'),V=require('../app/product-view.cjs');
const root=path.join(__dirname,'..'),sha=v=>C.createHash('sha256').update(v).digest('hex');
function checkNav(html,active){
 const nav=html.match(/<nav[^>]*aria-label="Main navigation"[^>]*>([\s\S]*?)<\/nav>/)[1];
 const links=[...nav.matchAll(/<a href="([^"]+)"([^>]*)>([^<]+)<\/a>/g)];
 a.deepEqual(links.map(m=>[m[1].replace(/\/$/,''),m[3]]),[['/workspace','Workspace'],['/evidence','Evidence'],['/inspect','Inspect live round'],['/guide','Guide']]);
 a.equal(links.filter(x=>x[2].includes('aria-current="page"')).length,active?1:0);
 if(active)a.equal(links.find(x=>x[2].includes('aria-current="page"'))[1].replace(/\/$/,''),active);
 a.match(html,/<a class="brand" href="\/" aria-label="RoundClose home">/);
}
test('exact four compact links, logo home and active tab in actual no-wallet HTTP product and generated static routes',async()=>{
 const d=await M.start();try{
 for(const [name,active,file] of [['/',null,'index.html'],['/workspace','/workspace','workspace/index.html'],['/evidence','/evidence','evidence/index.html'],['/guide','/guide','guide/index.html'],['/inspect','/inspect','inspect/index.html'],['/proof/recorded-timeout','/evidence','proof/recorded-timeout/index.html']]){
  const r=await fetch(d.origin+name);a.equal(r.status,200);checkNav(await r.text(),active);
  checkNav(fs.readFileSync(path.join(root,'cloudflare-dist',file),'utf8'),active);
 }
 }finally{await d.close();}
});
test('historical exhibit immutable raw bytes, only original header/style and added back link differ; exact Node/Pages derivative and CSP',async()=>{
 const raw=fs.readFileSync(path.join(root,'app','recorded-timeout-exhibit.html'),'utf8');
 a.equal(sha(raw),'7e7b0a768ae8199712f6aa15f31b603e1a918f151d35339ae7bdbf82ce57e7bd');
 const originalBody=raw.slice(raw.indexOf('<main class="wrap">'));
 const v=V.decorateExhibit(raw),after=v.html.slice(v.html.indexOf('<main class="wrap">')).replace('<a href="/evidence" class="exhibit-back">Back to evidence</a>','');
 a.equal(after,originalBody);a.equal(sha(v.html),'455523c73aae0d91df7b8dc01dca8c4ca2be961fc3b50d20a20f83cdb9d0f329');
 const d=await M.start();try{
 const r=await fetch(d.origin+'/proof/recorded-timeout');a.equal(await r.text(),v.html);
 const hash=C.createHash('sha256').update(v.style).digest('base64');
 a.match(r.headers.get('content-security-policy'),new RegExp('sha256-'+hash.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')));
 const dist=fs.readFileSync(path.join(root,'cloudflare-dist','proof/recorded-timeout/index.html'),'utf8');a.equal(dist,v.html);
 a.ok(fs.readFileSync(path.join(root,'cloudflare-dist','_headers'),'utf8').includes('sha256-'+hash));
 }finally{await d.close();}
});
test('exact 13 evidence receipt links unchanged, static and Node presentation retain all public hashes',async()=>{
 const old=["https://horizon-testnet.stellar.org/transactions/d56b8aa642e797609b3111bd0b23e9b02e8ba987b4018c1de60aad087948f718", "https://horizon-testnet.stellar.org/transactions/2271f73482b46039d6f1d48034704b9a035b10db8f9140b4f9133e1abd0427b9", "https://horizon-testnet.stellar.org/transactions/2972d0e402d455013f9720fda4acb7bc8580d4dc344c8cdd7a6f7c48e8340008", "https://horizon-testnet.stellar.org/transactions/8cef926cb7f8e7bda47c48d73eeba41d5e2e99455552df05cd5c047d1375a1fa", "https://horizon-testnet.stellar.org/transactions/38f9e25db1572feae5aec7d1889208f3825b12b55cbb35c95f13ae41ecf373d2", "https://horizon-testnet.stellar.org/transactions/43cca7373f0bfe0462404910e23a7d02fae3c919e8098b16fb8c4e5d2ec1be64", "https://horizon-testnet.stellar.org/transactions/0d04b2f870ac6d2491653b9217fb4f7e0e0daac74b1e9e9a627ea8c213839d60", "https://horizon-testnet.stellar.org/transactions/078ccfbedbaadb17ea4c3d6d660fb48d48d3deff8864901ae0625b67d752e19d", "https://horizon-testnet.stellar.org/transactions/ed84c74765ff0974d2f5321dc7a852473a17aefb57b9200dae096cd1d9a5743e", "https://horizon-testnet.stellar.org/transactions/39537c16a0bc2aeb56dccab89c52a18c186ea908ec3874440c36bd0b449ce430", "https://horizon-testnet.stellar.org/transactions/16ece8bf4d961510192db7cfeb51011afa536cde9eee48c66c461f82acf1e62e", "https://horizon-testnet.stellar.org/transactions/c355c3847e578257cd49ff8fbd3fcefce8014a1cd7af3264dc0cb84797b322ea", "https://horizon-testnet.stellar.org/transactions/e5a205970ac1a267419cf6f33a6df6bd706b75006f6a5d510c1d383a9e61be9e"];
 const now=fs.readFileSync(path.join(root,'cloudflare-dist','evidence/index.html'),'utf8');
 const links=s=>[...s.matchAll(/href="(https:\/\/horizon-testnet\.stellar\.org\/transactions\/[a-f0-9]{64})"/g)].map(x=>x[1]);
 a.equal(links(now).length,13);a.deepEqual(links(now),old);
});

test('exact standalone chosen-A logo favicon on six product routes and static missing-page head; GET only and private paths still unavailable',async()=>{
 const link='<link rel="icon" type="image/svg+xml" href="/favicon.svg">';
 const icon=fs.readFileSync(path.join(root,'app','favicon.svg'),'utf8');
 const inline=fs.readFileSync(path.join(root,'app','product-view.cjs'),'utf8').match(/const logo='(<svg[\s\S]*?<\/svg>)';/)[1];
 a.equal(icon,inline.replace('<svg ','<svg xmlns="http://www.w3.org/2000/svg" ').replace(' width="36" height="36" aria-hidden="true"','')+'\n');
 a.doesNotMatch(icon,/<script|<foreignObject|\bhref=|\bon\w+=|url\(/i);
 const d=await M.start();try{
 for(const [route,file] of [['/','index.html'],['/workspace','workspace/index.html'],['/evidence','evidence/index.html'],['/guide','guide/index.html'],['/inspect','inspect/index.html'],['/proof/recorded-timeout','proof/recorded-timeout/index.html']]){
  const r=await fetch(d.origin+route);a.equal(r.status,200);a.ok((await r.text()).includes(link));
  a.match(r.headers.get('content-security-policy'),/img-src 'self'/);
  a.ok(fs.readFileSync(path.join(root,'cloudflare-dist',file),'utf8').includes(link));
 }
 const r=await fetch(d.origin+'/favicon.svg');a.equal(r.status,200);a.match(r.headers.get('content-type'),/^image\/svg\+xml/);a.equal(r.headers.get('x-content-type-options'),'nosniff');a.equal(await r.text(),icon);
 a.equal((await fetch(d.origin+'/favicon.svg',{method:'POST'})).status,405);
 a.equal((await fetch(d.origin+'/app/favicon.svg')).status,404);a.equal((await fetch(d.origin+'/api/send',{method:'POST'})).status,404);
 }finally{await d.close();}
 a.equal(fs.readFileSync(path.join(root,'cloudflare-dist','favicon.svg'),'utf8'),icon);
 a.ok(fs.readFileSync(path.join(root,'cloudflare-dist','404.html'),'utf8').includes(link));
 a.match(fs.readFileSync(path.join(root,'cloudflare-dist','_headers'),'utf8'),/\/favicon\.svg\n  Content-Type: image\/svg\+xml/);
});
