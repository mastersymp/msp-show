// The parts of three.js (MIT, https://threejs.org) the 3D stage view uses.
// Rebuild renderer/vendor/three.min.js (three 0.187.0) with:
//   npm i --no-save three@0.187.0 esbuild
//   npx esbuild tools/three-entry.js --bundle --minify --format=esm --outfile=renderer/vendor/three.min.js
export {
  WebGLRenderer, Scene, PerspectiveCamera, Color, AmbientLight, HemisphereLight, SpotLight, Object3D, Group,
  Mesh, MeshStandardMaterial, MeshBasicMaterial, ShaderMaterial, SpriteMaterial, Sprite, LineBasicMaterial, LineDashedMaterial, Line,
  PlaneGeometry, BoxGeometry, CylinderGeometry, SphereGeometry, RingGeometry, BufferGeometry, Float32BufferAttribute,
  Vector2, Vector3, Quaternion, Raycaster, Plane, CanvasTexture, Texture, SRGBColorSpace,
  AdditiveBlending, DoubleSide, FrontSide, MathUtils, PCFSoftShadowMap,
} from 'three';
