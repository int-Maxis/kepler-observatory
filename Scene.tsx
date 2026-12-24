import { lazy, memo, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { Html, OrbitControls, useTexture } from '@react-three/drei'
import * as THREE from 'three'
import type { OrbitControls as OrbitControlsType } from 'three-stdlib'
import { bodies, type Body } from './data'
import { orbitPoints, position, sceneRadii } from './orbits'
import { satellites, type Satellite } from './satellites'
import { AdaptiveSphere, PlanetSurface, SolarProminences } from './PlanetSurfaces'
import { SolarEjecta } from './SolarEjecta'
import { bodyIsOccluded, type ScreenBody } from './labelOcclusion'
import { updateSkyParallax } from './skyMotion'
const SolarBloom=lazy(()=>import('./SolarBloom').then(m=>({default:m.SolarBloom})))

// Close to the Sun, foreground orbit tubes and dust can cross the solar disk.
// Fade these overview guides as the camera approaches the corona.
function guideVisibility(camera:THREE.Camera) {
 return THREE.MathUtils.smoothstep(camera.position.length(),4,10)
}

function rockTexture() {
 const canvas=document.createElement('canvas');canvas.width=128;canvas.height=64
 const ctx=canvas.getContext('2d')!,image=ctx.createImageData(128,64)
 let seed=3487
 const random=()=>{seed=(seed*16807)%2147483647;return (seed-1)/2147483646}
 const layers=[4,8,16,32].map(n=>({n,values:Array.from({length:n*n},random)}))
 for(let y=0;y<64;y++)for(let x=0;x<128;x++){
  let value=0,weight=0
  layers.forEach(({n,values},layer)=>{
   const px=x/128*n,py=y/64*n,ix=Math.floor(px),iy=Math.floor(py)
   const fx=px-ix,fy=py-iy
   const sample=(a:number,b:number)=>values[((b+n)%n)*n+(a+n)%n]
   const top=sample(ix,iy)*(1-fx)+sample(ix+1,iy)*fx
   const bottom=sample(ix,iy+1)*(1-fx)+sample(ix+1,iy+1)*fx
   const w=1/2**layer
   value+=(top*(1-fy)+bottom*fy)*w;weight+=w
  })
  const c=Math.round(125+95*value/weight+random()*25),p=(y*128+x)*4
  image.data[p]=image.data[p+1]=image.data[p+2]=c;image.data[p+3]=255
 }
 ctx.putImageData(image,0,0)
 const texture=new THREE.CanvasTexture(canvas);texture.colorSpace=THREE.SRGBColorSpace
 texture.wrapS=texture.wrapT=THREE.RepeatWrapping
 return texture
}
function SpaceDust({time,enabled}:{time:React.RefObject<number>;enabled:boolean}) {
 const {size,gl}=useThree()
 const rockMap=useMemo(rockTexture,[])
 const bands=useMemo(()=>{
  let seed=941
  const random=()=>{seed=(seed*16807)%2147483647;return (seed-1)/2147483646}
  return [0,1,2,3].map(band=>{
   const positions:number[]=[],colors:number[]=[],sizes:number[]=[],alphas:number[]=[]
   const count=band===3?450:950
   const color=new THREE.Color()
   for(let i=0;i<count;i++){
    const angle=random()*Math.PI*2
    const r=band===3?1.8+random()*11:4.5+band*.23+random()*.30
    const y=(random()+random()+random()-1.5)*(band===3?.8:.34)
    positions.push(Math.cos(angle)*r,y,Math.sin(angle)*r)
    color.setHSL(.08+random()*.05,.08+random()*.15,.32+random()*.26)
    colors.push(color.r,color.g,color.b)
    sizes.push(.018+random()**2*.072)
    alphas.push((band===3?.08:.18)+random()*(band===3?.12:.35))
   }
   const geometry=new THREE.BufferGeometry()
   geometry.setAttribute('position',new THREE.Float32BufferAttribute(positions,3))
   geometry.setAttribute('color',new THREE.Float32BufferAttribute(colors,3))
   geometry.setAttribute('aSize',new THREE.Float32BufferAttribute(sizes,1))
   geometry.setAttribute('aAlpha',new THREE.Float32BufferAttribute(alphas,1))
   const rockGeometry=new THREE.DodecahedronGeometry(1,0)
   const vertices=rockGeometry.attributes.position
   for(let i=0;i<vertices.count;i++){
    const x=vertices.getX(i),y=vertices.getY(i),z=vertices.getZ(i)
    const k=1+.17*Math.sin(x*17+y*29+z*43+band*8)
    vertices.setXYZ(i,x*k,y*k,z*k)
   }
   rockGeometry.computeVertexNormals()
   const rockMaterial=new THREE.MeshStandardMaterial({color:0xffffff,map:rockMap,bumpMap:rockMap,bumpScale:.012,roughness:1,flatShading:true,transparent:true,depthWrite:false})
   const rocks=new THREE.InstancedMesh(rockGeometry,rockMaterial,band===3?0:180)
   const transform=new THREE.Object3D()
   for(let i=0;i<rocks.count;i++){
    const angle=random()*Math.PI*2,r=4.5+band*.23+random()*.30
    const s=.008+random()**3*.035
    transform.position.set(Math.cos(angle)*r,(random()+random()-1)*.46,Math.sin(angle)*r)
    transform.rotation.set(random()*6,random()*6,random()*6)
    transform.scale.set(s,s*(.45+random()*.45),s*(.6+random()*.6))
    transform.updateMatrix();rocks.setMatrixAt(i,transform.matrix)
    color.setHSL(.08+random()*.05,.08+random()*.16,.22+random()*.22)
    rocks.setColorAt(i,color)
   }
   return {geometry,rocks}
  })
 },[rockMap])
 const material=useMemo(()=>new THREE.ShaderMaterial({
  uniforms:{uScale:{value:1000},uOpacity:{value:1}},vertexColors:true,transparent:true,depthWrite:false,
  vertexShader:`
   attribute float aSize; attribute float aAlpha;
   uniform float uScale; uniform float uOpacity; varying vec3 vColor; varying float vAlpha;
   void main(){
    vec4 mv=modelViewMatrix*vec4(position,1.0);
    float projected=aSize*uScale/max(1.0,-mv.z);
    gl_Position=projectionMatrix*mv;
    gl_PointSize=clamp(projected,1.0,7.0);
    vColor=color; vAlpha=aAlpha*min(1.0,projected*projected)*uOpacity;
   }`,
  fragmentShader:`
   varying vec3 vColor; varying float vAlpha;
   void main(){
    float r=length(gl_PointCoord-vec2(0.5))*2.0;
    if(r>1.0)discard;
    float edge=exp(-3.0*r*r)*(1.0-smoothstep(0.65,1.0,r));
    gl_FragColor=vec4(vColor,vAlpha*edge);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
   }`
 }),[])
 useEffect(()=>{
  material.uniforms.uScale.value=size.height*gl.getPixelRatio()*.5/Math.tan(23*Math.PI/360)
 },[material,size.height,gl])
 const group=useRef<THREE.Group>(null)
 useEffect(()=>()=>{material.dispose();bands.forEach(({geometry,rocks})=>{
  geometry.dispose();rocks.geometry.dispose();(rocks.material as THREE.Material).dispose()
 })},[bands,material])
 useEffect(()=>()=>rockMap.dispose(),[rockMap])
 useFrame(({camera},dt)=>{
  if(!group.current)return
  const visibility=guideVisibility(camera)
  const target=enabled?visibility:0
  const fade=THREE.MathUtils.damp(material.uniforms.uOpacity.value,target,7,dt)
  group.current.visible=fade>.005
  material.uniforms.uOpacity.value=fade
  bands.forEach(({rocks})=>{(rocks.material as THREE.Material).opacity=fade})
  const days=(time.current-Date.UTC(2000,0,1,12))/86400000
  group.current.children.forEach((band,i)=>{band.rotation.y=days*Math.PI*2/(i===3?3652.5:1200+i*150)})
 })
 return <group ref={group}>{bands.map(({geometry,rocks},i)=><group key={i}>
  <points geometry={geometry} material={material} raycast={()=>{}}/>
  {i<3&&<primitive object={rocks} raycast={()=>{}}/>}
 </group>)}</group>
}

function useMoonTexture(name:string,detail=true) {
 const map=useTexture(`/textures/satellites/delivery/${name.toLowerCase()}-${detail?'detail':'overview'}.webp`)
 useMemo(()=>{map.colorSpace=THREE.SRGBColorSpace;map.wrapS=THREE.RepeatWrapping},[map])
 return map
}
function SatelliteModel({moon,radius,orbit,time,detail,slowdown,onSelect}:{moon:Satellite;radius:number;orbit:number;time:React.RefObject<number>;detail:boolean;slowdown:number;onSelect?:(name:string)=>void}) {
 const mesh=useRef<THREE.Mesh>(null)
 const hit=useRef<HTMLButtonElement>(null),viewPosition=useRef(new THREE.Vector3())
 const press=useRef<{x:number;y:number}|null>(null)
 const texture=useMoonTexture(moon.name,detail)
 const path=useMemo(()=>new THREE.BufferGeometry().setFromPoints(
  Array.from({length:97},(_,i)=>new THREE.Vector3(Math.cos(i/96*Math.PI*2)*orbit,0,Math.sin(i/96*Math.PI*2)*orbit))
 ),[orbit])
 useEffect(()=>()=>path.dispose(),[path])
 useFrame(({camera,size})=>{
  if(!mesh.current)return
  const days=(time.current-Date.UTC(2000,0,1,12))/86400000
  const phase=(days/(moon.periodDays*slowdown)*Math.PI*2*(moon.retrograde?-1:1)+moon.orbitKm*.000017)%(Math.PI*2)
  mesh.current.position.set(Math.cos(phase)*orbit,0,Math.sin(phase)*orbit)
  mesh.current.rotation.y=phase
  if(hit.current){
   mesh.current.getWorldPosition(viewPosition.current).applyMatrix4(camera.matrixWorldInverse)
   const diameter=Math.max(26,radius*size.height*camera.projectionMatrix.elements[5]/Math.max(.1,-viewPosition.current.z))
   hit.current.style.width=hit.current.style.height=diameter+'px'
  }
 })
 return <group rotation={[(moon.inclination||0)*Math.PI/180,0,0]}>
  {detail&&<lineLoop><primitive object={path} attach="geometry"/><lineBasicMaterial color="#96b8da" transparent opacity={.22}/></lineLoop>}
  <mesh ref={mesh}>
   <sphereGeometry args={[radius,detail?32:12,detail?20:8]}/>
   <meshStandardMaterial map={texture} roughness={1}/>
   {detail&&onSelect&&<mesh
    onPointerDown={e=>{e.stopPropagation();press.current={x:e.clientX,y:e.clientY}}}
    onPointerUp={e=>{
     e.stopPropagation()
     if(press.current&&Math.hypot(e.clientX-press.current.x,e.clientY-press.current.y)<7)onSelect(moon.name)
     press.current=null
    }}
    onPointerOver={e=>{e.stopPropagation();document.body.style.cursor='pointer'}}
    onPointerOut={()=>{document.body.style.cursor='';press.current=null}}>
    <sphereGeometry args={[Math.max(radius,.08),16,12]}/>
    <meshBasicMaterial transparent opacity={0} depthWrite={false}/>
   </mesh>}
   {detail&&onSelect&&<Html center zIndexRange={[30,10]} style={{pointerEvents:'none'}}>
    <button ref={hit} className="planet-hit" aria-label={`Explore ${moon.name}`} onPointerDown={e=>e.stopPropagation()} onClick={e=>{e.stopPropagation();onSelect(moon.name)}}/>
   </Html>}
   {detail&&<Html position={[0,radius+.07,0]} center zIndexRange={[35,11]} style={{pointerEvents:'auto'}}>
    <button className="moon-label" onClick={()=>onSelect?.(moon.name)}>{moon.name}</button>
   </Html>}
  </mesh>
 </group>
}
function SatelliteSystem({body,time,detail=false,radius=body.radius,onSelect,enabled=true}:{body:Body;time:React.RefObject<number>;detail?:boolean;radius?:number;onSelect?:(name:string)=>void;enabled?:boolean}) {
 const group=useRef<THREE.Group>(null)
 const visibility=useRef(enabled?1:0)
 useFrame((_,dt)=>{
  visibility.current=THREE.MathUtils.damp(visibility.current,enabled?1:0,7,dt)
  if(group.current){group.current.visible=visibility.current>.005;group.current.scale.setScalar(Math.max(.001,visibility.current))}
 })
 const moons=satellites[body.name]||[]
 const min=detail&&body.name==='Saturn'?2.5:body.name==='Saturn'?2.5:1.65
 const max=body.name==='Saturn'?4:3.5
 const logs=moons.map(m=>Math.log(m.orbitKm))
 // Keep the fastest moon in each system at a readable pace.
 // A shared factor preserves relative periods within that system.
 const slowdown=moons.length?Math.max(1,8/Math.min(...moons.map(m=>m.periodDays))):1
 return <group ref={group} rotation={[0,0,body.name==='Earth'?0:body.tilt*Math.PI/180]}>
  {moons.map((moon,i)=>{
   const fraction=moons.length===1?.48:(logs[i]-logs[0])/(logs[logs.length-1]-logs[0])
   const orbit=radius*(min+(max-min)*fraction)
   const relative=moon.radiusKm/(body.diameter/2)
   const moonRadius=detail?radius*Math.max(.025,Math.min(.23,relative*1.5)):Math.max(.018,radius*Math.max(.045,Math.min(.2,relative*1.8)))
   return <SatelliteModel key={moon.name} moon={moon} orbit={orbit} radius={moonRadius} time={time} detail={detail} slowdown={slowdown} onSelect={onSelect}/>
  })}
 </group>
}

function glowTexture() {
 const c=document.createElement('canvas'); c.width=c.height=256
 const ctx=c.getContext('2d')!
 const image=ctx.createImageData(256,256)
 for(let y=0;y<256;y++)for(let x=0;x<256;x++){
  const dx=(x-127.5)/127.5,dy=(y-127.5)/127.5,r=Math.hypot(dx,dy),a=Math.atan2(dy,dx)
  const rays=.86+.07*Math.sin(a*31+Math.sin(a*13)*2)+.04*Math.sin(a*73)
  const alpha=Math.max(0,Math.exp(-Math.max(0,r-.39)*8)*rays*(1-Math.min(1,r)**2))*.42
  const i=(y*256+x)*4
  const warmth=Math.min(1,Math.max(0,(r-.39)/.4))
  image.data[i]=255;image.data[i+1]=Math.round(220-65*warmth)
  image.data[i+2]=Math.round(164-108*warmth);image.data[i+3]=Math.round(alpha*255)
 }
 ctx.putImageData(image,0,0)
 const texture=new THREE.CanvasTexture(c);texture.colorSpace=THREE.SRGBColorSpace
 return texture
}
function ringTexture() {
 const c=document.createElement('canvas'); c.width=1024; c.height=8
 const ctx=c.getContext('2d')!
 for(let x=0;x<1024;x++){
  const t=x/1024, noise=(Math.sin(x*78.233)*43758.5453)%1
  let alpha=.62+.19*Math.sin(x*.26)+.12*Math.sin(x*1.7)+.09*noise
  if(t>.57&&t<.62) alpha*=.14
  if(t>.89) alpha*=.65
  const light=175+Math.round(24*Math.sin(x*.1)+15*noise)
  ctx.fillStyle=`rgba(${light+30},${light+15},${light-12},${Math.max(0,alpha)})`
  ctx.fillRect(x,0,1,8)
 }
 const tex=new THREE.CanvasTexture(c); tex.colorSpace=THREE.SRGBColorSpace
 return tex
}
function Rings({radius,studio}:{radius:number;studio:boolean}) {
 const tex=useMemo(ringTexture,[])
 useEffect(()=>()=>tex.dispose(),[tex])
 const geo=useMemo(()=>{
  const g=new THREE.RingGeometry(radius*1.28,radius*2.25,128,1)
  const uv=g.attributes.uv, p=g.attributes.position
  for(let i=0;i<p.count;i++){
   const r=Math.hypot(p.getX(i),p.getY(i))
   uv.setXY(i,(r-radius*1.28)/(radius*(2.25-1.28)),.5)
  }
  return g
 },[radius])
 useEffect(()=>()=>geo.dispose(),[geo])
 const shadow=useMemo<THREE.MeshStandardMaterial['onBeforeCompile']>(()=>shader=>{
  shader.uniforms.planetRadius={value:radius};shader.uniforms.ringStudio={value:studio?1:0}
  shader.vertexShader=shader.vertexShader
   .replace('#include <common>','#include <common>\nvarying vec3 ringWorld; varying vec3 ringCenter;')
   .replace('#include <begin_vertex>','#include <begin_vertex>\nringWorld=(modelMatrix*vec4(position,1.0)).xyz; ringCenter=modelMatrix[3].xyz;')
  shader.fragmentShader=shader.fragmentShader
   .replace('#include <common>','#include <common>\nvarying vec3 ringWorld; varying vec3 ringCenter; uniform float planetRadius; uniform float ringStudio;')
   .replace('#include <map_fragment>',`#include <map_fragment>
    vec3 lightDir=normalize(ringStudio>0.5?vec3(-4.0,3.0,5.0):-ringWorld);
    vec3 toCenter=ringCenter-ringWorld;
    float along=dot(toCenter,lightDir);
    float distanceToRay=length(toCenter-lightDir*along);
    float eclipse=(1.0-smoothstep(planetRadius*0.93,planetRadius*1.02,distanceToRay))*step(0.0,along);
    diffuseColor.rgb*=1.0-0.70*eclipse;`)
 },[radius,studio])
 return <mesh geometry={geo} rotation={[Math.PI/2,0,0]}><meshStandardMaterial map={tex} side={THREE.DoubleSide} transparent depthWrite={false} roughness={1} onBeforeCompile={shadow}/></mesh>
}
function Atmosphere({radius,flatten,color,studio}:{radius:number;flatten:number;color:string;studio:boolean}) {
 const uniforms=useMemo(()=>({
  tint:{value:new THREE.Color(color)},
  lightPosition:{value:new THREE.Vector3(...(studio?[-4,3,5] as [number,number,number]:[0,0,0] as [number,number,number]))},
  directional:{value:studio?1:0}
 }),[color,studio])
 return <mesh scale={[1,flatten,1]}>
  <sphereGeometry args={[radius*(studio?1.012:1.025),96,64]}/>
  <shaderMaterial uniforms={uniforms} transparent depthWrite={false} blending={THREE.AdditiveBlending}
   vertexShader={`
    uniform vec3 lightPosition; uniform float directional;
    varying vec3 n; varying vec3 v; varying vec3 l;
    void main(){
     vec4 p=modelViewMatrix*vec4(position,1.0);
     n=normalize(normalMatrix*normal); v=normalize(-p.xyz);
     l=directional>0.5?normalize((viewMatrix*vec4(lightPosition,0.0)).xyz):normalize((viewMatrix*vec4(lightPosition,1.0)).xyz-p.xyz);
     gl_Position=projectionMatrix*p;
    }`}
   fragmentShader={`
    uniform vec3 tint; varying vec3 n; varying vec3 v; varying vec3 l;
    void main(){
     vec3 N=normalize(n), V=normalize(v), L=normalize(l);
     float rim=pow(1.0-max(0.0,dot(N,V)),3.2);
     float day=smoothstep(-0.20,0.32,dot(N,L));
     float mu=dot(V,L);
     float rayleigh=0.75*(1.0+mu*mu);
     gl_FragColor=vec4(tint,rim*mix(0.006,${studio?'0.20':'0.40'},day)*rayleigh);
     #include <tonemapping_fragment>
     #include <colorspace_fragment>
    }`}/>
 </mesh>
}
function EarthClouds({radius,studio,paused}:{radius:number;studio:boolean;paused:boolean}) {
 const clouds=useTexture('/textures/2k_earth_clouds.jpg')
 const group=useRef<THREE.Group>(null)
 useFrame((_,dt)=>{if(!paused&&group.current)group.current.rotation.y+=Math.min(dt,.1)*.018})
 return <group ref={group}><mesh><sphereGeometry args={[radius*1.008,studio?96:48,studio?64:32]}/>
  <meshStandardMaterial alphaMap={clouds} color="white" transparent opacity={.58} depthWrite={false} roughness={1}/>
 </mesh></group>
}
function BodyModel({body,radius,paused=false,selected=false,studio=false}:{body:Body;radius:number;paused?:boolean;selected?:boolean;studio?:boolean}) {
 const glow=useMemo(()=>body.name==='Sun'?glowTexture():null,[body.name])
 const spin=useRef<THREE.Group>(null)
 useEffect(()=>()=>glow?.dispose(),[glow])
 useFrame((_,dt)=>{
  if(!paused&&spin.current)spin.current.rotation.y+=Math.min(dt,.1)*(body.name==='Sun'?.055:.14*Math.pow(24/body.spin,.23))
 })
 const sun=body.name==='Sun'
 const flatten=({Jupiter:.935,Saturn:.902,Uranus:.978,Neptune:.983} as Record<string,number>)[body.name]||1
 const atmosphere=({Earth:'#4d9dff',Venus:'#e5b775',Jupiter:'#d4b49c',Saturn:'#dfc99f',Uranus:'#87cdd8',Neptune:'#578bff'} as Record<string,string>)[body.name]
 return <group rotation={[0,0,body.tilt*Math.PI/180]}>
  {sun&&glow&&<sprite scale={[radius*4.2,radius*4.2,1]}><spriteMaterial map={glow} transparent opacity={.65} depthWrite={false} blending={THREE.AdditiveBlending}/></sprite>}
  <group ref={spin}>
   <AdaptiveSphere radius={radius} flatten={flatten}><PlanetSurface body={body} studio={studio} paused={paused} radius={radius}/></AdaptiveSphere>
   {body.name==='Earth'&&<EarthClouds radius={radius} studio={studio} paused={paused}/>}
   {sun&&<SolarProminences radius={radius} studio={studio} paused={paused}/>}
   {sun&&<SolarEjecta radius={radius} studio={studio} paused={paused}/>}
  </group>
  {atmosphere&&<Atmosphere radius={radius} flatten={flatten} color={atmosphere} studio={studio}/>}
  {body.name==='Saturn'&&<Rings radius={radius} studio={studio}/>}
  {selected&&<mesh rotation={[Math.PI/2,0,0]}><ringGeometry args={[radius*1.32,radius*1.35,96]}/><meshBasicMaterial color="#8cd8ff" transparent opacity={.7} side={THREE.DoubleSide}/></mesh>}
 </group>
}
function Orbit({index,date,dust,enabled}:{index:number;date:number;dust:boolean;enabled:boolean}) {
 const group=useRef<THREE.Group>(null)
 const orbit=useMemo(()=>{
  const points=orbitPoints(index,date).slice(0,-1).map(p=>new THREE.Vector3(...p))
  const curve=new THREE.CatmullRomCurve3(points,true,'centripetal')
  const geometry=new THREE.TubeGeometry(curve,256,.012+index*.0007,6,true)
  const material=new THREE.MeshStandardMaterial({
   color:'#7898b9',emissive:'#263e58',emissiveIntensity:.65,
   roughness:1,transparent:true,opacity:.36,depthWrite:false
  })
  const grainGeometry=new THREE.IcosahedronGeometry(1,0)
  const grainMaterial=new THREE.MeshStandardMaterial({color:'#9eacb9',roughness:1,flatShading:true,transparent:true,depthWrite:false})
  const grains=new THREE.InstancedMesh(grainGeometry,grainMaterial,75)
  const transform=new THREE.Object3D()
  let seed=379+index*137
  const random=()=>{seed=(seed*16807)%2147483647;return (seed-1)/2147483646}
  for(let i=0;i<grains.count;i++){
   const p=curve.getPointAt(random())
   p.x+=(random()-.5)*.09;p.y+=(random()-.5)*.09;p.z+=(random()-.5)*.09
   const r=.004+random()**2*.014
   transform.position.copy(p);transform.rotation.set(random()*6,random()*6,random()*6)
   transform.scale.set(r,r*(.5+random()*.5),r*(.6+random()*.5))
   transform.updateMatrix();grains.setMatrixAt(i,transform.matrix)
  }
  return {geometry,material,grains,grainGeometry,grainMaterial}
 // Recalculate the slowly varying elements once per year.
 // eslint-disable-next-line react-hooks/exhaustive-deps
 },[index,Math.floor(date/(86400000*365.25))])
 useEffect(()=>()=>{orbit.geometry.dispose();orbit.material.dispose();orbit.grainGeometry.dispose();orbit.grainMaterial.dispose()},[orbit])
 useFrame(({camera},dt)=>{
  const visibility=guideVisibility(camera)
  orbit.material.opacity=THREE.MathUtils.damp(orbit.material.opacity,.36*visibility*(enabled?1:0),7,dt)
  orbit.grainMaterial.opacity=THREE.MathUtils.damp(orbit.grainMaterial.opacity,visibility*(enabled&&dust?1:0),7,dt)
  if(group.current)group.current.visible=orbit.material.opacity>.005||orbit.grainMaterial.opacity>.005
 })
 return <group ref={group}>
  <mesh geometry={orbit.geometry} material={orbit.material} raycast={()=>{}}/>
  {dust&&<primitive object={orbit.grains} raycast={()=>{}}/>}
 </group>
}
type PlanetHandles={group:React.RefObject<THREE.Group|null>;hit:React.RefObject<HTMLButtonElement|null>}
type PlanetRegistry=React.RefObject<Array<PlanetHandles|undefined>>

function Planet({index,time,names,selected,onSelect,paused,moons,registry}:{index:number;time:React.RefObject<number>;names:boolean;selected:boolean;onSelect:(i:number)=>void;paused:boolean;moons:boolean;registry:PlanetRegistry}) {
 const group=useRef<THREE.Group>(null)
 const hitButton=useRef<HTMLButtonElement>(null)
 const nameSprite=useRef<THREE.Sprite>(null)
 const nameMaterial=useRef<THREE.SpriteMaterial>(null)
 const viewPosition=useRef(new THREE.Vector3())
 const screenUp=useRef(new THREE.Vector3())
 const hoverMaterial=useRef<THREE.MeshBasicMaterial>(null)
 const [hovered,setHovered]=useState(false)
 const body=bodies[index]
 const nameTexture=useMemo(()=>{
  const scale=3,width=Math.ceil((body.name.length*6.2+14)*scale),height=22*scale
  const canvas=document.createElement('canvas');canvas.width=width;canvas.height=height
  const context=canvas.getContext('2d')!
  context.scale(scale,scale)
  const logicalWidth=width/scale,logicalHeight=height/scale,radius=7
  context.beginPath();context.roundRect(.5,.5,logicalWidth-1,logicalHeight-1,radius)
  context.fillStyle=selected?'#1d3850':'rgba(16,27,43,.93)';context.fill()
  context.lineWidth=1;context.strokeStyle=selected?'#81d6ff':'rgba(169,199,227,.42)';context.stroke()
  context.font='600 10px "DM Sans", Arial, sans-serif';context.textAlign='center';context.textBaseline='middle'
  context.fillStyle='#e1efff';context.fillText(body.name,logicalWidth/2,logicalHeight/2)
  const texture=new THREE.CanvasTexture(canvas)
  texture.colorSpace=THREE.SRGBColorSpace;texture.minFilter=THREE.LinearFilter;texture.generateMipmaps=false
  return texture
 },[body.name,selected])
 useEffect(()=>()=>nameTexture.dispose(),[nameTexture])
 useEffect(()=>{
  registry.current[index]={group,hit:hitButton}
  return()=>{delete registry.current[index]}
 },[index,registry])
 useFrame(({camera,size},dt)=>{
  if(!group.current)return
  if(hoverMaterial.current)hoverMaterial.current.opacity=THREE.MathUtils.damp(
   hoverMaterial.current.opacity,hovered ? .65 : 0,12,Math.min(dt,.1))
  if(index>0)group.current.position.set(...position(index-1,time.current))
  if(nameSprite.current){
   group.current.getWorldPosition(viewPosition.current).applyMatrix4(camera.matrixWorldInverse)
   const depth=-viewPosition.current.z,radius=body.radius
   const pixelsPerUnit=size.height*camera.projectionMatrix.elements[5]/(2*Math.max(.1,depth))
   const denominator=depth*depth-radius*radius
   const projectedRadius=radius*size.height*camera.projectionMatrix.elements[5]/(2*Math.sqrt(Math.max(.0001,denominator)))
   const topOffset=denominator>.0001
    ?((viewPosition.current.y*depth+radius*Math.sqrt(viewPosition.current.y*viewPosition.current.y+denominator))/denominator-viewPosition.current.y/depth)*size.height*camera.projectionMatrix.elements[5]/2
    :projectedRadius
   const labelWidth=body.name.length*6.2+14,labelHeight=22
   screenUp.current.set(0,1,0).applyQuaternion(camera.quaternion)
   nameSprite.current.position.copy(screenUp.current).multiplyScalar((topOffset+labelHeight/2+5)/Math.max(.001,pixelsPerUnit))
   nameSprite.current.quaternion.copy(camera.quaternion)
   nameSprite.current.scale.set(labelWidth/Math.max(.001,pixelsPerUnit),labelHeight/Math.max(.001,pixelsPerUnit),1)
   const labelOn=names||hovered||selected
   if(nameMaterial.current)nameMaterial.current.opacity=THREE.MathUtils.damp(nameMaterial.current.opacity,labelOn?1:0,8,dt)
   nameSprite.current.visible=labelOn||(nameMaterial.current?.opacity||0)>.005
  }
  if(hitButton.current){
   group.current.getWorldPosition(viewPosition.current).applyMatrix4(camera.matrixWorldInverse)
   const pixelsPerUnit=size.height*camera.projectionMatrix.elements[5]/(2*Math.max(.1,-viewPosition.current.z))
   const diameter=Math.max(24,body.radius*2*pixelsPerUnit)
   hitButton.current.style.width=`${diameter*(index===6?2.2:1)}px`
   hitButton.current.style.height=`${diameter*(index===6?1.35:1)}px`
  }
 })
 return <group ref={group} position={index===0?[0,0,0]:position(index-1,time.current)}>
  <group>
   <BodyModel body={body} radius={body.radius} paused={paused} selected={selected}/>
   {index>0&&<SatelliteSystem body={body} time={time} enabled={moons}/>}
   <mesh raycast={()=>{}}><sphereGeometry args={[body.radius*1.055,32,24]}/><meshBasicMaterial ref={hoverMaterial} color="#8bd8ff" side={THREE.BackSide} transparent opacity={0} depthWrite={false}/></mesh>
  </group>
  {/* Screen-space buttons follow the 3D bodies and provide reliable mouse, touch and keyboard selection. */}
  <Html center zIndexRange={[100,10]} style={{pointerEvents:'none'}}>
   <button ref={hitButton} className="planet-hit" aria-label={`Explore ${body.name}`}
    onPointerEnter={()=>setHovered(true)} onPointerLeave={()=>setHovered(false)}
    onPointerDown={e=>e.stopPropagation()}
    onClick={e=>{e.stopPropagation();onSelect(index)}}/>
  </Html>
  <sprite ref={nameSprite} visible={names||hovered||selected} renderOrder={10}>
   <spriteMaterial ref={nameMaterial} map={nameTexture} transparent opacity={names||hovered||selected?1:0} depthTest depthWrite={false} toneMapped={false}/>
  </sprite>
 </group>
}

// Keep transparent HTML hit targets behind foreground planets.
function PlanetHitVisibility({registry}:{registry:PlanetRegistry}) {
 const scratch=useMemo(()=>({
  center:new THREE.Vector3(),view:new THREE.Vector3(),projected:new THREE.Vector3(),
  disks:bodies.map(()=>({x:0,y:0,radius:0,depth:0,visible:false} as ScreenBody))
 }),[])
 useFrame(({camera,size})=>{
  camera.updateMatrixWorld()
  const {center,view,projected,disks}=scratch
  const toScreen=(p:THREE.Vector3)=>{
   projected.copy(p).project(camera)
   return [(.5+projected.x*.5)*size.width,(.5-projected.y*.5)*size.height]
  }
  bodies.forEach((body,i)=>{
   const group=registry.current[i]?.group.current, disk=disks[i]
   disk.visible=false
   if(!group)return
   group.getWorldPosition(center)
   const depth=-view.copy(center).applyMatrix4(camera.matrixWorldInverse).z
   if(depth<=.1)return
   const [x,y]=toScreen(center), r=body.radius
   disk.x=x;disk.y=y;disk.depth=depth
   disk.radius=r*size.height*camera.projectionMatrix.elements[5]/(2*Math.sqrt(Math.max(.0001,depth*depth-r*r)))
   disk.visible=Number.isFinite(x)&&Number.isFinite(y)&&Number.isFinite(disk.radius)
  })
  bodies.forEach((body,i)=>{
   const handles=registry.current[i]
   const hit=handles?.hit.current
   if(hit)hit.style.visibility=bodyIsOccluded(i,disks)?'hidden':''
  })
 })
 return null
}
function CameraController({selected,time,reset}:{selected:number|null;time:React.RefObject<number>;reset:number}) {
 const {camera,size}=useThree()
 const controls=useRef<OrbitControlsType>(null)
 const idleSeconds=useRef(0)
 const idleZoom=useRef({active:false,startDistance:0,elapsed:0})
 const vectors=useMemo(()=>({target:new THREE.Vector3(),desired:new THREE.Vector3(),cam:new THREE.Vector3(),
  start:new THREE.Vector3(),startTarget:new THREE.Vector3(),previous:new THREE.Vector3()}),[])
 const motion=useRef({active:true,elapsed:0})
 useEffect(()=>{
  if(!(camera instanceof THREE.PerspectiveCamera))return
  const desktop=window.matchMedia('(min-width: 761px)').matches
  if(desktop){
   // Keep the overview centered in the space to the right of the table while
   // allowing the scene to render across the full viewport when zooming.
   camera.setViewOffset(size.width,size.height,-size.width*.11,0,size.width,size.height)
  }else camera.clearViewOffset()
  camera.updateProjectionMatrix()
  return()=>{camera.clearViewOffset();camera.updateProjectionMatrix()}
 },[camera,size.width,size.height])
 useEffect(()=>{
  vectors.start.copy(camera.position)
  vectors.startTarget.copy(controls.current?.target||new THREE.Vector3())
  idleSeconds.current=0;idleZoom.current.active=false
  motion.current={active:true,elapsed:0}
 },[selected,reset,size.width,size.height,camera,vectors])
 useEffect(()=>{
  const wake=()=>{
   idleSeconds.current=0;idleZoom.current.active=false
   if(controls.current)controls.current.autoRotate=false
  }
  window.addEventListener('pointermove',wake,{passive:true})
  window.addEventListener('pointerdown',wake,{passive:true})
  window.addEventListener('keydown',wake)
  window.addEventListener('wheel',wake,{passive:true})
  return()=>{
   window.removeEventListener('pointermove',wake)
   window.removeEventListener('pointerdown',wake)
   window.removeEventListener('keydown',wake)
   window.removeEventListener('wheel',wake)
  }
 },[])
 useFrame((_,dt)=>{
  const {target,desired,cam,start,startTarget,previous}=vectors
  if(selected!==null) {
   desired.set(...(selected===0?[0,0,0] as [number,number,number]:position(selected-1,time.current)))
  } else desired.set(0,0,0)
  if(motion.current.active){
   const aspect=size.width*(window.matchMedia('(min-width: 761px)').matches?.78:1)/size.height
   const fit=Math.max(1,1.65/aspect)
   cam.copy(desired)
   if(selected===null)cam.addScaledVector(new THREE.Vector3(0,17,32),fit)
   else cam.add(new THREE.Vector3(0,10,19))
   const reduced=window.matchMedia('(prefers-reduced-motion: reduce)').matches
   motion.current.elapsed+=Math.min(dt,.1)
   const t=reduced?1:Math.min(1,motion.current.elapsed/.9)
   const k=t*t*(3-2*t)
   camera.position.lerpVectors(start,cam,k)
   target.lerpVectors(startTarget,desired,k)
   if(controls.current){controls.current.target.copy(target);controls.current.update()}
   if(t===1){motion.current.active=false;idleSeconds.current=0}
  }else if(selected!==null&&controls.current){
   cam.copy(desired).sub(previous)
   camera.position.add(cam);controls.current.target.add(cam)
  }
  if(!motion.current.active&&selected===null)idleSeconds.current+=dt
  const reduced=window.matchMedia('(prefers-reduced-motion: reduce)').matches
  const idleActive=selected===null&&!motion.current.active&&idleSeconds.current>7&&!reduced
  if(controls.current){
   controls.current.autoRotate=idleActive
   controls.current.autoRotateSpeed=.18
  }
  if(idleActive&&controls.current){
   if(!idleZoom.current.active){
    idleZoom.current={active:true,startDistance:camera.position.distanceTo(controls.current.target),elapsed:0}
   }
   if(idleSeconds.current>7.8)idleZoom.current.elapsed+=dt
   const t=THREE.MathUtils.smoothstep(idleZoom.current.elapsed,0,3)
   const distance=idleZoom.current.startDistance*(1-.10*t)
   cam.copy(camera.position).sub(controls.current.target)
   const currentDistance=Math.max(.001,cam.length())
   camera.position.copy(controls.current.target).addScaledVector(cam,distance/currentDistance)
   controls.current.update()
  }
  previous.copy(desired)
 })
 return <OrbitControls ref={controls} makeDefault enableDamping dampingFactor={.08} minDistance={3} maxDistance={90}
  onStart={()=>{motion.current.active=false;idleSeconds.current=0;idleZoom.current.active=false;if(controls.current)controls.current.autoRotate=false}} onChange={()=>updateSkyParallax(camera)}/>
}
function GraphicsMonitor() {
 const stats=useRef({frames:0,seconds:0})
 useFrame(({gl},dt)=>{
  const s=stats.current;s.frames++;s.seconds+=dt
  if(s.seconds<1)return
  const output=document.querySelector<HTMLOutputElement>('[data-graphics-stats]')
  if(output)output.textContent=`${Math.round(s.frames/s.seconds)} fps · ${gl.info.render.calls} draws · ${Math.round(gl.info.render.triangles/1000)}k triangles`
  s.frames=0;s.seconds=0
 })
 return null
}
export const SolarSystem=memo(function SolarSystem({time,selected,select,paths,names,paused,reset,date,moons,dust,suspended}:{time:React.RefObject<number>;selected:number|null;select:(i:number)=>void;paths:boolean;names:boolean;paused:boolean;reset:number;date:number;moons:boolean;dust:boolean;suspended:boolean}) {
 const registry=useRef<Array<PlanetHandles|undefined>>([])
 return <Canvas frameloop={suspended?'never':'always'} camera={{position:[0,17,32],fov:23,near:.1,far:250}} dpr={[1,1.5]} gl={{antialias:true,alpha:true}} style={{background:'transparent'}}>
  <ambientLight intensity={.17}/><pointLight position={[0,0,0]} color="#fff1dc" intensity={10} decay={1}/>
  <Suspense fallback={null}>
   <SpaceDust time={time} enabled={dust}/>
   {sceneRadii.map((_,i)=><Orbit key={i} index={i} date={date} dust={dust} enabled={paths}/>)}
   {bodies.map((_,i)=><Planet key={i} index={i} time={time} names={names} selected={selected===i} onSelect={select} paused={paused} moons={moons} registry={registry}/>)}
  </Suspense>
  <CameraController selected={selected} time={time} reset={reset}/>
  <PlanetHitVisibility registry={registry}/>
  {new URLSearchParams(window.location.search).has('graphics')&&<GraphicsMonitor/>}
 </Canvas>
})
// A soft camera-side fill keeps the surface readable as the explorer is rotated.
function ExplorerFill() {
 const light=useRef<THREE.DirectionalLight>(null)
 const offset=useMemo(()=>new THREE.Vector3(),[])
 useFrame(({camera})=>{
  if(!light.current)return
  offset.set(.16,.25,1).applyQuaternion(camera.quaternion)
  light.current.position.copy(offset).multiplyScalar(8)
 })
 return <directionalLight ref={light} color="#e3efff" intensity={.9} position={[1,2,8]}/>
}
function StudioCamera({identity,withMoons}:{identity:string;withMoons:boolean}) {
 const {camera}=useThree()
 const controls=useRef<OrbitControlsType>(null)
 const movement=useRef({active:false,t:0,start:new THREE.Vector3(),end:new THREE.Vector3(),target:new THREE.Vector3()})
 useEffect(()=>{
  const m=movement.current
  m.start.copy(camera.position);m.target.copy(controls.current?.target||new THREE.Vector3())
  m.end.set(0,withMoons?3:1.1,withMoons?9:4.6);m.t=0;m.active=true
 },[camera,identity,withMoons])
 useFrame((_,dt)=>{
  const m=movement.current
  if(!m.active)return
  m.t+=Math.min(dt,.1)
  const t=window.matchMedia('(prefers-reduced-motion: reduce)').matches?1:Math.min(1,m.t/.55)
  const k=t*t*(3-2*t)
  camera.position.lerpVectors(m.start,m.end,k)
  if(controls.current){controls.current.target.copy(m.target).multiplyScalar(1-k);controls.current.update()}
  if(t===1)m.active=false
 })
 return <OrbitControls ref={controls} enablePan={false} minDistance={1.7} maxDistance={withMoons?16:9}
  enableDamping dampingFactor={.08} onStart={()=>{movement.current.active=false}}/>
}
export function ExploreMode({body,index,reset,time,moons,onMoonSelect}:{body:Body;index:number;reset:number;time:React.RefObject<number>;moons:boolean;onMoonSelect:(name:string)=>void}) {
 const showMoons=moons&&satellites[body.name].length>0
 return <Canvas camera={{position:showMoons?[0,3,9]:[0,1.1,4.6],fov:40}} dpr={[1,1.5]} gl={{antialias:true,alpha:true,premultipliedAlpha:false}}>
  <ambientLight intensity={.65}/><directionalLight position={[-4,3,5]} color="#fff1dc" intensity={2.2}/><ExplorerFill/>
  {/* A host group gives each view its own scene subtree. Removing the group
      also removes suspended atmosphere and moon meshes from the old view. */}
  <group key={body.name}>
   <Suspense fallback={null}>
    <BodyModel body={body} radius={body.name==='Saturn'?.78:1.05} studio/>
    <SatelliteSystem body={body} time={time} detail radius={body.name==='Saturn'?.78:1.05} onSelect={onMoonSelect} enabled={showMoons}/>
   </Suspense>
  </group>
  {body.name==='Sun'&&<Suspense fallback={null}><SolarBloom/></Suspense>}
  <StudioCamera identity={index+'-'+reset} withMoons={showMoons}/>
 </Canvas>
}
function MoonGlobe({moon}:{moon:Satellite}) {
 const map=useMoonTexture(moon.name)
 const spin=useRef<THREE.Group>(null)
 const geometry=useMemo(()=>{
  const g=new THREE.SphereGeometry(1.05,64,40)
  if(['Phobos','Deimos','Proteus'].includes(moon.name)){
   const p=g.attributes.position
   for(let i=0;i<p.count;i++){
    const x=p.getX(i),y=p.getY(i),z=p.getZ(i)
    const k=1+.07*Math.sin(x*5+y*8+z*6)+.035*Math.cos(x*11-z*9)
    p.setXYZ(i,x*k*1.12,y*k*.88,z*k)
   }
   g.computeVertexNormals()
  }
  return g
 },[moon.name])
 useEffect(()=>()=>geometry.dispose(),[geometry])
 useFrame((_,dt)=>{if(spin.current)spin.current.rotation.y+=dt*.09})
 return <group ref={spin}><mesh geometry={geometry}>
  <meshStandardMaterial map={map} roughness={.95}/>
 </mesh></group>
}
export function MoonExplorer({moon,reset}:{moon:Satellite;reset:number}) {
 return <Canvas camera={{position:[0,1.1,4.6],fov:40}} dpr={[1,1.5]} gl={{antialias:true,alpha:true}}>
  <ambientLight intensity={.65}/><directionalLight position={[-4,3,5]} color="#fff1dc" intensity={2.2}/><ExplorerFill/>
  <group key={moon.name}><Suspense fallback={null}><MoonGlobe moon={moon}/></Suspense></group>
  <StudioCamera identity={moon.name+'-'+reset} withMoons={false}/>
 </Canvas>
}
