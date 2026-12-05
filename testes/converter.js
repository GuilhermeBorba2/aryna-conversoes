// Converte arquivos pela linha de comando usando o mesmo código da página.
// Uso: node testes/converter.js <shp|kml|gtm> <wgs84|sirgas|utm-auto> <pasta-saida> arquivos...
// Precisa de: npm install jszip@3.10.1 @tmcw/togeojson@7.1.2 proj4@2.15.0 @xmldom/xmldom
const fs = require("fs"), path = require("path");
const C = require("../web/conversor.js");
const deps = { JSZip: require("jszip"), toGeoJSON: require("@tmcw/togeojson"), proj4: require("proj4"), DOMParser: require("@xmldom/xmldom").DOMParser };
(async () => {
  const [saida, projecao, destino, ...lista] = process.argv.slice(2);
  if (!lista.length) { console.log("Uso: node testes/converter.js <shp|kml|gtm> <wgs84|sirgas|utm-auto> <pasta-saida> arquivos..."); process.exit(1); }
  const arquivos = lista.map(a => { const b = fs.readFileSync(a); return { nome: path.basename(a), buffer: b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) }; });
  const r = await C.converter(arquivos, { saida, projecao, juntar: process.env.JUNTAR === "1", zona: 20, sul: false, fechadasViramPoligono: true }, deps);
  console.log(JSON.stringify({ gerado: r.nome, relatorio: r.relatorio, erros: r.erros }, null, 2));
  if (r.bytes) { fs.mkdirSync(destino, { recursive: true }); fs.writeFileSync(path.join(destino, r.nome), r.bytes); }
})().catch(e => { console.error(e); process.exit(1); });
