import { useMemo, useRef } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { fragmentShader, vertexShader } from './opticalShader';
import { useReducedMotion } from '../lib/useReducedMotion';

function FieldPlane({ reduced }: { reduced: boolean }) {
  const matRef = useRef<THREE.ShaderMaterial>(null);
  const { size } = useThree();
  const target = useRef(new THREE.Vector2(0.5, 0.5));
  const eased = useRef(new THREE.Vector2(0.5, 0.5));

  const uniforms = useMemo(
    () => ({
      uTime: { value: 0 },
      uResolution: { value: new THREE.Vector2(size.width, size.height) },
      uMouse: { value: new THREE.Vector2(0.5, 0.5) },
      uIntensity: { value: 1.0 },
      uScrollFade: { value: 1.0 },
    }),
    // built once; size synced each frame
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  useFrame((state, delta) => {
    const mat = matRef.current;
    if (!mat) return;
    mat.uniforms.uResolution.value.set(size.width, size.height);

    target.current.set((state.pointer.x + 1) / 2, (state.pointer.y + 1) / 2);
    eased.current.lerp(target.current, reduced ? 1 : 0.045);
    mat.uniforms.uMouse.value.copy(eased.current);

    if (reduced) {
      mat.uniforms.uTime.value = 24.0; // pleasant fixed frame
      mat.uniforms.uIntensity.value = 0.85;
    } else {
      mat.uniforms.uTime.value += delta;
    }

    const fade = 1 - Math.min(window.scrollY / (window.innerHeight * 1.15), 0.82);
    mat.uniforms.uScrollFade.value += (fade - mat.uniforms.uScrollFade.value) * 0.1;
  });

  return (
    <mesh>
      <planeGeometry args={[2, 2]} />
      <shaderMaterial
        ref={matRef}
        vertexShader={vertexShader}
        fragmentShader={fragmentShader}
        uniforms={uniforms}
        depthTest={false}
        depthWrite={false}
      />
    </mesh>
  );
}

export function OpticalField() {
  const reduced = useReducedMotion();

  return (
    <div className="optical-bg" aria-hidden="true">
      <div className="optical-bg__fallback" />
      <Canvas
        gl={{ antialias: false, alpha: false, powerPreference: 'high-performance' }}
        dpr={[1, 1.75]}
        frameloop={reduced ? 'demand' : 'always'}
        camera={{ position: [0, 0, 1] }}
      >
        <FieldPlane reduced={reduced} />
      </Canvas>
    </div>
  );
}
