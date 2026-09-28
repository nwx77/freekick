import * as THREE from 'three';

// The stadium roof's shadow. Casting the whole stadium into the shadow map would cost
// ~1M extra triangles a frame, so instead each surface works out, in its shader, whether
// the path from it toward the sun passes under the roof: if so, it's in the roof's shade.
// The roof is a rounded-rectangle ring, so this is a few lines of maths per pixel.
export const roofUniforms = {
  uToBowl: { value: new THREE.Matrix4() }, // world → seating-bowl space (metres, centred)
  uSunDir: { value: new THREE.Vector3(0, 1, 0) }, // world direction toward the sun
  uRoofEdge: { value: new THREE.Vector3(54, 74.5, 25) }, // inner edge: half x, half z, corner radius
  uRoofY: { value: 28.5 }
};

// Shade isn't black: the sky still lights it, a little blue.
const SHADE = 'vec3(0.4, 0.44, 0.53)';

export const ROOF_GLSL = /* glsl */ `
  uniform mat4 uToBowl;
  uniform vec3 uSunDir;
  uniform vec3 uRoofEdge;
  uniform float uRoofY;
  vec3 roofShade(vec3 world) {
    vec3 p = (uToBowl * vec4(world, 1.0)).xyz;
    vec3 sun = normalize(mat3(uToBowl) * uSunDir);
    // Follow the ray toward the sun up to roof height and see where it comes out.
    float t = max(0.0, uRoofY - p.y) / max(sun.y, 0.05);
    vec2 q = p.xz + sun.xz * t;
    // Signed distance to the roof's inner edge: > 0 means the ray hits the roof (or the back
    // wall behind it), so the sun is blocked.
    vec2 d = abs(q) - uRoofEdge.xy + uRoofEdge.z;
    float dist = length(max(d, 0.0)) + min(max(d.x, d.y), 0.0) - uRoofEdge.z;
    float soft = 0.6 + t * 0.03; // penumbra widens with distance from the roof
    float lit = 1.0 - smoothstep(-soft, soft, dist);
    return mix(${SHADE}, vec3(1.0), lit);
  }
`;

/** Adds the roof shadow to a built-in lit material (standard, physical, including skinned and instanced). */
export function shadeMaterial(material) {
  if (material.userData.roofShaded) return material;
  material.userData.roofShaded = true;
  const previous = material.onBeforeCompile;
  material.onBeforeCompile = (shader, renderer) => {
    previous?.call(material, shader, renderer);
    Object.assign(shader.uniforms, roofUniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vRoofWorld;')
      .replace('#include <project_vertex>', `#include <project_vertex>
        vec4 roofWorld = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          roofWorld = instanceMatrix * roofWorld;
        #endif
        vRoofWorld = (modelMatrix * roofWorld).xyz;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vRoofWorld;\n${ROOF_GLSL}`)
      .replace('#include <opaque_fragment>', 'outgoingLight *= roofShade(vRoofWorld);\n#include <opaque_fragment>');
  };
  // Keep shader caching correct now that materials share this wrapper.
  const key = previous ? previous.toString() : '';
  material.customProgramCacheKey = () => `roof${key}`;
  material.needsUpdate = true;
  return material;
}
