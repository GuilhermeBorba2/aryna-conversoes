# Aryna Conversões

Programa para Windows que converte **vários arquivos de uma vez** entre os formatos mais usados em geologia, topografia e meio ambiente:

| Formato | Uso comum | Lê | Gera |
|---|---|---|---|
| KML / KMZ | Google Earth | ✓ | ✓ (KML) |
| Shapefile (.shp, ou .zip com shapefiles) | QGIS, ArcGIS, CAR | ✓ | ✓ |
| GTM | GPS TrackMaker | ✓ | ✓ |
| GPX | GPS Garmin e apps de GPS | ✓ | ✓ |
| GeoJSON | QGIS, web | ✓ | ✓ |
| DXF | AutoCAD | ✓ | ✓ (R12) |

Qualquer entrada vai para qualquer saída. Os arquivos não saem do computador; só o fundo do mapa (satélite, relevo, ruas) usa internet.

<p align="center"><img src="web/logo.png" width="140" alt="Aryna Conversões"></p>

## Baixar

Baixe o **ArynaConversoes.exe** na página de [versões (Releases)](https://github.com/GuilhermeBorba2/aryna-conversoes/releases/latest). É um arquivo só, não precisa instalar.

## Como usar

1. Abra o **ArynaConversoes.exe**. Ele abre numa janela própria.
2. **Adicionar arquivos** ou **Adicionar pasta** (ou arraste para o mapa). Para shapefile, selecione o `.shp` junto com `.dbf` e `.prj`, ou um `.zip`.
3. Escolha o formato de saída e as opções. Em Shapefile e DXF, cada arquivo sai no fuso UTM do seu próprio local; dá para conferir e trocar na lista.
4. Em **Salvar em**, escolha a pasta onde os arquivos vão ser gravados (o padrão é Downloads). O programa lembra a última pasta e as opções usadas.
5. Clique em **Converter**. Se algum arquivo já existir na pasta, o programa pergunta antes de substituir. Depois, **Abrir pasta** mostra os arquivos no Explorer.

A janela usa o Microsoft Edge WebView2, que já vem no Windows 10 e 11. Se faltar, o programa avisa.

> Como o executável não é assinado digitalmente, o Windows pode mostrar "O Windows protegeu o computador". Clique em **Mais informações → Executar assim mesmo**.

## Gerar o executável

Dê dois cliques em **compilar.bat**. Ele:

1. instala o Go pelo `winget`, se ainda não tiver;
2. baixa as bibliotecas (`go mod tidy`);
3. coloca ícone e informações do programa (`go-winres`, pasta `winres/`);
4. gera `dist\ArynaConversoes.exe`.

Precisa de internet só na primeira vez, para baixar o Go e as bibliotecas.

## O que ele faz com os dados

- **Pastas do KML** viram a coluna `pasta`; nome e descrição viram `nome` e `descricao`; dados extras (ExtendedData) viram colunas.
- **Shapefile de saída** é separado por tipo: `_pontos`, `_linhas`, `_poligonos`. Pontos ganham `lon`, `lat`, `altitude` e, em UTM, `utm_e` e `utm_n`. Textos em UTF-8 com `.cpg`, para os acentos aparecerem certos no QGIS e no ArcGIS.
- **Sistema de coordenadas do shapefile:** SIRGAS 2000 / UTM com fuso automático (padrão), fuso escolhido, SIRGAS 2000 em graus ou WGS 84 em graus.
- **Shapefile de entrada** é lido com o `.prj`. SAD 69 e Córrego Alegre são convertidos com os parâmetros do IBGE. Sem `.prj`, coordenadas em graus são tratadas como WGS 84 e em metros como SIRGAS 2000 / UTM no fuso escolhido.
- **DXF:** lê pontos, linhas, polilinhas (abertas e fechadas), áreas hachuradas, textos e blocos, guardando a camada (layer) de cada um. O DXF não guarda sistema de coordenadas: se vier um `.prj` com o mesmo nome, ele é usado; senão, coordenadas em graus são tratadas como WGS 84 e em metros como SIRGAS 2000 / UTM no fuso escolhido. O DXF gerado (R12, abre em qualquer AutoCAD) tem as camadas PONTOS, LINHAS, POLIGONOS e NOMES.
- **GPX:** waypoints, trilhas e rotas, com nome, descrição, altitude e data. Polígonos viram trilhas fechadas, porque o GPX não tem polígonos.
- **GeoJSON:** sai em WGS 84, como manda o padrão; arquivos antigos com `crs` em SIRGAS/UTM são convertidos ao ler.
- **GTM:** pontos viram waypoints e linhas viram trilhas. O GTM não tem polígonos, então eles viram trilhas fechadas; na leitura, trilhas fechadas podem voltar a ser polígonos (opção na tela). GTMs em SAD 69 e Córrego Alegre são convertidos para WGS 84.
- **Juntar tudo:** um único resultado, com a coluna `arquivo` indicando a origem de cada feição.
- Com vários arquivos de entrada, cada um ganha sua subpasta dentro da pasta escolhida.

## Estrutura

```
main.go            programa do Windows: janela WebView2, escolha de pasta e gravação dos arquivos
web/index.html     interface
web/conversor.js   leitura e escrita de KML, Shapefile e GTM
web/vendor/        JSZip 3.10.1, @tmcw/togeojson 7.1.2, proj4 2.15.0 (embutidos, funcionam offline)
winres/            ícone e informações do executável
compilar.bat       gera o executável
testes/            conversão pela linha de comando e arquivos de exemplo
.github/workflows/ gera o executável no GitHub a cada versão (tag v*)
```

`web/index.html` também funciona aberto direto no navegador; nesse caso o resultado é baixado em vez de salvo numa pasta.

## Linha de comando

```
npm install jszip@3.10.1 @tmcw/togeojson@7.1.2 proj4@2.15.0 @xmldom/xmldom
node testes/converter.js shp utm-auto saida testes/dados/campo_serra.kml testes/dados/gb_campo.gtm
```
