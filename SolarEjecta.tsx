import { useEffect, useMemo } from 'react'
import { useFrame } from '@react-three/fiber'
import * as THREE from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'

// Nested, curved tubes approximate the density of material leaving the corona.
// The shader fades the tube edges and advects turbulence along each plume.
function makeEjecta(radius:number,studio:boolean) {
 const pieces:THREE.BufferGeometry[]=[]
 const count=studio?8:6
 for(let i=0;i<count;i++){
  const y=1-2*(i+.5)/count, a=i*2.399963
  const radial=new THREE.Vector3(Math.sqrt(1-y*y)*Math.cos(a),y,Math.sqrt(1-y*y)*Math.sin(a))
  const tangent=new THREE.Vector3().crossVectors(radial,new THREE.Vector3(0,1,0)).normalize()
  const side=new THREE.Vector3().crossVectors(radial,tangent).normalize()
  const length=.11+(i%4)*.035, bend=(i%2?1:-1)*(.045+(i%3)*.015)
  const points=Array.from({length:9},(_,j)=>{
   const t=j/8
   return radial.clone().multiplyScalar(radius*(.985+length*t))
    .addScaledVector(tangent,radius*bend*t*t)
    .addScaledVector(side,radius*.06*Math.sin(Math.PI*t)*t)
  })
  const curve=new THREE.CatmullRomCurve3(points)
  for(const layer of [.40,.66,.92]){
   const segments=40, sides=12
   const geometry=new THREE.TubeGeometry(curve,segments,1,sides,false)
   const position=geometry.getAttribute('position'), uv=geometry.getAttribute('uv')
   const center=new THREE.Vector3(), vertex=new THREE.Vector3()
   const seed=new Float32Array(position.count), layers=new Float32Array(position.count)
   for(let j=0;j<position.count;j++){
    const t=uv.getX(j)
    curve.getPointAt(t,center)
    const taper=1-THREE.MathUtils.smoothstep(t,.72,1)
    const width=radius*(.006+.035*Math.sin(Math.PI*t)**.8)*Math.max(.001,taper)*layer
    vertex.fromBufferAttribute(position,j).sub(center).multiplyScalar(width).add(center)
    position.setXYZ(j,vertex.x,vertex.y,vertex.z)
    seed[j]=i*3.71;layers[j]=layer
   }
   geometry.setAttribute('aSeed',new THREE.BufferAttribute(seed,1))
   geometry.setAttribute('aLayer',new THREE.BufferAttribute(layers,1))
   pieces.push(geometry)
  }
 }
 const merged=mergeGeometries(pieces)
 pieces.forEach(g=>g.dispose())
 merged.computeBoundingSphere()
 return merged
}

export function SolarEjecta({radius,studio,paused}:{radius:number;studio:boolean;paused:boolean}) {
 const geometry=useMemo(()=>makeEjecta(radius,studio),[radius,studio])
 const material=useMemo(()=>new THREE.ShaderMaterial({
  uniforms:{uTime:{value:0},uRadius:{value:radius}},transparent:true,depthWrite:false,
  blending:THREE.AdditiveBlending,toneMapped:false,
  vertexShader:`
   uniform float uTime; uniform float uRadius;
   attribute float aSeed; attribute float aLayer;
   varying vec2 vUv; varying float vSeed; varying float vLayer;
   varying vec3 vNormal; varying vec3 vView; varying vec3 vRadial; varying float vLife;
   void main(){
    float period=8.0+mod(aSeed,5.0);
    float phase=fract(uTime/period+aSeed*.173);
    vLife=smoothstep(.0,.22,phase)*(1.0-smoothstep(.42,.76,phase));
    vec3 radial=normalize(position);
    float height=length(position)-uRadius;
    vec3 animated=radial*(uRadius+height*mix(.12,1.0,vLife));
    vec4 p=modelViewMatrix*vec4(animated,1.0);
    vUv=uv; vSeed=aSeed; vLayer=aLayer;
    vNormal=normalize(normalMatrix*normal); vRadial=normalize(normalMatrix*position);
    vView=normalize(-p.xyz); gl_Position=projectionMatrix*p;
   }`,
  fragmentShader:`
   uniform float uTime;
   varying vec2 vUv; varying float vSeed; varying float vLayer;
   varying vec3 vNormal; varying vec3 vView; varying vec3 vRadial; varying float vLife;
   float hash(vec3 p){
    p=fract(p*0.1031); p+=dot(p,p.yzx+33.33);
    return fract((p.x+p.y)*p.z);
   }
   float noise(vec3 p){
    vec3 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f);
    return mix(mix(mix(hash(i),hash(i+vec3(1,0,0)),f.x),
                   mix(hash(i+vec3(0,1,0)),hash(i+vec3(1,1,0)),f.x),f.y),
               mix(mix(hash(i+vec3(0,0,1)),hash(i+vec3(1,0,1)),f.x),
                   mix(hash(i+vec3(0,1,1)),hash(i+vec3(1,1,1)),f.x),f.y),f.z);
   }
   void main(){
    float angle=vUv.y*6.2831853;
    vec3 p=vec3(vUv.x*5.5-uTime*.28,cos(angle)*2.4+vSeed,sin(angle)*2.4);
    float flow=noise(p)*.65+noise(p*2.07+7.1)*.25+noise(p*4.13)*.10;
    float facing=pow(max(0.0,dot(normalize(vNormal),normalize(vView))),1.7);
    float limb=1.0-smoothstep(.58,.97,abs(dot(normalize(vRadial),normalize(vView))));
    float ends=smoothstep(.0,.10,vUv.x)*(1.0-smoothstep(.60,1.0,vUv.x));
    float shell=mix(.42,.10,smoothstep(.46,1.18,vLayer));
    float strands=.68+.32*pow(.5+.5*sin(angle*7.0+vUv.x*5.0+flow*5.0),4.0);
    float density=smoothstep(.22,.75,flow)*facing*limb*ends*shell*strands*vLife;
    vec3 heat=vec3(1.0,.055+.24*flow,.002+.018*flow);
    gl_FragColor=vec4(heat*1.35,density);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
   }`
 }),[radius])
 useEffect(()=>()=>{geometry.dispose()},[geometry])
 useEffect(()=>()=>{material.dispose()},[material])
 useFrame((_,dt)=>{if(!paused)material.uniforms.uTime.value+=Math.min(dt,.1)})
 return <mesh geometry={geometry} material={material} raycast={()=>{}}/>
}
