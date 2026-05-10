(function(){const le="veri-real-overlay-root",Ze="veri-real-badge",je="veri-real-check-button",Ge="veri-real-status-dot",We="veri-real-status-tooltip",Xe="is-checking-active";const J="veriRealAutoCaptureOnPlay";let g=!0,P=!0,Qe=1,Z=0,y=null,w=null,j=!1,D=0;const G=3,v=new Map;let _=null,u=null,b=null,A=null,S=null,Je=1,be=window.scrollY;const h=new Map,oe=new WeakMap;let f=null;const ce=new Map,et=5,tt=2*60*1e3,de=15*1e3;let C=null,U=null,ee=null,we=new Map,_e=new Map;function nt(e){return!Number.isFinite(e)||e<=0?null:Number(e.toFixed(1))}function Ee(e){return Math.max(1,Math.round(e))}function rt(e){return Math.max(0,performance.now()-e.startedAtMs)}function Se(e){return rt(e)<5*1e3}function ot(e){return Se(e)?250:1e3}function Me(e){if(f!==e||e.stopped)return;e.captureTimerId!==null&&window.clearTimeout(e.captureTimerId);const t=ot(e);e.captureTimerId=window.setTimeout(()=>{e.captureTimerId=null,gt(e)},t)}function Te(e){const t=nt(e.duration_seconds);return t===null?null:`youtube:${e.video_id}:${t}`}function ke(e){const t=Te(e);return t?ce.has(t):!1}function it(e){const t=Te(e);!t||ce.has(t)||(ce.set(t,{completedAt:new Date().toISOString(),metadata:e}),console.log("[VERI-Real] Marked video capture complete:",{video_id:e.video_id,duration_seconds:e.duration_seconds,completion_key:t}))}function Fe(e){if(!Number.isFinite(e.duration)||e.duration<=0)return null;const t=e.duration-e.currentTime;return Number.isFinite(t)?Math.max(0,Math.round(t*1e3)):null}function at(e,t=1){const n=Fe(e);return n===null?!1:n<=t*1e3}function Le(){return typeof chrome<"u"&&typeof chrome.storage<"u"&&typeof chrome.storage.sync<"u"&&typeof chrome.storage.onChanged<"u"}function re(){return typeof chrome<"u"&&typeof chrome.runtime<"u"&&typeof chrome.runtime.id=="string"}st().catch(e=>{console.warn("[VERI-Real] bootstrap failed:",e)});async function st(){if(console.log("[VERI-Real] Extension initializing on:",window.location.href),!Le()||!re()){console.warn("[VERI-Real] Chrome extension APIs are unavailable in this context.");return}kt(),ye(),await lt(),console.log("[VERI-Real] Extension enabled state:",g),R(),new MutationObserver(()=>{R(),I()}).observe(document.documentElement,{childList:!0,subtree:!0,attributes:!0,attributeFilter:["src","currentSrc","poster"]}),window.addEventListener("scroll",()=>{const n=window.scrollY;n>be&&f&&!f.stopped&&(ne({key:"scroll-down-stop",title:"Capture stopped",message:"You scrolled while frames were being captured. Analysis will use frames collected so far, which may reduce coverage.",tone:"warn",ttlMs:9e3}),z(f,{final:!0}).finally(()=>{T("scroll-down")})),be=n,R(),I()},!0),window.addEventListener("resize",()=>{y=null,w=null,R(),I()}),window.addEventListener("mousemove",bt,{passive:!0}),window.addEventListener("mouseleave",()=>{y=null,w=null,R(),I()}),setInterval(()=>{g&&(R(),I())},2500),document.addEventListener("play",n=>{n.target instanceof HTMLVideoElement&&(!g||!P||Re(n.target))},!0),document.addEventListener("visibilitychange",()=>{g&&document.hidden&&f&&!f.stopped&&ne({key:"tab-hidden",title:"Tab in background",message:"Browsers may throttle playback and timers in background tabs. Capture may slow down or pause, affecting coverage.",tone:"warn",ttlMs:1e4})});const t=document.querySelector("video");t instanceof HTMLVideoElement&&!t.paused&&!t.ended&&g&&P&&Re(t),chrome.storage.onChanged.addListener((n,r)=>{r==="sync"&&(n.veriRealEnabled&&(g=!!n.veriRealEnabled.newValue),n[J]&&(P=n[J].newValue!==!1),g?R():(T("extension-disabled"),Tt()))}),window.addEventListener("beforeunload",()=>{T("page-unload")})}async function lt(){if(!Le()){g=!0,P=!0;return}const e=await chrome.storage.sync.get(["veriRealEnabled",J]);g=e.veriRealEnabled!==!1,P=e[J]!==!1}function R(){if(!g){Mt(),Q();return}y&&(!y.isConnected||!me(y)||!te(y))&&(y=null,w=null),he(),V(),xt();for(const[e,t]of v.entries())!e.isConnected||!t.isConnected||!B(e)||(te(e)?St(e):t.style.display="none")}function O(e){return e.isConnected&&me(e)&&te(e)}function me(e){const t=e.getBoundingClientRect();return t.width>=48&&t.height>=48}function te(e){const t=e.getBoundingClientRect();return t.width>0&&t.height>0&&t.bottom>0&&t.right>0&&t.top<window.innerHeight&&t.left<window.innerWidth}function Ve(e){const t=e.currentSrc||e.src;if(e instanceof HTMLVideoElement&&!t){const n=e.querySelector("source");return(n==null?void 0:n.src)||e.poster||null}return t||null}function M(e){var o;const t=pe(Ve(e)??""),n=((o=B(e))==null?void 0:o.url)??"",r=pe(window.location.href);return`${e.tagName.toLowerCase()}|${t}|${n}|${r}`}function Ne(){for(const[e,t]of h.entries())if(t.status==="checking")return e;return null}function ct(e){if(y&&O(y)&&M(y)===e)return y;if(b&&O(b)&&M(b)===e)return b;const t=qe();for(const n of t)if(O(n)&&M(n)===e)return n;return null}function V(e){const t=y&&O(y)?M(y):null;let n=e??S;if((!n||!h.has(n))&&(n=t&&h.has(t)?t:null),!n){b=null,A=null,S=null,Q();return}const r=h.get(n);if(!r){b=null,A=null,S=null,Q();return}S=n,A=r.result,r.status;const o=ct(n);b=o,o&&O(o)?Ft(o):Q()}function W(e,t){const n={...t,updatedAt:Date.now()};return h.set(e,n),he(),n}function he(){const e=Date.now();for(const[t,n]of h.entries())e-n.updatedAt>6e5&&(h.delete(t),S===t&&(b=null,A=null,S=null));for(;h.size>50;){let t=null,n=Number.POSITIVE_INFINITY;for(const[r,o]of h.entries())o.updatedAt<n&&(n=o.updatedAt,t=r);if(!t)break;h.delete(t)}}async function dt(e,t,n,r,o,i,a){const c={type:"VERIFY_MEDIA",payload:{mediaId:String(Qe++),mediaUrl:t,effectiveUrl:e instanceof HTMLVideoElement&&yt(window.location.href)?window.location.href:void 0,contentUrl:o==null?void 0:o.url,platform:o==null?void 0:o.platform,frameDataUrl:n??void 0,signature:r,mediaType:e instanceof HTMLImageElement?"img":"video",pageUrl:window.location.href}},l=await pt(c),d=h.get(i);if(!d||d.requestId!==a||d.status!=="checking")return;const p=q(l);W(i,{status:p.label.toLowerCase().includes("checking")?"checking":"done",result:p,startedAt:d.startedAt,requestId:a,lastMediaRef:e}),V(i)}async function ut(e,t=!1){var N;if(j&&D>=G){console.warn("[VERI-Real] Extension context invalid, recovery attempts exhausted");return}if(Z>=3){console.warn("[VERI-Real] Max concurrent verifications reached");return}const n=Ve(e)??"";let r=await xe(e);const o=B(e),i=M(e);if(e instanceof HTMLVideoElement&&(o==null?void 0:o.platform)==="youtube"){let m=ue(e);if(m&&t){const L=Date.now(),F=we.get(m.video_id)??0;if(Number.isFinite(e.currentTime)&&e.currentTime>=et&&L-F>=tt){we.set(m.video_id,L);const K=await It(e,m);if(K==="cancel")return;if(K==="restart")try{e.currentTime=0,await Ct(e,"seeked",2500),await Ue(50),r=await xe(e),m=ue(e)}catch{}}}m&&(Oe(m),Be(e,m))}else f&&f.media!==e&&T("media-switched");if(!n&&!r&&!(o!=null&&o.url)){console.warn("[VERI-Real] No source found to verify for this element.");return}const a=await ft(e,n,r);console.log("[VERI-Real] Starting verification for:",{mediaUrl:n,hasFrame:!!r,signature:a});const s=Date.now(),c=oe.get(e)??{lastSignature:"",lastCheckedAt:0,inFlight:!1};if(c.inFlight){console.log("[VERI-Real] Verification already in flight");return}const l=c.lastSignature===a,d=s-c.lastCheckedAt<3e3;if(!t&&l&&d)return;const p=(N=Array.from(h.entries()).find(([,m])=>m.status==="checking"))==null?void 0:N[0];if(p&&p!==i)return;const x=Je++,E=q({trustLevel:"yellow",label:"Checking",reason:"Submitting media signature to AI and blockchain layers...",source:"extension"});W(i,{status:"checking",result:E,startedAt:s,requestId:x,lastMediaRef:e}),V(i),$(),I(),c.inFlight=!0,oe.set(e,c),Z++;try{await dt(e,n,r,a,o,i,x),c.lastSignature=a,c.lastCheckedAt=Date.now(),j&&(D=0,j=!1,console.log("[VERI-Real] Extension context recovered successfully"))}catch(m){const L=m instanceof Error?m.message:String(m);if(De(L)){D++,console.warn(`[VERI-Real] Extension context invalid (attempt ${D}/${G})`);const Y=h.get(i);if(Y&&Y.requestId===x){const K=D>=G?{trustLevel:"yellow",label:"Extension Reloaded",reason:"Reload this page to re-attach live verification.",source:"extension-reload"}:{trustLevel:"yellow",label:"Reconnecting",reason:"Re-establishing extension connection...",source:"extension-recovery"};W(i,{status:"error",result:K,startedAt:Y.startedAt,requestId:x,lastMediaRef:e}),V(i)}D>=G&&(j=!0);return}const F=h.get(i);F&&F.requestId===x&&(W(i,{status:"error",result:{trustLevel:"gray",label:"Error",reason:"Verification temporarily unavailable. Please try again.",source:"extension-fallback"},startedAt:F.startedAt,requestId:x,lastMediaRef:e}),V(i)),c.lastCheckedAt=Date.now()}finally{Z=Math.max(0,Z-1),c.inFlight=!1,oe.set(e,c),$(),I()}}async function ft(e,t,n){const r=t?pe(t):"no-url",o=`${Math.round(e.clientWidth)}x${Math.round(e.clientHeight)}`,i=e instanceof HTMLVideoElement?`|t${Math.floor(e.currentTime/15)}`:"",a=n?`|f${n.slice(0,96)}`:"",s=`${e.tagName.toLowerCase()}|${r}|${o}${i}${a}`,c=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(s)),l=new Uint8Array(c);return`0x${Array.from(l).map(p=>p.toString(16).padStart(2,"0")).join("")}`}async function xe(e){try{return e instanceof HTMLImageElement?e.complete?Ae(e,e.naturalWidth,e.naturalHeight):null:Ae(e,e.videoWidth,e.videoHeight)}catch(t){return console.warn("[VERI-Real] SecurityError: Cannot read pixels (CORS).",t),null}}function Ae(e,t,n){const r=document.createElement("canvas"),i=Math.min(1,512/Math.max(t,n));r.width=Math.max(1,Math.round(t*i)),r.height=Math.max(1,Math.round(n*i));const a=r.getContext("2d",{willReadFrequently:!0});if(!a)return null;a.imageSmoothingEnabled=!0,a.imageSmoothingQuality="high",a.drawImage(e,0,0,r.width,r.height);const s=r.toDataURL("image/jpeg",.8);return s.length>2e6?null:s}async function pt(e){if(!re())throw new Error("Extension context invalidated.");console.log("[VERI-Real] Sending verify message:",e);const t=new Promise((n,r)=>setTimeout(()=>r(new Error("Timeout: Background script did not respond")),13e4));try{const n=await Promise.race([chrome.runtime.sendMessage(e),t]);return console.log("[VERI-Real] Got response from service worker:",n),n}catch(n){const r=n instanceof Error?n.message:String(n);throw De(r)?(console.error("[VERI-Real] Extension context invalidated:",n),new Error("Extension context invalidated.")):(console.error("[VERI-Real] Message Error:",n),n)}}function De(e){const t=e.toLowerCase();return t.includes("extension context invalidated")||t.includes("could not establish connection")||t.includes("receiving end does not exist")||t.includes("message channel closed")}function Ue(e){return new Promise(t=>setTimeout(t,e))}function Pe(e){try{const t=new URL(e,window.location.origin),n=t.searchParams.get("v");if(n)return n;const r=t.pathname.match(/\/shorts\/([A-Za-z0-9_-]+)/);if(r)return r[1]}catch{}return null}function X(e){var r;const t=document.querySelector(e),n=(r=t==null?void 0:t.content)==null?void 0:r.trim();return n||null}function H(e){var r;const t=document.querySelector(e),n=(r=t==null?void 0:t.textContent)==null?void 0:r.trim();return n||null}function mt(){const e=X('meta[itemprop="datePublished"]')??X('meta[property="video:release_date"]')??X('meta[name="date"]');if(e)return e;const t=document.querySelector("ytd-watch-info-text tp-yt-paper-tooltip, #info-strings yt-formatted-string"),r=((t==null?void 0:t.textContent)??"").match(/(\d{4}-\d{2}-\d{2})/);return(r==null?void 0:r[1])??null}function ue(e){const t=He(e)??window.location.href,n=Pe(t);if(!n)return null;const r=Number.isFinite(e.duration)?Number(e.duration.toFixed(1)):Number(e.currentTime.toFixed(1)),o=H("#owner #channel-name a")??H("ytd-channel-name a")??H("a.yt-simple-endpoint.yt-formatted-string"),i=H("h1.ytd-watch-metadata yt-formatted-string")??H("h1.title yt-formatted-string")??X('meta[name="title"]');return{url:t,video_id:n,duration_seconds:r,publish_date:mt(),channel_name:o,content_title:i,captured_at:new Date().toISOString()}}async function fe(e){if(re())try{await chrome.runtime.sendMessage(e)}catch(t){console.warn("[VERI-Real] Failed to send runtime message:",t)}}async function Oe(e){const t={type:"VIDEO_METADATA",payload:e};console.log("[VERI-Real] YouTube metadata:",e),await fe(t)}async function Re(e){if(!g||!P||!e.isConnected||e.ended||e.readyState<1)return;const t=B(e);if((t==null?void 0:t.platform)!=="youtube")return;const n=ue(e);if(n){if(ke(n)){console.log("[VERI-Real] Skipping already completed video:",{video_id:n.video_id,duration_seconds:n.duration_seconds});return}await Oe(n),await Be(e,n)}}async function Ce(e){try{const t=e.videoWidth,n=e.videoHeight;if(!t||!n)return null;const r=document.createElement("canvas");r.width=224,r.height=224;const o=r.getContext("2d",{willReadFrequently:!0});return o?(o.imageSmoothingEnabled=!0,o.imageSmoothingQuality="high",o.drawImage(e,0,0,224,224),await new Promise(i=>{r.toBlob(a=>i(a),"image/jpeg",.82)})):null}catch(t){return console.warn("[VERI-Real] Failed to capture frame blob:",t),null}}function ht(e){e.captureTimerId!==null&&(window.clearTimeout(e.captureTimerId),e.captureTimerId=null),e.flushTimerId!==null&&(window.clearInterval(e.flushTimerId),e.flushTimerId=null)}async function z(e,t){var o,i,a,s;if(f!==e||e.stopped||e.pendingFrames.length===0||(t==null?void 0:t.final)!==!0&&Se(e))return;for(;e.pendingFrames.length>=20;){const l=e.pendingFrames.splice(0,20),d={type:"VIDEO_FRAMES_BATCH",payload:{url:e.metadata.url,video_id:e.metadata.video_id,video_total_seconds:Ee(e.metadata.duration_seconds),batch_index:e.batchIndex,batch_start_frame:l[0].sequence_id,batch_end_frame:l[l.length-1].sequence_id,is_final_batch:(t==null?void 0:t.final)===!0&&e.pendingFrames.length===0,frame_count:l.length,page_url:window.location.href,sent_at:new Date().toISOString(),frames:l}};console.log("[VERI-Real] Sending frame batch:",{video_id:e.metadata.video_id,batch_index:e.batchIndex,frame_count:l.length,sequence_range:[(o=l[0])==null?void 0:o.sequence_id,(i=l[l.length-1])==null?void 0:i.sequence_id],frame_sizes:l.map(p=>p.size_bytes),is_final_batch:d.payload.is_final_batch}),e.batchIndex+=1,await fe(d)}if(!(t!=null&&t.final)||e.pendingFrames.length===0)return;const n=e.pendingFrames.splice(0,e.pendingFrames.length),r={type:"VIDEO_FRAMES_BATCH",payload:{url:e.metadata.url,video_id:e.metadata.video_id,video_total_seconds:Ee(e.metadata.duration_seconds),batch_index:e.batchIndex,batch_start_frame:n[0].sequence_id,batch_end_frame:n[n.length-1].sequence_id,is_final_batch:!0,frame_count:n.length,page_url:window.location.href,sent_at:new Date().toISOString(),frames:n}};console.log("[VERI-Real] Sending frame batch:",{video_id:e.metadata.video_id,batch_index:e.batchIndex,frame_count:n.length,sequence_range:[(a=n[0])==null?void 0:a.sequence_id,(s=n[n.length-1])==null?void 0:s.sequence_id],frame_sizes:n.map(c=>c.size_bytes),is_final_batch:!0}),e.batchIndex+=1,await fe(r)}function T(e){const t=f;t&&(t.stopped=!0,ht(t),console.log("[VERI-Real] Stopped frame capture session:",{reason:e,video_id:t.metadata.video_id,captured_total:t.capturedFrames.length}),f=null)}async function ie(e,t){await z(e,{final:!0}),it(e.metadata),T(t)}async function gt(e){if(!(f!==e||e.stopped||e.inFlight)){e.inFlight=!0;try{const t=e.media;if(!t.isConnected){T("media-disconnected");return}const n=Pe(window.location.href);if(n&&n!==e.metadata.video_id){const a=Date.now(),s=e.lastVideoChangedNoticeAtMs??0;a-s>de&&(e.lastVideoChangedNoticeAtMs=a,ne({key:`video-changed:${e.metadata.video_id}`,title:"Video changed",message:"You navigated to a different video. Finalizing the current capture; start a new check on the new video for best results.",tone:"info",ttlMs:9e3})),await ie(e,"video-changed");return}if(t.ended){await ie(e,"video-ended");return}if(t.paused){const a=Date.now(),s=e.lastPauseNoticeAtMs??0;a-s>de&&(e.lastPauseNoticeAtMs=a,ne({key:`video-paused:${e.metadata.video_id}`,title:"Playback paused",message:"Sending captured frames now. Analysis continues when playback resumes; fewer frames may reduce coverage.",tone:"warn",ttlMs:9e3})),await z(e,{final:!0});return}if(t.readyState<2)return;if(at(t)){const a=Fe(t);if(a!==null&&a>0&&await Ue(a),f!==e||e.stopped)return;if(!t.isConnected){T("media-disconnected");return}const s=await Ce(t);if(s){const c=Array.from(new Uint8Array(await s.arrayBuffer())),l={sequence_id:++e.sequence,timestamp_seconds:Number(t.currentTime.toFixed(3)),captured_at:new Date().toISOString(),mime_type:s.type||"image/jpeg",size_bytes:s.size,image_bytes:c};e.capturedFrames.push(l),e.pendingFrames.push(l),console.log("[VERI-Real] Captured final frame near video end:",{video_id:e.metadata.video_id,sequence_id:l.sequence_id,timestamp:l.timestamp_seconds,size_bytes:l.size_bytes}),await z(e)}await ie(e,"video-ended");return}const r=await Ce(t);if(!r)return;const o=Array.from(new Uint8Array(await r.arrayBuffer())),i={sequence_id:++e.sequence,timestamp_seconds:Number(t.currentTime.toFixed(3)),captured_at:new Date().toISOString(),mime_type:r.type||"image/jpeg",size_bytes:r.size,image_bytes:o};e.capturedFrames.push(i),e.pendingFrames.push(i),await z(e),console.log("[VERI-Real] Captured frame:",{video_id:e.metadata.video_id,sequence_id:i.sequence_id,timestamp:i.timestamp_seconds,size_bytes:i.size_bytes})}finally{e.inFlight=!1,!e.stopped&&f===e&&Me(e)}}}async function Be(e,t){if(ke(t)){console.log("[VERI-Real] Not starting capture for completed video:",{video_id:t.video_id,duration_seconds:t.duration_seconds});return}const n=`${t.video_id}|${window.location.href}`;if((f==null?void 0:f.sessionKey)===n&&!f.stopped)return;T("start-new-session");const r={sessionKey:n,media:e,metadata:t,startedAtMs:performance.now(),sequence:0,batchIndex:0,capturedFrames:[],pendingFrames:[],captureTimerId:null,flushTimerId:null,inFlight:!1,stopped:!1};f=r,Me(r),console.log("[VERI-Real] Started frame capture session:",{video_id:t.video_id,url:t.url,first_phase_fps:4,first_phase_duration_seconds:5,second_phase_fps:1,batch_size:20})}function pe(e){try{const t=new URL(e,window.location.href);return t.hash="",t.toString()}catch{return e}}function yt(e){try{const n=new URL(e).hostname.toLowerCase();return n==="x.com"||n==="www.x.com"||n==="twitter.com"||n==="www.twitter.com"||n==="youtube.com"||n==="www.youtube.com"||n==="m.youtube.com"||n==="youtu.be"}catch{return!1}}function B(e){const t=window.location.hostname.toLowerCase();if(t.includes("youtube.com")||t==="youtu.be"){const n=He(e);return n?{url:n,platform:"youtube"}:null}if(t.includes("x.com")||t.includes("twitter.com")){const n=vt(e);return n?{url:n,platform:"twitter"}:null}return null}function He(e){var a,s,c,l,d,p,x;const t=[],n=(a=w==null?void 0:w.closest)==null?void 0:a.call(w,'a[href*="/watch?v="], a[href*="/shorts/"]'),r=e.closest('a[href*="/watch?v="], a[href*="/shorts/"]');((s=n==null?void 0:n.getAttribute("href"))!=null&&s.includes("/watch?v=")||(c=n==null?void 0:n.getAttribute("href"))!=null&&c.includes("/shorts/"))&&t.push(n==null?void 0:n.getAttribute("href")),((l=r==null?void 0:r.getAttribute("href"))!=null&&l.includes("/watch?v=")||(d=r==null?void 0:r.getAttribute("href"))!=null&&d.includes("/shorts/"))&&t.push(r==null?void 0:r.getAttribute("href"));let o=e.parentElement,i=0;for(;o&&i<5;){const E=o.querySelector('a[href*="/watch?v="], a[href*="/shorts/"]');if((p=E==null?void 0:E.getAttribute("href"))!=null&&p.includes("/watch?v=")||(x=E==null?void 0:E.getAttribute("href"))!=null&&x.includes("/shorts/")){t.push(E.getAttribute("href"));break}o=o.parentElement,i++}t.push(window.location.href);for(const E of t)if(E)try{const N=new URL(E,window.location.origin),m=N.searchParams.get("v");if(m)return`https://www.youtube.com/watch?v=${m}`;const L=N.pathname.match(/\/shorts\/([A-Za-z0-9_-]+)/);if(L)return`https://www.youtube.com/shorts/${L[1]}`;const F=N.pathname.match(/\/watch\?v=([A-Za-z0-9_-]+)/);if(F)return`https://www.youtube.com/watch?v=${F[1]}`}catch{}return null}function vt(e){var i;const t=(i=w==null?void 0:w.closest)==null?void 0:i.call(w,"article"),n=e.closest("article"),r=t??n;if(!r)return null;const o=r.querySelectorAll('a[href*="/status/"]');for(const a of o){const s=a.getAttribute("href")??"";if(s)try{const l=new URL(s,window.location.origin).pathname.match(/^\/([A-Za-z0-9_]+)\/status\/(\d+)/);if(!l)continue;return`${window.location.origin}/${l[1]}/status/${l[2]}`}catch{}}return null}function bt(e){w=e.target instanceof Element?e.target:null}function ze(e){if(window.location.pathname.startsWith("/shorts/")){const n=e.closest("ytd-reel-video-renderer, ytd-reel-item-renderer, ytd-shorts, ytd-watch-flexy");if(n)return n}return e.closest("article, ytd-rich-item-renderer, ytd-video-renderer, ytd-grid-video-renderer, ytd-compact-video-renderer, ytd-rich-grid-media, ytd-reel-item-renderer, a#thumbnail")??e.parentElement??e}function wt(e){return!!e.closest("ytd-moving-thumbnail-renderer, ytd-video-preview, ytd-rich-grid-media #hover-overlays, #mouseover-overlay, #hover-overlays")}function _t(e){return!(e.paused||e.ended||e.readyState<2||wt(e)||window.location.hostname.includes("youtube.com")&&!e.closest("#movie_player, ytd-player, ytd-watch-flexy, ytd-reel-video-renderer, ytd-reel-item-renderer, ytd-shorts"))}function ae(e,t,n){t.classList.remove("is-home-thumbnail-left","is-shorts-action-stack"),t.style.left="",t.style.right="8px",t.style.bottom="",window.location.hostname.includes("youtube.com")?(t.style.top="8px",t.style.transform=""):(t.style.top="50%",t.style.transform="translateY(-50%)")}function Et(e){for(const[t,n]of v.entries())if(n.isConnected&&n.parentElement===e)return{media:t,button:n};return null}function $e(e){const t=ze(e),n=v.get(e);if(n)return n.parentElement!==t&&(window.getComputedStyle(t).position==="static"&&(t.style.position="relative"),t.appendChild(n)),ae(e,n),n;const r=Et(t);if(r)return r.media!==e&&(v.delete(r.media),v.set(e,r.button)),ae(e,r.button),r.button;const o=re()?chrome.runtime.getURL("icons/icon6.png"):"data:image/gif;base64,R0lGODlhAQABAAAAACw=";window.getComputedStyle(t).position==="static"&&(t.style.position="relative");const i=document.createElement("button");return i.className=je,i.type="button",i.innerHTML=`<img src="${o}" alt="VERI-Real check" />`,i.title="Check Deepfake",i.style.display="none",i.addEventListener("click",()=>{const a=Ne();!g||!e.isConnected||a!==null||(y=e,V(M(e)),$(),I(),ut(e,!0).finally(()=>{$(),R(),I()}))}),i.addEventListener("mouseenter",()=>{const a=M(e),s=h.get(a);if(!s||!u)return;const c=s.result,l=q(c),d=l.isDeepfake===!0?"True":l.isDeepfake===!1?"False":"Unknown",p=Ke(l.confidence);u.innerHTML=[`<div class="veri-real-tooltip-title">Deepfake: ${k(d)}</div>`,`<div class="veri-real-tooltip-sub">${k(p)}</div>`].join(""),u.dataset.trustLevel=l.trustLevel,u.style.display="block",ve(e,u)}),i.addEventListener("mouseleave",()=>{u&&(u.style.display="none")}),t.appendChild(i),ae(e,i),v.set(e,i),i}function $(){const e=Ne();for(const[t,n]of v.entries()){if(!t.isConnected||!n.isConnected){v.delete(t);continue}const r=M(t),o=!!(e&&r!==e);n.disabled=o,n.classList.toggle("is-disabled",o),n.classList.toggle(Xe,!!(e&&r===e))}}function qe(){const e=document.querySelectorAll("video"),t=new Map;for(const n of e){if(!(n instanceof HTMLVideoElement)||!me(n)||!_t(n)||!B(n))continue;const r=ze(n);t.has(r)||t.set(r,n)}return Array.from(t.values())}function xt(){const e=qe(),t=new Set(e);for(const n of e)$e(n);for(const[n,r]of v.entries())(!n.isConnected||!r.isConnected||!B(n)||!t.has(n))&&(r.remove(),v.delete(n));$()}function ge(){let e=document.getElementById(le);return e||(e=document.createElement("div"),e.id=le,e.style.position="fixed",e.style.left="0",e.style.top="0",e.style.width="100%",e.style.height="100%",e.style.pointerEvents="none",e.style.zIndex="2147483646",document.documentElement.appendChild(e)),e}function At(){const e=ge();if(!C){const t=document.createElement("div");t.className="veri-real-modal-backdrop",t.style.display="none",t.addEventListener("click",n=>{n.stopPropagation(),n.preventDefault()}),e.appendChild(t),C=t}if(!U&&C){const t=document.createElement("div");t.className="veri-real-modal-card",C.appendChild(t),U=t}}function Rt(){const e=ge();if(ee)return;const t=document.createElement("div");t.className="veri-real-notice-container",e.appendChild(t),ee=t}function ne(e){if(!g||(Rt(),!ee))return;const t=Date.now(),n=_e.get(e.key)??0;if(t-n<de)return;_e.set(e.key,t);const r=document.createElement("div");r.className="veri-real-notice",r.dataset.tone=e.tone,r.innerHTML=`
    <div class="veri-real-notice-title">${k(e.title)}</div>
    <div class="veri-real-notice-body">${k(e.message)}</div>
  `,ee.appendChild(r);const o=Math.max(1500,Math.min(e.ttlMs??7e3,2e4));window.setTimeout(()=>{r.classList.add("is-leaving"),window.setTimeout(()=>r.remove(),220)},o)}function Ie(e){if(!Number.isFinite(e)||e<0)return"0:00";const t=Math.floor(e),n=Math.floor(t/60),r=t%60;return`${n}:${String(r).padStart(2,"0")}`}async function Ct(e,t,n){await new Promise(r=>{let o=!1;const i=()=>{o||(o=!0,s(),r())},a=()=>{o||(o=!0,s(),r())},s=()=>{e.removeEventListener(t,i),window.clearTimeout(c)},c=window.setTimeout(a,n);e.addEventListener(t,i,{once:!0})})}async function It(e,t){if(At(),!C||!U)return"continue";const n=Ie(e.currentTime),r=Number.isFinite(e.duration)&&e.duration>0?Ie(e.duration):null;C.style.display="flex",C.setAttribute("aria-hidden","false"),U.innerHTML=`
    <div class="veri-real-modal-title">Start analysis from where you are?</div>
    <div class="veri-real-modal-body">
      You clicked at <strong>${k(n)}</strong>${r?` of <strong>${k(r)}</strong>`:""}.
      Frame analysis will start from this point forward. Starting from the beginning can improve coverage.
    </div>
    <div class="veri-real-modal-actions">
      <button type="button" class="veri-real-modal-btn" data-action="restart">Start from beginning</button>
      <button type="button" class="veri-real-modal-btn is-primary" data-action="continue">Continue</button>
      <button type="button" class="veri-real-modal-btn is-ghost" data-action="cancel">Cancel</button>
    </div>
    <div class="veri-real-modal-footnote">
      Video: ${k(t.video_id)}
    </div>
  `;const o=Array.from(U.querySelectorAll("button[data-action]")),i=await new Promise(a=>{const s=d=>{d.key==="Escape"&&a("cancel")},c=()=>{document.removeEventListener("keydown",s,!0);for(const d of o)d.removeEventListener("click",l)},l=d=>{d.preventDefault(),d.stopPropagation();const p=d.currentTarget,x=(p==null?void 0:p.getAttribute("data-action"))??"continue";c(),a(x)};document.addEventListener("keydown",s,!0);for(const d of o)d.addEventListener("click",l)});return C.style.display="none",C.setAttribute("aria-hidden","true"),U.innerHTML="",i}function ye(){const e=ge();if(!_){const t=document.createElement("button");t.type="button",t.className=`${Ze} ${Ge}`,t.style.display="none",t.innerHTML='<span class="veri-real-status-dot-core"></span>',t.addEventListener("mouseenter",()=>{if(!u||!A||!b)return;const n=q(A),r=n.isDeepfake===!0?"Deepfake":n.isDeepfake===!1?"Natural":n.label,o=Ke(n.confidence);u.innerHTML=[`<div class="veri-real-tooltip-title">${k(r)}</div>`,`<div class="veri-real-tooltip-sub">${k(o)}</div>`].join(""),u.style.display="block",ve(b,u)}),t.addEventListener("mouseleave",()=>{u&&(u.style.display="none")}),e.appendChild(t),_=t}if(!u){const t=document.createElement("div");t.className=We,t.style.display="none",e.appendChild(t),u=t}}function St(e){const t=$e(e);!t||!e.isConnected||!te(e)||(t.style.display="flex")}function Mt(){for(const[e,t]of v.entries()){if(!e.isConnected||!t.isConnected){v.delete(e);continue}t.style.display="none"}}function Q(){_&&(_.style.display="none"),u&&(u.style.display="none")}function Ye(e,t,n=!1,r){if(ye(),!_)return;const o=M(e);if(r&&o!==r)return;const i=q(t),a=i.label.toLowerCase().includes("checking");_.dataset.trustLevel=i.trustLevel,_.title=a?"Checking in progress":"Hover for result details";const s=v.get(e);s&&(s.dataset.trustLevel=i.trustLevel,a?(s.classList.add("is-checking-active"),s.classList.remove("is-result-ready")):(s.classList.remove("is-checking-active"),s.classList.add("is-result-ready"))),_.style.display="none"}function q(e){return e.isDeepfake===!0?{...e,trustLevel:"red",label:"Deepfake",reason:e.reason||"Deepfake detected"}:e.isDeepfake===!1?{...e,trustLevel:"green",label:"Natural",reason:e.reason||"Content appears natural"}:e.label.toLowerCase().includes("checking")?{...e,trustLevel:"yellow",label:"Checking",reason:"Verification in progress..."}:e}function ve(e,t){if(!e.isConnected){t.style.display="none";return}const n=e.getBoundingClientRect(),r=170;let o=n.right-r-8,i=n.top+44;o=Math.max(Math.min(o,window.innerWidth-r-4),4),i=Math.max(Math.min(i,window.innerHeight-100),4),t.style.left=`${o}px`,t.style.top=`${i}px`}function Tt(){T("clear-ui");const e=document.getElementById(le);e&&e.remove();for(const t of v.values())t.remove();v.clear(),_=null,u=null,h.clear(),b=null,A=null,S=null}let se=null;function I(){se===null&&(se=window.requestAnimationFrame(()=>{se=null,he(),V(),b&&A&&_&&g&&O(b)?(Ye(b,A,!0,S??void 0),(u==null?void 0:u.style.display)==="block"&&ve(b,u)):_&&(_.style.display="none",u&&(u.style.display="none")),g&&R()}))}function kt(){if(document.getElementById("veri-real-style"))return;const e=document.createElement("style");e.id="veri-real-style",e.textContent=`
    .veri-real-check-button {
      position: absolute;
      display: none;
      pointer-events: auto;
      border: 0;
      border-radius: 50%;
      width: 42px;
      height: 42px;
      right: 8px;
      top: 8px;
      padding: 0;
      background: transparent;
      cursor: pointer;
      box-shadow: 0 8px 18px rgba(0, 0, 0, 0.18);
      align-items: center;
      justify-content: center;
      overflow: visible;
      z-index: 2147483645;
    }

    .veri-real-check-button.is-disabled {
      opacity: 0.45;
      cursor: not-allowed;
      filter: grayscale(0.5);
    }

    .veri-real-check-button img {
      width: 44px;
      height: 44px;
      object-fit: contain;
      pointer-events: none;
    }

    .veri-real-check-button.is-checking-active {
      cursor: progress;
    }

    .veri-real-check-button.is-checking-active::after {
      content: '';
      position: absolute;
      inset: -2px;
      border-radius: 50%;
      border: 2px solid transparent;
      background: conic-gradient(from 0deg, #a8762b 0deg, #ea8d28 180deg, #ceae7b 360deg);
      -webkit-mask: radial-gradient(farthest-side, transparent calc(100% - 2px), #000 calc(100% - 2px));
      mask: radial-gradient(farthest-side, transparent calc(100% - 2px), #000 calc(100% - 2px));
      animation: veri-real-spin 0.9s linear infinite;
      pointer-events: none;
    }

    .veri-real-check-button.is-result-ready::after {
      content: '';
      position: absolute;
      inset: -2px;
      border-radius: 50%;
      border: 2px solid;
      background: transparent;
      pointer-events: none;
      animation: none;
    }

    .veri-real-check-button.is-result-ready[data-trust-level="green"]::after {
      border-color: #16a34a;
    }

    .veri-real-check-button.is-result-ready[data-trust-level="red"]::after {
      border-color: #dc2626;
    }

    .veri-real-check-button.is-result-ready[data-trust-level="yellow"]::after {
      border-color: #f59e0b;
    }

    .veri-real-check-button.is-result-ready[data-trust-level="gray"]::after {
      border-color: #64748b;
    }

    .veri-real-status-dot {
      position: fixed;
      display: none;
      pointer-events: auto;
      width: 30px;
      height: 30px;
      border: 2px solid #cbd5e1;
      border-radius: 50%;
      padding: 3px;
      background: transparent;
      cursor: default;
      box-shadow: 0 8px 18px rgba(0, 0, 0, 0.24);
    }

    .veri-real-status-dot-core {
      width: 100%;
      height: 100%;
      border-radius: 50%;
      background: transparent;
    }

    .veri-real-status-dot[data-trust-level="green"] {
      border-color: #16a34a;
    }

    .veri-real-status-dot[data-trust-level="red"] {
      border-color: #dc2626;
    }

    .veri-real-status-dot[data-trust-level="yellow"] {
      border-color: #f59e0b;
    }

    .veri-real-status-dot[data-trust-level="gray"] {
      border-color: #64748b;
    }

    .veri-real-status-tooltip {
      position: fixed;
      display: none;
      min-width: 128px;
      max-width: 170px;
      border-radius: 10px;
      background: rgba(15, 23, 42, 0.96);
      color: #f8fafc;
      padding: 8px 10px;
      font-family: "Avenir Next", "Segoe UI", sans-serif;
      line-height: 1.2;
      box-shadow: 0 8px 24px rgba(2, 6, 23, 0.35);
      pointer-events: none;
      z-index: 2147483647;
    }

    .veri-real-tooltip-title {
      font-size: 12px;
      font-weight: 700;
      margin-bottom: 2px;
    }

    .veri-real-status-tooltip[data-trust-level="green"] .veri-real-tooltip-title {
      color: #16a34a;
    }

    .veri-real-status-tooltip[data-trust-level="red"] .veri-real-tooltip-title {
      color: #dc2626;
    }

    .veri-real-status-tooltip[data-trust-level="yellow"] .veri-real-tooltip-title {
      color: #f59e0b;
    }

    .veri-real-status-tooltip[data-trust-level="gray"] .veri-real-tooltip-title {
      color: #64748b;
    }

    .veri-real-tooltip-sub {
      font-size: 11px;
      opacity: 0.92;
    }

    .veri-real-modal-backdrop {
      position: fixed;
      inset: 0;
      display: none;
      align-items: center;
      justify-content: center;
      background: rgba(2, 6, 23, 0.55);
      backdrop-filter: blur(2px);
      pointer-events: auto;
      z-index: 2147483647;
      padding: 16px;
      font-family: "Avenir Next", "Segoe UI", sans-serif;
    }

    .veri-real-modal-card {
      width: min(420px, calc(100vw - 32px));
      border-radius: 14px;
      background: rgba(15, 23, 42, 0.96);
      color: #f8fafc;
      border: 1px solid rgba(148, 163, 184, 0.18);
      box-shadow: 0 18px 55px rgba(2, 6, 23, 0.55);
      padding: 14px;
      pointer-events: auto;
    }

    .veri-real-modal-title {
      font-weight: 800;
      font-size: 14px;
      margin: 0 0 6px;
      letter-spacing: 0.1px;
    }

    .veri-real-modal-body {
      font-size: 12px;
      line-height: 1.35;
      color: rgba(248, 250, 252, 0.92);
    }

    .veri-real-modal-actions {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      margin-top: 12px;
    }

    .veri-real-modal-btn {
      appearance: none;
      border: 1px solid rgba(148, 163, 184, 0.22);
      background: rgba(15, 23, 42, 0.35);
      color: #f8fafc;
      border-radius: 10px;
      padding: 9px 10px;
      font-size: 12px;
      font-weight: 700;
      cursor: pointer;
    }

    .veri-real-modal-btn:hover {
      border-color: rgba(226, 232, 240, 0.35);
      background: rgba(15, 23, 42, 0.5);
    }

    .veri-real-modal-btn.is-primary {
      border-color: rgba(251, 191, 36, 0.55);
      background: rgba(245, 158, 11, 0.18);
    }

    .veri-real-modal-btn.is-ghost {
      border-color: rgba(148, 163, 184, 0.12);
      background: transparent;
      opacity: 0.92;
    }

    .veri-real-modal-footnote {
      margin-top: 10px;
      font-size: 10px;
      opacity: 0.72;
    }

    .veri-real-notice-container {
      position: fixed;
      right: 12px;
      bottom: 12px;
      display: flex;
      flex-direction: column;
      gap: 8px;
      pointer-events: none;
      z-index: 2147483647;
      width: min(320px, calc(100vw - 24px));
      font-family: "Avenir Next", "Segoe UI", sans-serif;
    }

    .veri-real-notice {
      pointer-events: none;
      border-radius: 12px;
      padding: 10px 11px;
      background: rgba(15, 23, 42, 0.94);
      border: 1px solid rgba(148, 163, 184, 0.18);
      box-shadow: 0 10px 34px rgba(2, 6, 23, 0.35);
      color: #f8fafc;
      transform: translateY(0);
      opacity: 1;
      transition: transform 180ms ease, opacity 180ms ease;
    }

    .veri-real-notice[data-tone="warn"] {
      border-color: rgba(245, 158, 11, 0.35);
    }

    .veri-real-notice-title {
      font-size: 12px;
      font-weight: 800;
      margin-bottom: 2px;
      letter-spacing: 0.1px;
    }

    .veri-real-notice-body {
      font-size: 11px;
      line-height: 1.25;
      opacity: 0.9;
    }

    .veri-real-notice.is-leaving {
      transform: translateY(6px);
      opacity: 0;
    }

    @keyframes veri-real-spin {
      from {
        transform: rotate(0deg);
      }
      to {
        transform: rotate(360deg);
      }
    }
  `,document.documentElement.appendChild(e)}function Ft(e){ye(),!(!_||!A)&&Ye(e,A,!0,S??void 0)}function Ke(e){if(typeof e!="number"||Number.isNaN(e))return"Confidence: N/A";const t=e>1?e:e*100;return`Confidence: ${Math.max(0,Math.min(100,t)).toFixed(1)}%`}function k(e){return e.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&#039;")}
})()
