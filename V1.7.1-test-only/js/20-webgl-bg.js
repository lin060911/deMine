/* ==========================================================================
 * 模块 20 · WebGL 动态背景引擎（js/20-webgl-bg.js）
 *
 * 职责：用 WebGL 绘制「丝绸」「隐现」「极光」「烟雾」「波纹」「月夜」六套
 *       页面背景，供 19-personalize.js 的个性定制背景使用。
 * 依赖：无（只使用 DOM / WebGL / matchMedia）。必须排在 19-personalize.js 之前。
 * 对外：window.RMShaderBG = { start, stop, resize, setPalette, isSupported,
 *       startPreview, stopPreview, resizePreview }。
 *       startPreview 使用独立于主背景的活动实例与状态缓存（键为 preview:<kind>），
 *       可在商店预览窗口里单独播放某个着色器而不打断当前页面背景。
 * 设计要点：
 *   1) 画布由调用方创建并传入，模块不持有页面布局；场景切换由 19 负责。
 *   2) 30fps 节流；页面隐藏时暂停绘制；prefers-reduced-motion 只画一帧。
 *   3) 颜色跟随主题：调用方传 3 个 hex（正常 / 偏低 / 偏高），为空则使用自带配色。
 *      颜色切换时逐帧插值，让配色平滑淡入。
 *   4) 丝绸的鼠标搅动与隐现的流速会随指针活动增强；
 *      波纹与月夜会定时落水、点击落水，烟雾/极光/波纹/月夜的低音强度也由指针活动驱动。
 * ========================================================================== */

