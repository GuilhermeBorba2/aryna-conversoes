/*
 * Conversor KML/KMZ ⇄ Shapefile ⇄ GTM (GPS TrackMaker)
 * Roda inteiro no navegador (e no Node, para os testes). Nenhum dado sai do computador.
 *
 * Dependências recebidas em `deps`: JSZip, toGeoJSON (@tmcw/togeojson), proj4, DOMParser.
 * Formato interno: feições GeoJSON em WGS 84 (lon, lat[, alt]).
 */
(function (root) {
  "use strict";

  const enc = new TextEncoder();

  /* ================= Sistemas de coordenadas ================= */

  const PRJ_WGS84 = 'GEOGCS["GCS_WGS_1984",DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137.0,298.257223563]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]]';
  const GEO_SIRGAS = 'GEOGCS["GCS_SIRGAS_2000",DATUM["D_SIRGAS_2000",SPHEROID["GRS_1980",6378137.0,298.257222101]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]]';

  // Parâmetros de transformação para SIRGAS 2000 / WGS 84 (IBGE)
  const DATUNS_BR = {
    sad69: { towgs84: [-67.35, 3.88, -38.22], elips: "+ellps=aust_SA", nome: "SAD 69" },
    corrego: { towgs84: [-206.05, 168.28, -3.82], elips: "+ellps=intl", nome: "Córrego Alegre" }
  };

  function prjUTM(zona, sul) {
    const mc = zona * 6 - 183;
    return 'PROJCS["SIRGAS_2000_UTM_Zone_' + zona + (sul ? "S" : "N") + '",' + GEO_SIRGAS +
      ',PROJECTION["Transverse_Mercator"],PARAMETER["False_Easting",500000.0],PARAMETER["False_Northing",' +
      (sul ? "10000000.0" : "0.0") + '],PARAMETER["Central_Meridian",' + mc.toFixed(1) +
      '],PARAMETER["Scale_Factor",0.9996],PARAMETER["Latitude_Of_Origin",0.0],UNIT["Meter",1.0]]';
  }

  function epsgUTM(zona, sul) {
    if (!sul && zona >= 17 && zona <= 22) return 31954 + zona; // 31971 = 17N
    if (sul && zona >= 17 && zona <= 25) return 31960 + zona;  // 31977 = 17S
    return null;
  }

  function zonaDe(lon, lat) {
    return { zona: Math.min(60, Math.max(1, Math.floor((lon + 180) / 6) + 1)), sul: lat < 0 };
  }

  function defUTM(zona, sul) {
    return "+proj=utm +zone=" + zona + (sul ? " +south" : "") + " +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs";
  }

  // Projeção de SAÍDA para shapefile
  function definirProjecao(opcao, todasCoords, proj4, zonaFixa, sulFixo) {
    if (opcao === "wgs84") return { nome: "WGS 84 (graus)", prj: PRJ_WGS84, f: null, utm: false };
    if (opcao === "sirgas" || !todasCoords.length && opcao === "utm-auto")
      return { nome: "SIRGAS 2000 (graus)", prj: GEO_SIRGAS, f: null, utm: false };
    let zona = +zonaFixa, sul = !!sulFixo, aviso = null;
    if (opcao === "utm-auto") {
      let sx = 0, sy = 0;
      const zonas = new Set();
      for (const c of todasCoords) { sx += c[0]; sy += c[1]; zonas.add(zonaDe(c[0], c[1]).zona); }
      ({ zona, sul } = zonaDe(sx / todasCoords.length, sy / todasCoords.length));
      if (zonas.size > 1) aviso = "os dados cruzam mais de um fuso UTM; usei o fuso " + zona + " (centro dos dados)";
    }
    const conv = proj4("EPSG:4326", defUTM(zona, sul));
    const epsg = epsgUTM(zona, sul);
    return {
      nome: "SIRGAS 2000 / UTM " + zona + (sul ? "S" : "N") + (epsg ? " (EPSG:" + epsg + ")" : ""),
      sufixo: "utm" + zona + (sul ? "s" : "n"),
      prj: prjUTM(zona, sul), f: c => conv.forward([c[0], c[1]]), utm: true, aviso
    };
  }

  // Projeção de ENTRADA de um shapefile (lê o .prj) -> função para WGS 84
  let contadorDefs = 0;
  function projecaoDeEntrada(prjTexto, caixaDados, opcoes, proj4) {
    const pareceGraus = caixaDados[0] >= -180.5 && caixaDados[2] <= 180.5 && caixaDados[1] >= -90.5 && caixaDados[3] <= 90.5;
    if (!prjTexto || !prjTexto.trim()) {
      if (pareceGraus) return { f: null, nome: "sem .prj, considerei WGS 84 (graus)", aviso: "arquivo sem .prj; considerei WGS 84 / SIRGAS 2000 em graus" };
      const z = +opcoes.zona || 20, s = !!opcoes.sul;
      const conv = proj4(defUTM(z, s), "EPSG:4326");
      return { f: c => conv.forward([c[0], c[1]]), nome: "sem .prj, considerei SIRGAS 2000 / UTM " + z + (s ? "S" : "N"),
        aviso: "arquivo sem .prj e com coordenadas em metros; considerei SIRGAS 2000 / UTM " + z + (s ? "S" : "N") + " (mude o fuso nas opções se não for esse)" };
    }
    const nomeDef = "ENTRADA_" + (++contadorDefs);
    let d;
    try { proj4.defs(nomeDef, prjTexto.trim()); d = proj4.defs(nomeDef); } catch (e) { d = null; }
    if (!d) {
      if (pareceGraus) return { f: null, nome: "projeção não reconhecida", aviso: "não reconheci o .prj; como as coordenadas estão em graus, considerei WGS 84" };
      throw new Error("não reconheci a projeção do arquivo .prj");
    }
    const dc = String(d.datumCode || "").toLowerCase() + " " + prjTexto.toLowerCase();
    let nomeDatum = null;
    if (!d.datum_params) {
      if (/south_american_1969|sad_?69|sad 69/.test(dc) && !/1969_96|sad_?69_?96|sad ?69 ?\(96\)/.test(dc)) { d.datum_params = DATUNS_BR.sad69.towgs84; nomeDatum = "SAD 69"; }
      else if (/corrego/.test(dc)) { d.datum_params = DATUNS_BR.corrego.towgs84; nomeDatum = "Córrego Alegre"; }
    }
    const nome = (String(d.name || d.srsCode || "").replace(/_/g, " ") || "projeção do .prj") + (nomeDatum ? " (convertido de " + nomeDatum + ")" : "");
    if (d.projName === "longlat" && !d.datum_params) return { f: null, nome };
    const conv = proj4(nomeDef, "EPSG:4326");
    return { f: c => conv.forward([c[0], c[1]]), nome };
  }

  /* ================= Utilidades ================= */

  function decodificarXML(bytes) {
    const cabeca = new TextDecoder("latin1").decode(bytes.subarray(0, 300));
    const m = cabeca.match(/encoding=["']([\w.-]+)["']/i);
    try { return new TextDecoder(m ? m[1].toLowerCase() : "utf-8").decode(bytes); }
    catch (e) { return new TextDecoder("utf-8").decode(bytes); }
  }

  function decodificarTexto(bytes, rotulo) {
    if (rotulo) { try { return new TextDecoder(rotulo).decode(bytes); } catch (e) { /* tenta abaixo */ } }
    try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
    catch (e) { return new TextDecoder("windows-1252").decode(bytes); }
  }

  function textoDeHTML(s) {
    if (typeof s !== "string") return s;
    if (!/[<&]/.test(s)) return s.trim();
    return s.replace(/<br\s*\/?>/gi, " ").replace(/<\/(p|div|tr|li|h\d)>/gi, " ").replace(/<td[^>]*>/gi, " ")
      .replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, " ").trim();
  }

  function nomeArquivo(s) {
    return String(s).normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^\w.-]+/g, "_").replace(/^_+|_+$/g, "") || "camada";
  }

  function extensao(n) { const m = /\.([^./\\]+)$/.exec(n); return m ? m[1].toLowerCase() : ""; }
  function semExtensao(n) { return n.replace(/^.*[\\/]/, "").replace(/\.[^.]+$/, ""); }

  function caixa(pontos) {
    let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
    for (const p of pontos) { if (p[0] < a) a = p[0]; if (p[1] < b) b = p[1]; if (p[0] > c) c = p[0]; if (p[1] > d) d = p[1]; }
    return [a, b, c, d];
  }

  function areaAssinada(anel) {
    let a = 0;
    for (let i = 0, n = anel.length; i < n; i++) { const p = anel[i], q = anel[(i + 1) % n]; a += p[0] * q[1] - q[0] * p[1]; }
    return a / 2;
  }

  function fechaAnel(anel) {
    const a = anel[0], b = anel[anel.length - 1];
    return a[0] === b[0] && a[1] === b[1] ? anel : anel.concat([a]);
  }

  function pontoNoAnel(p, anel) {
    let dentro = false;
    for (let i = 0, j = anel.length - 1; i < anel.length; j = i++) {
      const a = anel[i], b = anel[j];
      if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0]) dentro = !dentro;
    }
    return dentro;
  }

  function coordsDeGeom(g, saida) {
    if (!g) return saida;
    if (g.type === "GeometryCollection") g.geometries.forEach(x => coordsDeGeom(x, saida));
    else (function anda(c) { if (typeof c[0] === "number") saida.push(c); else c.forEach(anda); })(g.coordinates || []);
    return saida;
  }

  /* ================= Leitura: KML / KMZ ================= */

  const ESTILO = new Set([
    "styleUrl", "styleHash", "styleMapHash", "stroke", "stroke-opacity", "stroke-width",
    "fill", "fill-opacity", "icon", "icon-scale", "icon-color", "icon-opacity", "icon-offset",
    "icon-offset-units", "icon-heading", "label-scale", "label-color", "label-opacity",
    "visibility", "@geometry-type", "open", "snippet"
  ]);
  const NOMES_KML = { name: "nome", description: "descricao", address: "endereco", timestamp: "data" };

  async function lerKMZouKML(nome, buffer, deps) {
    const bytes = new Uint8Array(buffer);
    const base = semExtensao(nome);
    if (!(bytes[0] === 0x50 && bytes[1] === 0x4b)) return [{ nome: base, feicoes: lerKML(decodificarXML(bytes), deps) }];
    const zip = await deps.JSZip.loadAsync(buffer);
    const kmls = Object.values(zip.files).filter(f => !f.dir && /\.kml$/i.test(f.name));
    if (!kmls.length) throw new Error("o KMZ não tem nenhum .kml dentro");
    const ehDoc = f => /(^|\/)doc\.kml$/i.test(f.name);
    kmls.sort((a, b) => ehDoc(b) - ehDoc(a));
    const out = [];
    for (const f of kmls) {
      const sub = kmls.length > 1 && !ehDoc(f) ? "_" + semExtensao(f.name) : "";
      out.push({ nome: base + sub, feicoes: lerKML(decodificarXML(await f.async("uint8array")), deps) });
    }
    return out;
  }

  function pastaDe(pm) {
    const nomes = [];
    for (let n = pm.parentNode; n && n.nodeType === 1; n = n.parentNode) {
      if (n.localName !== "Folder") continue;
      for (let c = n.firstChild; c; c = c.nextSibling)
        if (c.nodeType === 1 && c.localName === "name") { nomes.unshift(c.textContent.trim()); break; }
    }
    return nomes.join(" / ");
  }

  function lerKML(texto, deps) {
    const doc = new deps.DOMParser().parseFromString(texto, "text/xml");
    if (doc.getElementsByTagName("parsererror").length || !doc.getElementsByTagName("kml").length && !doc.getElementsByTagName("Placemark").length)
      throw new Error("o arquivo não é um KML válido");
    const placemarks = Array.from(doc.getElementsByTagName("Placemark"));
    const feicoes = deps.toGeoJSON.kml(doc).features.slice(0, placemarks.length); // ignora GroundOverlay
    feicoes.forEach((f, i) => {
      const p = {};
      for (const [k, v] of Object.entries(f.properties || {})) {
        if (ESTILO.has(k) || v == null || v === "") continue;
        if (k === "timespan" && typeof v === "object") { if (v.begin) p.inicio = v.begin; if (v.end) p.fim = v.end; continue; }
        if (k === "description" && typeof v === "object") { const t = textoDeHTML(String(v.value || "")); if (t) p.descricao = t; continue; }
        if (typeof v === "object") { p[k] = JSON.stringify(v); continue; }
        p[NOMES_KML[k] || k] = k === "description" ? textoDeHTML(String(v)) : v;
      }
      const pasta = pastaDe(placemarks[i]);
      if (pasta) p.pasta = pasta;
      f.properties = p;
    });
    return feicoes;
  }

  /* ================= Leitura: GTM (GPS TrackMaker) ================= */

  const GTM_EPOCA = 631065600; // 31/12/1989 00:00 UTC
  const GTM_ALT_DESCONHECIDA = -10000000;

  function datumGTM(n) {
    if (n === 217 || n === 0) return null;                       // WGS 84
    if ((n >= 191 && n <= 203) || n === 231) return DATUNS_BR.sad69;
    if (n === 47) return DATUNS_BR.corrego;
    return "desconhecido";
  }

  async function descompactarGzip(bytes) {
    if (typeof DecompressionStream === "undefined") throw new Error("este GTM está compactado e o navegador não sabe abrir; salve sem compactar no GPS TrackMaker");
    const ds = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
    return new Uint8Array(await new Response(ds).arrayBuffer());
  }

  async function lerGTM(nome, buffer, deps) {
    let bytes = new Uint8Array(buffer);
    if (bytes[0] === 0x1f && bytes[1] === 0x8b) bytes = await descompactarGzip(bytes);
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const lat1 = new TextDecoder("windows-1252");
    let o = 0;
    const i16 = () => { const v = dv.getInt16(o, true); o += 2; return v; };
    const i32 = () => { const v = dv.getInt32(o, true); o += 4; return v; };
    const f32 = () => { const v = dv.getFloat32(o, true); o += 4; return v; };
    const f64 = () => { const v = dv.getFloat64(o, true); o += 8; return v; };
    const u8 = () => bytes[o++];
    const fixo = n => { const s = lat1.decode(bytes.subarray(o, o + n)); o += n; return s.replace(/\0/g, "").trim(); };
    const str = () => { const n = i16(); return n > 0 ? fixo(n) : ""; };
    const pula = n => { o += n; };

    const versao = i16();
    if (fixo(10) !== "TrackMaker") throw new Error("não é um arquivo do GPS TrackMaker");
    if (versao !== 211) throw new Error("versão de GTM não suportada (" + versao + "); salve como GTM 2.11");
    pula(15);
    const nEstilosWp = i32(); pula(4);
    const nWp = i32(), nTr = i32(), nRt = i32();
    pula(16);
    const nImg = i32(), nEstilosTr = i32();
    pula(28); str(); str(); str(); str();
    pula(34);
    const datum = datumGTM(i16());
    pula(22);

    let aviso = null, conv = null;
    if (datum === "desconhecido") aviso = "datum do GTM não reconhecido; mantive as coordenadas como WGS 84";
    else if (datum) {
      conv = deps.proj4("+proj=longlat " + datum.elips + " +towgs84=" + datum.towgs84.join(",") + " +no_defs", "EPSG:4326");
      aviso = "coordenadas convertidas de " + datum.nome + " para WGS 84";
    }
    const ll = (lat, lon, alt) => {
      const xy = conv ? conv.forward([lon, lat]) : [lon, lat];
      return alt !== GTM_ALT_DESCONHECIDA && isFinite(alt) && Math.abs(alt) < 1e6 && alt !== 0 ? [xy[0], xy[1], +alt.toFixed(2)] : [xy[0], xy[1]];
    };
    const data = t => t > 0 ? new Date((t + GTM_EPOCA) * 1000).toISOString().slice(0, 19).replace("T", " ") : null;

    for (let i = 0; i < nImg; i++) { str(); str(); pula(30); }

    const feicoes = [];
    for (let i = 0; i < nWp; i++) {
      const lat = f64(), lon = f64(), curto = fixo(10), desc = str();
      i16(); pula(1); const t = i32(); pula(2); const alt = f32(); pula(2);
      const props = { nome: curto };
      if (desc) props.descricao = desc;
      const d = data(t); if (d) props.data = d;
      feicoes.push({ type: "Feature", properties: props, geometry: { type: "Point", coordinates: ll(lat, lon, alt) } });
    }
    if (nWp) for (let i = 0; i < nEstilosWp; i++) { pula(4); str(); pula(24); }

    const trilhas = [];
    for (let i = 0; i < nTr; i++) {
      const lat = f64(), lon = f64(); i32(); const novo = u8(); const alt = f32();
      if (novo || !trilhas.length) trilhas.push([]);
      trilhas[trilhas.length - 1].push(ll(lat, lon, alt));
    }
    const nomesTr = [];
    for (let i = 0; i < nEstilosTr; i++) { nomesTr.push(str()); pula(12); }
    trilhas.forEach((pts, i) => {
      const nomeT = nomesTr[i] || "Trilha " + (i + 1);
      const fechada = pts.length >= 4 && pts[0][0] === pts[pts.length - 1][0] && pts[0][1] === pts[pts.length - 1][1];
      const geometry = fechada && deps.fechadasViramPoligono !== false
        ? { type: "Polygon", coordinates: [pts] }
        : { type: "LineString", coordinates: pts };
      feicoes.push({ type: "Feature", properties: { nome: nomeT, tipo: "trilha" }, geometry });
    });

    const rotas = [];
    for (let i = 0; i < nRt; i++) {
      const lat = f64(), lon = f64(); fixo(10); str(); const nomeR = str();
      i16(); pula(1); const novo = u8(); pula(6); const alt = f32(); pula(2);
      if (novo || !rotas.length) rotas.push({ nome: nomeR, pts: [] });
      rotas[rotas.length - 1].pts.push(ll(lat, lon, alt));
    }
    rotas.forEach((r, i) => {
      if (r.pts.length >= 2) feicoes.push({ type: "Feature", properties: { nome: r.nome || "Rota " + (i + 1), tipo: "rota" }, geometry: { type: "LineString", coordinates: r.pts } });
    });

    return [{ nome: semExtensao(nome), feicoes, aviso }];
  }

  /* ================= Leitura: Shapefile ================= */

  function lerDBF(bytes, cpg) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const n = dv.getUint32(4, true), tamCab = dv.getUint16(8, true), tamReg = dv.getUint16(10, true);
    let rotulo = null;
    if (cpg) {
      const c = cpg.trim().toLowerCase();
      rotulo = /utf-?8|65001/.test(c) ? "utf-8" : /1252/.test(c) ? "windows-1252" : /8859-?1\b|latin-?1/.test(c) ? "iso-8859-1" : /850/.test(c) ? "ibm850" : c;
    } else if (bytes[29] === 0x57 || bytes[29] === 0x03) rotulo = "windows-1252";
    const campos = [];
    for (let o = 32; o < tamCab - 1 && bytes[o] !== 0x0d; o += 32) {
      let fim = o; while (fim < o + 11 && bytes[fim]) fim++;
      campos.push({ nome: new TextDecoder("latin1").decode(bytes.subarray(o, fim)), tipo: String.fromCharCode(bytes[o + 11]), tam: bytes[o + 16] });
    }
    const regs = [];
    for (let i = 0; i < n; i++) {
      const o = tamCab + i * tamReg;
      if (o + tamReg > bytes.length) break;
      const apagado = bytes[o] === 0x2a;
      const props = {};
      let p = o + 1;
      for (const c of campos) {
        const bruto = bytes.subarray(p, p + c.tam);
        p += c.tam;
        let v = decodificarTexto(bruto, rotulo).replace(/\0/g, "").trim();
        if (v === "") continue;
        if (c.tipo === "N" || c.tipo === "F") { const x = Number(v); if (!isFinite(x)) continue; v = x; }
        else if (c.tipo === "D" && /^\d{8}$/.test(v)) v = v.slice(0, 4) + "-" + v.slice(4, 6) + "-" + v.slice(6);
        else if (c.tipo === "L") { if (/[?]/.test(v)) continue; v = /[YyTt]/.test(v) ? "sim" : "não"; }
        props[c.nome] = v;
      }
      regs.push({ props, apagado });
    }
    return regs;
  }

  function lerSHP(bytes) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (dv.getInt32(0, false) !== 9994) throw new Error("o .shp está corrompido ou não é um shapefile");
    const tamTotal = dv.getInt32(24, false) * 2;
    const geoms = [];
    let o = 100;
    while (o + 8 <= Math.min(tamTotal, bytes.length)) {
      const tam = dv.getInt32(o + 4, false) * 2;
      const c = o + 8;
      o = c + tam;
      const tipo = dv.getInt32(c, true);
      const temZ = tipo === 11 || tipo === 13 || tipo === 15 || tipo === 18;
      if (tipo === 0) { geoms.push(null); continue; }
      if (tipo === 1 || tipo === 11 || tipo === 21) {
        const pt = [dv.getFloat64(c + 4, true), dv.getFloat64(c + 12, true)];
        if (temZ) { const z = dv.getFloat64(c + 20, true); if (isFinite(z) && z !== 0) pt.push(z); }
        geoms.push({ tipo: "ponto", partes: [[pt]] });
        continue;
      }
      if (tipo === 8 || tipo === 18 || tipo === 28) {
        const np = dv.getInt32(c + 36, true), pts = [];
        for (let i = 0; i < np; i++) pts.push([dv.getFloat64(c + 40 + i * 16, true), dv.getFloat64(c + 48 + i * 16, true)]);
        if (temZ) { const zo = c + 40 + np * 16 + 16; pts.forEach((p, i) => { const z = dv.getFloat64(zo + i * 8, true); if (isFinite(z) && z !== 0) p.push(z); }); }
        geoms.push({ tipo: "multiponto", partes: [pts] });
        continue;
      }
      if ([3, 13, 23, 5, 15, 25].includes(tipo)) {
        const nPartes = dv.getInt32(c + 36, true), nPts = dv.getInt32(c + 40, true);
        const inicios = [];
        for (let i = 0; i < nPartes; i++) inicios.push(dv.getInt32(c + 44 + i * 4, true));
        const base = c + 44 + nPartes * 4;
        const pts = [];
        for (let i = 0; i < nPts; i++) pts.push([dv.getFloat64(base + i * 16, true), dv.getFloat64(base + 8 + i * 16, true)]);
        if (temZ) { const zo = base + nPts * 16 + 16; pts.forEach((p, i) => { const z = dv.getFloat64(zo + i * 8, true); if (isFinite(z) && z !== 0) p.push(z); }); }
        const partes = inicios.map((ini, i) => pts.slice(ini, i + 1 < nPartes ? inicios[i + 1] : nPts));
        geoms.push({ tipo: tipo % 10 === 3 ? "linha" : "poligono", partes });
        continue;
      }
      geoms.push(undefined); // tipo não suportado (MultiPatch)
    }
    return geoms;
  }

  function geomParaGeoJSON(g) {
    if (g.tipo === "ponto") return { type: "Point", coordinates: g.partes[0][0] };
    if (g.tipo === "multiponto") return g.partes[0].length === 1 ? { type: "Point", coordinates: g.partes[0][0] } : { type: "MultiPoint", coordinates: g.partes[0] };
    if (g.tipo === "linha") return g.partes.length === 1 ? { type: "LineString", coordinates: g.partes[0] } : { type: "MultiLineString", coordinates: g.partes };
    // polígono: anéis no sentido horário são externos, anti-horário são furos
    const externos = [], furos = [];
    for (const anel of g.partes) { if (anel.length < 4) continue; (areaAssinada(anel) <= 0 ? externos : furos).push(anel); }
    if (!externos.length) { externos.push(...furos); furos.length = 0; }
    const pols = externos.map(a => [a]);
    for (const f of furos) {
      const dono = pols.find(p => pontoNoAnel(f[0], p[0])) || pols[0];
      dono.push(f);
    }
    return pols.length === 1 ? { type: "Polygon", coordinates: pols[0] } : { type: "MultiPolygon", coordinates: pols };
  }

  function lerShapefile(nome, partes, opcoes, deps) {
    if (!partes.shp) throw new Error("falta o arquivo .shp (selecione o .shp junto com o .dbf e o .prj)");
    const geoms = lerSHP(partes.shp);
    const regs = partes.dbf ? lerDBF(partes.dbf, partes.cpg ? new TextDecoder().decode(partes.cpg) : null) : [];
    const todos = [];
    geoms.forEach(g => g && g.partes.forEach(p => todos.push(...p)));
    const proj = projecaoDeEntrada(partes.prj ? decodificarTexto(partes.prj) : "", todos.length ? caixa(todos) : [0, 0, 0, 0], opcoes, deps.proj4);
    if (proj.f) for (const p of new Set(todos)) { const z = p[2]; const xy = proj.f(p); p[0] = xy[0]; p[1] = xy[1]; if (z !== undefined) p[2] = z; }
    const feicoes = [];
    geoms.forEach((g, i) => {
      const r = regs[i] || { props: {} };
      if (r.apagado) return;
      feicoes.push({ type: "Feature", properties: r.props, geometry: g ? geomParaGeoJSON(g) : null });
    });
    const avisos = [];
    if (proj.aviso) avisos.push(proj.aviso);
    if (!partes.dbf) avisos.push("sem .dbf: as feições ficaram sem atributos");
    if (geoms.some(g => g === undefined)) avisos.push("algumas geometrias de tipo não suportado foram ignoradas");
    return [{ nome, feicoes, aviso: avisos.join("; ") || null, origemProj: proj.nome }];
  }

  /* ================= Separação por tipo de geometria ================= */

  function separar(feicoes, extra) {
    const out = { pontos: [], linhas: [], poligonos: [], semGeometria: 0 };
    const limpa = c => c.filter(p => p && isFinite(p[0]) && isFinite(p[1]));
    for (const f of feicoes) {
      const props = Object.assign({}, f.properties, extra);
      if (!f.geometry) { out.semGeometria++; continue; }
      const pts = [], lins = [], pols = [];
      (function abre(g) {
        if (!g) return;
        switch (g.type) {
          case "Point": if (g.coordinates && g.coordinates.length >= 2) pts.push(g.coordinates); break;
          case "MultiPoint": g.coordinates.forEach(c => pts.push(c)); break;
          case "LineString": lins.push(limpa(g.coordinates)); break;
          case "MultiLineString": g.coordinates.forEach(c => lins.push(limpa(c))); break;
          case "Polygon": pols.push(g.coordinates.map(limpa)); break;
          case "MultiPolygon": g.coordinates.forEach(pl => pols.push(pl.map(limpa))); break;
          case "GeometryCollection": g.geometries.forEach(abre); break;
        }
      })(f.geometry);
      pts.forEach(c => out.pontos.push({ coords: c, props }));
      const linhasOk = lins.filter(l => l.length >= 2);
      if (linhasOk.length) out.linhas.push({ partes: linhasOk, props });
      const polsOk = pols.map(pl => pl.filter(r => r.length >= 3)).filter(pl => pl.length);
      if (polsOk.length) out.poligonos.push({ poligonos: polsOk, props });
      if (!pts.length && !linhasOk.length && !polsOk.length) out.semGeometria++;
    }
    return out;
  }

  /* ================= Escrita: Shapefile ================= */

  function nomeCampo(k, usados) {
    let n = String(k).normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^A-Za-z0-9_]/g, "_")
      .replace(/_+/g, "_").replace(/^_|_$/g, "") || "campo";
    if (/^\d/.test(n)) n = "c" + n;
    n = n.slice(0, 10);
    let final = n, i = 2;
    while (usados.has(final.toLowerCase())) final = n.slice(0, 10 - String(i).length - 1) + "_" + i++;
    usados.add(final.toLowerCase());
    return final;
  }

  function ehNumero(v) {
    if (typeof v === "number") return isFinite(v);
    if (typeof v !== "string") return false;
    const s = v.trim();
    return /^-?\d+(\.\d+)?$/.test(s) && !/^-?0\d/.test(s) && s.replace(/[-.]/g, "").length <= 15;
  }

  function cortaBytes(s, max) {
    const b = enc.encode(s);
    if (b.length <= max) return b;
    let fim = max;
    while (fim > 0 && (b[fim] & 0xc0) === 0x80) fim--; // não corta um caractere acentuado ao meio
    return b.subarray(0, fim);
  }

  function montarCampos(registros) {
    const chaves = [], vistas = new Set();
    for (const r of registros) for (const k of Object.keys(r.props)) if (!vistas.has(k)) { vistas.add(k); chaves.push(k); }
    const frente = ["nome", "descricao", "pasta", "arquivo"], fim = ["lon", "lat", "altitude", "utm_e", "utm_n"];
    const rank = k => frente.includes(k) ? frente.indexOf(k) : fim.includes(k) ? 100 + fim.indexOf(k) : 50;
    chaves.sort((a, b) => rank(a) - rank(b));
    if (!chaves.length) chaves.push("nome");
    const usados = new Set();
    return chaves.map(k => {
      const vals = registros.map(r => r.props[k]).filter(v => v !== undefined && v !== null && v !== "");
      if (vals.length && vals.every(ehNumero)) {
        let dec = 0, inteiro = 1;
        for (const v of vals) {
          const s = String(typeof v === "number" ? +v.toPrecision(15) : v.trim());
          if (/e/i.test(s)) { dec = 8; inteiro = Math.max(inteiro, 10); continue; }
          const [i, d] = s.replace("-", "").split(".");
          inteiro = Math.max(inteiro, i.length + (s.startsWith("-") ? 1 : 0));
          if (d) dec = Math.max(dec, Math.min(8, d.length));
        }
        const tam = inteiro + (dec ? dec + 1 : 0);
        if (tam <= 19) return { chave: k, nome: nomeCampo(k, usados), tipo: "N", tam, dec };
      }
      let tam = 1;
      for (const v of vals) tam = Math.max(tam, enc.encode(String(v)).length);
      return { chave: k, nome: nomeCampo(k, usados), tipo: "C", tam: Math.min(254, tam), dec: 0 };
    });
  }

  function escreverDBF(registros, campos) {
    const tamRegistro = 1 + campos.reduce((s, c) => s + c.tam, 0);
    const tamCab = 32 + 32 * campos.length + 1;
    const buf = new Uint8Array(tamCab + tamRegistro * registros.length + 1);
    const dv = new DataView(buf.buffer);
    const hoje = new Date();
    buf[0] = 0x03; buf[1] = hoje.getFullYear() - 1900; buf[2] = hoje.getMonth() + 1; buf[3] = hoje.getDate();
    dv.setUint32(4, registros.length, true);
    dv.setUint16(8, tamCab, true);
    dv.setUint16(10, tamRegistro, true);
    campos.forEach((c, i) => {
      const o = 32 + i * 32;
      buf.set(enc.encode(c.nome), o);
      buf[o + 11] = c.tipo.charCodeAt(0);
      buf[o + 16] = c.tam;
      buf[o + 17] = c.dec;
    });
    buf[tamCab - 1] = 0x0d;
    let o = tamCab;
    for (const r of registros) {
      buf[o] = 0x20;
      let p = o + 1;
      for (const c of campos) {
        buf.fill(0x20, p, p + c.tam);
        const v = r.props[c.chave];
        if (v !== undefined && v !== null && v !== "") {
          if (c.tipo === "N") { const s = Number(v).toFixed(c.dec).slice(0, c.tam); buf.set(enc.encode(s), p + c.tam - s.length); }
          else buf.set(cortaBytes(String(v), c.tam), p);
        }
        p += c.tam;
      }
      o += tamRegistro;
    }
    buf[o] = 0x1a;
    return buf;
  }

  function escreverSHP(tipoShp, conteudos, caixaTotal) {
    const total = 100 + conteudos.reduce((s, c) => s + 8 + c.length, 0);
    const shp = new Uint8Array(total), shx = new Uint8Array(100 + 8 * conteudos.length);
    const ds = new DataView(shp.buffer), dx = new DataView(shx.buffer);
    for (const [dv, len] of [[ds, total], [dx, shx.length]]) {
      dv.setInt32(0, 9994, false);
      dv.setInt32(24, len / 2, false);
      dv.setInt32(28, 1000, true);
      dv.setInt32(32, tipoShp, true);
      caixaTotal.forEach((v, i) => dv.setFloat64(36 + i * 8, v, true));
    }
    let o = 100;
    conteudos.forEach((c, i) => {
      ds.setInt32(o, i + 1, false);
      ds.setInt32(o + 4, c.length / 2, false);
      shp.set(c, o + 8);
      dx.setInt32(100 + i * 8, o / 2, false);
      dx.setInt32(104 + i * 8, c.length / 2, false);
      o += 8 + c.length;
    });
    return { shp, shx };
  }

  function registroPartes(tipoShp, partes) {
    const todos = partes.flat(), n = todos.length, np = partes.length;
    const buf = new Uint8Array(44 + 4 * np + 16 * n);
    const dv = new DataView(buf.buffer);
    dv.setInt32(0, tipoShp, true);
    caixa(todos).forEach((v, i) => dv.setFloat64(4 + i * 8, v, true));
    dv.setInt32(36, np, true);
    dv.setInt32(40, n, true);
    let idx = 0;
    partes.forEach((p, i) => { dv.setInt32(44 + i * 4, idx, true); idx += p.length; });
    let o = 44 + 4 * np;
    for (const p of todos) { dv.setFloat64(o, p[0], true); dv.setFloat64(o + 8, p[1], true); o += 16; }
    return buf;
  }

  function camadaSHP(tipo, registros, proj) {
    const P = proj.f || (c => [c[0], c[1]]);
    const conteudos = [], todos = [];
    let tipoShp;
    // "NOME" e "nome" viram a mesma coluna (DBF não diferencia maiúsculas)
    const canon = new Map();
    for (const r of registros) {
      const p = {};
      for (const [k, v] of Object.entries(r.props)) {
        const l = k.toLowerCase();
        if (!canon.has(l)) canon.set(l, k);
        const ck = canon.get(l);
        if (p[ck] === undefined || p[ck] === null || p[ck] === "") p[ck] = v;
      }
      r.props = p;
    }
    if (tipo === "pontos") {
      tipoShp = 1;
      for (const r of registros) {
        const c = r.coords, xy = P(c);
        r.props = Object.assign({}, r.props, { lon: +c[0].toFixed(7), lat: +c[1].toFixed(7) });
        if (c.length > 2 && isFinite(c[2]) && c[2] !== 0) r.props.altitude = +(+c[2]).toFixed(2);
        if (proj.utm) { r.props.utm_e = +xy[0].toFixed(2); r.props.utm_n = +xy[1].toFixed(2); }
        const b = new Uint8Array(20), dv = new DataView(b.buffer);
        dv.setInt32(0, 1, true); dv.setFloat64(4, xy[0], true); dv.setFloat64(12, xy[1], true);
        conteudos.push(b); todos.push(xy);
      }
    } else if (tipo === "linhas") {
      tipoShp = 3;
      for (const r of registros) {
        const partes = r.partes.map(l => l.map(P));
        conteudos.push(registroPartes(3, partes)); partes.forEach(p => todos.push(...p));
      }
    } else {
      tipoShp = 5;
      for (const r of registros) {
        const aneis = [];
        for (const pol of r.poligonos) pol.forEach((anel, i) => {
          let a = fechaAnel(anel.map(P));
          const area = areaAssinada(a);
          if ((i === 0 && area > 0) || (i > 0 && area < 0)) a = a.slice().reverse(); // externo horário, furo anti-horário
          aneis.push(a);
        });
        conteudos.push(registroPartes(5, aneis)); aneis.forEach(p => todos.push(...p));
      }
    }
    const { shp, shx } = escreverSHP(tipoShp, conteudos, todos.length ? caixa(todos) : [0, 0, 0, 0]);
    return { shp, shx, dbf: escreverDBF(registros, montarCampos(registros)), prj: enc.encode(proj.prj), cpg: enc.encode("UTF-8"), n: registros.length };
  }

  /* ================= Escrita: KML ================= */

  const esc = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const CAMPOS_NOME = ["nome", "name", "nome_ponto", "ponto", "id_ponto", "codigo", "código", "label", "rotulo", "id", "fid"];

  function campoNome(feicoes) {
    const chaves = new Set();
    feicoes.forEach(f => Object.keys(f.properties || {}).forEach(k => chaves.add(k)));
    const lista = [...chaves];
    for (const alvo of CAMPOS_NOME) { const k = lista.find(c => c.toLowerCase() === alvo); if (k) return k; }
    return lista.find(k => feicoes.some(f => typeof f.properties[k] === "string")) || null;
  }

  const fmt = n => (Math.round(n * 1e8) / 1e8).toString();
  const coordKML = c => fmt(c[0]) + "," + fmt(c[1]) + (c.length > 2 && isFinite(c[2]) ? "," + (Math.round(c[2] * 100) / 100) : "");

  function geomKML(g) {
    switch (g.type) {
      case "Point": return "<Point><coordinates>" + coordKML(g.coordinates) + "</coordinates></Point>";
      case "LineString": return "<LineString><tessellate>1</tessellate><coordinates>" + g.coordinates.map(coordKML).join(" ") + "</coordinates></LineString>";
      case "Polygon": return "<Polygon><tessellate>1</tessellate>" + g.coordinates.map((r, i) =>
        (i ? "<innerBoundaryIs>" : "<outerBoundaryIs>") + "<LinearRing><coordinates>" + fechaAnel(r).map(coordKML).join(" ") +
        "</coordinates></LinearRing>" + (i ? "</innerBoundaryIs>" : "</outerBoundaryIs>")).join("") + "</Polygon>";
      case "MultiPoint": return "<MultiGeometry>" + g.coordinates.map(c => geomKML({ type: "Point", coordinates: c })).join("") + "</MultiGeometry>";
      case "MultiLineString": return "<MultiGeometry>" + g.coordinates.map(c => geomKML({ type: "LineString", coordinates: c })).join("") + "</MultiGeometry>";
      case "MultiPolygon": return "<MultiGeometry>" + g.coordinates.map(c => geomKML({ type: "Polygon", coordinates: c })).join("") + "</MultiGeometry>";
      case "GeometryCollection": return "<MultiGeometry>" + g.geometries.map(geomKML).join("") + "</MultiGeometry>";
    }
    return "";
  }

  function estiloDe(g) {
    const t = g.type === "GeometryCollection" ? (g.geometries[0] || {}).type || "" : g.type;
    return /Point/.test(t) ? "#ponto" : /Line/.test(t) ? "#linha" : "#area";
  }

  function escreverKML(nomeDoc, camadas) {
    const partes = ['<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2">\n<Document>\n<name>' + esc(nomeDoc) + "</name>",
      '<Style id="ponto"><IconStyle><color>ff1d4fe0</color><scale>1.1</scale><Icon><href>http://maps.google.com/mapfiles/kml/shapes/placemark_circle.png</href></Icon></IconStyle><LabelStyle><scale>0.8</scale></LabelStyle></Style>',
      '<Style id="linha"><LineStyle><color>ff1d4fe0</color><width>2.5</width></LineStyle></Style>',
      '<Style id="area"><LineStyle><color>ff1d4fe0</color><width>2</width></LineStyle><PolyStyle><color>551d4fe0</color></PolyStyle></Style>'];
    let total = 0;
    for (const cam of camadas) {
      const kNome = campoNome(cam.feicoes);
      if (camadas.length > 1) partes.push("<Folder><name>" + esc(cam.nome) + "</name>");
      cam.feicoes.forEach((f, i) => {
        if (!f.geometry) return;
        const g = geomKML(f.geometry);
        if (!g) return;
        const p = f.properties || {};
        const nome = kNome && p[kNome] != null && p[kNome] !== "" ? p[kNome] : cam.nome + " " + (i + 1);
        let s = "<Placemark><name>" + esc(nome) + "</name>";
        if (p.descricao) s += "<description>" + esc(p.descricao) + "</description>";
        s += "<styleUrl>" + estiloDe(f.geometry) + "</styleUrl>";
        const extras = Object.entries(p).filter(([k, v]) => v !== null && v !== undefined && v !== "" && k !== "descricao");
        if (extras.length) s += "<ExtendedData>" + extras.map(([k, v]) => '<Data name="' + esc(k) + '"><value>' + esc(v) + "</value></Data>").join("") + "</ExtendedData>";
        partes.push(s + g + "</Placemark>");
        total++;
      });
      if (camadas.length > 1) partes.push("</Folder>");
    }
    partes.push("</Document>\n</kml>\n");
    return { bytes: enc.encode(partes.join("\n")), total };
  }

  /* ================= Escrita: GTM ================= */

  const GTM_ESTILOS_WP = new Uint8Array([
    0xf5,0xff,0xff,0xff,0x0f,0x00,...enc.encode("Times New Roman"),0x00,0x00,0x00,0x00,0x00,0x90,0x01,
    0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,
    0xf5,0xff,0xff,0xff,0x0f,0x00,...enc.encode("Times New Roman"),0x01,0x00,0x00,0x00,0x00,0x90,0x01,
    0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,
    0xf5,0xff,0xff,0xff,0x0f,0x00,...enc.encode("Times New Roman"),0x02,0x00,0x00,0x00,0x00,0x90,0x01,
    0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,
    0xf5,0xff,0xff,0xff,0x0f,0x00,...enc.encode("Times New Roman"),0x03,0x00,0x00,0x00,0x00,0x90,0x01,
    0,0,0,0,0,0,0x8b,0xff,0xff,0xff,0xff,0,0,0,0,0,0x01
  ]);

  function latin1(s) {
    const t = String(s).normalize("NFC");
    const b = new Uint8Array(t.length);
    for (let i = 0; i < t.length; i++) { const c = t.charCodeAt(i); b[i] = c < 256 ? c : 0x3f; }
    return b;
  }

  function escreverGTM(camadas) {
    const wps = [], trilhas = [];
    let ignoradas = 0;
    for (const cam of camadas) {
      const kNome = campoNome(cam.feicoes);
      cam.feicoes.forEach((f, i) => {
        const p = f.properties || {};
        const nome = String(kNome && p[kNome] != null && p[kNome] !== "" ? p[kNome] : cam.nome + " " + (i + 1));
        const resto = Object.entries(p).filter(([k, v]) => k !== kNome && v !== null && v !== undefined && v !== "")
          .map(([k, v]) => k === "descricao" ? String(v) : k + ": " + v).join("; ");
        const sep = separar([f], {});
        if (!sep.pontos.length && !sep.linhas.length && !sep.poligonos.length) { ignoradas++; return; }
        sep.pontos.forEach(r => wps.push({ c: r.coords, nome, desc: ((nome.length > 10 ? nome + (resto ? " - " : "") : "") + resto).slice(0, 250) }));
        sep.linhas.forEach(r => r.partes.forEach(l => trilhas.push({ nome, pts: l })));
        sep.poligonos.forEach(r => r.poligonos.forEach(pl => pl.forEach(a => trilhas.push({ nome, pts: fechaAnel(a) }))));
      });
    }
    const nTr = trilhas.reduce((s, t) => s + t.pts.length, 0);
    const todos = wps.map(w => w.c).concat(...trilhas.map(t => t.pts));
    const cx = todos.length ? caixa(todos) : [0, 0, 0, 0];

    const blocos = [];
    let buf = new Uint8Array(4096), dv = new DataView(buf.buffer), o = 0;
    const garante = n => { if (o + n > buf.length) { blocos.push(buf.subarray(0, o)); buf = new Uint8Array(Math.max(4096, n)); dv = new DataView(buf.buffer); o = 0; } };
    const i8 = v => { garante(1); buf[o++] = v & 0xff; };
    const i16 = v => { garante(2); dv.setInt16(o, v, true); o += 2; };
    const u16 = v => { garante(2); dv.setUint16(o, v, true); o += 2; };
    const i32 = v => { garante(4); dv.setInt32(o, v, true); o += 4; };
    const f32 = v => { garante(4); dv.setFloat32(o, v, true); o += 4; };
    const f64 = v => { garante(8); dv.setFloat64(o, v, true); o += 8; };
    const bytes = b => { garante(b.length); buf.set(b, o); o += b.length; };
    const str = s => { const b = latin1(s || "").slice(0, 32000); i16(b.length); bytes(b); };
    const fixo = (s, n) => { const b = new Uint8Array(n).fill(0x20); b.set(latin1(s).slice(0, n)); bytes(b); };
    const nulos = n => bytes(new Uint8Array(n));
    const alt = c => c.length > 2 && isFinite(c[2]) ? c[2] : GTM_ALT_DESCONHECIDA;

    // Cabeçalho
    i16(211); fixo("TrackMaker", 10);
    [0, 0, 8, 0, 0, 0, 0].forEach(i8);
    i32(0); i32(16777215); i32(wps.length ? 4 : 0); i32(0);
    i32(wps.length); i32(nTr); i32(0);
    f32(cx[2]); f32(cx[0]); f32(cx[3]); f32(cx[1]);
    i32(0); i32(trilhas.length); f32(0); f32(0);
    for (let i = 0; i < 10; i++) u16(0);
    str("Times New Roman"); str(""); str(""); str("");
    nulos(34); i16(217); nulos(22); // datum WGS 84

    for (const w of wps) {
      f64(w.c[1]); f64(w.c[0]); fixo(w.nome, 10); str(w.desc);
      i16(48); i8(3); i32(0); i16(0); f32(alt(w.c)); i16(0);
    }
    if (wps.length) bytes(GTM_ESTILOS_WP);
    for (const t of trilhas) t.pts.forEach((c, i) => { f64(c[1]); f64(c[0]); i32(0); i8(i === 0 ? 1 : 0); f32(alt(c)); });
    for (const t of trilhas) { str(t.nome); i8(1); i32(0); f32(0); i8(0); i16(0); }
    blocos.push(buf.subarray(0, o));

    const total = blocos.reduce((s, b) => s + b.length, 0);
    const out = new Uint8Array(total);
    let p = 0;
    for (const b of blocos) { out.set(b, p); p += b.length; }
    return { bytes: out, pontos: wps.length, trilhas: trilhas.length, ignoradas };
  }

  /* ================= GPX (GPS Garmin e outros) ================= */

  function lerGPX(nome, buffer, deps) {
    const doc = new deps.DOMParser().parseFromString(decodificarXML(new Uint8Array(buffer)), "text/xml");
    if (doc.getElementsByTagName("parsererror").length || !doc.getElementsByTagName("gpx").length) throw new Error("o arquivo não é um GPX válido");
    const MAPA = { name: "nome", desc: "descricao", cmt: "comentario", time: "data", sym: "simbolo", type: "tipo_gps", _gpxType: "tipo" };
    const TIPOS = { wpt: "ponto", trk: "trilha", rte: "rota" };
    const feicoes = deps.toGeoJSON.gpx(doc).features.map(f => {
      const p = {};
      for (const [k, v] of Object.entries(f.properties || {})) {
        if (v == null || v === "" || k === "coordinateProperties" || k === "links" || k === "link") continue;
        if (typeof v === "object") continue;
        p[MAPA[k] || k] = k === "_gpxType" ? (TIPOS[v] || v) : k === "desc" || k === "cmt" ? textoDeHTML(String(v)) : v;
      }
      return { type: "Feature", properties: p, geometry: f.geometry };
    });
    return [{ nome: semExtensao(nome), feicoes }];
  }

  function escreverGPX(nomeDoc, camadas) {
    const xml = s => esc(String(s)).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "");
    const n8 = v => (Math.round(v * 1e8) / 1e8).toString();
    const wpts = [], trks = [];
    for (const cam of camadas) {
      const kNome = campoNome(cam.feicoes);
      cam.feicoes.forEach((f, i) => {
        const p = f.properties || {};
        const nome = String(kNome && p[kNome] != null && p[kNome] !== "" ? p[kNome] : cam.nome + " " + (i + 1));
        const desc = Object.entries(p).filter(([k, v]) => k !== kNome && v !== null && v !== undefined && v !== "")
          .map(([k, v]) => k === "descricao" ? String(v) : k + ": " + v).join("; ");
        const sep = separar([f], {});
        const pt = (c, tag) => `<${tag} lat="${n8(c[1])}" lon="${n8(c[0])}">${c.length > 2 && isFinite(c[2]) ? `<ele>${+(+c[2]).toFixed(2)}</ele>` : ""}`;
        sep.pontos.forEach(r => wpts.push(pt(r.coords, "wpt") + `<name>${xml(nome)}</name>${desc ? `<desc>${xml(desc)}</desc>` : ""}</wpt>`));
        const segs = [];
        sep.linhas.forEach(r => r.partes.forEach(l => segs.push(l)));
        sep.poligonos.forEach(r => r.poligonos.forEach(pl => pl.forEach(a => segs.push(fechaAnel(a)))));
        if (segs.length) trks.push(`<trk><name>${xml(nome)}</name>${desc ? `<desc>${xml(desc)}</desc>` : ""}` +
          segs.map(s => "<trkseg>" + s.map(c => pt(c, "trkpt") + "</trkpt>").join("") + "</trkseg>").join("") + "</trk>");
      });
    }
    const txt = `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Aryna Conversões" xmlns="http://www.topografix.com/GPX/1/1">\n<metadata><name>${xml(nomeDoc)}</name></metadata>\n` +
      wpts.join("\n") + (wpts.length ? "\n" : "") + trks.join("\n") + "\n</gpx>\n";
    return { bytes: enc.encode(txt), pontos: wpts.length, trilhas: trks.length };
  }

  /* ================= GeoJSON ================= */

  function lerGeoJSON(nome, buffer, opcoes, deps) {
    let g;
    try { g = JSON.parse(decodificarTexto(new Uint8Array(buffer)).replace(/^﻿/, "")); }
    catch (e) { throw new Error("o arquivo não é um GeoJSON válido"); }
    let feicoes;
    if (g && g.type === "FeatureCollection") feicoes = g.features || [];
    else if (g && g.type === "Feature") feicoes = [g];
    else if (g && g.type && g.coordinates || g && g.type === "GeometryCollection") feicoes = [{ type: "Feature", properties: {}, geometry: g }];
    else throw new Error("o arquivo não é um GeoJSON válido");
    feicoes = feicoes.filter(f => f && f.type === "Feature").map(f => ({ type: "Feature", properties: Object.assign({}, f.properties || {}), geometry: f.geometry || null }));
    // GeoJSON é WGS 84 (RFC 7946); arquivos antigos podem trazer "crs" com outro sistema
    let aviso = null;
    const crsNome = g.crs && g.crs.properties && g.crs.properties.name ? String(g.crs.properties.name) : "";
    const m = crsNome.match(/EPSG:{1,2}(\d+)/i);
    const epsg = m ? +m[1] : null;
    let conv = null;
    if (epsg && epsg !== 4326 && epsg !== 4674 && epsg !== 4258) {
      let def = null, nomeSis = "EPSG:" + epsg;
      if (epsg >= 31971 && epsg <= 31976) def = defUTM(epsg - 31954, false);
      else if (epsg >= 31977 && epsg <= 31985) def = defUTM(epsg - 31960, true);
      else if (epsg >= 32601 && epsg <= 32660) def = "+proj=utm +zone=" + (epsg - 32600) + " +datum=WGS84 +units=m +no_defs";
      else if (epsg >= 32701 && epsg <= 32760) def = "+proj=utm +zone=" + (epsg - 32700) + " +south +datum=WGS84 +units=m +no_defs";
      else if (epsg === 3857 || epsg === 900913) def = "EPSG:3857";
      if (!def) throw new Error("sistema de coordenadas " + nomeSis + " do GeoJSON não suportado");
      conv = deps.proj4(def, "EPSG:4326");
      aviso = "coordenadas convertidas de " + nomeSis + " para WGS 84";
    }
    if (conv) {
      const todas = [];
      feicoes.forEach(f => coordsDeGeom(f.geometry, todas));
      for (const p of new Set(todas)) { const z = p[2]; const xy = conv.forward([p[0], p[1]]); p[0] = xy[0]; p[1] = xy[1]; if (z !== undefined) p[2] = z; }
    }
    return [{ nome: semExtensao(nome), feicoes, aviso }];
  }

  function escreverGeoJSON(nomeDoc, camadas, juntas) {
    const arred = c => typeof c[0] === "number" ? c.map((v, i) => i < 2 ? Math.round(v * 1e8) / 1e8 : Math.round(v * 100) / 100) : c.map(arred);
    const geo = g => !g ? null : g.type === "GeometryCollection" ? { type: g.type, geometries: g.geometries.map(geo) } : { type: g.type, coordinates: arred(g.coordinates) };
    const feats = [];
    for (const cam of camadas) for (const f of cam.feicoes) {
      if (!f.geometry) continue;
      feats.push({ type: "Feature", properties: Object.assign({}, f.properties, juntas ? { arquivo: cam.nome } : {}), geometry: geo(f.geometry) });
    }
    const txt = '{"type":"FeatureCollection","name":' + JSON.stringify(nomeDoc) + ',"features":[\n' + feats.map(f => JSON.stringify(f)).join(",\n") + "\n]}\n";
    return { bytes: enc.encode(txt), total: feats.length };
  }

  /* ================= DXF (AutoCAD) ================= */

  function lerDXF(nome, buffer, opcoes, deps, prjTexto) {
    const bytes = new Uint8Array(buffer);
    if (new TextDecoder("latin1").decode(bytes.subarray(0, 22)).startsWith("AutoCAD Binary DXF")) throw new Error("DXF binário não é suportado; salve como DXF de texto (ASCII) no AutoCAD");
    const linhas = decodificarTexto(bytes).split(/\r?\n/);
    const pares = [];
    for (let i = 0; i + 1 < linhas.length; i += 2) { const c = parseInt(linhas[i].trim(), 10); if (isNaN(c)) continue; pares.push([c, linhas[i + 1].replace(/\s+$/, "")]); }
    // entidades da seção ENTITIES
    let i = 0;
    while (i < pares.length && !(pares[i][0] === 2 && pares[i][1].trim() === "ENTITIES" && pares[i - 1] && pares[i - 1][1].trim() === "SECTION")) i++;
    if (i >= pares.length) throw new Error("o arquivo não é um DXF válido (sem seção ENTITIES)");
    i++;
    const ents = [];
    let atual = null;
    for (; i < pares.length; i++) {
      const [c, v] = pares[i];
      if (c === 0) { if (v.trim() === "ENDSEC") break; atual = { tipo: v.trim(), g: [] }; ents.push(atual); continue; }
      if (atual) atual.g.push([c, v]);
    }
    const num = (e, c, def = 0) => { const p = e.g.find(x => x[0] === c); return p ? parseFloat(p[1]) : def; };
    const txt = (e, c) => { const p = e.g.find(x => x[0] === c); return p ? p[1].trim() : ""; };
    const todos = (e, c) => e.g.filter(x => x[0] === c).map(x => parseFloat(x[1]));
    const feicoes = [];
    const pt = (x, y, z) => z ? [x, y, z] : [x, y];
    const fechadasPoli = opcoes.fechadasViramPoligono !== false;
    const linhaOuArea = (pts, fechada, props) => {
      if (pts.length < 2) return;
      if (fechada && pts.length >= 3 && fechadasPoli) feicoes.push({ type: "Feature", properties: props, geometry: { type: "Polygon", coordinates: [fechaAnel(pts)] } });
      else feicoes.push({ type: "Feature", properties: props, geometry: { type: "LineString", coordinates: fechada ? fechaAnel(pts) : pts } });
    };
    for (let k = 0; k < ents.length; k++) {
      const e = ents[k], camada = txt(e, 8) || "0";
      const props = { camada, tipo: e.tipo.toLowerCase() };
      if (e.tipo === "POINT") feicoes.push({ type: "Feature", properties: props, geometry: { type: "Point", coordinates: pt(num(e, 10), num(e, 20), num(e, 30)) } });
      else if (e.tipo === "LINE") linhaOuArea([pt(num(e, 10), num(e, 20), num(e, 30)), pt(num(e, 11), num(e, 21), num(e, 31))], false, props);
      else if (e.tipo === "LWPOLYLINE") {
        const xs = todos(e, 10), ys = todos(e, 20), z = num(e, 38);
        linhaOuArea(xs.map((x, j) => pt(x, ys[j], z)), (num(e, 70) & 1) === 1, props);
      } else if (e.tipo === "POLYLINE") {
        const flags = num(e, 70);
        const pts = [];
        while (ents[k + 1] && ents[k + 1].tipo === "VERTEX") { k++; const vx = ents[k]; if (num(vx, 70) & (16 | 64 | 128)) continue; pts.push(pt(num(vx, 10), num(vx, 20), num(vx, 30))); }
        if (ents[k + 1] && ents[k + 1].tipo === "SEQEND") k++;
        if (flags & (16 | 64)) continue; // malhas 3D: ignora
        linhaOuArea(pts, (flags & 1) === 1, props);
      } else if (e.tipo === "TEXT" || e.tipo === "MTEXT") {
        const t = (txt(e, 1) + e.g.filter(x => x[0] === 3).map(x => x[1]).join("")).replace(/\\P/g, " ").replace(/\{\\[^;]*;|\\[A-Za-z][^;]*;|[{}]/g, "").replace(/%%[cdp]/gi, "").trim();
        if (t) feicoes.push({ type: "Feature", properties: Object.assign(props, { texto: t }), geometry: { type: "Point", coordinates: pt(num(e, 10), num(e, 20), num(e, 30)) } });
      } else if (e.tipo === "INSERT") {
        feicoes.push({ type: "Feature", properties: Object.assign(props, { bloco: txt(e, 2) }), geometry: { type: "Point", coordinates: pt(num(e, 10), num(e, 20), num(e, 30)) } });
      } else if (e.tipo === "HATCH") {
        // área hachurada: cada contorno (loop) vira um anel; o primeiro é o externo
        const g = e.g; let j = g.findIndex(x => x[0] === 91);
        if (j < 0) continue;
        const nLoops = parseInt(g[j][1], 10); j++;
        const aneis = [];
        const le = c => (g[j] && g[j][0] === c) ? parseFloat(g[j++][1]) : NaN;
        for (let l = 0; l < nLoops && j < g.length; l++) {
          while (j < g.length && g[j][0] !== 92) j++;
          const tipoLoop = parseInt(g[j++][1], 10), anel = [];
          if (tipoLoop & 2) { // polilinha
            const temBulge = le(72), _f = le(73), n = le(93);
            for (let v = 0; v < n; v++) { const x = le(10), y = le(20); if (temBulge) le(42); anel.push([x, y]); }
          } else { // arestas
            const n = le(93);
            for (let a = 0; a < n; a++) {
              const t = le(72);
              if (t === 1) { const x1 = le(10), y1 = le(20), x2 = le(11), y2 = le(21); if (!anel.length) anel.push([x1, y1]); anel.push([x2, y2]); }
              else if (t === 2) { const cx = le(10), cy = le(20), r = le(40), a1 = le(50), a2 = le(51), ccw = le(73);
                let ini = a1, fim = a2; if (ccw === 0) { ini = -a1; fim = -a2; } if (fim < ini) fim += 360;
                for (let q = 0; q <= 16; q++) { const ang = (ini + (fim - ini) * q / 16) * Math.PI / 180; anel.push([cx + r * Math.cos(ang), cy + r * Math.sin(ang) * (ccw === 0 ? -1 : 1)]); } }
              else { while (j < g.length && g[j][0] !== 72 && g[j][0] !== 97 && g[j][0] !== 92) j++; }
            }
          }
          if (anel.length >= 3) aneis.push(fechaAnel(anel));
        }
        if (aneis.length) feicoes.push({ type: "Feature", properties: Object.assign(props, { tipo: "area" }), geometry: { type: "Polygon", coordinates: aneis } });
      } else if (e.tipo === "SPLINE") {
        const fx = todos(e, 11), fy = todos(e, 21), cx = todos(e, 10), cy = todos(e, 20);
        const xs = fx.length >= 2 ? fx : cx, ys = fx.length >= 2 ? fy : cy;
        linhaOuArea(xs.map((x, j) => pt(x, ys[j])), (num(e, 70) & 1) === 1, props);
      }
    }
    // DXF não guarda sistema de coordenadas: usa o .prj ao lado, se houver; senão, graus = WGS 84 e metros = fuso escolhido
    const todas = [];
    feicoes.forEach(f => coordsDeGeom(f.geometry, todas));
    if (!todas.length) return [{ nome: semExtensao(nome), feicoes, aviso: "nenhum ponto, linha ou polilinha no DXF" }];
    const proj = projecaoDeEntrada(prjTexto || "", caixa(todas), opcoes, deps.proj4);
    if (proj.f) for (const p of new Set(todas)) { const z = p[2]; const xy = proj.f(p); p[0] = xy[0]; p[1] = xy[1]; if (z !== undefined) p[2] = z; } // Set: um vértice compartilhado é convertido uma vez só
    const precisaFuso = !prjTexto && /metros/.test(proj.aviso || "");
    const aviso = proj.aviso ? proj.aviso.replace("arquivo sem .prj e com coordenadas em metros;", "o DXF não guarda o sistema de coordenadas e está em metros;").replace("arquivo sem .prj;", "o DXF não guarda o sistema de coordenadas;") : null;
    return [{ nome: semExtensao(nome), feicoes, aviso, precisaFuso, origemProj: prjTexto ? proj.nome : (precisaFuso ? "DXF em metros: " : "DXF em graus: ") + proj.nome.replace(/^sem \.prj, considerei /, "considerei ") }];
  }

  function escreverDXF(camadas, proj, juntas) {
    const P = proj.f || (c => [c[0], c[1]]);
    const casas = proj.utm ? 3 : 8;
    const f = v => (+v).toFixed(casas);
    const nomeCamada = s => (String(s).normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase().replace(/[^A-Z0-9_$-]+/g, "_").replace(/^_+|_+$/g, "") || "CAMADA").slice(0, 31);
    const camadasDxf = new Map(); // nome -> cor
    const usa = (nome, cor) => { if (!camadasDxf.has(nome)) camadasDxf.set(nome, cor); return nome; };
    const out = [];
    const par = (c, v) => out.push(String(c), String(v));
    const todos = [];
    let np = 0, nl = 0, na = 0;
    // altura do texto: proporcional ao tamanho dos dados
    const tc = []; camadas.forEach(c => c.feicoes.forEach(ft => coordsDeGeom(ft.geometry, tc)));
    const cxp = tc.length ? caixa(tc.map(P)) : [0, 0, 1, 1];
    const altura = Math.max(Math.hypot(cxp[2] - cxp[0], cxp[3] - cxp[1]) / 300, proj.utm ? 0.5 : 0.000005);
    const poli = (pts, camada, fechada) => {
      par(0, "POLYLINE"); par(8, camada); par(66, 1); par(10, f(0)); par(20, f(0)); par(30, f(0)); par(70, fechada ? 1 : 0);
      for (const c of pts) { const xy = P(c); todos.push(xy); par(0, "VERTEX"); par(8, camada); par(10, f(xy[0])); par(20, f(xy[1])); par(30, (c.length > 2 && isFinite(c[2]) ? +c[2] : 0).toFixed(3)); }
      par(0, "SEQEND"); par(8, camada);
    };
    for (const cam of camadas) {
      const pre = juntas ? nomeCamada(cam.nome).slice(0, 20) + "_" : "";
      const kNome = campoNome(cam.feicoes);
      const sep = separar(cam.feicoes, {});
      for (const r of sep.pontos) {
        const xy = P(r.coords); todos.push(xy); np++;
        const cam1 = usa(pre + "PONTOS", 1);
        par(0, "POINT"); par(8, cam1); par(10, f(xy[0])); par(20, f(xy[1])); par(30, (r.coords.length > 2 && isFinite(r.coords[2]) ? +r.coords[2] : 0).toFixed(3));
        const nome = kNome && r.props[kNome] != null ? String(r.props[kNome]) : "";
        if (nome) { par(0, "TEXT"); par(8, usa(pre + "NOMES", 7)); par(10, f(xy[0] + altura * 0.6)); par(20, f(xy[1] + altura * 0.4)); par(30, "0.0"); par(40, f(altura)); par(1, nome.replace(/[\r\n]+/g, " ")); }
      }
      for (const r of sep.linhas) { nl++; r.partes.forEach(l => poli(l, usa(pre + "LINHAS", 5), false)); }
      for (const r of sep.poligonos) { na++; r.poligonos.forEach(pl => pl.forEach(a => { const s = fechaAnel(a); poli(s.slice(0, -1), usa(pre + "POLIGONOS", 3), true); })); }
    }
    const cx = todos.length ? caixa(todos) : [0, 0, 0, 0];
    const ent = out.slice(); out.length = 0;
    par(0, "SECTION"); par(2, "HEADER");
    par(9, "$ACADVER"); par(1, "AC1009"); par(9, "$DWGCODEPAGE"); par(3, "ANSI_1252");
    par(9, "$EXTMIN"); par(10, f(cx[0])); par(20, f(cx[1])); par(30, "0.0");
    par(9, "$EXTMAX"); par(10, f(cx[2])); par(20, f(cx[3])); par(30, "0.0");
    par(0, "ENDSEC");
    par(0, "SECTION"); par(2, "TABLES");
    par(0, "TABLE"); par(2, "LTYPE"); par(70, 1); par(0, "LTYPE"); par(2, "CONTINUOUS"); par(70, 0); par(3, "Solid line"); par(72, 65); par(73, 0); par(40, "0.0"); par(0, "ENDTAB");
    par(0, "TABLE"); par(2, "LAYER"); par(70, camadasDxf.size + 1);
    par(0, "LAYER"); par(2, "0"); par(70, 0); par(62, 7); par(6, "CONTINUOUS");
    for (const [n, cor] of camadasDxf) { par(0, "LAYER"); par(2, n); par(70, 0); par(62, cor); par(6, "CONTINUOUS"); }
    par(0, "ENDTAB"); par(0, "ENDSEC");
    par(0, "SECTION"); par(2, "ENTITIES");
    out.push(...ent);
    par(0, "ENDSEC"); par(0, "EOF");
    return { bytes: latin1(out.join("\r\n") + "\r\n"), pontos: np, linhas: nl, poligonos: na };
  }

  /* ================= Entrada: agrupar arquivos ================= */

  const EXT_SHAPE = ["shp", "dbf", "prj", "cpg", "shx", "sbn", "sbx", "qix", "qmd", "fix", "xml"];

  async function expandirZips(arquivos, JSZip) {
    const out = [];
    for (const a of arquivos) {
      if (extensao(a.nome) !== "zip") { out.push(a); continue; }
      const zip = await JSZip.loadAsync(a.buffer);
      for (const f of Object.values(zip.files)) {
        if (f.dir || /(^|\/)(__MACOSX|\.)/.test(f.name)) continue;
        if (["kml", "kmz", "gtm", "gpx", "geojson", "json", "dxf", "shp", "dbf", "prj", "cpg"].includes(extensao(f.name)))
          out.push({ nome: f.name, buffer: (await f.async("uint8array")).buffer, doZip: a.nome });
      }
    }
    return out;
  }

  // aoProgredir(feito, total, etapa): opcional, para a barra de carregamento
  async function lerEntradas(arquivos, opcoes, deps, aoProgredir) {
    const avisa = async (f, t, e) => { if (aoProgredir) await aoProgredir(f, t, e); };
    const camadas = [], erros = [];
    const lista = await expandirZips(arquivos, deps.JSZip);
    const shapes = new Map();
    const dxfs = [];
    const totalLeitura = lista.length + 1;
    let feitos = 0;
    for (const a of lista) {
      await avisa(feitos++, totalLeitura, a.nome.replace(/^.*[\\/]/, ""));
      const ext = extensao(a.nome);
      try {
        if (ext === "kml" || ext === "kmz") camadas.push(...await lerKMZouKML(a.nome, a.buffer, deps));
        else if (ext === "gtm") camadas.push(...await lerGTM(a.nome, a.buffer, Object.assign({}, deps, { fechadasViramPoligono: opcoes.fechadasViramPoligono })));
        else if (ext === "gpx") camadas.push(...lerGPX(a.nome, a.buffer, deps));
        else if (ext === "geojson" || ext === "json") camadas.push(...lerGeoJSON(a.nome, a.buffer, opcoes, deps));
        else if (ext === "dxf") dxfs.push(a);
        else if (EXT_SHAPE.includes(ext)) {
          const chave = a.nome.replace(/\.[^.]+$/, "").toLowerCase();
          if (!shapes.has(chave)) shapes.set(chave, { nome: semExtensao(a.nome), partes: {} });
          if (["shp", "dbf", "prj", "cpg"].includes(ext)) shapes.get(chave).partes[ext] = new Uint8Array(a.buffer);
        } else erros.push({ arquivo: a.nome, erro: "formato não suportado (use .kml, .kmz, .gtm, .gpx, .geojson, .dxf, .shp ou .zip)" });
      } catch (e) { erros.push({ arquivo: a.nome, erro: e.message || String(e) }); }
    }
    // DXF depois, para achar um .prj com o mesmo nome, se vier junto
    for (const a of dxfs) {
      try {
        const sh = shapes.get(a.nome.replace(/\.[^.]+$/, "").toLowerCase());
        const prj = sh && sh.partes.prj ? decodificarTexto(sh.partes.prj) : "";
        if (sh && !sh.partes.shp) sh.soPrjDeDxf = true;
        camadas.push(...lerDXF(a.nome, a.buffer, opcoes, deps, prj));
      } catch (e) { erros.push({ arquivo: a.nome, erro: e.message || String(e) }); }
    }
    await avisa(feitos, totalLeitura, "shapefiles");
    for (const s of shapes.values()) {
      if (!s.partes.shp) {
        if (s.partes.dbf && !s.soPrjDeDxf) erros.push({ arquivo: s.nome + ".dbf", erro: "falta o .shp com o mesmo nome" });
        continue;
      }
      try { camadas.push(...lerShapefile(s.nome, s.partes, opcoes, deps)); }
      catch (e) { erros.push({ arquivo: s.nome + ".shp", erro: e.message || String(e) }); }
    }
    return { camadas, erros };
  }

  /* ================= Conversão ================= */

  /*
   * arquivos: [{nome, buffer:ArrayBuffer}]
   * opcoes: {saida:"shp"|"kml"|"gtm", juntar, projecao, zona, sul, fechadasViramPoligono}
   * devolve {nome, bytes, camadas, relatorio:[{arquivo, ...}], erros}
   */
  async function converter(arquivos, opcoes, deps, aoProgredir) {
    const avisa = async (f, t, e) => { if (aoProgredir) await aoProgredir(f, t, e); };
    // leitura vale 40% da barra, a conversão os outros 60%
    const { camadas, erros } = await lerEntradas(arquivos, opcoes, deps, (f, t, e) => avisa(f / t * 0.4, 1, "Lendo " + e));
    const relatorio = [];
    const saidas = []; // {caminho, bytes}
    const usados = new Set();
    const nomeUnico = n => { let b = nomeArquivo(n), x = b, i = 2; while (usados.has(x.toLowerCase())) x = b + "_" + i++; usados.add(x.toLowerCase()); return x; };

    const grupos = opcoes.juntar && camadas.length > 1
      ? [{ nome: "unificado", camadas, juntas: true }]
      : camadas.map(c => ({ nome: c.nome, camadas: [c] }));

    let ng = 0;
    for (const g of grupos) {
      await avisa(0.4 + 0.6 * (ng++ / grupos.length), 1, "Convertendo " + g.nome);
      const base = nomeUnico(g.nome);
      const avisos = g.camadas.map(c => c.aviso && (g.juntas ? c.nome + ": " : "") + c.aviso).filter(Boolean);
      const linha = { arquivo: g.juntas ? g.camadas.length + " arquivos juntos" : g.nome, saidas: [], avisos };
      if (opcoes.saida === "shp") {
        const sep = { pontos: [], linhas: [], poligonos: [], semGeometria: 0 };
        for (const c of g.camadas) {
          const x = separar(c.feicoes, g.juntas ? { arquivo: c.nome } : {});
          sep.pontos.push(...x.pontos); sep.linhas.push(...x.linhas); sep.poligonos.push(...x.poligonos); sep.semGeometria += x.semGeometria;
        }
        const coords = [];
        sep.pontos.forEach(r => coords.push(r.coords));
        sep.linhas.forEach(r => r.partes.forEach(l => coords.push(...l)));
        sep.poligonos.forEach(r => r.poligonos.forEach(pl => pl.forEach(a => coords.push(...a))));
        // fuso de cada arquivo (opcoes.zonas[i]); no arquivo unificado, o fuso geral
        const zg = (!g.juntas && opcoes.zonas && opcoes.zonas[grupos.indexOf(g)]) || { zona: opcoes.zona, sul: opcoes.sul };
        const proj = definirProjecao(opcoes.projecao || "wgs84", coords, deps.proj4, zg.zona, zg.sul);
        if (proj.aviso) avisos.push(proj.aviso);
        linha.projecao = proj.nome;
        Object.assign(linha, { pontos: sep.pontos.length, linhas: sep.linhas.length, poligonos: sep.poligonos.length });
        for (const tipo of ["pontos", "linhas", "poligonos"]) {
          if (!sep[tipo].length) continue;
          const c = camadaSHP(tipo, sep[tipo].map(r => Object.assign({}, r)), proj);
          const nome = base + "_" + tipo + (proj.sufixo ? "_" + proj.sufixo : "");
          for (const ext of ["shp", "shx", "dbf", "prj", "cpg"]) saidas.push({ caminho: (grupos.length > 1 ? base + "/" : "") + nome + "." + ext, bytes: c[ext] });
          linha.saidas.push(nome + ".shp");
        }
        if (sep.semGeometria) avisos.push(sep.semGeometria + " feição(ões) sem geometria foram ignoradas");
      } else if (opcoes.saida === "dxf") {
        const coords = [];
        g.camadas.forEach(c => c.feicoes.forEach(f => coordsDeGeom(f.geometry, coords)));
        const zg = (!g.juntas && opcoes.zonas && opcoes.zonas[grupos.indexOf(g)]) || { zona: opcoes.zona, sul: opcoes.sul };
        const proj = definirProjecao(opcoes.projecao || "wgs84", coords, deps.proj4, zg.zona, zg.sul);
        if (proj.aviso) avisos.push(proj.aviso);
        const r = escreverDXF(g.camadas, proj, g.juntas);
        Object.assign(linha, { pontos: r.pontos, linhas: r.linhas, poligonos: r.poligonos, projecao: proj.nome });
        const nome = base + (proj.sufixo ? "_" + proj.sufixo : "") + ".dxf";
        if (r.pontos || r.linhas || r.poligonos) { saidas.push({ caminho: nome, bytes: r.bytes }); linha.saidas.push(nome); }
      } else if (opcoes.saida === "gpx") {
        const r = escreverGPX(g.juntas ? "Arquivos convertidos" : g.nome, g.camadas);
        Object.assign(linha, { pontos: r.pontos, linhas: r.trilhas, poligonos: 0, projecao: "WGS 84 (padrão do GPX)" });
        const npol = separar([].concat(...g.camadas.map(c => c.feicoes)), {}).poligonos.length;
        if (npol) avisos.push(npol + " polígono(s) viraram trilhas fechadas (o GPX não tem polígonos)");
        if (r.pontos || r.trilhas) { saidas.push({ caminho: base + ".gpx", bytes: r.bytes }); linha.saidas.push(base + ".gpx"); }
      } else if (opcoes.saida === "geojson") {
        const r = escreverGeoJSON(g.juntas ? "unificado" : g.nome, g.camadas, g.juntas);
        const sep = separar([].concat(...g.camadas.map(c => c.feicoes)), {});
        Object.assign(linha, { pontos: sep.pontos.length, linhas: sep.linhas.length, poligonos: sep.poligonos.length, projecao: "WGS 84 (padrão do GeoJSON)" });
        if (r.total) { saidas.push({ caminho: base + ".geojson", bytes: r.bytes }); linha.saidas.push(base + ".geojson"); }
      } else if (opcoes.saida === "kml") {
        const r = escreverKML(g.juntas ? "Arquivos convertidos" : g.nome, g.camadas);
        const sep = separar([].concat(...g.camadas.map(c => c.feicoes)), {});
        Object.assign(linha, { pontos: sep.pontos.length, linhas: sep.linhas.length, poligonos: sep.poligonos.length, projecao: "WGS 84 (padrão do KML)" });
        if (r.total) { saidas.push({ caminho: base + ".kml", bytes: r.bytes }); linha.saidas.push(base + ".kml"); }
      } else {
        const r = escreverGTM(g.camadas);
        Object.assign(linha, { pontos: r.pontos, linhas: r.trilhas, poligonos: 0, projecao: "WGS 84" });
        const npol = separar([].concat(...g.camadas.map(c => c.feicoes)), {}).poligonos.length;
        if (npol) avisos.push(npol + " polígono(s) viraram trilhas fechadas (o GTM não tem polígonos)");
        if (r.pontos || r.trilhas) { saidas.push({ caminho: base + ".gtm", bytes: r.bytes }); linha.saidas.push(base + ".gtm"); }
      }
      if (!linha.saidas.length) linha.erro = "nenhuma geometria encontrada";
      relatorio.push(linha);
    }

    let nome = null, bytes = null;
    if (saidas.length === 1) { nome = saidas[0].caminho; bytes = saidas[0].bytes; }
    else if (saidas.length > 1) {
      const zip = new deps.JSZip();
      saidas.forEach(s => zip.file(s.caminho, s.bytes));
      bytes = await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
      nome = (grupos.length === 1 ? nomeUnico(grupos[0].nome + "_" + opcoes.saida) : "convertidos_" + opcoes.saida) + ".zip";
    }
    return { nome, bytes, saidas, camadas, relatorio, erros };
  }

  const api = { converter, lerEntradas, lerKML, lerGTM, lerGPX, lerGeoJSON, lerDXF, lerShapefile, lerSHP, lerDBF, escreverKML, escreverGTM, escreverGPX, escreverGeoJSON, escreverDXF, camadaSHP, separar, definirProjecao, zonaDe, epsgUTM, coordsDeGeom };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.ConversorGeo = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
