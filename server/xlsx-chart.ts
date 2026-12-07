import JSZip from "jszip";
import { posix } from "node:path";
import {
  chartSeriesFor,
  monthlyChartRows,
  xmlEscape,
} from "../shared/report-layout.js";
// ExcelJS writes the workbook/images. Add a native, editable OOXML chart to its own drawing.
export async function withAnnualChart(
  buffer: Buffer,
  sheetId: number,
  rows: any[],
  regime = "",
) {
  const zip = await JSZip.loadAsync(buffer),
    data = monthlyChartRows(rows, regime);
  const chartSeries = chartSeriesFor(regime);
  const wsRels = await zip
    .file(`xl/worksheets/_rels/sheet${sheetId}.xml.rels`)!
    .async("string");
  const relation = wsRels.match(
    /<Relationship\b[^>]*Type="[^"]*\/drawing"[^>]*>/,
  )?.[0];
  const target = relation?.match(/Target="([^"]+)"/)?.[1];
  if (!target) throw Error("Desenho do gráfico não encontrado na exportação.");
  const drawing = posix.normalize(posix.join("xl/worksheets", target));
  const drawingRels = posix.join(
    posix.dirname(drawing),
    "_rels",
    posix.basename(drawing) + ".rels",
  );
  const reference = (column: string, from: number, to?: number) =>
    xmlEscape(
      `'Análise em gráfico'!$${column}$${from}${to ? `:$${column}$${to}` : ""}`,
    );
  const series = chartSeries
    .map((s, i) => {
      const column = String.fromCharCode(66 + i);
      const points = data
        .flatMap((r, n) =>
          r.values[s.key] == null
            ? []
            : [
                `<c:pt idx="${n}"><c:v>${xmlEscape(r.values[s.key])}</c:v></c:pt>`,
              ],
        )
        .join("");
      return `<c:ser><c:idx val="${i}"/><c:order val="${i}"/><c:tx><c:strRef><c:f>${reference(column, 36)}</c:f><c:strCache><c:ptCount val="1"/><c:pt idx="0"><c:v>${s.label}</c:v></c:pt></c:strCache></c:strRef></c:tx><c:spPr><a:solidFill><a:srgbClr val="${s.color}"/></a:solidFill><a:ln><a:noFill/></a:ln></c:spPr><c:cat><c:strRef><c:f>${reference("A", 37, 48)}</c:f><c:strCache><c:ptCount val="12"/>${data.map((r, n) => `<c:pt idx="${n}"><c:v>${r.label}</c:v></c:pt>`).join("")}</c:strCache></c:strRef></c:cat><c:val><c:numRef><c:f>${reference(column, 37, 48)}</c:f><c:numCache><c:formatCode>#,##0.00</c:formatCode><c:ptCount val="12"/>${points}</c:numCache></c:numRef></c:val></c:ser>`;
    })
    .join("");
  const chart = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><c:lang val="pt-BR"/><c:chart><c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="pt-BR" sz="1400"/><a:t>Análise em Gráfico (R$)</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title><c:autoTitleDeleted val="0"/><c:plotArea><c:layout/><c:barChart><c:barDir val="col"/><c:grouping val="stacked"/><c:varyColors val="0"/>${series}<c:gapWidth val="65"/><c:overlap val="100"/><c:axId val="1001"/><c:axId val="1002"/></c:barChart><c:catAx><c:axId val="1001"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="b"/><c:tickLblPos val="nextTo"/><c:txPr><a:bodyPr rot="-2700000"/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="900"/></a:pPr><a:endParaRPr lang="pt-BR"/></a:p></c:txPr><c:crossAx val="1002"/><c:crosses val="autoZero"/><c:auto val="1"/><c:lblAlgn val="ctr"/><c:lblOffset val="100"/></c:catAx><c:valAx><c:axId val="1002"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="l"/><c:majorGridlines/><c:numFmt formatCode="&quot;R$&quot; #,##0" sourceLinked="0"/><c:tickLblPos val="nextTo"/><c:crossAx val="1001"/><c:crosses val="autoZero"/><c:crossBetween val="between"/></c:valAx></c:plotArea><c:legend><c:legendPos val="b"/><c:overlay val="0"/></c:legend><c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/><c:showDLblsOverMax val="0"/></c:chart></c:chartSpace>`;
  zip.file("xl/charts/chart1.xml", chart);
  let xml = await zip.file(drawing)!.async("string");
  xml = xml.replace(
    "</xdr:wsDr>",
    `<xdr:twoCellAnchor><xdr:from><xdr:col>0</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>13</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:to><xdr:col>9</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>32</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to><xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="9001" name="Análise em Gráfico"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="rIdChart080"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor></xdr:wsDr>`,
  );
  zip.file(drawing, xml);
  let rels = await zip.file(drawingRels)!.async("string");
  rels = rels.replace(
    "</Relationships>",
    '<Relationship Id="rIdChart080" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../charts/chart1.xml"/></Relationships>',
  );
  zip.file(drawingRels, rels);
  const types = await zip.file("[Content_Types].xml")!.async("string");
  zip.file(
    "[Content_Types].xml",
    types.replace(
      "</Types>",
      '<Override PartName="/xl/charts/chart1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/></Types>',
    ),
  );
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}
