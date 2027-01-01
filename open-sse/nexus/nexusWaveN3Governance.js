// Wave N3B: NXH-PROD-05/06 CON-06 ENT-07
import{createHash}from"node:crypto";
import{redactFineGrainedSecrets as rB}from"./nexusUpstreamSyncV3858.js";
const R="[REDACTED]",RX=/\b(?:github_pat_[A-Za-z0-9_]{6,255}|gh[pousr]_[A-Za-z0-9]{8,255}|sk-[A-Za-z0-9_-]{4,255})\b/g,BR=/(\bBearer\s+)[A-Za-z0-9._~+/=-]+/gi;
const KY=/^(?:api_?key|.*(?:_api_?key|_?token|_?secret|passw(?:or)?d|private_?key|credential)s?|authorization|x_?api_?key|bearer|cookie|set_?cookie)$/i;
const BK=new Set(["__proto__","constructor","prototype"]),RK={__proto__:null,private:3,trusted:2,public:1},O=Object,M=Math,iF=Number.isFinite,A=Array.isArray;
export const REPRO_CAPSULE_SCHEMA="nexus.repro_capsule.v1",CANARY_DEMOTION_SCHEMA="nexus.canary_demotion.v1",OPENLIFE_SAFETY_SCHEMA="nexus.openlife_safety_card.v1",FLEET_GOVERNANCE_SCHEMA="nexus.fleet_governance.v1",MIN_WAKE_INTERVAL_SECS=60,HHI_ALERT_THRESHOLD=.25;
const f=(v,d=0)=>iF(v)?v:d,ob=v=>v&&typeof v==="object"?v:{},ar=v=>A(v)?v:[],mx=M.max,tc=M.trunc,cl=(v,a,b,d)=>mx(a,M.min(b,tc(f(v,d)))),tI=(v,d=0)=>mx(0,tc(f(v,d)));
const f6=x=>+x.toFixed(6),lw=v=>(""+v).toLowerCase(),h=(p,s)=>createHash("sha256").update(p+s,"utf8").digest("hex");
const cn=v=>v===null||typeof v!=="object"?JSON.stringify(typeof v==="number"&&!iF(v)?""+v:v):A(v)?`[${v.map(x=>x===undefined?"null":cn(x))}]`:`{${O.keys(v).filter(k=>v[k]!==undefined).sort().map(k=>`${JSON.stringify(k)}:${cn(v[k])}`)}}`;
const rT=t=>rB(t).replace(RX,R).replace(BR,"$1"+R);
function rV(v,d=0,s=new WeakSet()){
if(d>12)return"[TRUNCATED]";if(typeof v==="string")return rT(v);
if(v===null||typeof v!=="object")return typeof v==="number"&&!iF(v)?""+v:v;
if(s.has(v))return"[CIRCULAR]";s.add(v);
try{if(A(v))return v.slice(0,256).map(x=>rV(x,d+1,s));const o={};for(const k of O.keys(v).slice(0,128))if(!BK.has(k))o[k]=KY.test(k)?R:rV(v[k],d+1,s);return o;}finally{s.delete(v);}
}
export function buildRedactedReproCapsule(ev={}){
const e=ob(ev),st=e.status!==undefined&&iF(+e.status)?tc(+e.status):null,rn=rT(e.reason??""),lr=rn.toLowerCase();
const tr=st>=500&&st<600?"http_5xx":e.timeout===true||lr.includes("timeout")?"timeout":e.parityMismatch===true||lr.includes("parity")?"parity_mismatch":"manual";
const b={schema:REPRO_CAPSULE_SCHEMA,extension:".nxcapsule",trigger:tr,shouldCapture:tr!=="manual"||e.force===true,seed:iF(e.seed)?tc(e.seed):rT(e.seed??0),status:st,reason:rn,timestampIso:e.timestampIso?rT(e.timestampIso):"",prompt:rV(e.prompt??""),toolCalls:rV(ar(e.toolCalls)),routingTrace:rV(ar(e.routingTrace)),headers:rV(ob(e.headers)),metadata:rV(ob(e.metadata))};
return{...b,digest:h("NEXUS-REPRO-CAPSULE-V1\n",cn(b))};
}
export class CanaryHealthGovernor{
constructor(o={}){this.m=cl(o.maxConsecutiveFailures,1,2,2);this.d=mx(0,f(o.driftThreshold,.05));this.r=cl(o.maxReceipts,1,512,128);this.t=new Map();this.q=[];}
_e(t,l=null,a=t){
const id=(""+(t||"default")).slice(0,128);let e=this.t.get(id);
if(!e){if(this.t.size>=512)this.t.delete(this.t.keys().next().value);this.t.set(id,e={id,a:""+a,l:l===null?null:""+l,c:0,p:0,d:!1,r:null});}
return e;
}
register(t,l=null,a=t){this.t.delete((""+(t||"default")).slice(0,128));const e=this._e(t,l,a);return{id:e.id,active:e.a,lastKnownGood:e.l,consecutiveFailures:0,demoted:!1};}
probe(t,s={}){
const e=this._e(t),rn=[],dt=this.d;e.p++;
for(const k of["value","baseline","drift"])if(s[k]!==undefined&&!iF(s[k]))rn.push("non_finite_"+k);
if((iF(s.drift)&&M.abs(s.drift)>dt)||(iF(s.value)&&iF(s.baseline)&&M.abs(s.value-s.baseline)>dt))rn.push("drift_exceeded");
if(s.status!==undefined){const c=+s.status;if(!iF(c))rn.push("non_finite_status");else if(c>=500&&c<600)rn.push("http_5xx");}
const ok=!rn.length;
if(ok){e.c=0;if(!e.d&&s.knownGoodRef)e.l=""+s.knownGoodRef;}
else if(++e.c>=this.m&&!e.d){
const fr=e.a;e.d=!0;e.a=e.l??fr;
const b={schema:CANARY_DEMOTION_SCHEMA,target:e.id,from:fr,to:e.a,hasLastKnownGood:e.l!==null,consecutiveFailures:e.c,reasons:[...rn].sort(),probeSeq:iF(s.seq)?tc(s.seq):e.p};
this.q.push(e.r={...b,digest:h("NEXUS-CANARY-DEMOTION-V1\n",cn(b))});if(this.q.length>this.r)this.q.shift();
}
return{target:e.id,healthy:ok,active:e.a,lastKnownGood:e.l,demoted:e.d,consecutiveFailures:e.c,reasons:rn,demotionReceipt:e.r};
}
getReceipts(){return[...this.q];}
}
export function evaluateOpenLifeSafetyCard(st={}){
const s=ob(st),ue=s.userEnabled===!0,rw=f(s.wakeIntervalSecs,300),wi=mx(60,tc(rw)),sp=mx(0,f(s.spentUsd)),dc=mx(0,f(s.dailyCapUsd)),se=(typeof s.spentUsd==="number"&&!iF(s.spentUsd))||sp>dc;
const cp=s.captchaRequired===!0||s.challengeDetected===!0,oc=tI(s.outboundCount),mo=tI(s.maxOutboundPerDay,10),bk=oc>=mo,ap=[],qa=[];
for(const x of ar(s.incomingAssets).slice(0,256)){const a=typeof x==="string"?{symbol:x}:ob(x),ok=a.approved===!0&&a.solicited===!0&&!a.unsolicited&&!a.airdrop&&!a.memecoin&&!a.spam;(ok?ap:qa).push({symbol:rT(a.symbol??"UNKNOWN"),chain:rT(a.chain??""),autoClaimed:!1,...(ok?{}:{reason:"unsolicited_or_unapproved_asset"})});}
const status=cp?"PAUSED_NEEDS_HUMAN":s.killSwitch===!0?"KILLED":!ue?"DISABLED_BY_DEFAULT":s.paused===!0?"PAUSED":se?"PAUSED_SPEND_CAP":bk?"RATE_LIMITED":"RUNNING";
return{schema:OPENLIFE_SAFETY_SCHEMA,default_enabled:!1,userEnabled:ue,status,canRun:status==="RUNNING",wakeIntervalSecs:wi,wakeClamped:rw<60,spentUsd:sp,dailyCapUsd:dc,remainingUsd:mx(0,f6(dc-sp)),spendExceeded:se,captchaPause:cp,captchaBypassAllowed:!1,autoClaimAllowed:!1,approvedAssets:ap,quarantinedAssets:qa,outboundCount:oc,maxOutboundPerDay:mo,outboundBlocked:bk,reasons:[cp&&"captcha_requires_human",!ue&&"default_enabled_false",se&&"daily_spend_cap_exceeded",bk&&"outbound_rate_cap_reached",qa.length>0&&"assets_quarantined"].filter(Boolean)};
}
export function evaluateFleetResidencyAndHhi(pol={},cands=[]){
const p=ob(pol),rr=lw(p.residency??"private"),res=RK[rr]?rr:"private",nm=(v,d)=>v===undefined?d:+v;
const uO=nm(p.dailyUsdUsed,0)+nm(p.estimatedUsd,0)<=nm(p.dailyUsdCap,1/0),tO=nm(p.dailyTokensUsed,0)+nm(p.estimatedTokens,0)<=nm(p.dailyTokenCap,1/0);
const al=ar(p.allowedModels).length?new Set(p.allowedModels):null,allowed=[],rejected=[],w={};
for(const c of ar(cands)){if(!c||typeof c!=="object")continue;const id=""+(c.id??"unknown"),pv=""+(c.provider??id),tr=lw(c.trustLevel??c.residency??"public"),rk=RK[tr]||0;const rn=!uO?"daily_usd_cap_exceeded":!tO?"daily_token_cap_exceeded":rk<RK[res]?"residency_mismatch":al&&!al.has(c.model)?"model_not_allowed":null;rn?rejected.push({id,provider:pv,trustLevel:tr,reason:rn}):allowed.push({id,provider:pv,trustLevel:tr,model:c.model??null});}
const en=O.entries(ob(p.providerShares));
if(en.length)for(const[k,v]of en){if(iF(v)&&v>0)w[k]=(w[k]??0)+v;}else for(const c of allowed)w[c.provider]=(w[c.provider]??0)+1;
const tot=O.values(w).reduce((a,b)=>a+b,0),ps={};let hhi=0;if(tot>0)for(const[k,v]of O.entries(w)){const s=v/tot;ps[k]=f6(s);hhi+=s*s;}hhi=f6(hhi);
return{schema:FLEET_GOVERNANCE_SCHEMA,residency:res,budgetOk:uO&&tO,allowed,rejected,hhi,hhiThreshold:.25,hhiAlert:hhi>.25,providerShares:ps};
}
