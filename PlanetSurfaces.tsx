import { useEffect, useMemo, useRef, type ReactNode } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import { useTexture } from '@react-three/drei'
import * as THREE from 'three'
import type { Body } from './data'

const ultraMaps = new Set(['Sun','Earth','Mars','Jupiter','Saturn'])

// Switch geometric detail by projected size. Small bodies do not need the
// tessellation used in the close-up explorer.
export function AdaptiveSphere({radius,flatten,children}:{radius:number;flatten:number;children:ReactNode}) {
 const mesh=useRef<THREE.Mesh>(null)
 const center=useMemo(()=>new THREE.Vector3(),[])
 const levels=useMemo(()=>[24,48,96].map(n=>new THREE.SphereGeometry(radius,n,Math.round(n*2/3))),[radius])
 useEffect(()=>()=>levels.forEach(g=>g.dispose()),[levels])
 useFrame(({camera,size})=>{
  if(!mesh.current)return
  mesh.current.getWorldPosition(center)
  const distance=Math.max(.01,camera.position.distanceTo(center))
  const pixels=radius*size.height*camera.projectionMatrix.elements[5]/distance
  const geometry=levels[pixels>150?2:pixels>35?1:0]
  if(mesh.current.geometry!==geometry)mesh.current.geometry=geometry
 })
 return <mesh ref={mesh} geometry={levels[1]} scale={[1,flatten,1]}>{children}</mesh>
}

function EarthSurface({map,studio}:{map:THREE.Texture;studio:boolean}) {
 const [normal,roughness,night]=useTexture([
  '/textures/earth-normal.jpg','/textures/planets/earth-roughness.webp','/textures/earth-night.jpg'
 ])
 const shader=useMemo<THREE.MeshPhysicalMaterial['onBeforeCompile']>(()=>program=>{
  program.uniforms.nightTexture={value:night}
  program.uniforms.earthLight={value:new THREE.Vector3(...(studio?[-4,3,5] as const:[0,0,0] as const))}
  program.vertexShader=program.vertexShader
   .replace('#include <common>','#include <common>\nvarying vec3 earthPosition; varying vec3 earthNormal;')
   .replace('#include <begin_vertex>','#include <begin_vertex>\nearthPosition=(modelMatrix*vec4(position,1.0)).xyz; earthNormal=normalize(mat3(modelMatrix)*normal);')
  program.fragmentShader=program.fragmentShader
   .replace('#include <common>','#include <common>\nuniform sampler2D nightTexture; uniform vec3 earthLight; varying vec3 earthPosition; varying vec3 earthNormal;')
   .replace('#include <emissivemap_fragment>',`#include <emissivemap_fragment>
    float daylight=dot(normalize(earthNormal),normalize(earthLight-earthPosition));
    totalEmissiveRadiance+=texture2D(nightTexture,vMapUv).rgb*(1.0-smoothstep(-0.16,0.10,daylight))*0.65;`)
 },[night,studio])
 useMemo(()=>{night.colorSpace=THREE.SRGBColorSpace;normal.anisotropy=map.anisotropy},[night,normal,map])
 return <meshPhysicalMaterial map={map} normalMap={normal} normalScale={new THREE.Vector2(.3,.3)}
  roughnessMap={roughness} roughness={1} metalness={0} ior={1.33} onBeforeCompile={shader}/>
}

function RockySurface({map,name}:{map:THREE.Texture;name:string}) {
 const normal=useTexture(`/textures/planets/${name.toLowerCase()}-normal.webp`)
 return <meshStandardMaterial map={map} normalMap={normal} normalScale={new THREE.Vector2(.24,.24)} roughness={.92}/>
}

function SaturnSurface({map,radius,studio}:{map:THREE.Texture;radius:number;studio:boolean}) {
 const shader=useMemo<THREE.MeshStandardMaterial['onBeforeCompile']>(()=>program=>{
  program.uniforms.ringRadius={value:radius}
  program.uniforms.ringStudio={value:studio?1:0}
  program.vertexShader=program.vertexShader
   .replace('#include <common>','#include <common>\nvarying vec3 ringLocal; varying vec3 ringLight; uniform float ringStudio;')
   .replace('#include <begin_vertex>',`#include <begin_vertex>
    ringLocal=position;
    vec3 worldPos=(modelMatrix*vec4(position,1.0)).xyz;
    vec3 lightWorld=ringStudio>0.5?vec3(-4.0,3.0,5.0):-worldPos;
    ringLight=normalize((inverse(modelMatrix)*vec4(lightWorld,0.0)).xyz);`)
  program.fragmentShader=program.fragmentShader
   .replace('#include <common>','#include <common>\nvarying vec3 ringLocal; varying vec3 ringLight; uniform float ringRadius;')
   .replace('#include <map_fragment>',`#include <map_fragment>
    float tRing=-ringLocal.y/(abs(ringLight.y)<0.001?0.001:ringLight.y);
    vec3 hit=ringLocal+ringLight*tRing;
    float r=length(hit.xz)/ringRadius;
    float band=smoothstep(1.27,1.31,r)*(1.0-smoothstep(2.22,2.26,r));
    band*=mix(1.0,0.2,smoothstep(1.82,1.86,r)*(1.0-smoothstep(1.91,1.95,r)));
    diffuseColor.rgb*=1.0-0.38*band*step(0.0,tRing);`)
 },[radius,studio])
 return <meshStandardMaterial map={map} roughness={.88} onBeforeCompile={shader}/>
}

