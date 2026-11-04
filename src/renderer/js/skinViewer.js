/* ---------------------------------------------------------------------------
   Visor 3D de skins de Minecraft, sin librerías: cada parte del cuerpo es una
   caja hecha con transformaciones CSS 3D, y cada cara es un <canvas> con el
   recorte correspondiente de la textura (image-rendering: pixelated, así que
   los píxeles se ven nítidos). Se puede arrastrar para girar, rueda del mouse
   para acercar, y tiene poses animadas (idle / caminar).

   También exporta helpers 2D para miniaturas (vista frontal) y capas.
--------------------------------------------------------------------------- */

(function (global) {
  const S = 10; // px de CSS por cada píxel de la textura

  /* ---------------- Textura ---------------- */

  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Could not load the image.'));
      img.src = src;
    });
  }

  function forceOpaque(ctx, x, y, w, h) {
    const data = ctx.getImageData(x, y, w, h);
    for (let i = 3; i < data.data.length; i += 4) data.data[i] = 255;
    ctx.putImageData(data, x, y);
  }

  // Copia un recorte reflejado horizontalmente (para las skins viejas 64x32,
  // donde el brazo/pierna izquierdos eran el espejo de los derechos).
  function flipCopy(ctx, sx, sy, w, h, dx, dy) {
    ctx.save();
    ctx.translate(dx + w, dy);
    ctx.scale(-1, 1);
    ctx.drawImage(ctx.canvas, sx, sy, w, h, 0, 0, w, h);
    ctx.restore();
  }

  function faceRects(u, v, w, h, d) {
    return {
      top: [u + d, v, w, d],
      bottom: [u + d + w, v, w, d],
      right: [u, v + d, d, h],
      front: [u + d, v + d, w, h],
      left: [u + d + w, v + d, d, h],
      back: [u + 2 * d + w, v + d, w, h]
    };
  }

  function mirrorLimb(ctx, src, dst, w, h, d) {
    const s = faceRects(src[0], src[1], w, h, d);
    const t = faceRects(dst[0], dst[1], w, h, d);
    flipCopy(ctx, ...s.top, t.top[0], t.top[1]);
    flipCopy(ctx, ...s.bottom, t.bottom[0], t.bottom[1]);
    flipCopy(ctx, ...s.front, t.front[0], t.front[1]);
    flipCopy(ctx, ...s.back, t.back[0], t.back[1]);
    flipCopy(ctx, ...s.left, t.right[0], t.right[1]);
    flipCopy(ctx, ...s.right, t.left[0], t.left[1]);
  }

  // Devuelve siempre un canvas 64x64 en el formato moderno, aunque la skin
  // original sea la vieja de 64x32.
  function normalizeSkin(img) {
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 64;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingEnabled = false;

    const h = img.naturalHeight || img.height;
    if (h >= 64) {
      ctx.drawImage(img, 0, 0, 64, 64, 0, 0, 64, 64);
      return canvas;
    }

    ctx.drawImage(img, 0, 0, 64, 32, 0, 0, 64, 32);
    // En las skins viejas las capas base no tienen transparencia.
    forceOpaque(ctx, 0, 0, 32, 16);
    forceOpaque(ctx, 0, 16, 64, 16);
    mirrorLimb(ctx, [0, 16], [16, 48], 4, 12, 4); // pierna derecha -> izquierda
    mirrorLimb(ctx, [40, 16], [32, 48], 4, 12, 4); // brazo derecho -> izquierdo
    return canvas;
  }

  // Las skins "slim" (brazos de 3 px) dejan transparente la última columna
  // del frente del brazo. En 64x32 nunca existen.
  function detectSlim(img) {
    if ((img.naturalHeight || img.height) < 64) return false;
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 64;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0);
    const col = ctx.getImageData(47, 20, 1, 12).data;
    let transparent = 0;
    for (let i = 3; i < col.length; i += 4) if (col[i] === 0) transparent += 1;
    return transparent >= 10;
  }

  /* ---------------- Miniaturas 2D ---------------- */

  // Vista frontal de 16x32 px (escalala por CSS con image-rendering: pixelated).
  function renderFrontThumb(img, slim) {
    const tex = normalizeSkin(img);
    const out = document.createElement('canvas');
    out.width = 16;
    out.height = 32;
    const ctx = out.getContext('2d');
    ctx.imageSmoothingEnabled = false;

    const aw = slim ? 3 : 4;
    const put = (sx, sy, w, h, dx, dy) => ctx.drawImage(tex, sx, sy, w, h, dx, dy, w, h);

    // capas base
    put(8, 8, 8, 8, 4, 0);
    put(20, 20, 8, 12, 4, 8);
    put(44, 20, aw, 12, slim ? 1 : 0, 8);
    put(36, 52, aw, 12, 12, 8);
    put(4, 20, 4, 12, 4, 20);
    put(20, 52, 4, 12, 8, 20);
    // capas exteriores (sombrero, chaqueta, mangas, pantalones)
    put(40, 8, 8, 8, 4, 0);
    put(20, 36, 8, 12, 4, 8);
    put(44, 36, aw, 12, slim ? 1 : 0, 8);
    put(52, 52, aw, 12, 12, 8);
    put(4, 36, 4, 12, 4, 20);
    put(4, 52, 4, 12, 8, 20);
    return out;
  }

  // Cara exterior de la capa (lo que se ve desde atrás): 10x16 px.
  function renderCapeFront(img) {
    const k = (img.naturalWidth || img.width) / 64;
    const out = document.createElement('canvas');
    out.width = 10;
    out.height = 16;
    const ctx = out.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(img, 1 * k, 1 * k, 10 * k, 16 * k, 0, 0, 10, 16);
    return out;
  }

  /* ---------------- Caja 3D ---------------- */

  const FACE_TRANSFORMS = {
    front: (W, H, D) => `translateZ(${(D / 2) * S}px)`,
    back: (W, H, D) => `rotateY(180deg) translateZ(${(D / 2) * S}px)`,
    right: (W, H, D) => `rotateY(-90deg) translateZ(${(W / 2) * S}px)`,
    left: (W, H, D) => `rotateY(90deg) translateZ(${(W / 2) * S}px)`,
    top: (W, H, D) => `rotateX(90deg) translateZ(${(H / 2) * S}px)`,
    bottom: (W, H, D) => `rotateX(-90deg) translateZ(${(H / 2) * S}px)`
  };

  // Medidas de CADA cara en el espacio 3D, según el nombre.
  function faceSize(name, W, H, D) {
    if (name === 'front' || name === 'back') return [W, H];
    if (name === 'right' || name === 'left') return [D, H];
    return [W, D]; // top / bottom
  }

  // w,h,d: tamaño en texels. uv: origen en la textura. grow: cuánto se
  // "infla" la caja (capas exteriores). scale: textura de más resolución.
  function makeBox(tex, { w, h, d, uv, grow = 0, scale = 1 }) {
    const box = document.createElement('div');
    box.className = 'sv-box';

    const rects = faceRects(uv[0], uv[1], w, h, d);
    const W = w + grow;
    const H = h + grow;
    const D = d + grow;

    Object.keys(rects).forEach((name) => {
      const [sx, sy, sw, sh] = rects[name];
      const [fw, fh] = faceSize(name, W, H, D);

      const canvas = document.createElement('canvas');
      canvas.className = `sv-face sv-face-${name}`;
      canvas.width = Math.max(1, Math.round(sw * scale));
      canvas.height = Math.max(1, Math.round(sh * scale));
      canvas.style.width = `${fw * S}px`;
      canvas.style.height = `${fh * S}px`;
      canvas.style.left = `${(-fw * S) / 2}px`;
      canvas.style.top = `${(-fh * S) / 2}px`;
      canvas.style.transform = FACE_TRANSFORMS[name](W, H, D);

      const ctx = canvas.getContext('2d');
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(tex, sx * scale, sy * scale, sw * scale, sh * scale, 0, 0, canvas.width, canvas.height);

      box.appendChild(canvas);
    });

    return box;
  }

  // Pieza = pivote (donde rota) + caja base + caja exterior opcional.
  function makePart(tex, def) {
    const part = document.createElement('div');
    part.className = 'sv-part';

    const holder = document.createElement('div');
    holder.className = 'sv-holder';
    holder.style.transform = `translate3d(${def.offset[0] * S}px, ${def.offset[1] * S}px, ${(def.offset[2] || 0) * S}px)`;

    holder.appendChild(makeBox(tex, { w: def.w, h: def.h, d: def.d, uv: def.uv, grow: 0 }));
    if (def.overlayUv) {
      holder.appendChild(makeBox(tex, { w: def.w, h: def.h, d: def.d, uv: def.overlayUv, grow: def.grow }));
    }

    part.appendChild(holder);
    return part;
  }

  /* ---------------- Visor ---------------- */

  const DEG = Math.PI / 180;

  class SkinViewer {
    constructor(container) {
      this.container = container;
      this.pose = 'idle';
      this.autoRotate = true;
      this.yaw = -32;
      this.pitch = -10;
      this.zoom = 1;
      this.dragging = false;
      this.lastInteract = 0;
      this.parts = {};
      this.capeBox = null;
      this.tex = null;
      this.slim = false;
      this.capeImg = null;
      this.start = performance.now();
      this.last = this.start;
      this.destroyed = false;

      container.classList.add('sv-stage');
      container.innerHTML = '';

      this.fit = document.createElement('div');
      this.fit.className = 'sv-fit';
      this.world = document.createElement('div');
      this.world.className = 'sv-world';
      this.model = document.createElement('div');
      this.model.className = 'sv-model';
      this.shadow = document.createElement('div');
      this.shadow.className = 'sv-shadow';

      this.world.appendChild(this.shadow);
      this.world.appendChild(this.model);
      this.fit.appendChild(this.world);
      container.appendChild(this.fit);

      this.bindInput();

      this.resizeObserver = new ResizeObserver(() => this.layout());
      this.resizeObserver.observe(container);
      this.layout();

      this.frame = this.frame.bind(this);
      requestAnimationFrame(this.frame);
    }

    layout() {
      const w = this.container.clientWidth || 300;
      const h = this.container.clientHeight || 400;
      // El personaje mide 32 texels de alto (+ margen para la sombra y el giro).
      const k = Math.min(h / (44 * S), w / (36 * S));
      const kk = Math.max(0.2, k);
      this.fit.style.transform = `scale3d(${kk}, ${kk}, ${kk})`;
    }

    bindInput() {
      const el = this.container;
      let lastX = 0;
      let lastY = 0;

      el.addEventListener('pointerdown', (e) => {
        this.dragging = true;
        lastX = e.clientX;
        lastY = e.clientY;
        el.setPointerCapture(e.pointerId);
        el.classList.add('sv-grabbing');
      });

      el.addEventListener('pointermove', (e) => {
        if (!this.dragging) return;
        this.yaw += (e.clientX - lastX) * 0.6;
        this.pitch = Math.max(-70, Math.min(40, this.pitch - (e.clientY - lastY) * 0.35));
        lastX = e.clientX;
        lastY = e.clientY;
        this.lastInteract = performance.now();
      });

      const end = () => {
        this.dragging = false;
        this.lastInteract = performance.now();
        el.classList.remove('sv-grabbing');
      };
      el.addEventListener('pointerup', end);
      el.addEventListener('pointercancel', end);

      el.addEventListener('wheel', (e) => {
        e.preventDefault();
        this.zoom = Math.max(0.6, Math.min(1.9, this.zoom * (e.deltaY < 0 ? 1.08 : 0.926)));
      }, { passive: false });

      el.addEventListener('dblclick', () => this.resetView());
    }

    resetView() {
      this.yaw = -32;
      this.pitch = -10;
      this.zoom = 1;
      this.lastInteract = 0;
    }

    setPose(pose) {
      this.pose = pose;
      this.start = performance.now();
    }

    setAutoRotate(on) {
      this.autoRotate = !!on;
    }

    // source: <img> o <canvas> con la skin. slim: brazos de 3 px.
    setSkin(source, slim) {
      this.tex = normalizeSkin(source);
      this.slim = !!slim;
      this.build();
    }

    setCape(source) {
      this.capeImg = source || null;
      this.build();
    }

    build() {
      if (!this.tex) return;
      this.model.innerHTML = '';
      this.parts = {};

      const aw = this.slim ? 3 : 4;
      const tex = this.tex;
      const mk = (name, def) => {
        const part = makePart(tex, def);
        this.model.appendChild(part);
        this.parts[name] = { el: part, pivot: def.pivot };
        this.placePart(name, 0, 0, 0);
      };

      // Coordenadas: x desde el centro, y desde la cabeza (0) hasta los pies (32).
      mk('leftLeg', { w: 4, h: 12, d: 4, uv: [16, 48], overlayUv: [0, 48], grow: 0.5, pivot: [2, 20], offset: [0, 6] });
      mk('rightLeg', { w: 4, h: 12, d: 4, uv: [0, 16], overlayUv: [0, 32], grow: 0.5, pivot: [-2, 20], offset: [0, 6] });
      mk('body', { w: 8, h: 12, d: 4, uv: [16, 16], overlayUv: [16, 32], grow: 0.5, pivot: [0, 14], offset: [0, 0] });
      mk('leftArm', { w: aw, h: 12, d: 4, uv: [32, 48], overlayUv: [48, 48], grow: 0.5, pivot: [4 + aw / 2, 8], offset: [0, 6] });
      mk('rightArm', { w: aw, h: 12, d: 4, uv: [40, 16], overlayUv: [40, 32], grow: 0.5, pivot: [-(4 + aw / 2), 8], offset: [0, 6] });
      mk('head', { w: 8, h: 8, d: 8, uv: [0, 0], overlayUv: [32, 0], grow: 1, pivot: [0, 8], offset: [0, -4] });

      if (this.capeImg) {
        const k = (this.capeImg.naturalWidth || this.capeImg.width) / 64;
        const part = document.createElement('div');
        part.className = 'sv-part';
        const holder = document.createElement('div');
        holder.className = 'sv-holder';
        // Cuelga detrás del cuerpo con la cara con arte mirando hacia atrás.
        holder.style.transform = `translate3d(0px, ${8 * S}px, ${-2.6 * S}px) rotateY(180deg)`;
        holder.appendChild(makeBox(this.capeImg, { w: 10, h: 16, d: 1, uv: [0, 0], scale: k }));
        part.appendChild(holder);
        this.model.appendChild(part);
        this.parts.cape = { el: part, pivot: [0, 8] };
        this.placePart('cape', -6, 0, 0);
      }
    }

    // Aplica rotación (en grados) alrededor del pivote de la pieza.
    placePart(name, rx, ry, rz) {
      const p = this.parts[name];
      if (!p) return;
      const [px, py] = p.pivot;
      p.el.style.transform = `translate3d(${px * S}px, ${(py - 16) * S}px, 0) rotateY(${ry}deg) rotateX(${rx}deg) rotateZ(${rz}deg)`;
    }

    animate(t) {
      if (!this.tex) return;

      if (this.pose === 'walk') {
        const p = t * 5.2;
        const swing = Math.sin(p) * 36;
        this.placePart('rightArm', swing, 0, 0);
        this.placePart('leftArm', -swing, 0, 0);
        this.placePart('rightLeg', -swing, 0, 0);
        this.placePart('leftLeg', swing, 0, 0);
        this.placePart('head', 0, Math.sin(p * 0.5) * 6, 0);
        this.placePart('cape', -6 - Math.abs(Math.sin(p)) * 10, 0, 0);
      } else {
        const breathe = Math.sin(t * 1.6);
        this.placePart('rightArm', 0, 0, 3 + breathe * 1.6);
        this.placePart('leftArm', 0, 0, -3 - breathe * 1.6);
        this.placePart('rightLeg', 0, 0, 0);
        this.placePart('leftLeg', 0, 0, 0);
        this.placePart('head', Math.sin(t * 0.8) * 1.5, Math.sin(t * 0.5) * 7, 0);
        this.placePart('cape', -6 + breathe * 0.8, 0, 0);
      }
    }

    frame(now) {
      if (this.destroyed) return;
      requestAnimationFrame(this.frame);

      // Si la vista no está visible no se gasta CPU.
      if (!this.container.offsetParent || document.hidden) {
        this.last = now;
        return;
      }

      const dt = Math.min(0.1, (now - this.last) / 1000);
      this.last = now;

      if (this.autoRotate && !this.dragging && now - this.lastInteract > 2200) this.yaw += dt * 16;

      this.animate((now - this.start) / 1000);
      this.world.style.transform = `scale3d(${this.zoom}, ${this.zoom}, ${this.zoom}) rotateX(${this.pitch}deg) rotateY(${this.yaw}deg)`;
    }

    destroy() {
      this.destroyed = true;
      this.resizeObserver.disconnect();
    }
  }

  global.SkinKit = { SkinViewer, loadImage, normalizeSkin, detectSlim, renderFrontThumb, renderCapeFront };
})(window);