(function initShaderBg() {
    'use strict';

    /* ---------- 1. 着色器源码 ---------- */

    var VERT = [
        'attribute vec2 aPos;',
        'varying vec2 vUv;',
        'void main() {',
        '    vUv = aPos * 0.5 + 0.5;',
        '    gl_Position = vec4(aPos, 0.0, 1.0);',
        '}'
    ].join('\n');

    var FRAG_HEAD = [
        '#ifdef GL_FRAGMENT_PRECISION_HIGH',
        'precision highp float;',
        '#else',
        'precision mediump float;',
        '#endif',
        'varying vec2 vUv;'
    ].join('\n');

    /* 烟雾 / 极光 / 波纹共用：场景噪声函数。 */
    var SCENE_NOISE = [
        'float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }',
        'float hash1(float n) { return hash(vec2(n * 1.37, 17.0 - n * 0.61)); }',
        'float noise(vec2 p) {',
        '    vec2 i = floor(p);',
        '    vec2 f = fract(p);',
        '    vec2 u = f * f * (3.0 - 2.0 * f);',
        '    float a = hash(i);',
        '    float b = hash(i + vec2(1.0, 0.0));',
        '    float c = hash(i + vec2(0.0, 1.0));',
        '    float d = hash(i + vec2(1.0, 1.0));',
        '    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);',
        '}',
        'float fbm(vec2 p) {',
        '    float v = 0.0;',
        '    float amp = 0.5;',
        '    for (int i = 0; i < 5; i++) {',
        '        v += amp * noise(p);',
        '        p = p * 2.03 + vec2(1.7, 9.2);',
        '        amp *= 0.5;',
        '    }',
        '    return v;',
        '}',
        'vec3 screen(vec3 c, vec3 light) { return 1.0 - (1.0 - c) * (1.0 - min(light, vec3(1.0))); }',
        'float grain(vec2 pos) { return (hash(pos * 1.31 + vec2(0.7, 3.3)) - 0.5) * 0.008; }'
    ].join('\n');

    /* 隐现：6 色网格 + 4×4 Bayer 抖动像素光带。 */
    var LATENT_FRAG = [
        '#ifdef GL_FRAGMENT_PRECISION_HIGH',
        'precision highp float;',
        '#else',
        'precision mediump float;',
        '#endif',
        'varying vec2 vUv;',
        'uniform vec2 uRes;',
        'uniform float uTime;',
        'uniform float uMeshTime;',
        'uniform float uMeshZoom;',
        'uniform float uDistortion;',
        'uniform float uSwirl;',
        'uniform float uSat;',
        'uniform float uBri;',
        'uniform float uPx;',
        'uniform float uScale;',
        'uniform float uGrainZoom;',
        'uniform float uOpacity;',
        'uniform float uOver;',
        'uniform vec4 uBg;',
        'uniform vec4 uBack;',
        'uniform vec4 uFront;',
        'uniform vec4 uC0;',
        'uniform vec4 uC1;',
        'uniform vec4 uC2;',
        'uniform vec4 uC3;',
        'uniform vec4 uC4;',
        'uniform vec4 uC5;',

        'vec3 meshAt(vec2 p, vec2 size) {',
        '    vec2 q = (p - 0.5 * size) / uMeshZoom;',
        '    vec2 uv = vec2(q.x, -q.y) / min(size.x, size.y) + 0.5;',
        '    float t = 0.5 * (uMeshTime + 41.5);',
        '    float rad = smoothstep(0.0, 1.0, length(uv - 0.5));',
        '    float ce = 1.0 - rad;',
        '    for (int i = 1; i <= 2; i++) {',
        '        float fi = float(i);',
        '        uv.x += uDistortion * ce / fi * sin(t + fi * 0.4 * smoothstep(0.0, 1.0, uv.y)) * cos(0.2 * t + fi * 2.4 * smoothstep(0.0, 1.0, uv.y));',
        '        uv.y += uDistortion * ce / fi * cos(t + fi * 2.0 * smoothstep(0.0, 1.0, uv.x));',
        '    }',
        '    float a = -3.0 * uSwirl * rad;',
        '    vec2 d = uv - 0.5;',
        '    vec2 ur = vec2(cos(a) * d.x - sin(a) * d.y, sin(a) * d.x + cos(a) * d.y) + 0.5;',
        '    vec3 col = vec3(0.0);',
        '    float tw = 0.0;',
        '    vec2 at;',
        '    float w;',
        '    at = 0.5 + 0.5 * vec2(sin(t * 0.6), cos(t * 1.05));',
        '    w = 1.0 / (pow(length(ur - at), 3.5) + 0.001); col += uC0.rgb * w; tw += w;',
        '    at = 0.5 + 0.5 * vec2(sin(t * 0.9 + 0.37), cos(t * 1.3 + 0.555));',
        '    w = 1.0 / (pow(length(ur - at), 3.5) + 0.001); col += uC1.rgb * w; tw += w;',
        '    at = 0.5 + 0.5 * vec2(sin(t * 1.2 + 0.74), cos(t * 1.55 + 1.11));',
        '    w = 1.0 / (pow(length(ur - at), 3.5) + 0.001); col += uC2.rgb * w; tw += w;',
        '    at = 0.5 + 0.5 * vec2(sin(t * 0.6 + 1.11), cos(t * 0.8 + 1.665));',
        '    w = 1.0 / (pow(length(ur - at), 3.5) + 0.001); col += uC3.rgb * w; tw += w;',
        '    at = 0.5 + 0.5 * vec2(sin(t * 0.9 + 1.48), cos(t * 1.05 + 2.22));',
        '    w = 1.0 / (pow(length(ur - at), 3.5) + 0.001); col += uC4.rgb * w; tw += w;',
        '    at = 0.5 + 0.5 * vec2(sin(t * 1.2 + 1.85), cos(t * 1.3 + 2.775));',
        '    w = 1.0 / (pow(length(ur - at), 3.5) + 0.001); col += uC5.rgb * w; tw += w;',
        '    col /= tw;',
        '    float l = dot(col, vec3(0.2126, 0.7152, 0.0722));',
        '    return clamp(mix(vec3(l), col, uSat) * uBri, 0.0, 1.0);',
        '}',

        'float warpAt(vec2 cell) {',
        '    vec2 su = (cell / uGrainZoom / 0.6 + 0.5) * 0.003;',
        '    float t = 0.5 * uTime;',
        '    for (int i = 1; i < 6; i++) {',
        '        float fi = float(i);',
        '        su.x += 0.6 / fi * cos(fi * 2.5 * su.y + t);',
        '        su.y += 0.6 / fi * cos(fi * 1.5 * su.x + t);',
        '    }',
        '    float sh = 0.15 / max(0.001, abs(sin(t - su.y - su.x)));',
        '    return smoothstep(0.02, 1.0, sh);',
        '}',

        'float bayer2(vec2 p) {',
        '    p = floor(p);',
        '    return mod(2.0 * p.x + 3.0 * p.y, 4.0);',
        '}',

        'float bayer4(vec2 c) {',
        '    vec2 q = mod(c, 4.0);',
        '    vec2 lo = mod(q, 2.0);',
        '    vec2 hi = floor(q / 2.0);',
        '    return (4.0 * bayer2(lo) + bayer2(hi)) / 16.0;',
        '}',

        'vec3 softLight(vec3 b, vec3 s) {',
        '    vec3 d = mix(((16.0 * b - 12.0) * b + 4.0) * b, sqrt(b), step(vec3(0.25), b));',
        '    return mix(b - (1.0 - 2.0 * s) * b * (1.0 - b), b + (2.0 * s - 1.0) * (d - b), step(vec3(0.5), s));',
        '}',

        'void main() {',
        '    vec2 size = uRes;',
        '    vec2 pos = vec2(vUv.x, 1.0 - vUv.y) * size;',
        '    vec3 col = meshAt(pos, size);',
        '    float px = max(0.5, uPx * uScale);',
        '    px = max(1.0, floor(px + 0.5));',
        '    vec2 g = (pos - 0.5 * size) / px;',
        '    vec2 cell = (floor(g) + 0.5) * px / uScale;',
        '    float res = step(0.5, warpAt(vec2(cell.x, -cell.y)) + bayer4(floor(g)) - 0.5);',
        '    vec3 band = mix(uBack.rgb, uFront.rgb, res);',
        '    col = mix(col, softLight(col, band), uOpacity);',
        '    col = mix(col, uBg.rgb, uOver);',
        '    gl_FragColor = vec4(col, 1.0);',
        '}'
    ].join('\n');

    /* 丝绸：梯度噪声折叠 + 有限差分法线高光。
     * 不使用 OES_standard_derivatives，以兼容所有 WebGL1 环境。 */
    var SILK_FRAG = [
        '#ifdef GL_FRAGMENT_PRECISION_HIGH',
        'precision highp float;',
        '#else',
        'precision mediump float;',
        '#endif',
        'varying vec2 vUv;',
        'uniform vec2 uRes;',
        'uniform float uTime;',
        'uniform float uBass;',
        'uniform float uHigh;',
        'uniform vec4 uDeep;',
        'uniform vec4 uC1;',
        'uniform vec4 uC2;',
        'uniform vec4 uC3;',
        'uniform vec4 uC4;',
        'uniform vec4 uPointer;',
        'uniform vec2 uPull;',

        'float hash(vec2 p) {',
        '    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);',
        '}',

        'vec2 slope(vec2 p) {',
        '    vec2 q = vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)));',
        '    return -1.0 + 2.0 * fract(sin(q) * 43758.5453);',
        '}',

        'float wave(vec2 p) {',
        '    vec2 i = floor(p);',
        '    vec2 f = fract(p);',
        '    vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);',
        '    float a = dot(slope(i), f);',
        '    float b = dot(slope(i + vec2(1.0, 0.0)), f - vec2(1.0, 0.0));',
        '    float c = dot(slope(i + vec2(0.0, 1.0)), f - vec2(0.0, 1.0));',
        '    float d = dot(slope(i + vec2(1.0, 1.0)), f - vec2(1.0, 1.0));',
        '    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);',
        '}',

        'float folds(vec2 p) {',
        '    float v = 0.0;',
        '    float amp = 0.5;',
        '    for (int i = 0; i < 4; i++) {',
        '        v += amp * wave(p);',
        '        p = vec2(0.8 * p.x + 0.6 * p.y, -0.6 * p.x + 0.8 * p.y) * 2.03 + 11.7;',
        '        amp *= 0.5;',
        '    }',
        '    return v;',
        '}',

        'vec2 strands(vec2 p) {',
        '    vec2 d = p - uPointer.xy;',
        '    float g = exp(-dot(d, d) * 7.0) * uPointer.z;',
        '    p += vec2(-d.y, d.x) * g * 0.9 + uPull * g * 0.35;',
        '    return vec2(0.878 * p.x + 0.479 * p.y, -0.479 * p.x + 0.878 * p.y) * vec2(0.26, 0.9);',
        '}',

        'float band(float x, float sharp) {',
        '    return pow(0.5 + 0.5 * sin(x), sharp);',
        '}',

        'void main() {',
        '    vec2 size = uRes;',
        '    vec2 pos = vec2(vUv.x, 1.0 - vUv.y) * size;',
        '    float px = 1.0 / size.y;',
        '    vec2 p = vec2(pos.x - 0.5 * size.x, 0.5 * size.y - pos.y) * px;',
        '    float t = uTime;',
        '    vec2 s = strands(p);',
        '    vec2 q = vec2(folds(s * 1.1 + vec2(0.0, t * 0.11)), folds(s * 1.1 + vec2(4.7, 1.9 - t * 0.09)));',
        '    vec2 sr = s * 1.2 + q * 1.5;',
        '    vec2 r = vec2(folds(sr + vec2(1.7, 9.2) + t * 0.06), folds(sr + vec2(8.3, 2.8) - t * 0.05));',
        '    float f = folds(s + r * 1.7 + vec2(t * 0.03, 0.0));',
        '    float ph = f * 1.5 + r.x * 0.8 + q.y * 0.4;',
        '    float m1 = smoothstep(-0.22, 0.14, q.x);',
        '    float m2 = smoothstep(-0.16, 0.2, q.y);',
        '    float m3 = smoothstep(-0.1, 0.22, r.y);',
        '    float m4 = smoothstep(0.0, 0.26, r.x - q.x);',
        '    float swell = 0.92 + 0.14 * uBass;',
        '    vec3 c = uDeep.rgb;',
        '    c = mix(c, uC1.rgb, band(ph * 6.0, 2.6) * m1 * 0.92 * swell);',
        '    c = mix(c, uC2.rgb, band(ph * 5.0 + 2.1, 3.4) * m2 * 0.85 * swell);',
        '    c = mix(c, uC3.rgb, band(ph * 9.0 + 4.0, 8.0) * m3 * 0.8 * swell);',
        '    c = mix(c, uC4.rgb, band(ph * 15.0 + 1.0, 18.0) * m4 * 0.9);',
        '    float fx = folds(strands(p + vec2(px, 0.0)) + r * 1.7 + vec2(t * 0.03, 0.0));',
        '    float fy = folds(strands(p + vec2(0.0, px)) + r * 1.7 + vec2(t * 0.03, 0.0));',
        '    vec2 gr = vec2((fx - f) * 1.5, (fy - f) * 1.5) * size.y * 0.045;',
        '    vec3 n = normalize(vec3(-gr.x, -gr.y, 1.0));',
        '    float lit = dot(n, normalize(vec3(0.35, 0.55, 0.76)));',
        '    c *= 0.7 + 0.42 * lit;',
        '    float spec = pow(max(dot(n, normalize(vec3(0.2, 0.4, 0.9))), 0.0), 40.0);',
        '    c += spec * 0.1 * (1.0 + 0.8 * uHigh) * (0.5 + uC4.rgb);',
        '    vec2 vc = pos / size - 0.5;',
        '    c *= 1.0 - 0.3 * dot(vc, vc);',
        '    c += (hash(pos * 1.31 + vec2(0.7, 3.3)) - 0.5) * 0.008;',
        '    gl_FragColor = vec4(clamp(c, 0.0, 1.0), 1.0);',
        '}'
    ].join('\n');

    /* 烟雾：5 octave fbm + 域扭曲 + 上升浮尘。 */
    var FOG_FRAG = [
        FRAG_HEAD,
        'uniform vec2 uRes;',
        'uniform float uTime;',
        'uniform float uBass;',
        'uniform vec4 uDeep;',
        'uniform vec4 uFog;',
        SCENE_NOISE,
        'void main() {',
        '    vec2 size = uRes;',
        '    vec2 pos = vec2(vUv.x, 1.0 - vUv.y) * size;',
        '    vec2 uv = pos / size;',
        '    vec2 p = pos / size.y * 2.4;',
        '    float t = uTime;',
        '    vec2 rise = vec2(0.0, t * 0.1);',
        '    vec2 q = vec2(fbm(p + rise + vec2(0.0, t * 0.04)), fbm(p + rise + vec2(5.2, 1.3) - vec2(t * 0.05, 0.0)));',
        '    float f = fbm(p + rise + 0.9 * q);',
        '    float bank = fbm(p * 0.45 + rise * 0.6 + vec2(3.7, 0.0));',
        '    float cloud = smoothstep(0.3 - 0.06 * uBass, 0.78, f) * (0.45 + 0.75 * smoothstep(0.3, 0.65, bank));',
        '    float m = smoothstep(-0.1, 0.4, uv.y) * (1.0 - 0.5 * smoothstep(0.65, 1.0, uv.y));',
        '    vec3 c = mix(uDeep.rgb, uFog.rgb, min(cloud * m * (0.85 + 0.35 * uBass), 1.0));',
        '    float g = length((uv - vec2(0.5, 0.42)) * vec2(1.0, 1.25));',
        '    c *= 1.08 - 0.45 * smoothstep(0.2, 0.85, g);',
        '    float cell = size.y / 22.0;',
        '    vec2 sp = (pos + vec2(0.0, t * cell * 0.9)) / cell;',
        '    vec2 id = floor(sp);',
        '    float h = hash(id + vec2(3.1, 7.7));',
        '    if (h > 0.93) {',
        '        vec2 at = vec2(hash(id + vec2(1.3, 2.9)), hash(id + vec2(8.1, 4.3))) * 0.8 + 0.1;',
        '        float d = length((fract(sp) - at) * cell) / max(cell * 0.05, 0.7);',
        '        float glint = 0.5 + 0.5 * sin(t * (1.5 + 2.0 * h) + h * 40.0);',
        '        c += vec3(0.75, 0.82, 1.0) * exp(-d * d) * glint * (0.25 + 0.3 * m);',
        '    }',
        '    gl_FragColor = vec4(c, 1.0);',
        '}'
    ].join('\n');

    /* 极光：幕布噪声 + 湖面倒影 + 顶部星空（Dense 0.75 / Horizon 0.8）。 */
    var AURORA_FRAG = [
        FRAG_HEAD,
        'uniform vec2 uRes;',
        'uniform float uTime;',
        'uniform float uBass;',
        'uniform vec4 uDeep;',
        'uniform vec4 uA;',
        'uniform vec4 uB;',
        'uniform vec4 uC;',
        SCENE_NOISE,
        'const float horizon = 0.8;',

        'vec3 curtain(float x, float y, float t, float n) {',
        '    float xs = x * (1.0 + 0.6 * n) + n * 3.7;',
        '    float w1 = xs * 1.7 + t * 0.15 + n * 2.1;',
        '    float w2 = xs * 3.9 - t * 0.23 + n * 4.7;',
        '    float u = xs + 0.2 * sin(w1) + 0.08 * sin(w2);',
        '    float press = 1.0 / (0.35 + abs(1.0 + 0.34 * cos(w1) + 0.312 * cos(w2)));',
        '    float hem = 0.52 - 0.25 * n + 0.085 * sin(xs * 0.8 + t * 0.1 + n) + 0.05 * sin(u * 2.3 - t * 0.18);',
        '    float d = hem - y;',
        '    if (d < -0.08) return vec3(0.0);',
        '    float fine = 0.6 * noise(vec2(u * 13.0, t * 0.3 + n * 7.0)) + 0.4 * noise(vec2(u * 31.0 + 4.0, t * 0.45));',
        '    float broad = noise(vec2(u * 4.0 + n * 11.0, t * 0.16));',
        '    float surge = smoothstep(0.3, 0.8, noise(vec2(u * 0.8 - t * 0.3, t * 0.06 + n * 3.0)));',
        '    float beat = smoothstep(0.35, 0.75, noise(vec2(u * 1.6 - t * 1.1, n * 5.0)));',
        '    float life = 0.3 + 0.7 * smoothstep(0.28, 0.62, noise(vec2(xs * 0.45 + 3.0 + n * 9.0, t * 0.045)));',
        '    float power = life * (0.55 + 0.7 * surge + 0.7 * uBass * beat);',
        '    float reach = (0.3 + 1.3 * broad * broad) * (0.7 + 0.5 * surge + 0.4 * uBass);',
        '    float up = max(d, 0.0);',
        '    float body = exp(-up * (2.7 + 2.6 * n) / reach);',
        '    float hot = exp(-up * 30.0);',
        '    float ray = 0.3 + 0.7 * smoothstep(0.25, 0.75, 0.5 * broad + 0.5 * fine);',
        '    float v = smoothstep(-0.08, 0.012, d) * (body * ray + 0.3 * hot * (0.55 + 0.45 * fine)) * press * power * (0.66 - 0.28 * n);',
        '    vec3 col = mix(uA.rgb, uB.rgb, smoothstep(0.02 * reach, 0.5 * reach, up));',
        '    col = mix(col, uC.rgb, 0.35 * hot);',
        '    return col * v;',
        '}',

        'float hill(float x) {',
        '    return horizon - 0.003 - 0.02 * noise(vec2(x * 1.4 + 3.0, 1.0)) - 0.007 * noise(vec2(x * 5.0, 7.0));',
        '}',

        'vec3 sky(float x, float y, float t) {',
        '    vec3 c = uDeep.rgb * (0.6 + 0.75 * y * y);',
        '    c += uA.rgb * 0.07 * smoothstep(0.4, horizon, y) * (0.7 + 0.6 * uBass);',
        '    c = screen(c, curtain(x, y, t, 1.0));',
        '    c = screen(c, curtain(x, y, t, 0.0));',
        '    return mix(c, uDeep.rgb * 0.4, smoothstep(0.0, 0.005, y - hill(x)));',
        '}',

        'vec3 starColor(float warm) {',
        '    return mix(vec3(0.76, 0.85, 1.0), vec3(1.0, 0.9, 0.76), smoothstep(0.35, 0.95, warm));',
        '}',
        'vec2 starLayer(vec2 pos, float cell, float seed, float dense, float rad) {',
        '    vec2 sp = pos / cell;',
        '    vec2 id = floor(sp) + vec2(seed, seed * 1.7);',
        '    float h = hash(id);',
        '    if (h > dense) return vec2(0.0);',
        '    vec2 at = vec2(hash(id + vec2(1.3, 2.9)), hash(id + vec2(8.1, 4.3))) * 0.7 + 0.15;',
        '    float bright = hash(id + vec2(5.7, 0.9));',
        '    float d = length((fract(sp) - at) * cell) / (rad * (0.75 + 0.5 * bright));',
        '    float glint = 0.72 + 0.28 * sin(uTime * (0.5 + 1.6 * bright) + h * 90.0);',
        '    return vec2(exp(-d * d * 1.4) * (0.25 + 0.75 * bright * bright) * glint, hash(id + vec2(2.2, 6.1)));',
        '}',
        'vec2 starFlare(vec2 pos, float cell, float seed, float dense) {',
        '    vec2 sp = pos / cell;',
        '    vec2 id = floor(sp) + vec2(seed, seed * 1.7);',
        '    float h = hash(id);',
        '    if (h > dense) return vec2(0.0);',
        '    vec2 at = vec2(hash(id + vec2(1.3, 2.9)), hash(id + vec2(8.1, 4.3))) * 0.6 + 0.2;',
        '    float bright = hash(id + vec2(5.7, 0.9));',
        '    vec2 rel = (fract(sp) - at) * cell;',
        '    float d = length(rel);',
        '    float glint = 0.8 + 0.2 * sin(uTime * (0.4 + 1.1 * bright) + h * 90.0);',
        '    float v = exp(-d * d * 0.55) + (0.1 + 0.08 * uBass) * exp(-d * 0.22);',
        '    float spike = exp(-abs(rel.x) * 0.16) * exp(-rel.y * rel.y * 1.1) + exp(-abs(rel.y) * 0.16) * exp(-rel.x * rel.x * 1.1);',
        '    v += 0.28 * spike * smoothstep(0.45, 0.9, bright) * glint;',
        '    return vec2(v * (0.6 + 0.4 * bright) * glint, hash(id + vec2(2.2, 6.1)));',
        '}',

        'void main() {',
        '    vec2 size = uRes;',
        '    vec2 pos = vec2(vUv.x, 1.0 - vUv.y) * size;',
        '    vec2 uv = pos / size;',
        '    float x = uv.x * size.x / size.y;',
        '    float t = uTime;',
        '    vec3 c = vec3(0.0);',
        '    if (uv.y < horizon) {',
        '        c = sky(x, uv.y, t);',
        '    } else {',
        '        float depth = (uv.y - horizon) / (1.0 - horizon);',
        '        float wob = noise(vec2(x * 16.0, uv.y * 90.0 - t * 0.5)) - 0.5;',
        '        c = sky(x + 0.01 * wob * depth, horizon - (uv.y - horizon) * 2.3 - 0.035 * wob * (0.3 + depth), t);',
        '        c = c * (0.85 - 0.35 * depth) + uDeep.rgb * 0.06;',
        '        c += uA.rgb * 0.05 * smoothstep(0.7, 0.9, noise(vec2(x * 9.0, uv.y * 160.0 + t * 0.4))) * (1.0 - depth);',
        '    }',
        '    c += grain(pos);',
        '    vec2 turn = vec2(t * 0.35, t * 0.09);',
        '    vec2 sa = starLayer(pos + turn, 44.0, 1.0, 0.225, 0.8);',
        '    vec2 sb = starLayer(pos + turn * 1.3, 96.0, 5.0, 0.225, 1.1);',
        '    vec2 sf = starFlare(pos + turn * 1.6, 230.0, 9.0, 0.315);',
        '    vec3 light = starColor(sa.y) * sa.x * 0.75 + starColor(sb.y) * sb.x + mix(starColor(sf.y), uC.rgb, 0.15) * sf.x;',
        '    light *= (1.0 - smoothstep(horizon - 0.25, horizon - 0.02, uv.y)) * (1.0 - 0.3 * uv.y);',
        '    c = screen(c, min(light, vec3(1.0)) * 0.85);',
        '    gl_FragColor = vec4(clamp(c, 0.0, 1.0), 1.0);',
        '}'
    ].join('\n');

    /* 波纹：泳池水色 + 焦散光网 + 水滴环纹 + 闪光 + 叶子，合成单次绘制。 */
    var RIPPLE_FRAG = [
        FRAG_HEAD,
        'uniform vec2 uRes;',
        'uniform float uTime;',
        'uniform float uBass;',
        'uniform vec4 uDeep;',
        'uniform vec4 uA;',
        'uniform vec4 uB;',
        'uniform vec4 uC;',
        'uniform vec4 uDrops[8];',
        'uniform vec4 uLeaves[6];',
        SCENE_NOISE,
        'const float life = 3.4;',

        'float reach(float age) { return 0.34 * (1.0 - exp(-0.7 * age)); }',
        'vec2 dropAt(vec4 dr, float aspect) { return vec2(dr.x * aspect, 0.08 + 0.84 * dr.y); }',
        'vec2 leaf(vec2 p, vec4 lf, float aspect, float soft) {',
        '    if (lf.w <= 0.0) return vec2(0.0);',
        '    vec2 rel = p - vec2(lf.x * aspect, lf.y);',
        '    vec2 l = vec2(rel.x * cos(lf.z) + rel.y * sin(lf.z), rel.y * cos(lf.z) - rel.x * sin(lf.z)) / lf.w;',
        '    float wide = 0.34 * (1.0 - l.x * l.x);',
        '    return vec2(smoothstep(0.0, soft / lf.w, wide - abs(l.y)), l.y / 0.34);',
        '}',
        'vec2 spot(vec2 g, float t) {',
        '    vec2 h = vec2(hash(g), hash(g + vec2(17.3, 5.1)));',
        '    return 0.5 + 0.36 * sin(t * 0.45 + 6.2831853 * h);',
        '}',
        'float net(vec2 x, float t) {',
        '    vec2 n = floor(x);',
        '    vec2 f = fract(x);',
        '    vec2 mg = vec2(0.0);',
        '    vec2 mr = vec2(0.0);',
        '    float md = 8.0;',
        '    for (int j = 0; j < 3; j++) {',
        '        for (int i = 0; i < 3; i++) {',
        '            vec2 g = vec2(float(i) - 1.0, float(j) - 1.0);',
        '            vec2 r = g + spot(n + g, t) - f;',
        '            float d = dot(r, r);',
        '            if (d < md) { md = d; mr = r; mg = g; }',
        '        }',
        '    }',
        '    md = 8.0;',
        '    for (int j = 0; j < 3; j++) {',
        '        for (int i = 0; i < 3; i++) {',
        '            vec2 g = mg + vec2(float(i) - 1.0, float(j) - 1.0);',
        '            vec2 r = g + spot(n + g, t) - f;',
        '            if (dot(mr - r, mr - r) > 0.00001) md = min(md, dot(0.5 * (mr + r), normalize(r - mr)));',
        '        }',
        '    }',
        '    return md;',
        '}',

        'void main() {',
        '    vec2 size = uRes;',
        '    vec2 pos = vec2(vUv.x, 1.0 - vUv.y) * size;',
        '    vec2 uv = pos / size;',
        '    float aspect = size.x / size.y;',
        '    vec2 p = vec2(uv.x * aspect, uv.y);',
        '    float t = uTime;',

        '    vec2 bend = vec2(0.0);',
        '    float wash = 0.0;',
        '    for (int i = 0; i < 8; i++) {',
        '        vec4 dr = uDrops[i];',
        '        float age = t - dr.z;',
        '        if (dr.w > 0.0 && age > 0.0 && age < life) {',
        '            vec2 off = p - dropAt(dr, aspect);',
        '            float d = length(off);',
        '            float u = d - reach(age);',
        '            float env = exp(-u * u / 0.0012) * dr.w * (1.0 - age / life);',
        '            bend += off / max(d, 0.0001) * (sin(u * 110.0) * env * 0.012);',
        '            wash += env * smoothstep(0.0, 0.3, age);',
        '        }',
        '    }',
        '    float v = 0.5 + 0.25 * sin(p.x * 3.1 + t * 0.07 + 1.3 * sin(p.y * 2.3 - t * 0.05)) + 0.25 * sin(p.y * 3.7 - t * 0.06 + 1.1 * sin(p.x * 2.9 + t * 0.04));',
        '    v += 0.3 * (0.5 - 0.5 * (uv.x + uv.y)) + 0.05 * uBass;',
        '    float e = 2.2 / size.y;',
        '    vec3 water = uDeep.rgb;',
        '    water = mix(water, uA.rgb, smoothstep(-e, e, v - 0.56));',
        '    water = mix(water, uB.rgb, smoothstep(-e, e, v - 0.8));',
        '    water = mix(water, uB.rgb, min(0.3 * wash, 0.4));',
        '    for (int n = 0; n < 6; n++) {',
        '        vec2 lf = leaf(p + bend - vec2(0.012, 0.018), uLeaves[n], aspect, 5.0 / size.y);',
        '        water = mix(water, uDeep.rgb * 0.76, 0.5 * lf.x);',
        '    }',
        '    water += grain(pos);',

        '    float thick = max(1.0, size.y / 820.0);',
        '    vec3 col = vec3(0.0);',
        '    float al = 0.0;',
        '    float ring = 0.0;',
        '    vec2 ringBend = vec2(0.0);',
        '    for (int i = 0; i < 8; i++) {',
        '        vec4 dr = uDrops[i];',
        '        float age = t - dr.z;',
        '        if (dr.w > 0.0 && age > 0.0 && age < life) {',
        '            vec2 off = p - dropAt(dr, aspect);',
        '            float d = length(off);',
        '            float r = reach(age);',
        '            float u = d - r;',
        '            ringBend += off / max(d, 0.0001) * (sin(u * 110.0) * exp(-u * u / 0.0012) * dr.w * (1.0 - age / life) * 0.012);',
        '            float left = 1.0 - age / life;',
        '            float fade = min(dr.w * 1.2, 1.0) * pow(left, 1.5);',
        '            float w = thick * (1.9 - 1.1 * age / life);',
        '            for (int k = 0; k < 3; k++) {',
        '                float n = float(k);',
        '                float rr = r * (1.0 - 0.28 * n);',
        '                float far = abs(d - rr) * size.y;',
        '                float wk = w * (1.0 - 0.22 * n);',
        '                float show = smoothstep(0.012, 0.03, rr) * (1.0 - 0.33 * n);',
        '                ring = max(ring, (1.0 - smoothstep(wk - 0.7, wk + 0.7, far)) * fade * show);',
        '            }',
        '        }',
        '    }',
        '    vec2 sway = vec2(sin(p.y * 6.3 + t * 0.31) + 0.45 * sin(p.y * 15.0 + p.x * 4.0 - t * 0.42), cos(p.x * 5.7 - t * 0.27) + 0.45 * cos(p.x * 14.0 + p.y * 5.0 + t * 0.37));',
        '    vec2 q = (p + ringBend + 0.04 * sway) * 3.6;',
        '    float netDist = net(q, t) / 3.6 * size.y;',
        '    float netW = 0.0022 * size.y * (0.75 + 0.6 * smoothstep(-0.6, 0.8, sin(q.x * 1.3 + q.y * 0.9 + t * 0.2)));',
        '    float web = (1.0 - smoothstep(netW - 0.7, netW + 0.7, netDist)) * (0.36 + 0.3 * uBass);',
        '    col = uC.rgb * web;',
        '    al = web;',
        '    col = col * (1.0 - ring) + uC.rgb * ring;',
        '    al = al * (1.0 - ring) + ring;',

        '    float cell = size.y / 3.3;',
        '    vec2 sp = pos / cell;',
        '    vec2 id = floor(sp);',
        '    float h = hash(id + vec2(3.7, 9.1));',
        '    if (h < 0.62) {',
        '        float h2 = hash(id + vec2(8.3, 1.9));',
        '        vec2 at = vec2(hash(id + vec2(1.3, 2.9)), hash(id + vec2(6.1, 4.3))) * 0.6 + 0.2;',
        '        float tw = pow(max(sin(t * (0.5 + 0.7 * h2) + h * 60.0), 0.0), 5.0);',
        '        float rad = (0.015 + 0.016 * h2) * size.y * (0.4 + 0.6 * tw) * (0.9 + 0.3 * uBass);',
        '        vec2 rel = abs((fract(sp) - at) * cell) / rad;',
        '        float star = pow(rel.x, 0.55) + pow(rel.y, 0.55);',
        '        float m = (1.0 - smoothstep(0.9, 1.0, star)) * smoothstep(0.0, 0.25, tw);',
        '        col = col * (1.0 - m) + vec3(1.0) * m;',
        '        al = al * (1.0 - m) + m;',
        '    }',

        '    for (int k = 0; k < 6; k++) {',
        '        vec2 lf = leaf(p, uLeaves[k], aspect, 1.4 / size.y);',
        '        if (lf.x > 0.0) {',
        '            vec3 green = mix(vec3(0.62, 0.82, 0.36), vec3(0.8, 0.92, 0.46), step(0.0, lf.y));',
        '            green = mix(vec3(0.5, 0.72, 0.3), green, smoothstep(0.03, 0.09, abs(lf.y)));',
        '            col = col * (1.0 - lf.x) + green * lf.x;',
        '            al = al * (1.0 - lf.x) + lf.x;',
        '        }',
        '    }',
        '    vec3 outC = water * (1.0 - al) + col;',
        '    gl_FragColor = vec4(clamp(outC, 0.0, 1.0), 1.0);',
        '}'
    ].join('\n');

    /* 月夜：夜空、薄云、月亮、远山、雾、水面倒影、涟漪、星空，
     * 移植自 Cloudy backdrop_moon.go 与 starsOverSource。
     * 星空参数：Dense 1、Horizon 0.27、月亮 (0.6, 0.215, 0.028)。 */
    var MOON_FRAG = [
        FRAG_HEAD,
        'uniform vec2 uRes;',
        'uniform float uTime;',
        'uniform float uBass;',
        'uniform vec4 uDeep;',
        'uniform vec4 uA;',
        'uniform vec4 uB;',
        'uniform vec4 uC;',
        'uniform vec4 uDrops[8];',
        SCENE_NOISE,
        'const float horizon = 0.32;',
        'const float life = 4.5;',
        'const float moonAt = 0.6;',
        'const float moonUp = 0.105;',
        'const float moonR = 0.028;',

        'vec2 plane(float x, float y) {',
        '    float z = 1.0 / (y - horizon + 0.2);',
        '    return vec2(x * z * 0.45, z);',
        '}',
        'float peak(float x) { return 1.0 - abs(sin(x)); }',

        'vec3 sky(float x, float up, float mx, float t, float soft) {',
        '    vec3 c = uDeep.rgb * (0.42 + 1.0 * exp(-max(up, 0.0) * 3.4));',
        '    vec2 rel = vec2(x - mx, up - moonUp);',
        '    float d = length(rel);',
        '    float veil = smoothstep(0.4, 0.82, fbm(vec2(x * 1.9 + t * 0.012, up * 9.0) + vec2(3.1, 0.7)));',
        '    float wide = 1.0 / (1.0 + d * d * 10.0);',
        '    float near = exp(-d * 7.5);',
        '    c += uA.rgb * wide * (0.24 + 0.1 * uBass);',
        '    c += mix(uA.rgb, uB.rgb, 0.6) * near * (0.26 + 0.12 * uBass);',
        '    c += mix(uB.rgb, uC.rgb, 0.5) * 0.2 * exp(-d * 24.0);',
        '    c += mix(uA.rgb, uB.rgb, 0.5) * veil * (0.025 + 0.2 * near + 0.09 * wide);',
        '    vec3 face = mix(uB.rgb, uC.rgb, 0.75);',
        '    float disc = (1.0 - smoothstep(moonR - 0.008, moonR + 0.005, d)) * (1.0 - soft);',
        '    if (disc > 0.0) {',
        '        float seas = noise(rel * 42.0 + vec2(4.3, 1.9)) + 0.5 * noise(rel * 95.0 + vec2(1.1, 7.7)) - 0.75;',
        '        c = mix(c, max(face * (0.93 - 0.16 * d * d / (moonR * moonR) + 0.13 * seas), c * (1.12 + 0.13 * seas)), disc * (0.97 - 0.3 * veil));',
        '    }',
        '    c += face * 0.8 * exp(-d * d * 330.0) * soft;',
        '    float under = 1.0 / (1.0 + (x - mx) * (x - mx) * 5.0);',
        '    float far = (0.02 + 0.1 * (0.5 * peak(x * 1.3 + 0.4) + 0.32 * peak(x * 2.9 + 2.0) + 0.18 * (0.5 + 0.5 * sin(x * 7.1 + 1.0)))) * (1.0 - 0.5 * exp(-(x - mx) * (x - mx) * 7.0));',
        '    c = mix(c, uDeep.rgb * 0.52 + uA.rgb * (0.02 + 0.07 * under), 0.85 * smoothstep(0.0, 0.009, far - up));',
        '    float nigh = 0.006 + 0.055 * (0.6 * peak(x * 2.3 + 5.0) + 0.4 * (0.5 + 0.5 * sin(x * 5.9 + 1.3))) * (0.3 + 0.7 * (0.5 + 0.5 * sin(x * 1.1 + 3.6)));',
        '    c = mix(c, uDeep.rgb * 0.3 + uA.rgb * 0.02 * under, 0.94 * smoothstep(0.0, 0.007, nigh - up));',
        '    float mist = exp(-abs(up) * 27.0) * (0.55 + 0.45 * noise(vec2(x * 2.2 + t * 0.02, 1.7)));',
        '    c = mix(c, uDeep.rgb * 0.75 + uA.rgb * 0.05 + uB.rgb * (0.13 + 0.27 * under), 0.78 * mist);',
        '    return c;',
        '}',

        'vec2 turnDir(vec2 p) {',
        '    float a = hash(p) * 6.2831853;',
        '    return vec2(cos(a), sin(a));',
        '}',
        'float wave(vec2 p) {',
        '    vec2 i = floor(p);',
        '    vec2 f = fract(p);',
        '    vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);',
        '    float a = dot(turnDir(i), f);',
        '    float b = dot(turnDir(i + vec2(1.0, 0.0)), f - vec2(1.0, 0.0));',
        '    float c = dot(turnDir(i + vec2(0.0, 1.0)), f - vec2(0.0, 1.0));',
        '    float d = dot(turnDir(i + vec2(1.0, 1.0)), f - vec2(1.0, 1.0));',
        '    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);',
        '}',
        'vec2 swell(vec2 pl, float t, float px) {',
        '    float z2 = pl.y * pl.y;',
        '    float f1 = smoothstep(1.5, 4.5, 0.085 * px / z2);',
        '    float f2 = smoothstep(1.5, 4.5, 0.039 * px / z2);',
        '    float f3 = smoothstep(1.5, 4.5, 0.019 * px / z2);',
        '    vec2 pa = vec2(0.906 * pl.x + 0.423 * pl.y, -0.423 * pl.x + 0.906 * pl.y);',
        '    vec2 pb = vec2(0.94 * pl.x - 0.342 * pl.y, 0.342 * pl.x + 0.94 * pl.y);',
        '    float away = 1.3 * f1 * (wave(pa * vec2(6.2, 20.0) + vec2(t * 0.1, t * 0.3)) + wave(pb * vec2(5.4, 23.0) + vec2(40.0 - t * 0.08, -t * 0.26)));',
        '    away += 0.8 * f2 * (wave(pb * vec2(14.0, 44.0) + vec2(t * 0.16, t * 0.5)) + wave(pa * vec2(12.0, 51.0) + vec2(17.0 - t * 0.13, -t * 0.44)));',
        '    away += 0.5 * f3 * (wave(pa * vec2(30.0, 90.0) + vec2(t * 0.2, t * 0.8)) + wave(pb * vec2(27.0, 101.0) + vec2(9.0 - t * 0.2, -t * 0.7)));',
        '    float across = 1.5 * f1 * wave(pb * vec2(7.0, 17.0) + vec2(71.0 + t * 0.09, t * 0.2)) + 1.0 * f2 * wave(pa * vec2(15.0, 40.0) + vec2(53.0 - t * 0.12, -t * 0.4)) + 0.6 * f3 * wave(pb * vec2(31.0, 83.0) + vec2(23.0 + t * 0.2, t * 0.6));',
        '    float gust = 0.55 + 0.9 * noise(pl * vec2(2.6, 1.1) + vec2(t * 0.05, 3.0));',
        '    return vec2(across, away) * gust;',
        '}',

        'vec3 starColor(float warm) {',
        '    return mix(vec3(0.76, 0.85, 1.0), vec3(1.0, 0.9, 0.76), smoothstep(0.35, 0.95, warm));',
        '}',
        'vec2 starLayer(vec2 pos, float cell, float seed, float dense, float rad) {',
        '    vec2 sp = pos / cell;',
        '    vec2 id = floor(sp) + vec2(seed, seed * 1.7);',
        '    float h = hash(id);',
        '    if (h > dense) return vec2(0.0);',
        '    vec2 at = vec2(hash(id + vec2(1.3, 2.9)), hash(id + vec2(8.1, 4.3))) * 0.7 + 0.15;',
        '    float bright = hash(id + vec2(5.7, 0.9));',
        '    float d = length((fract(sp) - at) * cell) / (rad * (0.75 + 0.5 * bright));',
        '    float glint = 0.72 + 0.28 * sin(uTime * (0.5 + 1.6 * bright) + h * 90.0);',
        '    return vec2(exp(-d * d * 1.4) * (0.25 + 0.75 * bright * bright) * glint, hash(id + vec2(2.2, 6.1)));',
        '}',
        'vec2 starFlare(vec2 pos, float cell, float seed, float dense) {',
        '    vec2 sp = pos / cell;',
        '    vec2 id = floor(sp) + vec2(seed, seed * 1.7);',
        '    float h = hash(id);',
        '    if (h > dense) return vec2(0.0);',
        '    vec2 at = vec2(hash(id + vec2(1.3, 2.9)), hash(id + vec2(8.1, 4.3))) * 0.6 + 0.2;',
        '    float bright = hash(id + vec2(5.7, 0.9));',
        '    vec2 rel = (fract(sp) - at) * cell;',
        '    float d = length(rel);',
        '    float glint = 0.8 + 0.2 * sin(uTime * (0.4 + 1.1 * bright) + h * 90.0);',
        '    float v = exp(-d * d * 0.55) + (0.1 + 0.08 * uBass) * exp(-d * 0.22);',
        '    float spike = exp(-abs(rel.x) * 0.16) * exp(-rel.y * rel.y * 1.1) + exp(-abs(rel.y) * 0.16) * exp(-rel.x * rel.x * 1.1);',
        '    v += 0.28 * spike * smoothstep(0.45, 0.9, bright) * glint;',
        '    return vec2(v * (0.6 + 0.4 * bright) * glint, hash(id + vec2(2.2, 6.1)));',
        '}',

        'void main() {',
        '    vec2 size = uRes;',
        '    vec2 pos = vec2(vUv.x, 1.0 - vUv.y) * size;',
        '    vec2 uv = pos / size;',
        '    float aspect = size.x / size.y;',
        '    float x = uv.x * aspect;',
        '    float mx = moonAt * aspect;',
        '    float t = uTime;',
        '    vec3 c = vec3(0.0);',
        '    if (uv.y < horizon) {',
        '        c = sky(x, horizon - uv.y, mx, t, 0.0);',
        '    } else {',
        '        float below = uv.y - horizon;',
        '        float depth = below / (1.0 - horizon);',
        '        vec2 pl = plane(x - 0.5 * aspect, uv.y);',
        '        vec2 ring = vec2(0.0);',
        '        float splash = 0.0;',
        '        for (int i = 0; i < 8; i++) {',
        '            vec4 dr = uDrops[i];',
        '            float age = t - dr.z;',
        '            if (dr.w > 0.0 && age > 0.0 && age < life) {',
        '                vec2 off = pl - plane((dr.x - 0.5) * aspect, 0.5 + 0.46 * dr.y);',
        '                float d = length(off);',
        '                float r = 0.012 + 0.058 * age;',
        '                float u = d - r;',
        '                float k = (u + 0.036) / 0.052;',
        '                float left = 1.0 - age / life;',
        '                float amp = dr.w * smoothstep(0.0, 0.15, age) * pow(left, 1.3) / (1.0 + 3.0 * r);',
        '                ring += off / max(d, 0.0001) * (cos(u * 150.0) * exp(-k * k) * amp);',
        '                splash += exp(-d * d * 7000.0) * dr.w * (1.0 - smoothstep(0.0, 0.32, age));',
        '            }',
        '        }',
        '        ring *= smoothstep(1.5, 4.0, 0.042 * size.y / (pl.y * pl.y));',
        '        vec2 tilt = swell(pl, t, size.y) * (0.78 + 0.34 * uBass) + ring * 2.0;',
        '        float up = max(below * (1.0 + tilt.y), 0.002);',
        '        c = sky(x + tilt.x * (0.012 + 0.24 * below), up, mx, t, 1.0);',
        '        float hot = smoothstep(0.38, 0.72, max(c.r, max(c.g, c.b)));',
        '        c *= mix(0.88 - 0.46 * depth, 0.96, hot);',
        '        c += uDeep.rgb * 0.04;',
        '        c += mix(uA.rgb, uB.rgb, 0.6) * 0.07 * exp(-below * 9.0) * (0.4 + 0.9 * fbm(vec2(x * 1.6 + t * 0.016, below * 14.0) + vec2(1.3, 6.1)));',
        '        float lit = dot(ring, normalize(vec2((mx - x) * 0.7, 1.0)));',
        '        float path = 1.0 / (1.0 + (x - mx) * (x - mx) * 7.0);',
        '        c += mix(uA.rgb, uC.rgb, 0.55) * max(lit, 0.0) * (0.5 + 0.9 * path);',
        '        c *= 1.0 - 0.45 * clamp(-lit, 0.0, 1.0);',
        '        c += uC.rgb * 0.45 * min(splash, 1.0);',
        '    }',
        '    float g = length((uv - vec2(0.56, 0.36)) * vec2(1.0, 1.15));',
        '    c *= 1.05 - 0.4 * smoothstep(0.3, 1.0, g);',
        '    c += grain(pos);',
        '    vec2 starTurn = vec2(t * 0.35, t * 0.09);',
        '    vec2 sa = starLayer(pos + starTurn, 44.0, 1.0, 0.3, 0.8);',
        '    vec2 sb = starLayer(pos + starTurn * 1.3, 96.0, 5.0, 0.3, 1.1);',
        '    vec2 sf = starFlare(pos + starTurn * 1.6, 230.0, 9.0, 0.42);',
        '    vec3 light = starColor(sa.y) * sa.x * 0.75 + starColor(sb.y) * sb.x + mix(starColor(sf.y), uC.rgb, 0.15) * sf.x;',
        '    light *= (1.0 - smoothstep(0.27 - 0.108, 0.27 - 0.02, uv.y)) * (1.0 - 0.3 * uv.y);',
        '    vec2 moonUV = vec2(0.6, 0.215);',
        '    light *= smoothstep(0.028, 0.14, length((uv - moonUV) * vec2(size.x / size.y, 1.0)));',
        '    c = screen(c, min(light, vec3(1.0)) * 0.85);',
        '    gl_FragColor = vec4(clamp(c, 0.0, 1.0), 1.0);',
        '}'
    ].join('\n');

    var UNIFORM_NAMES = {
        latent: [ 'uRes', 'uTime', 'uMeshTime', 'uMeshZoom', 'uDistortion', 'uSwirl', 'uSat', 'uBri', 'uPx', 'uScale', 'uGrainZoom', 'uOpacity', 'uOver', 'uBg', 'uBack', 'uFront', 'uC0', 'uC1', 'uC2', 'uC3', 'uC4', 'uC5' ],
        silk: [ 'uRes', 'uTime', 'uBass', 'uHigh', 'uDeep', 'uC1', 'uC2', 'uC3', 'uC4', 'uPointer', 'uPull' ],
        fog: [ 'uRes', 'uTime', 'uBass', 'uDeep', 'uFog' ],
        aurora: [ 'uRes', 'uTime', 'uBass', 'uDeep', 'uA', 'uB', 'uC' ],
        ripple: [ 'uRes', 'uTime', 'uBass', 'uDeep', 'uA', 'uB', 'uC', 'uDrops', 'uLeaves' ],
        moon: [ 'uRes', 'uTime', 'uBass', 'uDeep', 'uA', 'uB', 'uC', 'uDrops' ]
    };

    var FRAG_SOURCES = {
        latent: LATENT_FRAG,
        silk: SILK_FRAG,
        fog: FOG_FRAG,
        aurora: AURORA_FRAG,
        ripple: RIPPLE_FRAG,
        moon: MOON_FRAG
    };

    /* ---------- 2. 颜色工具与配色映射 ---------- */

    /* 自带配色（关闭主题色变化时使用）：ground 在首位，后面是 4 个辅助色。 */
    var OWN_COLORS = {
        latent: [ '#2846d8', '#6d5dfc', '#16a6c9', '#c084fc', '#f59e0b' ],
        silk: [ '#0f5f6b', '#e2a33b', '#e879a5', '#3aa5d9', '#f6e7c1' ]
    };

    /* 单色场景（烟雾 / 极光 / 波纹）关闭主题色变化时用的基准色。 */
    var OWN_TINTS = {
        fog: '#5b6ee1',
        aurora: '#32d28c',
        ripple: '#28acc7',
        moon: '#4070e6'
    };

    function rgbOf(hex) {
        var s = String(hex || '#000000').replace('#', '').trim();
        if (s.length === 3) s = s[0] + s[0] + s[1] + s[1] + s[2] + s[2];
        var r = parseInt(s.slice(0, 2), 16);
        var g = parseInt(s.slice(2, 4), 16);
        var b = parseInt(s.slice(4, 6), 16);
        if (!isFinite(r)) r = 0;
        if (!isFinite(g)) g = 0;
        if (!isFinite(b)) b = 0;
        return [ r / 255, g / 255, b / 255 ];
    }

    function rgbToHsv(r, g, b) {
        var max = Math.max(r, g, b), min = Math.min(r, g, b);
        var d = max - min, h = 0, s = max > 0 ? d / max : 0;
        if (d > 0) {
            if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
            else if (max === g) h = ((b - r) / d + 2) * 60;
            else h = ((r - g) / d + 4) * 60;
        }
        return [ h, s, max ];
    }

    function hsvToRgb(h, s, v) {
        h = ((h % 360) + 360) % 360;
        var c = v * s;
        var x = c * (1 - Math.abs((h / 60) % 2 - 1));
        var m = v - c;
        var r = 0, g = 0, b = 0;
        if (h < 60) { r = c; g = x; }
        else if (h < 120) { r = x; g = c; }
        else if (h < 180) { g = c; b = x; }
        else if (h < 240) { g = x; b = c; }
        else if (h < 300) { r = x; b = c; }
        else { r = c; b = x; }
        return [ Math.min(1, r + m), Math.min(1, g + m), Math.min(1, b + m) ];
    }

    function mixRgb(a, b, t) {
        return [ a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t ];
    }

    function lumaOf(c) {
        return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    }

    function turnHue(h, d) {
        h += d;
        while (h < 0) h += 360;
        while (h >= 360) h -= 360;
        return h;
    }

    /* 保持色相与饱和度，只把整体明度缩放到 lum。 */
    function scaleToLum(c, lum) {
        var k = lum / Math.max(lumaOf(c), 1e-3);
        return [ Math.min(1, c[0] * k), Math.min(1, c[1] * k), Math.min(1, c[2] * k) ];
    }

    /* 把任意颜色调到指定明度，保留色相并略微加浓。 */
    function toneColor(rgb, lum) {
        var hsv = rgbToHsv(rgb[0], rgb[1], rgb[2]);
        var s = hsv[1];
        if (s > 0.12) s = Math.min(Math.max(s * 1.15, 0.3), 0.8);
        else s = 0;
        var full = hsvToRgb(hsv[0], s, 1);
        var k = lum / Math.max(lumaOf(full), 1e-3);
        return [ Math.min(1, full[0] * k), Math.min(1, full[1] * k), Math.min(1, full[2] * k) ];
    }

    /* 主题色（地块三态色系）转 5 色基础盘：[ground, more0..more3]。 */
    function baseColors(theme, kind) {
        var out = [];
        if (theme && theme.length >= 3) {
            var a = rgbOf(theme[0]), b = rgbOf(theme[1]), c = rgbOf(theme[2]);
            var ab = mixRgb(a, b, 0.5);
            out = [ a, b, c, mixRgb(b, c, 0.5), mixRgb(ab, c, 0.35) ];
        } else {
            var own = OWN_COLORS[kind];
            for (var i = 0; i < own.length; i++) out.push(rgbOf(own[i]));
        }
        while (out.length < 5) out.push(out[out.length - 1].slice(0));
        return out;
    }

    /* 隐现配色：[bg, back, front, mesh0..mesh5]，与着色器 uniform 顺序一致。 */
    function latentColors(theme) {
        var base = baseColors(theme, 'latent');
        var ground = base[0];
        var more = base.slice(1, 5);
        var tones = [ 0.30, 0.22, 0.34, 0.18 ];
        var mesh = [];
        for (var i = 0; i < 4; i++) mesh.push(toneColor(more[i], tones[i]));
        mesh.push(toneColor(ground, 0.10));
        mesh.push(toneColor(mixRgb(more[2], [ 1, 1, 1 ], 0.2), 0.40));
        var vivid = more[0], vs = -1;
        for (var j = 0; j < more.length; j++) {
            var hsv = rgbToHsv(more[j][0], more[j][1], more[j][2]);
            if (hsv[1] >= 0.3) { vivid = more[j]; vs = hsv[1]; break; }
            if (hsv[1] > vs) { vivid = more[j]; vs = hsv[1]; }
        }
        var vh = rgbToHsv(vivid[0], vivid[1], vivid[2]);
        var front = vs < 0.12
            ? [ 180 / 255, 180 / 255, 180 / 255 ]
            : hsvToRgb(vh[0], Math.min(Math.max(vs, 0.45), 0.6), 0.72);
        return [ toneColor(ground, 0.05), toneColor(ground, 0.18), front ].concat(mesh);
    }

    /* 丝绸配色：[deep, c1, c2, c3, c4]。 */
    function silkColors(theme) {
        var base = baseColors(theme, 'silk');
        var ground = base[0];
        var more = base.slice(1, 5);
        var deep = toneColor(ground, 0.12);
        var cs = [ toneColor(more[0], 0.26), toneColor(more[1], 0.35), toneColor(more[2], 0.45) ];
        var lightest = 0;
        for (var i = 1; i < 4; i++) if (lumaOf(more[i]) > lumaOf(more[lightest])) lightest = i;
        cs.push(toneColor(mixRgb(more[lightest], [ 1, 1, 1 ], 0.35), 0.74));
        return [ deep ].concat(cs);
    }

    /* 单色场景取主题色：开启主题色变化时取色系里的「正常」色，否则用自带基准色。 */
    function tintFor(kind, theme) {
        if (theme && theme.length >= 3) return rgbOf(theme[0]);
        return rgbOf(OWN_TINTS[kind]);
    }

    /* 烟雾配色：[deep, fog]。 */
    function fogColors(theme) {
        var rgb = tintFor('fog', theme);
        var hsv = rgbToHsv(rgb[0], rgb[1], rgb[2]);
        var h = hsv[0], s = hsv[1];
        if (s > 0.12) s = Math.min(Math.max(s * 1.3, 0.6), 0.85);
        return [ hsvToRgb(h, s, 0.30), hsvToRgb(h, s * 0.6, 0.72) ];
    }

    /* 极光配色：[deep, A, B, C]。 */
    function auroraColors(theme) {
        var rgb = tintFor('aurora', theme);
        var hsv = rgbToHsv(rgb[0], rgb[1], rgb[2]);
        var h = hsv[0], s0 = hsv[1], s = s0;
        if (s > 0.12) s = Math.min(Math.max(s * 1.3, 0.6), 0.85);
        var deep = hsvToRgb(h, s * 0.9, 0.12);
        var a = hsvToRgb(h, s, 0.95);
        var b = hsvToRgb(turnHue(h, 28), s * 0.6, 0.85);
        var c = hsvToRgb(h, s * 0.25, 1);
        if (s0 <= 0.12) {
            var dark = [ 0, 0, 0 ];
            a = mixRgb(a, dark, 0.4);
            b = mixRgb(b, dark, 0.4);
            c = mixRgb(c, dark, 0.3);
        }
        return [ deep, a, b, c ];
    }

    /* 波纹配色：[deep, A, B, C]。 */
    function rippleColors(theme) {
        var rgb = tintFor('ripple', theme);
        var hsv = rgbToHsv(rgb[0], rgb[1], rgb[2]);
        var h = hsv[0], s = hsv[1];
        var sat = 0.8 - 0.36 * Math.max(0, Math.cos(h * Math.PI / 180));
        if (s <= 0.12) sat = 0;
        h = turnHue(h, 38 * Math.exp(-(h - 55) * (h - 55) / (28 * 28)));
        function tone(turn, k, lum) {
            return scaleToLum(hsvToRgb(turnHue(h, turn), sat * k, 1), lum);
        }
        return [ tone(0, 1, 0.41), tone(-3, 0.92, 0.49), tone(-6, 0.8, 0.58), hsvToRgb(h, 0.06, 1) ];
    }

    /* 月夜配色：[deep, A, B, C]。 */
    function moonColors(theme) {
        var rgb = tintFor('moon', theme);
        var hsv = rgbToHsv(rgb[0], rgb[1], rgb[2]);
        var h = hsv[0], s0 = hsv[1], s = s0;
        if (s > 0.12) s = Math.min(Math.max(s * 1.3, 0.6), 0.85);
        var deep = hsvToRgb(h, s * 0.9, 0.11);
        var a = hsvToRgb(h, s, 0.8);
        var b = hsvToRgb(turnHue(h, 18), s * 0.6, 0.9);
        var c = hsvToRgb(h, s * 0.2, 1);
        if (s0 <= 0.12) {
            var dark = [ 0, 0, 0 ];
            a = mixRgb(a, dark, 0.4);
            b = mixRgb(b, dark, 0.4);
            c = mixRgb(c, dark, 0.3);
        }
        return [ deep, a, b, c ];
    }

    function computeColors(kind, theme) {
        if (kind === 'latent') return latentColors(theme);
        if (kind === 'silk') return silkColors(theme);
        if (kind === 'fog') return fogColors(theme);
        if (kind === 'aurora') return auroraColors(theme);
        if (kind === 'ripple') return rippleColors(theme);
        return moonColors(theme);
    }

    function copyColors(colors) {
        var out = [];
        for (var i = 0; i < colors.length; i++) out.push(colors[i].slice(0, 3));
        return out;
    }

    /* ---------- 3. WebGL 引擎 ---------- */

    var supported = (function () {
        try {
            var c = document.createElement('canvas');
            return !!(window.WebGLRenderingContext && (c.getContext('webgl') || c.getContext('experimental-webgl')));
        } catch (e) { return false; }
    })();

    var reduceMotion = false;
    try {
        reduceMotion = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch (e) { reduceMotion = false; }

    var states = {};
    var active = null;
    var rafId = 0;
    /* 商店预览实例：与主背景互斥但互不干扰，独立 rAF / 状态缓存 */
    var preview = null;
    var previewRafId = 0;
    var currentTheme = null;
    var activity = 0;
    var pointerInput = { x: 0, y: 0, ux: 0, uy: 0, in: false };
    var lastMouseX = null, lastMouseY = null;

    function warn(where, detail) {
        try { if (window.RM && RM.warn) RM.warn('webgl-bg:' + where, detail); } catch (e) {}
    }

    function compile(gl, type, source) {
        var sh = gl.createShader(type);
        if (!sh) return null;
        gl.shaderSource(sh, source);
        gl.compileShader(sh);
        if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
            warn('compile', gl.getShaderInfoLog(sh));
            gl.deleteShader(sh);
            return null;
        }
        return sh;
    }

    function createState(canvas, kind, cacheKey) {
        if (!supported) return null;
        var key = cacheKey || kind;
        if (states[key] && states[key].canvas === canvas) return states[key];
        var gl = null;
        try {
            gl = canvas.getContext('webgl', {
                alpha: false, antialias: false, depth: false, stencil: false,
                premultipliedAlpha: false, powerPreference: 'low-power'
            }) || canvas.getContext('experimental-webgl');
        } catch (e) { gl = null; }
        if (!gl) { warn('context', 'WebGL unavailable'); return null; }

        var vs = compile(gl, gl.VERTEX_SHADER, VERT);
        var fs = compile(gl, gl.FRAGMENT_SHADER, FRAG_SOURCES[kind]);
        if (!vs || !fs) return null;
        var prog = gl.createProgram();
        if (!prog) return null;
        gl.attachShader(prog, vs);
        gl.attachShader(prog, fs);
        gl.linkProgram(prog);
        if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
            warn('link', gl.getProgramInfoLog(prog));
            return null;
        }
        gl.useProgram(prog);
        var names = UNIFORM_NAMES[kind];
        var loc = {};
        for (var i = 0; i < names.length; i++) {
            var query = (names[i] === 'uDrops' || names[i] === 'uLeaves') ? names[i] + '[0]' : names[i];
            loc[names[i]] = gl.getUniformLocation(prog, query);
        }
        var buf = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, buf);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([ -1, -1, 1, -1, -1, 1, 1, 1 ]), gl.STATIC_DRAW);
        var aPos = gl.getAttribLocation(prog, 'aPos');
        gl.enableVertexAttribArray(aPos);
        gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);
        gl.disable(gl.DEPTH_TEST);
        gl.disable(gl.BLEND);
        gl.disable(gl.CULL_FACE);

        var st = {
            kind: kind, canvas: canvas, gl: gl, program: prog, loc: loc, buffer: buf,
            scale: 1, w: 0, h: 0, clock: 0, meshTime: 0, grainTime: 0, lastDraw: 0,
            colorsNow: null, targetColors: null,
            pointer: { x: 0, y: 0, vx: 0, vy: 0, force: 0, tx: 0, ty: 0, seen: false },
            drops: null, leaves: null, dropsPacked: null, leavesPacked: null,
            nextDropAt: 0, dropIndex: 0, rippleReady: false
        };
        states[key] = st;
        return st;
    }

    function resizeState(st) {
        var w = st.canvas.clientWidth || window.innerWidth || 1;
        var h = st.canvas.clientHeight || window.innerHeight || 1;
        var dpr = Math.min(window.devicePixelRatio || 1, 2);
        var scale = dpr;
        var maxPixels = 2400000;
        if (st.kind === 'fog' || st.kind === 'aurora' || st.kind === 'moon') {
            // 烟雾 / 极光 / 月夜按半尺寸画布绘制，再放大显示
            scale = dpr * 0.5;
            maxPixels = 1200000;
        } else if (st.kind === 'ripple') {
            scale = dpr * 0.85;
            maxPixels = 1600000;
        } else if (st.kind === 'latent') {
            maxPixels = 1800000;
        }
        var pixels = w * h * scale * scale;
        if (pixels > maxPixels) scale *= Math.sqrt(maxPixels / pixels);
        scale = Math.max(0.5, scale);
        var cw = Math.max(1, Math.round(w * scale));
        var ch = Math.max(1, Math.round(h * scale));
        if (st.canvas.width !== cw || st.canvas.height !== ch) {
            st.canvas.width = cw;
            st.canvas.height = ch;
        }
        st.scale = cw / w;
        st.w = w;
        st.h = h;
        st.gl.viewport(0, 0, cw, ch);
    }

    function setColor(gl, loc, c) {
        if (loc === null || loc === undefined) return;
        gl.uniform4f(loc, c[0], c[1], c[2], 1);
    }

    function drawState(st) {
        var gl = st.gl;
        var loc = st.loc;
        var colors = st.colorsNow;
        if (!colors) return;
        gl.useProgram(st.program);
        gl.bindBuffer(gl.ARRAY_BUFFER, st.buffer);
        gl.uniform2f(loc.uRes, st.canvas.width, st.canvas.height);
        var bass = Math.min(1, 0.08 + 0.6 * activity + 0.04 * Math.sin(st.clock * 0.27));
        if (st.kind === 'silk') {
            var p = st.pointer;
            gl.uniform1f(loc.uTime, st.clock);
            gl.uniform1f(loc.uBass, 0);
            gl.uniform1f(loc.uHigh, 0.3 + 0.45 * p.force);
            setColor(gl, loc.uDeep, colors[0]);
            setColor(gl, loc.uC1, colors[1]);
            setColor(gl, loc.uC2, colors[2]);
            setColor(gl, loc.uC3, colors[3]);
            setColor(gl, loc.uC4, colors[4]);
            gl.uniform4f(loc.uPointer, p.x, p.y, p.force, 0);
            gl.uniform2f(loc.uPull, p.vx, p.vy);
        } else if (st.kind === 'latent') {
            var power = 0.12 + 0.2 * activity + 0.05 * Math.sin(st.clock * 0.37);
            var mid = 0.18 + 0.25 * activity + 0.06 * Math.sin(st.clock * 0.29 + 1.3);
            gl.uniform1f(loc.uTime, st.grainTime);
            gl.uniform1f(loc.uMeshTime, st.meshTime);
            gl.uniform1f(loc.uMeshZoom, 1.025 + 0.018 * power);
            gl.uniform1f(loc.uDistortion, 0.8 + 0.62 * power);
            gl.uniform1f(loc.uSwirl, 0.1 + 0.38 * mid);
            gl.uniform1f(loc.uSat, 1.04 + 0.34 * mid);
            gl.uniform1f(loc.uBri, 0.94 + 0.16 * power);
            gl.uniform1f(loc.uPx, 2.5);
            gl.uniform1f(loc.uScale, st.scale);
            gl.uniform1f(loc.uGrainZoom, 1.015 + 0.025 * activity);
            gl.uniform1f(loc.uOpacity, Math.min(1, 0.55 * (1 + 0.45 * activity)));
            gl.uniform1f(loc.uOver, 0.35);
            setColor(gl, loc.uBg, colors[0]);
            setColor(gl, loc.uBack, colors[1]);
            setColor(gl, loc.uFront, colors[2]);
            setColor(gl, loc.uC0, colors[3]);
            setColor(gl, loc.uC1, colors[4]);
            setColor(gl, loc.uC2, colors[5]);
            setColor(gl, loc.uC3, colors[6]);
            setColor(gl, loc.uC4, colors[7]);
            setColor(gl, loc.uC5, colors[8]);
        } else if (st.kind === 'fog') {
            gl.uniform1f(loc.uTime, st.clock);
            gl.uniform1f(loc.uBass, bass);
            setColor(gl, loc.uDeep, colors[0]);
            setColor(gl, loc.uFog, colors[1]);
        } else if (st.kind === 'aurora') {
            gl.uniform1f(loc.uTime, st.clock);
            gl.uniform1f(loc.uBass, bass);
            setColor(gl, loc.uDeep, colors[0]);
            setColor(gl, loc.uA, colors[1]);
            setColor(gl, loc.uB, colors[2]);
            setColor(gl, loc.uC, colors[3]);
        } else if (st.kind === 'ripple') {
            gl.uniform1f(loc.uTime, st.clock);
            gl.uniform1f(loc.uBass, bass);
            setColor(gl, loc.uDeep, colors[0]);
            setColor(gl, loc.uA, colors[1]);
            setColor(gl, loc.uB, colors[2]);
            setColor(gl, loc.uC, colors[3]);
            if (loc.uDrops && st.dropsPacked) gl.uniform4fv(loc.uDrops, st.dropsPacked);
            if (loc.uLeaves && st.leavesPacked) gl.uniform4fv(loc.uLeaves, st.leavesPacked);
        } else if (st.kind === 'moon') {
            gl.uniform1f(loc.uTime, st.clock);
            gl.uniform1f(loc.uBass, bass);
            setColor(gl, loc.uDeep, colors[0]);
            setColor(gl, loc.uA, colors[1]);
            setColor(gl, loc.uB, colors[2]);
            setColor(gl, loc.uC, colors[3]);
            if (loc.uDrops && st.dropsPacked) gl.uniform4fv(loc.uDrops, st.dropsPacked);
        }
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }

    function stepPointer(st, dt) {
        var sp = st.pointer;
        sp.tx = pointerInput.x;
        sp.ty = pointerInput.y;
        if (pointerInput.in && !sp.seen) {
            sp.x = sp.tx; sp.y = sp.ty; sp.seen = true;
        }
        var k = 1 - Math.exp(-dt * 5);
        var dx = sp.tx - sp.x, dy = sp.ty - sp.y;
        sp.x += dx * k;
        sp.y += dy * k;
        sp.vx += (dx - sp.vx) * k;
        sp.vy += (dy - sp.vy) * k;
        var target = pointerInput.in ? Math.min(1, Math.hypot(dx, dy) * 6) : 0;
        if (target < 0.004) target = 0;
        var rate = target > sp.force ? 8 : 1.2;
        sp.force += (target - sp.force) * (1 - Math.exp(-dt * rate));
        if (sp.force < 0.002 && target === 0) sp.force = 0;
    }

    /* ---------- 3.5 波纹 / 月夜的水滴与叶子 ---------- */

    function clamp01(v) {
        return v < 0 ? 0 : (v > 1 ? 1 : v);
    }

    function addDrop(st, x, y, hard) {
        if (!st.drops) return;
        st.drops[st.dropIndex] = { x: clamp01(x), y: clamp01(y), at: st.clock, hard: hard };
        st.dropIndex = (st.dropIndex + 1) % 8;
    }

    function spawnLeaf(st, l, aspect) {
        var at = Math.random() * 2 * (aspect + 1);
        var nx = 0, ny = 0;
        if (at < aspect) { l.x = at; l.y = -0.07; ny = 1; }
        else if (at < aspect + 1) { l.x = aspect + 0.07; l.y = at - aspect; nx = -1; }
        else if (at < 2 * aspect + 1) { l.x = at - aspect - 1; l.y = 1.07; ny = -1; }
        else { l.x = -0.07; l.y = at - 2 * aspect - 1; nx = 1; }
        var a = Math.atan2(ny, nx) + (Math.random() - 0.5) * 1.9;
        l.pace = 0.014 + 0.02 * Math.random();
        l.vx = l.pace * Math.cos(a);
        l.vy = l.pace * Math.sin(a);
        l.turn = Math.random() * 6.28;
        l.spin = (Math.random() - 0.5) * 0.3;
        l.half = 0.042 + 0.022 * Math.random();
        l.alive = true;
        l.wait = 0;
    }

    function packRipple(st, aspect) {
        var drops = st.dropsPacked, leaves = st.leavesPacked;
        if (!drops || !leaves || !st.drops || !st.leaves) return;
        for (var i = 0; i < 8; i++) {
            var d = st.drops[i];
            drops[4 * i] = d.x;
            drops[4 * i + 1] = d.y;
            drops[4 * i + 2] = d.at;
            drops[4 * i + 3] = d.hard;
        }
        for (var j = 0; j < 6; j++) {
            var l = st.leaves[j];
            var k = 4 * j;
            if (l.alive) {
                leaves[k] = l.x / aspect;
                leaves[k + 1] = l.y;
                leaves[k + 2] = l.turn;
                leaves[k + 3] = l.half;
            } else {
                leaves[k] = 0; leaves[k + 1] = 0; leaves[k + 2] = 0; leaves[k + 3] = 0;
            }
        }
    }

    function initRippleState(st) {
        if (st.rippleReady) return;
        st.rippleReady = true;
        st.drops = [];
        for (var i = 0; i < 8; i++) st.drops.push({ x: 0, y: 0, at: 0, hard: 0 });
        st.dropsPacked = new Float32Array(8 * 4);
        st.leaves = [];
        st.leavesPacked = new Float32Array(6 * 4);
        var aspect = (st.w || window.innerWidth || 1) / Math.max(st.h || window.innerHeight || 1, 1);
        for (var j = 0; j < 6; j++) {
            st.leaves.push({ alive: false, x: 0, y: 0, vx: 0, vy: 0, turn: 0, spin: 0, pace: 0, half: 0, wait: 0 });
        }
        if (st.kind === 'ripple') {
            for (var k = 0; k < 4; k++) {
                var l = st.leaves[k];
                l.alive = true;
                l.x = aspect * (0.12 + 0.76 * Math.random());
                l.y = 0.12 + 0.76 * Math.random();
                l.pace = 0.014 + 0.02 * Math.random();
                var a = Math.random() * Math.PI * 2;
                l.vx = l.pace * Math.cos(a);
                l.vy = l.pace * Math.sin(a);
                l.turn = Math.random() * 6.28;
                l.spin = (Math.random() - 0.5) * 0.3;
                l.half = 0.042 + 0.022 * Math.random();
            }
        }
        for (var n = 0; n < 3; n++) {
            st.drops[n] = {
                x: 0.08 + 0.84 * Math.random(), y: Math.random(),
                at: st.clock - (0.7 + 0.8 * n), hard: 0.55 + 0.25 * Math.random()
            };
        }
        st.dropIndex = 3;
        st.nextDropAt = st.clock + 0.5 + Math.random() * 0.8;
        packRipple(st, aspect);
    }

    function stepRipple(st, dt) {
        if (!st.rippleReady) initRippleState(st);
        var aspect = (st.w || window.innerWidth || 1) / Math.max(st.h || window.innerHeight || 1, 1);
        if (st.clock >= st.nextDropAt) {
            addDrop(st, 0.08 + 0.84 * Math.random(), Math.random(), 0.35 + 0.35 * Math.random());
            st.nextDropAt = st.clock + 2.4 + Math.random() * 2.2 - activity * 0.9;
            if (st.nextDropAt < st.clock + 0.6) st.nextDropAt = st.clock + 0.6;
        }
        if (dt <= 0) { packRipple(st, aspect); return; }
        dt = Math.min(dt, 0.1);
        if (st.kind !== 'ripple') { packRipple(st, aspect); return; }
        var alive = 0;
        for (var i = 0; i < 6; i++) {
            var l = st.leaves[i];
            if (!l.alive) {
                l.wait -= dt;
                if (l.wait <= 0) spawnLeaf(st, l, aspect);
                continue;
            }
            var a = (Math.random() - 0.5) * 1.2 * dt;
            var sin = Math.sin(a), cos = Math.cos(a);
            var vx = l.vx * cos - l.vy * sin;
            var vy = l.vx * sin + l.vy * cos;
            l.vx = vx; l.vy = vy;
            for (var j = 0; j < 8; j++) {
                var d = st.drops[j];
                var age = st.clock - d.at;
                if (d.hard <= 0 || age <= 0 || age >= 3.4) continue;
                var ox = l.x - d.x * aspect;
                var oy = l.y - (0.08 + 0.84 * d.y);
                var far = Math.hypot(ox, oy);
                var u = far - 0.34 * (1 - Math.exp(-0.7 * age));
                var push = Math.exp(-u * u / 0.0012) * d.hard * (1 - age / 3.4);
                if (far > 0.001 && push > 0.01) {
                    l.vx += ox / far * 0.55 * push * dt;
                    l.vy += oy / far * 0.55 * push * dt;
                    l.turn += 1.4 * push * dt;
                }
            }
            var sp = Math.hypot(l.vx, l.vy);
            if (sp > 0.0001) {
                var k = 1 + (l.pace - sp) / sp * Math.min(1, 0.7 * dt);
                l.vx *= k; l.vy *= k;
            }
            l.x += l.vx * dt;
            l.y += l.vy * dt;
            l.turn += l.spin * dt;
            if (l.x < -0.09 || l.x > aspect + 0.09 || l.y < -0.09 || l.y > 1.09) {
                l.alive = false;
                l.wait = 1 + 5 * Math.random();
            } else {
                alive++;
            }
        }
        while (alive < 2) {
            var placed = false;
            for (var q = 0; q < 6; q++) {
                if (!st.leaves[q].alive) {
                    spawnLeaf(st, st.leaves[q], aspect);
                    alive++;
                    placed = true;
                    break;
                }
            }
            if (!placed) break;
        }
        packRipple(st, aspect);
    }

    function blendColors(st, dt) {
        if (!st.colorsNow || !st.targetColors) return;
        var k = 1 - Math.exp(-dt * 3.2);
        for (var i = 0; i < st.targetColors.length; i++) {
            for (var c = 0; c < 3; c++) {
                st.colorsNow[i][c] += (st.targetColors[i][c] - st.colorsNow[i][c]) * k;
            }
        }
    }

    function frame(now) {
        if (!active) { rafId = 0; return; }
        rafId = requestAnimationFrame(frame);
        if (document.hidden) return;
        var st = active;
        if (!st.lastDraw) { st.lastDraw = now; return; }
        var elapsed = (now - st.lastDraw) / 1000;
        if (elapsed < 1 / 30 - 0.002) return;
        st.lastDraw = now;
        var dt = Math.min(0.1, elapsed);
        activity *= Math.exp(-dt * 1.4);
        if (activity < 0.002) activity = 0;
        st.clock += dt;
        if (st.kind === 'silk') {
            stepPointer(st, dt);
        } else if (st.kind === 'latent') {
            st.meshTime += dt * (0.3 + 1.6 * activity);
            st.grainTime += dt * (0.1 + 0.6 * activity);
        } else if (st.kind === 'ripple' || st.kind === 'moon') {
            stepRipple(st, dt);
        }
        blendColors(st, dt);
        drawState(st);
    }

    function stop() {
        if (rafId) cancelAnimationFrame(rafId);
        rafId = 0;
        if (active) {
            active.pointer.force = 0;
            active.pointer.seen = false;
        }
        active = null;
    }

    function start(canvas, kind, theme) {
        stop();
        currentTheme = (theme && theme.length >= 3) ? theme.slice(0, 3) : null;
        if (!canvas || !FRAG_SOURCES[kind]) return false;
        var st = createState(canvas, kind);
        if (!st) return false;
        active = st;
        activity = 0;
        st.pointer.x = 0; st.pointer.y = 0; st.pointer.vx = 0; st.pointer.vy = 0;
        st.pointer.force = 0; st.pointer.seen = false;
        if (!st.clock) st.clock = 0;
        st.targetColors = computeColors(kind, currentTheme);
        st.colorsNow = copyColors(st.targetColors);
        resizeState(st);
        if (kind === 'ripple' || kind === 'moon') initRippleState(st);
        st.lastDraw = 0;
        drawState(st);
        if (!reduceMotion) rafId = requestAnimationFrame(frame);
        return true;
    }

    function resize() {
        if (!active) return;
        resizeState(active);
        drawState(active);
        if (!reduceMotion && !rafId) rafId = requestAnimationFrame(frame);
    }

    function setPalette(theme) {
        currentTheme = (theme && theme.length >= 3) ? theme.slice(0, 3) : null;
        for (var key in states) {
            if (!Object.prototype.hasOwnProperty.call(states, key)) continue;
            var st = states[key];
            if (!st) continue;
            st.targetColors = computeColors(st.kind, currentTheme);
            if (!st.colorsNow) st.colorsNow = copyColors(st.targetColors);
        }
        if (active) {
            if (reduceMotion || document.hidden || !rafId) {
                active.targetColors = computeColors(active.kind, currentTheme);
                active.colorsNow = copyColors(active.targetColors);
                drawState(active);
            }
        }
    }

    /* ---------- 3.1 商店预览实例（独立于主背景） ---------- */

    /**
     * 预览实例的逐帧循环：与 frame() 相同的绘制节奏（30fps 节流），但只读取
     * preview 状态，不触碰主背景的 active / pointerInput / activity。
     * 丝绸不响应指针搅动，隐现使用常量流速，波纹 / 月夜仍会定时落水。
     * @param {number} now requestAnimationFrame 时间戳
     */
    function framePreview(now) {
        if (!preview) { previewRafId = 0; return; }
        previewRafId = requestAnimationFrame(framePreview);
        if (document.hidden) return;
        var st = preview;
        if (!st.lastDraw) { st.lastDraw = now; return; }
        var elapsed = (now - st.lastDraw) / 1000;
        if (elapsed < 1 / 30 - 0.002) return;
        st.lastDraw = now;
        var dt = Math.min(0.1, elapsed);
        st.clock += dt;
        if (st.kind === 'latent') {
            st.meshTime += dt * 0.32;
            st.grainTime += dt * 0.14;
        } else if (st.kind === 'ripple' || st.kind === 'moon') {
            stepRipple(st, dt);
        }
        blendColors(st, dt);
        drawState(st);
    }

    /**
     * 在给定画布中启动一个独立的背景预览，不改变主背景 active。
     * 同 kind 的预览复用 states['preview:' + kind]，不同 kind 各自持有上下文；
     * 调用方需先显示画布并保证有非零布局尺寸。
     * @param {HTMLCanvasElement} canvas 预览画布
     * @param {string} kind 着色器名：silk / latent / aurora / fog / ripple / moon
     * @param {?Array<string>} theme 三态主题色（可选，空则用背景自带配色）
     * @returns {boolean} 是否成功启动
     */
    function startPreview(canvas, kind, theme) {
        stopPreview();
        if (!canvas || !FRAG_SOURCES[kind]) return false;
        var st = createState(canvas, kind, 'preview:' + kind);
        if (!st) return false;
        preview = st;
        st.targetColors = computeColors(kind, (theme && theme.length >= 3) ? theme.slice(0, 3) : null);
        st.colorsNow = copyColors(st.targetColors);
        resizeState(st);
        if (kind === 'ripple' || kind === 'moon') initRippleState(st);
        st.lastDraw = 0;
        drawState(st);
        if (!reduceMotion) previewRafId = requestAnimationFrame(framePreview);
        return true;
    }

    /* 停止预览实例（不影响主背景 active 与主 rAF） */
    function stopPreview() {
        if (previewRafId) cancelAnimationFrame(previewRafId);
        previewRafId = 0;
        preview = null;
    }

    /* 预览画布尺寸变化时重适配并立刻重绘一帧 */
    function resizePreview() {
        if (!preview) return;
        resizeState(preview);
        drawState(preview);
        if (!reduceMotion && !previewRafId) previewRafId = requestAnimationFrame(framePreview);
    }

    /* ---------- 4. 指针输入（丝绸搅动 / 显隐活动强度） ---------- */

    window.addEventListener('pointermove', function (e) {
        var W = window.innerWidth || 1, H = window.innerHeight || 1;
        var fx = e.clientX / W, fy = e.clientY / H;
        pointerInput.x = (fx - 0.5) * (W / H);
        pointerInput.y = 0.5 - fy;
        pointerInput.ux = fx;
        pointerInput.uy = fy;
        pointerInput.in = true;
        if (lastMouseX !== null) {
            var dx = e.clientX - lastMouseX, dy = e.clientY - lastMouseY;
            activity = Math.min(1, activity + Math.sqrt(dx * dx + dy * dy) / H * 3.5);
        }
        lastMouseX = e.clientX;
        lastMouseY = e.clientY;
    }, { passive: true });

    window.addEventListener('pointerdown', function (e) {
        if (!active || (active.kind !== 'ripple' && active.kind !== 'moon')) return;
        var W = window.innerWidth || 1, H = window.innerHeight || 1;
        addDrop(active, 0.06 + 0.88 * (e.clientX / W), e.clientY / H, 0.95);
    }, { passive: true });

    function leavePointer() { pointerInput.in = false; lastMouseX = null; lastMouseY = null; }
    document.addEventListener('mouseleave', leavePointer);
    document.documentElement.addEventListener('mouseleave', leavePointer);
    window.addEventListener('blur', leavePointer);

    window.RMShaderBG = {
        start: start,
        stop: stop,
        resize: resize,
        setPalette: setPalette,
        isSupported: function () { return supported; },
        startPreview: startPreview,
        stopPreview: stopPreview,
        resizePreview: resizePreview
    };
})();
