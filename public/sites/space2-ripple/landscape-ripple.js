// Shared uniforms; one slot per concurrently playing video tree (up to 8).
function createLandscapeRipple(THREE, maxSources=8) {
 const u={lrTest:{value:0},lrCount:{value:0},lrCenter:{value:Array.from({length:maxSources},()=>new THREE.Vector4())},lrParams:{value:Array.from({length:maxSources},()=>new THREE.Vector4())},lrColor:{value:Array.from({length:maxSources},()=>new THREE.Color())}};
 function attach(mat,intensity=.8,boost=2.0){
  // 案D: 色相=pulseColor, 明度=下地 (outgoingLight) の輝度 × lrBoost
  //   strength: 従来の mix 強度 (0..1), boost: 下地輝度の増幅係数 (下地が暗い材質ほど大)
  const strength={value:intensity}, boostU={value:boost}, old=mat.onBeforeCompile, key=mat.customProgramCacheKey;
  mat.onBeforeCompile=function(s,r){old.call(this,s,r);Object.assign(s.uniforms,u,{lrStrength:strength,lrBoost:boostU});
   s.vertexShader=`varying vec3 lrPosition;\n`+s.vertexShader;
   s.vertexShader=s.vertexShader.replace('#include <begin_vertex>',`#include <begin_vertex>
   vec4 lrP=vec4(0.,0.,0.,1.);
   #ifdef USE_INSTANCING
   lrP=instanceMatrix*lrP;
   #endif
   lrPosition=(modelMatrix*lrP).xyz;`);
   s.fragmentShader=`varying vec3 lrPosition; uniform int lrCount; uniform vec4 lrCenter[${maxSources}],lrParams[${maxSources}]; uniform vec3 lrColor[${maxSources}]; uniform float lrStrength; uniform float lrBoost; uniform float lrTest;\n`+s.fragmentShader;
   const chunk=s.fragmentShader.includes('#include <opaque_fragment>')?'#include <opaque_fragment>':'#include <output_fragment>'; if(!s.fragmentShader.includes(chunk)) throw new Error('Ripple output chunk missing');
   s.fragmentShader=s.fragmentShader.replace(chunk,`float lrBest=0.; vec3 lrTint=vec3(0.);
   for(int i=0;i<${maxSources};i++){if(i>=lrCount) break;
    float c=dot(normalize(lrPosition),lrCenter[i].xyz); if(c<=0.) continue;
    float d=lrCenter[i].w*sqrt(max(0.,1.-c*c))/max(c,0.00001);
    vec4 p=lrParams[i]; float rad=mod(p.x,p.w)*p.y;
    if(rad>p.z) continue;
    float w=(1.-smoothstep(0.,lrWidth[i],abs(d-rad)));
    if(w>lrBest){lrBest=w;lrTint=lrColor[i];}
   }
   if(lrTest>0.5){lrBest=1.;lrTint=lrColor[0];}
   float amount=clamp(lrBest*lrStrength,0.,1.);
   // 案D: 下地の輝度 (陰影) を取り出し、色相は lrTint に置き換え
   float lrLum=dot(outgoingLight,vec3(0.299,0.587,0.114));
   vec3 lrTinted=lrTint*clamp(lrLum*lrBoost,0.,1.);
   outgoingLight=mix(outgoingLight,lrTinted,amount);
   // 既存の白飛び抑制 (Q3: RGB 正規化は入れず、ピーク縮小のみ維持)
   float peak=max(outgoingLight.r,max(outgoingLight.g,outgoingLight.b));
   if(amount>0. && peak>0.95) outgoingLight*=0.95/peak;
   ${chunk}`);
   s.uniforms.lrWidth=u.lrWidth; s.fragmentShader=`uniform float lrWidth[${maxSources}];\n`+s.fragmentShader;
  };mat.customProgramCacheKey=function(){return key.call(this)+'|landscape-ripple-d-'+maxSources};mat.needsUpdate=true;return {strength,boost:boostU};
 }
 u.lrWidth={value:new Float32Array(maxSources)};
 function sync(ripples){let n=0;for(const r of ripples){if(!r||n>=maxSources)continue;const a=r.material.uniforms,p=r.mesh.position,normal=p.clone().normalize();u.lrCenter.value[n].set(normal.x,normal.y,normal.z,p.length());u.lrParams.value[n].set(a.uTime.value,a.uSpeed.value,a.uMaxRadius.value,a.uInterval.value);u.lrWidth.value[n]=a.uWidth.value;u.lrColor.value[n].copy(a.uColor.value);n++;}u.lrCount.value=n;}
 return {attach,sync,test:u.lrTest};
}
