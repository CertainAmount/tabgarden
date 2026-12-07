// Hostile seed of find-external-links-in-excel (tests/hostile.mjs, TOOL_TESTS hostile.seed): a valid small workbook with
// one linked workbook, and the hostile body as the text of a cell formula, which src/xlsx-links.js findLinks reads in
// pieces and goes through for references ([n], quoted sheets, brackets) like every formula.
import { zip, cat, utf8Of } from './common.mjs';
const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PR = 'http://schemas.openxmlformats.org/package/2006/relationships';
export function xlsxLinks(body) {
  return zip([
    { name: '[Content_Types].xml', data: '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>' },
    { name: '_rels/.rels', data: `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="${PR}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
    { name: 'xl/workbook.xml', data: `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="${NS}" xmlns:r="${R}"><sheets><sheet name="Data" sheetId="1" r:id="rId1"/></sheets><externalReferences><externalReference r:id="rId2"/></externalReferences></workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', data: `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="${PR}"><Relationship Id="rId1" Type="${R}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${R}/externalLink" Target="externalLinks/externalLink1.xml"/></Relationships>` },
    { name: 'xl/externalLinks/externalLink1.xml', data: `<?xml version="1.0" encoding="UTF-8"?><externalLink xmlns="${NS}" xmlns:r="${R}"><externalBook r:id="rId1"/></externalLink>` },
    { name: 'xl/externalLinks/_rels/externalLink1.xml.rels', data: `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="${PR}"><Relationship Id="rId1" Type="${R}/externalLinkPath" Target="Source.xlsx" TargetMode="External"/></Relationships>` },
    { name: 'xl/worksheets/sheet1.xml', data: cat(`<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="${NS}"><sheetData><row r="1"><c r="A1"><f>[1]Data!A1</f><v>1</v></c><c r="B1"><f>`, utf8Of(body), '</f><v>0</v></c></row></sheetData></worksheet>') },
  ]);
}
