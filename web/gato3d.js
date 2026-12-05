// Gatinho 3D do carregamento (three.js r186): filhote no estilo da logo, andando com o rabo pra cima.
// Expõe window.gato3d = { iniciar(canvas), comecar(), parar(), desenharEm(t) }.
import * as THREE from "three";

const COR = { pelo: 0xf7ecd6, claro: 0xfff9ee, listra: 0xb08561, rosa: 0xf0aea0, iris: 0x6e9cc0, rabo: 0x3b2b24, tinta: 0x1a1410 };

function criarGato() {
  // sombreamento suave (4 tons claros) para lembrar o desenho da logo
  const g = new Uint8Array([150, 205, 238, 255]);
  const grad = new THREE.DataTexture(g, 4, 1, THREE.RedFormat);
  grad.minFilter = grad.magFilter = THREE.NearestFilter; grad.needsUpdate = true;
  const mat = c => new THREE.MeshToonMaterial({ color: c, gradientMap: grad });
  const plano = c => new THREE.MeshBasicMaterial({ color: c });
  const matContorno = new THREE.MeshBasicMaterial({ color: COR.tinta, side: THREE.BackSide });

  // contorno uniforme: cópia da forma "inflada" pelas normais, desenhada só por trás
  const inflar = (geo, esp) => {
    const c = geo.clone(), p = c.attributes.position, n = c.attributes.normal;
    for (let i = 0; i < p.count; i++) p.setXYZ(i, p.getX(i) + n.getX(i) * esp, p.getY(i) + n.getY(i) * esp, p.getZ(i) + n.getZ(i) * esp);
    return c;
  };
  const peca = (geo, material, esp = 0.035) => {
    const grupo = new THREE.Group();
    grupo.add(new THREE.Mesh(inflar(geo, esp), matContorno), new THREE.Mesh(geo, material));
    return grupo;
  };

  const gato = new THREE.Group();
  const corpo = new THREE.Group(); gato.add(corpo);

  // tronco curto e fofinho
  const tronco = peca(new THREE.SphereGeometry(0.5, 40, 28), mat(COR.pelo), 0.04);
  tronco.scale.set(1.28, 0.86, 0.86); tronco.position.set(-0.05, 0.72, 0); corpo.add(tronco);
  const peito = new THREE.Mesh(new THREE.SphereGeometry(0.36, 28, 20), mat(COR.claro));
  peito.scale.set(0.55, 0.8, 0.95); peito.position.set(0.42, 0.66, 0); corpo.add(peito);
  // listras do dorso (arcos finos)
  [-0.38, -0.14, 0.1].forEach((x, i) => {
    const arco = new THREE.Mesh(new THREE.TorusGeometry(0.44, 0.045, 10, 30, Math.PI * 0.5), mat(COR.listra));
    arco.rotation.set(0, Math.PI / 2, Math.PI * 0.25); arco.scale.set(1, 0.98, 1);
    arco.position.set(x, 0.74, 0); corpo.add(arco);
  });

  // cabeça grande e redonda
  const cabeca = new THREE.Group(); cabeca.position.set(0.62, 1.28, 0); corpo.add(cabeca);
  const cranio = peca(new THREE.SphereGeometry(0.62, 44, 32), mat(COR.pelo), 0.04);
  cranio.scale.set(1, 0.9, 1.04); cabeca.add(cranio);
  // orelhas: triângulos arredondados com o rosa à mostra
  const triangulo = (w, h) => { const s = new THREE.Shape(); s.moveTo(-w / 2, 0); s.quadraticCurveTo(-w * 0.08, h * 0.95, 0, h); s.quadraticCurveTo(w * 0.08, h * 0.95, w / 2, 0); s.quadraticCurveTo(0, -h * 0.08, -w / 2, 0); return s; };
  const orelha = lado => {
    const o = new THREE.Group();
    const ext = new THREE.ExtrudeGeometry(triangulo(0.5, 0.55), { depth: 0.08, bevelEnabled: true, bevelThickness: 0.04, bevelSize: 0.03, bevelSegments: 3, curveSegments: 10 });
    ext.translate(0, 0, -0.04); ext.computeVertexNormals();
    o.add(peca(ext, mat(COR.pelo), 0.03));
    const int = new THREE.Mesh(new THREE.ExtrudeGeometry(triangulo(0.28, 0.36), { depth: 0.02, bevelEnabled: false, curveSegments: 10 }), mat(COR.rosa));
    int.position.set(0, 0.06, 0.07); o.add(int);
    o.position.set(0.0, 0.4, 0.3 * lado); o.rotation.order = 'YXZ'; o.rotation.set(-0.3 * lado, 0.95, 0);
    return o;
  };
  cabeca.add(orelha(1), orelha(-1));
  // listras da testa
  [-0.12, 0, 0.12].forEach((z, i) => {
    const l = new THREE.Mesh(new THREE.CapsuleGeometry(0.035, i === 1 ? 0.22 : 0.15, 4, 8), mat(COR.listra));
    l.position.set(0.3, 0.44, z); l.rotation.set(z * 1.6, 0, -0.75); cabeca.add(l);
  });
  // olhos grandes como na logo
  const olho = lado => {
    const o = new THREE.Group();
    o.add(new THREE.Mesh(new THREE.SphereGeometry(0.155, 24, 18), plano(COR.tinta)));
    const iris = new THREE.Mesh(new THREE.SphereGeometry(0.125, 24, 18), plano(COR.iris)); iris.position.x = 0.04; o.add(iris);
    const pup = new THREE.Mesh(new THREE.SphereGeometry(0.08, 20, 14), plano(COR.tinta)); pup.position.x = 0.085; o.add(pup);
    const br = new THREE.Mesh(new THREE.SphereGeometry(0.035, 12, 10), plano(0xffffff)); br.position.set(0.145, 0.05, 0.03); o.add(br);
    o.scale.set(0.55, 1, 1);
    o.position.set(0.5, 0.04, 0.24 * lado); o.rotation.y = -0.5 * lado;
    return o;
  };
  cabeca.add(olho(1), olho(-1));
  // focinho, nariz e boquinha
  [1, -1].forEach(lado => { const f = new THREE.Mesh(new THREE.SphereGeometry(0.12, 20, 14), mat(COR.claro)); f.position.set(0.55, -0.2, 0.08 * lado); f.scale.set(0.8, 0.85, 1); cabeca.add(f); });
  const nariz = new THREE.Mesh(new THREE.SphereGeometry(0.055, 16, 12), plano(COR.tinta)); nariz.scale.set(0.7, 0.6, 1.1); nariz.position.set(0.645, -0.11, 0); cabeca.add(nariz);
  [1, -1].forEach(lado => { const b = new THREE.Mesh(new THREE.SphereGeometry(0.06, 12, 10), new THREE.MeshBasicMaterial({ color: COR.rosa, transparent: true, opacity: 0.6 })); b.position.set(0.45, -0.17, 0.36 * lado); b.scale.set(0.4, 0.7, 1); cabeca.add(b); });
  const matBigode = plano(0xd9ccb2);
  [1, -1].forEach(lado => [0, 1].forEach(i => {
    const b = new THREE.Mesh(new THREE.CylinderGeometry(0.009, 0.009, 0.42, 5), matBigode);
    b.position.set(0.6, -0.2 + i * 0.07, 0.3 * lado); b.rotation.set(Math.PI / 2 * lado, 0, -0.15 + i * 0.25); cabeca.add(b);
  }));

  // perninhas curtas
  const pernas = [];
  const perna = (x, z, fase) => {
    const piv = new THREE.Group(); piv.position.set(x, 0.55, z); corpo.add(piv);
    const p = peca(new THREE.CapsuleGeometry(0.12, 0.22, 8, 16), mat(COR.pelo), 0.03); p.position.y = -0.2; piv.add(p);
    const pata = peca(new THREE.SphereGeometry(0.13, 20, 14), mat(COR.claro), 0.03); pata.scale.set(1.2, 0.7, 1); pata.position.set(0.04, -0.38, 0); piv.add(pata);
    pernas.push({ piv, fase });
  };
  perna(0.34, 0.2, 0); perna(0.34, -0.2, Math.PI); perna(-0.42, 0.2, Math.PI); perna(-0.42, -0.2, 0);

  // rabo pra cima com ponta arredondada
  const rabo = new THREE.Mesh(new THREE.BufferGeometry(), mat(COR.rabo));
  const raboC = new THREE.Mesh(new THREE.BufferGeometry(), matContorno);
  const ponta = peca(new THREE.SphereGeometry(0.09, 16, 12), mat(COR.rabo), 0.035);
  corpo.add(raboC, rabo, ponta);
  const atualizaRabo = bal => {
    const base = new THREE.Vector3(-0.66, 0.86, 0);
    const pts = [[0, 0], [-0.16, 0.22], [-0.2, 0.55], [-0.1, 0.82], [0.06, 0.92]];
    const curva = new THREE.CatmullRomCurve3(pts.map(([dx, dy], i) => {
      const a = bal * i / 4;
      return new THREE.Vector3(base.x + dx * Math.cos(a) - dy * Math.sin(a), base.y + dx * Math.sin(a) + dy * Math.cos(a), Math.sin(bal * 3) * 0.03 * i);
    }));
    rabo.geometry.dispose(); raboC.geometry.dispose();
    rabo.geometry = new THREE.TubeGeometry(curva, 32, 0.09, 12, false);
    raboC.geometry = new THREE.TubeGeometry(curva, 32, 0.125, 12, false);
    ponta.position.copy(curva.getPoint(1));
  };
  atualizaRabo(0);

  // sombra suave no chão
  const cv = document.createElement("canvas"); cv.width = cv.height = 128;
  const ctx = cv.getContext("2d"); const gr = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  gr.addColorStop(0, "rgba(0,0,0,0.3)"); gr.addColorStop(1, "rgba(0,0,0,0)"); ctx.fillStyle = gr; ctx.fillRect(0, 0, 128, 128);
  const tx = new THREE.CanvasTexture(cv); tx.colorSpace = THREE.SRGBColorSpace;
  const sombra = new THREE.Mesh(new THREE.PlaneGeometry(2.2, 0.9), new THREE.MeshBasicMaterial({ map: tx, transparent: true, depthWrite: false }));
  sombra.rotation.x = -Math.PI / 2; sombra.position.y = 0.003; gato.add(sombra);

  gato.rotation.y = -0.55; // rosto em três quartos, virado pra quem olha
  const animar = t => {
    const w = t * Math.PI * 2 * 1.6;
    corpo.position.y = 0.04 * Math.abs(Math.sin(w));
    corpo.rotation.z = 0.03 * Math.sin(w);
    cabeca.rotation.z = -0.03 * Math.sin(w);
    cabeca.rotation.y = 0.05 * Math.sin(w * 0.5);
    for (const p of pernas) {
      p.piv.rotation.z = 0.55 * Math.sin(w + p.fase);
      p.piv.position.y = 0.55 + 0.05 * Math.max(0, Math.cos(w + p.fase));
    }
    atualizaRabo(0.25 * Math.sin(w * 0.5));
  };
  return { gato, animar };
}

