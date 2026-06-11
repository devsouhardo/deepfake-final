// Forensic Lens background.
// Obsidian base + thin drifting interference contour lines (two circular
// wavefronts + a planar tilt = an interferometer reading), tinted aqua with a
// mint/periwinkle chromatic fringe so the lines read as dispersed light through
// a lens. The pointer warps the field inward like a magnifier. Luminance is
// kept very low: only the line-work glows, everything else sinks to obsidian.

export const vertexShader = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

export const fragmentShader = /* glsl */ `
  precision highp float;
  varying vec2 vUv;

  uniform float uTime;
  uniform vec2 uResolution;
  uniform vec2 uMouse;       // 0..1, eased
  uniform float uIntensity;
  uniform float uScrollFade;

  float hash(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }
  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    float a = hash(i);
    float b = hash(i + vec2(1.0, 0.0));
    float c = hash(i + vec2(0.0, 1.0));
    float d = hash(i + vec2(1.0, 1.0));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
  }
  float fbm(vec2 p) {
    float v = 0.0, amp = 0.5;
    mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
    for (int i = 0; i < 4; i++) {
      v += amp * noise(p);
      p = rot * p * 2.03;
      amp *= 0.5;
    }
    return v;
  }

  // interference field
  float field(vec2 p, float t) {
    float f = 0.0;
    f += sin(length(p - vec2(0.62, 0.35)) * 9.0 - t * 0.6);
    f += sin(length(p + vec2(0.78, 0.55)) * 8.0 + t * 0.5);
    f += sin(p.x * 2.1 + p.y * 1.25 + t * 0.32) * 0.6;
    return f * 0.4;
  }

  void main() {
    vec2 uv = vUv;
    vec2 p = (uv - 0.5);
    p.x *= uResolution.x / uResolution.y;

    float t = uTime;

    vec2 m = (uMouse - 0.5);
    m.x *= uResolution.x / uResolution.y;

    // gentle domain warp for organic drift
    float w = fbm(p * 0.9 + t * 0.05) - 0.5;
    vec2 pw = p + w * 0.22;

    // pointer lens: pull the field inward near the cursor (magnify)
    vec2 toM = pw - m;
    float dm = dot(toM, toM);
    pw -= toM * 0.3 * exp(-dm * 3.2);

    float f = field(pw, t);

    // Uniform, thin contour lines via the field's analytic gradient (finite
    // differences) — so line width is constant in pixels regardless of how
    // steep the field is. Reads as a precise interferometer, never neon ribbon.
    float scale = 2.4;
    float fc = f * scale;
    float e = 0.0018;
    float gx = field(pw + vec2(e, 0.0), t) * scale - fc;
    float gy = field(pw + vec2(0.0, e), t) * scale - fc;
    float grad = length(vec2(gx, gy)) / e;          // |grad fc| in p-units
    float ppl = uResolution.y / max(grad, 0.0001);  // pixels per fc-unit

    // chromatic dispersion: offset the iso-value per channel
    float dr = abs(fract(fc + 0.02) - 0.5);
    float dgr = abs(fract(fc) - 0.5);
    float db = abs(fract(fc - 0.02) - 0.5);
    float lr = 1.0 - smoothstep(0.0, 1.7, dr * ppl);
    float lg = 1.0 - smoothstep(0.0, 1.7, dgr * ppl);
    float lb = 1.0 - smoothstep(0.0, 1.7, db * ppl);

    // aqua-dominant lines with a restrained mint/peri fringe
    vec3 col = vec3(0.24, 0.97, 1.0) * lg * 0.7;
    col += vec3(0.28, 0.92, 0.78) * lr * 0.32; // mint
    col += vec3(0.5, 0.55, 1.0) * lb * 0.32;   // periwinkle

    // faint broad haze so the field is never dead, concentrated mid-frame
    float haze = smoothstep(1.1, 0.0, length(p)) * 0.032;
    col += vec3(0.16, 0.5, 0.62) * haze;

    // live lens bloom around the pointer
    float bloom = exp(-dm * 5.5) * 0.1;
    col += vec3(0.24, 0.86, 0.95) * bloom;

    // obsidian base
    vec3 base = vec3(0.052, 0.063, 0.097);
    vec3 finalCol = base + col * uIntensity;

    // vignette into obsidian
    float vig = smoothstep(1.45, 0.25, length(p));
    finalCol *= mix(0.62, 1.0, vig);

    finalCol *= uScrollFade;

    // dither to kill banding
    float dither = (hash(uv * uResolution + t) - 0.5) / 220.0;
    finalCol += dither;

    gl_FragColor = vec4(finalCol, 1.0);
  }
`;