function SolarSurface({map,paused}:{map:THREE.Texture;paused:boolean}) {
 const material=useRef<THREE.ShaderMaterial>(null)
 const uniforms=useMemo(()=>({uMap:{value:map},uTime:{value:0}}),[map])
 useFrame((_,dt)=>{if(!paused)uniforms.uTime.value+=Math.min(dt,.1)})
 return <shaderMaterial ref={material} uniforms={uniforms} toneMapped={false}
  vertexShader={`
   varying vec2 vUv; varying vec3 vNormal; varying vec3 vView;
   void main(){
    vec4 p=modelViewMatrix*vec4(position,1.0);
    vUv=uv; vNormal=normalize(normalMatrix*normal); vView=normalize(-p.xyz);
    gl_Position=projectionMatrix*p;
   }`}
  fragmentShader={`
   uniform sampler2D uMap; uniform float uTime;
   varying vec2 vUv; varying vec3 vNormal; varying vec3 vView;
   void main(){
    vec2 uv=vUv;
    uv.x+=0.0009*sin(uv.y*55.0+uTime*0.24);
    vec3 base=texture2D(uMap,uv).rgb;
    vec3 flow=texture2D(uMap,uv+vec2(0.0015*sin(uTime*0.16),0.001*cos(uTime*0.19))).rgb;
    vec3 plasma=mix(base,flow,0.18);
    float mu=max(0.0,dot(normalize(vNormal),normalize(vView)));
    float limb=mix(0.60,1.0,pow(mu,0.55));
    float hot=smoothstep(0.50,0.94,max(plasma.r,max(plasma.g,plasma.b)));
    gl_FragColor=vec4(plasma*limb*(1.12+0.32*hot),1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
   }`}/>
}

export function SolarProminences({radius,studio,paused}:{radius:number;studio:boolean;paused:boolean}) {
 const group=useRef<THREE.Group>(null)
 const elapsed=useRef(0)
 const arcs=useMemo(()=>Array.from({length:studio?8:3},(_,i)=>{
  const lon=i*2.39996, lat=Math.sin(i*3.7)*.52
  const points=Array.from({length:17},(_,j)=>{
   const t=j/16, a=lon+(t-.5)*(.15+(i%3)*.055), b=lat+.045*Math.sin(Math.PI*t)
   const r=radius*(1.002+(.025+(i%3)*.012)*Math.sin(Math.PI*t))
   return new THREE.Vector3(r*Math.cos(b)*Math.cos(a),r*Math.sin(b),r*Math.cos(b)*Math.sin(a))
  })
  const curve=new THREE.CatmullRomCurve3(points)
  return [new THREE.TubeGeometry(curve,20,radius*.004,5,false),new THREE.TubeGeometry(curve,20,radius*.013,5,false)]
 }),[radius,studio])
 useEffect(()=>()=>arcs.flat().forEach(g=>g.dispose()),[arcs])
 useFrame((_,dt)=>{
  if(!paused)elapsed.current+=Math.min(dt,.1)
  group.current?.children.forEach((arc,i)=>{
   const phase=(elapsed.current/(7+i%4)+i*.271)%1
   const life=THREE.MathUtils.smoothstep(phase,0,.22)*(1-THREE.MathUtils.smoothstep(phase,.48,.82))
   arc.children.forEach((mesh,j)=>{
    const material=(mesh as THREE.Mesh).material as THREE.MeshBasicMaterial
    material.opacity=life*(j===0?.68:.14)
   })
  })
 })
 return <group ref={group}>{arcs.map(([core,halo],i)=><group key={i}>
  <mesh geometry={core}><meshBasicMaterial color="#ffb25b" transparent opacity={.68} blending={THREE.AdditiveBlending} depthWrite={false} toneMapped={false}/></mesh>
  <mesh geometry={halo}><meshBasicMaterial color="#ff6b20" transparent opacity={.14} blending={THREE.AdditiveBlending} depthWrite={false} toneMapped={false}/></mesh>
 </group>)}</group>
}

export function PlanetSurface({body,studio,paused,radius}:{body:Body;studio:boolean;paused:boolean;radius:number}) {
 const {gl}=useThree()
 const ultra=studio&&ultraMaps.has(body.name)&&window.innerWidth>=1200&&gl.capabilities.maxTextureSize>=4096
 const quality=ultra?'ultra':studio?'detail':'overview'
 const map=useTexture(`/textures/planets/${body.name.toLowerCase()}-${quality}.webp`)
 useMemo(()=>{
  map.colorSpace=THREE.SRGBColorSpace;map.wrapS=THREE.RepeatWrapping
  map.anisotropy=Math.min(8,gl.capabilities.getMaxAnisotropy())
 },[map,gl])
 if(body.name==='Sun')return <SolarSurface map={map} paused={paused}/>
 if(body.name==='Earth')return <EarthSurface map={map} studio={studio}/>
 if(body.name==='Mercury'||body.name==='Mars')return <RockySurface map={map} name={body.name}/>
 if(body.name==='Saturn')return <SaturnSurface map={map} radius={radius} studio={studio}/>
 return <meshStandardMaterial map={map} roughness={body.type==='Terrestrial planet'?.92:.86} metalness={0}/>
}