let renderer, cena, camera, bicho, timer, rodando = false;
function iniciar(canvas) {
  try { renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true }); } catch (e) { return false; }
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  renderer.setClearColor(0x000000, 0);
  cena = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(30, 1, 0.1, 50);
  camera.position.set(0.9, 1.5, 5.2); camera.lookAt(0.05, 1.0, 0);
  cena.add(new THREE.HemisphereLight(0xfffaf0, 0x8a7560, 2.2));
  const sol = new THREE.DirectionalLight(0xffffff, 1.6); sol.position.set(2, 4, 5); cena.add(sol);
  bicho = criarGato(); cena.add(bicho.gato);
  timer = new THREE.Timer(); timer.connect(document);
  const ajusta = () => { const w = canvas.clientWidth || 120, h = canvas.clientHeight || 110; renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix(); };
  ajusta(); new ResizeObserver(ajusta).observe(canvas);
  bicho.animar(0); renderer.render(cena, camera);
  return true;
}
function quadro() { timer.update(); bicho.animar(timer.getElapsed()); renderer.render(cena, camera); }
window.gato3d = {
  iniciar,
  comecar() { if (!renderer || rodando) return; rodando = true; renderer.setAnimationLoop(quadro); },
  parar() { if (!renderer) return; rodando = false; renderer.setAnimationLoop(null); },
  desenharEm(t) { bicho.animar(t); renderer.render(cena, camera); },
};
window.dispatchEvent(new Event("gato3d-pronto"));
